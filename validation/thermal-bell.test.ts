/**
 * Exercises heat exchange and friction on the compiled drone with an independent Bell pair
 * and with the full quantum vocabulary included in the selected system, including its laws.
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

test.each([false, true])("Bell leaves pad heat and the accepted energy budget unchanged (included = %s)", included => {
    const drone = snowCompactionDocument(), bell = createBellDocument();
    drone.nodes.find(n => n.id === "Corps01")!.values!.initialVelocity = [0.2, 0, -0.5];
    const mixed = { ...drone, nodes: [...drone.nodes, ...bell.nodes], links: [...drone.links, ...bell.links] };
    if (included) {
        for (const { id } of bell.nodes) {
            mixed.links.push({ id: "include-" + id, definition: "physics.includes", ini: "Systeme01", fin: id });
        }
    }
    const control = compileModel(createPhysicsSchema(), drone);
    const schema = createBellSchema();
    const designRule = vi.fn();
    schema.validateWith(designRule);
    vi.clearAllMocks();
    const compiled = compileModel(schema, mixed);
    expect(checks.checkSchema).toHaveBeenCalled();
    expect(checks.checkInstance).toHaveBeenCalled();
    expect(designRule).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();

    let qubits = 0;
    class Qubit extends GraphNode {
        constructor(...args: ConstructorParameters<typeof GraphNode>) {
            super(...args);
            qubits++;
        }
    }
    const original = readCircuit(compiled.instantiate(), "Circuit01");
    const alone = createSimulation(control, "Systeme01");
    let last: IReadonlyPhysicalSnapshot | undefined;
    const together = createSimulation(compiled, "Systeme01", {
        classes: { nodes: { "quantum.Qubit": Qubit }, links: {} },
        laws: [{ id: "read", evaluate(view) {
            last = view;
            return {};
        } }],
    });
    const initial = together.read();
    expect(initial).toEqual(alone.read());
    const landing = together.step(0.2);
    expect(landing.report).toMatchObject({ ok: true, substeps: 100 });
    expect(landing).toEqual(alone.step(0.2));
    expect(landing.report.balance.frictionHeat).toBeGreaterThan(0);
    expect(landing.report.balance.thermalEnergyChange).toBeCloseTo(landing.report.balance.frictionHeat, 10);
    expect(landing.snapshot.transfers).toHaveLength(1);
    const active = last!;
    const pad = active.fieldId("Patin01", "temperature")!;
    const snow = active.fieldId("Neige01", "temperature")!;
    const delta = Number(active.sampleField(pad)) - Number(active.sampleField(snow));
    const flow = active.transfers[0];
    if (flow.kind !== "thermalConductance") throw new Error("Missing pad conduction");
    expect(flow.contactId).toBe(active.contacts[0].id);
    expect(flow.heatFlow).toBeCloseTo(0.5 * delta, 11);
    expect(active.fieldId("QubitA", "temperature")).toBeUndefined();
    expect(active.getProperty(original.stateId, "physics.PhysicalState.clockValue")).toBeUndefined();
    expect(active.outgoing("QubitA", "quantum.factor").map(link => link.id)).toEqual(["FactorA"]);
    expect(qubits).toBe(2);

    const loads = [{ bodyId: "Corps01", force: [0, 0, 60] as const }];
    const release = together.step(0.1, loads);
    expect(release.report.ok).toBe(true);
    expect(release).toEqual(alone.step(0.1, loads));
    expect(release.snapshot.transfers).toEqual([]);
    expect(together.reset()).toEqual(initial);
    expect(active.transfers[0]).toBe(flow);
    expect(active.getProperty(pad, "physics.Field.value")).toBe(active.sampleField(pad));
    expect(qubits).toBe(2);
    const fresh = compiled.instantiate();
    expect(readCircuit(fresh, "Circuit01")).toEqual(original);
    expect(fresh.toDocument()).toEqual(mixed);
    expect(checks.checkSchema).not.toHaveBeenCalled();
    expect(checks.checkInstance).not.toHaveBeenCalled();
    expect(designRule).not.toHaveBeenCalled();
    together.dispose();
    alone.dispose();
});
