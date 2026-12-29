/**
 * Compares rigid body integration with free fall and rotation under known torques.
 * Refining the step should reduce errors in height, angular momentum and energy.
 */
import { expect, test } from "vitest";
import type { IBodyView } from "../src/classical/contracts.js";
import {
    add, cross, dot, effectiveMass, integrateBody, kinetic, rigid, rotate, sub,
} from "../src/classical/rigid-body.js";
import type { Mat3, Quat, Vec3 } from "../src/model/values.js";

const zero: Vec3 = [0, 0, 0];
const identity: Quat = [0, 0, 0, 1];
const initial: IBodyView = {
    id: "body", pose: { position: [0, 0, 10], orientation: identity },
    velocity: zero, angularVelocity: zero,
};
const sphere = rigid(2, [2, 0, 0, 0, 2, 0, 0, 0, 2]);

function close(actual: Vec3, expected: Vec3) {
    for (let i = 0; i < 3; i++) expect(actual[i]).toBeCloseTo(expected[i], 11);
}

test("free fall uses gravity once and converges to the analytical height with first order error", () => {
    function fall(steps: number) {
        let body = initial;
        for (let i = 0; i < steps; i++) {
            body = integrateBody(sphere, body, zero, zero, [0, 0, -9.81], 1 / steps);
        }
        close(body.velocity, [0, 0, -9.81]);
        expect(body.pose.orientation).toEqual(identity);
        const error = 5.095 - body.pose.position[2];
        expect(error).toBeCloseTo(4.905 / steps, 10);
        return error;
    }
    expect(fall(500) / fall(1000)).toBeCloseTo(2, 8);
    expect(initial.pose.position).toEqual([0, 0, 10]);
});

test("a constant world torque acts on the left of the initial tilt and preserves support distances", () => {
    const tilt: Quat = [Math.SQRT1_2, 0, 0, Math.SQRT1_2];
    let body: IBodyView = { ...initial, pose: { position: zero, orientation: tilt } };
    const steps = 1000;
    for (let i = 0; i < steps; i++) {
        body = integrateBody(sphere, body, [2, 0, 0], [0, 0, 4], zero, 1 / steps);
    }
    close(body.velocity, [1, 0, 0]);
    close(body.angularVelocity, [0, 0, 2]);
    const q = body.pose.orientation;
    const angle = 1 + 1 / steps; // Semi-implicit sum of the updated angular velocities.
    close(rotate(q, [1, 0, 0]), [Math.cos(angle), Math.sin(angle), 0]);
    expect(Math.hypot(...q)).toBeCloseTo(1, 13);
    const p = add(body.pose.position, rotate(q, [1, 2, 3]));
    const r = add(body.pose.position, rotate(q, [-2, 2, 7]));
    expect(Math.hypot(...sub(p, r))).toBeCloseTo(5, 12);
    expect(kinetic(sphere, body)).toBeCloseTo(5, 11);
});

test("a tilted body with products of inertia uses the full tensor in Euler's equation and effective mass", () => {
    const p = rigid(2, [4, 1, 1, 1, 5, 1, 1, 1, 6]);
    const q: Quat = [1 / Math.sqrt(5), 0, 0, 2 / Math.sqrt(5)];
    const body: IBodyView = { ...initial, pose: { position: zero, orientation: q }, angularVelocity: [1, -1.2, 3.4] };
    // In the body frame omega = (1, 2, 3), L = (9, 14, 21), torque = (8, 4, 3).
    // After subtraction of the gyroscopic term the acceleration is (2, -1, 1).
    const step = integrateBody(p, body, zero, [8, 0, 5], zero, 0.1);
    close(step.angularVelocity, [1.2, -1.34, 3.38]);
    expect(kinetic(p, body)).toBeCloseTo(50, 12);
    const n: Vec3 = [0, 0, 1];
    expect(effectiveMass(p, body, [0, 0, -1], n)).toBe(2);
    // The local lever cross normal is (0, -0.6, 0.8), and det(I) = 107.
    expect(effectiveMass(p, body, [1, 0, 0], n)).toBeCloseTo(1 / (0.5 + 23.32 / 107), 12);
});

test("free asymmetric rotation converges in world angular momentum and energy", () => {
    const p = rigid(2, [2, 0, 0, 0, 3, 0, 0, 0, 4]);
    function drift(steps: number) {
        let body: IBodyView = { ...initial, angularVelocity: [1, 2, 3] };
        for (let i = 0; i < steps; i++) body = integrateBody(p, body, zero, zero, zero, 0.5 / steps);
        const q = body.pose.orientation;
        const axes = [rotate(q, [1, 0, 0]), rotate(q, [0, 1, 0]), rotate(q, [0, 0, 1])];
        const localMomentum: Vec3 = [
            2 * dot(axes[0], body.angularVelocity),
            3 * dot(axes[1], body.angularVelocity),
            4 * dot(axes[2], body.angularVelocity),
        ];
        const worldMomentum = rotate(q, localMomentum);
        close(cross(axes[0], axes[1]), axes[2]);
        return {
            momentum: Math.hypot(...sub(worldMomentum, [2, 6, 12])),
            energy: Math.abs(kinetic(p, body) - 25),
        };
    }
    const coarse = drift(250), fine = drift(500);
    expect(fine.momentum).toBeLessThan(0.55 * coarse.momentum);
    expect(fine.energy).toBeLessThan(0.55 * coarse.energy);
    expect(fine.momentum / 14).toBeLessThan(0.002);
    expect(fine.energy / 25).toBeLessThan(0.002);
});

test("singular inverses and non-finite updates fail before publication", () => {
    const singular: Mat3 = [1, 0, 0, 0, 1, 1, 0, 1, 1];
    expect(() => rigid(1, singular)).toThrow(expect.objectContaining({ code: "INVALID_INERTIA" }));
    expect(() => rigid(Number.MIN_VALUE, sphere.inertia)).toThrow(expect.objectContaining({ code: "INVALID_MASS" }));
    const invalid = expect.objectContaining({ code: "INVALID_BODY_STATE", subjectId: "body" });
    expect(() => integrateBody(sphere, initial, [Infinity, 0, 0], zero, zero, 1)).toThrow(invalid);
    expect(() => integrateBody(sphere, initial, zero, [0, NaN, 0], zero, 1)).toThrow(invalid);
    expect(() => kinetic(sphere, { ...initial, velocity: [0, 0, Number.MAX_VALUE] })).toThrow(invalid);
});
