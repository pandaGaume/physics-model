/**
 * Compiles a design into an immutable graph, resolving endpoints, native fields and explicit aliases.
 * Instances and session layers reuse the compiled indexes and keep transient links out of design exports.
 */

import {
    GraphAtt, GraphLink, GraphNode, GraphOLink, checkInstance, isChildRelation,
    type IAtt, type IClass, type INode, type IOlink, type IProperty,
} from "@cyanmycelium/graph-core/graph";
import {
    freezeData, type ICompiledModel, ModelError, type IModelDocument, type IModelLink, type IModelNode,
    type IDefinitionView, type IInstanceView, type IModelClasses, type IRelationView,
    type IModelProperty, type IPhysicsModel, type IResourceRef, type ISessionGraph,
} from "./contracts.js";
import { copyData, readDocument, readLinks } from "./document.js";
import { bindImplicitFields, bindSessionLinks, checkLinkShape, compileLayouts, type Layout } from "./layout.js";
import { matches, type PhysicsSchema, type SessionRule } from "./schema.js";
import { checkedSnapshot, constructorKey, schemaSignature } from "./signature.js";
import { components, Revision } from "./revision.js";

class Property extends GraphNode implements IProperty {
    constructor(readonly owner: INode, readonly att: IAtt, readonly value: unknown) {
        super(null, null, att);
        Object.defineProperty(this, "value", { writable: false, configurable: false });
    }
}

type Navigation = Pick<IPhysicsModel, "resolve" | "incoming" | "outgoing">;
type ReadAttribute = (id: string, attId: string) => unknown;

const generatedContract = Symbol.for(constructorKey);

// Check even unused transient constructors before opening a graph. A bundler
// can load two copies of graph-core with identical schemas but different prototypes.
function bindClasses(classes: IModelClasses, schema: PhysicsSchema, signature: string): IModelClasses {
    const signed = classes.schemaSignature !== undefined;
    const nodes = Object.freeze({ ...classes.nodes }), links = Object.freeze({ ...classes.links });
    for (const [table, base, name] of [[nodes, GraphNode, "GraphNode"], [links, GraphOLink, "GraphOLink"]] as const) {
        for (const [id, ctor] of Object.entries(table)) {
            const prototype = ctor?.prototype;
            const isLink = prototype === GraphOLink.prototype || prototype instanceof GraphOLink;
            if ((prototype !== base.prototype && !(prototype instanceof base)) || isLink !== (base === GraphOLink)) {
                throw new ModelError("INVALID_CONSTRUCTOR", id,
                    `Expected ${name} from the same @cyanmycelium/graph-core/graph module as the compiled model`);
            }
            // A client subclass inherits the contract of its generated base.
            const contract = Reflect.get(ctor, generatedContract) as { id: string; schemaSignature: string } | undefined;
            if (!contract) {
                if (!signed) continue;
                throw new ModelError("INVALID_CONSTRUCTOR", id, "Missing generated contract. Regenerate the client classes");
            }
            if (contract.id !== id) {
                throw new ModelError("INVALID_CONSTRUCTOR", id, "Constructor belongs to " + contract.id);
            }
            if (contract.schemaSignature !== (classes.schemaSignature ?? signature)) {
                throw new ModelError("CLASS_SCHEMA_MISMATCH", id, "Regenerate this constructor for the current schema");
            }
        }
    }
    // Hand-written partial tables retain the generic fallback for omitted types.
    if (signed) {
        for (const type of schema.definitions()) {
            if (type instanceof GraphAtt || schema.isAbstract(type)) continue;
            if (!Object.hasOwn(type instanceof GraphLink ? links : nodes, type.id)) {
                throw new ModelError("INVALID_CONSTRUCTOR", type.id, "Missing constructor in the generated registry");
            }
        }
    }
    return { schemaSignature: classes.schemaSignature, nodes, links };
}

class Model implements ISessionGraph {
    readonly id: string;
    readonly revision: number;
    readonly #items = new Map<string, INode>();
    readonly #fields = new Map<INode, Map<IAtt, Property | undefined>>();
    readonly #resources = new Map<string, IResourceRef>();
    readonly #schema: PhysicsSchema;
    readonly #layouts: ReadonlyMap<IClass, Layout>;
    readonly #classes?: IModelClasses;
    readonly #signature: string;
    #components: ReadonlyMap<string, string> = new Map();
    // Only native Child relations participate. A session layer shares the design's index.
    #parents?: Map<string, IOlink>;
    #revision?: Revision;
    #base?: Model;
    #sessionSource?: Model;
    #temporary: readonly IModelLink[] = [];
    #sessionRule?: SessionRule;

    private constructor(
        schema: PhysicsSchema, layouts: ReadonlyMap<IClass, Layout>,
        design: { id: string; revision: number }, classes?: IModelClasses,
    ) {
        this.id = design.id;
        this.revision = design.revision;
        this.#schema = schema;
        this.#layouts = layouts;
        this.#classes = classes;
        this.#signature = design instanceof Model ? design.#signature : schemaSignature(schema);
        if (design instanceof Model) {
            this.#components = design.#components;
            this.#sessionRule = design.#sessionRule;
        }
    }

    /** The only path from an unchecked document to a graph. */
    static compile(builder: PhysicsSchema, document: unknown): Model {
        const doc = readDocument(document);
        const schema = checkedSnapshot(builder);
        const design = new Model(schema, compileLayouts(schema), doc);
        design.#bindDesign(doc);
        design.#components = components(doc);
        for (const node of design.#items.values()) {
            const errors = checkInstance(node, schema.attributeKeys);
            if (errors.length) throw new ModelError("INVALID_INSTANCE", node.id, errors.join(", "));
        }
        design.#seal();
        design.#sessionRule = schema.compileBindings?.(design, design.#fields);
        for (const rule of schema.rules) rule(design);
        return design;
    }

    #bindDesign(doc: IModelDocument): void {
        for (const resource of doc.resources ?? []) {
            this.#checkId(resource.id);
            this.#resources.set(resource.id, resource);
        }
        for (const row of doc.nodes) this.#allocate(row, false, false);
        for (const row of doc.links) this.#allocate(row, true, false);
        for (const row of doc.properties ?? []) this.#own(row);
        this.#wire(doc.nodes);
        this.#wire(doc.links);
    }

    #parentLink(id: string): IOlink | undefined {
        return this.#parents?.get(id) ?? (this.#base && this.#base.#parentLink(id));
    }

    #connect(link: IOlink, ini: INode, fin: INode): void {
        // GraphNode.add replaces a local Child by disposing it. An immutable view must
        // reject a second parent before wiring, including one inherited from the design.
        if (isChildRelation(link)) {
            const previous = this.#parentLink(fin.id);
            if (previous) {
                throw new ModelError("MULTIPLE_PARENTS", fin.id,
                    `Conflicting Child relations ${previous.id} (${previous.class!.id}) and ${link.id} (${link.class!.id})`);
            }
            (this.#parents ??= new Map()).set(fin.id, link);
        }
        link.oini = ini;
        link.ofin = fin;
    }

    // Follow the completed hierarchy once, regardless of insertion order. A cycle
    // introduced by this layer must include at least one of its new Child edges.
    #checkHierarchy(): void {
        if (!this.#parents) return;
        const done = new Set<string>(), path = new Set<string>();
        for (const child of this.#parents.keys()) {
            let id = child;
            while (!done.has(id)) {
                const link = this.#parentLink(id);
                if (!link) break;
                if (path.has(id)) {
                    const chain = [...path];
                    const cycle = [...chain.slice(chain.indexOf(id)), id];
                    throw new ModelError("HIERARCHY_CYCLE", link.id, "Child hierarchy cycle " + cycle.join(" <- "));
                }
                path.add(id);
                id = link.oini!.id;
            }
            for (const visited of path) done.add(visited);
            path.clear();
        }
    }

    #wire(rows: readonly IModelNode[]): void {
        for (const row of rows) {
            const node = this.#require(row.id);
            if ("ini" in row) {
                const edge = row as IModelLink;
                this.#connect(node as IOlink, this.#endpoint(edge, edge.ini), this.#endpoint(edge, edge.fin));
            }
            this.#bindFields(node, row);
        }
    }

    #bindFields(node: INode, row: IModelNode): void {
        for (const [name, value] of Object.entries(row.values ?? {})) {
            this.#bind(node, name, value);
        }
        for (const [name, id] of Object.entries(row.refs ?? {})) {
            const property = this.#lookup(id);
            if (!(property instanceof Property)) {
                throw new ModelError("INVALID_REFERENCE", row.id, `Unknown property ${id}`);
            }
            this.#bind(node, name, property.value, property);
        }
        // Only the effective reference needs a descriptor. An inline value or a
        // materialized property can legitimately replace an unused default.
        for (const { att, id } of this.#layouts.get(node.class!)!.defaultResources) {
            if (!this.#fields.get(node)!.has(att) && !this.resource(id)) {
                throw new ModelError("RESOURCE_MISSING", node.id, "Unknown resource " + id + " for " + att.id);
            }
        }
    }

    #seal(): void {
        this.#checkHierarchy();
        this.#revision?.seal();
        // Freeze both adjacency lists before exposing any endpoint to a validation rule.
        for (const node of this.#items.values()) {
            Object.freeze(node.onsc());
            Object.freeze(node.opsc());
            Object.freeze(node);
        }
        Object.freeze(this);
    }

    #checkId(id: string): void {
        if (this.#items.has(id) || this.#resources.has(id) || this.#base?.resolve(id) || this.#base?.resource(id)) {
            throw new ModelError("DUPLICATE_ID", id, "Repeated instance or resource");
        }
    }

    #newInstance(type: IClass): INode {
        const link = type instanceof GraphLink;
        const table = link ? this.#classes?.links : this.#classes?.nodes;
        if (!table || !Object.hasOwn(table, type.id)) {
            return link ? new GraphOLink(undefined, undefined, type) : new GraphNode(null, null, type);
        }
        // Only the binder may allocate an unbound instance of a generated class.
        let item: GraphNode;
        try {
            item = link
                ? new (table[type.id] as typeof GraphOLink)(undefined, undefined, type)
                : new (table[type.id] as typeof GraphNode)(null, null, type);
        } catch (error) {
            throw new ModelError("INVALID_CONSTRUCTOR", type.id, error instanceof Error ? error.message : "Construction failed");
        }
        if (!(item instanceof GraphNode) || link !== (item instanceof GraphOLink) || item.class !== type) {
            throw new ModelError("INVALID_CONSTRUCTOR", type.id, "The base constructor must forward the graph definition");
        }
        return item;
    }

    #allocate(row: IModelNode, link: boolean, transient: boolean): void {
        this.#checkId(row.id);
        const type = this.#schema.definition(row.definition);
        if (!type || type instanceof GraphAtt || link !== (type instanceof GraphLink) || this.#schema.isAbstract(type)) {
            throw new ModelError("INVALID_DEFINITION", row.id, `Cannot instantiate ${row.definition} here`);
        }
        if (type instanceof GraphLink && transient !== this.#layouts.get(type)!.transient) {
            throw new ModelError("INVALID_LIFETIME", row.id, `Wrong lifetime for ${row.definition}`);
        }
        const item = this.#newInstance(type);
        item.id = row.id;
        this.#items.set(row.id, item);
        this.#fields.set(item, new Map());
    }

    #endpoint(row: IModelLink, id: string): INode {
        const node = this.#lookup(id);
        const link = this.#items.get(row.id) as IOlink;
        if (!node || (this.#transient(node) && !this.#transient(link))) {
            throw new ModelError("INVALID_ENDPOINT", row.id, `Unavailable endpoint ${id}`);
        }
        return node;
    }

    #transient(item: INode): boolean {
        return this.#layouts.get(item.class!)!.transient;
    }

    #own(row: IModelProperty): void {
        this.#checkId(row.id);
        const owner = this.#items.get(row.owner);
        const att = this.#schema.definition(row.att);
        if (!owner?.class || !this.#fields.has(owner) || this.#transient(owner) ||
            !(att instanceof GraphAtt) || !this.#layouts.get(owner.class)!.hierarchy.has(att.owner)) {
            throw new ModelError("INVALID_OWNER", row.id, `${row.att} does not belong to ${row.owner}`);
        }
        const property = new Property(owner, att, row.value);
        property.id = row.id;
        this.#items.set(row.id, property);
        this.#bind(owner, this.#schema.attributeKeys.get(att)!, row.value, property);
    }

    #bind(node: INode, name: string, value: unknown, property?: Property): void {
        const att = this.#layouts.get(node.class!)!.fields.get(name);
        const fields = this.#fields.get(node)!;
        if (!att || fields.has(att)) {
            throw new ModelError("INVALID_ATTRIBUTE", node.id, `Unknown or duplicate field ${name}`);
        }
        const options = this.#schema.options(att);
        if (options.derived && !this.#transient(node)) {
            throw new ModelError("DERIVED_ATTRIBUTE", node.id, att.id + " is only available during simulation");
        }
        if (property && property.att !== att) {
            const original = this.#schema.options(property.att);
            if (original.kind !== options.kind || original.unit !== options.unit) {
                throw new ModelError("INVALID_ALIAS", node.id, `Incompatible declaration for ${name}`);
            }
        }
        if (!matches(options.kind, value) || (options.validate && !options.validate(value))) {
            throw new ModelError("INVALID_VALUE", node.id, `Invalid value for ${att.id}`);
        }
        if (options.kind === "resource" && !this.resource(value as string)) {
            throw new ModelError("RESOURCE_MISSING", node.id, `Unknown resource ${value}`);
        }
        this.#store(node, att, value, property);
    }

    #store(node: INode, att: IAtt, value: unknown, property?: Property): void {
        freezeData(value);
        this.#fields.get(node)!.set(att, property);
        const name = this.#schema.attributeKeys.get(att)!;
        // Even an explicit alias can use a data field. Both bindings share the same frozen value.
        Object.defineProperty(node, name, { value });
    }

    #lookup(id: string): INode | undefined {
        const item = this.#items.get(id);
        if (item || !this.#base) return item;
        return this.#revision ? this.#revision.resolve(id) : this.#base.#lookup(id);
    }

    #require(id: string): INode {
        const item = this.#lookup(id);
        if (!item) throw new ModelError("UNKNOWN_INSTANCE", id, "Instance not found");
        return item;
    }

    // All published graph items have a stable string id. Native builder ids are optional.
    definition(id: string): IDefinitionView | undefined {
        return this.#schema.definition(id) as IDefinitionView | undefined;
    }

    resolve(id: string): IInstanceView | undefined {
        return this.#lookup(id) as IInstanceView | undefined;
    }

    definitionId(id: string): string {
        if (this.#base && !this.#items.has(id)) return this.#base.definitionId(id);
        return this.#require(id).class!.id;
    }

    isA(id: string, definitionId: string): boolean {
        const item = this.#items.get(id);
        if (!item && this.#base) return this.#base.isA(id, definitionId);
        const expected = this.#schema.definition(definitionId);
        return !!item?.class && !!expected && this.#layouts.get(item.class)!.hierarchy.has(expected);
    }

    instances(definitionId: string): readonly IInstanceView[] {
        const local = [...this.#items.values()].filter(item => this.isA(item.id, definitionId)) as readonly IInstanceView[];
        const type = this.#schema.definition(definitionId);
        if (!this.#base || !type || this.#layouts.get(type)?.transient) return local;
        return [...this.#base.instances(definitionId).map(item => this.resolve(item.id)!), ...local];
    }

    incoming(id: string, linkId?: string): readonly IRelationView[] {
        return this.#relations(id, "opsc", linkId);
    }

    outgoing(id: string, linkId?: string): readonly IRelationView[] {
        return this.#relations(id, "onsc", linkId);
    }

    #relations(id: string, direction: "onsc" | "opsc", linkId?: string): readonly IRelationView[] {
        const type = linkId === undefined ? undefined : this.#schema.definition(linkId);
        // A transient LINK cannot specialize a persistent one. Filter permanent adjacency on the
        // design before projecting results, without constructing the queried node or unrelated LINKs.
        if (this.#revision && type instanceof GraphLink && !this.#layouts.get(type)!.transient && !this.#items.has(id)) {
            const result: IOlink[] = [];
            for (const link of this.#base!.#require(id)[direction]()) {
                if (this.#layouts.get(link.class!)!.hierarchy.has(type)) {
                    result.push(this.#revision.view(link) as IOlink);
                }
            }
            return result as readonly IRelationView[];
        }
        const node = this.#require(id);
        if (linkId === undefined) return node[direction]() as readonly IRelationView[];
        if (!type) return [];
        return node[direction](link => this.#layouts.get(link.class!)!.hierarchy.has(type)) as readonly IRelationView[];
    }

    ends(id: string): { ini: string; fin: string } {
        if (this.#base && !this.#items.has(id)) return this.#base.ends(id);
        const link = this.#require(id);
        if (!(link instanceof GraphOLink) || !link.oini || !link.ofin) {
            throw new ModelError("INVALID_LINK", id, "Expected a connected relation");
        }
        return { ini: link.oini.id, fin: link.ofin.id };
    }

    getProperty<T>(id: string, attId: string): T | undefined {
        if (this.#base && !this.#items.has(id)) return this.#base.getProperty<T>(id, attId);
        const att = this.#schema.definition(attId);
        const item = this.#require(id);
        if (!(att instanceof GraphAtt) || !item.class || !this.#layouts.get(item.class)!.hierarchy.has(att.owner)) return undefined;
        if (!this.#fields.get(item)?.has(att)) return this.#schema.options(att).defaultValue as T | undefined;
        return Reflect.get(item, this.#schema.attributeKeys.get(att)!) as T;
    }

    propertyId(id: string, attId: string): string | undefined {
        if (this.#base && !this.#items.has(id)) return this.#base.propertyId(id, attId);
        const att = this.#schema.definition(attId);
        return att instanceof GraphAtt ? this.#fields.get(this.#require(id))?.get(att)?.id : undefined;
    }

    resource(id: string): IResourceRef | undefined {
        if (this.#base) return this.#base.resource(id);
        const ref = this.#resources.get(id);
        return ref && { ...ref, shape: [...ref.shape] };
    }

    #describe(item: INode): IModelNode {
        const row: IModelNode = { id: item.id, definition: item.class!.id };
        for (const [att, property] of this.#fields.get(item)!) {
            const name = this.#schema.attributeKeys.get(att)!;
            if (!property) {
                (row.values ??= {})[name] = copyData(Reflect.get(item, name), item.id);
            } else if (property.owner !== item || property.att !== att) {
                (row.refs ??= {})[name] = property.id;
            }
        }
        return row;
    }

    toDocument(): IModelDocument {
        if (this.#base) return this.#base.toDocument();
        if (this.#sessionSource) return this.#sessionSource.toDocument();
        const doc: IModelDocument = { id: this.id, revision: this.revision, nodes: [], links: [] };
        for (const item of this.#items.values()) {
            if (this.#transient(item)) continue;
            if (item instanceof Property) {
                (doc.properties ??= []).push({
                    id: item.id, owner: item.owner.id, att: item.att.id, value: copyData(item.value, item.id),
                });
            } else if (item instanceof GraphOLink) {
                doc.links.push({ ...this.#describe(item), ...this.ends(item.id) });
            } else {
                doc.nodes.push(this.#describe(item));
            }
        }
        if (this.#resources.size) doc.resources = [...this.#resources.keys()].map(id => this.resource(id)!);
        return doc;
    }

    // Copy resolved instances directly. All declarations, keys, aliases and endpoints are already known.
    #copyLocal(copy: Model): void {
        for (const [id, resource] of this.#resources) copy.#resources.set(id, resource);
        const local = (node: INode) => copy.#require(node.id);
        // A materialized property always follows its owner in the compiled graph.
        for (const [id, item] of this.#items) {
            let target: INode;
            if (item instanceof Property) {
                const value = copyData(item.value, id);
                target = new Property(local(item.owner), item.att, value);
            } else {
                target = copy.#newInstance(item.class!);
                copy.#fields.set(target, new Map());
            }
            target.id = id;
            copy.#items.set(id, target);
        }
        for (const [item, fields] of this.#fields) {
            const target = local(item);
            if (item instanceof GraphOLink) {
                copy.#connect(target as IOlink, local(item.oini!), local(item.ofin!));
            }
            for (const [att, property] of fields) {
                if (property) {
                    const owned = local(property) as Property;
                    copy.#store(target, att, owned.value, owned);
                } else {
                    const key = this.#schema.attributeKeys.get(att)!;
                    copy.#store(target, att, copyData(Reflect.get(item, key), item.id));
                }
            }
        }
    }

    #copy(classes?: IModelClasses): Model {
        if (classes?.schemaSignature !== undefined && classes.schemaSignature !== this.#signature) {
            throw new ModelError("CLASS_SCHEMA_MISMATCH", this.id, "Regenerate the classes for this schema");
        }
        // Keep the layer boundary so a subsequent addition still sees all previous transient links.
        const copy = this.#base
            ? this.#base.clone(classes).#layer(this.#temporary)
            : new Model(this.#schema, this.#layouts, this,
                classes ? bindClasses(classes, this.#schema, this.#signature) : this.#classes);
        this.#copyLocal(copy);
        copy.#sessionSource = this.#sessionSource;
        return copy;
    }

    clone(classes?: IModelClasses): Model {
        const copy = this.#copy(classes);
        copy.#seal();
        return copy;
    }

    // Share frozen, already bound values. Only the local adjacency and endpoint identities change.
    #project(item: INode, owner: (id: string) => INode, read?: ReadAttribute): INode {
        if (item instanceof Property) {
            const property = new Property(item.owner, item.att, item.value);
            property.id = item.id;
            Object.defineProperty(property, "owner", { get: () => owner(item.owner.id) });
            return property;
        }
        const fields = this.#fields.get(item);
        if (!fields && this.#base) return this.#base.#project(this.#base.#require(item.id), owner);
        const target = this.#newInstance(item.class!);
        target.id = item.id;
        for (const att of fields!.keys()) {
            const name = this.#schema.attributeKeys.get(att)!;
            Object.defineProperty(target, name, { value: read?.(item.id, att.id) ?? Reflect.get(item, name) });
        }
        return target;
    }

    #layer(rows: readonly IModelLink[]): Model {
        const copy = new Model(this.#schema, this.#layouts, this, this.#classes);
        copy.#base = this;
        if (rows.length) {
            copy.#temporary = rows;
            const owner = (id: string) => copy.#require(id);
            copy.#revision = new Revision(rows, this.#components, id => this.#lookup(id), item => this.#project(item, owner));
        }
        return copy;
    }

    // Keep an already bound topology and create only the instances actually
    // visited in this view. The identity map belongs to this view exclusively.
    projectValues(read: ReadAttribute): Navigation {
        const owner = (id: string): INode => view.resolve(id)!;
        const view = new Revision(this.#revision ?? this.#temporary, this.#components, id => this.#lookup(id),
            item => this.#project(item, owner, read));
        view.seal();
        const project = (link: IRelationView) => view.view(link as IOlink) as IOlink as IRelationView;
        return {
            resolve: id => view.resolve(id) as IInstanceView | undefined,
            incoming: (id, type) => this.incoming(id, type).map(project),
            outgoing: (id, type) => this.outgoing(id, type).map(project),
        };
    }

    sessionKey(definition: string, name: string): string {
        const att = this.#schema.definition(definition + "." + name) as IAtt | undefined;
        return att ? this.#schema.attributeKeys.get(att) ?? name : name;
    }

    // A proposed LINK has no instance yet. Restrict its key to the actual inherited declaration.
    sessionLinkKey(definition: string, owner: string, name: string): string | undefined {
        const type = this.#schema.definition(definition);
        const base = this.#schema.definition(owner);
        if (!(type instanceof GraphLink) || !base || !this.#layouts.get(type)!.hierarchy.has(base)) return undefined;
        return this.sessionKey(owner, name);
    }

    /** Complete the session copy before sealing its native nodes and adjacency lists. */
    withImplicitFields(nodes: readonly IModelNode[], links: readonly IModelLink[], classes?: IModelClasses): Model {
        const copy = this.#copy(classes);
        if (nodes.length) {
            copy.#sessionSource = this;
            const rows = [...nodes, ...links].map(row => {
                copy.#allocate(row, "ini" in row, false);
                if (!row.values) return row;
                const values: Record<string, unknown> = {};
                for (const [name, value] of Object.entries(row.values)) {
                    values[this.sessionKey(row.definition, name)] = value;
                }
                return { ...row, values };
            });
            copy.#wire(rows);
            const added = new Map(rows.map(row => {
                const item = copy.#require(row.id);
                return [item, copy.#fields.get(item)!] as const;
            }));
            bindImplicitFields(added, copy.#layouts);
            // A medium and its domain already share a component via occupies.
            // Extend that component so all navigation paths see the same field
            // instance even while a temporary contact targets its owner.
            const groups = new Map(this.#components);
            for (const { id, ini, fin } of links) {
                const owner = this.#items.has(ini) ? ini : fin;
                const root = this.#components.get(owner) ?? owner;
                groups.set(ini === owner ? fin : ini, root);
                groups.set(id, root);
            }
            copy.#components = groups;
        }
        copy.#seal();
        return copy;
    }

    /** Include owned properties, without extending the scope to the owners of foreign aliases. */
    includeOwned(id: string, members: Set<string>): void {
        const item = this.#items.get(id);
        if (!item) return this.#base?.includeOwned(id, members);
        const fields = this.#fields.get(item);
        if (!fields) return;
        for (const value of fields.values()) if (value?.owner === item) members.add(value.id);
    }

    /** A session can only add adjacency to components containing one of its members. */
    independentOf(members: ReadonlySet<string>): (id: string) => boolean {
        const roots = new Set<string>();
        for (const id of members) roots.add(this.#components.get(id) ?? id);
        // Unknown IDs may belong to a new temporary relation. Resolve those on the live revision.
        return id => !roots.has(this.#components.get(id) ?? id) && this.#lookup(id) !== undefined;
    }

    withSessionLinks(links: readonly IModelLink[]): IPhysicsModel {
        return this.attach(readLinks(links));
    }

    // Check discarded contributions in isolation. Their endpoints can span two generations
    // of a patch, but only surviving LINKs participate in cardinalities and interactions.
    checkRetired(rows: readonly IModelLink[], endpoints: readonly IModelLink[]): void {
        // Resolve both ends without using GraphOLink setters. These proposals never
        // belong to the same hierarchy and must not mutate adjacency, even in a draft.
        const draft = this.#layer([]);
        for (const row of endpoints) draft.#allocate(row, true, true);
        for (const row of rows) draft.#allocate(row, true, true);
        for (const row of rows) {
            const link = draft.#require(row.id) as IOlink;
            const ini = draft.#endpoint(row, row.ini), fin = draft.#endpoint(row, row.fin);
            draft.#bindFields(link, row);
            checkLinkShape(link, draft.#fields.get(link)!, this.#layouts, ini, fin);
        }
    }

    /** Internal entry for contributions already detached from their evaluator. */
    attach(rows: readonly IModelLink[]): Model {
        if (!rows.length) return this.clone();
        const copy = this.#revision ? this.#base!.#layer([...this.#temporary, ...rows]) : this.#layer(rows);
        if (this.#revision) this.#copyLocal(copy);
        for (const row of rows) copy.#allocate(row, true, true);
        copy.#wire(rows);
        const added = new Map(rows.map(row => {
            const link = copy.#require(row.id) as IOlink;
            return [link, copy.#fields.get(link)!] as const;
        }));
        copy.#seal();
        bindSessionLinks(added, copy.#layouts);
        copy.#sessionRule?.(copy, added);
        return copy;
    }
}

/** @internal Inspect a proposed inline or aliased ATT without binding a partial session graph. */
export function sessionLinkValue(design: ISessionGraph, row: IModelLink, owner: string, name: string): unknown {
    const key = design.sessionLinkKey(row.definition, owner, name);
    if (!key) return undefined;
    const ref = row.refs?.[key];
    return ref === undefined ? row.values?.[key] : (design.resolve(ref) as Property | undefined)?.value;
}

// Collect the field bindings on the already frozen design. The session can then
// instantiate each native constructor just once, including any implicit fields.
const sessionSources = new WeakMap<ICompiledModel, ISessionGraph>();

/** @internal Resolve the design without running client constructors before fields are known. */
export function sessionSource(compiled: ICompiledModel): IPhysicsModel {
    return sessionSources.get(compiled) ?? compiled.instantiate();
}

const operations = [
    "withImplicitFields", "includeOwned", "independentOf", "sessionKey", "sessionLinkKey",
    "attach", "checkRetired", "projectValues",
] as const satisfies readonly (keyof ISessionGraph)[];

function supportsSession(graph: IPhysicsModel): graph is ISessionGraph {
    return operations.every(key => typeof (graph as Partial<ISessionGraph>)[key] === "function");
}

/** @internal A read-only adapter may delegate clone to the graph that owns the compiled indexes. */
export function sessionGraph(design: IPhysicsModel): ISessionGraph {
    if (supportsSession(design)) return design;
    const graph = design.clone();
    if (supportsSession(graph)) return graph;
    throw new ModelError("UNSUPPORTED_SESSION_MODEL", design.id,
        "Expected an ISessionGraph or an adapter whose clone returns one");
}

/** @internal Resolve the additional fields available to a classical session. */
export function bindSessionScope(
    design: IPhysicsModel, rows: readonly IModelNode[], links: readonly IModelLink[],
    members: Set<string>, classes?: IModelClasses,
) {
    const graph = sessionGraph(design).withImplicitFields(rows, links, classes);
    if (!supportsSession(graph)) throw new ModelError("UNSUPPORTED_SESSION_MODEL", design.id, "Incomplete session graph");
    for (const row of [...rows, ...links]) {
        if (!graph.isA(row.id, row.definition)) {
            throw new ModelError("INVALID_INSTANCE", row.id, "Missing session instance of " + row.definition);
        }
    }
    // Visiting later additions to the set closes the scope over local relations, including LINK to LINK.
    for (const id of members) {
        const item = graph.resolve(id);
        if (!item) continue;
        graph.includeOwned(id, members);
        for (const link of item.onsc()) if (members.has(link.ofin!.id)) members.add(link.id);
        for (const link of item.opsc()) if (members.has(link.oini!.id)) members.add(link.id);
    }
    return { design: graph, independent: graph.independentOf(members) };
}

/** Compile a design once. The result can instantiate independent graphs without running design checks again. */
export function compileModel(schema: PhysicsSchema, document: unknown): ICompiledModel {
    const design = Model.compile(schema, document);
    const compiled = Object.freeze({
        id: design.id, revision: design.revision,
        instantiate: (classes?: IModelClasses) => design.clone(classes),
    });
    sessionSources.set(compiled, design);
    return compiled;
}

/** Design-time convenience for compiling a document and returning its first resolved graph. */
export function loadModel(schema: PhysicsSchema, document: unknown): IPhysicsModel {
    return Model.compile(schema, document);
}
