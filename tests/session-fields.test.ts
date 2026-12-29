/**
 * Checks how a session binds explicit and implicit fields and converts samples to SI.
 * Aliases must share a writer even when owners use different names for the same value.
 */
import { expect, test } from "vitest";
import { bindFields, fieldRole } from "../src/classical/fields.js";
import { createSimulation } from "../src/classical/index.js";
import { compileModel, createPhysicsSchema, type IModelDocument, type IModelNode } from "../src/model/index.js";

function fixture(): IModelDocument {
    return {
        id: "field-bindings", revision: 1,
        nodes: [
            { id: "world", definition: "physics.PhysicalSystem" },
            { id: "volume", definition: "physics.PhysicalDomain", values: {
                dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min: [0, 0, 0], max: [1, 1, 1] },
            } },
        ],
        links: [],
    };
}

function field(doc: IModelDocument, id: string, quantityKind: string, unit: string, initialValue: unknown): IModelNode {
    const node: IModelNode = {
        id, definition: "physics.Field", values: {
            quantityKind, unit, initialValue, sampling: { kind: "uniform" },
            componentShape: Array.isArray(initialValue) ? [initialValue.length] : [],
        },
    };
    doc.nodes.push(node);
    doc.links.push({ id: "support-" + id, definition: "physics.fieldOn", ini: id, fin: "volume" });
    return node;
}

function bind(doc: IModelDocument, ...members: string[]) {
    const model = compileModel(createPhysicsSchema(), doc).instantiate();
    return bindFields(model, new Set(members));
}

test("standard role lookup ignores case and preserves extension names", () => {
    expect(fieldRole("Temperature")).toBe("temperature");
    expect(fieldRole("MOLARINVENTORY")).toBe("molarInventory");
    expect(fieldRole("SampleIndex")).toBe("SampleIndex");
});

test("implicit fields use the schema's qualified keys when a specialization introduces a homonym", () => {
    const schema = createPhysicsSchema();
    schema.define("app.CustomField", "physics.Field");
    schema.attribute("app.CustomField", "unit", { kind: "string" });
    const compiled = compileModel(schema, fixture());
    let field: unknown;
    const session = createSimulation(compiled, "world", {
        laws: [{ id: "observe", evaluate(view) {
            field = view.resolve(view.fieldId("world", "gravity")!);
            return {};
        } }],
    });
    expect(session.step(0.002).report.ok).toBe(true);
    expect(Object.getOwnPropertyDescriptor(field, "physics.Field:unit")?.value).toBe("m/s²");
    expect(Object.getOwnPropertyDescriptor(field, "unit")).toBeUndefined();
});

test("SI conversion handles affine temperature, units by key and symbol, vectors and grid samples", () => {
    const doc = fixture();
    field(doc, "celsius", "Temperature", "°C", 25);
    field(doc, "speed", "Velocity", "kph", [36, 0, -72]);
    field(doc, "degrees", "Angle", "°", 180);
    const grid = field(doc, "pressure", "Pressure", "kPa", [1, 2]);
    grid.values!.componentShape = [];
    grid.values!.sampling = {
        kind: "regularGrid", counts: [1, 1, 2], origin: [0, 0, 0], spacing: [1, 1, 1], interpolation: "linear",
    };
    field(doc, "g", "Acceleration", "g", [0, 0, -1]);
    doc.links.push({ id: "gravity", definition: "physics.gravityField", ini: "world", fin: "g" });
    const values = bind(doc, "pressure", "speed", "world", "celsius", "degrees");
    expect(values.map(({ id, unit, value }) => [id, unit, value])).toEqual([
        ["celsius", "K", 298.15], ["degrees", "rad", Math.PI], ["g", "m/s²", [0, 0, -9.80665]],
        ["pressure", "Pa", [1000, 2000]], ["speed", "m/s", [10, 0, -20]],
    ]);
    expect(grid.values!.initialValue).toEqual([1, 2]);
});

test("session defaults stay deterministic and independent of insertion order or design IDs", () => {
    const doc = fixture();
    doc.nodes.push(
        { id: "session:world:gravity", definition: "physics.PhysicalState" },
        { id: "snow", definition: "physics.GranularMedium", values: { initialSettlement: 0.02 } },
        { id: "air", definition: "physics.FluidMedium", values: {
            phase: "gas", thermalMode: "fixed", initialTemperature: 270,
            initialMoles: [{ speciesId: "O2", moles: 1, molarMass: 0.032 }, { speciesId: "N2", moles: 4, molarMass: 0.028 }],
        } },
    );
    for (const id of ["snow", "air"]) {
        doc.links.push({ id: "where-" + id, definition: "physics.occupies", ini: id, fin: "volume" });
    }
    const model = compileModel(createPhysicsSchema(), doc).instantiate();
    const first = bindFields(model, new Set(["snow", "air", "world"]));
    expect(first.map(({ id, value, producerId }) => [id, value, producerId])).toEqual([
        ["session:air:molarInventory", [4, 1], "air"],
        ["session:air:temperature", 270, undefined],
        ["session:snow:settlement", 0.02, undefined],
        ["session:world:gravity#1", [0, 0, 0], undefined],
    ]);
    const second = bindFields(model, new Set(["world", "air", "snow"]));
    expect(second).toEqual(first);
    expect(second[0].value).not.toBe(first[0].value);
    expect(model.toDocument()).toEqual(doc);
});

test("alias readers reuse the writer of a canonical value and suppress duplicate implicit fields", () => {
    const doc = fixture();
    doc.properties = [{ id: "shared", owner: "Ta", att: "physics.Field.initialValue", value: 32 }];
    for (const id of ["a", "b"]) {
        const node = field(doc, "T" + id, "Temperature", id === "a" ? "f" : "°F", 0);
        delete node.values!.initialValue;
        if (id === "b") node.refs = { initialValue: "shared" };
        doc.nodes.push({ id, definition: "physics.Medium", values: {
            thermalMode: id === "a" ? "lumped" : "fixed", initialTemperature: 300, thermalCapacity: 100,
        } });
        doc.links.push({ id: "where-" + id, definition: "physics.occupies", ini: id, fin: "volume" },
            { id: "T-" + id, definition: "physics.representationField", ini: id, fin: "T" + id, values: { role: "Temperature" } });
    }
    const fields = bind(doc, "b", "a");
    expect(fields).toHaveLength(2);
    for (const sample of fields) {
        expect(sample).toMatchObject({ key: "shared", producerId: "a", unit: "K" });
        expect(sample.value as number).toBeCloseTo(273.15, 10);
    }
});

test("two implicit fields must not integrate the same materialized initial temperature", () => {
    const doc = fixture();
    for (const id of ["a", "b"]) {
        doc.nodes.push({ id, definition: "physics.Medium", values: { thermalMode: "lumped", thermalCapacity: 20 } });
        doc.links.push({ id: "at-" + id, definition: "physics.occupies", ini: id, fin: "volume" });
    }
    doc.properties = [{ id: "T", owner: "a", att: "physics.Medium.initialTemperature", value: 290 }];
    doc.nodes[3].refs = { initialTemperature: "T" };
    expect(() => bind(doc, "a", "b")).toThrow(expect.objectContaining({ code: "MULTIPLE_PRODUCERS" }));
});

test("only fields in scope require numeric SI data at bind", () => {
    const doc = fixture();
    field(doc, "physical", "MassDensity", "g/cm³", 1);
    field(doc, "custom", "OtherDomain", "custom", 1);
    field(doc, "invalid", "Temperature", "c", -300);
    field(doc, "lowP", "Pressure", "Pa", -1);
    field(doc, "lowD", "MassDensity", "kg/m³", -1);
    field(doc, "binary", "Pressure", "Pa", "buffer");
    doc.resources = [{ id: "buffer", dtype: "float64", codec: "raw", shape: [], revision: 1 }];
    expect(bind(doc, "physical")[0]).toMatchObject({ unit: "kg/m³", value: 1000 });
    for (const [id, code] of [
        ["custom", "UNSUPPORTED_UNIT"], ["binary", "MISSING_FIELD_DATA"], ["invalid", "INVALID_FIELD_VALUE"],
        ["lowP", "INVALID_FIELD_VALUE"], ["lowD", "INVALID_FIELD_VALUE"],
    ]) {
        expect(() => bind(doc, id)).toThrow(expect.objectContaining({ code, subjectId: id }));
    }
});
