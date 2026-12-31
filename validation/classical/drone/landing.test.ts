/**
 * Checks the drone's free fall, impact, friction and equilibrium against mechanical predictions.
 * Snow settlement must stay bounded in each loaded cell and persist after lift-off.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowCompactionDocument, snowLandingDocument } from "./snow-landing.js";

function settlement(snapshot: ISimulationSnapshot): number {
    const field = snapshot.fields.find(f => f.bindings.some(b => b.ownerId === "Neige01" && b.role === "settlement"));
    if (typeof field?.value !== "number") throw new Error("Missing uniform snow settlement");
    return field.value;
}

test("the support starts above the snow and first impact converges to the ballistic solution", () => {
    const compiled = compileModel(createPhysicsSchema(), snowLandingDocument());
    const ballisticTime = (Math.sqrt(0.5 ** 2 + 2 * 9.81 * 0.1) - 0.5) / 9.81;
    const errors = [0.002, 0.0005, 0.000125].map(maxStep => {
        const sim = createSimulation(compiled, "Systeme01", { maxStep });
        const initial = sim.read();
        expect(initial.bodies[0].pose.position[2] - 0.1).toBeCloseTo(0.1, 12);
        expect(initial.contacts).toEqual([]);
        expect(initial.interfaces).toEqual([{ id: "Surface01", area: 4, coveredArea: 0, exposedArea: 4 }]);
        const free = sim.step(0.09);
        expect(free.report.ok).toBe(true);
        expect(free.snapshot.contacts).toHaveLength(0);
        expect(free.snapshot.bodies[0].velocity[2]).toBeCloseTo(-0.5 - 9.81 * 0.09, 10);
        let state = free.snapshot;
        while (!state.contacts.length && state.clockSeconds < 0.11) {
            const result = sim.step(maxStep);
            if (!result.report.ok) throw new Error(JSON.stringify(result.report.diagnostics));
            state = result.snapshot;
        }
        expect(state.contacts[0]).toMatchObject({
            bodyId: "Corps01", supportId: "Appui01", interfaceId: "Surface01", area: 0.01,
        });
        expect(state.contacts[0].normalForce).toBeGreaterThan(0);
        sim.dispose();
        return Math.abs(state.clockSeconds - ballisticTime);
    });
    expect(errors[1]).toBeLessThan(errors[0]);
    expect(errors[2]).toBeLessThan(errors[1]);
    expect(errors[2]).toBeLessThan(0.000125);
});

test("damped impact dissipates energy and converges to the static normal force and pressure", () => {
    const compiled = compileModel(createPhysicsSchema(), snowLandingDocument());
    const episodes: (string | undefined)[] = [];
    const sim = createSimulation(compiled, "Systeme01", {
        laws: [{ id: "observe", evaluate(view) {
            const id = view.contacts[0]?.id;
            if (id !== episodes.at(-1)) episodes.push(id);
            return {};
        } }],
    });
    const fine = createSimulation(compiled, "Systeme01", { maxStep: 0.0005 });
    const impact = sim.step(0.16), refined = fine.step(0.16);
    expect(impact.report.ok && refined.report.ok).toBe(true);
    expect(impact.report.balance.dissipatedEnergy).toBeGreaterThan(0);
    expect(Math.abs(refined.report.balance.energyResidual)).toBeLessThan(Math.abs(impact.report.balance.energyResidual));
    expect(impact.snapshot.contacts[0].normalForce).toBeGreaterThan(19.62);
    const resting = sim.step(2);
    expect(resting.report.ok).toBe(true);
    const { contacts, bodies, interfaces } = resting.snapshot;
    expect(contacts).toHaveLength(1);
    expect(contacts[0]).not.toHaveProperty("active");
    expect(episodes).toEqual([impact.snapshot.contacts[0].id, undefined, contacts[0].id]);
    expect(contacts[0].id).not.toBe(impact.snapshot.contacts[0].id);
    expect(contacts[0].patchId).toBe(impact.snapshot.contacts[0].patchId);
    expect(contacts[0].normalForce).toBeCloseTo(19.62, 3);
    expect(contacts[0].pressure).toBeCloseTo(1962, 1);
    expect(contacts[0].gap).toBeCloseTo(-0.00981, 6);
    expect(bodies[0].pose.position[2]).toBeCloseTo(0.09019, 6);
    expect(bodies[0].velocity[2]).toBeCloseTo(0, 5);
    expect(settlement(resting.snapshot)).toBe(0);
    // The local reaction and conduction share a single support area.
    expect(interfaces[0]).toMatchObject({ area: 4, coveredArea: 0.01, exposedArea: 3.99 });
    fine.dispose();
    sim.dispose();
});

test.each([
    { pressure: 200, rate: 0 },
    { pressure: 1200, rate: 0.002 },
    { pressure: 3200, rate: 0.01 },
])("the first increment at $pressure Pa respects yield pressure, viscosity and the rate cap", ({ pressure, rate }) => {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    const penetration = pressure * 0.01 / 2000;
    body.initialPose = { position: [0, 0, 0.1 - penetration], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const dt = 0.0005;
    expect(sim.read().contacts[0].pressure).toBeCloseTo(pressure, 8);
    const { report, snapshot } = sim.step(dt);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    expect(settlement(snapshot)).toBeCloseTo(rate * dt, 12);
    sim.dispose();
});

test("snow compacts at a bounded rate and stops at the constitutive limit", () => {
    const doc = snowCompactionDocument();
    const compiled = compileModel(createPhysicsSchema(), doc);
    const sim = createSimulation(compiled, "Systeme01");
    const initial = sim.read();
    expect(settlement(initial)).toBe(0);
    let depth = 0;
    for (const duration of [0.12, 0.04, 0.1, 0.5, 1, 1, 1, 1]) {
        const { report, snapshot } = sim.step(duration);
        expect(report.ok).toBe(true);
        const next = settlement(snapshot);
        expect(next).toBeGreaterThan(0);
        expect(next).toBeGreaterThanOrEqual(depth);
        expect(next - depth).toBeLessThanOrEqual(0.01 * duration + 1e-12);
        expect(next).toBeLessThanOrEqual(0.02);
        depth = next;
    }
    expect(depth).toBeCloseTo(0.02, 10);
    expect(sim.read().bodies[0].pose.position[2]).toBeCloseTo(0.09019 - depth, 5);
    expect(sim.reset()).toEqual(initial);
    expect(compiled.instantiate().toDocument()).toEqual(doc);
    sim.dispose();
});

test("two pads compact separate snow cells according to their respective pressures", () => {
    const doc = snowCompactionDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.094], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    const [pad] = body.supports as ISupport[];
    body.supports = [
        { ...pad, id: "Left", centerBody: [-0.2, 0, -0.1] },
        { ...pad, id: "Right", centerBody: [0.2, 0, -0.1], patchArea: 0.005 },
    ];
    doc.nodes.push({
        id: "Depth", definition: "physics.Field",
        values: {
            quantityKind: "Length", unit: "m", componentShape: [], initialValue: [0, 0, 0, 0, 0],
            sampling: { kind: "regularGrid", counts: [5, 1], origin: [-0.4, 0], spacing: [0.2, 1], interpolation: "nearest" },
        },
    });
    doc.links.push(
        { id: "OnPlane", definition: "physics.fieldOn", ini: "Depth", fin: "Surface01" },
        { id: "Snow", definition: "physics.representationField", ini: "Neige01", fin: "Depth", values: { role: "settlement" } },
        { id: "Plane", definition: "physics.interfaceField", ini: "Surface01", fin: "Depth", values: { role: "settlement" } },
    );
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const initial = sim.read();
    // Both forces start at 12 N. The corresponding 1200 and 2400 Pa cause 1 and 4 micrometres of settlement.
    const { report, snapshot } = sim.step(0.0005);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    const depth = snapshot.fields.find(f => f.id === "Depth")!;
    expect(depth.value).toEqual([0, expect.closeTo(1e-6, 12), 0, expect.closeTo(4e-6, 12), 0]);
    expect(initial.fields.find(f => f.id === "Depth")!.value).toEqual([0, 0, 0, 0, 0]);
    const left = snapshot.contacts.find(c => c.supportId === "Left")!;
    const right = snapshot.contacts.find(c => c.supportId === "Right")!;
    expect(left.patchId).not.toBe(right.patchId);
    expect(left.contactPoint[2]).toBeCloseTo(-1e-6, 12);
    expect(right.contactPoint[2]).toBeCloseTo(-4e-6, 12);
    expect(snapshot.interfaces[0].coveredArea).toBeCloseTo(0.015, 12);
    sim.dispose();
});

test("lift-off releases the patch and preserves the medium's settlement below saturation", () => {
    const compiled = compileModel(createPhysicsSchema(), snowCompactionDocument());
    const sim = createSimulation(compiled, "Systeme01");
    const initial = sim.read();
    const before = sim.step(1).snapshot;
    expect(settlement(before)).toBeGreaterThan(0);
    const lift = sim.step(0.1, [{ bodyId: "Corps01", force: [0, 0, 60] }]);
    expect(lift.report.ok).toBe(true);
    expect(lift.snapshot.bodies[0].velocity[2]).toBeGreaterThan(0);
    expect(lift.snapshot.contacts).toEqual([]);
    expect(before.contacts).toHaveLength(1);
    expect(lift.snapshot.interfaces[0]).toMatchObject({ coveredArea: 0, exposedArea: 4 });
    // While the pad unloads it can still compress the snow, but after separation no further growth is possible.
    const depth = settlement(lift.snapshot);
    expect(depth).toBeGreaterThanOrEqual(settlement(before));
    expect(depth).toBeLessThan(0.02);
    const coasting = sim.step(0.02);
    expect(coasting.report.ok).toBe(true);
    expect(coasting.snapshot.contacts).toEqual([]);
    expect(settlement(coasting.snapshot)).toBe(depth);
    expect(sim.reset()).toEqual(initial);
    expect(settlement(lift.snapshot)).toBe(depth);
    sim.dispose();
});

test("a central sphere and a point at the same lowest height land identically", () => {
    const doc = snowLandingDocument();
    const supports = doc.nodes.find(n => n.id === "Corps01")!.values!.supports as ISupport[];
    supports[0] = { ...supports[0], kind: "sphere", centerBody: [0, 0, -0.06], radius: 0.04 };
    const schema = createPhysicsSchema();
    const point = createSimulation(compileModel(schema, snowLandingDocument()), "Systeme01");
    const sphere = createSimulation(compileModel(schema, doc), "Systeme01");
    const reference = point.step(0.12), actual = sphere.step(0.12);
    expect(reference.report.ok && actual.report.ok).toBe(true);
    const contact = actual.snapshot.contacts[0];
    expect(actual.snapshot.contacts).toHaveLength(1);
    expect(contact.normalForce).toBeCloseTo(reference.snapshot.contacts[0].normalForce, 9);
    expect(contact.contactPoint[2]).toBeCloseTo(0, 12);
    expect(contact.gap).toBeCloseTo(reference.snapshot.contacts[0].gap, 12);
    expect(actual.snapshot.bodies[0].pose.position[2]).toBeCloseTo(reference.snapshot.bodies[0].pose.position[2], 12);
    point.dispose();
    sphere.dispose();
});

test.each([2, 0.01])("friction at %s m/s brakes the pad and applies its moment on the same substep", speed => {
    const doc = snowLandingDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.099], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [speed, 0, -0.5];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const dt = 0.0005;
    const { report, snapshot } = sim.step(dt);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    const { velocity, angularVelocity } = snapshot.bodies[0];
    const normal = 2000 * 0.001 + 30 * 0.5;
    const drag = 0.4 * normal * speed / Math.max(speed, 0.02);
    expect(velocity[0]).toBeCloseTo(speed - dt * drag / 2, 10);
    expect(velocity[2]).toBeCloseTo(-0.5 + dt * (normal / 2 - 9.81), 10);
    expect(angularVelocity[1]).toBeGreaterThan(0);
    expect(angularVelocity[0]).toBe(0);
    expect(angularVelocity[2]).toBe(0);
    expect(snapshot.contacts[0].tangentialForce[0]).toBeLessThan(0);
    sim.dispose();
});

test("off-centre support limits the stable step using translation and rotation", () => {
    const doc = snowLandingDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.099], orientation: [0, 0, 0, 1] };
    const supports = body.supports as ISupport[];
    supports[0] = { ...supports[0], centerBody: [0.5, 0, -0.1] };
    const compiled = compileModel(createPhysicsSchema(), doc);
    const sim = createSimulation(compiled, "Systeme01");
    // mEff = 1 / (1 / 2 + 0.5² / 0.1) = 1/3 kg. The spring caps h at 1.291 ms.
    const accepted = sim.step(0.002);
    expect(accepted.report.ok).toBe(true);
    expect(accepted.report.substeps).toBeGreaterThanOrEqual(2);
    expect(accepted.snapshot.bodies[0].angularVelocity[1]).toBeLessThan(0);
    const restricted = createSimulation(compiled, "Systeme01", { minStep: 0.0015 });
    const initial = restricted.read();
    const rejected = restricted.step(0.002);
    expect(rejected.report).toMatchObject({ ok: false, acceptedDuration: 0, diagnostics: [{ code: "MIN_STEP" }] });
    expect(rejected.snapshot).toBe(initial);
    sim.dispose();
    restricted.dispose();
});

test("overlapping supports reject the complete request including the free fall before impact", () => {
    const doc = snowCompactionDocument();
    const supports = doc.nodes.find(n => n.id === "Corps01")!.values!.supports as ISupport[];
    supports.push({ ...supports[0], id: "Duplicate" });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const initial = sim.read();
    const rejected = sim.step(0.14);
    expect(rejected.report).toMatchObject({
        ok: false, acceptedDuration: 0, revision: 0, diagnostics: [{ code: "OVERLAPPING_CONTACTS" }],
    });
    expect(rejected.report.substeps).toBeGreaterThan(1);
    expect(rejected.snapshot).toBe(initial);
    expect(sim.read()).toBe(initial);
    expect(settlement(initial)).toBe(0);
    expect(sim.step(0.05).report.ok).toBe(true);
    sim.dispose();
});
