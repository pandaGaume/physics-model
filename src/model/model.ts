/**
 * Compiles a design into an immutable graph, resolving endpoints, native fields and explicit aliases.
 * Instances and session layers reuse the compiled indexes and keep transient links out of design exports.
 */

import {
    GraphAtt, GraphLink, GraphNode, GraphOLink, checkInstance,
    type IAtt, type IClass, type INode, type IOlink, type IProperty,
} from "@cyanmycelium/graph-core/graph";
import {
    freezeData, type ICompiledModel, ModelError, type IModelDocument, type IModelLink, type IModelNode,
    type IDefinitionView, type IInstanceView, type IModelClasses, type IRelationView,
    type IModelProperty, type IPhysicsModel, type IResourceRef,
} from "./contracts.js";
import { copyData, readDocument, readLinks } from "./document.js";
import { bindSessionLinks, compileLayouts, type Layout } from "./layout.js";
import { matches, type PhysicsSchema, type SessionRule } from "./schema.js";
import { schemaSignature } from "./signature.js";
import { components, Revision } from "./revision.js";

class Property extends GraphNode implements IProperty {
    constructor(readonly owner: INode, readonly att: IAtt, readonly value: unknown) {
        super(null, null, att);
        Object.defineProperty(this, "value", { writable: false, configurable: false });
    }
}

class Model implements IPhysicsModel {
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
    #revision?: Revision;
    #base?: Model;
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
        const schema = builder.snapshot();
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

    #wire(rows: readonly IModelNode[]): void {
        for (const row of rows) {
            const node = this.#require(row.id);
            if ("ini" in row) {
                const link = node as IOlink;
                const edge = row as IModelLink;
                link.oini = this.#endpoint(edge, edge.ini);
                link.ofin = this.#endpoint(edge, edge.fin);
            }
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
        }
    }

    #seal(): void {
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
        return this.#require(id).opsc(link => linkId === undefined || this.isA(link.id, linkId)) as readonly IRelationView[];
    }

    outgoing(id: string, linkId?: string): readonly IRelationView[] {
        return this.#require(id).onsc(link => linkId === undefined || this.isA(link.id, linkId)) as readonly IRelationView[];
    }

    ends(id: string): { ini: string; fin: string } {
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
                const link = target as IOlink;
                link.oini = local(item.oini!);
                link.ofin = local(item.ofin!);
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

    clone(classes?: IModelClasses): Model {
        if (classes?.schemaSignature !== undefined && classes.schemaSignature !== this.#signature) {
            throw new ModelError("CLASS_SCHEMA_MISMATCH", this.id, "Regenerate the classes for this schema");
        }
        const constructors = classes ? {
            schemaSignature: classes.schemaSignature,
            nodes: Object.freeze({ ...classes.nodes }),
            links: Object.freeze({ ...classes.links }),
        } : this.#classes;
        // Keep the layer boundary so a subsequent addition still sees all previous transient links.
        const copy = this.#base
            ? this.#base.clone(classes).#layer(this.#temporary)
            : new Model(this.#schema, this.#layouts, this, constructors);
        this.#copyLocal(copy);
        copy.#seal();
        return copy;
    }

    // Share frozen, already bound values. Only the local adjacency and endpoint identities change.
    #project(item: INode, revision: Model): INode {
        if (item instanceof Property) {
            const property = new Property(item.owner, item.att, item.value);
            property.id = item.id;
            Object.defineProperty(property, "owner", { get: () => revision.#require(item.owner.id) });
            return property;
        }
        const fields = this.#fields.get(item);
        if (!fields && this.#base) return this.#base.#project(item, revision);
        const target = this.#newInstance(item.class!);
        target.id = item.id;
        for (const att of fields!.keys()) {
            const name = this.#schema.attributeKeys.get(att)!;
            Object.defineProperty(target, name, { value: Reflect.get(item, name) });
        }
        return target;
    }

    #layer(rows: readonly IModelLink[]): Model {
        const copy = new Model(this.#schema, this.#layouts, this, this.#classes);
        copy.#base = this;
        if (rows.length) {
            copy.#temporary = rows;
            copy.#revision = new Revision(rows, this.#components, id => this.#lookup(id), item => this.#project(item, copy));
        }
        return copy;
    }

    sessionKey(definition: string, name: string): string {
        const att = this.#schema.definition(definition + "." + name) as IAtt | undefined;
        return att ? this.#schema.attributeKeys.get(att) ?? name : name;
    }

    /** Bind synthetic fields once per session, outside the persisted design. */
    withImplicitFields(rows: readonly IModelNode[]): Model {
        if (!rows.length) return this;
        const copy = this.#layer([]);
        for (const row of rows) {
            copy.#allocate(row, false, false);
            const node = copy.#require(row.id);
            for (const [name, value] of Object.entries(row.values!)) {
                const att = this.#schema.definition(row.definition + "." + name) as IAtt;
                copy.#bind(node, this.#schema.attributeKeys.get(att)!, value);
            }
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

    withSessionLinks(links: readonly IModelLink[]): IPhysicsModel {
        return this.attach(readLinks(links));
    }

    /** Internal entry for contributions already detached from their evaluator. */
    attach(rows: readonly IModelLink[]): IPhysicsModel {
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

/** @internal Look up the compiled native key of an ATT when constructing session rows. */
export function sessionKey(design: IPhysicsModel, definition: string, name: string): string {
    return design instanceof Model ? design.sessionKey(definition, name) : name;
}

/** @internal Resolve the additional fields available to a classical session. */
export function bindSessionScope(
    design: IPhysicsModel, rows: readonly IModelNode[], members: Set<string>,
): IPhysicsModel {
    const graph = design instanceof Model ? design.withImplicitFields(rows) : design;
    // Visiting later additions to the set closes the scope over local relations, including LINK to LINK.
    for (const id of members) {
        const item = graph.resolve(id);
        if (!item) continue;
        if (graph instanceof Model) graph.includeOwned(id, members);
        for (const link of item.onsc()) if (members.has(link.ofin!.id)) members.add(link.id);
        for (const link of item.opsc()) if (members.has(link.oini!.id)) members.add(link.id);
    }
    return graph;
}

/** @internal Bind rows already copied by readLinks at the evaluator boundary. */
export function attachSessionLinks(design: IPhysicsModel, rows: readonly IModelLink[]): IPhysicsModel {
    return design instanceof Model ? design.attach(rows) : design.withSessionLinks(rows);
}

/** Compile a design once. The result can instantiate independent graphs without running design checks again. */
export function compileModel(schema: PhysicsSchema, document: unknown): ICompiledModel {
    const design = Model.compile(schema, document);
    return Object.freeze({
        id: design.id, revision: design.revision,
        instantiate: (classes?: IModelClasses) => design.clone(classes),
    });
}

/** Design-time convenience for compiling a document and returning its first resolved graph. */
export function loadModel(schema: PhysicsSchema, document: unknown): IPhysicsModel {
    return Model.compile(schema, document);
}
