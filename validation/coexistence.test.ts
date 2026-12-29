/**
 * Combines a drone and a Bell circuit to exercise specialized links in one graph.
 * Transient contacts must preserve the circuit's factors and each model's endpoint rules.
 */
import { expect, test } from "vitest";
import { loadModel, type IModelDocument } from "@cyanmycelium/physics-model/model";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema, readCircuit } from "./quantum/bell/bell.js";

test("the same graph preserves Bell factors and transient drone contacts independently", () => {
    const drone = snowLandingDocument();
    const bell = createBellDocument();
    const schema = createBellSchema();
    const circuit = loadModel(schema, bell);
    expect(circuit.instances("physics.PhysicalSystem")).toHaveLength(0);
    expect(circuit.instances("physics.PhysicalDomain")).toHaveLength(0);
    expect(circuit.instances("physics.ReferenceFrame")).toHaveLength(0);
    expect(circuit.instances("physics.Field")).toHaveLength(0);
    expect(loadModel(schema, drone).toDocument()).toEqual(drone);

    const design = loadModel(schema, {
        id: "combined", revision: 0,
        nodes: [...drone.nodes, ...bell.nodes],
        links: [...drone.links, ...bell.links],
    });
    const active = design.withSessionLinks(sampleContact());
    const copy = active.clone();
    expect(copy.resolve("Contact01") === active.resolve("Contact01")).toBe(false);
    expect(copy.getProperty("Contact01", "physics.contact.pressure")).toBe(1962);
    expect(copy.incoming("Contact01", "physics.transferOnContact")).toHaveLength(2);
    expect(copy.toDocument()).toEqual(design.toDocument());

    const saved: IModelDocument = JSON.parse(JSON.stringify(copy.toDocument()));
    saved.nodes.reverse();
    saved.links.reverse();
    const restored = loadModel(schema, saved);
    expect(restored.resolve("Contact01")).toBeUndefined();
    const expected = readCircuit(circuit, "Circuit01");
    for (const model of [design, active, copy, restored]) {
        expect(model.resolve("Corps01")).toBeDefined();
        const gravity = model.outgoing("Systeme01", "physics.gravityField")[0]!.ofin!;
        expect(model.getProperty(gravity.id, "physics.Field.initialValue")).toEqual([0, 0, -9.81]);
        expect(model.outgoing(gravity.id, "physics.fieldFrame")[0]?.ofin).toBe(model.resolve("ENU"));
        expect(model.getProperty(expected.stateId, "physics.PhysicalState.clockValue")).toBeUndefined();
        expect(readCircuit(model, "Circuit01")).toEqual(expected);
        expect(model.instances("physics.PhysicalState")).toHaveLength(1);
        for (const qubit of expected.factors) {
            expect(model.outgoing(qubit, "quantum.factor")[0]?.ofin).toBe(model.resolve(expected.stateId));
        }
    }
});

// The application specializes a LINK on the existing classes, without changing either fixture.
test("specialized LINKs preserve the two models' independent requirements", () => {
    const schema = createBellSchema();
    const factor = schema.link("test.indexedFactor", "quantum.Qubit", "quantum.QuantumState");
    factor.extends = [schema.definition("quantum.factor")!];
    const binding = schema.link("test.worldGravity", "physics.PhysicalSystem", "physics.Field");
    binding.extends = [schema.definition("physics.gravityField")!];
    const contact = schema.link("test.contact", "physics.RigidBody", "physics.Interface");
    contact.extends = [schema.definition("physics.contact")!];
    const bell = createBellDocument(), drone = snowLandingDocument();
    for (const link of bell.links) if (link.definition === "quantum.factor") link.definition = factor.id;
    drone.links.find(link => link.id === "Pesanteur")!.definition = binding.id;
    const doc = {
        id: "specialized", revision: 0, nodes: [...drone.nodes, ...bell.nodes], links: [...drone.links, ...bell.links],
    };
    const session = sampleContact();
    session.find(link => link.id === "Contact01")!.definition = contact.id;
    const copy = loadModel(schema, doc).withSessionLinks(session).clone();
    expect(copy.outgoing("Corps01", "physics.contact")[0]?.id).toBe("Contact01");
    expect(copy.getProperty("Contact01", "physics.contact.pressure")).toBe(1962);
    expect(copy.incoming("EtatInitial", "quantum.factor")).toHaveLength(2);
    expect(copy.getProperty("FactorA", "quantum.factor.index")).toBe(0);
    expect(copy.getProperty("FactorA", "quantum.operand.index")).toBeUndefined();
    const restored = loadModel(schema, copy.toDocument());
    expect(restored.resolve("Contact01")).toBeUndefined();
    expect(restored.definitionId("FactorA")).toBe(factor.id);
    expect(readCircuit(restored, "Circuit01").factors).toEqual(["QubitA", "QubitB"]);

    doc.links.push({ id: "duplicate", definition: "physics.gravityField", ini: "Systeme01", fin: "Gravite" });
    expect(() => loadModel(schema, doc)).toThrow(/gravityField.maxOut/);
    doc.links.pop();
    const gravity = doc.nodes.find(node => node.id === "Gravite")!;
    Object.assign(gravity.values!, { quantityKind: "Velocity", unit: "m/s" });
    expect(() => loadModel(schema, doc)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_ROLE" }));
});

test("incompatible LINK endpoints fail while the application schema is being checked", () => {
    const schema = createBellSchema();
    const factor = schema.link("test.reversed", "quantum.QuantumState", "quantum.Qubit");
    factor.extends = [schema.definition("quantum.factor")!];
    expect(() => loadModel(schema, createBellDocument())).toThrow(expect.objectContaining({
        code: "INVALID_SCHEMA", message: expect.stringContaining("test.reversed.ini"),
    }));
});
