/**
 * Checks field shapes, units and role bindings at design time.
 * Grid axes and component axes stay independent, and aliases share a single producer.
 */
import { describe, expect, it } from "vitest";
import { createPhysicsSchema, loadModel, type IModelDocument, type IModelNode } from "../src/model/index.js";

const load = (doc: IModelDocument) => loadModel(createPhysicsSchema(), doc);

function design(): IModelDocument {
    return {
        id: "field-model", revision: 1,
        nodes: [{
            id: "surface", definition: "physics.PhysicalDomain",
            values: { dimension: 2, embeddingDimension: 3, geometry: { kind: "plane", point: [0, 0, 0], normal: [0, 0, 1] } },
        }],
        links: [],
    };
}

function addField(doc: IModelDocument, id: string, values: Record<string, unknown> = {}): IModelNode {
    const field = {
        id, definition: "physics.Field",
        values: { quantityKind: "Temperature", unit: "K", componentShape: [], sampling: { kind: "uniform" }, initialValue: 290, ...values },
    };
    doc.nodes.push(field);
    doc.links.push({ id: "on-" + id, definition: "physics.fieldOn", ini: id, fin: "surface" });
    return field;
}

function bind(doc: IModelDocument, owner: string, role: string, field: string) {
    doc.links.push({
        id: [owner, role, field].join("-"), definition: "physics.representationField",
        ini: owner, fin: field, values: { role },
    });
}

const grid = { kind: "regularGrid", counts: [2, 4], spacing: [0.5, 1], origin: [0, 0], interpolation: "linear" };
const acceleration = { quantityKind: "acceleration", unit: "m/s²", componentShape: [3], initialValue: [0, 0, -9.81] };
const resource = { id: "samples", codec: "raw", dtype: "float64", shape: [2, 4, 3], revision: 1 };

describe("field storage", () => {
    it("represents a uniform scalar on a zero-dimensional support without a frame", () => {
        const doc = design();
        doc.nodes[0]!.values = { dimension: 0, embeddingDimension: 0, geometry: { kind: "point", position: [] } };
        addField(doc, "T");
        const model = load(doc).clone();
        expect(model.getProperty("T", "physics.Field.initialValue")).toBe(290);
        expect(model.instances("physics.ReferenceFrame")).toHaveLength(0);
    });

    it("keeps two grid axes independent of the three vector components and embedding axes", () => {
        const doc = design();
        doc.nodes.push({ id: "system", definition: "physics.PhysicalSystem" });
        addField(doc, "g", { ...acceleration, sampling: grid, initialValue: Array(24).fill(0) });
        doc.links.push({ id: "gravity", definition: "physics.gravityField", ini: "system", fin: "g" });
        expect(load(doc).clone().toDocument()).toEqual(doc);
    });

    it("accepts a canonical resource by id and by descriptor, with the component axis last", () => {
        const doc = design();
        doc.resources = [resource];
        addField(doc, "a", { ...acceleration, sampling: grid, initialValue: "samples" });
        addField(doc, "b", { ...acceleration, sampling: grid, initialValue: resource });
        expect(load(doc).toDocument()).toEqual(doc);
        doc.resources = [{ ...resource, shape: [3, 2, 4] }];
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_SHAPE", subjectId: "a" }));
        doc.resources = [{ ...resource, revision: 2 }];
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_RESOURCE", subjectId: "b" }));
    });

    it("keeps extension roles, quantity kinds and non-vector component shapes open", () => {
        const doc = design();
        addField(doc, "tensor", { quantityKind: "CustomTensor", unit: "u", componentShape: [2, 2], initialValue: [1, 0, 0, 1] });
        doc.nodes.push({ id: "body", definition: "physics.Body" });
        bind(doc, "body", "customRole", "tensor");
        expect(load(doc).toDocument()).toEqual(doc);
    });

    it.each([
        { reason: "a grid with the wrong rank", change: { counts: [8], spacing: [1], origin: [0] } },
        { reason: "a zero spacing", change: { spacing: [0, 1] } },
        { reason: "a zero extent", change: { counts: [0, 4] } },
        { reason: "fractional counts", change: { counts: [0.5, 16] } },
        { reason: "missing origin coordinates", change: { origin: [0] } },
        { reason: "unsupported interpolation", change: { interpolation: "cubic" } },
        { reason: "an unknown sampling method", change: { kind: "unknown" } },
    ])("rejects $reason", ({ change }) => {
        const doc = design();
        addField(doc, "T", { sampling: { ...grid, ...change }, initialValue: Array(8).fill(290) });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_SAMPLING", subjectId: "T" }));
    });

    it.each([
        { reason: "incompatible units", change: { unit: "m" }, code: "INVALID_UNIT" },
        { reason: "a short data array", change: { sampling: grid, initialValue: [1, 2] }, code: "INVALID_FIELD_SHAPE" },
        { reason: "zero components", change: { componentShape: [0] }, code: "INVALID_FIELD_SHAPE" },
        { reason: "an unresolved resource", change: { initialValue: "missing" }, code: "RESOURCE_MISSING" },
    ])("rejects $reason", ({ change, code }) => {
        const doc = design();
        addField(doc, "T", change);
        expect(() => load(doc)).toThrow(expect.objectContaining({ code, subjectId: "T" }));
    });

    it("checks the frame against the embedding dimension, even for a two-dimensional grid", () => {
        const doc = design();
        addField(doc, "g", { ...acceleration, sampling: grid, initialValue: Array(24).fill(0) });
        doc.nodes.push({
            id: "frame", definition: "physics.ReferenceFrame",
            values: { dimension: 2, transform: { translation: [0, 0], basis: [1, 0, 0, 1] } },
        });
        doc.links.push({ id: "frame-of-g", definition: "physics.fieldFrame", ini: "g", fin: "frame" });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_FRAME", subjectId: "g" }));
    });
});

function medium(doc: IModelDocument, id: string, thermalMode: "lumped" | "fixed") {
    doc.nodes.push({ id, definition: "physics.Medium", values: { thermalMode, initialTemperature: 290, thermalCapacity: 50 } });
    doc.links.push({ id: "occupies-" + id, definition: "physics.occupies", ini: id, fin: "surface" });
}

function alias(doc: IModelDocument) {
    const a = addField(doc, "Ta"), b = addField(doc, "Tb");
    delete a.values!.initialValue;
    delete b.values!.initialValue;
    doc.properties = [{ id: "shared", owner: a.id, att: "physics.Field.initialValue", value: 290 }];
    b.refs = { initialValue: "shared" };
    return b;
}

describe("field bindings and ownership", () => {
    it("counts the active equation of state as pressure producer and sizes the species axis from the inventory", () => {
        const doc = design();
        doc.nodes[0]!.values = {
            dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min: [0, 0, 0], max: [1, 1, 1] },
        };
        addField(doc, "p", { quantityKind: "Pressure", unit: "Pa", initialValue: 1e5 });
        const inventory = addField(doc, "n", {
            quantityKind: "AmountOfSubstance", unit: "mol", componentShape: [1], initialValue: [1],
        });
        for (const id of ["a", "b"]) {
            doc.nodes.push({
                id, definition: "physics.FluidMedium", values: {
                    phase: "gas", thermalMode: "fixed", initialTemperature: 290,
                    initialMoles: [{ speciesId: "N2", moles: 1, molarMass: 0.028 }],
                },
            }, {
                id: "law-" + id, definition: "physics.ConstitutiveLaw",
                values: { kernelKind: "idealGas", parameters: { kind: "idealGas" }, enabled: id === "a" },
            });
            doc.links.push({ id: "at-" + id, definition: "physics.occupies", ini: id, fin: "surface" }, {
                id: "eos-" + id, definition: "physics.lawForMedium", ini: "law-" + id, fin: id,
                values: { role: "equationOfState" },
            });
            bind(doc, id, "pressure", "p");
        }
        bind(doc, "a", "molarInventory", "n");
        expect(load(doc).toDocument()).toEqual(doc);
        doc.nodes.find(n => n.id === "law-b")!.values!.enabled = true;
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "MULTIPLE_PRODUCERS" }));
        doc.nodes.find(n => n.id === "law-b")!.values!.enabled = false;
        Object.assign(inventory.values!, { componentShape: [2], initialValue: [1, 0] });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_SHAPE", subjectId: "a-molarInventory-n" }));
    });

    it("allows explicit sharing with a reader, but detects two producers of the same field", () => {
        const doc = design();
        addField(doc, "T");
        medium(doc, "a", "lumped");
        medium(doc, "b", "fixed");
        bind(doc, "a", "temperature", "T");
        bind(doc, "b", "temperature", "T");
        expect(load(doc).toDocument()).toEqual(doc);
        doc.nodes.find(n => n.id === "b")!.values!.thermalMode = "lumped";
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "MULTIPLE_PRODUCERS" }));
    });

    it("detects two producers through aliases even when the fields have different identities", () => {
        const doc = design();
        alias(doc);
        medium(doc, "a", "lumped");
        medium(doc, "b", "lumped");
        bind(doc, "a", "temperature", "Ta");
        bind(doc, "b", "temperature", "Tb");
        doc.nodes.reverse();
        doc.links.reverse();
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "MULTIPLE_PRODUCERS" }));
    });

    it("preserves equal independent values and rejects duplicate roles per representation", () => {
        const doc = design();
        for (const id of ["a", "b"]) {
            addField(doc, "T" + id);
            medium(doc, id, "lumped");
            bind(doc, id, "temperature", "T" + id);
        }
        expect(load(doc).clone().toDocument()).toEqual(doc);
        bind(doc, "a", "temperature", "Tb");
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "DUPLICATE_FIELD_ROLE" }));
    });

    it("accepts a Quantia key and its symbol on one value without mixing temperature scales", () => {
        const doc = design();
        const b = alias(doc);
        b.values!.unit = "k";
        expect(load(doc).toDocument()).toEqual(doc);
        b.values!.unit = "°C";
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_ALIAS" }));
    });

    it("checks contextual metadata on aliases of the same attribute", () => {
        const doc = design();
        const b = alias(doc);
        expect(load(doc).clone().propertyId(b.id, "physics.Field.initialValue")).toBe("shared");
        Object.assign(b.values!, { quantityKind: "Pressure", unit: "Pa" });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_ALIAS" }));
    });

    it("rejects a valid field used for the wrong quantity or component shape", () => {
        const doc = design();
        const field = addField(doc, "g");
        doc.nodes.push({ id: "system", definition: "physics.PhysicalSystem" });
        doc.links.push({ id: "gravity", definition: "physics.gravityField", ini: "system", fin: "g" });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_ROLE" }));
        Object.assign(field.values!, { quantityKind: "Acceleration", unit: "m/s²" });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_SHAPE", subjectId: "gravity" }));
    });
});

describe("V1 role and unit catalogue", () => {
    it.each([
        ["temperature", "Temperature", "°C", []],
        ["density", "MassDensity", "kg/m³", []],
        ["density", "Density", "kgpm3", []],
        ["pressure", "Pressure", "kPa", []],
        ["molarInventory", "AmountOfSubstance", "mol", [2]],
        ["electricPotential", "ElectricPotential", "V", []],
        ["electricPotential", "Voltage", "volt", []],
        ["settlement", "Length", "mm", []],
        ["velocity", "Velocity", "m/s", [3]],
        ["velocity", "Speed", "kph", [3]],
        ["gravity", "Acceleration", "mps2", [3]],
    ] as const)("checks the quantity and unit for %s", (role, quantityKind, unit, componentShape) => {
        const doc = design();
        const field = addField(doc, "f", {
            quantityKind, unit, componentShape, initialValue: componentShape.length ? Array(componentShape[0]).fill(1) : 1,
        });
        doc.nodes.push({ id: "reader", definition: "physics.Body" });
        bind(doc, "reader", role, "f");
        expect(load(doc).toDocument()).toEqual(doc);
        field.values!.unit = "kg";
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_UNIT", subjectId: "f" }));
    });
});
