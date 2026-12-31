/**
 * Evaluates the reaction of a point or spherical support against a plane at the current pose.
 * It derives contact OLINK rows and advances irreversible settlement in the owning medium's field.
 */

import { ModelError, type IModelLink, type IPhysicsModel } from "../model/contracts.js";
import type { ISupport, Vec3 } from "../model/values.js";
import type { IBodyView, IContactView } from "./contracts.js";
import type { BoundField, FieldBindings } from "./fields.js";
import { bindFootprint, combineLoads, type Footprint } from "./footprint.js";
import { add, cross, dot, effectiveMass, rotate, scale, sub, type Rigid } from "./rigid-body.js";
import { depthAt } from "./sampling.js";
import { rampLimit } from "./settlement.js";
import type { World } from "./snapshot.js";
import type { FieldValues as Values, PrivateGrids } from "./storage.js";
import { fieldFrame, settlementTarget, type Plane, type Surface } from "./surfaces.js";

const zero: Vec3 = [0, 0, 0];

/** Fixed support/plane pairing. The identity belongs to the support, independent of the sampling grid. */
export interface Pair {
    readonly bodyId: string;
    readonly support: ISupport;
    readonly surface: Surface;
    readonly field?: BoundField;
    readonly frame?: ReturnType<typeof fieldFrame>;
    readonly footprint?: ReturnType<typeof bindFootprint>;
    readonly patch: string;
    readonly contactId: (occurrence: number, hostIds?: ReadonlySet<string>, retired?: ReadonlySet<string>) => string;
}

export interface Reaction {
    readonly pair: Pair;
    readonly contact: IContactView;
    readonly force: Vec3;
    readonly torque: Vec3;
    readonly projection: Vec3;
    readonly depth: number;
    readonly elastic: number;
    readonly lossPower: number;
    readonly gradientLength: number;
}

export function pairFor(world: World, bodyId: string, support: ISupport, surface: Surface): Pair {
    const field = surface.settlementId ? world.fields.get(surface.settlementId) : undefined;
    const frame = field?.sampling.kind === "regularGrid" ? fieldFrame(world, field.id) : undefined;
    if (surface.compaction && (!field || field.producerId !== surface.targetId)) {
        throw new ModelError("INVALID_SETTLEMENT", surface.id, "The compacting medium must own its settlement field");
    }
    const patch = JSON.stringify([bodyId, support.id]);
    // Reserve the whole family together. A host row can predate the first touch.
    const suffixes = ["", "/target", ...surface.transferIds.map(id => "/transfer/" + id)];
    if (support.mediumId) suffixes.push("/body");
    if (field && (surface.compaction || frame)) suffixes.push("/settlement");
    function contactId(occurrence: number, hostIds?: ReadonlySet<string>, retired?: ReadonlySet<string>): string {
        const base = "contact:" + JSON.stringify([bodyId, support.id, surface.id, patch]) +
            (occurrence === 1 ? "" : "@" + occurrence);
        const taken = (id: string) => hostIds?.has(id) || retired?.has(id) ||
            world.design.resolve(id) || world.design.resource(id);
        let id = base;
        for (let i = 1; suffixes.some(s => taken(id + s)); ++i) id = base + "#" + i;
        return id;
    }
    const footprint = surface.compaction && field?.sampling.kind === "regularGrid"
        ? bindFootprint(field.sampling, support.patchArea) : undefined;
    return { bodyId, support, surface, field, frame, footprint, patch, contactId };
}

function settlement(
    pair: Pick<Pair, "field" | "frame">, values: Values, point: Vec3, airborne = false, slope?: [number, number, number],
) {
    const field = pair.field;
    if (!field) return 0;
    const value = values.get(field.key)!;
    if (field.sampling.kind === "uniform") return value as number;
    return depthAt(field.id, field.sampling, value as readonly number[], pair.frame!.local(point), airborne, slope);
}

/** Check the actual projected motion, including translation and rotation of an offset support. */
export function travelLimit(
    pair: Pair, before: IBodyView, after: IBodyView, values: Values, dt: number, mass: number,
): number {
    const { field, frame, surface, support } = pair;
    if (!frame || field?.sampling.kind !== "regularGrid") return Infinity;
    if (before.pose.orientation === after.pose.orientation) {
        // A translation parallel to the plane normal cannot change the projected point.
        const [x, y, z] = sub(after.pose.position, before.pose.position);
        const n = surface.normal;
        if (x * n[1] === y * n[0] && y * n[2] === z * n[1] && z * n[0] === x * n[2]) return Infinity;
    }
    const start = add(before.pose.position, rotate(before.pose.orientation, support.centerBody));
    const end = add(after.pose.position, rotate(after.pose.orientation, support.centerBody));
    const normal = surface.normal, radius = support.radius ?? 0;
    const h0 = dot(normal, sub(start, surface.point)), h1 = dot(normal, sub(end, surface.point));
    if (h0 >= radius && h1 >= radius) return Infinity;
    const from = sub(start, scale(normal, h0)), to = sub(end, scale(normal, h1));
    if (from[0] === to[0] && from[1] === to[1] && from[2] === to[2]) return Infinity;
    return rampLimit(field.sampling, values.get(field.key) as readonly number[], frame.local(from), frame.local(to),
        h0 - radius, h1 - radius, dt, Math.sqrt(mass / surface.penalty.stiffness));
}

/** The radius correction is parallel to n and has no effect on the normal effective mass. */
export function stabilityLimit(pair: Pair, rigid: Rigid, body: IBodyView, arm: Vec3, slope?: Reaction): number {
    const mass = slope ? effectiveMass(rigid, body, arm, slope.contact.normal) / slope.gradientLength ** 2 :
        effectiveMass(rigid, body, arm, pair.surface.normal);
    const { stiffness, damping } = pair.surface.penalty;
    return Math.min(0.1 * Math.sqrt(mass / stiffness), damping > 0 ? 0.2 * mass / damping : Infinity);
}

/** Evaluate one penalty law at the current pose and velocity, including the contact moment. */
export function reactionAt(
    pair: Pair, body: IBodyView, offset: Vec3, values: Values, previous: Reaction | undefined, occurrence: number,
    hostIds?: ReadonlySet<string>, retired?: ReadonlySet<string>,
): Reaction | undefined {
    const { surface, support, bodyId } = pair;
    const { normal: axis, penalty } = surface;
    const centre = add(body.pose.position, offset);
    const distance = dot(axis, sub(centre, surface.point));
    const clear = distance - (support.radius ?? 0);
    if (!Number.isFinite(clear)) throw new ModelError("INVALID_BODY_STATE", bodyId, "Non-finite contact gap");
    const grid = pair.field?.sampling;
    if (clear > 0) return undefined;
    const projection = sub(centre, scale(axis, distance));
    const slope: [number, number, number] | undefined = grid?.kind === "regularGrid" ? [0, 0, 0] : undefined;
    const depth = settlement(pair, values, projection, false, slope);
    const gap = clear + depth;
    if (gap > 0) return undefined;
    let normal = axis, gradientLength = 1;
    let contactPoint = sub(projection, scale(axis, depth));
    // The spring potential is k/2 times the squared gap. Its gradient includes the
    // tangential variation of depth in world space, even with no normal motion.
    if (slope && (slope[0] || slope[1] || slope[2])) {
        const world = pair.frame!.vector(slope);
        const gradient = add(axis, sub(world, scale(axis, dot(world, axis))));
        gradientLength = Math.hypot(...gradient);
        normal = scale(gradient, 1 / gradientLength);
        // Keep the normal line of action through the support centre. Project onto
        // the local tangent plane so rotation does the same work as the gap change.
        contactPoint = sub(centre, scale(normal, (distance + depth) / gradientLength));
    }
    const arm = sub(contactPoint, body.pose.position);
    const velocity = add(body.velocity, cross(body.angularVelocity, arm));
    const vn = dot(velocity, normal);
    if (gap === 0 && vn >= 0) return undefined;

    const compression = Math.max(0, -gap);
    const spring = penalty.stiffness * compression;
    const gapRate = vn * gradientLength;
    const reaction = Math.max(0, spring - penalty.damping * gapRate);
    const normalForce = gradientLength * reaction;
    const tangent = sub(velocity, scale(normal, vn));
    const speed = Math.hypot(...tangent);
    const tangentialForce = normalForce && speed && penalty.friction
        ? scale(tangent, -penalty.friction * normalForce / Math.max(speed, penalty.velocityEpsilon)) : zero;
    const force = add(scale(normal, normalForce), tangentialForce);
    const id = previous?.contact.id ?? pair.contactId(occurrence, hostIds, retired);
    const contact: IContactView = {
        id, bodyId, supportId: support.id, interfaceId: surface.id, patchId: pair.patch,
        gap, contactPoint, normal, area: support.patchArea, pressure: normalForce / support.patchArea,
        normalForce, tangentialForce,
    };
    if (!Number.isFinite(gap) || !Number.isFinite(normalForce) || !Number.isFinite(contact.pressure) ||
        !contactPoint.every(Number.isFinite) || !tangentialForce.every(Number.isFinite)) {
        throw new ModelError("INVALID_BODY_STATE", bodyId, "Non-finite contact state");
    }
    return {
        pair, contact, force, torque: cross(arm, force), projection, depth, elastic: 0.5 * spring * compression,
        gradientLength, lossPower: Math.max(0, (spring - reaction) * gapRate),
    };
}

/** A prescribed force still loads the snow. Project its point onto the same plane as automatic contacts. */
export interface PrescribedPatch {
    readonly contact: IContactView;
    readonly field: BoundField;
    readonly compaction: NonNullable<Surface["compaction"]>;
    readonly footprint?: Footprint;
    readonly pressureKey?: string;
}

export function prescribedPatches(
    world: World, planes: readonly Plane[], graph: IPhysicsModel, contacts: readonly IContactView[],
    bindings: FieldBindings, values: Values,
): PrescribedPatch[] {
    const patches: PrescribedPatch[] = [];
    for (const contact of contacts) {
        const targetId = graph.outgoing(contact.id, "physics.contactTargetMedium")[0].ofin!.id;
        const { compaction, settlementId } = settlementTarget(world, contact.interfaceId, targetId);
        if (!compaction) continue;
        const field = world.fields.get(settlementId!)!;
        const plane = planes.find(p => p.id === contact.interfaceId);
        if (!plane || field.producerId !== targetId) {
            throw new ModelError("INVALID_SETTLEMENT", contact.id, "Expected a plane and a locally owned settlement field");
        }
        const frame = field.sampling.kind === "regularGrid" ? fieldFrame(world, field.id) : undefined;
        const height = dot(plane.normal, sub(contact.contactPoint, plane.point));
        const projection = sub(contact.contactPoint, scale(plane.normal, height));
        settlement({ field, frame }, values, projection);
        if (!frame && patches.some(p => p.field.key === field.key)) {
            throw new ModelError("OVERLAPPING_CONTACTS", plane.id, "Two patches cannot share a uniform settlement value");
        }
        const footprint = field.sampling.kind === "regularGrid" ?
            bindFootprint(field.sampling, contact.area)(frame!.local(projection)) : undefined;
        const pressure = bindings.roles.get(contact.id)?.get("pressure");
        patches.push({ contact, field, compaction, footprint, pressureKey: pressure && bindings.fields.get(pressure)!.key });
    }
    return patches;
}

interface GridLoad {
    readonly key: string;
    readonly footprint: Footprint;
    readonly displacement: number;
    readonly compaction: PrescribedPatch["compaction"];
}

/** Advance each active snow cell at most once. Never modify a buffer already published. */
export function compact(
    reactions: readonly Reaction[], values: Values, dt: number, prescribed: readonly PrescribedPatch[], grids?: PrivateGrids,
): { values: Values; lost: number } {
    let next: Values | undefined;
    // Track canonical keys, since a private grid can be updated in place and aliases share it.
    // A single compacting field needs no allocation for the affected keys.
    let firstKey: string | undefined, otherKeys: Set<string> | undefined;
    let lost = 0, firstLoad: GridLoad | undefined;
    let grouped: Map<string, GridLoad[]> | undefined;
    function apply(
        key: string, compaction: PrescribedPatch["compaction"], pressure: number, gap: number,
        source: Reaction | PrescribedPatch,
    ) {
        if (pressure <= compaction.yieldPressure || gap >= 0) return;
        const rate = Math.min(compaction.maxSettlementRate,
            (pressure - compaction.yieldPressure) / compaction.plasticViscosity);
        const displacement = Math.min(-gap, rate * dt);
        if (!displacement) return;
        const before = values.get(key)!;
        if (typeof before === "number") {
            const after = Math.min(compaction.maxSettlement, before + displacement);
            if (after <= before) return;
            (next ??= values.fork()).set(key, after);
        } else {
            const patch = "pair" in source ?
                source.pair.footprint!(source.pair.frame!.local(source.projection)) : source.footprint!;
            const load = { key, footprint: patch, displacement, compaction };
            if (!firstLoad) firstLoad = load;
            else {
                grouped ??= new Map([[firstLoad.key, [firstLoad]]]);
                const list = grouped.get(key);
                if (list) list.push(load);
                else grouped.set(key, [load]);
            }
        }
        firstKey ??= key;
        if (key !== firstKey) (otherKeys ??= new Set()).add(key);
    }
    for (const reaction of reactions) {
        const { pair, contact } = reaction;
        if (pair.surface.compaction) {
            apply(pair.field!.key, pair.surface.compaction, contact.pressure, contact.gap, reaction);
        }
    }
    for (const patch of prescribed) {
        const { contact, field, compaction, pressureKey } = patch;
        const pressure = pressureKey ? values.get(pressureKey) as number : contact.pressure;
        apply(field.key, compaction, pressure, contact.gap, patch);
    }
    function write({ key, compaction, footprint: patch, displacement }: GridLoad) {
        // Stop once the entire footprint is saturated, including on a retained grid.
        const samples = values.get(key) as readonly number[];
        for (let i = 0; i < patch.cells.length; i++) {
            if (samples[patch.cells[i]] >= compaction.maxSettlement) continue;
            (next ??= values.fork()).compact(key, patch, displacement, compaction.maxSettlement, grids!);
            break;
        }
    }
    if (grouped) {
        for (const group of grouped.values()) {
            const footprint = combineLoads(group, group[0].compaction.maxSettlementRate * dt);
            if (footprint) write({ ...group[0], footprint, displacement: 1 });
            else for (const load of group) write(load);
        }
    } else if (firstLoad) write(firstLoad);
    if (!next) return { values, lost: 0 };
    // A prescribed reaction is external work. Only solver-owned springs carry elastic energy.
    // Every spring reading the changed field can lose energy at fixed pose.
    // All cell writes must be complete before sampling, since two neighbours can share a stencil.
    for (const { pair, contact, projection, depth } of reactions) {
        if (!pair.field || (pair.field.key !== firstKey && !otherKeys?.has(pair.field.key))) continue;
        const delta = settlement(pair, next, projection) - depth;
        const ds = Math.max(0, Math.min(-contact.gap, delta));
        lost += pair.surface.penalty.stiffness * ds * (-contact.gap - 0.5 * ds);
    }
    return { values: next, lost };
}

/** Pre-resolve native field keys, including qualified ATT names introduced by extensions. */
export function bindContactRows(world: World): (reactions: readonly Reaction[]) => IModelLink[] {
    const key = (name: string) => world.design.sessionKey("physics.contact", name);
    const support = key("supportId"), patch = key("patchId"), gap = key("gap");
    const point = key("contactPoint"), normal = key("normal"), area = key("area"), pressure = key("pressure");
    const force = key("normalForce"), friction = key("tangentialForce");
    const role = world.design.sessionKey("physics.contactField", "role");
    return reactions => {
        const rows: IModelLink[] = [];
        for (const { contact: c, pair } of reactions) {
            const { id } = c;
            rows.push({
                id, definition: "physics.contact", ini: c.bodyId, fin: c.interfaceId,
                values: {
                    [support]: c.supportId, [patch]: c.patchId, [gap]: c.gap,
                    [point]: c.contactPoint, [normal]: c.normal, [area]: c.area, [pressure]: c.pressure,
                    [force]: c.normalForce, [friction]: c.tangentialForce,
                },
            }, { id: id + "/target", definition: "physics.contactTargetMedium", ini: id, fin: pair.surface.targetId });
            if (pair.support.mediumId) {
                rows.push({ id: id + "/body", definition: "physics.contactBodyMedium", ini: id, fin: pair.support.mediumId });
            }
            for (const transfer of pair.surface.transferIds) {
                rows.push({ id: id + "/transfer/" + transfer, definition: "physics.transferOnContact", ini: transfer, fin: id });
            }
            if (pair.field && (pair.surface.compaction || pair.frame)) {
                rows.push({ id: id + "/settlement", definition: "physics.contactField", ini: id, fin: pair.field.id,
                    values: { [role]: "settlement" } });
            }
        }
        return rows;
    };
}
