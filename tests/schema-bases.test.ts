/**
 * Check editable CLASS, LINK and ATT bases before the generator and compiler copy the schema.
 * A materialized ATT can be a LINK endpoint without becoming a LINK base.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, generateTypescript, PhysicsSchema, TypescriptClassBuilder } from "../src/model/index.js";

test.each(["physics.transferOnContact", "physics.contact.pressure"])(
    "editing the base list cannot turn an ordinary CLASS into %s", baseId => {
        const schema = createPhysicsSchema();
        const invalid = expect.objectContaining({ code: "INVALID_BASE", subjectId: "app.Snapshot" });
        expect(() => schema.define("app.Snapshot", baseId)).toThrow(invalid);
        const type = schema.define("app.Snapshot", "physics.PhysicalElement");
        schema.define("app.Derived", "app.Snapshot");
        type.extends!.push(schema.definition(baseId)!);
        const doc = { id: "design", revision: 0, nodes: [{ id: "sample", definition: "app.Derived" }], links: [] };
        expect(() => schema.check()).toThrow(invalid);
        expect(() => generateTypescript(schema)).toThrow(invalid);
        expect(() => new TypescriptClassBuilder(schema).build()).toThrow(invalid);
        expect(() => compileModel(schema, doc)).toThrow(invalid);
    },
);

test("a foreign CLASS cannot be rebound to a local LINK with the same id during snapshot", () => {
    const schema = createPhysicsSchema();
    const foreign = new PhysicsSchema().define("physics.transferOnContact");
    schema.define("app.Snapshot").extends = [foreign];
    expect(() => schema.snapshot()).toThrow(expect.objectContaining({ code: "INVALID_BASE", subjectId: "app.Snapshot" }));
});

test.each(["LINK", "ATT"])("%s cannot inherit the other specialized kind, even as a second base", kind => {
    const schema = new PhysicsSchema();
    const element = schema.define("Element");
    const link = schema.link("factor", "Element", "Element");
    const att = schema.attribute("factor", "index", { kind: "integer" });
    const derived = kind === "LINK" ? link : att;
    const base = kind === "LINK" ? att : link;
    derived.extends = [element, base];
    const invalid = expect.objectContaining({ code: "INVALID_BASE", subjectId: derived.id });
    expect(() => schema.check()).toThrow(invalid);
    expect(() => generateTypescript(schema)).toThrow(invalid);
    expect(() => new TypescriptClassBuilder(schema).build()).toThrow(invalid);
    expect(() => compileModel(schema, { id: "design", revision: 0, nodes: [], links: [] })).toThrow(invalid);

    // A foreign ordinary CLASS must not resolve back to the incompatible local declaration.
    derived.extends = [new PhysicsSchema().define(base.id)];
    expect(() => schema.snapshot()).toThrow(invalid);
});

test("LINK and ATT specializations keep their own instances when a LINK targets an ATT", () => {
    const schema = new PhysicsSchema();
    const element = schema.define("Element");
    const index = schema.attribute("Element", "index", { kind: "integer" });
    schema.attribute("Element", "rank", { kind: "integer" }).extends = [index];
    const read = schema.link("read", "Element", "Element.index");
    schema.link("observe", "Element", "Element.rank").extends = [element, read];
    const model = compileModel(schema, {
        id: "design", revision: 0,
        nodes: [{ id: "q", definition: "Element" }],
        properties: [{ id: "p", owner: "q", att: "Element.rank", value: 1 }],
        links: [{ id: "r", definition: "observe", ini: "q", fin: "p" }],
    }).instantiate();
    expect(model.instances("Element.index").map(item => item.id)).toEqual(["p"]);
    expect(model.instances("read").map(item => item.id)).toEqual(["r"]);
    expect(model.outgoing("q", "read")[0].ofin).toBe(model.resolve("p"));
});

test("multiple CLASS bases, specialized LINKs and references to LINKs remain valid", () => {
    const schema = new PhysicsSchema();
    const element = schema.define("Element"), labelled = schema.define("Labelled");
    schema.define("Qubit").extends = [element, labelled];
    schema.define("State");
    const factor = schema.link("factor", "Element", "State");
    schema.attribute("factor", "index", { kind: "integer", required: true });
    schema.link("qubitFactor", "Qubit", "State").extends = [factor];
    schema.link("observe", "Labelled", "factor", { transient: true });
    const model = compileModel(schema, {
        id: "design", revision: 0,
        nodes: [{ id: "q", definition: "Qubit" }, { id: "s", definition: "State" }],
        links: [{ id: "f", definition: "qubitFactor", ini: "q", fin: "s", values: { index: 0 } }],
    }).instantiate();
    const view = model.withSessionLinks([{ id: "read", definition: "observe", ini: "q", fin: "f" }]);
    expect(view.instances("factor").map(item => item.id)).toEqual(["f"]);
    expect(view.outgoing("q", "observe")[0].ofin).toBe(view.resolve("f"));
    expect(view.getProperty("f", "factor.index")).toBe(0);
    expect(model.resolve("read")).toBeUndefined();
});
