/**
 * Exercises independent classical sessions on a graph that also contains a Bell circuit.
 * A failed step must leave the other session intact and Bell must work without a clock.
 */
import { expect, test, vi } from "vitest";
import { compileModel } from "@cyanmycelium/physics-model/model";
import { createSimulation } from "@cyanmycelium/physics-model/classical";
import { sampleContact, snowLandingDocument } from "./classical/drone/snow-landing.js";
import { createBellDocument, createBellSchema, readCircuit } from "./quantum/bell/bell.js";

const checks = vi.hoisted(() => ({ checkSchema: vi.fn(), checkInstance: vi.fn() }));
vi.mock("@cyanmycelium/graph-core/graph", async importOriginal => {
    const core = await importOriginal<Record<keyof typeof checks, (...args: unknown[]) => string[]>>();
    checks.checkSchema.mockImplementation(core.checkSchema);
    checks.checkInstance.mockImplementation(core.checkInstance);
    return { ...core, ...checks };
});

test("a failed second substep preserves the published drone, the other session and the Bell circuit", () => {
    const drone = snowLandingDocument(), bell = createBellDocument(), schema = createBellSchema();
    // This transaction test prescribes the contact itself and needs exactly two 10 ms substeps.
    Object.assign(drone.nodes.find(node => node.id === "Corps01")!.values!, { collisionEnabled: false });
    const designRule = vi.fn();
    schema.validateWith(designRule);
    const document = {
        id: "shared", revision: 7,
        nodes: [...drone.nodes, ...bell.nodes], links: [...drone.links, ...bell.links],
    };
    vi.clearAllMocks();
    const compiled = compileModel(schema, document);
    expect(checks.checkSchema).toHaveBeenCalled();
    expect(checks.checkInstance).toHaveBeenCalled();
    expect(designRule).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();

    const original = compiled.instantiate();
    const circuit = readCircuit(original, "Circuit01");
    const readings: { pressure?: number; sampled: unknown; property: unknown }[] = [];
    let snow = "";
    const first = createSimulation(compiled, "Systeme01", {
        maxStep: 0.01,
        laws: [{
            id: "test",
            evaluate(view) {
                snow = view.fieldId("Neige01", "temperature")!;
                readings.push({
                    pressure: view.contacts[0]?.pressure,
                    sampled: view.sampleField(snow),
                    property: view.getProperty(snow, "physics.Field.value"),
                });
                if (readings.length === 3) throw new Error("Second substep failed");
                const sessionLinks = sampleContact();
                if (readings.length === 2) {
                    const contact = sessionLinks.find(link => link.id === "Contact01")!;
                    Object.assign(contact.values!, { pressure: 2000, normalForce: 20 });
                }
                return { fieldRates: [{ fieldId: snow, rate: 1 }], sessionLinks };
            },
        }],
    });
    const second = createSimulation(compiled, "Systeme01");
    const initial = first.read();
    expect(initial).toMatchObject({ revision: 0, clockSeconds: 0, contacts: [] });
    expect(initial.bodies.map(body => body.id)).toEqual(["Corps01"]);
    const committed = first.step(0.01);
    expect(committed.report).toMatchObject({ ok: true, revision: 1, acceptedDuration: 0.01, substeps: 1 });
    const published = committed.snapshot;
    expect(published.contacts[0]).toMatchObject({ id: "Contact01", pressure: 1962 });
    // Both the host source and conduction act on the same initial temperature.
    const firstSnow = 263.15 + 0.01 * (1 + 15 / 1000);
    const firstPad = 293.15 - 0.01 * 15 / 100;
    const secondSnow = firstSnow + 0.01 * (1 + 0.5 * (firstPad - firstSnow) / 1000);
    expect(published.fields.find(field => field.id === snow)?.value).toBeCloseTo(firstSnow, 10);
    const independent = second.step(0.004);
    expect(independent.report.ok).toBe(true);
    expect(independent.snapshot.contacts).toEqual([]);
    expect(independent.snapshot.fields.find(field => field.id === snow)?.value).toBe(263.15);

    const failed = first.step(0.02);
    expect(failed.report).toMatchObject({ ok: false, acceptedDuration: 0, revision: 1 });
    expect(failed.report.diagnostics.length).toBeGreaterThan(0);
    expect(readings.map(reading => reading.pressure)).toEqual([undefined, 1962, 2000]);
    expect(readings[2]!.sampled).toBeCloseTo(secondSnow, 10);
    expect(readings[2]!.property).toBe(readings[2]!.sampled);
    expect(failed.snapshot).toBe(published);
    expect(first.read()).toBe(published);
    expect(first.read().clockSeconds).toBe(0.01);
    expect(first.read().contacts[0]).toBe(published.contacts[0]);
    expect(published.contacts[0]!.pressure).toBe(1962);
    expect(published.fields.find(field => field.id === snow)?.value).toBeCloseTo(firstSnow, 10);
    expect(first.reset()).toEqual(initial);
    first.dispose();
    expect(second.read()).toBe(independent.snapshot);
    expect(second.step(0.002).report.revision).toBe(2);
    second.dispose();

    expect(original.toDocument()).toEqual(document);
    const restored = compiled.instantiate();
    expect(restored.resolve("Contact01")).toBeUndefined();
    expect(restored.getProperty("Neige01", "physics.Medium.initialTemperature")).toBe(263.15);
    expect(readCircuit(restored, "Circuit01")).toEqual(circuit);
    expect(restored.getProperty(circuit.stateId, "physics.PhysicalState.clockValue")).toBeUndefined();
    expect(checks.checkSchema).not.toHaveBeenCalled();
    expect(checks.checkInstance).not.toHaveBeenCalled();
    expect(designRule).not.toHaveBeenCalled();
});

test("Bell remains usable without a classical system or a simulation clock", () => {
    const compiled = compileModel(createBellSchema(), createBellDocument());
    vi.clearAllMocks();
    expect(() => createSimulation(compiled, "Circuit01")).toThrow();
    const graph = compiled.instantiate();
    expect(graph.instances("physics.PhysicalSystem")).toHaveLength(0);
    expect(graph.instances("physics.Field")).toHaveLength(0);
    const circuit = readCircuit(graph, "Circuit01");
    expect(circuit.factors).toEqual(["QubitA", "QubitB"]);
    expect(graph.getProperty(circuit.stateId, "physics.PhysicalState.clockValue")).toBeUndefined();
    expect(checks.checkSchema).not.toHaveBeenCalled();
    expect(checks.checkInstance).not.toHaveBeenCalled();
});
