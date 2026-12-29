/**
 * Compares a landing on compacting snow with and without a Bell circuit in the same graph.
 * The trajectory must match while both qubits retain their identity across all substeps.
 */
import { expect, test, vi } from "vitest";
import { GraphNode } from "@cyanmycelium/graph-core/graph";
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
    expect(last!.contacts[0].active).toBe(true);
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
