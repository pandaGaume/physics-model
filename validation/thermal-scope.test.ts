/**
 * Exercise the scalar thermal boundary on the drone's pad, including aliases and sliding work.
 * The selected system also contains the Bell circuit and a law with two inherited roles.
 */

import { expect, test } from "vitest";
import { compileModel, type IModelDocument } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IPhysicsSimulation, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema, readCircuit } from "./quantum/bell/bell.js";

const values = (doc: IModelDocument, id: string) => doc.nodes.find(n => n.id === id)!.values!;
const temperature = (snapshot: ISimulationSnapshot, owner: string) => snapshot.fields.find(f =>
    f.bindings.some(b => b.ownerId === owner && b.role === "temperature"))!.value as number;

function mixed(speed = 0) {
    const doc = snowLandingDocument(), bell = createBellDocument();
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links);
    for (const { id } of bell.nodes) {
        doc.links.push({ id: "include-" + id, definition: "physics.includes", ini: "Systeme01", fin: id });
    }
    // Static equilibrium isolates tangential friction from normal damping.
    Object.assign(values(doc, "Corps01"), {
        initialPose: { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] }, initialVelocity: [speed, 0, 0],
    });
    return doc;
}

function padGrid(speed = 0, count = 1) {
    const doc = mixed(speed);
    values(doc, "Conduction01").enabled = false;
    doc.properties = [{ id: "initial", owner: "PadT", att: "physics.Field.initialValue", value: Array(count).fill(293.15) }];
    for (const id of ["PadT", "Alias"]) {
        doc.nodes.push({
            id, definition: "physics.Field", refs: id === "Alias" ? { initialValue: "initial" } : undefined,
            values: {
                quantityKind: "Temperature", unit: "K", componentShape: [],
                sampling: {
                    kind: "regularGrid", counts: [count, 1, 1], origin: [-0.05, -0.05, 0.1],
                    spacing: [0.1, 1, 1], interpolation: "nearest",
                },
            },
        });
        doc.links.push(
            { id: "where-" + id, definition: "physics.fieldOn", ini: id, fin: "VolumePatin" },
            { id: "in-" + id, definition: "physics.includes", ini: "Systeme01", fin: id },
        );
    }
    doc.links.push({
        id: "pad-temperature", definition: "physics.representationField", ini: "Patin01", fin: "PadT",
        values: { role: "temperature" },
    });
    return doc;
}

function rejectGridWrite(sim: IPhysicsSimulation, duration = 0.002) {
    const before = sim.read();
    const { report, snapshot } = sim.step(duration);
    expect(report).toMatchObject({
        ok: false, acceptedDuration: 0, diagnostics: [{ code: "INVALID_FIELD_SHAPE", subjectId: "PadT" }],
    });
    expect(snapshot).toBe(before);
    expect(Object.values(report.balance).every(n => n === 0)).toBe(true);
    expect(snapshot.fields.find(f => f.id === "PadT")!.value).toEqual(before.fields.find(f => f.id === "Alias")!.value);
}

test.each(["PadT", "Alias"])("heating a one-cell capacity through %s rejects the full step", fieldId => {
    const sim = createSimulation(compileModel(createBellSchema(), padGrid()), "Systeme01", {
        laws: [{ id: "heat", evaluate: () => ({ fieldRates: [{ fieldId, rate: [1] }] }) }],
    });
    rejectGridWrite(sim);
});

test("a uniform rate across two cells still rejects the transaction and rolls back earlier heat", () => {
    const sim = createSimulation(compileModel(createBellSchema(), padGrid(0, 2)), "Systeme01", {
        laws: [{ id: "heat", evaluate(view) {
            return { fieldRates: [view.clockSeconds === 0
                ? { fieldId: view.fieldId("Neige01", "temperature")!, rate: 1 }
                : { fieldId: "Alias", rate: [1, 1] }] };
        } }],
    });
    rejectGridWrite(sim, 0.004);
    expect(temperature(sim.read(), "Neige01")).toBe(263.15);
});

test("sliding cannot silently lose the pad's share of heat on a grid", () => {
    rejectGridWrite(createSimulation(compileModel(createBellSchema(), padGrid(0.005)), "Systeme01"));
});

test.each([0, 0.005])("a grid remains readable while the pad receives no friction heat at %s m/s", speed => {
    const doc = padGrid(speed);
    if (speed) Object.assign(values(doc, "Reaction01").parameters as object, { heatFractionBody: 0 });
    const sim = createSimulation(compileModel(createBellSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.002);
    expect(report.ok).toBe(true);
    const { frictionHeat, dissipatedEnergy, thermalEnergyChange } = report.balance;
    if (speed) expect(frictionHeat).toBeGreaterThan(0);
    else expect(frictionHeat).toBe(0);
    expect(frictionHeat).toBeCloseTo(dissipatedEnergy, 12);
    expect(thermalEnergyChange).toBe(frictionHeat);
    expect(temperature(snapshot, "Neige01")).toBeCloseTo(263.15 + frictionHeat / 1000, 12);
    const grid = snapshot.fields.find(f => f.id === "PadT")!.value;
    expect(grid).toEqual([293.15]);
    expect(Object.isFrozen(grid)).toBe(true);
    expect(snapshot.fields.find(f => f.id === "Alias")!.value).toBe(grid);
});

test("active conduction requires a scalar pad even when its grid has one sample", () => {
    const doc = padGrid();
    values(doc, "Conduction01").enabled = true;
    const compiled = compileModel(createBellSchema(), doc);
    expect(() => createSimulation(compiled, "Systeme01")).toThrow(
        expect.objectContaining({ code: "INVALID_FIELD_SHAPE", subjectId: "PadT" }),
    );
});

test.each([false, true])("a Medium and Transfer subclass conducts alongside Bell (stores heat = %s)", stores => {
    const doc = mixed(), schema = createBellSchema();
    schema.define("app.LocalConductor").extends = [schema.definition("physics.Transfer")!, schema.definition("physics.Medium")!];
    doc.nodes.find(n => n.id === "Conduction01")!.definition = "app.LocalConductor";
    if (stores) Object.assign(values(doc, "Conduction01"), { thermalMode: "lumped", initialTemperature: 290, thermalCapacity: 100 });
    doc.links.push({ id: "conductVolume", definition: "physics.occupies", ini: "Conduction01", fin: "VolumePatin" });
    const compiled = compileModel(schema, doc), graph = compiled.instantiate();
    const bell = readCircuit(graph, "Circuit01");
    expect(graph.isA("Conduction01", "physics.Medium")).toBe(true);
    expect(graph.isA("Conduction01", "physics.Transfer")).toBe(true);
    const sim = createSimulation(compiled, "Systeme01", {
        laws: stores ? [{ id: "heat", evaluate(view) {
            return { fieldRates: [{ fieldId: view.fieldId("Conduction01", "temperature")!, rate: 1 }] };
        } }] : [],
    });
    expect(sim.read().transfers).toMatchObject([{ id: "Conduction01", heatFlow: 15 }]);
    const { report, snapshot } = sim.step(0.002);
    expect(report.ok).toBe(true);
    expect(report.balance.externalHeat).toBeCloseTo(stores ? 0.2 : 0, 12);
    expect(report.balance.thermalEnergyChange).toBeCloseTo(stores ? 0.2 : 0, 12);
    expect(report.balance.energyResidual).toBeCloseTo(0, 12);
    if (stores) expect(temperature(snapshot, "Conduction01")).toBeCloseTo(290.002, 12);
    expect(temperature(snapshot, "Patin01")).toBeCloseTo(293.15 - 0.03 / 100, 12);
    expect(temperature(snapshot, "Neige01")).toBeCloseTo(263.15 + 0.03 / 1000, 12);
    expect(readCircuit(compiled.instantiate(), "Circuit01")).toEqual(bell);
});
