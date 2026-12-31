/**
 * Limits the current sliding forces together so the pads cannot spend the same momentum twice.
 * The force at a pose is instantaneous. Its integrated impulse depends on the substep duration.
 */

import type { Vec3 } from "../model/values.js";
import type { IBodyView } from "./contracts.js";
import { add, dot, inverseInertiaWorld, predictSpin, scale, type Rigid } from "./rigid-body.js";

/** Tangential force at a support and its moment about the current centre of mass. */
export interface Drag {
    readonly contactId: string;
    readonly force: Vec3;
    readonly torque: Vec3;
}

const zero: Vec3 = [0, 0, 0];

function power(drag: Drag, v: Vec3, omega: Vec3): number {
    return dot(drag.force, v) + dot(drag.torque, omega);
}

/** Bound the joint impulse at the first stopped slip, retaining the regularized Coulomb limit. */
export function limitFriction(
    params: Rigid, body: IBodyView, force: Vec3, torque: Vec3, gravity: Vec3, dt: number, pads: readonly Drag[],
) {
    // Predict the velocity after all non-sliding loads, including normal contact moments.
    const free = add(body.velocity, scale(add(scale(force, params.inverseMass), gravity), dt));
    const spin = predictSpin(params, body, torque, dt);
    let drag = zero, moment = zero;
    for (const pad of pads) {
        if (power(pad, free, spin) >= 0) continue;
        drag = add(drag, pad.force);
        moment = add(moment, pad.torque);
    }

    // For one pad this is mEff * slip speed. On a shared body each pad sees the change
    // from the sum of all impulses, including the full rotational response.
    const dv = scale(drag, dt * params.inverseMass);
    const dw = scale(inverseInertiaWorld(params, body.pose.orientation, moment), dt);
    let fraction = 1;
    for (const pad of pads) {
        const remaining = -power(pad, free, spin);
        const change = power(pad, dv, dw);
        if (remaining > 0 && change > remaining) fraction = Math.min(fraction, remaining / change);
    }

    // Midpoint work of the accepted wrench includes the kinetic effect of the impulse itself.
    const sumV = add(add(body.velocity, free), scale(dv, fraction));
    const sumW = add(add(body.angularVelocity, spin), scale(dw, fraction));
    // Each receiving pair gets only the work of its own accepted impulse.
    const lost = new Map<string, number>();
    for (const pad of pads) {
        if (power(pad, free, spin) >= 0) continue;
        const joules = -0.5 * dt * fraction * power(pad, sumV, sumW);
        if (joules > 0) lost.set(pad.contactId, joules);
    }
    return { force: add(force, scale(drag, fraction)), torque: add(torque, scale(moment, fraction)), lost };
}
