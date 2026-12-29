/**
 * Defines the Bell circuit schema, a two-qubit document and a reader for ordered operations.
 * The quantum model specifies its own state membership and factor order through indexed links.
 */
import {
    createPhysicsSchema, ModelError,
    type IModelDocument, type IPhysicsModel, type PhysicsSchema,
} from "@cyanmycelium/physics-model/model";

/** Declare the small subset of the quantum vocabulary used by the Bell circuit. */
export function createBellSchema(): PhysicsSchema {
    const schema = createPhysicsSchema();
    schema.define("quantum.QuantumSystem", "physics.PhysicalRepresentation");
    schema.define("quantum.Qubit", "quantum.QuantumSystem");
    schema.define("quantum.QuantumState", "physics.PhysicalState");
    schema.define("quantum.QuantumCircuit", "physics.PhysicalElement");
    schema.define("quantum.QuantumOperation", "physics.PhysicalLaw", true);
    schema.define("quantum.UnitaryGate", "quantum.QuantumOperation");
    schema.define("quantum.Measurement", "quantum.QuantumOperation");
    schema.define("quantum.QuantumObservable", "physics.PhysicalElement");

    schema.link("quantum.factor", "quantum.QuantumSystem", "quantum.QuantumState", { minIn: 1 });
    schema.link("quantum.circuitState", "quantum.QuantumCircuit", "quantum.QuantumState", { minOut: 1, maxOut: 1 });
    schema.link("quantum.step", "quantum.QuantumCircuit", "quantum.QuantumOperation");
    schema.link("quantum.operand", "quantum.QuantumOperation", "quantum.QuantumSystem", { minOut: 1 });
    schema.link("quantum.observableTarget", "quantum.QuantumObservable", "quantum.QuantumSystem", { minOut: 1 });
    schema.link("quantum.circuitObservable", "quantum.QuantumCircuit", "quantum.QuantumObservable");

    const index = { kind: "integer", required: true, validate: (v: unknown) => Number(v) >= 0 } as const;
    schema.attribute("quantum.factor", "index", index);
    schema.attribute("quantum.step", "order", index);
    schema.attribute("quantum.operand", "index", index);
    schema.attribute("quantum.operand", "role", { kind: "string", required: true, validate: v => v === "target" || v === "control" });
    schema.attribute("quantum.QuantumSystem", "dimension", { kind: "integer", required: true, validate: v => Number(v) >= 2 });
    schema.attribute("quantum.QuantumCircuit", "classicalWidth", index);
    schema.attribute("quantum.observableTarget", "index", index);
    schema.attribute("quantum.QuantumObservable", "pauliWord", {
        kind: "string", required: true, validate: v => typeof v === "string" && /^[IXYZ]+$/.test(v),
    });
    schema.attribute("quantum.QuantumState", "representation", { kind: "string", required: true, validate: v => v === "statevector" });
    schema.attribute("quantum.QuantumState", "initialData", { kind: "object" });
    schema.attribute("quantum.QuantumState", "resource", { kind: "resource" });
    schema.attribute("quantum.UnitaryGate", "gateKind", { kind: "string", required: true, validate: v => v === "H" || v === "CNOT" });
    schema.attribute("quantum.Measurement", "basis", { kind: "string", required: true, validate: v => v === "Z" });
    schema.attribute("quantum.Measurement", "classicalBit", index);

    schema.validateWith(model => {
        for (const qubit of model.instances("quantum.Qubit")) {
            if (model.getProperty(qubit.id, "quantum.QuantumSystem.dimension") !== 2) {
                throw new ModelError("invalid-dimension", qubit.id, "A qubit has two levels");
            }
        }
        for (const state of model.instances("quantum.QuantumState")) readState(model, state.id);
        for (const circuit of model.instances("quantum.QuantumCircuit")) readCircuit(model, circuit.id);
    });
    return schema;
}

function ordered(model: IPhysicsModel, links: ReturnType<IPhysicsModel["outgoing"]>, attribute: string) {
    const entries = links.map(link => ({ link, index: model.getProperty<number>(link.id, attribute)! }));
    entries.sort((a, b) => a.index - b.index);
    return entries.map(({ link, index }, expected) => {
        if (index !== expected) throw new ModelError("INVALID_ORDER", link.id, `Expected ${attribute} ${expected}, got ${index}`);
        return link;
    });
}

function readState(model: IPhysicsModel, stateId: string): string[] {
    const factors = ordered(model, model.incoming(stateId, "quantum.factor"), "quantum.factor.index")
        .map(link => model.ends(link.id).ini);
    if (new Set(factors).size !== factors.length) throw new ModelError("REPEATED_FACTOR", stateId, "A qubit occurs twice");

    // A composite register can have more levels. Only the factors used here must be binary.
    for (const id of factors) {
        if (model.getProperty(id, "quantum.QuantumSystem.dimension") !== 2) {
            throw new ModelError("INVALID_FACTOR_DIMENSION", id, "A Bell factor must have two levels");
        }
    }

    const initial = model.getProperty<{ kind: string; bits: string }>(stateId, "quantum.QuantumState.initialData");
    const resourceId = model.getProperty<string>(stateId, "quantum.QuantumState.resource");
    if (resourceId !== undefined) {
        const resource = model.resource(resourceId);
        if (initial !== undefined || resource?.dtype !== "complex128" || resource.codec !== "row-major-interleaved" ||
            resource.shape.length !== 1 || resource.shape[0] !== 2 ** factors.length) {
            throw new ModelError("INVALID_STATE_RESOURCE", stateId, "Expected one complex vector matching the factors");
        }
    } else if (initial?.kind !== "basis" || typeof initial.bits !== "string" || !/^[01]+$/.test(initial.bits) || initial.bits.length !== factors.length) {
        throw new ModelError("INVALID_BASIS", stateId, "Expected one basis bit per qubit");
    }
    return factors;
}

/** Resolve the circuit by its own root and read execution order from the relations. */
export function readCircuit(model: IPhysicsModel, circuitId: string) {
    if (!model.isA(circuitId, "quantum.QuantumCircuit")) throw new ModelError("INVALID_ROOT", circuitId, "Expected a circuit");
    const stateId = model.ends(model.outgoing(circuitId, "quantum.circuitState")[0]!.id).fin;
    const factors = readState(model, stateId);
    const width = model.getProperty<number>(circuitId, "quantum.QuantumCircuit.classicalWidth")!;
    const steps = ordered(model, model.outgoing(circuitId, "quantum.step"), "quantum.step.order").map(step => {
        const operationId = model.ends(step.id).fin;
        const operands = ordered(model, model.outgoing(operationId, "quantum.operand"), "quantum.operand.index").map(link => {
            const qubitId = model.ends(link.id).fin;
            if (!factors.includes(qubitId)) throw new ModelError("OUTSIDE_STATE", link.id, `${qubitId} is absent from ${stateId}`);
            return { qubitId, role: model.getProperty<string>(link.id, "quantum.operand.role")! };
        });
        const measurement = model.isA(operationId, "quantum.Measurement");
        const kernel = model.getProperty(operationId, "physics.PhysicalLaw.kernelKind");
        if (kernel !== (measurement ? "measurement" : "unitary")) {
            throw new ModelError("invalid-kernel", operationId, "Operation and kernel disagree");
        }
        if (measurement && model.getProperty<number>(operationId, "quantum.Measurement.classicalBit")! >= width) {
            throw new ModelError("invalid-register", operationId, "Measurement outside the classical register");
        }
        const controlled = model.isA(operationId, "quantum.UnitaryGate") &&
            model.getProperty(operationId, "quantum.UnitaryGate.gateKind") === "CNOT";
        const roles = controlled ? ["control", "target"] : ["target"];
        if (operands.length !== roles.length || operands.some((op, i) => op.role !== roles[i]) ||
            new Set(operands.map(op => op.qubitId)).size !== operands.length) {
            throw new ModelError("INVALID_OPERANDS", operationId, `Expected distinct operands in order ${roles.join(", ")}`);
        }
        return { stepId: String(step.id), operationId, operands };
    });
    const observables = model.outgoing(circuitId, "quantum.circuitObservable").map(link => {
        const id: string = link.ofin!.id;
        const word = model.getProperty<string>(id, "quantum.QuantumObservable.pauliWord")!;
        const targets = ordered(model, model.outgoing(id, "quantum.observableTarget"), "quantum.observableTarget.index")
            .map(target => String(target.ofin!.id));
        if (targets.length !== word.length || new Set(targets).size !== targets.length || targets.some(q => !factors.includes(q))) {
            throw new ModelError("invalid-observable", id, "Expected one distinct factor per Pauli operator");
        }
        return { id, word, targets };
    }).sort((a, b) => a.id.localeCompare(b.id));
    if (new Set(observables.map(o => o.id)).size !== observables.length) {
        throw new ModelError("repeated-observable", circuitId, "An observable occurs twice");
    }
    return { stateId, factors, steps, observables };
}

/** Describe the initial basis state and four operations without evaluating a gate. */
export function createBellDocument(): IModelDocument {
    return {
        id: "Bell", revision: 0,
        nodes: [
            { id: "QubitA", definition: "quantum.Qubit", values: { dimension: 2 } },
            { id: "QubitB", definition: "quantum.Qubit", values: { dimension: 2 } },
            { id: "EtatInitial", definition: "quantum.QuantumState", values: { representation: "statevector", initialData: { kind: "basis", bits: "00" } } },
            { id: "Circuit01", definition: "quantum.QuantumCircuit", values: { classicalWidth: 2 } },
            { id: "ObservableXX", definition: "quantum.QuantumObservable", values: { pauliWord: "XX" } },
            { id: "ObservableZZ", definition: "quantum.QuantumObservable", values: { pauliWord: "ZZ" } },
            { id: "H", definition: "quantum.UnitaryGate", values: { kernelKind: "unitary", gateKind: "H" } },
            { id: "CNOT", definition: "quantum.UnitaryGate", values: { kernelKind: "unitary", gateKind: "CNOT" } },
            { id: "MeasureA", definition: "quantum.Measurement", values: { kernelKind: "measurement", basis: "Z", classicalBit: 0 } },
            { id: "MeasureB", definition: "quantum.Measurement", values: { kernelKind: "measurement", basis: "Z", classicalBit: 1 } },
        ],
        links: [
            { id: "FactorB", definition: "quantum.factor", ini: "QubitB", fin: "EtatInitial", values: { index: 1 } },
            { id: "FactorA", definition: "quantum.factor", ini: "QubitA", fin: "EtatInitial", values: { index: 0 } },
            { id: "Start", definition: "quantum.circuitState", ini: "Circuit01", fin: "EtatInitial" },
            ...["ObservableXX", "ObservableZZ"].flatMap(id => [
                { id: `Read-${id}`, definition: "quantum.circuitObservable", ini: "Circuit01", fin: id },
                ...["QubitA", "QubitB"].map((fin, index) => ({
                    id: `${id}-${fin}`, definition: "quantum.observableTarget", ini: id, fin, values: { index },
                })),
            ]),
            ...["H", "CNOT", "MeasureA", "MeasureB"].map((fin, order) => ({
                id: `Step${order}`, definition: "quantum.step", ini: "Circuit01", fin, values: { order },
            })),
            { id: "H-A", definition: "quantum.operand", ini: "H", fin: "QubitA", values: { index: 0, role: "target" } },
            { id: "CNOT-B", definition: "quantum.operand", ini: "CNOT", fin: "QubitB", values: { index: 1, role: "target" } },
            { id: "CNOT-A", definition: "quantum.operand", ini: "CNOT", fin: "QubitA", values: { index: 0, role: "control" } },
            { id: "Measure-A", definition: "quantum.operand", ini: "MeasureA", fin: "QubitA", values: { index: 0, role: "target" } },
            { id: "Measure-B", definition: "quantum.operand", ini: "MeasureB", fin: "QubitB", values: { index: 0, role: "target" } },
        ],
    };
}
