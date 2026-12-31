/**
 * Independent thermal and electrical references. They use exposed LINKs and the public
 * classical entry only, without requiring any body, contact, atmosphere or quantum object.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelDocument, type ITransferParameters } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationOptions, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";

function connect(doc: IModelDocument, id: string, parameters: ITransferParameters) {
    doc.nodes.push({ id, definition: "physics.Transfer", values: { kernelKind: parameters.kind, parameters } });
    doc.links.push(
        { id: id + "-member", definition: "physics.includes", ini: "world", fin: id },
        { id: id + "-area", definition: "physics.transferOnInterface", ini: id, fin: "wall", values: { mode: "exposed" } },
        { id: id + "-a", definition: "physics.transferSource", ini: id, fin: "a" },
        { id: id + "-b", definition: "physics.transferDestination", ini: id, fin: "b" },
    );
}

function pair(h = 1): IModelDocument {
    const doc: IModelDocument = {
        id: "pair", revision: 0,
        nodes: [
            { id: "world", definition: "physics.PhysicalSystem" },
            { id: "wall", definition: "physics.Interface", values: {
                dimension: 2, embeddingDimension: 3,
                geometry: { kind: "box", min: [0, 0, 0], max: [1, 0, 1] },
            } },
        ], links: [],
    };
    for (const [id, side, temp] of [["a", "minus", 300], ["b", "plus", 280]] as const) {
        doc.nodes.push(
            { id, definition: "physics.Medium", values: { thermalMode: "lumped", thermalCapacity: 100, initialTemperature: temp } },
            { id: "box" + id, definition: "physics.PhysicalDomain", values: {
                dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min: [0, 0, 0], max: [1, 1, 1] },
            } },
        );
        doc.links.push(
            { id: side, definition: "physics.interfaceParticipant", ini: "wall", fin: id, values: { role: id, side } },
            { id: "in" + id, definition: "physics.occupies", ini: id, fin: "box" + id },
        );
    }
    for (const { id } of doc.nodes.slice(1)) {
        doc.links.push({ id: "member" + id, definition: "physics.includes", ini: "world", fin: id });
    }
    connect(doc, "conduction", { kind: "thermalConductance", coefficient: h });
    return doc;
}

const setup = (doc: IModelDocument, opts: Partial<ISimulationOptions> = {}) =>
    createSimulation(compileModel(createPhysicsSchema(), doc), "world", { maxStep: 1, ...opts });
const temp = (s: ISimulationSnapshot, id: string) => s.fields.find(f => f.bindings.some(b =>
    b.ownerId === id && b.role === "temperature"))!.value as number;
const props = (doc: IModelDocument, id: string) => doc.nodes.find(n => n.id === id)!.values!;

test("two capacities exchange exactly 2 J in one explicit step and expose the new flux", () => {
    const sim = setup(pair());
    const before = sim.read();
    expect(before.transfers[0]).toMatchObject({ area: 1, sourceId: "a", destinationId: "b", heatFlow: 20 });
    const { report, snapshot } = sim.step(0.1);
    expect(report).toMatchObject({ ok: true, substeps: 1, balance: {
        thermalEnergyChange: 0, heatToThermostats: 0, energyResidual: 0, externalHeat: 0,
    } });
    expect(temp(snapshot, "a")).toBeCloseTo(299.98, 12);
    expect(temp(snapshot, "b")).toBeCloseTo(280.02, 12);
    expect(snapshot.transfers[0]).toMatchObject({ heatFlow: expect.closeTo(19.96, 11) });
    expect(Object.isFrozen(snapshot.transfers[0])).toBe(true);
    expect(temp(before, "a")).toBe(300);
    expect(sim.reset()).toEqual(before);
});

test("heat smaller than a temperature rounding unit accumulates only across committed substeps", () => {
    const doc = pair();
    props(doc, "a").thermalCapacity = 1e16;
    props(doc, "b").thermalMode = "fixed";
    const sim = setup(doc);
    expect(temp(sim.step(1).snapshot, "a")).toBe(300);
    const later = sim.step(19);
    expect(later.report.ok).toBe(true);
    expect(temp(later.snapshot, "a")).toBe(300 - 400 / 1e16);
    expect(temp(later.snapshot, "a")).toBeLessThan(300);
    sim.reset();
    expect(temp(sim.step(10).snapshot, "a")).toBe(300);
});

test("Euler convergence preserves energy over repeated exchanges", () => {
    const error = (maxStep: number) => {
        const sim = setup(pair(), { maxStep });
        const { report, snapshot } = sim.step(10);
        expect(report.ok).toBe(true);
        const a = temp(snapshot, "a"), b = temp(snapshot, "b");
        expect(Math.abs((a + b - 580) * 100)).toBeLessThan(1e-9);
        return Math.abs(a - b - 20 * Math.exp(-0.2));
    };
    expect(error(0.05)).toBeLessThan(error(0.1) * 0.51);
});

test.each([0, 1])("zero temperature difference or insulation leaves both media unchanged (%i)", h => {
    const doc = pair(h);
    if (h) props(doc, "a").initialTemperature = 280;
    const sim = setup(doc);
    expect(sim.read().transfers[0]).toMatchObject({ heatFlow: 0 });
    const step = sim.step(0.1);
    expect(step.report.ok).toBe(true);
    expect(temp(step.snapshot, "b")).toBe(280);
});

test("the sum of conductances limits the step, with rollback if the budget is insufficient", () => {
    const doc = pair(100);
    connect(doc, "parallel", { kind: "thermalConductance", coefficient: 150 });
    const sim = setup(doc);
    const { report, snapshot } = sim.step(0.2);
    expect(report).toMatchObject({ ok: true, substeps: 2 });
    expect(temp(snapshot, "a")).toBeCloseTo(292.5, 12);
    expect(temp(snapshot, "b")).toBeCloseTo(287.5, 12);
    for (const [options, code] of [[{ minStep: 0.11 }, "MIN_STEP"], [{ maxSubsteps: 1 }, "MAX_SUBSTEPS"]] as const) {
        const limited = setup(doc, options);
        const before = limited.read();
        const failed = limited.step(0.2);
        expect(failed.report.diagnostics[0].code).toBe(code);
        expect(failed.snapshot).toBe(before);
        expect(Object.values(failed.report.balance).every(n => n === 0)).toBe(true);
    }
});

test("a host contribution and a thermostat have opposite roles in the heat balance", () => {
    const doc = pair();
    props(doc, "b").thermalMode = "fixed";
    const sim = setup(doc, { laws: [{ id: "heat", evaluate(view) {
        return { fieldRates: [{ fieldId: view.fieldId("a", "temperature")!, rate: 1 }] };
    } }] });
    const { report, snapshot } = sim.step(0.1);
    expect(report.ok).toBe(true);
    expect(report.balance).toMatchObject({ externalHeat: 10, heatToThermostats: 2, thermalEnergyChange: 8, energyResidual: 0 });
    expect(temp(snapshot, "a")).toBeCloseTo(300.08, 12);
    expect(temp(snapshot, "b")).toBe(280);
});

function circuit(reverse: boolean) {
    const doc = pair(0);
    props(doc, "wall").measure = 3;
    props(doc, "b").thermalMode = "fixed";
    connect(doc, "wire", { kind: "ohmic", conductance: 0.5, heatFractionSource: 0.25 });
    for (const id of ["a", "b"]) {
        const field = "potential-" + id;
        doc.nodes.push({ id: field, definition: "physics.Field", values: {
            quantityKind: "ElectricPotential", unit: "V", componentShape: [], sampling: { kind: "uniform" },
            initialValue: (id === "a") !== reverse ? 12 : 2,
        } });
        doc.links.push(
            { id: field + "-port", definition: "physics.representationField", ini: id, fin: field, values: { role: "electricPotential" } },
            { id: field + "-where", definition: "physics.fieldOn", ini: field, fin: "box" + id },
        );
    }
    return doc;
}

test.each([false, true])("imposed potentials reverse current, preserving power and its distribution (%s)", reverse => {
    const sim = setup(circuit(reverse));
    const { report, snapshot } = sim.step(0.1);
    expect(report.ok).toBe(true);
    expect(snapshot.transfers.find(t => t.id === "wire")).toMatchObject({ current: reverse ? -5 : 5, power: 50 });
    expect(report.balance).toMatchObject({
        externalWork: 5, electricalWork: 5, thermalEnergyChange: 1.25, heatToThermostats: 3.75, energyResidual: 0,
    });
    expect(temp(snapshot, "a")).toBeCloseTo(300.0125, 11);
    expect(temp(snapshot, "b")).toBe(280);
});

test("a missing prescribed voltage cannot turn into a silent zero current", () => {
    const doc = circuit(false);
    doc.links = doc.links.filter(link => link.id !== "potential-a-port");
    expect(() => setup(doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_SHAPE", subjectId: "a" }));
});
