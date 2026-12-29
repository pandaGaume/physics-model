/**
 * Exercises classical session steps with external loads and contributions from several laws.
 * All laws read the same stage and a rejected request leaves the published snapshot intact.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type IModelDocument } from "../src/model/index.js";
import {
    createSimulation, type IPhysicsSimulation, type IReadonlyPhysicalSnapshot, type ISimulationLaw,
} from "../src/classical/index.js";

function fixture() {
    const design: IModelDocument = {
        id: "shared", revision: 15,
        nodes: [
            { id: "system", definition: "physics.PhysicalSystem" },
            { id: "empty", definition: "physics.PhysicalSystem" },
            { id: "domain", definition: "physics.PhysicalDomain", values: {
                dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min: [0, 0, 0], max: [1, 1, 1] },
            } },
            { id: "gas", definition: "physics.FluidMedium", values: {
                phase: "gas", thermalMode: "fixed", initialTemperature: 300,
                initialMoles: [{ speciesId: "A", moles: 1, molarMass: 0.02 }, { speciesId: "B", moles: 0, molarMass: 0.04 }],
            } },
            { id: "body", definition: "physics.RigidBody", values: {
                mass: 2, inertiaBody: [1, 0, 0, 0, 1, 0, 0, 0, 1],
                initialPose: { position: [1, 1, 1], orientation: [0, 0, 0, 1] },
            } },
        ],
        links: [{ id: "volume", definition: "physics.occupies", ini: "gas", fin: "domain" }],
        properties: [{ id: "sharedT", owner: "Ta", att: "physics.Field.initialValue", value: 0 }],
    };
    for (const id of ["a", "b"]) {
        design.nodes.push(
            { id, definition: "physics.Medium", values: {
                thermalMode: id === "a" ? "lumped" : "fixed", initialTemperature: 273.15, thermalCapacity: 10,
            } },
            { id: "T" + id, definition: "physics.Field", values: {
                quantityKind: "Temperature", unit: "°C", componentShape: [], sampling: { kind: "uniform" },
            }, refs: id === "a" ? undefined : { initialValue: "sharedT" } },
        );
        design.links.push(
            { id: "where" + id, definition: "physics.occupies", ini: id, fin: "domain" },
            { id: "support" + id, definition: "physics.fieldOn", ini: "T" + id, fin: "domain" },
            { id: "bind" + id, definition: "physics.representationField", ini: id, fin: "T" + id, values: { role: "temperature" } },
        );
    }
    for (const id of ["a", "b", "gas", "body"]) {
        design.links.push({ id: "in" + id, definition: "physics.includes", ini: "system", fin: id });
    }
    return compileModel(createPhysicsSchema(), design);
}

test("all evaluators read the same stage and aggregate by canonical ID before a single publication", () => {
    const compiled = fixture();
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const order: string[] = [];
    const committed: number[] = [];
    let sim: IPhysicsSimulation;
    function law(id: string, rate: number): ISimulationLaw {
        return { id, evaluate(view) {
            seen.push(view);
            order.push(id);
            committed.push(sim.read().revision);
            // The negative contribution by itself would make the first temperature invalid.
            return { fieldRates: [{ fieldId: "T" + id, rate }] };
        } };
    }
    const laws = [law("b", 3002), law("a", -3000)];
    sim = createSimulation(compiled, "system", { laws, maxStep: 0.1 });
    laws.length = 0;
    const before = sim.read();
    const { snapshot, report } = sim.step(0.3);
    expect(report).toMatchObject({ ok: true, substeps: 3, revision: 1, acceptedDuration: 0.3, diagnostics: [] });
    expect(order).toEqual(["a", "b", "a", "b", "a", "b"]);
    expect(committed).toEqual([0, 0, 0, 0, 0, 0]);
    expect(seen[0]).toBe(seen[1]);
    expect(seen[2]).toBe(seen[3]);
    expect(seen[2].sampleField("Tb")).toBeCloseTo(273.35, 10);
    expect(seen[0].sampleField("Tb")).toBe(273.15);
    expect(seen[4].getProperty("Ta", "physics.Field.value")).toBeCloseTo(273.55, 10);
    expect(seen[4].getProperty("Ta", "physics.Field.initialValue")).toBeCloseTo(273.15, 10);
    expect(seen[4].getProperty("Ta", "physics.Field.unit")).toBe("K");
    expect(seen[4].getProperty(seen[4].fieldId("gas", "temperature")!, "physics.Field.initialValue")).toBe(300);
    expect(seen.every(view => view.revision === 0)).toBe(true);
    expect(snapshot.clockSeconds).toBe(0.3);
    for (const id of ["Ta", "Tb"]) {
        expect(snapshot.fields.find(field => field.id === id)?.value).toBeCloseTo(273.75, 10);
    }
    expect(sim.read()).toBe(snapshot);
    expect(before.revision).toBe(0);
    expect(compiled.instantiate().getProperty("Ta", "physics.Field.initialValue")).toBe(0);
    expect(compiled.instantiate().getProperty("Tb", "physics.Field.unit")).toBe("°C");
});

test("inventory positivity uses the total rate per component and rolls back earlier successful substeps", () => {
    const sim = createSimulation(fixture(), "system", {
        maxStep: 1,
        laws: [{ id: "test", evaluate(view) {
            const fieldId = view.fieldId("gas", "molarInventory")!;
            return { fieldRates: [{ fieldId, rate: [-2, 1] }, { fieldId, rate: [1.25, 0] }] };
        } }],
    });
    const first = sim.read();
    const failed = sim.step(2);
    expect(failed.report).toMatchObject({ ok: false, acceptedDuration: 0, substeps: 2, revision: 0 });
    expect(failed.snapshot).toBe(first);
    const accepted = sim.step(1);
    expect(accepted.report.ok).toBe(true);
    const inventory = accepted.snapshot.fields.find(field => field.unit === "mol")!;
    expect(inventory.value).toEqual([0.25, 1]);
    expect(() => Object.assign(inventory.value, { 0: 12 })).toThrow(TypeError);
    expect(first.fields.find(field => field.unit === "mol")!.value).toEqual([1, 0]);
    expect(sim.reset()).toEqual(first);
    expect(inventory.value).toEqual([0.25, 1]);
});

test("invalid options, invalid requests and exhaustion never advance the clock", () => {
    const compiled = fixture();
    for (const settings of [{ minStep: 0 }, { minStep: 0.1, maxStep: 0.01 }, { maxSubsteps: 1.5 }, { maxStep: NaN }]) {
        expect(() => createSimulation(compiled, "system", settings)).toThrow(expect.objectContaining({ code: "INVALID_OPTIONS" }));
    }
    const sim = createSimulation(compiled, "system", { minStep: 0.03, maxStep: 0.1, maxSubsteps: 2 });
    const before = sim.read();
    for (const [duration, code] of [
        [0, "INVALID_DURATION"], [-1, "INVALID_DURATION"], [Infinity, "INVALID_DURATION"],
        [NaN, "INVALID_DURATION"], [0.02, "MIN_STEP"], [0.21, "MAX_SUBSTEPS"],
    ] as const) {
        const { report, snapshot } = sim.step(duration);
        expect(snapshot).toBe(before);
        expect(report).toMatchObject({ ok: false, revision: 0, acceptedDuration: 0, substeps: 0, diagnostics: [{ code }] });
    }
    expect(sim.step(0.11).report).toMatchObject({ ok: true, substeps: 2 });
    sim.dispose();
    sim.dispose();
    for (const fn of [() => sim.read(), () => sim.reset(), () => sim.step(1)]) {
        expect(fn).toThrow(expect.objectContaining({ code: "DISPOSED" }));
    }
});

test("decimal step boundaries tolerate rounding without admitting a shorter substep", () => {
    const sim = createSimulation(fixture(), "system", { minStep: 0.1, maxStep: 0.1 });
    const committed = sim.step(0.3);
    expect(committed.report).toMatchObject({ ok: true, substeps: 3, acceptedDuration: 0.3 });
    expect(committed.snapshot.clockSeconds).toBe(0.3);
    const rejected = sim.step(0.3 - 1e-10);
    expect(rejected.report).toMatchObject({ ok: false, acceptedDuration: 0, diagnostics: [{ code: "MIN_STEP" }] });
    expect(rejected.snapshot).toBe(committed.snapshot);
});

function twoSystems() {
    const schema = createPhysicsSchema();
    schema.link("probe", "physics.PhysicalSystem", "physics.PhysicalSystem", { transient: true });
    schema.attribute("probe", "caption", { kind: "string", required: true });
    return compileModel(schema, {
        id: "pair", revision: 0, links: [],
        nodes: ["a", "b"].map(id => ({ id, definition: "physics.PhysicalSystem" })),
        properties: ["a", "b"].map(owner => ({
            id: "label-" + owner, owner, att: "physics.PhysicalElement.label", value: owner,
        })),
    });
}

test("a transient link cannot claim the ID of an implicit session field", () => {
    const sim = createSimulation(twoSystems(), "a", {
        laws: [{ id: "probe-law", evaluate(view) {
            const id = view.fieldId("a", "gravity")!;
            return { sessionLinks: [{ id, definition: "probe", ini: "a", fin: "a", values: { caption: "ok" } }] };
        } }],
    });
    const initial = sim.read();
    const { report, snapshot } = sim.step(0.001);
    expect(report).toMatchObject({ ok: false, acceptedDuration: 0, diagnostics: [{ code: "DUPLICATE_ID" }] });
    expect(snapshot).toBe(initial);
});

test("a transient link with local endpoints can alias only properties from its own system", () => {
    const sim = createSimulation(twoSystems(), "a", {
        laws: [{ id: "probe-law", evaluate(view) {
            const caption = view.revision === 0 ? "label-a" : "label-b";
            return { sessionLinks: [{ id: "link", definition: "probe", ini: "a", fin: "a", refs: { caption } }] };
        } }],
    });
    const committed = sim.step(0.001);
    expect(committed.report.ok).toBe(true);
    const rejected = sim.step(0.001);
    expect(rejected.report).toMatchObject({ ok: false, acceptedDuration: 0, diagnostics: [{ code: "INVALID_REFERENCE" }] });
    expect(rejected.snapshot).toBe(committed.snapshot);
});

test("one compiled graph can bind disjoint systems, with no mutable storage shared between sessions", () => {
    const model = fixture(), a = createSimulation(model, "system"), b = createSimulation(model, "system");
    const empty = createSimulation(model, "empty").read();
    expect(empty.bodies).toHaveLength(0);
    expect(empty.fields).toHaveLength(1);
    expect(empty.fields[0].value).toEqual([0, 0, 0]);
    const samples = (sim: IPhysicsSimulation) => sim.read().fields.find(f => f.unit === "mol")!.value;
    expect(samples(a)).not.toBe(samples(b));
    expect(() => Object.assign(a.read().bodies[0].pose.position, { 0: 99 })).toThrow(TypeError);
    expect(() => Object.assign(a.read().fields[0].bindings, { length: 0 })).toThrow(TypeError);
    expect(() => Object.assign(a.read(), { revision: 99 })).toThrow(TypeError);
    a.dispose();
    expect(b.step(0.002).report.ok).toBe(true);
});

test("a law receives a frozen load resultant about the body centre and invalid loads are rejected", () => {
    let captured: IReadonlyPhysicalSnapshot | undefined;
    const sim = createSimulation(fixture(), "system", { laws: [
        { id: "observe", evaluate(view) { captured = view; return {}; } },
    ] });
    expect(sim.step(0.001, [
        { bodyId: "body", force: [0, 0, 2], pointWorld: [2, 1, 1] },
        { bodyId: "body", force: [1, 0, 0], torque: [0, 1, 0] },
    ]).report.ok).toBe(true);
    expect(captured!.loads).toEqual([{ bodyId: "body", force: [1, 0, 2], torque: [0, -1, 0] }]);
    expect(Object.isFrozen(captured!.loads[0].torque)).toBe(true);
    expect(captured!.getProperty("body", "physics.RigidBody.pose")).toEqual(captured!.bodies[0].pose);
    const before = sim.read();
    for (const bodyId of ["unknown", "body"]) {
        const outcome = sim.step(0.001, [{ bodyId, force: [1, 0, bodyId === "body" ? NaN : 0] }]);
        expect(outcome.report.diagnostics[0].code).toBe("INVALID_LOAD");
        expect(outcome.snapshot).toBe(before);
    }
});

test("a world application point follows the moving lever arm and failed work stays private", () => {
    const observed: number[] = [];
    const sim = createSimulation(fixture(), "system", {
        laws: [{ id: "observe", evaluate(view) {
            observed.push(view.loads[0].torque[1]);
            return {};
        } }],
    });
    const { report, snapshot } = sim.step(0.004, [
        { bodyId: "body", force: [2, 0, 0] },
        { bodyId: "body", force: [0, 0, 2], pointWorld: [2, 1, 1] },
    ]);
    expect(report.ok).toBe(true);
    expect(observed[0]).toBe(-2);
    expect(observed[1]).toBeCloseTo(-2 * (1 - 0.002 ** 2), 12);
    expect(snapshot.bodies[0].angularVelocity[1]).toBeCloseTo(0.002 * (observed[0] + observed[1]), 12);
    expect(report.balance.externalWork).toBeGreaterThan(0);
    const failure = sim.step(0.002, [{ bodyId: "body", force: [1e300, 0, 0] }]);
    expect(failure.report.ok).toBe(false);
    expect(failure.report.balance.externalWork).toBe(0);
    expect(failure.snapshot).toBe(snapshot);
    sim.dispose();
});

test("nonfinite, mismatched and read-only contributions leave the published snapshot intact", () => {
    const model = fixture();
    for (const [fieldId, rate, code] of [
        ["Ta", NaN, "INVALID_RATE"], ["Tb", [1], "INVALID_RATE"], ["Ta", -1e9, "INVALID_FIELD_VALUE"],
        ["unknown", 1, "UNKNOWN_FIELD"], ["session:system:gravity", [0, 0, 1], "READ_ONLY_FIELD"],
    ] as const) {
        const simulation = createSimulation(model, "system", {
            laws: [{ id: "invalid", evaluate: () => ({ fieldRates: [{ fieldId, rate }] }) }],
        });
        const before = simulation.read();
        const { snapshot, report } = simulation.step(0.001);
        expect(snapshot).toBe(before);
        expect(report.diagnostics[0].code).toBe(code);
    }
});
