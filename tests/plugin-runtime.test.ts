/**
 * Run the real CPU scheduler against a compiled model. The session owns fresh channels,
 * while only editable source values and references belong to the saved document.
 */
import { Channel, NodeRegistry, RuntimeGraphBuilder, RuntimeNode, Session, type ISession } from "@cyanmycelium/graph-core";
import { expect, test } from "vitest";
import { createSimulation, type IStepReport } from "../src/classical/index.js";
import { compileModel, createPhysicsSchema } from "../src/model/index.js";
import {
    BodyProbe, ContactProbe, FieldSample, LoadSource, registerRuntime, SimulationNode, StepSource, validateRuntimeReferences,
} from "../src/plugin/runtime.js";

class Reports extends RuntimeNode {
    readonly received: IStepReport[] = [];
    override fire(session: ISession): void {
        this.received.push(this.consumeLatest(session, "report") as IStepReport);
    }
}

function graph() {
    const compiled = compileModel(createPhysicsSchema(), {
        id: "document", revision: 1,
        nodes: [
            { id: "s", definition: "physics.PhysicalSystem" },
            { id: "body", definition: "physics.RigidBody", values: {
                mass: 2, inertiaBody: [1, 0, 0, 0, 1, 0, 0, 0, 1],
                initialPose: { position: [1, 1, 1], orientation: [0, 0, 0, 1] },
            } },
            { id: "domain", definition: "physics.PhysicalDomain", values: {
                dimension: 3, embeddingDimension: 3, geometry: { kind: "box", min: [0, 0, 0], max: [1, 1, 1] },
            } },
            { id: "field", definition: "physics.Field", values: {
                quantityKind: "Temperature", unit: "K", componentShape: [], initialValue: [270, 280],
                sampling: { kind: "regularGrid", counts: [2, 1, 1], origin: [0, 0, 0], spacing: [1, 1, 1], interpolation: "linear" },
            } },
        ],
        links: [
            { id: "grid", definition: "physics.fieldOn", ini: "field", fin: "domain" },
            ...["body", "domain", "field"].map(id => ({ id: "in-" + id, definition: "physics.includes", ini: "s", fin: id })),
        ],
    });
    const registry = new NodeRegistry();
    registerRuntime(registry);
    const step = registry.create("Physics.Model:step-source", { stepDuration: 0.01 }) as StepSource;
    const load = registry.create("Physics.Model:load-source", { bodyId: "body", force: [0, 0, 4] }) as LoadSource;
    const simulation = registry.create("Physics.Model:simulation", { systemId: "s" }) as SimulationNode;
    const body = registry.create("Physics.Model:body-probe", { bodyId: "body" }) as BodyProbe;
    const field = registry.create("Physics.Model:field-sample", { fieldId: "field", position: [0.25, 0, 0] }) as FieldSample;
    const contact = registry.create("Physics.Model:contact-probe", { bodyId: "body" }) as ContactProbe;
    const reports = new Reports();
    const channels = [
        new Channel(step, simulation, "stepDuration"), new Channel(load, simulation, "loads"),
        ...[body, contact, field].map(probe => new Channel(simulation, probe, "snapshot")),
        new Channel(simulation, reports, "report"),
    ];
    const session = new Session(new RuntimeGraphBuilder().withMode("dynamic")
        .withNodes(step, load, simulation, body, field, contact, reports).withLinks(...channels).build());
    const physical = createSimulation(compiled, simulation.systemId);
    const model = compiled.instantiate();
    const validate = () => validateRuntimeReferences(simulation, physical.read(), model);
    validate();
    simulation.bindSimulation(physical);
    return { session, simulation, step, load, body, contact, field, reports, physical, validate };
}

test("one duration gives one report and one snapshot shared by all probes, including a rejected request", () => {
    const { session, simulation, body, step, contact, field, reports } = graph();
    expect(body.height).toBe(1);
    expect(field.value).toBe(272.5);
    session.run(0);
    expect(simulation.revision).toBe(1);
    expect(body.verticalVelocity).toBeCloseTo(0.02);
    expect(body.height).toBeGreaterThan(1);
    expect(field.value).toBe(272.5);
    expect(contact).toMatchObject({ count: 0, contacts: [], normalForce: 0, pressure: 0 });
    const before = simulation.snapshot;
    step.stepDuration = -1;
    session.run(1);
    expect(simulation.snapshot).toBe(before);
    expect(reports.received.map(r => r.ok)).toEqual([true, false]);
    expect(reports.received[1]).toBe(simulation.report);
    expect(body.position).toBe(before!.bodies[0].pose.position);
    expect(simulation.serialize()).toMatchObject({ systemId: "s" });
    expect(simulation.serialize()).not.toHaveProperty("snapshot");
    expect(body.serialize()).not.toHaveProperty("position");
    simulation.dispose();
});

test("loads can change without advancing time, stop suppresses the final tick, reset reuses the bound model", () => {
    const { session, simulation, body, step, load, physical, reports } = graph();
    step.enabled = false;
    session.run(0);
    load.force = [0, 0, 8];
    session.run(1);
    expect(simulation.revision).toBe(0);
    step.enabled = true;
    session.run(2);
    expect(body.verticalVelocity).toBeCloseTo(0.04);
    simulation.stopSimulation();
    session.stop();
    session.run(3);
    expect(reports.received).toHaveLength(1);
    session.reset();
    expect(simulation).toMatchObject({ revision: 0, clockSeconds: 0 });
    expect(simulation.report).toBeUndefined();
    expect(body.height).toBe(1);
    expect(body.verticalVelocity).toBe(0);
    session.run(0);
    expect(body.verticalVelocity).toBeCloseTo(0.04);
    expect(reports.received).toHaveLength(2);
    simulation.disposeSimulation();
    expect(simulation.snapshot).toBeUndefined();
    expect(body.height).toBe(0);
    expect(() => physical.read()).toThrow();
});

test("strict recording distinguishes missing, rejected and valid steps without losing the last reading", () => {
    const { session, simulation, body, step } = graph();
    try {
        simulation.assertDocumentStep(true);
        body.assertDocumentProbe("height", true);
        session.run(0);
        simulation.assertDocumentStep();
        body.assertDocumentProbe("height");
        const valid = body.height;
        step.stepDuration = -1;
        session.run(1);
        expect(() => simulation.assertDocumentStep()).toThrow(/INVALID_DURATION/);
        expect(body.height).toBe(valid);
        expect(() => simulation.assertDocumentStep(true)).toThrow(/INVALID_DURATION/);
        step.stepDuration = 0.01;
        session.reset();
        simulation.assertDocumentStep(true);
        step.enabled = false;
        session.run(2);
        expect(() => simulation.assertDocumentStep()).toThrow(/No new simulation step/);
        step.enabled = true;
        body.enabled = false;
        session.run(3);
        simulation.assertDocumentStep();
        expect(() => body.assertDocumentProbe("height")).toThrow(/snapshot/);
        body.enabled = true;
        expect(() => body.assertDocumentProbe("height")).toThrow(/Missing measurement/);
        session.run(4);
        simulation.assertDocumentStep();
        body.assertDocumentProbe("height");
        expect(() => new BodyProbe().assertDocumentProbe("height", true)).toThrow(/snapshot/);
    } finally {
        simulation.dispose();
    }
});

test("a missing body, invalid component or position fails before the first tick", () => {
    const { validate, simulation, load, field } = graph();
    load.bodyId = "unknown";
    expect(validate).toThrow(expect.objectContaining({ code: "UNKNOWN_BODY" }));
    load.bodyId = "body";
    field.component = 1;
    expect(validate).toThrow(expect.objectContaining({ code: "INVALID_SAMPLE_COMPONENT" }));
    field.component = 0;
    field.position = [2, 0, 0];
    expect(validate).toThrow(expect.objectContaining({ code: "OUTSIDE_FIELD" }));
    expect(simulation.revision).toBe(0);
    simulation.dispose();
});
