/**
 * Exercises transient OLINK lifetimes as a pad slides between snow cells and takes off.
 * Old snapshots keep their own endpoints and new links cannot silently target an expired probe.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelLink, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowCompactionDocument } from "./snow-landing.js";

function sliding(position = [0.049, 0, 0.09019], velocity = [2, 0, 0], samples = [0, 0, 0]) {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position, orientation: [0, 0, 0, 1] };
    body.initialVelocity = velocity;
    doc.nodes.push({ id: "Depth", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [], initialValue: samples,
        sampling: { kind: "regularGrid", counts: [3, 1], origin: [0, 0], spacing: [0.1, 1], interpolation: "linear" },
    } });
    doc.links.push(
        { id: "grid", definition: "physics.fieldOn", ini: "Depth", fin: "Surface01" },
        { id: "depth", definition: "physics.representationField", ini: "Neige01", fin: "Depth", values: { role: "settlement" } },
    );
    return doc;
}

test("a probe and its dependants survive a cell crossing and expire at lift-off", () => {
    const schema = createPhysicsSchema();
    schema.link("app.probe", "physics.RigidBody", "physics.contact", { transient: true });
    schema.link("app.follow", "physics.RigidBody", "app.probe", { transient: true });
    schema.link("app.other", "physics.RigidBody", "physics.Interface", { transient: true });
    const compiled = compileModel(schema, sliding([0.049, 0, 0.098], [2, 0, 1.5]));
    const control = createSimulation(compiled, "Systeme01");
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const follow: IModelLink = { id: "follow", definition: "app.follow", ini: "Corps01", fin: "sense" };
    const sim = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "observe", evaluate(view) {
            seen.push(view);
            if (seen.length === 1) {
                return { sessionLinks: [
                    follow,
                    { id: "sense", definition: "app.probe", ini: "Corps01", fin: view.contacts[0].id },
                    { id: "keep", definition: "app.other", ini: "Corps01", fin: "Surface01" },
                ] };
            }
            if (seen.length === 5) return { sessionLinks: [follow] };
            return {};
        } }],
    });
    for (const duration of [0.0002, 0.0008, 0.001, 0.001]) {
        const actual = sim.step(duration);
        expect(actual.report.ok).toBe(true);
        expect(actual).toEqual(control.step(duration));
    }
    const before = seen[1], after = seen[2], detached = seen[3];
    const { id, patchId } = before.contacts[0];
    expect(before.contacts[0].contactPoint[0]).toBeLessThan(0.05);
    expect(after.contacts[0].contactPoint[0]).toBeGreaterThan(0.05);
    for (const view of [before, after]) {
        expect(view.contacts[0]).toMatchObject({ id, patchId });
        expect(view.incoming(id, "app.probe")[0].id).toBe("sense");
        expect(view.incoming("sense")[0].id).toBe("follow");
    }
    expect(detached.contacts).toEqual([]);
    expect(detached.resolve(id)).toBeUndefined();
    expect(detached.outgoing("Corps01", "physics.contact")).toEqual([]);
    expect(detached.incoming("Surface01", "physics.contact")).toEqual([]);
    expect(detached.resolve("sense")).toBeUndefined();
    expect(detached.resolve("follow")).toBeUndefined();
    expect(detached.resolve("keep")).toBeDefined();
    const published = sim.read();
    expect(sim.step(0.001).report.diagnostics[0].code).toBe("INVALID_ENDPOINT");
    expect(sim.read()).toBe(published);
    sim.dispose();
    control.dispose();
});

test("lift-off retires only measures that lose a required incoming or outgoing target", () => {
    const schema = createPhysicsSchema();
    schema.link("app.measure", "physics.RigidBody", "physics.Interface", { transient: true });
    const target = schema.link("app.target", "app.measure", "physics.contact", { transient: true, minOut: 1 });
    schema.link("app.read", "app.measure", "physics.contact", { transient: true }).extends = [target];
    schema.link("app.track", "app.measure", "physics.contact", { transient: true }).extends = [target];
    schema.link("app.log", "physics.RigidBody", "physics.Interface", { transient: true });
    schema.link("app.entry", "app.measure", "app.log", { transient: true, minIn: 1 });
    const doc = sliding([0.01, 0, 0.098], [0, 0, 1.5]);
    const pads = doc.nodes.find(n => n.id === "Corps01")!.values!.supports as ISupport[];
    pads.push({ ...pads[0], id: "lower", centerBody: [0.16, 0, -0.104] });
    const compiled = compileModel(schema, doc);
    const control = createSimulation(compiled, "Systeme01");
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compiled, "Systeme01", { laws: [{ id: "observer", evaluate(view) {
        seen.push(view);
        if (view.revision) return {};
        const upper = view.contacts.find(c => c.supportId === "Appui01")!.id;
        const lower = view.contacts.find(c => c.supportId === "lower")!.id;
        return { sessionLinks: [
            { id: "log", definition: "app.log", ini: "Corps01", fin: "Surface01" },
            { id: "entry", definition: "app.entry", ini: "single", fin: "log" },
            { id: "single", definition: "app.measure", ini: "Corps01", fin: "Surface01" },
            { id: "first", definition: "app.read", ini: "single", fin: upper },
            { id: "both", definition: "app.measure", ini: "Corps01", fin: "Surface01" },
            { id: "second", definition: "app.read", ini: "both", fin: upper },
            { id: "third", definition: "app.track", ini: "both", fin: lower },
        ] };
    } }] });
    for (const dt of [0.0005, 0.001, 0.0005]) {
        const result = sim.step(dt);
        expect(result.report.diagnostics).toEqual([]);
        expect(result).toEqual(control.step(dt));
    }
    for (const id of ["single", "first", "second", "entry", "log"]) {
        expect(seen[1].resolve(id)).toBeDefined();
        expect(seen[2].resolve(id)).toBeUndefined();
    }
    expect(seen[2].outgoing("both", "app.target").map(link => link.id)).toEqual(["third"]);
    expect(seen[2].contacts.map(c => c.supportId)).toEqual(["lower"]);
    expect(seen[2].outgoing("both", "app.target")[0].ofin).toBe(seen[2].resolve(seen[2].contacts[0].id));
    sim.dispose();
    control.dispose();
});

test("the snow keeps its elevation after separation and only earlier views retain the contact", () => {
    const doc = sliding([0.05, 0, 0.098], [0, 0, 1.5], [0, 0.002, 0]);
    const views: IReadonlyPhysicalSnapshot[] = [];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "observe", evaluate(view) { views.push(view); return {}; } }],
    });
    const lift = sim.step(0.002);
    expect(lift.report.ok).toBe(true);
    expect(lift.snapshot.contacts).toEqual([]);
    expect(lift.snapshot.transfers).toEqual([]);
    const depth = views[0].sampleField("Depth", [0.05, 0]) as number;
    expect(depth).toBeCloseTo(0.001, 12);
    expect(lift.snapshot.bodies[0].pose.position[2] - 0.1 + depth).toBeCloseTo(0.00196076, 12);
    expect(sim.step(0.006).report.ok).toBe(true);
    sim.reset();
    const [grounded, ...airborne] = views;
    const c = grounded.contacts[0];
    expect(grounded.getProperty(c.id, "physics.contact.gap")).toBe(c.gap);
    const transfers = grounded.incoming(c.id, "physics.transferOnContact");
    expect(transfers).toHaveLength(2);
    expect(grounded.outgoing("Corps01", "physics.contact")[0]).toBe(grounded.resolve(c.id));
    expect(airborne.length).toBeGreaterThan(0);
    for (const view of airborne) {
        expect(view.sampleField("Depth", [0.05, 0])).toBe(depth);
        expect(view.resolve(c.id)).toBeUndefined();
        expect(view.outgoing("Corps01", "physics.contact")).toEqual([]);
        for (const transfer of transfers) expect(view.resolve(transfer.id)).toBeUndefined();
    }
    sim.dispose();
});

test("a departed pad can leave a grid without extrapolating settlement", () => {
    const doc = sliding([0.199, 0, 0.098], [2, 0, 1.5], [0, 0, 0.001]);
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.002);
    expect(report.ok).toBe(true);
    expect(snapshot.bodies[0].pose.position[0]).toBeGreaterThan(0.2);
    expect(snapshot.contacts).toEqual([]);
    expect(snapshot.fields.find(f => f.id === "Depth")!.value).toEqual([0, 0, 0.001]);
    sim.dispose();
});
