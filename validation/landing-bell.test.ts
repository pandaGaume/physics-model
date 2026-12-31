/**
 * Compares a landing on compacting snow with and without a Bell circuit in the same graph.
 * The trajectory must match. A separate circuit keeps its instances, while an attached
 * circuit can navigate back to the exact contact state of each immutable revision.
 */
import { expect, test, vi } from "vitest";
import { GraphNode, GraphOLink } from "@cyanmycelium/graph-core/graph";
import { compileModel, createPhysicsSchema } from "@cyanmycelium/physics-model/model";
import { createSimulation, type IReadonlyPhysicalSnapshot } from "@cyanmycelium/physics-model/classical";
import { snowCompactionDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema, readCircuit } from "./quantum/bell/bell.js";

const checks = vi.hoisted(() => ({ checkSchema: vi.fn(), checkInstance: vi.fn() }));
vi.mock("@cyanmycelium/graph-core/graph", async importOriginal => {
    const core = await importOriginal<Record<keyof typeof checks, (...args: unknown[]) => string[]>>();
    checks.checkSchema.mockImplementation(core.checkSchema);
    checks.checkInstance.mockImplementation(core.checkInstance);
    return { ...core, ...checks };
});

test("landing follows the same trajectory with an untouched Bell circuit on the compiled graph", () => {
    const qubits: GraphNode[] = [];
    class CountedQubit extends GraphNode {
        constructor(...args: ConstructorParameters<typeof GraphNode>) {
            super(...args);
            qubits.push(this);
        }
    }

    const drone = snowCompactionDocument(), bell = createBellDocument();
    const mixed = {
        ...drone, nodes: [...drone.nodes, ...bell.nodes], links: [...drone.links, ...bell.links],
    };
    const schema = createBellSchema(), designRule = vi.fn();
    schema.validateWith(designRule);
    const control = compileModel(createPhysicsSchema(), drone);
    vi.clearAllMocks();
    const compiled = compileModel(schema, mixed);
    expect(checks.checkSchema).toHaveBeenCalled();
    expect(checks.checkInstance).toHaveBeenCalled();
    expect(designRule).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();

    const alone = createSimulation(control, "Systeme01");
    let last: IReadonlyPhysicalSnapshot | undefined;
    const together = createSimulation(compiled, "Systeme01", {
        classes: { nodes: { "quantum.Qubit": CountedQubit }, links: {} },
        laws: [{ id: "observe", evaluate(view) { last = view; return {}; } }],
    });
    expect(qubits).toHaveLength(2);
    const original = readCircuit(compiled.instantiate(), "Circuit01");
    expect(original.factors).toEqual(["QubitA", "QubitB"]);
    // 100 actual substeps cover free fall, first impact and irreversible compaction.
    let substeps = 0;
    for (const duration of [0.09, 0.02, 0.05, 0.04]) {
        const baseline = alone.step(duration), result = together.step(duration);
        expect(result.report.ok).toBe(true);
        expect(result).toEqual(baseline);
        substeps += result.report.substeps;
    }
    expect(substeps).toBe(100);
    expect(last!.contacts).toHaveLength(1);
    expect(last!.getProperty("Corps01", "physics.RigidBody.pose")).toEqual(last!.bodies[0].pose);
    expect(last!.getProperty("Corps01", "physics.RigidBody.velocity")).toEqual(last!.bodies[0].velocity);
    expect(last!.getProperty("Corps01", "physics.RigidBody.angularVelocity")).toEqual(last!.bodies[0].angularVelocity);
    const snow = last!.fieldId("Neige01", "settlement")!;
    expect(last!.sampleField(snow)).toBeGreaterThan(0);
    const contact = last!.contacts[0];
    expect(last!.fieldId(contact.id, "settlement")).toBe(snow);
    expect(last!.getProperty(snow, "physics.Field.value")).toBe(last!.sampleField(snow));
    expect(last!.fields.find(field => field.id === snow)?.producerId).toBe("Neige01");
    expect(last!.getProperty(contact.id, "physics.contact.pressure")).toBe(contact.pressure);
    expect(last!.incoming(contact.id, "physics.transferOnContact")).toHaveLength(2);
    expect(last!.outgoing(contact.id, "physics.contactTargetMedium")[0]?.ofin?.id).toBe("Neige01");

    for (const qubit of qubits) expect(last!.resolve(qubit.id)).toBe(qubit);
    expect(last!.outgoing("QubitA", "quantum.factor")[0]?.ofin).toBe(last!.resolve(original.stateId));
    expect(last!.getProperty(original.stateId, "physics.PhysicalState.clockValue")).toBeUndefined();
    expect(together.reset()).toEqual(alone.reset());
    expect(qubits).toHaveLength(2);
    const fresh = compiled.instantiate();
    expect(readCircuit(fresh, "Circuit01")).toEqual(original);
    expect(fresh.toDocument()).toEqual(mixed);
    expect(checks.checkSchema).not.toHaveBeenCalled();
    expect(checks.checkInstance).not.toHaveBeenCalled();
    expect(designRule).not.toHaveBeenCalled();
    together.dispose();
    alone.dispose();
});

test.each([false, true])("typed Bell lookups only project requested links (attached = %s)", attached => {
    let qubits = 0, operands = 0;
    class Qubit extends GraphNode {
        readonly #serial = ++qubits;
        serial() { return this.#serial; }
    }
    class Operand extends GraphOLink {
        constructor(...args: ConstructorParameters<typeof GraphOLink>) {
            super(...args);
            operands++;
        }
    }

    const doc = snowCompactionDocument(), bell = createBellDocument();
    const baseline = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    doc.nodes.push(...bell.nodes);
    doc.links.push(...bell.links);
    if (attached) doc.links.push({ id: "circuit", definition: "physics.includes", ini: "Systeme01", fin: "Circuit01" });
    const compiled = compileModel(createBellSchema(), doc);
    vi.clearAllMocks();
    const views: IReadonlyPhysicalSnapshot[] = [];
    const session = createSimulation(compiled, "Systeme01", {
        classes: { nodes: { "quantum.Qubit": Qubit }, links: { "quantum.operand": Operand } },
        laws: [{ id: "inspect", evaluate(view) {
            views.push(view);
            for (const id of ["QubitA", "QubitB"]) {
                const factor = view.outgoing(id, "quantum.factor")[0];
                // Compare without giving the assertion formatter a chance to follow endpoint getters.
                expect(factor === view.resolve(factor.id)).toBe(true);
                expect(view.incoming("EtatInitial", "quantum.factor").includes(factor)).toBe(true);
                expect(view.incoming(id, "quantum.observableTarget").length).toBe(2);
                expect(view.getProperty(id, "quantum.QuantumSystem.dimension")).toBe(2);
            }
            return {};
        } }],
    });
    const originalOperands = operands;
    expect(originalOperands).toBeGreaterThan(0);
    expect(session.step(0.2)).toEqual(baseline.step(0.2));
    expect(views).toHaveLength(100);
    // Neither endpoint was requested. In particular the other incoming role stays untouched.
    expect(qubits).toBe(2);
    expect(operands).toBe(originalOperands);
    const grounded = views.filter(view => view.contacts.length);
    const first = grounded[0], last = grounded[grounded.length - 1];
    expect(first.contacts[0].pressure).not.toBe(last.contacts[0].pressure);
    session.reset();

    // Follow native adjacency after reset. Every route must still be local to that saved revision.
    for (const view of [last, views[0], first]) {
        const qubit = view.resolve("QubitA")!;
        expect(qubit).toBeInstanceOf(Qubit);
        expect((qubit as Qubit).serial()).toBeGreaterThan(0);
        const factor = qubit.onsc().find(link => link.id === "FactorA")!;
        expect(factor).toBe(view.outgoing("QubitA", "quantum.factor")[0]);
        expect(factor.oini).toBe(qubit);
        const circuit = factor.ofin!.opsc().find(link => link.id === "Start")!.oini!;
        expect(circuit).toBe(view.resolve("Circuit01"));
        if (!attached) {
            expect(circuit.opsc()).toHaveLength(0);
            expect(qubit).toBe(views[0].resolve("QubitA"));
            continue;
        }
        const system = circuit.opsc()[0].oini!;
        const body = system.onsc().find(link => link.id === "Inclut-Corps01")!.ofin!;
        expect(body).toBe(view.resolve("Corps01"));
        const contacts = body.onsc().filter(link => link.class?.id === "physics.contact");
        expect(contacts).toHaveLength(view.contacts.length);
        if (contacts.length) {
            expect(contacts[0]).toBe(view.resolve(view.contacts[0].id));
            expect(Reflect.get(contacts[0], "pressure")).toBe(view.contacts[0].pressure);
        }
    }
    expect(qubits).toBe(attached ? 4 : 2);
    expect(checks.checkSchema).not.toHaveBeenCalled();
    expect(checks.checkInstance).not.toHaveBeenCalled();
    session.dispose();
    baseline.dispose();
});

test.each(["", "/target", "/body", "/settlement", "/transfer/Reaction01"])(
    "a Bell identity cannot mask the generated contact or its %s link", suffix => {
        const doc = snowCompactionDocument();
        const baseline = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
        const expected = baseline.step(0.2);
        const original = expected.snapshot.contacts[0].id;
        const reserved = original + suffix;
        const bell = createBellDocument();
        bell.nodes.find(node => node.id === "QubitA")!.id = reserved;
        for (const link of bell.links) {
            if (link.ini === "QubitA") link.ini = reserved;
            if (link.fin === "QubitA") link.fin = reserved;
        }
        doc.nodes.push(...bell.nodes);
        doc.links.push(...bell.links);
        const compiled = compileModel(createBellSchema(), doc);
        let last: IReadonlyPhysicalSnapshot | undefined;
        const sim = createSimulation(compiled, "Systeme01", {
            laws: [{ id: "observe", evaluate(view) { last = view; return {}; } }],
        });
        const result = sim.step(0.2);
        expect(result.report).toEqual(expected.report);
        expect(result.snapshot.bodies).toEqual(expected.snapshot.bodies);
        const id = result.snapshot.contacts[0].id;
        expect(id).not.toBe(original);
        expect(last!.getProperty(reserved, "quantum.QuantumSystem.dimension")).toBe(2);
        expect(last!.resolve(id + suffix)).not.toBe(last!.resolve(reserved));
        expect(last!.resolve(id + suffix)).toBeDefined();
        expect(last!.outgoing(id, "physics.contactTargetMedium")[0].ofin!.id).toBe("Neige01");
        sim.reset();
        expect(sim.step(0.2).snapshot.contacts[0].id).toBe(id);
        sim.dispose();
        baseline.dispose();
    },
);
