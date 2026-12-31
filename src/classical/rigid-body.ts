/**
 * Integrates translation and rotation about the centre of mass in world coordinates.
 * The inverse inertia is computed once in body coordinates and reused for acceleration and contact mass.
 */

import { ModelError } from "../model/contracts.js";
import type { Mat3, Quat, Vec3 } from "../model/values.js";
import type { IBodyView } from "./contracts.js";

/** Constant mass properties about the centre of mass, in the body frame. */
export interface Rigid {
    readonly mass: number;
    readonly inverseMass: number;
    readonly inertia: Mat3;
    readonly inverseInertia: Mat3;
}

/** Factor the compiled symmetric positive definite tensor once, including products of inertia. */
export function rigid(mass: number, inertia: Mat3): Rigid {
    const inverseMass = 1 / mass;
    if (!(mass > 0) || !Number.isFinite(mass) || !Number.isFinite(inverseMass)) {
        throw new ModelError("INVALID_MASS", "mass", "Expected a positive mass with a finite reciprocal");
    }
    // I = L D Lᵀ, then I⁻¹ = L⁻ᵀ D⁻¹ L⁻¹. No determinant or inversion during a substep.
    const [a, b, c, d, e, f, g, h, i] = inertia;
    const u = b / a, v = c / a;
    const second = e - u * b, residual = f - u * c;
    const w = residual / second, third = i - v * c - w * residual;
    const t = u * w - v;
    const xx = 1 / a + u * (u / second) + t * (t / third);
    const xy = -u / second - w * (t / third), xz = t / third;
    const yy = 1 / second + w * (w / third), yz = -w / third;
    const inverseInertia: Mat3 = [xx, xy, xz, xy, yy, yz, xz, yz, 1 / third];
    if (b !== d || c !== g || f !== h || !(a > 0 && second > 0 && third > 0) ||
        !inertia.every(Number.isFinite) || !inverseInertia.every(Number.isFinite)) {
        throw new ModelError("INVALID_INERTIA", "inertiaBody", "Expected a positive definite inertia with a finite inverse");
    }
    return { mass, inverseMass, inertia, inverseInertia };
}

export function add(a: Vec3, b: Vec3): Vec3 {
    return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

export function sub(a: Vec3, b: Vec3): Vec3 {
    return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

export function scale(v: Vec3, s: number): Vec3 {
    return [v[0] * s, v[1] * s, v[2] * s];
}

export function dot(a: Vec3, b: Vec3): number {
    return a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
}

export function cross(a: Vec3, b: Vec3): Vec3 {
    return [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
}

function multiply(m: Mat3, v: Vec3): Vec3 {
    return [
        m[0] * v[0] + m[1] * v[1] + m[2] * v[2],
        m[3] * v[0] + m[4] * v[1] + m[5] * v[2],
        m[6] * v[0] + m[7] * v[1] + m[8] * v[2],
    ];
}

// For a unit quaternion, negating the scalar part gives the same rotation as its conjugate.
function transform(q: Quat, v: Vec3, w: number): Vec3 {
    const x = 2 * (q[1] * v[2] - q[2] * v[1]);
    const y = 2 * (q[2] * v[0] - q[0] * v[2]);
    const z = 2 * (q[0] * v[1] - q[1] * v[0]);
    return [
        v[0] + w * x + q[1] * z - q[2] * y,
        v[1] + w * y + q[2] * x - q[0] * z,
        v[2] + w * z + q[0] * y - q[1] * x,
    ];
}

/** Rotate a body-frame vector into world coordinates. */
export function rotate(q: Quat, v: Vec3): Vec3 {
    return transform(q, v, q[3]);
}

function local(q: Quat, v: Vec3): Vec3 {
    return transform(q, v, -q[3]);
}

/** Effective mass along a unit world normal at a world-space lever arm. */
export function effectiveMass(params: Rigid, body: IBodyView, arm: Vec3, normal: Vec3): number {
    const lever = local(body.pose.orientation, cross(arm, normal));
    const mass = 1 / (params.inverseMass + dot(lever, multiply(params.inverseInertia, lever)));
    if (!(mass > 0) || !Number.isFinite(mass)) {
        throw new ModelError("INVALID_EFFECTIVE_MASS", body.id, "Expected finite positive contact mass");
    }
    return mass;
}

/** Translational and rotational kinetic energy in joules. */
export function kinetic(params: Rigid, body: IBodyView): number {
    const omega = local(body.pose.orientation, body.angularVelocity);
    const value = 0.5 * (params.mass * dot(body.velocity, body.velocity) + dot(omega, multiply(params.inertia, omega)));
    if (!Number.isFinite(value)) throw new ModelError("INVALID_BODY_STATE", body.id, "Non-finite kinetic energy");
    return value;
}

// World angular velocity acts on the left of the body-to-world quaternion.
function advanceOrientation(q: Quat, omega: Vec3, dt: number): Quat {
    const angle = 0.5 * dt * Math.hypot(omega[0], omega[1], omega[2]);
    const factor = 0.5 * dt * (angle === 0 ? 1 : Math.sin(angle) / angle);
    const x = factor * omega[0], y = factor * omega[1], z = factor * omega[2], w = Math.cos(angle);
    const rx = w * q[0] + x * q[3] + y * q[2] - z * q[1];
    const ry = w * q[1] - x * q[2] + y * q[3] + z * q[0];
    const rz = w * q[2] + x * q[1] - y * q[0] + z * q[3];
    const rw = w * q[3] - x * q[0] - y * q[1] - z * q[2];
    const norm = Math.hypot(rx, ry, rz, rw);
    return [rx / norm, ry / norm, rz / norm, rw / norm];
}

/** Angular velocity increment from a world torque or impulse, using the current body frame. */
export function inverseInertiaWorld(params: Rigid, q: Quat, torque: Vec3): Vec3 {
    return rotate(q, multiply(params.inverseInertia, local(q, torque)));
}

/** Free angular update shared by the contact predictor and the semi-implicit integrator. */
export function predictSpin(params: Rigid, body: IBodyView, torque: Vec3, dt: number): Vec3 {
    const q = body.pose.orientation;
    const omega = local(q, body.angularVelocity);
    const net = sub(local(q, torque), cross(omega, multiply(params.inertia, omega)));
    const alpha = rotate(q, multiply(params.inverseInertia, net));
    return add(body.angularVelocity, scale(alpha, dt));
}

/** Semi-implicit world-space step. The force excludes gravity. The torque is about the current COM. */
export function integrateBody(
    params: Rigid, body: IBodyView, force: Vec3, torque: Vec3, gravity: Vec3, dt: number,
): IBodyView {
    const velocity = add(body.velocity, scale(add(scale(force, params.inverseMass), gravity), dt));
    const position = add(body.pose.position, scale(velocity, dt));
    const q = body.pose.orientation;
    let angularVelocity = body.angularVelocity;
    let orientation = q;
    if (angularVelocity[0] !== 0 || angularVelocity[1] !== 0 || angularVelocity[2] !== 0 ||
        torque[0] !== 0 || torque[1] !== 0 || torque[2] !== 0) {
        angularVelocity = predictSpin(params, body, torque, dt);
        orientation = advanceOrientation(q, angularVelocity, dt);
    }
    if (!position.every(Number.isFinite) || !velocity.every(Number.isFinite) ||
        !angularVelocity.every(Number.isFinite) || !orientation.every(Number.isFinite)) {
        throw new ModelError("INVALID_BODY_STATE", body.id, "Non-finite body state after integration");
    }
    return { id: body.id, pose: { position, orientation }, velocity, angularVelocity };
}
