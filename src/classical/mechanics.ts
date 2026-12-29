/**
 * Pairs local supports with enabled contact surfaces and binds mass properties once per session.
 * Each substep integrates current forces, advances the snow and accounts for energy and exposed area.
 */

import { ModelError, type IModelLink, type IPhysicsModel } from "../model/contracts.js";
import type { ISupport, Mat3, Vec3 } from "../model/values.js";
import { bindContactRows, compact, pairFor, reactionAt, stabilityLimit, type Pair, type Reaction } from "./contact.js";
import type { IBodyView, IContactView, IInterfaceView, IWrench, NumericValue } from "./contracts.js";
import { add, cross, dot, integrateBody, kinetic, rigid, rotate, scale, sub, type Rigid } from "./rigid-body.js";
import type { World } from "./snapshot.js";
import { bindGravity, bindSurfaces, type Surface } from "./surfaces.js";

type Values = ReadonlyMap<string, NumericValue>;
const zero: Vec3 = [0, 0, 0];

export interface Mechanics {
    readonly bodies: readonly { readonly params: Rigid; readonly pairs: readonly Pair[] }[];
    readonly gravity: (position: Vec3) => Vec3;
    readonly surfaces: readonly Surface[];
    readonly rows: ReturnType<typeof bindContactRows>;
    readonly settlementKeys: ReadonlySet<string>;
}

export interface Host {
    /** Cached only when no host row targets a generated contact or one of its links. */
    readonly graph?: IPhysicsModel;
    readonly rows: readonly IModelLink[];
    readonly contacts: readonly IContactView[];
}

export interface Motion {
    readonly bodies: readonly IBodyView[];
    readonly reactions: readonly Reaction[];
    readonly limit: number;
    readonly elastic: number;
    readonly host: Host;
}

export interface Balance {
    externalWork: number;
    energyResidual: number;
    dissipatedEnergy: number;
}

/** Resolve physical parameters once, in the same stable order as the body's snapshot slot. */
export function bindMechanics(world: World, systemId: string): Mechanics {
    const { design } = world;
    const surfaces = bindSurfaces(world);
    const settlementKeys = new Set<string>();
    const bodies = [...world.bodies.keys()].map(id => {
        const params = rigid(design.getProperty<number>(id, "physics.RigidBody.mass")!,
            design.getProperty<Mat3>(id, "physics.RigidBody.inertiaBody")!);
        const pairs: Pair[] = [];
        if (design.getProperty(id, "physics.RigidBody.collisionEnabled")) {
            const supports = design.getProperty<readonly ISupport[]>(id, "physics.RigidBody.supports")!;
            const media = design.outgoing(id, "physics.bodyMedium");
            for (const support of supports) {
                const mediumId = support.mediumId ?? (media.length === 1 ? media[0].ofin!.id : undefined);
                if (mediumId && !world.members.has(mediumId)) {
                    throw new ModelError("INVALID_MEDIUM", id, "Support medium outside the selected system");
                }
                for (const surface of surfaces) {
                    const pair = pairFor(world, id, { ...support, mediumId }, surface);
                    pairs.push(pair);
                    if (surface.compaction) settlementKeys.add(pair.field!.key);
                }
            }
        }
        return { params, pairs };
    });
    return { bodies, gravity: bindGravity(world, systemId), surfaces, rows: bindContactRows(world), settlementKeys };
}

/** Evaluate the next forces once, at exactly the pose, velocities and field values that will be published. */
export function detect(
    mechanics: Mechanics, bodies: readonly IBodyView[], values: Values, host: Host, previous?: Motion,
): Motion {
    const reactions: Reaction[] = [];
    let limit = Infinity, elastic = 0;
    for (let i = 0; i < bodies.length; i++) {
        const body = bodies[i], { params, pairs } = mechanics.bodies[i];
        for (const pair of pairs) {
            const arm = rotate(body.pose.orientation, pair.support.centerBody);
            limit = Math.min(limit, stabilityLimit(pair, params, body, arm));
            if (host.contacts.some(c => c.active && c.bodyId === body.id && c.supportId === pair.support.id &&
                c.interfaceId === pair.surface.id)) continue;
            const reaction = reactionAt(pair, body, arm, values, previous?.reactions.find(r => r.pair === pair));
            if (!reaction) continue;
            if (pair.surface.compaction && reaction.contact.active && reactions.some(r =>
                r.contact.active && r.pair.surface.compaction && r.pair.field!.key === pair.field!.key && r.cell === reaction.cell)) {
                throw new ModelError("OVERLAPPING_CONTACTS", pair.surface.id, "Two patches write the same settlement cell");
            }
            reactions.push(reaction);
            elastic += reaction.elastic;
        }
    }
    return { bodies, reactions, limit, elastic, host };
}

/** The model supplies areas but no outline. Compare equal-area discs in the tangent plane. */
export function interfaceViews(surfaces: readonly Surface[], contacts: readonly IContactView[]): readonly IInterfaceView[] {
    const views: IInterfaceView[] = [];
    for (const { id, area, normal } of surfaces) {
        let coveredArea = 0;
        for (let i = 0; i < contacts.length; i++) {
            const c = contacts[i];
            if (!c.active || c.interfaceId !== id) continue;
            for (let j = 0; j < i; j++) {
                const other = contacts[j];
                if (!other.active || other.interfaceId !== id) continue;
                const delta = sub(c.contactPoint, other.contactPoint);
                const tangent = sub(delta, scale(normal, dot(delta, normal)));
                const radii = Math.sqrt(c.area / Math.PI) + Math.sqrt(other.area / Math.PI);
                if (Math.hypot(...tangent) < radii * (1 - 1e-12)) {
                    throw new ModelError("OVERLAPPING_CONTACTS", id, "Active contact patches overlap");
                }
            }
            coveredArea += c.area;
        }
        if (area !== undefined) views.push({ id, area, coveredArea, exposedArea: Math.max(0, area - coveredArea) });
    }
    return views;
}

/** Integrate current forces, then rebuild the reaction for the new state. Gravity work is accounted for separately. */
export function move(
    mechanics: Mechanics, current: Motion, values: Values, loads: readonly IWrench[], dt: number, balance: Balance,
): { motion: Motion; values: Values } {
    let residual = -current.elastic, loss = 0, work = 0;
    const bodies = current.bodies.map((body, index) => {
        const { params } = mechanics.bodies[index];
        const load = loads.find(w => w.bodyId === body.id);
        let force = load?.force ?? zero, torque = load?.torque ?? zero;
        for (const c of current.host.contacts) {
            if (c.bodyId !== body.id || !c.active) continue;
            const prescribed = add(scale(c.normal, c.normalForce), c.tangentialForce);
            force = add(force, prescribed);
            torque = add(torque, cross(sub(c.contactPoint, body.pose.position), prescribed));
        }
        const appliedForce = force, appliedTorque = torque;
        for (const r of current.reactions) {
            if (r.pair.bodyId !== body.id) continue;
            force = add(force, r.force);
            torque = add(torque, r.torque);
            loss += r.lossPower * dt;
        }
        const gravity = mechanics.gravity(body.pose.position);
        const next = integrateBody(params, body, force, torque, gravity, dt);
        const dx = sub(next.pose.position, body.pose.position);
        work += dot(appliedForce, dx) + dt * dot(appliedTorque, next.angularVelocity);
        residual += kinetic(params, next) - kinetic(params, body) - params.mass * dot(gravity, dx);
        return next;
    });
    const snow = compact(current.reactions, values, dt);
    const motion = detect(mechanics, bodies, snow.values, current.host, current);
    loss += snow.lost;
    balance.externalWork += work;
    balance.dissipatedEnergy += loss;
    balance.energyResidual += residual + motion.elastic + loss - work;
    if (!Number.isFinite(balance.energyResidual) || !Number.isFinite(balance.externalWork) ||
        !Number.isFinite(balance.dissipatedEnergy)) {
        throw new ModelError("INVALID_BODY_STATE", "step", "Non-finite energy balance");
    }
    return { motion, values: snow.values };
}
