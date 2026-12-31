/**
 * Studio descriptors are editable design data. Only the six runtime nodes participate
 * in scheduling. Ports and editable names come from the same schema as the compiler.
 */
import type { ILinkRegistry, INodeRegistry, NodeFactory } from "@cyanmycelium/graph-core";
import { GraphAtt, GraphLink, GraphNode, GraphOLink, cloneable, isA, type IClass } from "@cyanmycelium/graph-core/graph";
import { visibleAttributes } from "../model/attribute-keys.js";
import { copyData } from "../model/document.js";
import { ModelError, type AttributeKind, type IModelLink, type IModelProperty, type IResourceRef, type PhysicsSchema } from "../model/index.js";
import type { ISimulationSnapshot } from "../classical/index.js";

/** Optional editor services supplied by the host. A job needs neither decorators nor a DOM. */
export interface IPhysicsEditors {
    /** Expose one initial or observed field in the host property panel. */
    field(prototype: object, key: string, kind: AttributeKind, readOnly: boolean): void;
    /** Mark this family of ports as descriptive in the editor. */
    relation(id: string): void;
}

/** Stable type identifiers for V4. Extension names retain their namespace. */
export function studioType(id: string): string {
    return "Physics.Model:" + id.replace(/^physics\./, "");
}

const slot = (definition: IClass): string => definition.id.replace(/^physics\./, "");
const current = new WeakMap<GraphNode, { id: string; read(): ISimulationSnapshot | undefined }>();

// Keep derived values out of the design document, including when a running canvas is saved.
function observe(node: GraphNode, declaration: string): unknown {
    const source = current.get(node);
    const snapshot = source?.read();
    if (!source || !snapshot) return undefined;
    if (declaration === "physics.PhysicalState.stateRevision") return snapshot.revision;
    if (declaration === "physics.PhysicalState.clockValue") return snapshot.clockSeconds;
    if (declaration === "physics.Field.value") return snapshot.fields.find(f => f.id === source.id)?.value;
    if (declaration === "physics.RigidBody.pose") return snapshot.bodies.find(b => b.id === source.id)?.pose;
    if (declaration === "physics.RigidBody.velocity") return snapshot.bodies.find(b => b.id === source.id)?.velocity;
    if (declaration === "physics.RigidBody.angularVelocity") return snapshot.bodies.find(b => b.id === source.id)?.angularVelocity;
    return undefined;
}

type DesignItem = ModelDescriptor | ModelRelation;
type Items = ReadonlyMap<string, unknown>;
// Native keys can be qualified by a subclass. Resolve the owner's ATT by declaration id.
const inputNames = new WeakMap<object, Map<string, string>>();
const shared = new WeakMap<DesignItem, Map<string, IModelProperty>>();

/** Reconnect editable values after loading. Incomplete documents remain editable until compilation. */
export function prepareDesign(nodes: Items, links: Items): void {
    const properties = new Map<string, IModelProperty>();
    for (const node of nodes.values()) {
        if (!(node instanceof ModelDescriptor)) continue;
        shared.delete(node);
        for (const property of node.properties ?? []) properties.set(property.id, property);
    }
    for (const link of links.values()) if (link instanceof ModelRelation) shared.delete(link);
    function bind(item: DesignItem, key: string, property: IModelProperty): void {
        let fields = shared.get(item);
        if (!fields) shared.set(item, fields = new Map());
        fields.set(key, property);
    }
    for (const property of properties.values()) {
        const owner = nodes.get(property.owner) ?? links.get(property.owner);
        if (!(owner instanceof ModelDescriptor || owner instanceof ModelRelation)) continue;
        const key = inputNames.get(Object.getPrototypeOf(owner))?.get(property.att);
        if (key) bind(owner, key, property);
    }
    for (const items of [nodes, links]) for (const item of items.values()) {
        if (!(item instanceof ModelDescriptor || item instanceof ModelRelation) || !item.refs) continue;
        for (const [key, id] of Object.entries(item.refs)) {
            const property = properties.get(id);
            if (property) bind(item, key, property);
        }
    }
}

// graph-core copies visible values. Only explicit inputs belong in the persisted row.
// A clone is detached from the source document until its own design is prepared.
function explicitInputs<T extends object>(item: DesignItem, copy: T): T {
    for (const key of item.inputKeys) {
        if (!Object.hasOwn(item, key)) Reflect.deleteProperty(copy, key);
        else if (shared.get(item)?.has(key) || (item.refs && Object.hasOwn(item.refs, key))) {
            throw new ModelError("INVALID_ATTRIBUTE", item.definitionId, "Duplicate field " + key);
        }
    }
    return copy;
}

/** A CLASS on the canvas is a description, never an integrable body or a second solver. */
export class ModelDescriptor extends GraphNode {
    readonly preserveDocumentId = true;
    readonly documentSettings = true;
    declare refs?: Record<string, string>;
    declare properties?: IModelProperty[];
    declare resources?: IResourceRef[];
    declare semanticRelations?: IModelLink[];
    declare readonly definitionId: string;
    declare readonly inputKeys: readonly string[];

    /** Each loaded document owns its mutable property table, even when jobs reuse one parsed file. */
    override deserialize(blob: unknown): void {
        if (blob && typeof blob === "object" && "properties" in blob && Array.isArray(blob.properties)) {
            super.deserialize({ ...blob, properties: copyData(blob.properties, this.definitionId) });
        } else {
            super.deserialize(blob);
        }
    }

    /** Studio invokes this shared hook once, after restoring nodes and editable links. */
    prepareDocumentDesign(nodes: Items, links: Items): void { prepareDesign(nodes, links); }

    override serialize(): Record<string, unknown> { return explicitInputs(this, super.serialize()); }
    override clone(): this { return explicitInputs(this, super.clone()); }

    /** Read computed ATT from the current revision, without copying a snapshot to each node. */
    observe(id: string, read?: () => ISimulationSnapshot | undefined): void {
        if (read) current.set(this, { id, read });
        else current.delete(this);
    }
}

/** An unwired editor relation. Graph Studio clones it before attaching its endpoints. */
export class ModelRelation extends GraphOLink {
    readonly preserveDocumentId = true;
    declare refs?: Record<string, string>;
    declare readonly definitionId: string;
    declare readonly inputKeys: readonly string[];

    override serialize(): Record<string, unknown> { return explicitInputs(this, super.serialize()); }
    override clone(): this { return explicitInputs(this, super.clone()); }
}

function describe(schema: PhysicsSchema, type: IClass, prototype: ModelDescriptor | ModelRelation, editors?: IPhysicsEditors): void {
    const keys: string[] = [];
    const names = new Map<string, string>();
    inputNames.set(prototype, names);
    for (const att of visibleAttributes(type)) {
        const name = schema.attributeKeys.get(att)!;
        const { kind, derived, defaultValue } = schema.options(att);
        if (derived) {
            Object.defineProperty(prototype, name, { get(this: GraphNode) { return observe(this, att.id); } });
        } else {
            keys.push(name);
            names.set(att.id, name);
            cloneable(prototype, name);
            Object.defineProperty(prototype, name, {
                get(this: DesignItem) {
                    const property = shared.get(this)?.get(name);
                    if (property) return property.value;
                    return this.refs && Object.hasOwn(this.refs, name) ? undefined : defaultValue;
                },
                set(this: DesignItem, value: unknown) {
                    const property = shared.get(this)?.get(name);
                    if (property) property.value = value;
                    else if (this.refs && Object.hasOwn(this.refs, name)) {
                        throw new ModelError("INVALID_REFERENCE", this.refs[name], "Unresolved property for " + name);
                    } else if (value !== undefined) {
                        // Inline ATT become ordinary fields on first assignment.
                        Object.defineProperty(this, name, { value, writable: true, enumerable: true, configurable: true });
                    }
                },
            });
        }
        editors?.field(prototype, name, kind, !!derived);
    }
    Object.defineProperties(prototype, {
        definitionId: { value: type.id },
        inputKeys: { value: Object.freeze(keys) },
    });
    cloneable(prototype, "refs");
    if (prototype instanceof ModelDescriptor) {
        for (const name of ["properties", "resources", "semanticRelations"]) cloneable(prototype, name);
    }
}

/** Register the concrete palette and link definitions. Session-only links have no design ports. */
export function registerCatalogue(
    schema: PhysicsSchema, nodes: INodeRegistry, links: ILinkRegistry, editors?: IPhysicsEditors,
): void {
    const relations = schema.definitions().filter((d): d is GraphLink => d instanceof GraphLink);
    const design = relations.filter(d => !schema.isTransient(d) && !(d.ini instanceof GraphLink || d.fin instanceof GraphLink ||
        d.ini instanceof GraphAtt || d.fin instanceof GraphAtt));
    for (const type of relations) {
        class Relation extends ModelRelation {}
        describe(schema, type, Relation.prototype, editors);
        editors?.relation(type.id);
        links.register(studioType(type.id), config => {
            const link = new Relation();
            if (config) link.deserialize(config);
            return link;
        }, {
            label: slot(type), category: "Physics.Model", priority: 10,
            sourcePortTypes: [type.id], targetPortTypes: [type.id],
        });
    }
    for (const type of schema.definitions()) {
        if (type instanceof GraphAtt || type instanceof GraphLink || schema.isAbstract(type)) continue;
        class Descriptor extends ModelDescriptor {}
        describe(schema, type, Descriptor.prototype, editors);
        const ports = (end: "ini" | "fin") => design.filter(link => isA(type, link[end]))
            .map(link => ({ slot: slot(link), type: link.id as string, optional: true }));
        // graph-core 0.6 declares all NodeFactory results as executable. Both hosts classify
        // actual instances by fire(). Keep this adaptation at the registry boundary only.
        const factory = (config?: Record<string, unknown>) => {
            const node = new Descriptor();
            if (config) node.deserialize(config);
            return node;
        };
        nodes.register(studioType(type.id), factory as unknown as NodeFactory, {
            label: slot(type), category: "Physics.Model", inputPorts: ports("fin"), outputPorts: ports("ini"),
            controlInputPorts: [], controlOutputPorts: [],
        });
    }
}
