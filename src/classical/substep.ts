/**
 * Combines loads about each current centre of mass and gathers evaluator contributions.
 * A substep integrates shared field rates and mechanics into a private candidate for publication.
 */

import { freezeData, isModelError, ModelError, type ILinkDefinitionView, type IModelLink, type IPhysicsModel } from "../model/contracts.js";
import { readLinks, sameLinks } from "../model/document.js";
import { sessionLinkValue } from "../model/model.js";
import type { Vec3 } from "../model/values.js";
import type { IBodyView, IContactView, IExternalLoad, ISimulationLaw, IWrench, NumericValue } from "./contracts.js";
import { prescribedPatches } from "./contact.js";
import type { PrivateGrids } from "./storage.js";
import { integrate } from "./balance.js";
import { bindContactFields } from "./fields.js";
import { detect, move, type Balance, type Host, type Mechanics, type Motion } from "./mechanics.js";
import { exceedsLimit } from "./partition.js";
import { contactView, evaluationView, stage, type Stage, type World } from "./snapshot.js";

function vector(v: Vec3): boolean {
    return Array.isArray(v) && v.length === 3 && Number.isFinite(v[0]) && Number.isFinite(v[1]) && Number.isFinite(v[2]);
}

/** Combine loads about the world-space centre of mass before any evaluator reads them. */
export function bindLoads(bodies: readonly IBodyView[], loads: readonly IExternalLoad[]): readonly IWrench[] {
    const totals = new Map<string, { force: [number, number, number]; torque: [number, number, number] }>();
    for (const { bodyId, force, pointWorld, torque } of loads) {
        const body = bodies.find(item => item.id === bodyId);
        if (!body || !vector(force) || (pointWorld !== undefined && !vector(pointWorld)) ||
            (torque !== undefined && !vector(torque))) {
            throw new ModelError("INVALID_LOAD", bodyId, "A load needs an in-scope body and finite world vectors");
        }
        const total = totals.get(bodyId) ?? { force: [0, 0, 0], torque: [0, 0, 0] };
        const position = body.pose.position;
        for (let i = 0; i < 3; i++) {
            const j = (i + 1) % 3, k = (i + 2) % 3;
            const moment = pointWorld
                ? (pointWorld[j] - position[j]) * force[k] - (pointWorld[k] - position[k]) * force[j]
                : 0;
            total.force[i] += force[i];
            total.torque[i] += (torque?.[i] ?? 0) + moment;
        }
        if (!vector(total.force) || !vector(total.torque)) {
            throw new ModelError("INVALID_LOAD", bodyId, "Non-finite resultant load");
        }
        totals.set(bodyId, total);
    }
    const result = [...totals.keys()].sort().map(bodyId => ({ bodyId, ...totals.get(bodyId)! }));
    freezeData(result);
    return result;
}

function addRate(current: Stage, sums: Map<string, number[]>, id: string, rate: NumericValue): void {
    const field = current.fields.get(id);
    if (!field) throw new ModelError("UNKNOWN_FIELD", id, "Field outside the selected system");
    if (!field.producerId) throw new ModelError("READ_ONLY_FIELD", id, "No active producer for this field");
    const scalar = typeof field.value === "number";
    const length = typeof field.value === "number" ? 1 : field.value.length;
    if (scalar ? typeof rate !== "number" : !Array.isArray(rate) || rate.length !== length) {
        throw new ModelError("INVALID_RATE", id, "Rate shape must match the field");
    }
    const total = sums.get(field.key) ?? new Array<number>(length).fill(0);
    for (let i = 0; i < length; i++) {
        const delta = typeof rate === "number" ? rate : rate[i];
        if (!Number.isFinite(delta) || !Number.isFinite(total[i] + delta)) {
            throw new ModelError("INVALID_RATE", id, "Non-finite field rate");
        }
        total[i] += delta;
    }
    sums.set(field.key, total);
}

function takesOver(world: World, links: readonly IModelLink[], { bodyId, interfaceId, supportId }: IContactView): boolean {
    return links.some(row => row.ini === bodyId && row.fin === interfaceId &&
        sessionLinkValue(world.design, row, "physics.contact", "supportId") === supportId);
}

// An omitted measurement can lose a required role even when neither endpoint is a contact.
// Count surviving targets from the previous graph, including transfers that end before their patch.
function expiredMeasurements(
    world: World, mechanics: Mechanics, current: Pick<Stage, "motion" | "topology">,
    links: readonly IModelLink[], ids: ReadonlySet<string>,
): Set<string> {
    const { host, reactions } = current.motion;
    const ended = new Set<string>();
    for (const contact of host.contacts) if (!ids.has(contact.id)) ended.add(contact.id);
    for (const row of host.rows) {
        if (!ids.has(row.id) && mechanics.retired.isAddressableAuxiliary(row.definition)) ended.add(row.id);
    }
    if (host.references?.size) {
        for (const reaction of reactions) {
            if (!takesOver(world, links, reaction.contact)) continue;
            for (const row of mechanics.rows([reaction])) ended.add(row.id);
        }
    }
    if (ended.size) includeDependants(host.rows, ended, current.topology, ids);
    return ended;
}

function replaceLinks(
    world: World, mechanics: Mechanics, current: Pick<Stage, "motion" | "values" | "topology">, links: readonly IModelLink[],
): Host {
    if (links.length === 0) return { graph: world.design, rows: [], contacts: [], patches: [] };
    const ids = new Set<string>();
    for (const { id } of links) {
        if (mechanics.retired.ids.has(id)) {
            throw new ModelError("DUPLICATE_ID", id, "This contact or contact relation already ended in this session");
        }
        if (ids.has(id) || world.members.has(id) || world.fields.has(id)) {
            throw new ModelError("DUPLICATE_ID", id, "Repeated session ID");
        }
        // A takeover cannot reuse any live solver ID, even when no probe names that group.
        // Auxiliary IDs extend the contact ID. Materialize only a possible match.
        for (const reaction of current.motion.reactions) {
            const contact = reaction.contact.id;
            if (id === contact || (id.startsWith(contact) && mechanics.rows([reaction]).some(row => row.id === id))) {
                throw new ModelError("DUPLICATE_ID", id, "ID belongs to a solver LINK");
            }
        }
        ids.add(id);
    }
    const required = new Set<string>();
    for (const row of links) {
        for (const id of [row.ini, row.fin]) {
            if (!world.members.has(id) && !ids.has(id)) required.add(id);
        }
        for (const property of Object.values(row.refs ?? {})) {
            const owner = (world.design.resolve(property) as { owner?: { id: string } } | undefined)?.owner?.id;
            if (!owner || !world.members.has(owner)) {
                throw new ModelError("INVALID_REFERENCE", row.id, "Property outside the selected system: " + property);
            }
        }
    }
    // Evaluators see the previous patches together. A controller may remove a prescribed
    // patch at the same instant another evaluator sends a probe targeting that patch.
    const automatic: IModelLink[] = [];
    let references: Set<string> | undefined;
    if (required.size) {
        const { host } = current.motion;
        const replaced = new Set<string>();
        if (host.rows.some(row => required.has(row.id))) {
            const family = new Set(host.contacts.map(c => c.id));
            for (const id of host.references ?? []) family.add(id);
            includeDependants(host.rows, family);
            // Only a late reference to an omitted host row can need the previous cardinalities.
            if (host.rows.some(row => required.has(row.id) && !family.has(row.id))) {
                for (const id of expiredMeasurements(world, mechanics, current, links, ids)) family.add(id);
            }
            for (const { id } of host.rows) {
                if (family.has(id) && required.delete(id)) replaced.add(id);
            }
        }
        // Resolve only the requested solver groups. References to unknown IDs remain errors.
        references = new Set(required);
        for (const reaction of current.motion.reactions) {
            if (!required.size) break;
            const group = mechanics.rows([reaction]);
            if (group.some(row => required.has(row.id))) {
                for (const row of group) required.delete(row.id);
                // Decide takeovers without removing automatic targets from unrelated measures.
                // Cardinalities apply only once we know which targets actually survive.
                if (takesOver(world, links, reaction.contact)) {
                    for (const row of group) replaced.add(row.id);
                }
                automatic.push(...group);
            }
        }
        for (const id of required) {
            const row = links.find(link => link.ini === id || link.fin === id)!;
            throw new ModelError("INVALID_ENDPOINT", row.id, "Session endpoint outside the selected system: " + id);
        }
        if (replaced.size) {
            const retained = survivors(links, replaced);
            // Validate the discarded declarations, including probes targeting other probes.
            // A proposed endpoint with a reused identity takes precedence over its old version.
            const discarded = links.filter(row => replaced.has(row.id));
            const needed = new Set(discarded.flatMap(row => [row.ini, row.fin]));
            for (const { id } of discarded) needed.delete(id);
            const endpoints: IModelLink[] = [];
            for (const rows of [retained, host.rows, automatic]) {
                for (const row of rows) if (needed.delete(row.id)) endpoints.push(row);
            }
            world.design.checkRetired(discarded, endpoints);
            return replaceLinks(world, mechanics, current, retained);
        }
    }
    // A probe that refers to an automatic contact can be bound once, alongside
    // all solver rows in stage(). Only a prescribed contact needs its geometry
    // before detect() decides which support pairs remain automatic.
    if (automatic.length && !links.some(row =>
        world.design.sessionLinkKey(row.definition, "physics.contact", "supportId") !== undefined)) {
        return { rows: links, ids, contacts: [], patches: [], references };
    }
    const graph = world.design.attach(automatic.length ? [...links, ...automatic] : links);
    const bindings = bindContactFields(world, graph, current.values);
    const contacts = graph.instances("physics.contact").filter(c => ids.has(c.id)).map(c =>
        contactView(graph, c.id, bindings, current.values));
    const patches = prescribedPatches(world, mechanics.planes, graph, contacts, bindings, current.values);
    return { graph: automatic.length ? undefined : graph, rows: links, ids, contacts, patches, references };
}

// Follow dependent LINKs transitively, even when they precede the LINK they target.
function includeDependants(
    rows: readonly IModelLink[], roots: Set<string>, previous?: IPhysicsModel, submitted?: ReadonlySet<string>,
): void {
    const dependants = new Map<string, string[]>();
    const persisted = previous && new Map<string, IModelLink>();
    for (const row of rows) {
        persisted?.set(row.id, row);
        for (const id of [row.ini, row.fin]) {
            const targets = dependants.get(id) ?? [];
            targets.push(row.id);
            dependants.set(id, targets);
        }
    }
    for (const id of roots) {
        for (const dependent of dependants.get(id) ?? []) roots.add(dependent);
        // Only omitted rows can expire through a required role. A resubmitted
        // contact can replace a required binding and is checked in the new graph.
        const row = persisted?.get(id);
        if (!row || !previous) continue;
        const roles = new Set([previous.definition(row.definition)! as ILinkDefinitionView]);
        for (const role of roles) {
            for (const base of role.extends ?? []) roles.add(base as ILinkDefinitionView);
            // Typed adjacency includes all specializations, including surviving sibling links.
            if (role.minOut && persisted!.has(row.ini) && !roots.has(row.ini) && !submitted?.has(row.ini) &&
                previous.outgoing(row.ini, role.id).filter(r => !roots.has(r.id)).length < role.minOut) roots.add(row.ini);
            if (role.minIn && persisted!.has(row.fin) && !roots.has(row.fin) && !submitted?.has(row.fin) &&
                previous.incoming(row.fin, role.id).filter(r => !roots.has(r.id)).length < role.minIn) roots.add(row.fin);
        }
    }
}

function survivors(rows: readonly IModelLink[], removed: Set<string>, previous?: IPhysicsModel): IModelLink[] {
    includeDependants(rows, removed, previous);
    return rows.filter(row => !removed.has(row.id));
}

// Separation removes the contact OLINK and all dependants that need its identity.
// A subsequent contact on the same pair has its own identity.
function retireLinks(world: World, mechanics: Mechanics, motion: Motion, values: Stage["values"], previous: Stage): Motion {
    const { references, rows } = motion.host;
    if (!references || previous.motion.reactions.every((r, i) => motion.reactions[i]?.contact.id === r.contact.id)) {
        return motion;
    }
    const removed = new Set(references);
    for (const row of mechanics.rows(motion.reactions)) removed.delete(row.id);
    if (!removed.size) return motion;
    const retained = survivors(rows, removed, previous.topology);
    const host = replaceLinks(world, mechanics, { motion, values, topology: previous.topology }, retained);
    return detect(mechanics, motion.bodies, values, host, motion);
}

interface Retry {
    readonly retry: number;
    readonly observation: boolean;
    readonly spatial?: boolean;
}

export function advance(
    world: World, mechanics: Mechanics, current: Stage, laws: readonly ISimulationLaw[], loads: readonly IWrench[],
    dt: number, clock: number, revision: number, balance: Balance, grids?: PrivateGrids,
): Stage | Retry {
    if (!laws.length) return commit(world, mechanics, current, loads, dt, clock, revision, balance, undefined, grids);
    const sums = new Map<string, number[]>();
    let links: IModelLink[] | undefined;
    const view = evaluationView(world, current, loads, grids);
    for (const law of laws) {
        try {
            const result = law.evaluate(view, dt);
            if (!result || typeof result !== "object" || "then" in result) {
                throw new ModelError("INVALID_CONTRIBUTION", law.id, "Expected synchronous contributions");
            }
            for (const { fieldId, rate } of result.fieldRates ?? []) addRate(current, sums, fieldId, rate);
            if (result.sessionLinks !== undefined) {
                links ??= [];
                for (const link of readLinks(result.sessionLinks)) links.push(link);
            }
        } catch (error) {
            if (isModelError(error)) throw error;
            throw new ModelError("LAW_FAILED", law.id, error instanceof Error ? error.message : "Evaluation failed");
        }
    }
    const { gas } = mechanics.network;
    for (const key of sums.keys()) {
        if (world.compaction.has(key) || gas?.derived.has(key)) {
            throw new ModelError("MULTIPLE_PRODUCERS", key, "A constitutive law already owns this field");
        }
    }
    let initial = current;
    // Compare with the surviving bindings only. Prescribed contacts may depend
    // on changing field pressure even when the submitted rows are identical.
    const { host: bound } = current.motion;
    if (links && (bound.contacts.length || !sameLinks(links, bound.rows))) {
        const host = replaceLinks(world, mechanics, current, links);
        const motion = detect(mechanics, current.motion.bodies, current.values, host, current.motion);
        // Prescribed contacts, including links on automatic contacts, change the area before the step.
        initial = stage(world, mechanics, motion, current.values, current.snapshot.revision, current.snapshot.clockSeconds, current);
    }
    let limit = Math.min(initial.motion.pairLimit, initial.exchange.limit);
    if (gas && sums.size) {
        limit = Math.min(limit, gas.evaluate(initial.values, initial.exchange.routes.diffusion, sums).limit);
    }
    // A pure evaluator may tighten the bound. Retry it at the smaller dt before accepting any work.
    if (exceedsLimit(dt, limit)) return { retry: limit, observation: links === undefined && sums.size === 0 };
    const handover = links ? initial.motion.elastic - current.motion.elastic : undefined;
    return commit(world, mechanics, initial, loads, dt, clock, revision, balance, sums, grids, handover);
}

function commit(
    world: World, mechanics: Mechanics, current: Stage, loads: readonly IWrench[],
    dt: number, clock: number, revision: number, balance: Balance, rates?: ReadonlyMap<string, readonly number[]>, grids?: PrivateGrids,
    handover?: number,
): Stage | Retry {
    // A steep normal restricts only this interval. Reserve subsequent intervals just as
    // for a change of slope encountered during the trial, with or without evaluators.
    if (exceedsLimit(dt, current.motion.limit)) {
        return { retry: current.motion.limit, observation: handover === undefined && !rates?.size, spatial: true };
    }
    const next = move(mechanics, current.motion, current.values, loads, dt, balance, grids, handover);
    if ("retry" in next) return { retry: next.retry, observation: handover === undefined && !rates?.size, spatial: true };
    const { values, rounding } = integrate(mechanics.network, current, next.values, dt, clock, balance, next.slidingLoss, rates);
    const motion = next.motion.host.references ? retireLinks(world, mechanics, next.motion, values, current) : next.motion;
    return stage(world, mechanics, motion, values, revision, clock, current, rounding);
}
