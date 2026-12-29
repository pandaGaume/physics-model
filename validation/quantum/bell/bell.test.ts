/**
 * Checks how two qubits share one state and participate in an ordered Bell circuit.
 * Factor and operand indices retain their distinct meanings when the graph is reloaded.
 */
import { describe, expect, it } from "vitest";
import { loadModel, ModelError, type IModelDocument } from "@cyanmycelium/physics-model/model";
import { createBellDocument, createBellSchema, readCircuit } from "./bell.js";

function reload(document: IModelDocument) {
    const saved: IModelDocument = JSON.parse(JSON.stringify(document));
    saved.nodes.reverse();
    saved.links.reverse();
    return loadModel(createBellSchema(), saved);
}

function resourceDocument(): IModelDocument {
    const doc = createBellDocument();
    doc.nodes.find(n => n.id === "EtatInitial")!.values = { representation: "statevector", resource: "psi" };
    doc.resources = [{ id: "psi", dtype: "complex128", codec: "row-major-interleaved", shape: [4], revision: 1 }];
    return doc;
}

describe("Bell circuit structure", () => {
    it("restores one joint state and reads factors, steps and operands in logical order", () => {
        const initial = loadModel(createBellSchema(), createBellDocument());
        const restored = reload(initial.toDocument());
        const circuit = readCircuit(restored, "Circuit01");
        expect(circuit).toEqual(readCircuit(initial, "Circuit01"));
        expect(circuit.stateId).toBe("EtatInitial");
        expect(circuit.factors).toEqual(["QubitA", "QubitB"]);
        expect(circuit.observables).toEqual([
            { id: "ObservableXX", word: "XX", targets: ["QubitA", "QubitB"] },
            { id: "ObservableZZ", word: "ZZ", targets: ["QubitA", "QubitB"] },
        ]);
        expect(circuit.steps.map(step => step.operationId)).toEqual(["H", "CNOT", "MeasureA", "MeasureB"]);
        expect(circuit.steps[1]!.operands).toEqual([
            { qubitId: "QubitA", role: "control" },
            { qubitId: "QubitB", role: "target" },
        ]);
        expect(restored.getProperty(circuit.stateId, "quantum.QuantumState.initialData")).toEqual({ kind: "basis", bits: "00" });
        expect(restored.instances("physics.PhysicalState")).toHaveLength(1);
        for (const id of circuit.factors) {
            expect(restored.outgoing(id, "quantum.factor")[0]!.ofin).toBe(restored.resolve(circuit.stateId));
        }
        expect(restored.outgoing(circuit.stateId, "physics.stateOf")).toHaveLength(0);
        expect(() => readCircuit(restored, "QubitA")).toThrow(ModelError);
    });

    it("allows stateOf, factor and an application link to coexist without changing the circuit", () => {
        const schema = createBellSchema();
        schema.link("app.inState", "physics.PhysicalRepresentation", "physics.PhysicalState");
        const doc = createBellDocument();
        const expected = readCircuit(loadModel(schema, doc), "Circuit01");
        doc.nodes.push({ id: "RegisterAB", definition: "quantum.QuantumSystem", values: { dimension: 4 } });
        doc.links.push(
            { id: "scope", definition: "physics.stateOf", ini: "EtatInitial", fin: "RegisterAB" },
            { id: "app", definition: "app.inState", ini: "QubitA", fin: "EtatInitial" },
        );
        const clone = loadModel(schema, doc).clone();
        const saved = clone.toDocument();
        saved.links.reverse();
        for (const model of [clone, loadModel(schema, JSON.parse(JSON.stringify(saved)))]) {
            expect(readCircuit(model, "Circuit01")).toEqual(expected);
            const state = model.resolve("EtatInitial");
            expect(model.outgoing("QubitA", "app.inState")[0]?.ofin).toBe(state);
            expect(model.incoming("RegisterAB", "physics.stateOf")[0]?.oini).toBe(state);
            expect(model.incoming("EtatInitial", "quantum.factor")).toHaveLength(2);
        }

        doc.links = doc.links.filter(link => link.definition !== "quantum.factor");
        expect(() => loadModel(schema, doc)).toThrow(expect.objectContaining({
            code: "INVALID_INSTANCE", subjectId: "EtatInitial", message: expect.stringContaining("quantum.factor.minIn"),
        }));
    });

    it.each(["basis", "resource"])("checks every %s factor even for a generic QuantumSystem", source => {
        const doc = source === "basis" ? createBellDocument() : resourceDocument();
        const factor = doc.nodes.find(node => node.id === "QubitA")!;
        factor.definition = "quantum.QuantumSystem";
        expect(readCircuit(reload(doc), "Circuit01").factors).toEqual(["QubitA", "QubitB"]);
        factor.values!.dimension = 3;
        expect(() => reload(doc)).toThrow(expect.objectContaining({
            code: "INVALID_FACTOR_DIMENSION", subjectId: "QubitA",
        }));
    });

    it("keeps the two index declarations distinct and inherits the operation kernel", () => {
        const model = reload(createBellDocument());
        const factor = model.resolve("FactorA")!.class!;
        const operand = model.resolve("CNOT-A")!.class!;
        const a = factor.atts().find(att => att.metadata?.name === "index");
        const b = operand.atts().find(att => att.metadata?.name === "index");
        expect(a?.owner).toBe(factor);
        expect(b?.owner).toBe(operand);
        expect(a).toBe(model.definition("quantum.factor.index"));
        expect(b).toBe(model.definition("quantum.operand.index"));
        expect(a).not.toBe(b);
        expect(model.getProperty("CNOT", "physics.PhysicalLaw.kernelKind")).toBe("unitary");
    });

    it("preserves separate uses of one operation even when both endpoints coincide", () => {
        const doc = createBellDocument();
        doc.links.push({ id: "ReuseH", definition: "quantum.step", ini: "Circuit01", fin: "H", values: { order: 4 } });
        const model = reload(loadModel(createBellSchema(), doc).toDocument());
        const steps = readCircuit(model, "Circuit01").steps.filter(step => step.operationId === "H");
        expect(steps.map(step => step.stepId)).toEqual(["Step0", "ReuseH"]);
    });

    it("keeps the initial resource revision independent of a later result", () => {
        const first = reload(resourceDocument());
        const next = first.toDocument();
        next.revision++;
        next.resources = [{ ...next.resources![0]!, revision: 2 }];
        const second = reload(next);
        expect(first.revision).toBe(0);
        expect(second.revision).toBe(1);
        expect(first.resource("psi")?.revision).toBe(1);
        expect(second.resource("psi")?.revision).toBe(2);
        expect(second.toDocument().resources).toHaveLength(1);
        expect(readCircuit(second, "Circuit01")).toEqual(readCircuit(first, "Circuit01"));
    });

    const invalid: [string, (doc: IModelDocument) => void][] = [
        ["unknown measurement bit", doc => { doc.nodes.find(n => n.id === "MeasureA")!.values!.classicalBit = 2; }],
        ["a qubit with three levels", doc => { doc.nodes[0]!.values!.dimension = 3; }],
        ["an observable missing a target", doc => { doc.links = doc.links.filter(link => link.id !== "ObservableXX-QubitA"); }],
        ["duplicate factor index", doc => { doc.links.find(l => l.id === "FactorB")!.values = { index: 0 }; }],
        ["missing factor index", doc => { doc.links.find(l => l.id === "FactorA")!.values = {}; }],
        ["gap in factor indices", doc => { doc.links.find(l => l.id === "FactorB")!.values = { index: 2 }; }],
        ["repeated qubit", doc => { doc.links.find(l => l.id === "FactorB")!.ini = "QubitA"; }],
        ["duplicate step order", doc => { doc.links.find(l => l.id === "Step2")!.values = { order: 1 }; }],
        ["duplicate operand index", doc => { doc.links.find(l => l.id === "CNOT-B")!.values!.index = 0; }],
        ["missing control", doc => { doc.links.find(l => l.id === "CNOT-A")!.values!.role = "target"; }],
        ["operand outside the joint state", doc => {
            doc.nodes.push({ id: "QubitC", definition: "quantum.Qubit", values: { dimension: 2 } });
            doc.links.find(l => l.id === "CNOT-B")!.fin = "QubitC";
        }],
        ["missing resource", doc => { doc.resources = []; }],
        ["wrong vector dimension", doc => { doc.resources = [{ ...doc.resources![0]!, shape: [2] }]; }],
    ];
    it.each(invalid)("rejects %s", (_, change) => {
        const doc = resourceDocument();
        change(doc);
        expect(() => reload(doc)).toThrow(ModelError);
    });
});
