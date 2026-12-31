/**
 * Check the field nodes added to a landing session. A law can navigate both
 * directions using native classes, including when a Bell circuit shares the graph.
 */
import { expect, test } from "vitest";
import { GraphNode, GraphOLink, type ILink } from "@cyanmycelium/graph-core/graph";
import { compileModel, createPhysicsSchema } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowCompactionDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema } from "./quantum/bell/bell.js";

test.each([false, true])("implicit fields have a native owner and domain (Bell = %s)", bell => {
    class Field extends GraphNode {}
    class Relation extends GraphOLink {}
    const doc = snowCompactionDocument();
    doc.nodes.push({ id: "session:Patin01:temperature/owner", definition: "physics.PhysicalEntity" });
    if (bell) {
        const circuit = createBellDocument();
        doc.nodes.push(...circuit.nodes);
        doc.links.push(...circuit.links, { id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    }
    const compiled = compileModel(bell ? createBellSchema() : createPhysicsSchema(), doc);
    const seen: IReadonlyPhysicalSnapshot[] = [];
    const session = createSimulation(compiled, "Systeme01", {
        classes: {
            nodes: { "physics.Field": Field },
            links: { "physics.fieldOn": Relation, "physics.representationField": Relation },
        },
        laws: [{ id: "read", evaluate(view) { seen.push(view); return {}; } }],
    });
    expect(session.step(0.2).report.ok).toBe(true);
    session.reset();
    session.dispose();
    for (const view of [seen[0], seen.at(-1)!]) {
        for (const [owner, role, domain] of [
            ["Patin01", "temperature", "VolumePatin"],
            ["Neige01", "temperature", "VolumeNeige"],
            ["Neige01", "settlement", "VolumeNeige"],
        ]) {
            const id = view.fieldId(owner, role)!;
            const node = view.resolve(id)!;
            expect(node).toBeInstanceOf(Field);
            const byOwner = view.outgoing(owner, "physics.representationField").filter(link => link.ofin === node);
            expect(byOwner).toHaveLength(1);
            const binding = byOwner[0];
            expect(binding).toBeInstanceOf(Relation);
            expect(binding.oini).toBe(view.resolve(owner));
            expect(view.getProperty(binding.id, "physics.representationField.role")).toBe(role);
            expect(view.incoming(id, "physics.representationField")[0]).toBe(binding);
            expect([...node.opsc()]).toContain(binding);
            const on = view.outgoing(id, "physics.fieldOn");
            expect(on).toHaveLength(1);
            expect(on[0]).toBeInstanceOf(Relation);
            expect(on[0].oini).toBe(node);
            expect(on[0].ofin).toBe(view.resolve(domain));
            expect(view.incoming(domain, "physics.fieldOn")).toContain(on[0]);
            expect([...node.onsc()]).toContain(on[0]);
        }
        expect(view.outgoing("Gravite", "physics.fieldOn")).toHaveLength(1);
        expect(view.resolve("session:Patin01:temperature/owner")?.class?.id).toBe("physics.PhysicalEntity");
        if (bell) {
            const factor = view.outgoing("QubitA", "quantum.factor")[0];
            expect(view.getProperty(factor.id, "quantum.factor.index")).toBe(0);
            expect(factor.ofin).toBe(view.outgoing("QubitB", "quantum.factor")[0].ofin);
        }
    }
    expect(compiled.instantiate().toDocument()).toEqual(doc);
});

test.each(["physics.Field", "physics.representationField"])("an implicit %s must bind every required ATT", type => {
    const doc = snowCompactionDocument(), schema = createPhysicsSchema();
    schema.attribute(type, "origin", { kind: "string", required: true });
    if (type === "physics.Field") doc.nodes.find(node => node.id === "Gravite")!.values!.origin = "sensor";
    const compiled = compileModel(schema, doc);
    expect(() => createSimulation(compiled, "Systeme01")).toThrow(expect.objectContaining({
        code: "INVALID_INSTANCE", message: expect.stringContaining("origin"),
    }));
});

test("implicit field bindings must satisfy their own LINK cardinalities", () => {
    const schema = createPhysicsSchema();
    schema.link("app.bound", "physics.representationField", "physics.PhysicalDomain", { minOut: 1 });
    const compiled = compileModel(schema, snowCompactionDocument());
    expect(() => createSimulation(compiled, "Systeme01")).toThrow(expect.objectContaining({
        code: "INVALID_INSTANCE", message: expect.stringContaining("app.bound.minOut"),
    }));
});

test("the two snow fields count towards the incoming capacity of their domain", () => {
    const schema = createPhysicsSchema();
    (schema.definition("physics.fieldOn") as ILink).maxIn = 1;
    const compiled = compileModel(schema, snowCompactionDocument());
    expect(() => createSimulation(compiled, "Systeme01")).toThrow(expect.objectContaining({
        code: "INVALID_INSTANCE", message: expect.stringContaining("physics.fieldOn.maxIn"),
    }));
});
