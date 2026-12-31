/** Validate physics descriptors, typed cables and executable model documents in both CPU loaders. */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { compileFunction } from "node:vm";
import "@host/metadata";
import * as authoring from "@host/authoring";
import * as graphCore from "@cyanmycelium/graph-core";
import { expect, test, vi } from "vitest";
import plugin, { registerPhysicsModel, studioType } from "@cyanmycelium/physics-model/plugin";
import { createBellDocument, createBellSchema } from "../quantum/bell/bell.js";
import { modelClasses } from "../quantum/bell/model.generated.js";
import type { GraphNode } from "@cyanmycelium/graph-core";
import { disposeGraphDocument, instantiateDocument, parseDocument, prepareDocumentChecks, runDocument } from "@cyanmycelium/sim-core";
import { GraphRunner } from "@studio/src/editor/graph-runner.js";
import { buildSessionFromViewer, disposeChannels } from "@studio/src/editor/graph-session-builder.js";
import { buildJobRegistry } from "@studio/src/factory/registry.js";
import { planSweep, runSweep } from "@studio/src/factory/sweep.js";
import { createGraphViewerLoadHarness, installConnectionDocumentStub } from "@studio/tests/nodeeditor/viewer-harness.js";

const registry = buildJobRegistry([plugin]);
// Evaluate the actual browser bundle with Studio's authoring API, without a renderer.
const script = readFileSync(new URL("../../dist/plugin/studio.js", import.meta.url), "utf8");
const browser = compileFunction(script + "\nreturn CyanPhysicsModel;", ["globalThis"])({
    SpikypandaCore: { ...authoring, ...graphCore },
});
const palette = buildJobRegistry();
browser.activate({ nodes: palette, links: palette.links, editors: { register: vi.fn() } });

function openInStudio(text: string, catalogue = palette) {
    const viewer = createGraphViewerLoadHarness();
    const restore = installConnectionDocumentStub();
    try {
        viewer.load(text, catalogue, catalogue.links);
        expect(viewer.connections).toHaveLength(parseDocument(text).model.connections.length);
        return viewer;
    } finally {
        restore();
    }
}

test("a physical system and its includes relation stay out of both schedulers", () => {
    const typeId = "Physics.Model:PhysicalSystem";
    const relation = "Physics.Model:includes";
    const port = { name: "includes", type: "physics.includes" };
    const nodes = ["parent", "child"].map(id => ({ id, typeId, data: {} }));
    const text = JSON.stringify({
        version: 4,
        model: {
            nodes,
            connections: [{
                id: "membership", typeId: relation, data: { role: "subsystem" },
                from: { node: "parent", port: port.name }, to: { node: "child", port: port.name },
            }],
        },
        layout: {
            nodes: nodes.map(({ id }, index) => ({
                id, x: index * 200, y: 0,
                inputs: [{ ...port, direction: "input" }], outputs: [{ ...port, direction: "output" }],
            })),
            connections: [{ id: "membership", fromNodeId: "parent", fromPortIndex: 0, toNodeId: "child", toPortIndex: 0 }],
        },
    });
    const viewer = openInStudio(text);
    expect(registry.links.resolve(port.type, port.type)).toBe(relation);
    expect(parseDocument(viewer.save()).model.connections[0]).toMatchObject({
        id: "membership", typeId: relation, data: { role: "subsystem" },
    });
    const studio = buildSessionFromViewer(viewer);
    try {
        const job = instantiateDocument(parseDocument(text), registry);
        expect(job.missingTypeIds).toEqual([]);
        expect(job.skippedConnections).toEqual([]);
        for (const [session, parent, child] of [
            [studio.session, viewer.nodes[0].item.data, viewer.nodes[1].item.data],
            [job.session, job.instances.get("parent"), job.instances.get("child")],
        ] as const) {
            expect(session.graph.nodes).toHaveLength(0);
            expect(session.graph.links).toHaveLength(0);
            expect(parent).not.toHaveProperty("fire");
            const [edge] = (parent as GraphNode).onsc();
            expect(edge).toMatchObject({ definitionId: "physics.includes", role: "subsystem" });
            expect(edge.oini).toBe(parent);
            expect(edge.ofin).toBe(child);
            expect((child as GraphNode).opsc()).toEqual([edge]);
        }
    } finally {
        disposeChannels(studio.channels);
    }
});

function fixture(name: string): string {
    return readFileSync(new URL(`./fixtures/${name}.spikypanda`, import.meta.url), "utf8");
}

interface IRunState {
    revision: number;
    clockSeconds: number;
    report: { ok: boolean; revision: number; diagnostics: readonly { code: string }[] };
    snapshot: { contacts: readonly unknown[] };
}

const scenarios = [
    {
        name: "snow-landing",
        probes: [
            { node: "body", property: "height" },
            { node: "body", property: "verticalVelocity" },
            { node: "contacts", property: "normalForce" },
            { node: "contacts", property: "pressure" },
            { node: "contacts", property: "count" },
            { node: "temperature", property: "value" },
        ],
    },
    { name: "two-volumes", probes: [{ node: "left", property: "value" }, { node: "right", property: "value" }] },
];

test.each(scenarios)("$name survives Studio save and replay with the same samples as graph-job", ({ name, probes }) => {
    const source = fixture(name);
    const viewer = openInStudio(openInStudio(source).save());
    const studio = buildSessionFromViewer(viewer);
    const job = instantiateDocument(parseDocument(source), registry);
    try {
        expect(job.missingTypeIds).toEqual([]);
        expect(job.skippedConnections).toEqual([]);
        const nodes = new Map(viewer.nodes.map(node => [node.id, node.item.data]));
        const current = nodes.get("run") as IRunState;
        const expected = job.instances.get("run") as IRunState;
        const dt = (nodes.get("step") as { stepDuration: number }).stepDuration;
        const ticks = name === "snow-landing" ? Math.ceil(0.2 / dt) : 20;
        expect(dt).toBeGreaterThan(0);
        const fanout = studio.session.graph.links.filter(link => link.slot === "snapshot");
        expect(fanout.length).toBeGreaterThanOrEqual(2);
        expect(studio.session.graph.links.length).toBe(job.graph.links.length);
        expect(studio.session.graph.links.length).toBeLessThan(viewer.connections.length);
        const samples = runDocument(job, { dt, duration: ticks * dt, probes });
        expect(samples.ticks).toBe(ticks);
        studio.session.reset();
        for (let k = 0; k < ticks; k++) {
            studio.session.run(k * dt);
            expect(current.revision).toBe(k + 1);
            expect(current.clockSeconds).toBeCloseTo((k + 1) * dt, 10);
            expect(current.report).toMatchObject({ ok: true, revision: k + 1, diagnostics: [] });
            for (const { node, property } of probes) {
                const value = (nodes.get(node) as Record<string, number>)[property];
                expect(value, `${node}.${property} at tick ${k + 1}`).toBeCloseTo(samples.series.get(`${node}.${property}`)![k], 10);
            }
        }
        expect(current.report).toEqual(expected.report);
        expect(current.snapshot).toEqual(expected.snapshot);
        if (name === "snow-landing") {
            expect(Math.max(...samples.series.get("contacts.count")!)).toBeGreaterThan(0);
            expect(Math.max(...samples.series.get("contacts.pressure")!)).toBeGreaterThan(0);
        } else {
            const left = samples.series.get("left.value")!, right = samples.series.get("right.value")!;
            expect(left.at(-1)).toBeLessThan(left[0]);
            expect(right.at(-1)).toBeGreaterThan(right[0]);
            // Both volumes are 1 m³ at 300 K. Diffusion preserves the total inventory of N2.
            expect(left.at(-1)! + right.at(-1)!).toBeCloseTo(2494.3387854, 8);
        }

        // All subscribers must still see the last successful revision on a rejected request.
        const last = current.snapshot;
        for (const [session, items] of [[studio.session, nodes], [job.session, job.instances]] as const) {
            (items.get("step") as { stepDuration: number }).stepDuration = -1;
            session.run(ticks * dt);
            const state = items.get("run") as IRunState;
            expect(state.report).toMatchObject({ ok: false, revision: ticks, diagnostics: [{ code: "INVALID_DURATION" }] });
            expect(state.snapshot).toEqual(last);
            for (const { node, property } of probes) {
                expect((items.get(node) as Record<string, number>)[property]).toBeCloseTo(samples.series.get(`${node}.${property}`)!.at(-1)!, 10);
            }
            session.reset();
            expect(state.revision).toBe(0);
            expect(state.clockSeconds).toBe(0);
            expect(state.snapshot.contacts).toEqual([]);
        }
    } finally {
        disposeGraphDocument(job.session);
        disposeGraphDocument(studio.session);
        disposeChannels(studio.channels);
    }
});

test("a mass edit and a load reach the same body exactly once, and only the design is saved", () => {
    const source = fixture("snow-landing");
    const viewer = openInStudio(source);
    const body = viewer.nodes.find(node => node.id === "Corps01")!.item.data as { mass: number; velocity?: number[] };
    const load = viewer.nodes.find(node => node.id === "load")!.item.data as { force: number[] };
    // Cancel gravity on a 4 kg body. A stale mass or a second solver would change its velocity.
    body.mass = 4;
    load.force = [0, 0, body.mass * 9.81];
    const studio = buildSessionFromViewer(viewer);
    const job = instantiateDocument(parseDocument(source), registry);
    try {
        const { series } = runDocument(job, {
            dt: 0.002, duration: 0.002, probes: [{ node: "body", property: "verticalVelocity" }],
            settings: [
                { node: "Corps01", property: "mass", value: body.mass },
                { node: "load", property: "force", value: load.force },
            ],
        });
        studio.session.reset();
        studio.session.run(0);
        expect(body.velocity?.[2]).toBeCloseTo(-0.5, 10);
        expect(series.get("body.verticalVelocity")![0]).toBeCloseTo(-0.5, 10);
        const document = parseDocument(viewer.save()).model;
        const saved = document.nodes.find(node => node.id === "Corps01")!.data;
        expect(saved).toHaveProperty("mass", 4);
        expect(saved).not.toHaveProperty("velocity");
        expect(saved).not.toHaveProperty("pose");
        expect(document.nodes.find(node => node.id === "run")!.data).not.toHaveProperty("snapshot");
    } finally {
        disposeGraphDocument(job.session);
        disposeGraphDocument(studio.session);
        disposeChannels(studio.channels);
    }
});

test("the Bell extension keeps two ordered factors on one state through a mixed V4 round trip", () => {
    const extended = buildJobRegistry();
    registerPhysicsModel({ nodes: extended, links: extended.links }, {
        schema: createBellSchema(), classes: modelClasses,
        editors: {
            field() {},
            relation(id) { authoring.ONTOLOGY.register({ id, isBindingRelation: true }); },
        },
    });
    const doc = JSON.parse(fixture("snow-landing"));
    const bell = createBellDocument();
    const port = (direction: string) => (p: { slot: string; type: string }) => ({ direction, name: p.slot, type: p.type });
    for (const [i, node] of bell.nodes.entries()) {
        const typeId = studioType(node.definition);
        const meta = extended.meta(typeId)!;
        doc.model.nodes.push({ id: node.id, typeId, data: node.values ?? {} });
        doc.layout.nodes.push({
            id: node.id, typeId, x: i * 300, y: 2800,
            inputs: meta.inputPorts.map(port("input")), outputs: meta.outputPorts.map(port("output")),
        });
    }
    bell.links.push({ id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    for (const link of bell.links) {
        const { id, ini, fin, definition } = link;
        const slot = definition.replace(/^physics\./, "");
        const from = doc.layout.nodes.find((n: { id: string }) => n.id === ini);
        const to = doc.layout.nodes.find((n: { id: string }) => n.id === fin);
        const index = (ports: { name: string }[]) => ports.findIndex(p => p.name === slot);
        doc.model.connections.push({
            id, typeId: studioType(definition), data: link.values ?? {},
            from: { node: ini, port: slot }, to: { node: fin, port: slot },
        });
        doc.layout.connections.push({
            id, fromNodeId: ini, toNodeId: fin, fromPortIndex: index(from.outputs), toPortIndex: index(to.inputs),
        });
    }
    const saved = openInStudio(JSON.stringify(doc), extended).save();
    const restored = parseDocument(saved);
    const factors = restored.model.connections.filter(c => c.typeId === studioType("quantum.factor"));
    expect(factors).toHaveLength(2);
    expect(factors).toEqual(expect.arrayContaining(["A", "B"].map((suffix, index) => expect.objectContaining({
        id: "Factor" + suffix, data: { type: "quantum.factor", index },
        from: { node: "Qubit" + suffix, port: "quantum.factor" },
        to: { node: "EtatInitial", port: "quantum.factor" },
    }))));
    const viewer = openInStudio(saved, extended);
    const studio = buildSessionFromViewer(viewer);
    const job = instantiateDocument(restored, extended);
    const reference = instantiateDocument(parseDocument(fixture("snow-landing")), registry);
    try {
        for (const session of [studio.session, job.session, reference.session]) {
            expect(session.graph.nodes).toHaveLength(6);
            session.reset();
            for (let k = 0; k < 60; k++) session.run(k * 0.002);
        }
        const expected = (reference.instances.get("run") as IRunState).snapshot;
        expect(expected.contacts).toHaveLength(1);
        expect((job.instances.get("run") as IRunState).snapshot).toEqual(expected);
        expect((viewer.nodes.find(n => n.id === "run")!.item.data as IRunState).snapshot).toEqual(expected);
    } finally {
        for (const session of [studio.session, job.session, reference.session]) disposeGraphDocument(session);
        disposeChannels(studio.channels);
    }
});

test.each(scenarios)("Studio without the extension preserves $name for a later job", ({ name }) => {
    const text = fixture(name);
    const registryWithoutPlugin = buildJobRegistry();
    expect(registryWithoutPlugin.create("Physics.Model:simulation")).toBeUndefined();
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    let saved: string;
    try {
        saved = openInStudio(text, registryWithoutPlugin).save();
    } finally {
        warnings.mockRestore();
    }
    const original = parseDocument(text);
    const restored = parseDocument(saved);
    for (const row of original.model.nodes) {
        expect(restored.model.nodes.find(n => n.id === row.id)).toMatchObject({ typeId: row.typeId, data: row.data });
    }
    for (const row of original.model.connections) {
        expect(restored.model.connections.find(c => c.id === row.id)).toMatchObject(row);
    }
    const reference = instantiateDocument(original, registry);
    const job = instantiateDocument(restored, registry);
    try {
        expect(job.missingTypeIds).toEqual([]);
        expect(job.skippedConnections).toEqual([]);
        for (const loaded of [reference, job]) {
            loaded.session.reset();
            loaded.session.run(0);
        }
        expect((job.instances.get("run") as IRunState).snapshot).toEqual((reference.instances.get("run") as IRunState).snapshot);
    } finally {
        disposeGraphDocument(reference.session);
        disposeGraphDocument(job.session);
    }
});

test("editing a shared ATT before Play survives Studio save and job binding", () => {
    const doc = JSON.parse(fixture("snow-landing"));
    const data = (id: string) => doc.model.nodes.find((n: { id: string }) => n.id === id).data;
    data("Systeme01").properties = [
        { id: "shared", owner: "Neige01", att: "physics.Medium.initialTemperature", value: 263.15 },
        { id: "collisions", owner: "Corps01", att: "physics.RigidBody.collisionEnabled", value: false },
    ];
    delete data("Neige01").initialTemperature;
    // The existing snow law owns this value. The air reads it without a second thermal producer.
    data("Air01").refs = { initialTemperature: "shared" };
    const viewer = openInStudio(JSON.stringify(doc));
    const editable = (id: string) => viewer.nodes.find(n => n.id === id)!.item.data as Record<string, unknown>;
    expect(editable("Corps01").collisionEnabled).toBe(false);
    expect(editable("Air01").initialTemperature).toBe(263.15);
    editable("Air01").initialTemperature = 299;
    expect(editable("Neige01").initialTemperature).toBe(299);
    const saved = parseDocument(viewer.save());
    expect(saved.model.nodes.find(n => n.id === "Air01")!.data).not.toHaveProperty("initialTemperature");
    const job = instantiateDocument(saved, registry);
    try {
        expect(job.instances.get("temperature")).toHaveProperty("value", 299);
        expect(job.instances.get("Corps01")).toHaveProperty("collisionEnabled", false);
    } finally {
        disposeGraphDocument(job.session);
    }
});

test("a failed batch cannot reuse an obsolete model, even on a retry with identical settings", () => {
    const job = instantiateDocument(parseDocument(fixture("snow-landing")), registry);
    const mass = (value: number) => ({ node: "Corps01", property: "mass", value });
    const run = (settings: { node: string; property: string; value: unknown }[]) => runDocument(job, {
        dt: 0.002, duration: 0.002, probes: [{ node: "body", property: "verticalVelocity" }], settings,
    });
    try {
        for (const settings of [[mass(-1)], [mass(-1)], []]) expect(() => run(settings)).toThrow(/mass/);
        run([mass(2), { node: "load", property: "force", value: [0, 0, 19.62] }]);
        expect(() => run([mass(4), { node: "missing", property: "x", value: 0 }])).toThrow(/missing/);
        expect(run([mass(4)]).series.get("body.verticalVelocity")![0]).toBeCloseTo(-0.50981, 10);
    } finally {
        disposeGraphDocument(job.session);
    }
});

test("reusing a changed initial velocity array updates the compiled body between runs", () => {
    const job = instantiateDocument(parseDocument(fixture("snow-landing")), registry);
    const run = (velocity: number[]) => runDocument(job, {
        dt: 0.002, duration: 0.002, probes: [{ node: "body", property: "verticalVelocity" }],
        settings: [{ node: "Corps01", property: "initialVelocity", value: velocity }],
    }).series.get("body.verticalVelocity")![0];
    try {
        const velocity = [0, 0, -1];
        expect(run(velocity)).toBeCloseTo(-1.01962, 10);
        velocity[2] = -2;
        expect(run(velocity)).toBeCloseTo(-2.01962, 10);
        expect(run([...velocity])).toBeCloseTo(-2.01962, 10);
    } finally {
        disposeGraphDocument(job.session);
    }
});

test.each([
    { wiring: "connected", expected: -0.5 },
    { wiring: "disconnected", expected: -0.51962 },
    { wiring: "missing node", expected: /force|missing/i },
    { wiring: "wrong port", expected: /load/i },
])("sweep planning and execution agree on the $wiring load cable", ({ wiring, expected }) => {
    const doc = parseDocument(fixture("snow-landing"));
    // A force of 19.62 N cancels gravity on the 2 kg body only when the cable is connected.
    doc.model.nodes.find(n => n.id === "load")!.data!.force = [0, 0, 19.62];
    const cable = doc.model.connections.find(c => c.id === "force")!;
    if (wiring === "missing node") cable.from.node = "missing";
    if (wiring === "wrong port") cable.to.port = "load";
    if (wiring === "disconnected") doc.model.connections = doc.model.connections.filter(c => c !== cable);

    const spec = {
        version: 1, job: "sweep", name: "landing", graph: "landing.spikypanda",
        run: { dt: 0.002, duration: 0.002, settle: 0 },
        record: [{ node: "body", property: "verticalVelocity", as: "velocity" }],
        summary: [{ field: "velocity", stat: "mean" }],
    } as const;
    const specDir = mkdtempSync(join(tmpdir(), "physics-model-sweep-"));
    try {
        writeFileSync(join(specDir, spec.graph), JSON.stringify(doc));
        const ctx = { registry, specDir, outDir: join(specDir, "output"), factoryVersion: "test", log: () => {} };
        if (typeof expected === "number") {
            expect(planSweep(spec, ctx).skippedConnections).toEqual([]);
            expect(runSweep(spec, ctx).points[0].summary.velocity_mean).toBeCloseTo(expected, 10);
        } else {
            expect(() => planSweep(spec, ctx)).toThrow(expected);
            expect(() => runSweep(spec, ctx)).toThrow(expected);
        }
    } finally {
        rmSync(specDir, { recursive: true, force: true });
    }
});

test("strict jobs reject bad source ports, disconnected samples and failed steps", () => {
    const text = fixture("snow-landing");
    for (const id of ["time", "force"]) {
        const doc = parseDocument(text);
        doc.model.connections.find(c => c.id === id)!.from.port = "typo";
        expect(() => instantiateDocument(doc, registry)).toThrow(/typo/);
    }
    const doc = parseDocument(text);
    doc.model.connections = doc.model.connections.filter(c => c.id !== "read-body");
    const job = instantiateDocument(doc, registry);
    try {
        expect(() => prepareDocumentChecks(job, [{ node: "body", property: "height" }])).toThrow(/snapshot/);
        const check = prepareDocumentChecks(job, [{ node: "run", property: "revision" }]);
        (job.instances.get("step") as { stepDuration: number }).stepDuration = -1;
        job.session.run(0);
        expect(check).toThrow(/INVALID_DURATION/);
    } finally {
        disposeGraphDocument(job.session);
    }
});

test("an invalid body reference is rejected in both loaders before the first tick", () => {
    const doc = JSON.parse(fixture("snow-landing"));
    const probe = doc.model.nodes.find((node: { id: string }) => node.id === "body");
    probe.data.bodyId = "MissingBody";
    const text = JSON.stringify(doc);
    expect(() => instantiateDocument(parseDocument(text), registry)).toThrow(/MissingBody/);
    const viewer = openInStudio(text);
    expect(() => buildSessionFromViewer(viewer)).toThrow(/MissingBody/);
    for (const node of viewer.nodes) {
        const item = node.item.data as GraphNode;
        expect(item.onsc()).toHaveLength(0);
        expect(item.opsc()).toHaveLength(0);
    }
});

test("stopping Studio does not advance physics and a second run starts from the initial state", () => {
    const viewer = openInStudio(fixture("snow-landing"));
    const runner = new GraphRunner(viewer);
    const errors: Error[] = [];
    runner.onError = error => errors.push(error);
    const simulation = viewer.nodes.find(node => node.id === "run")!.item.data as IRunState & { disposeGraphDocument(): void };
    try {
        runner.step(0.01);
        const first = simulation.snapshot;
        runner.step(0.01);
        expect(simulation.revision).toBe(2);
        const release = simulation.disposeGraphDocument.bind(simulation);
        const revisions: number[] = [];
        vi.spyOn(simulation, "disposeGraphDocument").mockImplementation(() => {
            revisions.push(simulation.revision);
            release();
        });
        runner.stop();
        expect(runner.session).toBeNull();
        expect(revisions).toEqual([2]);
        expect(simulation.snapshot).toBeUndefined();
        runner.step(0.01);
        expect(simulation.revision).toBe(1);
        expect(simulation.snapshot).toEqual(first);
        expect(errors).toEqual([]);
    } finally {
        runner.dispose();
        vi.restoreAllMocks();
    }
});
