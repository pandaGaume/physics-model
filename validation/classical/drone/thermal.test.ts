/**
 * Measures conduction, exposed area and friction heating on the reference landing.
 * Each Euler update uses the initial flux. A published view reports the new flux.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelDocument, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowCompactionDocument, snowLandingDocument } from "./snow-landing.js";

function temperature(snapshot: ISimulationSnapshot, medium: string): number {
    const field = snapshot.fields.find(f => f.bindings.some(b => b.ownerId === medium && b.role === "temperature"));
    if (typeof field?.value !== "number") throw new Error("Missing temperature for " + medium);
    return field.value;
}

function conduction(snapshot: ISimulationSnapshot, id = "Conduction01") {
    const transfer = snapshot.transfers.find(t => t.id === id);
    if (transfer?.kind !== "thermalConductance") throw new Error("Missing thermal transfer " + id);
    return transfer;
}

function rest(doc: IModelDocument, speed = 0) {
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [speed, 0, 0];
    return body;
}

test("the first contact conducts 15 W and the unloaded pad no longer heats the snow", () => {
    const doc = snowCompactionDocument();
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const initial = sim.read();
    expect(initial.transfers).toEqual([]);
    const free = sim.step(0.09);
    expect(free.report.ok).toBe(true);
    expect(free.snapshot.transfers).toEqual([]);
    let impact = free.snapshot;
    while (!impact.contacts.length && impact.clockSeconds < 0.11) {
        const next = sim.step(0.002);
        expect(next.report.ok).toBe(true);
        impact = next.snapshot;
    }
    expect(temperature(impact, "Patin01")).toBe(293.15);
    expect(temperature(impact, "Neige01")).toBe(263.15);
    const first = conduction(impact);
    expect(first).toMatchObject({
        sourceId: "Patin01", destinationId: "Neige01", contactId: impact.contacts[0].id, area: 0.01,
    });
    expect(first.heatFlow).toBeCloseTo(15, 12);
    expect(Object.isFrozen(first)).toBe(true);
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    expect(report.balance.dissipatedEnergy).toBeGreaterThan(0);
    expect(report.balance.frictionHeat).toBe(0);
    // Only sliding heats both media. Compaction and normal damping remain mechanical losses.
    expect(temperature(snapshot, "Patin01")).toBeCloseTo(293.15 - 0.03 / 100, 11);
    expect(temperature(snapshot, "Neige01")).toBeCloseTo(263.15 + 0.03 / 1000, 11);
    expect(report.balance.thermalEnergyChange).toBeCloseTo(0, 12);
    expect(conduction(snapshot).heatFlow).toBeCloseTo(0.5 * (30 - 0.00033), 11);
    expect(sim.step(1).report.ok).toBe(true);
    const lift = sim.step(0.1, [{ bodyId: "Corps01", force: [0, 0, 60] }]);
    expect(lift.report.ok).toBe(true);
    expect(lift.snapshot.contacts).toEqual([]);
    expect(lift.snapshot.transfers).toEqual([]);
    const coast = sim.step(0.02);
    expect(coast.report.ok).toBe(true);
    for (const id of ["Patin01", "Neige01"]) {
        expect(temperature(coast.snapshot, id)).toBe(temperature(lift.snapshot, id));
    }
    expect(sim.reset()).toEqual(initial);
    expect(conduction(impact).heatFlow).toBeCloseTo(15, 12);
    sim.dispose();
});

test("a thermostat reading another medium's field never redirects its heat to the field owner", () => {
    const doc = snowLandingDocument();
    rest(doc);
    doc.nodes.find(n => n.id === "Neige01")!.values!.thermalMode = "fixed";
    Object.assign(doc.nodes.find(n => n.id === "Air01")!.values!, {
        thermalMode: "lumped", thermalCapacity: 500, initialTemperature: 263.15,
    });
    doc.nodes.push({ id: "shared", definition: "physics.Field", values: {
        quantityKind: "Temperature", unit: "K", componentShape: [], initialValue: 263.15, sampling: { kind: "uniform" },
    } });
    doc.links.push({ id: "where", definition: "physics.fieldOn", ini: "shared", fin: "VolumeAir" });
    for (const id of ["Neige01", "Air01"]) doc.links.push({
        id: "read-" + id, definition: "physics.representationField", ini: id, fin: "shared", values: { role: "temperature" },
    });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.002);
    expect(report.ok).toBe(true);
    expect(temperature(snapshot, "Air01")).toBe(263.15);
    expect(report.balance.heatToThermostats).toBeCloseTo(0.03, 12);
    expect(report.balance.thermalEnergyChange).toBeCloseTo(-0.03, 12);
});

test.each([1, 4, 5, 50])("a removed contact releases its thermal bound for budget %i", maxSubsteps => {
    const doc = snowLandingDocument();
    rest(doc).collisionEnabled = false;
    Object.assign(doc.nodes.find(n => n.id === "Conduction01")!.values!.parameters as object, { coefficient: 2.5e6 });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        maxStep: 0.01, maxSubsteps,
        laws: [{ id: "host", evaluate: view => ({ sessionLinks: view.revision === 0 ? sampleContact() : [] }) }],
    });
    const active = sim.step(0.001);
    expect(active.report.ok).toBe(true);
    const removed = sim.step(0.005);
    expect(removed.report).toMatchObject({ ok: true, substeps: 1 });
    expect(removed.snapshot.transfers).toEqual([]);
    expect(removed.snapshot.bodies[0].pose.position[2]).toBeCloseTo(0.09019 - 9.81 * 0.005 ** 2, 14);
    expect(removed.snapshot.bodies[0].velocity[2]).toBeCloseTo(-9.81 * 0.005, 14);
    expect(temperature(removed.snapshot, "Patin01")).toBe(temperature(active.snapshot, "Patin01"));
});

test("the retained contact limits the step while only an explicit replacement charges the retry", () => {
    const doc = snowLandingDocument();
    rest(doc).collisionEnabled = false;
    Object.assign(doc.nodes.find(n => n.id === "Conduction01")!.values!.parameters as object, { coefficient: 2.5e6 });
    const model = compileModel(createPhysicsSchema(), doc);
    function run(maxSubsteps: number, maxStep: number, replace = false) {
        const sim = createSimulation(model, "Systeme01", {
            maxSubsteps, maxStep,
            laws: [{ id: "host", evaluate: view => view.revision && !replace ? {} : { sessionLinks: sampleContact() } }],
        });
        const before = sim.step(0.001).snapshot;
        const result = sim.step(0.005);
        sim.dispose();
        return { before, ...result };
    }
    const fixed = run(5, 0.001);
    const observed = run(5, 0.01);
    const retry = run(6, 0.01, true);
    expect(fixed.report).toMatchObject({ ok: true, substeps: 5 });
    expect(observed).toEqual(fixed);
    expect(retry.report).toMatchObject({ ok: true, substeps: 6 });
    expect(retry.snapshot).toEqual(fixed.snapshot);
    expect(retry.report.balance).toEqual(fixed.report.balance);
    const short = run(4, 0.01);
    expect(short.report).toMatchObject({ ok: false, acceptedDuration: 0, diagnostics: [{ code: "MAX_SUBSTEPS" }] });
    expect(short.snapshot).toBe(short.before);
    expect(Object.values(short.report.balance).every(n => n === 0)).toBe(true);
    expect(run(5, 0.01, true).report.diagnostics[0].code).toBe("MAX_SUBSTEPS");
});

test.each(["direct", "template"])("a prescribed %s exchange starts and stops with its actual local LINK", mode => {
    const doc = snowLandingDocument();
    rest(doc).collisionEnabled = false;
    if (mode === "direct") doc.links = doc.links.filter(link => link.id !== "ModeleConduction");
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate: view => ({ sessionLinks: view.revision === 0 ? sampleContact() : [] }) }],
    });
    const first = sim.step(0.002);
    expect(first.report.ok).toBe(true);
    expect(first.snapshot.transfers).toHaveLength(1);
    expect(conduction(first.snapshot).contactId).toBe("Contact01");
    expect(temperature(first.snapshot, "Patin01")).toBeCloseTo(293.1497, 11);
    expect(temperature(first.snapshot, "Neige01")).toBeCloseTo(263.15003, 11);
    const next = sim.step(0.002);
    expect(next.report.ok).toBe(true);
    expect(next.snapshot.transfers).toEqual([]);
    expect(temperature(next.snapshot, "Neige01")).toBe(temperature(first.snapshot, "Neige01"));
    sim.dispose();
});

test("a host can attach and remove a thermal OLINK while its automatic contact persists", () => {
    const doc = snowLandingDocument();
    rest(doc);
    doc.links = doc.links.filter(link => link.id !== "ModeleConduction");
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate: view => ({ sessionLinks: view.revision ? [] : [{
            id: "Direct", definition: "physics.transferOnContact", ini: "Conduction01", fin: view.contacts[0].id,
        }] }) }],
    });
    const contact = sim.read().contacts[0].id;
    expect(sim.read().transfers).toEqual([]);
    const first = sim.step(0.002);
    expect(first.report.ok).toBe(true);
    expect(conduction(first.snapshot).contactId).toBe(contact);
    expect(temperature(first.snapshot, "Neige01")).toBeCloseTo(263.15003, 11);
    const second = sim.step(0.002);
    expect(second.report.ok).toBe(true);
    expect(second.snapshot.contacts.map(c => c.id)).toEqual([contact]);
    expect(second.snapshot.transfers).toEqual([]);
    expect(temperature(second.snapshot, "Neige01")).toBe(temperature(first.snapshot, "Neige01"));
    sim.dispose();
});

function exposedSnow(coefficient: number) {
    const doc = snowLandingDocument();
    rest(doc).collisionEnabled = false;
    Object.assign(doc.nodes.find(n => n.id === "Air01")!.values!, { thermalMode: "fixed", initialTemperature: 273.15 });
    doc.nodes.push({
        id: "AirSnow", definition: "physics.Transfer",
        values: { kernelKind: "thermalConductance", parameters: { kind: "thermalConductance", coefficient } },
    });
    doc.links.push(
        { id: "Inclut-AirSnow", definition: "physics.includes", ini: "Systeme01", fin: "AirSnow" },
        { id: "Above", definition: "physics.transferSource", ini: "AirSnow", fin: "Air01" },
        { id: "Below", definition: "physics.transferDestination", ini: "AirSnow", fin: "Neige01" },
        { id: "Exposed", definition: "physics.transferOnInterface", ini: "AirSnow", fin: "Surface01", values: { mode: "exposed" } },
    );
    return doc;
}

test("observing an exposed surface preserves the budget and starting flux of each accepted step", () => {
    const compiled = compileModel(createPhysicsSchema(), exposedSnow(62500));
    const calls: number[] = [];
    const reference = createSimulation(compiled, "Systeme01", { maxSubsteps: 2 });
    const observed = createSimulation(compiled, "Systeme01", {
        maxSubsteps: 2, laws: [{ id: "meter", evaluate(view) {
            calls.push(conduction(view, "AirSnow").heatFlow);
            return {};
        } }],
    });
    const result = observed.step(0.002);
    expect(result).toEqual(reference.step(0.002));
    expect(result.report).toMatchObject({ ok: true, substeps: 2 });
    expect(calls.slice(-2)).toEqual([2500000, 1875000]);
    observed.dispose();
    reference.dispose();
});

test("a new patch may reduce exposed conductance enough to accept the requested step", () => {
    // At 2 ms the snow tolerates 125000 W/K. Covering 0.01 m² brings the total below that bound.
    const doc = exposedSnow(31280);
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        maxSubsteps: 1, minStep: 0.002, laws: [{ id: "host", evaluate: () => ({ sessionLinks: sampleContact() }) }],
    });
    expect(conduction(sim.read(), "AirSnow").area).toBe(4);
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    expect(conduction(snapshot, "AirSnow").area).toBeCloseTo(3.99, 12);
    expect(report.balance.thermalEnergyChange).toBeCloseTo(31280 * 3.99 * 10 * 0.002, 9);
    expect(report.balance.energyResidual).toBeCloseTo(0, 9);
    sim.dispose();
});

test("exposed snow and contact exchange use complementary areas and the same initial snow temperature", () => {
    const doc = exposedSnow(2);
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01", {
        laws: [{ id: "host", evaluate: view => ({ sessionLinks: view.revision === 0 ? sampleContact() : [] }) }],
    });
    expect(conduction(sim.read(), "AirSnow").heatFlow).toBeCloseTo(80, 11);
    const dt = 0.002;
    const { report, snapshot } = sim.step(dt);
    expect(report.ok).toBe(true);
    expect(conduction(snapshot, "AirSnow").area).toBeCloseTo(3.99, 12);
    expect(conduction(snapshot).area).toBeCloseTo(0.01, 12);
    const fromAir = 2 * 3.99 * 10 * dt;
    expect(temperature(snapshot, "Air01")).toBe(273.15);
    expect(temperature(snapshot, "Neige01")).toBeCloseTo(263.15 + (fromAir + 15 * dt) / 1000, 11);
    expect(report.balance.heatToThermostats).toBeCloseTo(-fromAir, 11);
    expect(report.balance.thermalEnergyChange).toBeCloseTo(fromAir, 11);
    const released = sim.step(dt);
    expect(released.report.ok).toBe(true);
    expect(released.snapshot.transfers).toHaveLength(1);
    expect(conduction(released.snapshot, "AirSnow").area).toBe(4);
    const flux = 2 * 4 * (273.15 - temperature(snapshot, "Neige01"));
    expect(released.report.balance.heatToThermostats).toBeCloseTo(-flux * dt, 11);
    sim.dispose();
});

test.each(["disabled", "outside"])("a transfer that is %s leaves both capacities insulated", mode => {
    const doc = snowLandingDocument();
    rest(doc);
    if (mode === "outside") doc.links = doc.links.filter(link => link.id !== "Inclut-Conduction01");
    else doc.nodes.find(n => n.id === "Conduction01")!.values!.enabled = false;
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.01);
    expect(report.ok).toBe(true);
    expect(snapshot.contacts).toHaveLength(1);
    expect(snapshot.transfers).toEqual([]);
    expect(temperature(snapshot, "Patin01")).toBe(293.15);
    expect(temperature(snapshot, "Neige01")).toBe(263.15);
    sim.dispose();
});

test("the unheated pad's share remains an explicit mechanical loss", () => {
    const doc = snowLandingDocument();
    rest(doc, 0.005);
    doc.nodes.find(n => n.id === "Conduction01")!.values!.enabled = false;
    doc.nodes.find(n => n.id === "Patin01")!.values!.thermalMode = "none";
    Object.assign(doc.nodes.find(n => n.id === "Reaction01")!.values!.parameters as object, { heatFractionBody: 0.25 });
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report } = sim.step(0.002);
    expect(report.ok).toBe(true);
    const { frictionHeat, thermalEnergyChange, dissipatedEnergy, nonThermalDissipation } = report.balance;
    expect(dissipatedEnergy).toBeGreaterThan(0);
    expect(frictionHeat).toBeCloseTo(0.75 * dissipatedEnergy, 13);
    expect(nonThermalDissipation).toBeCloseTo(0.25 * dissipatedEnergy, 13);
    expect(thermalEnergyChange).toBeCloseTo(frictionHeat, 13);
});

test.each([1, 2])("the %i-pad friction heat equals the accepted impulse work, split once per support", count => {
    const doc = snowLandingDocument();
    const speed = 0.005;
    const body = rest(doc, speed);
    if (count === 2) {
        const [pad] = body.supports as ISupport[];
        body.initialPose = { position: [0, 0, 0.1 - 19.62 / 4000], orientation: [0, 0, 0, 1] };
        body.supports = [
            { ...pad, id: "Left", centerBody: [-0.1, 0, -0.1] },
            { ...pad, id: "Right", centerBody: [0.1, 0, -0.1], mediumId: "Patin02" },
        ];
        // The second pad is thermostated. Symmetry gives both pads the same share of sliding work.
        doc.nodes.push({
            id: "Patin02", definition: "physics.SolidMedium", values: { thermalMode: "fixed", initialTemperature: 270 },
        });
        doc.links.push(
            { id: "Inclut-Patin02", definition: "physics.includes", ini: "Systeme01", fin: "Patin02" },
            { id: "Patin02Occupe", definition: "physics.occupies", ini: "Patin02", fin: "VolumePatin" },
            { id: "Constituant02", definition: "physics.bodyMedium", ini: "Corps01", fin: "Patin02", values: { role: "other" } },
        );
    }
    Object.assign(doc.nodes.find(n => n.id === "Reaction01")!.values!.parameters as object,
        { velocityEpsilon: 0.001, heatFractionBody: 0.25 });
    // Equal temperatures isolate heat from sliding. Small capacities make rounding negligible.
    for (const id of ["Patin01", "Neige01"]) {
        Object.assign(doc.nodes.find(n => n.id === id)!.values!, { initialTemperature: 270, thermalCapacity: 1 });
    }
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    expect(snapshot.contacts).toHaveLength(count);
    const { velocity, angularVelocity } = snapshot.bodies[0];
    const lost = speed ** 2 - velocity[0] ** 2 - 0.05 * angularVelocity[1] ** 2;
    expect(lost).toBeGreaterThan(0);
    expect(report.balance.dissipatedEnergy).toBeCloseTo(lost, 13);
    expect(report.balance.frictionHeat).toBeCloseTo(lost, 13);
    const thermostat = count === 2 ? 0.125 * lost : 0;
    expect(report.balance.heatToThermostats).toBeCloseTo(thermostat, 13);
    expect(report.balance.thermalEnergyChange).toBeCloseTo(lost - thermostat, 13);
    if (count === 2) expect(temperature(snapshot, "Patin02")).toBe(270);
    expect(temperature(snapshot, "Patin01") - 270).toBeCloseTo(0.25 * lost / count, 12);
    expect(temperature(snapshot, "Neige01") - 270).toBeCloseTo(0.75 * lost, 12);
    sim.dispose();
});
