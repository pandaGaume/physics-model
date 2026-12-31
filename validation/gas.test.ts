/**
 * Exercises ideal gases and signed molar diffusion through the compiled public model.
 * Species totals, positivity and derived quantities are checked at committed revisions.
 */

import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelDocument } from "@cyanmycelium/physics-model/model";
import { createSimulation, type ISimulationOptions, type ISimulationSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

function twoVolumes(diffusivity = 0.01): IModelDocument {
    const doc: IModelDocument = {
        id: "two-volumes", revision: 0,
        nodes: [
            { id: "root", definition: "physics.PhysicalSystem" },
            { id: "wall", definition: "physics.Interface", values: {
                dimension: 2, embeddingDimension: 3, measure: 1,
                geometry: { kind: "plane", point: [0, 0, 0], normal: [1, 0, 0] },
            } },
            { id: "eos", definition: "physics.ConstitutiveLaw", values: {
                kernelKind: "idealGas", parameters: { kind: "idealGas" },
            } },
            { id: "flux", definition: "physics.Transfer", values: {
                kernelKind: "molarDiffusion", parameters: { kind: "molarDiffusion", speciesId: "N2", diffusivity, pathLength: 1 },
            } },
        ],
        links: [
            { id: "surface", definition: "physics.transferOnInterface", ini: "flux", fin: "wall", values: { mode: "exposed" } },
            { id: "from", definition: "physics.transferSource", ini: "flux", fin: "a" },
            { id: "to", definition: "physics.transferDestination", ini: "flux", fin: "b" },
        ],
    };
    for (const [id, side, x, moles] of [["a", "minus", -1, 1], ["b", "plus", 0, 0]] as const) {
        const volume = "volume-" + id;
        doc.nodes.push(
            { id, definition: "physics.FluidMedium", values: {
                phase: "gas", thermalMode: "fixed", initialTemperature: 300,
                initialMoles: [{ speciesId: "N2", molarMass: 0.028, moles }],
            } },
            { id: volume, definition: "physics.PhysicalDomain", values: {
                dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min: [x, 0, 0], max: [x + 1, 1, 1] },
            } },
        );
        doc.links.push(
            { id: "occupies-" + id, definition: "physics.occupies", ini: id, fin: volume },
            { id: side, definition: "physics.interfaceParticipant", ini: "wall", fin: id, values: { role: id, side } },
            { id: "law-" + id, definition: "physics.lawForMedium", ini: "eos", fin: id, values: { role: "equationOfState" } },
        );
    }
    for (const { id } of doc.nodes.slice(1)) {
        doc.links.push({ id: "in-" + id, definition: "physics.includes", ini: "root", fin: id });
    }
    return doc;
}

const setup = (doc: IModelDocument, options?: Partial<ISimulationOptions>) =>
    createSimulation(compileModel(createPhysicsSchema(), doc), "root", { maxStep: 1, ...options });
const values = (doc: IModelDocument, id: string) => doc.nodes.find(n => n.id === id)!.values!;
const field = (snapshot: ISimulationSnapshot, id: string, role: string) =>
    snapshot.fields.find(f => f.bindings.some(b => b.ownerId === id && b.role === role))!;

test("one 100 ms Euler step exchanges 0.001 mol and updates the equation of state at the new revision", () => {
    const sim = setup(twoVolumes());
    const before = sim.read();
    expect(before.gases[0]).toMatchObject({ mediumId: "a", mass: 0.028, density: 0.028, speciesIds: ["N2"], moleFractions: [1] });
    expect(before.gases[0].pressure).toBeCloseTo(2494.3387854, 9);
    expect(before.gases[1]).toMatchObject({ mediumId: "b", totalMoles: 0, pressure: 0, density: 0, mass: 0, moleFractions: null });
    expect(before.transfers).toMatchObject([{
        kind: "molarDiffusion", id: "flux", sourceId: "a", destinationId: "b", molarFlow: 0.01, speciesId: "N2", area: 1,
    }]);

    const { report, snapshot } = sim.step(0.1);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-12);
    expect(field(snapshot, "a", "molarInventory").value).toEqual([0.999]);
    expect(field(snapshot, "b", "molarInventory").value).toEqual([0.001]);
    expect(field(snapshot, "a", "pressure").value).toBeCloseTo(0.999 * 2494.3387854, 9);
    expect(field(snapshot, "b", "density").value).toBeCloseTo(0.001 * 0.028, 12);
    expect(snapshot.gases[1].moleFractions).toEqual([1]);
    expect(snapshot.transfers[0]).toHaveProperty("molarFlow", expect.closeTo(0.00998, 12));
    expect(Object.isFrozen(snapshot.gases[1].moleFractions)).toBe(true);
    expect(before.gases[1].moleFractions).toBeNull();
    expect(sim.reset()).toEqual(before);
    expect(snapshot.gases[0].totalMoles).toBe(0.999);
});

test("implicit pressure has its equation-of-state initial value and a distinct live ATT", () => {
    const samples: number[][] = [];
    const sim = setup(twoVolumes(), { maxStep: 0.1, laws: [{ id: "observe", evaluate(view) {
        const id = view.fieldId("a", "pressure")!;
        samples.push([view.getProperty<number>(id, "physics.Field.initialValue")!,
            view.getProperty<number>(id, "physics.Field.value")!]);
        return {};
    } }] });
    expect(sim.step(0.2).report.ok).toBe(true);
    expect(samples).toHaveLength(2);
    expect(samples[0][0]).toBeCloseTo(2494.3387854, 9);
    expect(samples[0][0]).toBe(samples[0][1]);
    expect(samples[1][0]).toBe(samples[0][0]);
    expect(samples[1][1]).toBeCloseTo(0.999 * samples[0][0], 9);
});

test("species have independent sorted axes, and concentration can drive transport against the amount gradient", () => {
    const doc = twoVolumes(0.1);
    values(doc, "a").initialMoles = [
        { speciesId: "N2", moles: 2, molarMass: 0.028 }, { speciesId: "Ar", moles: 1, molarMass: 0.04 },
    ];
    values(doc, "b").initialMoles = [
        { speciesId: "O2", moles: 2, molarMass: 0.032 }, { speciesId: "N2", moles: 1, molarMass: 0.028 },
    ];
    values(doc, "volume-a").measure = 4;
    values(doc, "volume-b").geometry = { kind: "sphere", center: [0, 0, 0], radius: Math.cbrt(3 / (4 * Math.PI)) };
    const sim = setup(doc);
    expect(sim.read().gases[0]).toMatchObject({ speciesIds: ["Ar", "N2"], moleFractions: [1 / 3, 2 / 3] });
    expect(sim.read().gases[0].density).toBeCloseTo((0.04 + 2 * 0.028) / 4, 12);
    expect(sim.read().transfers[0]).toHaveProperty("molarFlow", expect.closeTo(-0.05, 12));
    const { report, snapshot } = sim.step(0.2);
    expect(report.ok).toBe(true);
    expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-12);
    expect(field(snapshot, "a", "molarInventory").value).toEqual([1, expect.closeTo(2.01, 12)]);
    expect(field(snapshot, "b", "molarInventory").value).toEqual([expect.closeTo(0.99, 12), 2]);
});

test("a smaller substep approaches the closed two-volume solution without negative inventories", () => {
    const exact = (1 + Math.exp(-2)) / 2;
    const errors = [0.2, 0.05, 0.01].map(maxStep => {
        const sim = setup(twoVolumes(1), { maxStep });
        const { snapshot, report } = sim.step(1);
        expect(report.ok).toBe(true);
        expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-12);
        const [a, b] = snapshot.gases;
        expect(a.totalMoles + b.totalMoles).toBeCloseTo(1, 12);
        expect(b.totalMoles).toBeGreaterThan(0);
        return Math.abs(a.totalMoles - exact);
    });
    expect(errors[1]).toBeLessThan(errors[0]);
    expect(errors[2]).toBeLessThan(errors[1]);
});

test("a stiff concentration difference decays without reversal and converges as the substep shrinks", () => {
    const doc = twoVolumes();
    values(doc, "a").initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles: 1.01 }];
    values(doc, "b").initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles: 0.99 }];
    Object.assign(values(doc, "flux").parameters as object, { pathLength: 1e-5 });
    const exact = 0.02 * Math.exp(-2000 * 0.002);
    const errors = [0.002, 0.000125, 0.0000625].map((maxStep, i) => {
        const sim = setup(doc, { maxStep });
        const { report, snapshot } = sim.step(0.002);
        expect(report).toMatchObject({ ok: true, substeps: 8 * 2 ** i });
        expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-12);
        const [a, b] = snapshot.gases;
        const gap = a.totalMoles - b.totalMoles;
        expect(a.totalMoles + b.totalMoles).toBeCloseTo(2, 12);
        expect(gap).toBeGreaterThan(0);
        expect(gap).toBeLessThan(0.02);
        const later = sim.step(0.002);
        expect(later.report.ok).toBe(true);
        const next = later.snapshot.gases[0].totalMoles - later.snapshot.gases[1].totalMoles;
        expect(next).toBeGreaterThan(0);
        expect(next).toBeLessThan(gap);
        return Math.abs(gap - exact);
    });
    expect(errors[1]).toBeLessThan(errors[0]);
    expect(errors[2]).toBeLessThan(errors[1]);
});

// At 40,000 mol, consecutive representable amounts are separated by 2^-37 mol.
const spacing = 2 ** -37;

function largeVolumes(diffusivity: number, receiver: number) {
    const doc = twoVolumes(diffusivity);
    for (const [id, moles] of [["a", 40000], ["b", receiver]] as const) {
        values(doc, "volume-" + id).measure = 1000;
        values(doc, id).initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles }];
    }
    return doc;
}

test.each([[1e-11, 0], [1e-5, 39999.96]])("weak diffusion conserves both inventories (D = %s m²/s, receiver = %s mol)",
    (diffusivity, receiver) => {
        const doc = largeVolumes(diffusivity, receiver);
        const expected = -(40000 - receiver) / 2 * Math.expm1(-2 * diffusivity * 20 / 1000);
        const sim = setup(doc, { maxStep: 0.002 });
        const { report, snapshot } = sim.step(20);
        expect(report).toMatchObject({ ok: true, substeps: 10000 });
        const [a, b] = snapshot.gases;
        expect(Math.abs((40000 - a.totalMoles) - expected)).toBeLessThan(spacing);
        expect(Math.abs((b.totalMoles - receiver) - expected)).toBeLessThan(spacing);
        expect(a.totalMoles + b.totalMoles).toBe(40000 + receiver);
        expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-22);
        sim.dispose();
    });

test("refining the step cannot stall diffusion of a small concentration difference", () => {
    const receiver = 40000 - 1e-8;
    const doc = largeVolumes(1e-5, receiver);
    values(doc, "wall").measure = 100;
    Object.assign(values(doc, "flux").parameters as object, { pathLength: 1e-5 });
    const expected = (40000 - receiver) * Math.exp(-2 * 100 * 20 / 1000);
    const errors = [0.02, 0.002].map(maxStep => {
        const sim = setup(doc, { maxStep });
        const { report, snapshot } = sim.step(20);
        expect(report.ok).toBe(true);
        const [a, b] = snapshot.gases;
        const contrast = a.totalMoles - b.totalMoles;
        // The published difference can incur half a spacing of rounding on each side.
        const discrete = (40000 - receiver) * (1 - 2 * 100 * maxStep / 1000) ** (20 / maxStep);
        expect(Math.abs(contrast - discrete)).toBeLessThan(spacing);
        expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-22);
        sim.dispose();
        return Math.abs(contrast - expected);
    });
    expect(errors[1]).toBeLessThan(errors[0]);
});

test("diffusion reads carried moles so the last representable difference cannot reverse the flux", () => {
    const doc = twoVolumes(1);
    values(doc, "a").initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles: 40000 }];
    values(doc, "b").initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles: 40000 - spacing }];
    const sim = setup(doc);
    for (let n = 1; n <= 8; n++) {
        const { report, snapshot } = sim.step(0.2);
        expect(report.ok).toBe(true);
        const flow = snapshot.transfers[0];
        if (flow.kind !== "molarDiffusion") throw new Error("Expected a molar flow");
        expect(flow.molarFlow / spacing).toBeCloseTo(0.6 ** n, 12);
        expect(snapshot.gases[0].totalMoles).toBeGreaterThanOrEqual(snapshot.gases[1].totalMoles);
    }
    sim.dispose();
});

// A host can supply rates for a uniform vector without a volume, a named species axis or a gas law.
function hostInventory(): IModelDocument {
    const doc: IModelDocument = {
        id: "host", revision: 0,
        nodes: [
            { id: "root", definition: "physics.PhysicalSystem" },
            { id: "a", definition: "physics.FluidMedium", values: { phase: "gas" } },
            { id: "point", definition: "physics.PhysicalDomain", values: {
                dimension: 0, embeddingDimension: 0, geometry: { kind: "point", position: [] },
            } },
        ],
        links: [
            { id: "member", definition: "physics.includes", ini: "root", fin: "a" },
            { id: "occupies", definition: "physics.occupies", ini: "a", fin: "point" },
            { id: "inventory", definition: "physics.representationField", ini: "a", fin: "n", values: { role: "molarInventory" } },
        ],
        properties: [{ id: "shared", owner: "n", att: "physics.Field.initialValue", value: [40000, 40000] }],
    };
    for (const id of ["n", "alias"]) {
        doc.nodes.push({ id, definition: "physics.Field", values: {
            quantityKind: "AmountOfSubstance", unit: "mol", componentShape: [2], sampling: { kind: "uniform" },
        }, refs: id === "alias" ? { initialValue: "shared" } : undefined });
        doc.links.push({ id: "on-" + id, definition: "physics.fieldOn", ini: id, fin: "point" },
            { id: "in-" + id, definition: "physics.includes", ini: "root", fin: id });
    }
    return doc;
}

test("host-only inventories check the sorted SI amounts independently of the volume laws", () => {
    const doc = hostInventory();
    values(doc, "a").initialMoles = [
        { speciesId: "N2", molarMass: 0.028, moles: 40000 }, { speciesId: "Ar", molarMass: 0.04, moles: 1 },
    ];
    expect(() => setup(doc)).toThrow(expect.objectContaining({ code: "INVALID_SPECIES" }));
    doc.properties![0].value = [1, 40000];
    const sim = setup(doc);
    expect(field(sim.read(), "a", "molarInventory").value).toEqual([1, 40000]);
    expect(sim.read().gases).toEqual([]);
    sim.dispose();
});

test.each(["named", "unnamed"])("an exact host withdrawal empties each %s component at any partition", mode => {
    const doc = hostInventory();
    doc.properties![0].value = [1, 1e-20];
    if (mode === "named") values(doc, "a").initialMoles = [
        { speciesId: "N2", molarMass: 0.028, moles: 1e-20 }, { speciesId: "Ar", molarMass: 0.04, moles: 1 },
    ];
    const model = compileModel(createPhysicsSchema(), doc);
    for (const count of [1, 3, 5, 8, 10, 500, 512]) {
        const sim = createSimulation(model, "root", { maxStep: 1 / count, laws: [{ id: "pump", evaluate: () => ({
            fieldRates: [{ fieldId: "alias", rate: [-1, -1e-20] }],
        }) }] });
        const { report, snapshot } = sim.step(1);
        expect(report).toMatchObject({ ok: true, substeps: count });
        expect(report.balance.maxSpeciesResidual).toBeLessThanOrEqual(Number.EPSILON);
        expect(field(snapshot, "a", "molarInventory").value).toEqual([0, 0]);
        sim.dispose();
    }
});

test("a continuous draw empties the inventory at the same time across published frames", () => {
    const doc = hostInventory();
    doc.properties![0].value = [1, 1e-20];
    const model = compileModel(createPhysicsSchema(), doc);
    for (const frames of [1, 60, 500, 512]) {
        const sim = createSimulation(model, "root", { laws: [{ id: "pump", evaluate: () => ({
            fieldRates: [{ fieldId: "n", rate: [-1, -1e-20] }],
        }) }] });
        for (let i = 0; i < frames; i++) {
            const { report } = sim.step(1 / frames);
            expect(report.ok).toBe(true);
            expect(report.balance.maxSpeciesResidual).toBeLessThanOrEqual(Number.EPSILON);
        }
        expect(sim.read().clockSeconds).toBe(1);
        expect(field(sim.read(), "a", "molarInventory").value).toEqual([0, 0]);
        sim.dispose();
    }
});

test("an omitted contribution breaks a withdrawal even when it resumes at the same rate", () => {
    const doc = hostInventory();
    doc.properties![0].value = [1, 0];
    const rest = 2 ** -40, excess = 2 ** -56;
    let paused = false;
    const sim = setup(doc, { minStep: 1e-20, laws: [{ id: "pump", evaluate: () => paused ? {} : {
        fieldRates: [{ fieldId: "n", rate: [-1, 0] }],
    } }] });
    expect(sim.step(1 - rest).report.ok).toBe(true);
    paused = true;
    const { snapshot } = sim.step(0.25);
    expect(field(snapshot, "a", "molarInventory").value).toEqual([rest, 0]);
    paused = false;
    const failed = sim.step(rest + excess);
    expect(failed.report.diagnostics[0].code).toBe("INVALID_FIELD_VALUE");
    expect(failed.snapshot).toBe(snapshot);
    sim.dispose();
});

// The ramp forces the scheduler to split its final interval. Use a constant
// test rate as an independent clock. Neither the aircraft nor the landing
// fixture consumes gas. Only this test adds a quantity to the surrounding air.
test("a late contact refinement preserves the time integral of an unrelated constant rate with Bell", () => {
    const doc = snowLandingDocument(), bell = createBellDocument();
    const steps = 1080, duration = steps * 0.002, count = 2 * steps + 8;
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    values(doc, "Air01").initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles: duration }];
    values(doc, "Gravite").initialValue = [0, 0, -1];
    values(doc, "Corps01").initialPose = { position: [0.00025, 0, 0.098], orientation: [0, 0, 0, 1] };
    values(doc, "Corps01").initialVelocity = [0.5, 0, 0];
    Object.assign(values(doc, "Reaction01").parameters as object, { damping: 0, friction: 0 });
    values(doc, "Conduction01").enabled = false;
    doc.nodes.push({ id: "depth", definition: "physics.Field", values: {
        quantityKind: "Length", unit: "m", componentShape: [],
        initialValue: Array.from({ length: count }, (_, i) => i < 2 * steps ? 0.001 : 0),
        sampling: { kind: "regularGrid", counts: [count, 1], origin: [0, 0], spacing: [0.0005, 1], interpolation: "linear" },
    } });
    doc.links.push(
        { id: "grid", definition: "physics.fieldOn", ini: "depth", fin: "Surface01" },
        { id: "snow", definition: "physics.representationField", ini: "Neige01", fin: "depth", values: { role: "settlement" } },
    );
    let queries = 0;
    const sim = createSimulation(compileModel(createBellSchema(), doc), "Systeme01", { laws: [{ id: "constant-rate", evaluate(view) {
        queries += view.outgoing("QubitA", "quantum.factor").length;
        return { fieldRates: [{ fieldId: view.fieldId("Air01", "molarInventory")!, rate: [-1] }] };
    } }] });
    const { snapshot, report } = sim.step(duration);
    expect(report.ok).toBe(true);
    expect(report.substeps).toBeGreaterThan(steps);
    expect(queries).toBeGreaterThanOrEqual(steps);
    expect(report.balance.maxSpeciesResidual).toBeLessThanOrEqual(Number.EPSILON * duration);
    expect(snapshot.clockSeconds).toBe(duration);
    expect(field(snapshot, "Air01", "molarInventory").value).toEqual([0]);
    sim.dispose();
});

test.each([1, 1e-20])("a real excess or remainder survives rounding at %s mol", initial => {
    const doc = hostInventory();
    doc.properties![0].value = [initial, 40000];
    let rate = -initial * (1 + 1e-11);
    const sim = setup(doc, { maxStep: 0.002, laws: [{ id: "pump", evaluate: () => ({
        fieldRates: [{ fieldId: "n", rate: [rate, 0] }],
    }) }] });
    const first = sim.read();
    const failed = sim.step(1);
    expect(failed.report).toMatchObject({ ok: false, diagnostics: [{ code: "INVALID_FIELD_VALUE" }] });
    expect(failed.snapshot).toBe(first);
    rate = -initial * (1 - 1e-11);
    const { report, snapshot } = sim.step(1);
    expect(report.ok).toBe(true);
    const amounts = field(snapshot, "a", "molarInventory").value as readonly number[];
    expect(Math.abs(amounts[0] / initial - 1e-11)).toBeLessThan(Number.EPSILON);
    expect(amounts[1]).toBe(40000);
    expect(report.balance.maxSpeciesResidual).toBeLessThanOrEqual(Number.EPSILON * initial);
    sim.dispose();
});

test("a decaying rate preserves the small remaining amount throughout a long request", () => {
    const doc = hostInventory();
    doc.properties![0].value = [1, 0];
    const sim = setup(doc, { laws: [{ id: "pump", evaluate: view => ({
        fieldRates: [{ fieldId: "n", rate: [-(2 ** (-view.clockSeconds - 1)), 0] }],
    }) }] });
    const { report, snapshot } = sim.step(80);
    expect(report).toMatchObject({ ok: true, substeps: 80 });
    expect(report.balance.maxSpeciesResidual).toBe(0);
    expect(field(snapshot, "a", "molarInventory").value).toEqual([2 ** -80, 0]);
    sim.dispose();
});

test("a previous request or a refill cannot hide a subsequent excess withdrawal", () => {
    const doc = hostInventory();
    doc.properties![0].value = [1, 0];
    const rest = 2 ** -40, excess = 2 ** -56;
    let refill = false;
    const sim = setup(doc, { maxStep: 1, laws: [{ id: "pump", evaluate(view) {
        const change = view.clockSeconds === 0 ? rest - 1 :
            refill && view.clockSeconds === 1 ? rest : -(refill ? 2 : 1) * rest - excess;
        return { fieldRates: [{ fieldId: "n", rate: [change, 0] }] };
    } }] });
    expect(sim.step(1).report.ok).toBe(true);
    expect(sim.step(1).report.diagnostics[0].code).toBe("INVALID_FIELD_VALUE");
    const first = sim.reset();
    refill = true;
    const failed = sim.step(3);
    expect(failed.report).toMatchObject({ ok: false, substeps: 3, diagnostics: [{ code: "INVALID_FIELD_VALUE" }] });
    expect(failed.snapshot).toBe(first);
    sim.dispose();
});

test("unnamed host components carry independent weak rates across aliases", () => {
    const sim = setup(hostInventory(), { maxStep: 0.002, laws: [{ id: "pump", evaluate: () => ({ fieldRates: [
        { fieldId: "alias", rate: [-2e-10, 4e-10] }, { fieldId: "n", rate: [-2e-10, -3e-10] },
    ] }) }] });
    const { report, snapshot } = sim.step(20);
    expect(report).toMatchObject({ ok: true, substeps: 10000 });
    expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-22);
    const amounts = field(snapshot, "a", "molarInventory").value;
    expect(amounts).toEqual([40000 - 8e-9, 40000 + 2e-9]);
    expect(snapshot.fields.find(f => f.id === "alias")!.value).toBe(amounts);
    expect(snapshot.gases).toEqual([]);
    sim.dispose();
});

test.each(["equation", "named", "unnamed"])("molar carry is transactional for external rates (%s)", mode => {
    const doc = mode === "unnamed" ? hostInventory() : twoVolumes();
    if (mode !== "unnamed") {
        doc.links = doc.links.filter(link => link.id !== "in-flux" && (mode === "equation" || link.id !== "in-eos"));
        values(doc, "a").initialMoles = [
            { speciesId: "N2", molarMass: 0.028, moles: 40000 }, { speciesId: "Ar", molarMass: 0.04, moles: 40000 },
        ];
    }
    let cancel = false;
    const dt = 0.125;
    const sim = setup(doc, { maxStep: dt, laws: [{ id: "pump", evaluate(view) {
        if (cancel && view.clockSeconds > dt) throw new Error("cancel after one more increment");
        // The first component loses and the second gains a quarter of one spacing per substep.
        return { fieldRates: [{ fieldId: view.fieldId("a", "molarInventory")!, rate: [-2 * spacing, 2 * spacing] }] };
    } }] });
    const step = () => {
        const { report, snapshot } = sim.step(dt);
        expect(report.ok).toBe(true);
        expect(report.balance.maxSpeciesResidual).toBe(0);
        return field(snapshot, "a", "molarInventory").value;
    };
    const initial = sim.read();
    expect(step()).toEqual([40000, 40000]);
    const committed = sim.read();
    cancel = true;
    const failed = sim.step(2 * dt);
    expect(failed.report).toMatchObject({ ok: false, acceptedDuration: 0, substeps: 2 });
    expect(failed.snapshot).toBe(committed);
    cancel = false;
    expect(step()).toEqual([40000, 40000]);
    expect(step()).toEqual([40000 - spacing, 40000 + spacing]);
    expect(sim.reset()).toEqual(initial);
    expect(step()).toEqual([40000, 40000]);
    expect(step()).toEqual([40000, 40000]);
    expect(step()).toEqual([40000 - spacing, 40000 + spacing]);
    sim.dispose();
});

function parallel(doc: IModelDocument) {
    doc.nodes.push({ id: "second", definition: "physics.Transfer", values: structuredClone(values(doc, "flux")) });
    doc.links.push(...doc.links.filter(link => link.ini === "flux").map(link => ({ ...link, id: link.id + "2", ini: "second" })),
        { id: "in-second", definition: "physics.includes", ini: "root", fin: "second" });
}

test("stability uses the smaller receiving volume and accumulates both directions of parallel routes", () => {
    const doc = twoVolumes(1);
    parallel(doc);
    doc.links.find(link => link.id === "from2")!.fin = "b";
    doc.links.find(link => link.id === "to2")!.fin = "a";
    values(doc, "volume-a").measure = 4;
    values(doc, "volume-b").measure = 0.5;
    values(doc, "a").initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles: 4.04 }];
    values(doc, "b").initialMoles = [{ speciesId: "N2", molarMass: 0.028, moles: 0.495 }];
    // At 2 m³/s total conductance the smaller volume limits h to 0.0625 s.
    const { report, snapshot } = setup(doc).step(0.2);
    expect(report).toMatchObject({ ok: true, substeps: 4 });
    const [a, b] = snapshot.gases;
    expect(a.totalMoles + b.totalMoles).toBeCloseTo(4.535, 12);
    expect(a.totalMoles / 4 - b.totalMoles / 0.5).toBeCloseTo(0.02 * (1 - 0.05 * 2 * (1 / 4 + 1 / 0.5)) ** 4, 12);
});

test("independent species keep separate stability bounds even at zero instantaneous flow", () => {
    const doc = twoVolumes(2);
    parallel(doc);
    Object.assign(values(doc, "second").parameters as object, { speciesId: "Ar" });
    for (const id of ["a", "b"]) {
        values(doc, id).initialMoles = [
            { speciesId: "N2", molarMass: 0.028, moles: 1 }, { speciesId: "Ar", molarMass: 0.04, moles: 2 },
        ];
    }
    const sim = setup(doc);
    const before = sim.read();
    const { report, snapshot } = sim.step(0.2);
    expect(report).toMatchObject({ ok: true, substeps: 2 });
    expect(snapshot.gases).toEqual(before.gases);
});

test("two simultaneous outflows share one positivity limit and an exhausted budget rolls back", () => {
    const doc = twoVolumes(1);
    parallel(doc);
    const first = setup(doc, { maxSubsteps: 1 });
    const before = first.read(), failed = first.step(0.2);
    expect(failed.report).toMatchObject({ ok: false, acceptedDuration: 0, diagnostics: [{ code: "MAX_SUBSTEPS" }] });
    expect(failed.snapshot).toBe(before);
    const { report, snapshot } = setup(doc).step(0.2);
    expect(report).toMatchObject({ ok: true, substeps: 2 });
    expect(snapshot.gases[0].totalMoles).toBeCloseTo(0.68, 12);
    expect(snapshot.gases[1].totalMoles).toBeCloseTo(0.32, 12);
});

test("a host withdrawal and diffusion share the step bound, with external moles excluded from the residual", () => {
    const sim = setup(twoVolumes(1), { laws: [{ id: "draw", evaluate(view) {
        const fieldId = view.fieldId("a", "molarInventory")!;
        return { fieldRates: [{ fieldId, rate: [-2] }, { fieldId, rate: [1] }] };
    } }] });
    const { report, snapshot } = sim.step(0.2);
    expect(report.ok).toBe(true);
    expect(report.substeps).toBeGreaterThan(1);
    expect(report.balance.maxSpeciesResidual).toBeLessThan(1e-12);
    expect(snapshot.gases[0].totalMoles + snapshot.gases[1].totalMoles).toBeCloseTo(0.8, 12);
});

test("pressure is derived in SI through shared fields and cannot be integrated by a host evaluator", () => {
    const doc = twoVolumes();
    for (const id of ["p", "alias"]) {
        doc.nodes.push({ id, definition: "physics.Field", values: {
            quantityKind: "Pressure", unit: "kPa", componentShape: [], sampling: { kind: "uniform" },
        }, refs: id === "alias" ? { initialValue: "shared" } : undefined });
        doc.links.push({ id: id + "-domain", definition: "physics.fieldOn", ini: id, fin: "volume-a" },
            { id: id + "-member", definition: "physics.includes", ini: "root", fin: id });
    }
    doc.properties = [{ id: "shared", owner: "p", att: "physics.Field.initialValue", value: 1 }];
    doc.links.push({ id: "pressure", definition: "physics.representationField", ini: "a", fin: "p", values: { role: "pressure" } });
    // The second gas reads the same pressure, but has no equation of state of its own.
    doc.links = doc.links.filter(link => link.id !== "law-b");
    doc.links.push({ id: "reader", definition: "physics.representationField", ini: "b", fin: "alias", values: { role: "pressure" } });
    const sim = setup(doc, { laws: [{ id: "other", evaluate: () => ({ fieldRates: [{ fieldId: "alias", rate: 1 }] }) }] });
    const before = sim.read();
    expect(before.gases.map(g => g.mediumId)).toEqual(["a"]);
    for (const id of ["p", "alias"]) {
        expect(before.fields.find(f => f.id === id)).toMatchObject({ unit: "Pa", value: expect.closeTo(2494.3387854, 9) });
    }
    const failed = sim.step(0.1);
    expect(failed.report.diagnostics[0].code).toBe("MULTIPLE_PRODUCERS");
    expect(failed.snapshot).toBe(before);
    expect(doc.properties[0].value).toBe(1);
});

test("removing the equation of state from the selected system keeps only the declared molar transport", () => {
    const doc = twoVolumes();
    doc.links = doc.links.filter(link => link.id !== "in-eos");
    const sim = setup(doc);
    expect(sim.read().gases).toEqual([]);
    expect(field(sim.read(), "a", "pressure")).toBeUndefined();
    const { report, snapshot } = sim.step(0.1);
    expect(report.ok).toBe(true);
    expect(field(snapshot, "b", "molarInventory").value).toEqual([0.001]);
});

test("the SI inventory must agree with the initial species amounts", () => {
    const doc = twoVolumes();
    doc.nodes.push({ id: "n", definition: "physics.Field", values: {
        quantityKind: "AmountOfSubstance", unit: "mol", componentShape: [1], initialValue: [1000],
        sampling: { kind: "uniform" },
    } });
    doc.links.push(
        { id: "domain", definition: "physics.fieldOn", ini: "n", fin: "volume-a" },
        { id: "inventory", definition: "physics.representationField", ini: "a", fin: "n", values: { role: "molarInventory" } },
    );
    expect(() => setup(doc)).toThrow(expect.objectContaining({ code: "INVALID_SPECIES" }));
    values(doc, "n").initialValue = [1];
    expect(setup(doc).read().gases[0].totalMoles).toBe(1);
});

test("a spatial inventory cannot be mistaken for a finite gas volume's uniform species vector", () => {
    const doc = twoVolumes();
    doc.nodes.push({ id: "grid", definition: "physics.Field", values: {
        quantityKind: "AmountOfSubstance", unit: "mol", componentShape: [1], initialValue: [1, 1],
        sampling: { kind: "regularGrid", counts: [2, 1, 1], origin: [0, 0, 0], spacing: [1, 1, 1], interpolation: "nearest" },
    } });
    doc.links.push(
        { id: "on-grid", definition: "physics.fieldOn", ini: "grid", fin: "volume-a" },
        { id: "inventory", definition: "physics.representationField", ini: "a", fin: "grid", values: { role: "molarInventory" } },
    );
    expect(() => setup(doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_SHAPE" }));

    // Once detached, the grid is again an extension's field. Its cells are not a gas species axis.
    doc.links = doc.links.filter(link => link.id !== "law-a" && link.id !== "in-flux");
    const sim = setup(doc, { laws: [{ id: "extension", evaluate: () => ({ fieldRates: [{ fieldId: "grid", rate: [1, 2] }] }) }] });
    const { report, snapshot } = sim.step(0.1);
    expect(report.ok).toBe(true);
    expect(report.balance.maxSpeciesResidual).toBe(0);
    expect(field(snapshot, "a", "molarInventory").value).toEqual([1.1, 1.2]);
    expect(snapshot.gases.map(g => g.mediumId)).toEqual(["b"]);
});
