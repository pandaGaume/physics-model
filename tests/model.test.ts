/**
 * Exercises schema constraints, document loading and independent graph revisions.
 * Each model defines its state membership rules and each session preserves the compiled design.
 */
import { describe, expect, it } from "vitest";
import { compileModel, createPhysicsSchema, loadModel, ModelError, PhysicsSchema, type IModelDocument } from "../src/model/index.js";

function fixture() {
    const schema = createPhysicsSchema();
    schema.define("example.Representation", "physics.PhysicalRepresentation");
    schema.attribute("example.Representation", "sample", { kind: "object", required: true });
    const doc: IModelDocument = {
        id: "design",
        revision: 3,
        nodes: [
            { id: "r", definition: "example.Representation", values: { sample: { coordinates: [1, 2, 3] } } },
            { id: "s", definition: "physics.PhysicalState" },
        ],
        links: [{ id: "membership", definition: "physics.stateOf", ini: "s", fin: "r" }],
    };
    return { schema, doc };
}

describe("model boundaries", () => {
    it("resolves native stateOf without requiring a spatial domain or a clock", () => {
        const { schema, doc } = fixture();
        const model = loadModel(schema, doc);
        expect(model.ends("membership")).toEqual({ ini: "s", fin: "r" });
        expect(model.instances("physics.PhysicalRepresentation")).toEqual([model.resolve("r")]);
        expect(model.definitionId("membership")).toBe("physics.stateOf");
        expect(model.getProperty("r", "example.Representation.sample")).toEqual({ coordinates: [1, 2, 3] });
        expect(model.propertyId("r", "example.Representation.sample")).toBeUndefined();
        expect(model.getProperty("r", "physics.PhysicalElement.label")).toBeUndefined();
        expect(model.toDocument()).toEqual(doc);
    });

    it("lets a model add its own membership between existing classes", () => {
        const { schema, doc } = fixture();
        doc.links = [];
        expect(loadModel(schema, doc).toDocument()).toEqual(doc);
        schema.link("example.inState", "physics.PhysicalRepresentation", "physics.PhysicalState", { minIn: 1 });
        expect(() => loadModel(schema, doc)).toThrow(/example.inState.minIn/);
        doc.links.push({ id: "local", definition: "example.inState", ini: "r", fin: "s" });
        const model = loadModel(schema, doc).clone();
        expect(model.incoming("s", "example.inState")[0]?.oini).toBe(model.resolve("r"));
        expect(model.outgoing("s", "physics.stateOf")).toHaveLength(0);
    });

    it("enforces stateOf only when the consuming model requires it", () => {
        const { schema, doc } = fixture();
        schema.validateWith(model => {
            for (const state of model.instances("physics.PhysicalState")) {
                if (!model.outgoing(state.id, "physics.stateOf").length) {
                    throw new ModelError("MISSING_SCOPE", state.id, "Expected a represented object");
                }
            }
        });
        expect(loadModel(schema, doc).toDocument()).toEqual(doc);
        doc.links = [];
        expect(() => loadModel(schema, doc)).toThrow(expect.objectContaining({ code: "MISSING_SCOPE", subjectId: "s" }));
    });

    it("rejects nested ATT declarations while preserving links to materialized properties", () => {
        const { schema, doc } = fixture();
        const att = "example.Representation.sample";
        expect(() => schema.attribute(att, "value", { kind: "number", required: true })).toThrow(
            expect.objectContaining({ code: "INVALID_OWNER", subjectId: att + ".value" }),
        );
        expect(schema.definition(att + ".value")).toBeUndefined();
        schema.link("example.track", "physics.PhysicalState", att);
        delete doc.nodes[0]!.values;
        doc.properties = [{ id: "reading", owner: "r", att, value: { coordinates: [1, 2, 3] } }];
        doc.links.push({ id: "track", definition: "example.track", ini: "s", fin: "reading" });
        const saved = loadModel(schema, doc).clone().toDocument();
        const model = loadModel(schema, JSON.parse(JSON.stringify(saved)));
        expect(model.outgoing("s", "example.track")[0]?.ofin).toBe(model.resolve("reading"));
        expect(model.propertyId("r", att)).toBe("reading");
    });

    it("protects the published graph before validators can navigate it", () => {
        const { schema, doc } = fixture();
        schema.validateWith(model => {
            const member = model.resolve("r")!;
            const relation = model.incoming("r")[0]!;
            const declaration = relation.class!;
            const base = member.class!.extends![0]!;
            expect(() => Object.assign(model, { revision: 4 })).toThrow(TypeError);
            expect(() => Object.assign(member, { id: "other" })).toThrow(TypeError);
            expect(() => Object.assign(declaration, { fin: member.class })).toThrow(TypeError);
            expect(() => Object.assign(base.metadata!, { name: "changed" })).toThrow(TypeError);
            expect(() => Object.assign(member.opsc(), { length: 0 })).toThrow(TypeError);
            expect(() => Object.assign(relation.oini!.onsc(), { length: 0 })).toThrow(TypeError);
            expect(() => Object.assign(member.class!.extends!, { length: 0 })).toThrow(TypeError);
            expect(() => Object.assign(member.class!.atts(), { length: 0 })).toThrow(TypeError);
            expect(declaration.fin).toBe(base);
            expect(base.psc()).toContain(declaration);
            expect(member.opsc()[0]).toBe(model.resolve("membership"));
        });
        expect(loadModel(schema, doc).clone().toDocument()).toEqual(doc);
    });

    it("keeps loaded declarations and rules independent of later schema changes", () => {
        const { schema, doc } = fixture();
        const model = loadModel(schema, doc);
        const state = model.definition("physics.PhysicalState")!;
        expect(state).not.toBe(schema.definition(state.id));
        schema.attribute(state.id, "extra", { kind: "number", required: true });
        schema.validateWith(() => { throw new Error("Later rule"); });
        expect(model.definition("physics.PhysicalState.extra")).toBeUndefined();
        expect(model.clone().definition(state.id)).toBe(state);
        expect(model.clone().toDocument()).toEqual(doc);
        expect(() => loadModel(schema, doc)).toThrow(/extra is required/);
        doc.nodes[1]!.values = { extra: 1 };
        expect(() => loadModel(schema, doc)).toThrow(/Later rule/);
    });

    it("detaches caller data, protects nested values and exports independent snapshots", () => {
        const { schema, doc } = fixture();
        const model = loadModel(schema, doc);
        const sample = model.getProperty<{ coordinates: number[] }>("r", "example.Representation.sample")!;
        const input = doc.nodes[0]!.values!.sample as typeof sample;
        input.coordinates[0] = 9;
        const output = model.toDocument().nodes[0]!.values!.sample as typeof sample;
        output.coordinates[0] = 8;
        expect(sample.coordinates).toEqual([1, 2, 3]);
        expect(() => { sample.coordinates[0] = 0; }).toThrow(TypeError);
        expect(model.clone().toDocument().nodes[0]!.values!.sample).toEqual(sample);
        expect(model.clone().getProperty("r", "example.Representation.sample")).not.toBe(sample);
    });

    it("rejects attribute collisions and invalid link bounds before accepting instances", () => {
        const { schema, doc } = fixture();
        expect(() => schema.define("physics.PhysicalElement")).toThrow(ModelError);
        expect(() => schema.attribute("example.Representation", "sample", { kind: "string" })).toThrow(ModelError);
        expect(() => schema.attribute("example.Representation", "id", { kind: "string" })).toThrow(ModelError);
        schema.link("example.bad", "physics.PhysicalEntity", "physics.PhysicalEntity", { minOut: 2, maxOut: 1 });
        expect(() => loadModel(schema, doc)).toThrow(ModelError);
    });

    it("uses the same generated keys for a base class, its child and their document values", () => {
        const schema = new PhysicsSchema();
        schema.define("Base");
        schema.define("Child", "Base");
        schema.attribute("Base", "value", { kind: "number", required: true });
        schema.attribute("Child", "value", { kind: "boolean", required: true });
        const doc = {
            id: "two", revision: 1, links: [],
            nodes: [
                { id: "base", definition: "Base", values: { "Base:value": 0 } },
                { id: "child", definition: "Child", values: { "Base:value": 1, "Child:value": false } },
            ],
        };
        const compiled = compileModel(schema, doc);
        expect(compiled.id).toBe("two");
        expect(compiled.revision).toBe(1);
        const model = compiled.instantiate();
        expect(model.getProperty("child", "Base.value")).toBe(1);
        expect(model.getProperty("child", "Child.value")).toBe(false);
        expect(model.clone().toDocument()).toEqual(doc);
        expect(() => compileModel(schema, {
            ...doc, nodes: [{ id: "base", definition: "Base", values: { value: 0 } }],
        })).toThrow(/value/);
    });

    it("enforces inherited capacity and required values for new transient links only", () => {
        const schema = new PhysicsSchema();
        schema.define("Endpoint");
        const role = schema.link("base", "Endpoint", "Endpoint", { transient: true, maxOut: 1 });
        schema.attribute("base", "enabled", { kind: "boolean", required: true });
        schema.link("special", "Endpoint", "Endpoint").extends = [role];
        const design = compileModel(schema, {
            id: "local", revision: 0, nodes: [{ id: "n", definition: "Endpoint" }], links: [],
        }).instantiate();
        const link = { id: "first", definition: "special", ini: "n", fin: "n" };
        expect(() => design.withSessionLinks([link])).toThrow(/enabled/);
        const active = design.withSessionLinks([{ ...link, values: { enabled: false } }]);
        expect(() => active.withSessionLinks([{
            ...link, id: "second", definition: "base", values: { enabled: true },
        }])).toThrow(/base.maxOut/);
        expect(active.outgoing("n", "base")).toHaveLength(1);
        expect(design.outgoing("n")).toHaveLength(0);
    });

    it("clones a live layer and extends it without dropping previous endpoints or replaying ATT validators", () => {
        const schema = new PhysicsSchema();
        schema.define("Body");
        schema.link("near", "Body", "Body", { transient: true });
        schema.link("detail", "Body", "near", { transient: true });
        let calls = 0;
        schema.attribute("near", "d", { kind: "number", validate() { calls++; return true; } });
        const doc = { id: "graph", revision: 1, nodes: ["a", "b"].map(id => ({ id, definition: "Body" })), links: [] };
        const base = compileModel(schema, doc).instantiate();
        const first = base.withSessionLinks([{ id: "e", definition: "near", ini: "a", fin: "b", values: { d: 2 } }]);
        const clone = first.clone();
        const second = clone.withSessionLinks([{ id: "d", definition: "detail", ini: "b", fin: "e" }]);
        expect(calls).toBe(1);
        expect(second.instances("near")).toEqual([second.resolve("e")]);
        expect(second.incoming("e")[0]).toBe(second.resolve("d"));
        expect(second.outgoing("a")[0].ofin).toBe(second.resolve("b"));
        expect(second.incoming("b")[0]).toBe(second.resolve("e"));
        expect(second.outgoing("b")[0].ofin).toBe(second.resolve("e"));
        expect(clone.resolve("e")).not.toBe(first.resolve("e"));
        expect(clone.incoming("e")).toHaveLength(0);
        expect(first.outgoing("b")).toHaveLength(0);
        expect(base.outgoing("a")).toHaveLength(0);
        expect(second.toDocument()).toEqual(doc);
    });

    const rejected: [string, (doc: IModelDocument) => void][] = [
        ["abstract type", doc => { doc.nodes[0]!.definition = "physics.PhysicalRepresentation"; }],
        ["wrong direction", doc => { doc.links[0]!.fin = "s"; }],
        ["undeclared field", doc => { doc.nodes[0]!.values!.typo = true; }],
        ["duplicate property binding", doc => {
            doc.properties = [{ id: "canonical", owner: "r", att: "example.Representation.sample", value: {} }];
        }],
        ["nonfinite nested value", doc => { doc.nodes[0]!.values!.sample = { x: Infinity }; }],
        ["non-JSON value", doc => { doc.nodes[0]!.values!.sample = new Date(); }],
        ["invalid revision", doc => { doc.revision = -1; }],
        ["malformed resource", doc => {
            doc.resources = [{ id: "a", codec: "raw", dtype: "float64", shape: [-1], revision: 1 }];
        }],
    ];
    it.each(rejected)("reports an identifiable diagnostic for %s", (_, mutate) => {
        const { schema, doc } = fixture();
        mutate(doc);
        expect(() => loadModel(schema, doc)).toThrow(expect.objectContaining({
            name: "ModelError", code: expect.any(String), subjectId: expect.stringMatching(/./),
        }));
    });
});
