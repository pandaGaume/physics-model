/**
 * Runs generated TypeScript classes against compiled graphs and custom GraphNode bases.
 * Clones must preserve native fields, qualified names and the identity of shared attributes.
 */
import { runInNewContext } from "node:vm";
import { GraphNode, GraphOLink } from "@cyanmycelium/graph-core/graph";
import ts from "typescript";
import { expect, test } from "vitest";
import { compileModel, PhysicsSchema, TypescriptClassBuilder, type IModelDocument } from "../src/model/index.js";

type Classes = NonNullable<Parameters<ReturnType<typeof compileModel>["instantiate"]>[0]>;
type NodeClass = new (...args: ConstructorParameters<typeof GraphNode>) => GraphNode;
type LinkClass = new (...args: ConstructorParameters<typeof GraphOLink>) => GraphOLink;
type A = GraphNode & { mass: number; label: string };
type Audited = GraphOLink & { "example.factor:index": number; "example.audit:index": string };

// Evaluate the builder's output for this fixed fixture only, with the two graph constructors as imports.
function generated(schema: PhysicsSchema, core = { GraphNode, GraphOLink }) {
    const source = new TypescriptClassBuilder(schema).build();
    expect(source).not.toMatch(/\b(?:Oatt|IProperty)\b/);
    const { outputText } = ts.transpileModule(source, {
        compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
    });
    const exports = {} as {
        modelClasses: Classes;
        with_example_A(base: NodeClass): Classes["nodes"][string];
        with_example_signal(base: LinkClass): Classes["links"][string];
    };
    runInNewContext(outputText, {
        exports,
        require(id: string) {
            if (id !== "@cyanmycelium/graph-core/graph") throw new Error("Unexpected module " + id);
            return core;
        },
    }, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
    return exports;
}

function fixture() {
    const schema = new PhysicsSchema();
    const root = schema.define("example.Root");
    schema.attribute(root.id, "active", { kind: "boolean", defaultValue: true });
    const left = schema.define("example.Left", root.id), right = schema.define("example.Right", root.id);
    schema.define("example.A").extends = [left, right];
    schema.attribute("example.A", "mass", { kind: "number", required: true });
    schema.attribute("example.A", "label", { kind: "string", required: true });
    const link = (id: string) => schema.link(id, "example.A", "example.A");
    const factor = link("example.factor"), audit = link("example.audit");
    schema.attribute("example.factor", "index", { kind: "integer", required: true });
    schema.attribute("example.audit", "index", { kind: "string", required: true });
    link("example.audited").extends = [factor, audit];
    schema.link("example.signal", "example.A", "example.A", { transient: true });
    schema.attribute("example.signal", "enabled", { kind: "boolean", required: true });
    const doc: IModelDocument = {
        id: "generated", revision: 1,
        nodes: [
            { id: "a", definition: "example.A", values: { label: "first" } },
            { id: "b", definition: "example.A", values: { label: "second", active: false }, refs: { mass: "shared" } },
        ],
        links: [{
            id: "edge", definition: "example.audited", ini: "a", fin: "b",
            values: { "example.factor:index": 0, "example.audit:index": "batch" },
        }],
        properties: [{ id: "shared", owner: "a", att: "example.A.mass", value: 42 }],
    };
    return { doc, compiled: compileModel(schema, doc), ...generated(schema) };
}

test("generated instances retain canonical attributes, inline values and distinct LINK homonyms after cloning", () => {
    const { doc, compiled, modelClasses } = fixture();
    const original = compiled.instantiate(modelClasses), copy = original.clone();
    for (const graph of [original, copy]) {
        const a = graph.resolve("a") as unknown as A, b = graph.resolve("b") as unknown as A;
        const edge = graph.resolve("edge") as unknown as Audited;
        expect(a).toBeInstanceOf(modelClasses.nodes["example.A"]);
        expect(edge).toBeInstanceOf(modelClasses.links["example.audited"]);
        expect(edge.oini).toBe(a);
        expect(edge.ofin).toBe(b);
        expect(typeof a.mass).toBe("number");
        expect(a.mass).toBe(42);
        expect(b.mass).toBe(42);
        for (const node of [a, b]) {
            expect(Object.getOwnPropertyDescriptor(node, "mass")).toMatchObject({ value: 42, writable: false });
            expect(Object.getOwnPropertyDescriptor(node, "label")).toMatchObject({ value: node.label, writable: false });
        }
        expect(Object.getOwnPropertyDescriptor(a, "active")?.value).toBe(true);
        expect(Object.getOwnPropertyDescriptor(b, "active")?.value).toBe(false);
        expect(graph.propertyId("a", "example.A.mass")).toBe("shared");
        expect(graph.propertyId("b", "example.A.mass")).toBe("shared");
        expect(a.label).toBe("first");
        expect(b.label).toBe("second");
        expect(graph.propertyId("b", "example.A.label")).toBeUndefined();
        expect(edge["example.factor:index"]).toBe(0);
        expect(Object.getOwnPropertyDescriptor(edge, "example.factor:index")?.value).toBe(0);
        expect(edge["example.audit:index"]).toBe("batch");
        expect(graph.getProperty("edge", "example.factor.index")).toBe(0);
        expect(graph.toDocument()).toEqual(doc);
    }
    expect(copy.resolve("shared") === original.resolve("shared")).toBe(false);
    expect(copy.resolve("a") === original.resolve("a")).toBe(false);
});

test("generated mixins preserve a custom GraphNode subclass and its methods", () => {
    class Sensor extends GraphNode {
        describe() { return "sensor-" + this.id; }
    }
    const { compiled, modelClasses, with_example_A } = fixture();
    const SensorA = with_example_A(Sensor);
    const graph = compiled.instantiate({
        ...modelClasses, nodes: { ...modelClasses.nodes, "example.A": SensorA },
    });
    const a = graph.resolve("a") as unknown as A & Sensor;
    expect(a).toBeInstanceOf(SensorA);
    expect(a).toBeInstanceOf(Sensor);
    expect(a.describe()).toBe("sensor-a");
    expect(a.mass).toBe(42);
});

test("native LINK fields cannot hide missing required values during session binding", () => {
    const { compiled, modelClasses } = fixture();
    const graph = compiled.instantiate(modelClasses);
    const row = { id: "s", definition: "example.signal", ini: "b", fin: "a" };
    expect(() => graph.withSessionLinks([row])).toThrow(/enabled is required/);
    class Preset extends GraphOLink { enabled = true; }
    const custom = compiled.instantiate({ nodes: {}, links: { "example.signal": Preset } });
    expect(() => custom.withSessionLinks([row])).toThrow(/enabled is required/);
    const session = graph.withSessionLinks([{ ...row, values: { enabled: false } }]);
    const link = session.resolve("s");
    expect(link).toBeInstanceOf(modelClasses.links["example.signal"]);
    expect(Object.getOwnPropertyDescriptor(link, "enabled")?.value).toBe(false);
    expect(session.toDocument()).toEqual(graph.toDocument());
});

test("direct allocation and individual copy cannot expose unbound required fields or LINK ends", () => {
    const { compiled, modelClasses } = fixture();
    const graph = compiled.instantiate(modelClasses);
    for (const ctor of [modelClasses.nodes["example.A"], modelClasses.links["example.audited"]]) {
        expect(() => Reflect.construct(ctor, [])).toThrow(/compiled\.instantiate/);
        expect(() => Reflect.construct(ctor, [null, null, { id: "wrong" }])).toThrow(/compiled\.instantiate/);
    }
    for (const id of ["a", "edge"]) {
        const instance = graph.resolve(id) as unknown as GraphNode;
        expect(() => instance.clone()).toThrow(/graph\.clone/);
    }
    expect(graph.clone().getProperty("edge", "example.factor.index")).toBe(0);
});

test("an older constructor registry cannot silently change the type of a native field", () => {
    function model(kind: "number" | "string") {
        const schema = new PhysicsSchema();
        schema.define("example.A");
        schema.attribute("example.A", "mass", { kind, required: true });
        return schema;
    }
    const { modelClasses } = generated(model("number"));
    const compiled = compileModel(model("string"), {
        id: "new", revision: 1, nodes: [{ id: "a", definition: "example.A", values: { mass: "2" } }], links: [],
    });
    expect(() => compiled.instantiate(modelClasses)).toThrow(expect.objectContaining({ code: "CLASS_SCHEMA_MISMATCH" }));
    expect(compiled.instantiate(generated(model("string")).modelClasses).getProperty("a", "example.A.mass")).toBe("2");
});

test("an older mixin cannot change a native default inside a current registry", () => {
    function model(slot: number) {
        const schema = new PhysicsSchema();
        schema.define("example.A");
        schema.link("example.signal", "example.A", "example.A", { transient: true });
        schema.attribute("example.signal", "slot", { kind: "integer", defaultValue: slot });
        return { schema, ...generated(schema) };
    }
    const old = model(0), current = model(7);
    const compiled = compileModel(current.schema, {
        id: "client", revision: 1, nodes: [{ id: "a", definition: "example.A" }], links: [],
    });
    const table = current.modelClasses;
    let calls = 0;
    class Base extends GraphOLink {
        constructor(...args: ConstructorParameters<typeof GraphOLink>) {
            super(...args);
            calls++;
        }
    }
    const stale = old.with_example_signal(Base);
    const links = { "example.signal": stale };
    for (const classes of [{ ...table, links }, { nodes: {}, links }]) {
        expect(() => compiled.instantiate(classes)).toThrow(expect.objectContaining({
            code: "CLASS_SCHEMA_MISMATCH", subjectId: "example.signal",
        }));
    }
    const ctor = current.with_example_signal(Base);
    const graph = compiled.instantiate({ ...table, links: { "example.signal": ctor } });
    expect(calls).toBe(0);
    const view = graph.withSessionLinks([{ id: "s", definition: "example.signal", ini: "a", fin: "a" }]);
    expect(calls).toBe(1);
    expect(view.resolve("s")).toBeInstanceOf(Base);
    expect(Reflect.get(view.resolve("s")!, "slot")).toBe(7);
    expect(view.getProperty("s", "example.signal.slot")).toBe(7);
});

test("a signed registry must supply the right CLASS and LINK constructors even for unused declarations", () => {
    const { compiled, modelClasses: table } = fixture();
    const bad = (id: string) => expect.objectContaining({ code: "INVALID_CONSTRUCTOR", subjectId: id });
    const links = { ...table.links }, nodes = { ...table.nodes };
    delete links["example.signal"];
    delete nodes["example.Right"];
    expect(() => compiled.instantiate({ ...table, links })).toThrow(bad("example.signal"));
    expect(() => compiled.instantiate({ ...table, nodes })).toThrow(bad("example.Right"));
    for (const ctor of [GraphOLink, table.links["example.factor"]]) {
        const mixed = { ...table, links: { ...links, "example.signal": ctor } };
        expect(() => compiled.instantiate(mixed)).toThrow(bad("example.signal"));
    }
    const partial = { nodes: {}, links: { "example.signal": GraphOLink } };
    expect(compiled.instantiate(partial).resolve("a")).toBeInstanceOf(GraphNode);
});

test("generated clients must share graph-core even for a LINK first used after startup", () => {
    const schema = new PhysicsSchema();
    schema.define("example.A");
    schema.link("example.signal", "example.A", "example.A", { transient: true });
    const compiled = compileModel(schema, {
        id: "shared", revision: 1, nodes: [{ id: "a", definition: "example.A" }], links: [],
    });
    const shared = generated(schema).modelClasses;
    const other = runInNewContext(`
        class GraphNode {}
        class GraphOLink extends GraphNode {}
        ({ GraphNode, GraphOLink })
    `, {}, { timeout: 1000, contextCodeGeneration: { strings: false, wasm: false } });
    const foreign = generated(schema, other).modelClasses;
    expect(foreign.schemaSignature).toBe(shared.schemaSignature);
    for (const [table, id] of [["nodes", "example.A"], ["links", "example.signal"]] as const) {
        const mixed = { ...shared, [table]: foreign[table] };
        expect(() => compiled.instantiate(mixed)).toThrow(expect.objectContaining({
            code: "INVALID_CONSTRUCTOR", subjectId: id, message: expect.stringContaining("@cyanmycelium/graph-core/graph"),
        }));
    }
    const row = { id: "signal", definition: "example.signal", ini: "a", fin: "a" };
    const view = compiled.instantiate(shared).withSessionLinks([row]);
    expect(view.resolve("signal")).toBeInstanceOf(shared.links["example.signal"]);
    expect(compiled.instantiate({ nodes: { "example.A": GraphNode }, links: { "example.signal": GraphOLink } })
        .withSessionLinks([row]).resolve("signal")).toBeInstanceOf(GraphOLink);
});

test("custom bases must forward the definition and a factory cannot serve an unrelated definition", () => {
    class Broken extends GraphNode {
        constructor() { super(); }
    }
    const { compiled, modelClasses, with_example_A } = fixture();
    for (const ctor of [with_example_A(Broken), modelClasses.nodes["example.Left"]]) {
        const nodes = { ...modelClasses.nodes, "example.A": ctor };
        expect(() => compiled.instantiate({ ...modelClasses, nodes })).toThrow(
            expect.objectContaining({ code: "INVALID_CONSTRUCTOR" }),
        );
    }
});
