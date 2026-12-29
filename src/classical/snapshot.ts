/**
 * Binds the selected system and publishes immutable views of its bodies, fields and contacts.
 * Evaluators read the current stage while the design keeps its original values and connectivity.
 */

import { freezeData, ModelError, type IPhysicsModel } from "../model/contracts.js";
import type { IPose3, Vec3 } from "../model/values.js";
import type {
    IBodyView, IContactView, IReadonlyPhysicalSnapshot, ISimulationSnapshot, IWrench, NumericValue,
} from "./contracts.js";
import { bindContactFields, bindFields, fieldRole, type BoundField, type FieldBindings } from "./fields.js";
import { attachSessionLinks } from "../model/model.js";
import { detect, interfaceViews, type Mechanics, type Motion } from "./mechanics.js";
import { sampleField } from "./sampling.js";

/** Prebound identities and initial values, private to a single simulation. */
export interface World extends FieldBindings {
    readonly design: IPhysicsModel;
    readonly members: ReadonlySet<string>;
    readonly bodies: ReadonlyMap<string, IBodyView>;
}

export interface Stage extends FieldBindings {
    readonly motion: Motion;
    readonly graph: IPhysicsModel;
    readonly values: ReadonlyMap<string, NumericValue>;
    readonly snapshot: ISimulationSnapshot;
}

export function bindWorld(design: IPhysicsModel, systemId: string): World {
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
    return { design, members, bodies, fields, roles };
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
        supportId: read("supportId"), patchId: read("patchId"), active: read("active"),
        gap: read("gap"), contactPoint: read("contactPoint"), normal: read("normal"),
        area: read("area"), pressure: fieldPressure(bindings, values, id) ?? read("pressure"), normalForce: read("normalForce"),
        tangentialForce: read("tangentialForce"),
    };
}

/** Seal a candidate before any evaluator can observe it. Only a successful request publishes it. */
export function stage(
    world: World, mechanics: Mechanics, motion: Motion, values: ReadonlyMap<string, NumericValue>,
    revision: number, clockSeconds: number, previous?: Stage,
): Stage {
    const { host, reactions } = motion;
    const graph = !reactions.length && host.graph ? host.graph :
        attachSessionLinks(world.design, [...host.rows, ...mechanics.rows(reactions)]);
    const bindings = previous?.graph === graph ? previous :
        graph === world.design ? world : bindContactFields(world, graph, values);
    const fields = previous && previous.fields === bindings.fields && previous.values === values ? previous.snapshot.fields :
        [...bindings.fields.values()].map(({ id, key, quantityKind, unit, producerId, bindings }) =>
            ({ id, quantityKind, unit, producerId, bindings, value: values.get(key)! }));
    const reuseContacts = previous?.graph === graph && (previous.values === values || bindings.fields === world.fields);
    const contacts = reuseContacts ? previous.snapshot.contacts : graph === world.design ? [] :
        graph.instances("physics.contact").map(contact => contact.id).sort().map(id => contactView(graph, id, bindings, values));
    const snapshot: ISimulationSnapshot = {
        modelId: world.design.id, revision, clockSeconds, fields, contacts,
        bodies: motion.bodies,
        interfaces: reuseContacts ? previous.snapshot.interfaces : interfaceViews(mechanics.surfaces, contacts),
    };
    freezeData(snapshot);
    return { graph, values, snapshot, motion, fields: bindings.fields, roles: bindings.roles };
}

export function initialStage(world: World, mechanics: Mechanics): Stage {
    const values = new Map<string, NumericValue>();
    for (const field of world.fields.values()) {
        if (values.has(field.key)) continue;
        values.set(field.key, typeof field.value === "number" ? field.value : [...field.value]);
    }
    const motion = detect(mechanics, [...world.bodies.values()], values, { graph: world.design, rows: [], contacts: [] });
    return stage(world, mechanics, motion, values, 0, 0);
}

/** Resolve derived session values without writing them back on the design graph. */
export function evaluationView(world: World, current: Stage, loads: readonly IWrench[]): IReadonlyPhysicalSnapshot {
    const { graph, values, fields, roles } = current;
    const view: IReadonlyPhysicalSnapshot = {
        ...current.snapshot, loads,
        resolve: id => graph.resolve(id),
        incoming: (id, type) => graph.incoming(id, type),
        outgoing: (id, type) => graph.outgoing(id, type),
        fieldId: (owner, role) => roles.get(owner)?.get(fieldRole(role)),
        sampleField(id, position) {
            const field = fields.get(id);
            if (!field) throw new ModelError("UNKNOWN_FIELD", id, "Field outside the selected system");
            return sampleField(field, values.get(field.key)!, position);
        },
        getProperty<T>(id: string, att: string): T | undefined {
            const field = fields.get(id);
            if (field) {
                if (att === "physics.Field.initialValue") return field.value as T;
                if (att === "physics.Field.value") return values.get(field.key) as T;
                if (att === "physics.Field.unit") return field.unit as T;
                if (att === "physics.Field.quantityKind") return field.quantityKind as T;
                if (att === "physics.Field.componentShape") return field.componentShape as T;
                if (att === "physics.Field.sampling") return field.sampling as T;
                if (!graph.resolve(id)) return undefined;
            }
            if (att === "physics.contact.pressure" && graph.isA(id, "physics.contact")) {
                const pressure = fieldPressure(current, values, id);
                if (pressure !== undefined) return pressure as T;
            }
            const body = world.bodies.has(id) && current.snapshot.bodies.find(item => item.id === id);
            if (body) {
                if (att === "physics.RigidBody.pose") return body.pose as T;
                if (att === "physics.RigidBody.velocity") return body.velocity as T;
                if (att === "physics.RigidBody.angularVelocity") return body.angularVelocity as T;
            }
            return graph.getProperty<T>(id, att);
        },
    };
    return Object.freeze(view);
}
