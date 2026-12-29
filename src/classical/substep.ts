/**
 * Combines loads about each current centre of mass and gathers evaluator contributions.
 * A substep integrates shared field rates and mechanics into a private candidate for publication.
 */

import { freezeData, ModelError, type IModelLink } from "../model/contracts.js";
import { readLinks } from "../model/document.js";
import { attachSessionLinks } from "../model/model.js";
import type { Vec3 } from "../model/values.js";
import type { IBodyView, IExternalLoad, ISimulationLaw, IWrench, NumericValue } from "./contracts.js";
import { bindContactFields, checkSamples } from "./fields.js";
import { detect, move, type Balance, type Host, type Mechanics } from "./mechanics.js";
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

// All readers see the same value. Validate positivity after summing, never between two contributions.
function integrate(current: Stage, sums: ReadonlyMap<string, number[]>, dt: number) {
    if (!sums.size) return current.values;
    const values = new Map(current.values);
    for (const [key, total] of sums) {
        const before = current.values.get(key)!;
        const next = total.map((rate, i) => (typeof before === "number" ? before : before[i]) + dt * rate);
        values.set(key, typeof before === "number" ? next[0] : next);
    }
    for (const field of current.fields.values()) {
        const rates = sums.get(field.key);
        if (!rates) continue;
        checkSamples(field, values.get(field.key)!);
        if (field.bindings.some(b => b.role === "settlement") && rates.some(rate => rate < 0)) {
            throw new ModelError("INVALID_FIELD_VALUE", field.id, "Settlement cannot decrease");
        }
    }
    return values;
}

function replaceLinks(world: World, mechanics: Mechanics, current: Stage, links: readonly IModelLink[]): Host {
    if (links.length === 0) return { graph: world.design, rows: [], contacts: [] };
    const ids = new Set(links.map(link => link.id));
    const required = new Set<string>();
    for (const row of links) {
        if (world.fields.has(row.id)) throw new ModelError("DUPLICATE_ID", row.id, "ID is already a session field");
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
    // A host LINK can refer to a solver LINK seen by its evaluator. Resolve only the requested groups.
    const automatic: IModelLink[] = [];
    if (required.size) {
        for (const reaction of current.motion.reactions) {
            const group = mechanics.rows([reaction]);
            if (group.some(row => required.has(row.id))) {
                for (const row of group) required.delete(row.id);
                automatic.push(...group);
            }
        }
        for (const id of required) {
            const row = links.find(link => link.ini === id || link.fin === id)!;
            throw new ModelError("INVALID_ENDPOINT", row.id, "Session endpoint outside the selected system: " + id);
        }
    }
    const graph = attachSessionLinks(world.design, automatic.length ? [...links, ...automatic] : links);
    const bindings = bindContactFields(world, graph, current.values);
    const contacts = graph.instances("physics.contact").filter(c => ids.has(c.id)).map(c =>
        contactView(graph, c.id, bindings, current.values));
    return { graph: automatic.length ? undefined : graph, rows: links, contacts };
}

export function advance(
    world: World, mechanics: Mechanics, current: Stage, laws: readonly ISimulationLaw[], loads: readonly IWrench[],
    dt: number, clock: number, revision: number, balance: Balance,
): Stage {
    const sums = new Map<string, number[]>();
    let links: IModelLink[] | undefined;
    const view = laws.length ? evaluationView(world, current, loads) : undefined;
    for (const law of laws) {
        try {
            const result = law.evaluate(view!, dt);
            if (!result || typeof result !== "object" || "then" in result) {
                throw new ModelError("INVALID_CONTRIBUTION", law.id, "Expected synchronous contributions");
            }
            for (const { fieldId, rate } of result.fieldRates ?? []) addRate(current, sums, fieldId, rate);
            if (result.sessionLinks !== undefined) {
                links ??= [];
                for (const link of readLinks(result.sessionLinks)) links.push(link);
            }
        } catch (error) {
            if (error instanceof ModelError) throw error;
            throw new ModelError("LAW_FAILED", law.id, error instanceof Error ? error.message : "Evaluation failed");
        }
    }
    for (const key of sums.keys()) {
        if (mechanics.settlementKeys.has(key)) {
            throw new ModelError("MULTIPLE_PRODUCERS", key, "The compaction law already owns the settlement rate");
        }
    }
    let initial = current.motion;
    if (links) {
        const host = replaceLinks(world, mechanics, current, links);
        initial = detect(mechanics, initial.bodies, current.values, host, initial);
    }
    const next = move(mechanics, initial, integrate(current, sums, dt), loads, dt, balance);
    return stage(world, mechanics, next.motion, next.values, revision, clock, current);
}
