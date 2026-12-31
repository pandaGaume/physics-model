/**
 * An evaluator observing a Bell pair leaves the drone's partition, energy balance and
 * work budget unchanged, including near floating-point boundaries of the thermal step.
 */
import { expect, test } from "vitest";
import { compileModel } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationLaw } from "@cyanmycelium/physics-model/classical";
import { snowCompactionDocument, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function equilibrium(coefficient: number) {
    const drone = snowLandingDocument(), bell = createBellDocument();
    drone.nodes.push(...bell.nodes);
    drone.links.push(...bell.links);
    const body = drone.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0, 0, 0];
    Object.assign(drone.nodes.find(n => n.id === "Conduction01")!.values!.parameters as object, { coefficient });
    return compileModel(createBellSchema(), drone);
}

function compare(coefficient: number, duration: number, maxSubsteps: number) {
    const compiled = equilibrium(coefficient);
    function run(laws: ISimulationLaw[]) {
        const sim = createSimulation(compiled, "Systeme01", { maxSubsteps, laws });
        const result = sim.step(duration);
        sim.dispose();
        return result;
    }
    const expected = run([]);
    expect(expected.report).toMatchObject({ ok: true, substeps: maxSubsteps, acceptedDuration: duration });
    expect(run([{ id: "empty", evaluate: () => ({}) }])).toEqual(expected);
    const times = new Set<number>();
    let queries = 0;
    const observed = run([{ id: "bell", evaluate(view) {
        queries += view.outgoing("QubitA", "quantum.factor").length;
        times.add(view.clockSeconds);
        return {};
    } }]);
    expect(observed).toEqual(expected);
    expect(times.size).toBe(maxSubsteps);
    // At most one observation can precede a strictly smaller retry at the initial clock.
    expect(queries).toBeGreaterThanOrEqual(maxSubsteps);
    expect(queries).toBeLessThanOrEqual(maxSubsteps + 1);
    return observed;
}

test("two one-millisecond thermal steps fit a two-attempt budget with a Bell probe", () => {
    const { snapshot } = compare(2.5e6, 0.002, 2);
    const pad = snapshot.fields.find(f => f.bindings.some(b => b.ownerId === "Patin01" && b.role === "temperature"));
    expect(pad!.value).toBeCloseTo(280.2125, 10);
});

test("46 frames at 60 Hz need the same 736 steps whether added or divided", () => {
    let accumulated = 0;
    for (let frame = 0; frame < 46; frame++) accumulated += 1 / 60;
    expect(accumulated).toBeGreaterThan(46 / 60);
    const direct = compare(2.4e6, 46 / 60, 736);
    const summed = compare(2.4e6, accumulated, 736);
    expect(summed.snapshot.bodies[0].pose).toEqual(direct.snapshot.bodies[0].pose);
    expect(summed.snapshot.bodies[0].velocity[2]).toBeCloseTo(direct.snapshot.bodies[0].velocity[2], 14);
    expect(summed.report.balance.thermalEnergyChange).toBeCloseTo(direct.report.balance.thermalEnergyChange, 12);
});

test("a duration genuinely above the rounded boundary still requires another step", () => {
    compare(2.5e6, 0.002 * (1 + 64 * Number.EPSILON), 3);
});

test("refining a moving pad charges only real contributions and does not compact or heat the snow twice", () => {
    const doc = snowCompactionDocument(), bell = createBellDocument();
    const values = (id: string) => doc.nodes.find(n => n.id === id)!.values!;
    values("Gravite").initialValue = [0, 0, 0];
    values("Corps01").initialPose = { position: [0.00025, 0, 0.089], orientation: [0, 0, 0, 1] };
    values("Corps01").initialVelocity = [0.5, 0, 0];
    Object.assign(values("Reaction01").parameters as object, { damping: 0, friction: 0 });
    doc.nodes.push({ id: "depth", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [], initialValue: [0.005, 0.005, 0, 0, 0, 0, 0],
        sampling: { kind: "regularGrid", counts: [7, 1], origin: [0, 0], spacing: [0.0005, 1], interpolation: "linear" },
    } });
    doc.links.push(
        { id: "grid", definition: "physics.fieldOn", ini: "depth", fin: "Surface01" },
        { id: "snow", definition: "physics.representationField", ini: "Neige01", fin: "depth", values: { role: "settlement" } },
    );
    const alone = createSimulation(compileModel(createBellSchema(), doc), "Systeme01");
    const expected = alone.step(0.002);
    expect(expected.report.ok).toBe(true);
    expect(expected.report.substeps).toBeGreaterThan(1);
    expect(expected.report.balance.dissipatedEnergy).toBeGreaterThan(0);
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "included", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    const model = compileModel(createBellSchema(), doc);
    let queries = 0, firstAccepted = 0;
    const probe = createSimulation(model, "Systeme01", { maxSubsteps: expected.report.substeps,
        laws: [{ id: "bell", evaluate(view, dt) {
            if (view.clockSeconds === 0) firstAccepted = dt;
            queries += view.outgoing("QubitA", "quantum.factor").length;
            return {};
        } }],
    });
    expect(probe.step(0.002)).toEqual(expected);
    expect(queries).toBeGreaterThan(expected.report.substeps);
    const heater: ISimulationLaw = { id: "heat", evaluate: view => ({
        fieldRates: [{ fieldId: view.fieldId("Patin01", "temperature")!, rate: 1 }],
    }) };
    const heated = createSimulation(model, "Systeme01", { laws: [heater] });
    const { report, snapshot } = heated.step(0.002);
    expect(report.ok).toBe(true);
    expect(report.substeps).toBe(queries);
    expect(report.balance.externalHeat).toBeCloseTo(0.2, 12);
    expect(report.balance.thermalEnergyChange).toBeCloseTo(0.2, 12);
    expect(snapshot.bodies).toEqual(expected.snapshot.bodies);
    const depth = snapshot.fields.find(f => f.id === "depth");
    expect(depth).toEqual(expected.snapshot.fields.find(f => f.id === "depth"));
    // Start at the first accepted step size. Subsequent compaction can tighten the bound again.
    const replay = createSimulation(model, "Systeme01", { laws: [heater], maxStep: firstAccepted });
    const direct = replay.step(0.002);
    expect(direct.report.substeps).toBeLessThan(report.substeps);
    expect(direct.snapshot).toEqual(snapshot);
    expect(direct.report.balance).toEqual(report.balance);
    for (const session of [alone, probe, heated, replay]) session.dispose();
});

test("a slope at a frame boundary refines just the affected intervals with or without a Bell probe", () => {
    const doc = snowLandingDocument(), bell = createBellDocument();
    const values = (id: string) => doc.nodes.find(n => n.id === id)!.values!;
    values("Gravite").initialValue = [0, 0, 0];
    values("Corps01").initialPose = { position: [0.00025, 0, 0.089], orientation: [0, 0, 0, 1] };
    values("Corps01").initialVelocity = [0.5, 0, 0];
    Object.assign(values("Reaction01").parameters as object, { damping: 0, friction: 0 });
    values("Conduction01").enabled = false;
    doc.nodes.push({ id: "depth", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [],
        initialValue: [0.01, 0.01, 0.01, ...new Array<number>(1997).fill(0)],
        sampling: { kind: "regularGrid", counts: [2000, 1], origin: [0, 0], spacing: [0.0005, 1], interpolation: "nearest" },
    } });
    doc.links.push(
        { id: "grid", definition: "physics.fieldOn", ini: "depth", fin: "Surface01" },
        { id: "snow", definition: "physics.representationField", ini: "Neige01", fin: "depth", values: { role: "settlement" } },
    );
    const alone = createSimulation(compileModel(createBellSchema(), doc), "Systeme01");
    const reference = alone.step(2.16);
    expect(reference.report.ok).toBe(true);
    expect(reference.report.substeps).toBeLessThan(1400);
    expect(Math.abs(reference.report.balance.energyResidual)).toBeLessThan(0.002);
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "included", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    const model = compileModel(createBellSchema(), doc);
    let tail = 0, queries = 0;
    const probe = createSimulation(model, "Systeme01", {
        maxSubsteps: reference.report.substeps,
        laws: [{ id: "observe", evaluate(view, dt) {
            queries += view.outgoing("QubitA", "quantum.factor").length;
            if (view.clockSeconds >= 0.006 && dt === 0.002) tail++;
            return {};
        } }],
    });
    expect(probe.step(2.16)).toEqual(reference);
    expect(queries).toBeGreaterThanOrEqual(reference.report.substeps);
    expect(tail).toBeGreaterThan(1070);
    const short = createSimulation(model, "Systeme01", { maxSubsteps: 250 });
    const result = short.step(0.04);
    expect(result.report.ok).toBe(true);
    const tight = createSimulation(model, "Systeme01", { maxSubsteps: result.report.substeps - 1 });
    const initial = tight.read();
    const failed = tight.step(0.04);
    expect(failed.report.diagnostics[0].code).toBe("MAX_SUBSTEPS");
    expect(failed.snapshot).toBe(initial);
    for (const sim of [alone, probe, short, tight]) sim.dispose();
});
