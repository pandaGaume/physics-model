/**
 * Binds the selected system and publishes immutable views of its bodies, fields and contacts.
 * Evaluators read the current stage while the design keeps its original values and connectivity.
 */

import { freezeData, ModelError, type IPhysicsModel, type ISessionGraph } from "../model/contracts.js";
import type { IPose3, Vec3 } from "../model/values.js";
import type {
    IBodyView, IContactView, IFieldView, IReadonlyPhysicalSnapshot, ISimulationSnapshot, IWrench, NumericValue,
} from "./contracts.js";
import {
    bindCompaction, bindContactFields, bindFields, fieldRole, type BoundField, type Compaction, type FieldBindings,
} from "./fields.js";
import { sessionGraph } from "../model/model.js";
import { detect, interfaceViews, type Mechanics, type Motion } from "./mechanics.js";
import { sampleField } from "./sampling.js";
import type { Exchange } from "./transfers.js";
import { bindGases, type GasNetwork } from "./gas.js";
import { FieldValues, type GridReader, type PrivateGrids, type SparseValues } from "./storage.js";

/** Prebound identities and initial values, private to a single simulation. */
export interface World extends FieldBindings {
    readonly design: ISessionGraph;
    readonly members: ReadonlySet<string>;
    readonly bodies: ReadonlyMap<string, IBodyView>;
    readonly compaction: ReadonlyMap<string, Compaction>;
    readonly gas?: GasNetwork;
    readonly independent?: (id: string) => boolean;
}

type Frame = Omit<ISimulationSnapshot, "fields">;

export interface Stage extends FieldBindings {
    readonly exchange: Exchange;
    /** Unrepresented heat in joules, carried privately with the candidate and discarded on rollback. */
    readonly rounding?: SparseValues<number>;
    readonly motion: Motion;
    /** Last bound topology. Automatic contact values belong to the current snapshot. */
    readonly topology: ISessionGraph;
    readonly project?: boolean;
    readonly values: FieldValues;
    readonly snapshot: Frame;
}

export function bindWorld(source: IPhysicsModel, systemId: string): World {
    const design = sessionGraph(source);
    if (!design.isA(systemId, "physics.PhysicalSystem")) {
        throw new ModelError("INVALID_ROOT", systemId, "Expected a compiled PhysicalSystem");
    }
    const members = new Set([systemId]);
    for (const id of members) {
        for (const edge of design.outgoing(id, "physics.includes")) members.add(edge.ofin!.id);
    }

    const bodies = new Map<string, IBodyView>();
    for (const id of [...members].sort()) {
        if (!design.isA(id, "physics.RigidBody")) continue;
        bodies.set(id, Object.freeze({
            id,
            pose: design.getProperty<IPose3>(id, "physics.RigidBody.initialPose")!,
            velocity: design.getProperty<Vec3>(id, "physics.RigidBody.initialVelocity")!,
            angularVelocity: design.getProperty<Vec3>(id, "physics.RigidBody.initialAngularVelocity")!,
        }));
    }

    const fields = new Map<string, BoundField>();
    const roles = new Map<string, Map<string, string>>();
    for (const field of bindFields(design, members)) {
        freezeData(field);
        fields.set(field.id, field);
        for (const { ownerId, role } of field.bindings) {
            const bindings = roles.get(ownerId) ?? new Map<string, string>();
            bindings.set(role, field.id);
            roles.set(ownerId, bindings);
        }
    }
    const world = { design, members, bodies, fields, roles, compaction: bindCompaction(design, members, fields) };
    const gas = bindGases(world);
    if (gas?.derived.size) {
        // Initialize generated field ATT before allocating their graph instances. An explicit
        // design field keeps the initialValue supplied by its author, independently of its live value.
        const initial = new Map([...fields.values()].map(field => [field.key, field.value]));
        gas.update(initial);
        for (const [id, field] of fields) {
            if (gas.derived.has(field.key) && !design.resolve(id)) {
                fields.set(id, Object.freeze({ ...field, value: initial.get(field.key)! }));
            }
        }
    }
    return { ...world, gas };
}

function fieldPressure(bindings: FieldBindings, values: Stage["values"], id: string): number | undefined {
    const fieldId = bindings.roles.get(id)?.get("pressure");
    if (!fieldId) return undefined;
    // bindContactFields requires a uniform scalar for this role on a contact.
    return values.get(bindings.fields.get(fieldId)!.key) as number;
}

export function contactView(graph: IPhysicsModel, id: string, bindings: FieldBindings, values: Stage["values"]): IContactView {
    const { ini: bodyId, fin: interfaceId } = graph.ends(id);
    function read<T>(name: string): T {
        const value = graph.getProperty<T>(id, "physics.contact." + name);
        if (value === undefined) throw new ModelError("INCOMPLETE_CONTACT", id, "Missing contact " + name);
        return value;
    }
    return {
        id, bodyId, interfaceId,
        supportId: read("supportId"), patchId: read("patchId"),
        gap: read("gap"), contactPoint: read("contactPoint"), normal: read("normal"),
        area: read("area"), pressure: fieldPressure(bindings, values, id) ?? read("pressure"), normalForce: read("normalForce"),
        tangentialForce: read("tangentialForce"),
    };
}

// A retained set of probes adds no structural work until an endpoint changes.
// Prescribed contacts may read a pressure field and are rebound separately.
function samePatches(previous: Motion, next: Motion): boolean {
    if (previous.host !== next.host || next.host.contacts.length ||
        previous.reactions.length !== next.reactions.length) return false;
    return next.reactions.every((r, i) => r.contact.id === previous.reactions[i].contact.id);
}

// Match the declaring ATT, never an extension's homonym. The native field key
// can be qualified, while the declaration ID is stable across specializations.
function contactValue(contacts: readonly IContactView[], id: string, att: string): unknown {
    if (!att.startsWith("physics.contact.")) return;
    const c = contacts.find(item => item.id === id);
    if (!c) return;
    switch (att) {
        case "physics.contact.supportId": return c.supportId;
        case "physics.contact.patchId": return c.patchId;
        case "physics.contact.gap": return c.gap;
        case "physics.contact.area": return c.area;
        case "physics.contact.pressure": return c.pressure;
        case "physics.contact.normalForce": return c.normalForce;
        case "physics.contact.contactPoint": return c.contactPoint;
        case "physics.contact.normal": return c.normal;
        case "physics.contact.tangentialForce": return c.tangentialForce;
        default: return undefined;
    }
}

// A binding has stable metadata. Reuse its last immutable scalar view even if other fields change.
const scalarViews = new WeakMap<BoundField, IFieldView>();

// Materialize the public list on demand. A point query must not visit every passive field.
function fieldViews(fields: Stage["fields"], values: FieldValues, read?: GridReader): ISimulationSnapshot["fields"] {
    const result: IFieldView[] = [];
    for (const field of fields.values()) {
        const value = values.get(field.key)!;
        const prior = scalarViews.get(field);
        if (prior && Object.is(prior.value, value)) {
            result.push(prior);
            continue;
        }
        const { id, quantityKind, unit, producerId, bindings } = field;
        freezeData(bindings);
        if (read && typeof value !== "number") {
            result.push(Object.freeze({ id, quantityKind, unit, producerId, bindings, get value() { return read(value); } }));
        } else {
            const view = Object.freeze({ id, quantityKind, unit, producerId, bindings, value });
            if (typeof value === "number") scalarViews.set(field, view);
            result.push(view);
        }
    }
    return Object.freeze(result);
}

/** Only published frames need a public field list. Retain the current values, never earlier stages. */
export function publish({ snapshot, fields, values }: Stage): ISimulationSnapshot {
    let list: ISimulationSnapshot["fields"] | undefined;
    const { modelId, revision, clockSeconds, bodies, contacts, interfaces, transfers, gases } = snapshot;
    return Object.freeze({
        modelId, revision, clockSeconds, bodies, contacts, interfaces, transfers, gases,
        get fields() { return list ??= fieldViews(fields, values); },
    });
}

/** Seal a candidate before any evaluator can observe it. Only a successful request publishes it. */
export function stage(
    world: World, mechanics: Mechanics, motion: Motion, values: FieldValues,
    revision: number, clockSeconds: number, previous?: Stage, rounding = previous?.rounding,
): Stage {
    const { host, reactions } = motion;
    // The integrator produces flat numeric vectors. Seal their known shape without walking
    // every scalar through the generic metadata freezer on each free-flight step.
    for (const body of motion.bodies) {
        if (Object.isFrozen(body)) continue;
        Object.freeze(body.pose.position);
        Object.freeze(body.pose.orientation);
        Object.freeze(body.pose);
        Object.freeze(body.velocity);
        Object.freeze(body.angularVelocity);
        Object.freeze(body);
    }
    Object.freeze(motion.bodies);
    if (!reactions.length && previous && !previous.motion.reactions.length &&
        previous.motion.host === host && values === previous.values) {
        const { modelId, contacts, interfaces, transfers, gases } = previous.snapshot;
        const snapshot = { modelId, revision, clockSeconds, bodies: motion.bodies, contacts, interfaces, transfers, gases };
        return { topology: previous.topology, motion, values, snapshot, fields: previous.fields, roles: previous.roles,
            exchange: previous.exchange, rounding };
    }
    const unchanged = reactions.length > 0 && previous && samePatches(previous.motion, motion);
    const graph = unchanged ? undefined : !reactions.length && host.graph ? host.graph :
        world.design.attach([...host.rows, ...mechanics.rows(reactions)]);
    const reuse = previous && !previous.motion.reactions.length && previous.topology === graph;
    const bindings = !graph || reuse ? previous! :
        graph === world.design ? world : bindContactFields(world, graph, values);
    const reuseContacts = reuse && (previous.values === values || bindings.fields === world.fields);
    const contacts = !graph ? reactions.map(r => r.contact).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0) :
        reuseContacts ? previous.snapshot.contacts : graph === world.design ? [] :
        graph.instances("physics.contact").map(contact => contact.id).sort().map(id => contactView(graph, id, bindings, values));
    // Moving discs may overlap even if the contact IDs are unchanged.
    const interfaces = reuseContacts || (unchanged && contacts.length === 1) ?
        previous!.snapshot.interfaces : interfaceViews(mechanics.planes, contacts);
    const { network } = mechanics;
    const routes = unchanged || reuse ? previous!.exchange.routes : network.bind(graph!, contacts, interfaces);
    const exchange = previous && routes === previous.exchange.routes && values === previous.values
        ? previous.exchange : network.evaluate(routes, values);
    const gases = previous && (!network.gas || previous.values === values) ? previous.snapshot.gases : network.gas?.read(values) ?? [];
    const snapshot = {
        modelId: world.design.id, revision, clockSeconds, contacts, interfaces,
        bodies: motion.bodies, transfers: exchange.transfers, gases,
    };
    if (!Object.isFrozen(contacts)) {
        for (const contact of contacts) {
            Object.freeze(contact.contactPoint);
            Object.freeze(contact.normal);
            Object.freeze(contact.tangentialForce);
            Object.freeze(contact);
        }
        Object.freeze(contacts);
    }
    freezeData(interfaces);
    freezeData(gases);
    return { topology: graph ?? previous!.topology, project: !graph, values, snapshot, motion,
        exchange, rounding, fields: bindings.fields, roles: bindings.roles };
}

export function initialStage(world: World, mechanics: Mechanics): Stage {
    const values = new Map<string, NumericValue>();
    for (const field of world.fields.values()) {
        if (values.has(field.key)) continue;
        values.set(field.key, typeof field.value === "number" ? field.value : Object.freeze([...field.value]));
    }
    mechanics.network.gas?.update(values);
    const initial = new FieldValues(values);
    const motion = detect(mechanics, [...world.bodies.values()], initial, { graph: world.design, rows: [], contacts: [], patches: [] });
    return stage(world, mechanics, motion, initial, 0, 0);
}

/** Resolve derived session values without writing them back on the design graph. */
export function evaluationView(
    world: World, current: Stage, loads: readonly IWrench[], grids?: PrivateGrids,
): IReadonlyPhysicalSnapshot {
    const read = grids?.capture();
    let list: ISimulationSnapshot["fields"] | undefined;
    const { modelId, revision, clockSeconds, bodies, contacts, interfaces, transfers, gases } = current.snapshot;
    const { values, fields, roles } = current;
    const { topology } = current;
    let navigation: Pick<IPhysicsModel, "resolve" | "incoming" | "outgoing"> | undefined;
    function graphFor(id: string) {
        if (world.independent?.(id)) return world.design;
        if (!current.project) return topology;
        return navigation ??= topology.projectValues((owner, att) => contactValue(contacts, owner, att));
    }
    const view: IReadonlyPhysicalSnapshot = {
        modelId, revision, clockSeconds, bodies, contacts, interfaces, transfers, gases, loads,
        get fields() { return list ??= fieldViews(fields, values, read); },
        resolve: id => graphFor(id).resolve(id),
        incoming: (id, type) => graphFor(id).incoming(id, type),
        outgoing: (id, type) => graphFor(id).outgoing(id, type),
        fieldId: (owner, role) => roles.get(owner)?.get(fieldRole(role)),
        sampleField(id, position) {
            const field = fields.get(id);
            if (!field) throw new ModelError("UNKNOWN_FIELD", id, "Field outside the selected system");
            const value = values.get(field.key)!;
            return sampleField(field, read ? read(value, true) : value, position);
        },
        getProperty<T>(id: string, att: string): T | undefined {
            const field = fields.get(id);
            if (field) {
                if (att === "physics.Field.initialValue") return field.value as T;
                if (att === "physics.Field.value") {
                    const value = values.get(field.key)!;
                    return (read ? read(value) : value) as T;
                }
                if (att === "physics.Field.unit") return field.unit as T;
                if (att === "physics.Field.quantityKind") return field.quantityKind as T;
                if (att === "physics.Field.componentShape") return field.componentShape as T;
                if (att === "physics.Field.sampling") return field.sampling as T;
                if (!world.design.resolve(id)) return undefined;
            }
            const value = contactValue(contacts, id, att);
            if (value !== undefined) return value as T;
            const body = world.bodies.has(id) && current.snapshot.bodies.find(item => item.id === id);
            if (body) {
                if (att === "physics.RigidBody.pose") return body.pose as T;
                if (att === "physics.RigidBody.velocity") return body.velocity as T;
                if (att === "physics.RigidBody.angularVelocity") return body.angularVelocity as T;
            }
            // The persisted attributes of a design instance are identical in every revision.
            return topology.getProperty<T>(id, att);
        },
    };
    return Object.freeze(view);
}
