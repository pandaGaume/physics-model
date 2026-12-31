/**
 * Check that sliding impulses remove the measured kinetic energy at low speed and at impact.
 * Multiple pads share the same translational and angular momentum of their rigid body.
 */
import { expect, test } from "vitest";
import { compileModel, createPhysicsSchema, type ISupport } from "@cyanmycelium/physics-model/model";
import { createSimulation } from "@cyanmycelium/physics-model/classical";
import { snowLandingDocument } from "./snow-landing.js";

test.each([1, 2])("sliding on %i pad(s) dissipates only the available kinetic energy", count => {
    const doc = snowLandingDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    const reaction = doc.nodes.find(n => n.id === "Reaction01")!.values!;
    const speed = 0.0001, height = 0.1 - 19.62 / (count * 2000);
    Object.assign(reaction.parameters as object, { velocityEpsilon: 0.001 });
    body.initialPose = { position: [0, 0, height], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [speed, 0, 0];
    if (count === 2) {
        const [pad] = body.supports as ISupport[];
        body.supports = [
            { ...pad, id: "Left", centerBody: [-0.1, 0, -0.1] },
            { ...pad, id: "Right", centerBody: [0.1, 0, -0.1] },
        ];
    }
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const elasticBefore = sim.read().contacts.reduce((sum, c) => sum + 1000 * c.gap ** 2, 0);
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    expect(snapshot.contacts).toHaveLength(count);
    const { velocity, angularVelocity } = snapshot.bodies[0];
    // At the old contact arms, stopping the slip still leaves the body rolling.
    const stop = speed / (1 / 2 + height * height / 0.1);
    expect(velocity[0]).toBeCloseTo(speed - stop / 2, 13);
    expect(angularVelocity[1]).toBeCloseTo(height * stop / 0.1, 13);
    const energy = velocity[0] ** 2 + 0.05 * angularVelocity[1] ** 2;
    expect(energy).toBeLessThan(speed ** 2);
    expect(report.balance.dissipatedEnergy).toBeCloseTo(speed ** 2 - energy, 14);
    // Rotation changes the elastic energy slightly after the velocity update.
    const elasticAfter = snapshot.contacts.reduce((sum, c) => sum + 1000 * c.gap ** 2, 0);
    expect(report.balance.energyResidual).toBeCloseTo(elasticAfter - elasticBefore, 14);
    sim.dispose();
});

test("the normal force at impact cannot reverse the sliding impulse at the default step", () => {
    const doc = snowLandingDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.099], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0.01, 0, -4];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.002);
    expect(report).toMatchObject({ ok: true, substeps: 1 });
    const { velocity, angularVelocity } = snapshot.bodies[0];
    expect(velocity[0]).toBeGreaterThan(0);
    expect(velocity[0]).toBeLessThan(0.01);
    expect(velocity[0] - 0.099 * angularVelocity[1]).toBeCloseTo(0, 12);
    expect(velocity[2]).toBeCloseTo(-4 + 0.002 * (122 / 2 - 9.81), 12);
    sim.dispose();
});

test("an external load that already reverses slip gets no extra push from stale drag", () => {
    const doc = snowLandingDocument();
    const body = doc.nodes.find(n => n.id === "Corps01")!.values!;
    body.initialPose = { position: [0, 0, 0.09019], orientation: [0, 0, 0, 1] };
    body.initialVelocity = [0.001, 0, 0];
    const sim = createSimulation(compileModel(createPhysicsSchema(), doc), "Systeme01");
    const { report, snapshot } = sim.step(0.002, [{ bodyId: "Corps01", force: [-2, 0, 0] }]);
    expect(report.ok).toBe(true);
    expect(snapshot.bodies[0].velocity[0]).toBeCloseTo(-0.001, 13);
    expect(snapshot.bodies[0].angularVelocity).toEqual([0, 0, 0]);
    expect(report.balance.dissipatedEnergy).toBe(0);
    sim.dispose();
});
