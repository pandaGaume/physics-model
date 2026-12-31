/**
 * Verifies local compaction rights independently of contact detection and field aliases.
 * A temporary contact can add a new depth constraint without rescanning a validated grid.
 */
import { expect, test, vi } from "vitest";
import { compileModel, createPhysicsSchema, type IModelDocument } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowCompactionDocument, snowLandingDocument } from "./snow-landing.js";

function grid(doc: IModelDocument, samples: number[], originX = 0) {
    doc.properties = [{ id: "shared", owner: "Depth", att: "physics.Field.initialValue", value: samples }];
    for (const id of ["Depth", "Alias"]) {
        doc.nodes.push({
            id, definition: "physics.Field", refs: id === "Alias" ? { initialValue: "shared" } : undefined,
            values: {
                quantityKind: "Length", unit: "m", componentShape: [],
                sampling: {
                    kind: "regularGrid", counts: [samples.length, 1], origin: [originX, 0],
                    spacing: [0.1, 1], interpolation: "nearest",
                },
            },
        });
        doc.links.push(
            { id: "on-" + id, definition: "physics.fieldOn", ini: id, fin: "Surface01" },
            { id: "add-" + id, definition: "physics.includes", ini: "Systeme01", fin: id },
        );
    }
}

test.each([
    ["outside", "READ_ONLY_FIELD"], ["disabled", "READ_ONLY_FIELD"],
    ["no collisions", "MULTIPLE_PRODUCERS"], ["no penalty", "MULTIPLE_PRODUCERS"],
])("the compaction writer follows law membership and activation (%s)", (mode, code) => {
    const doc = snowCompactionDocument();
    if (mode === "outside") doc.links = doc.links.filter(link => link.id !== "Inclut-Compaction01");
    if (mode === "disabled") doc.nodes.find(n => n.id === "Compaction01")!.values!.enabled = false;
    if (mode === "no collisions") doc.nodes.find(n => n.id === "Corps01")!.values!.collisionEnabled = false;
    if (mode === "no penalty") doc.nodes.find(n => n.id === "Reaction01")!.values!.enabled = false;
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "external", evaluate: view => ({
            fieldRates: [{ fieldId: view.fieldId("Neige01", "settlement")!, rate: 100 }],
        }) }],
    });
    const initial = sim.read();
    const depth = initial.fields.find(field => field.bindings.some(b => b.role === "settlement"))!;
    expect(depth.producerId).toBe(code === "READ_ONLY_FIELD" ? undefined : "Neige01");
    const result = sim.step(0.002);
    expect(result.report.diagnostics[0]?.code).toBe(code);
    expect(result.snapshot).toBe(initial);
    expect(depth.value).toBe(0);
    sim.dispose();
});

test("the law reserves every alias of a depth grid even without a collision pair", () => {
    const doc = snowCompactionDocument();
    doc.nodes.find(n => n.id === "Corps01")!.values!.collisionEnabled = false;
    grid(doc, [0, 0]);
    doc.links.push({
        id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth", values: { role: "Settlement" },
    });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "external", evaluate: () => ({ fieldRates: [{ fieldId: "Alias", rate: [100, 0] }] }) }],
    });
    const initial = sim.read();
    expect(initial.fields.find(f => f.id === "Alias")?.producerId).toBe("Neige01");
    expect(sim.step(0.002).report.diagnostics[0]?.code).toBe("MULTIPLE_PRODUCERS");
    expect(sim.read()).toBe(initial);
    sim.dispose();
});

test("a quarter-cell offset splits the load and dissipates the interpolated change in spring energy", () => {
    const doc = snowCompactionDocument();
    const props = (id: string) => doc.nodes.find(n => n.id === id)!.values!;
    props("Corps01").initialPose = { position: [0.025, 0, 0.09019], orientation: [0, 0, 0, 1] };
    props("Corps01").initialVelocity = [0, 0, 0];
    props("Conduction01").enabled = false;
    grid(doc, [0, 0]);
    doc.links.push({ id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth",
        values: { role: "settlement" } });
    let sample;
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "observe", evaluate(view) {
            sample = view.sampleField("Alias", [0.025, 0]);
            return {};
        } }],
    });
    const initial = sim.read();
    const { report, snapshot } = sim.step(0.002);
    expect(report.ok).toBe(true);
    // The initial force balances weight. The two samples receive the same weights used to read depth.
    const ds = 0.002 * (1962 - 800) / 2e5;
    expect(sim.step(0.002).report.ok).toBe(true);
    expect(sample).toBeCloseTo(0.75 * ds, 14);
    expect(snapshot.fields.find(f => f.id === "Depth")!.value).toEqual([expect.closeTo(0.75 * ds, 14), expect.closeTo(0.25 * ds, 14)]);
    const change = (0.75 ** 2 + 0.25 ** 2) * ds;
    const gap = initial.contacts[0].gap;
    expect(snapshot.contacts[0].gap).toBeCloseTo(gap + change, 14);
    expect(snapshot.contacts[0].normal[0] / snapshot.contacts[0].normal[2]).toBeCloseTo(-0.5 * ds / 0.1, 13);
    const lost = 1000 * (gap ** 2 - (gap + change) ** 2);
    expect(report.balance.dissipatedEnergy).toBeCloseTo(lost, 14);
    expect(report.balance.energyResidual).toBeCloseTo(0, 14);
    sim.dispose();
});

// Centre the resting pad on an interior sample. Compaction at a grid endpoint would
// generate a one-sided slope and move the free pad outside the sampled domain.
test("private multi-step grids match observed steps and keep every published alias immutable", () => {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    grid(doc, new Array<number>(128).fill(0), -0.1);
    doc.links.push({ id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth",
        values: { role: "settlement" } });
    const design = compileModel(createPhysicsSchema(), doc);
    const sim = createSimulation(design, "Systeme01");
    const seen: (readonly number[])[] = [];
    const observer = createSimulation(design, "Systeme01", { laws: [{ id: "read", evaluate(view) {
        seen.push(view.fields.find(f => f.id === "Depth")!.value as readonly number[]);
        return {};
    } }] });
    const before = sim.read();
    const first = sim.step(0.2);
    expect(first.report).toMatchObject({ ok: true, substeps: 100 });
    expect(first).toEqual(observer.step(0.2));
    expect(seen).toHaveLength(100);
    expect(seen.every(Object.isFrozen)).toBe(true);
    expect(seen[0][1]).toBe(0);
    expect(seen[1][1]).toBeCloseTo(0.00001162, 12);
    const saved = first.snapshot.fields.find(f => f.id === "Depth")!.value as readonly number[];
    expect(first.snapshot.fields.find(f => f.id === "Alias")!.value).toBe(saved);
    expect(Object.isFrozen(saved)).toBe(true);
    const depth = saved[1];
    const second = sim.step(0.2);
    expect(second).toEqual(observer.step(0.2));
    expect(saved[1]).toBe(depth);
    expect(second.snapshot.fields.find(f => f.id === "Depth")!.value).not.toBe(saved);
    expect(sim.reset()).toEqual(before);
    expect(saved[1]).toBe(depth);
});

test.each([false, true])("retained point samples and lazy aliases survive later writes (rollback = %s)", rollback => {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    grid(doc, [0, 0, 0], -0.1);
    doc.links.push({ id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth",
        values: { role: "settlement" } });
    const retained: { view: IReadonlyPhysicalSnapshot; sample: number }[] = [];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "probe", evaluate(view) {
            retained.push({ view, sample: view.sampleField("Alias", [0, 0]) as number });
            if (rollback && view.clockSeconds >= 0.008) throw new Error("cancel");
            return {};
        } }],
    });
    const initial = sim.read();
    const result = sim.step(0.01);
    expect(result.report.ok).toBe(!rollback);
    if (rollback) expect(result.snapshot).toBe(initial);
    else expect(sim.step(0.002).report.ok).toBe(true);
    sim.reset();
    sim.dispose();
    expect(retained.length).toBeGreaterThanOrEqual(5);
    expect(retained[0].sample).toBe(0);
    expect(retained[4].sample).toBeGreaterThan(retained[1].sample);
    for (const { view, sample } of retained.reverse()) {
        expect(view.sampleField("Depth", [0, 0])).toBe(sample);
        const value = view.getProperty("Alias", "physics.Field.value");
        expect(value).toEqual([0, sample, 0]);
        expect(Object.isFrozen(value)).toBe(true);
        expect(view.fields.find(f => f.id === "Depth")!.value).toBe(value);
        expect(view.fields.find(f => f.id === "Alias")!.value).toBe(value);
        expect(view.getProperty("Depth", "physics.Field.initialValue")).toEqual([0, 0, 0]);
    }
});

test("reading a point and a heat flux seals just one grid and defers the passive field list", () => {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    grid(doc, new Array<number>(256).fill(0), -0.1);
    doc.links.push({ id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth",
        values: { role: "settlement" } });
    const samples: number[] = [];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "observe", evaluate(view) {
            if (view.transfers.length) samples.push(view.sampleField("Alias", [0, 0]) as number);
            return {};
        } }],
    });
    const before = sim.read();
    const freeze = vi.spyOn(Object, "freeze");
    const run = () => {
        try {
            const result = sim.step(0.02);
            const arrays = freeze.mock.calls.map(([value]) => value).filter(Array.isArray);
            return { ...result, arrays };
        } finally {
            freeze.mockRestore();
        }
    };
    const { report, snapshot, arrays } = run();
    expect(report).toMatchObject({ ok: true, substeps: 10 });
    expect(samples).toHaveLength(10);
    expect(samples[9]).toBeGreaterThan(samples[0]);
    const depth = snapshot.fields.find(f => f.id === "Depth")!.value;
    expect(arrays.filter(a => a.length === 256)).toEqual([depth]);
    expect(arrays.some(a => a.some(v => v?.id === "Alias"))).toBe(false);
    expect(snapshot.fields).toBe(snapshot.fields);
    expect(snapshot.fields.find(f => f.id === "Alias")!.value).toBe(depth);
    expect(before.fields.find(f => f.id === "Depth")!.value).toEqual(new Array<number>(256).fill(0));
    sim.dispose();
});

test("a later step outside the grid discards private settlement and heat together", () => {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0.094, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [2, 0, 0];
    grid(doc, [0, 0]);
    doc.links.push({ id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth",
        values: { role: "settlement" } });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const before = sim.read();
    const failed = sim.step(0.004);
    expect(failed.report).toMatchObject({ ok: false, substeps: 2, diagnostics: [{ code: "OUTSIDE_FIELD" }] });
    expect(Object.values(failed.report.balance).every(n => n === 0)).toBe(true);
    expect(failed.snapshot).toBe(before);
    expect(before.fields.find(f => f.id === "Alias")!.value).toEqual([0, 0]);
    expect(sim.step(0.002).report.ok).toBe(true);
    expect(before.fields.find(f => f.id === "Depth")!.value).toEqual([0, 0]);
});

test.each([false, true])("an unchanged grid is not rescanned on contact binding (prescribed = %s)", prescribed => {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    grid(doc, new Array<number>(256).fill(0));
    doc.links.push({
        id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth", values: { role: "settlement" },
    });
    // Both pressures stay below yield. A prescribed patch is submitted anew at every evaluation.
    const law = doc.nodes.find(n => n.id === "Compaction01")!.values!;
    Object.assign(law.parameters as object, { yieldPressure: 2500 });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: prescribed ? [{ id: "host", evaluate: () => ({ sessionLinks: sampleContact() }) }] : [],
    });
    const depth = sim.read().fields.find(f => f.id === "Depth")!.value;
    expect(Object.isFrozen(depth)).toBe(true);
    const scan = vi.spyOn(Array.prototype, "some");
    try {
        const { report, snapshot } = sim.step(0.02);
        const rescanned = scan.mock.contexts.filter(value => Array.isArray(value) && value.length === 256);
        expect(report).toMatchObject({ ok: true, substeps: 10 });
        expect(snapshot.contacts).toHaveLength(1);
        expect(snapshot.fields.find(f => f.id === "Depth")!.value).toBe(depth);
        expect(rescanned).toHaveLength(0);
    } finally {
        scan.mockRestore();
        sim.dispose();
    }
});

test("a newly assigned settlement role still rejects a negative length sample", () => {
    const doc = snowLandingDocument();
    grid(doc, [0, -0.01]);
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "imposed", evaluate: () => ({
            sessionLinks: [...sampleContact(), {
                id: "depth", definition: "physics.contactField", ini: "Contact01", fin: "Alias", values: { role: "settlement" },
            }],
        }) }],
    });
    const initial = sim.read();
    expect(sim.step(0.002).report.diagnostics[0]?.code).toBe("INVALID_FIELD_VALUE");
    expect(sim.read()).toBe(initial);
    sim.dispose();
});
