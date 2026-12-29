/**
 * Uses a shared state outside any spatial domain to test attribute and relation identity.
 * Explicit aliases must survive cloning and reordering even when independent values are equal.
 */
import { describe, expect, test } from "vitest";
import {
    createPhysicsSchema, loadModel, ModelError, type IModelDocument, type IPhysicsModel,
} from "@cyanmycelium/physics-model/model";

function schema() {
    const definitions = createPhysicsSchema();
    definitions.define("test.Member", "physics.PhysicalRepresentation");
    definitions.define("test.Leaf", "test.Member");
    definitions.define("test.SharedState", "physics.PhysicalState");
    definitions.link("test.inState", "test.Member", "test.SharedState", { minOut: 1, maxOut: 1, minIn: 1 });
    for (const owner of ["test.Member", "test.SharedState"]) {
        definitions.attribute(owner, "level", { kind: "number", unit: "K", required: true });
    }
    definitions.attribute("test.Member", "duration", { kind: "number", unit: "s" });
    return definitions;
}

function design(): IModelDocument {
    return {
        id: "shared-state",
        revision: 3,
        nodes: [
            { id: "first", definition: "test.Leaf", refs: { level: "shared" } },
            { id: "second", definition: "test.Member", refs: { level: "shared" } },
            { id: "third", definition: "test.Member" },
            { id: "state", definition: "test.SharedState" },
        ],
        links: ["first", "second", "third"].map(ini => ({
            id: "membership-" + ini, definition: "test.inState", ini, fin: "state",
        })),
        properties: [
            { id: "shared", owner: "state", att: "test.SharedState.level", value: 300 },
            { id: "independent", owner: "third", att: "test.Member.level", value: 300 },
        ],
    };
}

function checkSharing(model: IPhysicsModel) {
    const shared = model.resolve("shared");
    if (!shared || !("owner" in shared) || !("att" in shared)) throw new Error("Missing shared property");
    expect(shared.owner).toBe(model.resolve("state"));
    expect(shared.att).toBe(model.definition("test.SharedState.level"));
    expect(shared.att).not.toBe(model.definition("test.Member.level"));
    expect(model.propertyId("state", "test.SharedState.level")).toBe("shared");
    expect(model.isA("first", "test.Member")).toBe(true);
    for (const id of ["first", "second", "third"]) {
        expect(model.getProperty(id, "test.Member.level")).toBe(300);
        expect(model.propertyId(id, "test.Member.level")).toBe(id === "third" ? "independent" : "shared");
        expect(model.outgoing(id, "test.inState")[0]?.ofin).toBe(shared.owner);
    }
    expect(model.resolve("independent")).toBeDefined();
    expect(model.resolve("independent")).not.toBe(shared);
}

describe("property identity across non-spatial representations", () => {
    test("the local membership rule rejects an unreferenced shared state", () => {
        const doc = design();
        doc.nodes.push({ id: "unused", definition: "test.SharedState", values: { level: 300 } });
        expect(() => loadModel(schema(), doc)).toThrow(expect.objectContaining({
            code: "INVALID_INSTANCE", subjectId: "unused", message: expect.stringContaining("test.inState.minIn"),
        }));
    });

    test("restores shared aliases independently of value equality and document order", () => {
        const model = loadModel(schema(), design());
        checkSharing(model);
        const document = model.toDocument();
        document.nodes.reverse();
        document.links.reverse();
        document.properties?.reverse();
        const restored = loadModel(schema(), JSON.parse(JSON.stringify(document)));
        checkSharing(restored);
        expect(restored.resolve("shared") === model.resolve("shared")).toBe(false);
        expect(restored.resolve("state") === model.resolve("state")).toBe(false);
    });

    test("a materialized property and its declaration cannot be reassigned through an alias", () => {
        const model = loadModel(schema(), design());
        const id = model.propertyId("first", "test.Member.level")!;
        const property = model.resolve(id)!;
        const att = model.resolve("state")!.class!.atts().find(field => field.id === "test.SharedState.level")!;
        for (const patch of [{ value: 10 }, { id: "copy" }, { owner: model.resolve("first") }, { att: undefined }]) {
            expect(() => Object.assign(property, patch)).toThrow(TypeError);
        }
        expect(() => Object.assign(att, { owner: model.definition("test.Member") })).toThrow(TypeError);
        checkSharing(model);
        checkSharing(model.clone());
    });

    test("cloning preserves alias groups within an independent graph", () => {
        const model = loadModel(schema(), design());
        const copy = model.clone();
        checkSharing(copy);
        expect(copy.resolve("state") === model.resolve("state")).toBe(false);
        expect(copy.resolve("shared") === model.resolve("shared")).toBe(false);
    });

    test("restores a relation between two other relations declared later", () => {
        const definitions = schema();
        definitions.link("test.before", "test.inState", "test.inState");
        definitions.attribute("test.before", "weight", { kind: "number", required: true });
        const doc = design();
        doc.links.unshift({
            id: "ordering", definition: "test.before", ini: "membership-first", fin: "membership-second",
        });
        doc.properties!.push({ id: "weight", owner: "ordering", att: "test.before.weight", value: 0.25 });
        const original = loadModel(definitions, doc);
        const restored = loadModel(definitions, JSON.parse(JSON.stringify(original.toDocument())));
        expect(restored.outgoing("membership-first", "test.before")[0]).toBe(restored.resolve("ordering"));
        expect(restored.incoming("membership-second", "test.before")[0]).toBe(restored.resolve("ordering"));
        expect(restored.getProperty("ordering", "test.before.weight")).toBe(0.25);
        expect(restored.propertyId("ordering", "test.before.weight")).toBe("weight");
    });

    test("rejects a declaration from another owner even when both attributes are named level", () => {
        const doc = design();
        doc.properties![0]!.att = "test.Member.level";
        expect(() => loadModel(schema(), doc)).toThrow(ModelError);
    });

    test("rejects aliases of incompatible units and dangling property references", () => {
        const doc = design();
        doc.nodes[0]!.refs = { level: "shared", duration: "shared" };
        expect(() => loadModel(schema(), doc)).toThrow(ModelError);
        doc.nodes[0]!.refs = { level: "missing" };
        expect(() => loadModel(schema(), doc)).toThrow(ModelError);
    });

    test("rejects duplicate instance identities and unresolved endpoints", () => {
        const duplicate = design();
        duplicate.links[0]!.id = "state";
        expect(() => loadModel(schema(), duplicate)).toThrow(ModelError);
        const dangling = design();
        dangling.links[0]!.fin = "missing";
        expect(() => loadModel(schema(), dangling)).toThrow(ModelError);
    });
});
