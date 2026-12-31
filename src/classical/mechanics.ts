/**
 * Pairs local supports with enabled contact surfaces and binds mass properties once per session.
 * Each substep integrates current forces, advances the snow and accounts for energy and exposed area.
 */

import { ModelError, type IModelLink, type ISessionGraph } from "../model/contracts.js";
import type { ISupport, Mat3, Vec3 } from "../model/values.js";
import {
    bindContactRows, compact, pairFor, reactionAt, stabilityLimit, travelLimit, type Pair, type PrescribedPatch, type Reaction,
} from "./contact.js";
import type { IBodyView, IContactView, IInterfaceView, IStepBalance, IWrench } from "./contracts.js";
import { bindTransfers, type Network } from "./transfers.js";
import { limitFriction, type Drag } from "./friction.js";
import { add, cross, dot, integrateBody, kinetic, rigid, rotate, scale, sub, type Rigid } from "./rigid-body.js";
import type { World } from "./snapshot.js";
import type { FieldValues as Values, PrivateGrids } from "./storage.js";
import { bindGravity, bindPlanes, bindSurfaces, type Plane } from "./surfaces.js";

const zero: Vec3 = [0, 0, 0];

// Only these physical roles belong to the contact. An application can reuse its
// own probe names. Reserve an auxiliary ID only if another LINK can name it.
const contactRoles = new Set([
    "physics.contactBodyMedium", "physics.contactTargetMedium", "physics.contactField", "physics.transferOnContact",
]);

// Keep only IDs, never old OLINKs. Log the removals of the current request
// so a retry can undo just its own changes without copying the session history.
class RetiredContacts {
    readonly #ids = new Set<string>();
    readonly #pending: string[] = [];
    readonly #addressable = new Map<string, boolean>();
    readonly #hasAutomaticTargets: boolean;

    constructor(private readonly design: ISessionGraph) {
        this.#hasAutomaticTargets = [...contactRoles].some(role => this.isAddressableAuxiliary(role));
    }

    // Both the contact role and the ability to be an endpoint can be inherited.
    // Cache the decision per declaration, independently of contact occurrences.
    isAddressableAuxiliary(definition: string): boolean {
        const cached = this.#addressable.get(definition);
        if (cached !== undefined) return cached;
        const type = this.design.definition(definition);
        if (!type) return false;
        let auxiliary = false, addressable = false;
        const hierarchy = new Set([type]);
        for (const role of hierarchy) {
            for (const base of role.extends ?? []) hierarchy.add(base);
            if (contactRoles.has(role.id)) auxiliary = true;
            if (role.nsc().length || role.psc().length) addressable = true;
        }
        this.#addressable.set(definition, auxiliary && addressable);
        return auxiliary && addressable;
    }

    get ids(): ReadonlySet<string> { return this.#ids; }
    get checkpoint(): number { return this.#pending.length; }

    // Retire prescribed IDs before the solver can resume on the same pair.
    replaceHost(previous: Host, host: Host): void {
        for (const old of previous.contacts) {
            if (!host.ids?.has(old.id)) {
                this.#retire(old.id);
            } else if (!host.contacts.some(c => c.id === old.id && c.bodyId === old.bodyId &&
                c.supportId === old.supportId && c.interfaceId === old.interfaceId && c.patchId === old.patchId)) {
                throw new ModelError("DUPLICATE_ID", old.id, "A new contact needs a new identity");
            }
        }
        // A controller and an observer can contribute in the same substep. A reference
        // read from the previous view must never be redirected to a different contact.
        for (const old of previous.rows) {
            if (!this.isAddressableAuxiliary(old.definition)) continue;
            if (!host.ids?.has(old.id)) {
                this.#retire(old.id);
            } else if (!host.rows.some(row => row.id === old.id && row.definition === old.definition &&
                row.ini === old.ini && row.fin === old.fin)) {
                throw new ModelError("DUPLICATE_ID", old.id, "A new contact relation needs a new identity");
            }
        }
    }

    endAutomatic(last: Reaction, rows: Mechanics["rows"]): void {
        this.#retire(last.contact.id);
        if (!this.#hasAutomaticTargets) return;
        for (const row of rows([last])) {
            if (this.isAddressableAuxiliary(row.definition)) this.#retire(row.id);
        }
    }

    #retire(id: string): void {
        if (this.#ids.has(id)) return;
        this.#ids.add(id);
        this.#pending.push(id);
    }

    rollback(checkpoint = 0): void {
        while (this.#pending.length > checkpoint) this.#ids.delete(this.#pending.pop()!);
    }

    commit(): void { this.#pending.length = 0; }
    reset(): void { this.#ids.clear(); this.commit(); }
}

export interface Mechanics {
    readonly retired: RetiredContacts;
    readonly network: Network;
    readonly bodies: readonly { readonly params: Rigid; readonly pairs: readonly Pair[]; readonly ramps: readonly Pair[] }[];
    readonly gravity: (position: Vec3) => Vec3;
    readonly planes: readonly Plane[];
    readonly rows: ReturnType<typeof bindContactRows>;
}

export interface Host {
    /** Cached only when no host row targets a generated contact or one of its links. */
    readonly graph?: ISessionGraph;
    readonly rows: readonly IModelLink[];
    /** Existing host identities to avoid when a new automatic contact is allocated. */
    readonly ids?: ReadonlySet<string>;
    readonly contacts: readonly IContactView[];
    readonly patches: readonly PrescribedPatch[];
    /** Solver endpoints that were present when the host rows were accepted. */
    readonly references?: ReadonlySet<string>;
}

export interface Motion {
    readonly bodies: readonly IBodyView[];
    readonly reactions: readonly Reaction[];
    /** Last occurrence per pair. Shared until a new contact starts, local to the candidate on retry. */
    readonly occurrences?: ReadonlyMap<Pair, number>;
    readonly limit: number;
    /** Bound from the support pairs, before a local slope tightens an automatic reaction. */
    readonly pairLimit: number;
    readonly elastic: number;
    readonly host: Host;
}

export type Balance = { -readonly [K in keyof IStepBalance]: number };

/** Resolve physical parameters once, in the same stable order as the body's snapshot slot. */
export function bindMechanics(world: World, systemId: string): Mechanics {
    const { design } = world;
    const planes = bindPlanes(world);
    const surfaces = bindSurfaces(world, planes);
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
                }
            }
        }
        const ramps = pairs.filter(({ field }) => field?.sampling.kind === "regularGrid" &&
            field.sampling.counts.some(n => n > 1));
        return { params, pairs, ramps };
    });
    return { bodies, gravity: bindGravity(world, systemId), planes, rows: bindContactRows(world),
        network: bindTransfers(world), retired: new RetiredContacts(design) };
}

function prescribed(host: Host, pair: Pair): boolean {
    return host.contacts.some(c => c.bodyId === pair.bodyId && c.supportId === pair.support.id &&
        c.interfaceId === pair.surface.id);
}

/** Evaluate the next forces once, at exactly the pose, velocities and field values that will be published. */
export function detect(
    mechanics: Mechanics, bodies: readonly IBodyView[], values: Values, host: Host, previous?: Motion,
): Motion {
    const reactions: Reaction[] = [];
    let started: Map<Pair, number> | undefined;
    const { retired } = mechanics;
    if (previous && previous.host !== host) retired.replaceHost(previous.host, host);
    // Both lists follow the compiled body / support / plane order. A takeover
    // consumes the old reaction as well, so the next support keeps its identity.
    let prior = 0;
    let pairLimit = Infinity, slopeLimit = Infinity, elastic = 0;
    for (let i = 0; i < bodies.length; i++) {
        const body = bodies[i], { params, pairs } = mechanics.bodies[i];
        for (const pair of pairs) {
            const arm = rotate(body.pose.orientation, pair.support.centerBody);
            pairLimit = Math.min(pairLimit, stabilityLimit(pair, params, body, arm));
            const last = previous?.reactions[prior]?.pair === pair ? previous.reactions[prior++] : undefined;
            const occurrence = last ? 0 : (previous?.occurrences?.get(pair) ?? 0) + 1;
            const reaction = prescribed(host, pair) ? undefined :
                reactionAt(pair, body, arm, values, last, occurrence, host.ids, previous && retired.ids);
            if (!reaction) {
                if (last) retired.endAutomatic(last, mechanics.rows);
                continue;
            }
            if (!last) (started ??= new Map(previous?.occurrences)).set(pair, occurrence);
            if (reaction.gradientLength !== 1) {
                slopeLimit = Math.min(slopeLimit, stabilityLimit(pair, params, body, arm, reaction));
            }
            if (pair.surface.compaction && pair.field!.sampling.kind === "uniform" && (
                host.patches.some(p => p.field.key === pair.field!.key) ||
                reactions.some(r => r.pair.surface.compaction &&
                    r.pair.field!.key === pair.field!.key))) {
                throw new ModelError("OVERLAPPING_CONTACTS", pair.surface.id, "Two patches cannot share a uniform settlement value");
            }
            reactions.push(reaction);
            elastic += reaction.elastic;
        }
    }
    return {
        bodies, reactions, occurrences: started ?? previous?.occurrences,
        limit: Math.min(pairLimit, slopeLimit), pairLimit, elastic, host,
    };
}

/** The model supplies areas but no outline. Compare equal-area discs in the tangent plane. */
export function interfaceViews(surfaces: readonly Plane[], contacts: readonly IContactView[]): readonly IInterfaceView[] {
    const views: IInterfaceView[] = [];
    for (const { id, area, normal } of surfaces) {
        let coveredArea = 0;
        for (let i = 0; i < contacts.length; i++) {
            const c = contacts[i];
            if (c.interfaceId !== id) continue;
            for (let j = 0; j < i; j++) {
                const other = contacts[j];
                if (other.interfaceId !== id) continue;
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
    grids?: PrivateGrids, handover?: number,
): { motion: Motion; values: Values; slidingLoss?: ReadonlyMap<string, number> } | { retry: number } {
    let residual = -current.elastic, loss = 0, work = 0, limit = Infinity;
    let slidingLoss: Map<string, number> | undefined;
    const bodies = current.bodies.map((body, index) => {
        const { params, ramps } = mechanics.bodies[index];
        const load = loads.find(w => w.bodyId === body.id);
        let force = load?.force ?? zero, torque = load?.torque ?? zero;
        for (const c of current.host.contacts) {
            if (c.bodyId !== body.id) continue;
            const prescribed = add(scale(c.normal, c.normalForce), c.tangentialForce);
            force = add(force, prescribed);
            torque = add(torque, cross(sub(c.contactPoint, body.pose.position), prescribed));
        }
        const appliedForce = force, appliedTorque = torque;
        let sliding: Drag[] | undefined;
        for (const r of current.reactions) {
            if (r.pair.bodyId !== body.id) continue;
            const drag = r.contact.tangentialForce;
            if (drag[0] !== 0 || drag[1] !== 0 || drag[2] !== 0) {
                const arm = sub(r.contact.contactPoint, body.pose.position);
                const normal = scale(r.contact.normal, r.contact.normalForce);
                force = add(force, normal);
                torque = add(torque, cross(arm, normal));
                (sliding ??= []).push({ contactId: r.contact.id, force: drag, torque: cross(arm, drag) });
            } else {
                force = add(force, r.force);
                torque = add(torque, r.torque);
            }
            loss += r.lossPower * dt;
        }
        const gravity = mechanics.gravity(body.pose.position);
        if (sliding) {
            const friction = limitFriction(params, body, force, torque, gravity, dt, sliding);
            force = friction.force;
            torque = friction.torque;
            for (const [id, joules] of friction.lost) {
                (slidingLoss ??= new Map()).set(id, joules);
                loss += joules;
            }
        }
        const next = integrateBody(params, body, force, torque, gravity, dt);
        for (const pair of ramps) {
            if (!prescribed(current.host, pair)) {
                limit = Math.min(limit, travelLimit(pair, body, next, values, dt, params.mass));
            }
        }
        const dx = sub(next.pose.position, body.pose.position);
        work += dot(appliedForce, dx) + dt * dot(appliedTorque, next.angularVelocity);
        residual += kinetic(params, next) - kinetic(params, body) - params.mass * dot(gravity, dx);
        return next;
    });
    // Discard the trial before touching the request's writable grids or energy balance.
    if (limit < dt) return { retry: limit };
    const snow = current.reactions.length || current.host.patches.length ?
        compact(current.reactions, values, dt, current.host.patches, grids) : { values, lost: 0 };
    const motion = detect(mechanics, bodies, snow.values, current.host, current);
    loss += snow.lost;
    // The host takes over or restores a solver spring at the original pose, only on acceptance.
    if (handover !== undefined) balance.externalWork += handover;
    balance.externalWork += work;
    balance.dissipatedEnergy += loss;
    balance.energyResidual += residual + motion.elastic + loss - work;
    if (!Number.isFinite(balance.energyResidual) || !Number.isFinite(balance.externalWork) ||
        !Number.isFinite(balance.dissipatedEnergy)) {
        throw new ModelError("INVALID_BODY_STATE", "step", "Non-finite energy balance");
    }
    return { motion, values: snow.values, slidingLoss };
}
