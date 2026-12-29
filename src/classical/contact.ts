/**
 * Evaluates the reaction of a point or spherical support against a plane at the current pose.
 * It derives contact LINK rows and advances irreversible settlement in the owning medium's field.
 */

import { ModelError, type IModelLink } from "../model/contracts.js";
import { sessionKey } from "../model/model.js";
import type { ISupport, Vec3 } from "../model/values.js";
import type { IBodyView, IContactView, NumericValue } from "./contracts.js";
import type { BoundField } from "./fields.js";
import { add, cross, dot, effectiveMass, scale, sub, type Rigid } from "./rigid-body.js";
import { sampleField } from "./sampling.js";
import type { World } from "./snapshot.js";
import { fieldCoordinates, type Surface } from "./surfaces.js";

type Values = ReadonlyMap<string, NumericValue>;
const zero: Vec3 = [0, 0, 0];

/** Fixed support/plane pairing. A regular settlement grid owns one state per cell. */
export interface Pair {
    readonly bodyId: string;
    readonly support: ISupport;
    readonly surface: Surface;
    readonly field?: BoundField;
    readonly local?: (position: Vec3) => Vec3;
    readonly patch: string;
}

export interface Reaction {
    readonly pair: Pair;
    readonly contact: IContactView;
    readonly force: Vec3;
    readonly torque: Vec3;
    readonly cell: number;
    readonly projection: Vec3;
    readonly depth: number;
    readonly elastic: number;
    readonly lossPower: number;
}

export function pairFor(world: World, bodyId: string, support: ISupport, surface: Surface): Pair {
    const field = surface.settlementId ? world.fields.get(surface.settlementId) : undefined;
    const local = field?.sampling.kind === "regularGrid" ? fieldCoordinates(world, field.id) : undefined;
    if (surface.compaction && (!field || field.producerId !== surface.targetId)) {
        throw new ModelError("INVALID_SETTLEMENT", surface.id, "The compacting medium must own its settlement field");
    }
    const patch = JSON.stringify([bodyId, support.id]);
    return { bodyId, support, surface, field, local, patch };
}

function settlement(pair: Pair, values: Values, point: Vec3) {
    const field = pair.field;
    if (!field) return { cell: 0, depth: 0 };
    const value = values.get(field.key)!;
    if (field.sampling.kind === "uniform") return { cell: 0, depth: value as number };
    const { counts, origin, spacing } = field.sampling;
    const local = pair.local!(point).slice(0, counts.length);
    // Geometry samples the declared interpolation. The closest grid point owns the irreversible increment.
    const depth = sampleField(field, value, local) as number;
    let cell = 0;
    for (let i = 0; i < counts.length; i++) {
        cell = cell * counts[i] + Math.round((local[i] - origin[i]) / spacing[i]);
    }
    return { cell, depth };
}

/** The radius correction is parallel to n and has no effect on the normal effective mass. */
export function stabilityLimit(pair: Pair, rigid: Rigid, body: IBodyView, arm: Vec3): number {
    const mass = effectiveMass(rigid, body, arm, pair.surface.normal);
    const { stiffness, damping } = pair.surface.penalty;
    return Math.min(0.1 * Math.sqrt(mass / stiffness), damping > 0 ? 0.2 * mass / damping : Infinity);
}

/** Evaluate one penalty law at the current pose and velocity, including the contact moment. */
export function reactionAt(
    pair: Pair, body: IBodyView, offset: Vec3, values: Values, previous?: Reaction,
): Reaction | undefined {
    const { surface, support, bodyId } = pair;
    const { normal, penalty } = surface;
    const centre = add(body.pose.position, offset);
    const distance = dot(normal, sub(centre, surface.point));
    const clear = distance - (support.radius ?? 0);
    if (!Number.isFinite(clear)) throw new ModelError("INVALID_BODY_STATE", bodyId, "Non-finite contact gap");
    if (clear > 0 && !previous) return undefined;
    const projection = sub(centre, scale(normal, distance));
    const { cell, depth } = clear > 0 && pair.local && previous
        ? { cell: previous.cell, depth: (values.get(pair.field!.key) as readonly number[])[previous.cell] }
        : settlement(pair, values, projection);
    const gap = clear + depth;
    const contactPoint = sub(projection, scale(normal, depth));
    const arm = sub(contactPoint, body.pose.position);
    const velocity = add(body.velocity, cross(body.angularVelocity, arm));
    const vn = dot(velocity, normal);
    const active = gap < 0 || (gap === 0 && vn < 0);
    if (!active && !previous) return undefined;

    const compression = Math.max(0, -gap);
    const spring = penalty.stiffness * compression;
    const normalForce = active ? Math.max(0, spring - penalty.damping * vn) : 0;
    const tangent = sub(velocity, scale(normal, vn));
    const speed = Math.hypot(...tangent);
    const tangentialForce = normalForce && speed && penalty.friction
        ? scale(tangent, -penalty.friction * normalForce / Math.max(speed, penalty.velocityEpsilon)) : zero;
    const force = add(scale(normal, normalForce), tangentialForce);
    const patchId = !active && previous ? previous.contact.patchId :
        pair.local ? JSON.stringify([pair.field!.id, cell]) : pair.patch;
    const id = previous?.contact.patchId === patchId ? previous.contact.id :
        "contact:" + JSON.stringify([bodyId, support.id, surface.id, patchId]);
    const contact: IContactView = {
        id, bodyId, supportId: support.id, interfaceId: surface.id, patchId, active,
        gap, contactPoint, normal, area: support.patchArea, pressure: normalForce / support.patchArea,
        normalForce, tangentialForce,
    };
    return {
        pair, contact, force, torque: cross(arm, force), cell, projection, depth, elastic: 0.5 * spring * compression,
        lossPower: Math.max(0, (spring - normalForce) * vn - dot(tangentialForce, tangent)),
    };
}

/** Advance each active snow cell at most once. Never modify a buffer already published. */
export function compact(
    reactions: readonly Reaction[], values: Values, dt: number,
): { values: Values; lost: number } {
    let next: Map<string, NumericValue> | undefined;
    let lost = 0;
    for (const { pair, contact, cell } of reactions) {
        const { compaction } = pair.surface;
        if (!contact.active || !compaction || contact.pressure <= compaction.yieldPressure) continue;
        const key = pair.field!.key;
        const before = values.get(key)!;
        const depth = typeof before === "number" ? before : before[cell];
        const rate = Math.min(compaction.maxSettlementRate,
            (contact.pressure - compaction.yieldPressure) / compaction.plasticViscosity);
        const after = Math.min(compaction.maxSettlement, depth + Math.min(-contact.gap, rate * dt));
        if (after <= depth) continue;
        next ??= new Map(values);
        if (typeof before === "number") next.set(key, after);
        else {
            const buffer = next.get(key) === before ? [...before] : next.get(key) as number[];
            buffer[cell] = after;
            next.set(key, buffer);
        }
    }
    if (!next) return { values, lost: 0 };
    // At a fixed pose, the elastic loss depends on the interpolated change seen by the support.
    // All cell writes must be complete before sampling, since two neighbours can share a stencil.
    for (const { pair, contact, projection, depth } of reactions) {
        if (!contact.active || !pair.surface.compaction) continue;
        const delta = settlement(pair, next, projection).depth - depth;
        const ds = Math.max(0, Math.min(-contact.gap, delta));
        lost += pair.surface.penalty.stiffness * ds * (-contact.gap - 0.5 * ds);
    }
    return { values: next, lost };
}

/** Pre-resolve native field keys, including qualified ATT names introduced by extensions. */
export function bindContactRows(world: World): (reactions: readonly Reaction[]) => IModelLink[] {
    const key = (name: string) => sessionKey(world.design, "physics.contact", name);
    const support = key("supportId"), patch = key("patchId"), active = key("active"), gap = key("gap");
    const point = key("contactPoint"), normal = key("normal"), area = key("area"), pressure = key("pressure");
    const force = key("normalForce"), friction = key("tangentialForce");
    const role = sessionKey(world.design, "physics.contactField", "role");
    return reactions => {
        const rows: IModelLink[] = [];
        for (const { contact: c, pair } of reactions) {
            const { id } = c;
            rows.push({
                id, definition: "physics.contact", ini: c.bodyId, fin: c.interfaceId,
                values: {
                    [support]: c.supportId, [patch]: c.patchId, [active]: c.active, [gap]: c.gap,
                    [point]: c.contactPoint, [normal]: c.normal, [area]: c.area, [pressure]: c.pressure,
                    [force]: c.normalForce, [friction]: c.tangentialForce,
                },
            }, { id: id + "/target", definition: "physics.contactTargetMedium", ini: id, fin: pair.surface.targetId });
            if (pair.support.mediumId) {
                rows.push({ id: id + "/body", definition: "physics.contactBodyMedium", ini: id, fin: pair.support.mediumId });
            }
            if (!c.active) continue;
            for (const transfer of pair.surface.transferIds) {
                rows.push({ id: id + "/transfer/" + transfer, definition: "physics.transferOnContact", ini: transfer, fin: id });
            }
            if (pair.field && (pair.surface.compaction || pair.local)) {
                rows.push({ id: id + "/settlement", definition: "physics.contactField", ini: id, fin: pair.field.id,
                    values: { [role]: "settlement" } });
            }
        }
        return rows;
    };
}
