/**
 * Checks directed containment, state membership and material inventories at design time.
 * Shared ancestors are valid, while cycles and inconsistent composition fractions must fail.
 */
import { describe, expect, it } from "vitest";
import { createPhysicsSchema, loadModel, type IModelDocument, type IModelNode } from "../src/model/index.js";

const point = { dimension: 0, embeddingDimension: 0, geometry: { kind: "point", position: [] } };
const frame = { dimension: 1, transform: { translation: [0], basis: [1] } };
const load = (doc: IModelDocument) => loadModel(createPhysicsSchema(), doc);

describe("directed physical structures", () => {
    it.each([
        { role: "precedes", type: "PhysicalState", values: {} },
        { role: "domainPartOf", type: "PhysicalDomain", values: point },
        { role: "frameParent", type: "ReferenceFrame", values: frame },
        { role: "bodyPart", type: "Body", values: {} },
    ])("accepts a chain and rejects a cycle in $role", ({ role, type, values }) => {
        const definition = "physics." + role;
        const doc: IModelDocument = {
            id: "chain", revision: 0,
            nodes: ["a", "b", "c"].map(id => ({ id, definition: "physics." + type, values })),
            links: [{ id: "ab", definition, ini: "a", fin: "b" }, { id: "bc", definition, ini: "b", fin: "c" }],
        };
        expect(load(doc).ends("bc").fin).toBe("c");
        doc.links.push({ id: "ca", definition, ini: "c", fin: "a" });
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "CYCLIC_RELATION", message: expect.stringContaining(role) }));
    });

    it("allows a domain to belong to two larger domains with a common ancestor", () => {
        const doc = {
            id: "dag", revision: 0,
            nodes: ["a", "b", "c", "d"].map(id => ({ id, definition: "physics.PhysicalDomain", values: point })),
            links: ["ab", "ac", "bd", "cd"].map(id => ({ id, definition: "physics.domainPartOf", ini: id[0], fin: id[1] })),
        };
        expect(load(doc).outgoing("a")).toHaveLength(2);
    });

    it("checks explicitly represented state scopes as unordered sets", () => {
        const doc: IModelDocument = {
            id: "history", revision: 0,
            nodes: [
                ...["a", "b"].map(id => ({ id, definition: "physics.Body" })),
                ...["x", "y"].map(id => ({ id, definition: "physics.PhysicalState" })),
            ],
            links: [
                { id: "next", definition: "physics.precedes", ini: "x", fin: "y", values: { elapsed: 0 } },
                ...["xa", "xb", "yb", "ya"].map(id => ({ id, definition: "physics.stateOf", ini: id[0], fin: id[1] })),
            ],
        };
        expect(load(doc).clone().toDocument()).toEqual(doc);
        doc.links[0]!.values!.elapsed = -0.5;
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INVALID_VALUE" }));
        doc.links[0]!.values!.elapsed = 0;
        doc.links.pop();
        expect(() => load(doc)).toThrow(expect.objectContaining({ code: "INCONSISTENT_SCOPE", subjectId: "next" }));
    });

    it("forbids a system including itself", () => {
        expect(() => load({
            id: "design", revision: 0, nodes: [{ id: "s", definition: "physics.PhysicalSystem" }],
            links: [{ id: "loop", definition: "physics.includes", ini: "s", fin: "s" }],
        })).toThrow(expect.objectContaining({ code: "SELF_REFERENCE", subjectId: "loop" }));
    });
});

function material(values: Record<string, unknown>, type = "Medium"): IModelDocument {
    return {
        id: "materials", revision: 0,
        nodes: [
            { id: "domain", definition: "physics.PhysicalDomain", values: point },
            { id: "m", definition: "physics." + type, values },
        ],
        links: [{ id: "location", definition: "physics.occupies", ini: "m", fin: "domain" }],
    };
}

describe("material composition and inventory", () => {
    const component = { speciesId: "ice", fraction: 0.6 };
    const other = { speciesId: "water", fraction: 0.4 };
    it.each(["mass", "mole"])("accepts normalized %s fractions within tolerance", basis => {
        const doc = material({ composition: { basis, components: [component, { ...other, fraction: 0.4000000005 }] } });
        expect(load(doc).toDocument()).toEqual(doc);
    });
    it.each([
        { basis: "volume", components: [component, other] },
        { basis: "mass", components: [{ speciesId: "ice", fraction: 0.4 }, component] },
        { basis: "mole", components: [{ ...other, fraction: -0.1 }, component] },
        { basis: "mass", components: [{ ...other, fraction: 0.400000002 }, component] },
        { basis: "mole", components: [null] },
        { basis: "mole", components: [] },
    ])("rejects invalid fractions or species %#", composition => {
        expect(() => load(material({ composition }))).toThrow(expect.objectContaining({ name: "ModelError", subjectId: "m" }));
    });

    const species = { speciesId: "water", moles: 0, molarMass: 0.018 };
    it.each([
        { initialMoles: [species, species] }, { initialMoles: [{ ...species, moles: -1 }] },
        { initialMoles: [{ ...species, molarMass: 0 }] }, { initialMoles: [null] },
    ])("rejects inconsistent inventory %#", values => {
        expect(() => load(material({ phase: "gas", ...values }, "FluidMedium"))).toThrow(
            expect.objectContaining({ code: "INVALID_SPECIES" }),
        );
    });

    it.each([
        { type: "Medium", values: { thermalMode: "fixed" } },
        { type: "Medium", values: { thermalMode: "lumped", initialTemperature: 298 } },
        { type: "Medium", values: { thermalMode: "fixed", initialTemperature: 0 } },
        { type: "Medium", values: { thermalCapacity: -1 } },
        { type: "SolidMedium", values: { mass: 0 } },
        { type: "SolidMedium", values: { density: -1 } },
        { type: "GranularMedium", values: { initialPorosity: 1 } },
        { type: "GranularMedium", values: { initialSettlement: -1 } },
    ])("rejects invalid physical data on $type %#", ({ type, values }) => {
        expect(() => load(material(values, type))).toThrow(expect.objectContaining({ name: "ModelError", subjectId: "m" }));
    });
});

describe("design values and session properties", () => {
    it("reads defaults without creating persisted bindings", () => {
        const doc = material({}, "GranularMedium");
        const model = load(doc);
        expect(model.getProperty("m", "physics.Medium.thermalMode")).toBe("none");
        expect(model.getProperty("m", "physics.GranularMedium.initialSettlement")).toBe(0);
        expect(model.getProperty("domain", "physics.GranularMedium.initialSettlement")).toBeUndefined();
        expect(model.clone().toDocument()).toEqual({ ...doc, nodes: [doc.nodes[0], { id: "m", definition: "physics.GranularMedium" }] });
    });

    it.each([
        { definition: "physics.PhysicalState", values: { clockValue: 1 } },
        { definition: "physics.PhysicalState", values: { stateRevision: 0 } },
        { definition: "physics.PhysicalState", values: { snapshot: "past" } },
        { definition: "physics.Field", values: { value: 1 } },
        { definition: "physics.RigidBody", values: { pose: {} } },
        { definition: "physics.RigidBody", values: { angularVelocity: [0, 0, 0] } },
    ])("rejects persisted runtime values on $definition %#", ({ definition, values }) => {
        const node: IModelNode = { id: "n", definition, values };
        expect(() => load({ id: "d", revision: 0, nodes: [node], links: [] })).toThrow(
            expect.objectContaining({ code: "DERIVED_ATTRIBUTE", subjectId: "n" }),
        );
    });
});
