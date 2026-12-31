/**
 * Defines the public data contracts for design documents, resources and compiled graphs.
 * The interfaces separate serializable input from graph navigation and instance creation.
 */

import type { GraphNode, GraphOLink, IMcpGrammar } from "@cyanmycelium/graph-core/graph";

/** A persisted value with its own identity, owned by exactly one node or relation. */
export interface IModelProperty {
    /** Unique property instance identifier. */
    id: string;
    /** Identifier of the original instance declaring this value. */
    owner: string;
    /** Fully qualified attribute declaration, including its declaring class or link. */
    att: string;
    /** Initial value, encoded as finite JSON data. */
    value: unknown;
}

/** One design object. An attribute is either inline, owned by identity or an alias. */
export interface IModelNode {
    /** Stable instance identifier, separate from the definition identifier. */
    id: string;
    /** Fully qualified class or link definition. */
    definition: string;
    /** Inline initial values keyed by the generated name, qualified for homonyms. */
    values?: Record<string, unknown>;
    /** References keyed by the generated name, pointing to property ids. */
    refs?: Record<string, string>;
}

/** Directed relation. Either endpoint may itself be a relation. */
export interface IModelLink extends IModelNode {
    /** Source instance identifier. */
    ini: string;
    /** Target instance identifier. */
    fin: string;
}

/** Description of a versioned resource. Its binary contents live outside the document. */
export interface IResourceRef {
    /** Resource identifier within this model. */
    id: string;
    /** Encoding understood by the consuming specialization. */
    codec: string;
    /** Scalar storage type. */
    dtype: string;
    /** Extent of each axis in storage order. */
    shape: number[];
    /** Revision of the referenced content. */
    revision: number;
    /** Optional content fingerprint. */
    digest?: string;
}

/** Design data shared across domains. The consuming domain selects its own root. */
export interface IModelDocument {
    /** Identity of the model. */
    id: string;
    /** Nonnegative design revision, independent of physical time. */
    revision: number;
    /** Persisted objects. Array order carries no semantics. */
    nodes: IModelNode[];
    /** Persisted relations, including their attribute values. */
    links: IModelLink[];
    /** Canonical values with identities. */
    properties?: IModelProperty[];
    /** External data descriptors. */
    resources?: IResourceRef[];
}

/** Read access to a CLASS and the declarations local to it. */
export interface IDefinitionView {
    readonly id: string;
    readonly metadata?: {
        readonly name?: string;
        /** Default MCP guidance for clients without a matching locale. */
        readonly grammar?: Readonly<IMcpGrammar>;
        /** Complete translations selected by graph-core's grammarFor. */
        readonly grammars?: Readonly<Record<string, Readonly<IMcpGrammar>>>;
        /** Immutable declaration metadata, including the SI units of structured parameters. */
        readonly extensions?: Readonly<Record<string, unknown>>;
    };
    readonly extends?: readonly IDefinitionView[];
    /** Fields declared on this definition. */
    atts(filter?: (att: IAttributeView) => boolean): readonly IAttributeView[];
    /** LINK declarations starting at this definition. */
    nsc(filter?: (link: ILinkDefinitionView) => boolean): readonly ILinkDefinitionView[];
    /** LINK declarations ending at this definition. */
    psc(filter?: (link: ILinkDefinitionView) => boolean): readonly ILinkDefinitionView[];
}

/** An ATT retains its declaring CLASS or LINK. */
export interface IAttributeView extends IDefinitionView {
    readonly owner: IDefinitionView;
    /** Declaring owner and local name, independent of the path used to inherit this field. */
    readonly qualifiedName?: string;
    readonly required?: boolean;
}

/** Endpoints and multiplicities of a LINK declaration. */
export interface ILinkDefinitionView extends IDefinitionView {
    readonly ini: IDefinitionView;
    readonly fin: IDefinitionView;
    readonly minOut?: number;
    readonly maxOut?: number;
    readonly minIn?: number;
    readonly maxIn?: number;
}

/** The same immutable instance is returned along every path within one model. */
export interface IInstanceView {
    readonly id: string;
    readonly class?: IDefinitionView;
    /** Outgoing relations, optionally selected by a predicate. */
    onsc(filter?: (link: IRelationView) => boolean): readonly IRelationView[];
    /** Incoming relations, optionally selected by a predicate. */
    opsc(filter?: (link: IRelationView) => boolean): readonly IRelationView[];
}

/** Read access to a directed relation, including relations between relations. */
export interface IRelationView extends IInstanceView {
    readonly class?: ILinkDefinitionView;
    readonly oini: IInstanceView | null;
    readonly ofin: IInstanceView | null;
}

/**
 * Constructors exported by a generated module, indexed by schema definition ID.
 * The registry and the compiler must share the same graph-core base constructors.
 */
export interface IModelClasses {
    /**
     * A generated table covers every concrete CLASS and LINK. Each generated
     * constructor carries the same signature and its declaration ID. Omit the
     * table signature for a hand-written partial registry.
     */
    readonly schemaSignature?: string;
    /** CLASS constructors receive the definition before adjacency is bound. */
    readonly nodes: Readonly<Record<string, abstract new (...args: never[]) => GraphNode>>;
    /** LINK constructors receive the definition before endpoints are bound. */
    readonly links: Readonly<Record<string, abstract new (...args: never[]) => GraphOLink>>;
}

/** A validated, reusable design. Instances share frozen definitions and own their graph data. */
export interface ICompiledModel {
    /** Design identifier at compilation time. */
    readonly id: string;
    /** Design revision at compilation time. */
    readonly revision: number;
    /** Create an independent runtime graph, optionally using the classes generated for this schema. */
    instantiate(classes?: IModelClasses): IPhysicsModel;
}

/** Read access to a resolved, immutable design and its session relations. */
export interface IPhysicsModel {
    /** Identity of the loaded design. */
    readonly id: string;
    /** Design revision shared by all session views of this design. */
    readonly revision: number;
    /** Look up a shared CLASS, LINK or ATT declaration. */
    definition(id: string): IDefinitionView | undefined;
    /** Resolve an object, relation or identifiable property. */
    resolve(id: string): IInstanceView | undefined;
    /** Get the canonical definition id of an existing instance. */
    definitionId(id: string): string;
    /** Test for a definition or its specializations. */
    isA(id: string, definitionId: string): boolean;
    /** Select instances of a definition and its specializations. */
    instances(definitionId: string): readonly IInstanceView[];
    /** Read relations starting here, optionally filtered by declaration including specializations. */
    outgoing(id: string, linkId?: string): readonly IRelationView[];
    /** Read relations ending here, optionally filtered by declaration including specializations. */
    incoming(id: string, linkId?: string): readonly IRelationView[];
    /** Return the two endpoint identifiers of a resolved relation. */
    ends(id: string): { ini: string; fin: string };
    /** Read a value by full attribute id. An absent value yields undefined. */
    getProperty<T = unknown>(id: string, attId: string): T | undefined;
    /** Return the canonical id behind a shared or owned value, if materialized. */
    propertyId(id: string, attId: string): string | undefined;
    /** Resolve a resource descriptor by id. */
    resource(id: string): IResourceRef | undefined;
    /** Export an independent design document, excluding all transient relations. */
    toDocument(): IModelDocument;
    /** Rebuild an independent graph including transient relations. */
    clone(): IPhysicsModel;
    /** Return an independent view extended with transient relations. */
    withSessionLinks(links: readonly IModelLink[]): IPhysicsModel;
}

/**
 * Operations supplied by a compiled graph to the classical session. An adapter
 * may expose these directly or return a session-capable graph from clone().
 * Row arguments here have already been detached at the evaluator boundary.
 */
export interface ISessionGraph extends IPhysicsModel {
    /** Construct the session once, including implicit fields and their domain and owner relations. */
    withImplicitFields(nodes: readonly IModelNode[], links: readonly IModelLink[], classes?: IModelClasses): ISessionGraph;
    /** Extend the local scope with properties owned by a member. */
    includeOwned(id: string, members: Set<string>): void;
    /** Select instances whose adjacency cannot be affected by this session. */
    independentOf(members: ReadonlySet<string>): (id: string) => boolean;
    /** Resolve the native key of an ATT from its declaring type and name. */
    sessionKey(definition: string, name: string): string;
    /** Resolve a key only if the proposed relation inherits the specified ATT. */
    sessionLinkKey(definition: string, owner: string, name: string): string | undefined;
    /** Bind detached temporary relations and check their local constraints. */
    attach(rows: readonly IModelLink[]): ISessionGraph;
    /** Check proposals whose targets are being retired in the same step. */
    checkRetired(rows: readonly IModelLink[], endpoints: readonly IModelLink[]): void;
    /** Navigate a bound topology using native values for this revision. */
    projectValues(read: (id: string, attId: string) => unknown): Pick<IPhysicsModel, "resolve" | "incoming" | "outgoing">;
}

/** A design rule runs once during compilation, after reference resolution. */
export type ModelRule = (model: IPhysicsModel) => void;

/** Validation error identifying the offending definition, instance or document section. */
export class ModelError extends Error {
    /** Machine-readable category. */
    readonly code: string;
    /** Identifier of the affected object. */
    readonly subjectId: string;

    /** Include the subject in the human-readable diagnostic too. */
    constructor(code: string, subjectId: string, message: string) {
        super(`${subjectId}: ${message}`);
        this.name = "ModelError";
        this.code = code;
        this.subjectId = subjectId;
    }
}

/** @internal Model errors may originate in a separately loaded copy of the compiler. */
export function isModelError(error: unknown): error is ModelError {
    return error instanceof ModelError || (error instanceof Error && error.name === "ModelError" &&
        "code" in error && typeof error.code === "string" && "subjectId" in error && typeof error.subjectId === "string");
}

/** Freeze detached metadata and structured field values, including their nested data. */
export function freezeData(value: unknown): void {
    if (value && typeof value === "object" && !Object.isFrozen(value)) {
        Object.freeze(value);
        for (const child of Object.values(value)) freezeData(child);
    }
}

/** Resolve a nested resource reference against the canonical descriptor in this design. */
export function resolveResource(model: IPhysicsModel, subjectId: string, value: unknown): IResourceRef {
    const row = value as Partial<IResourceRef> | null;
    const id = typeof value === "string" ? value : row?.id;
    const ref = typeof id === "string" ? model.resource(id) : undefined;
    if (!ref) throw new ModelError("RESOURCE_MISSING", subjectId, "Expected a registered resource");
    if (typeof value !== "string" && (row?.codec !== ref.codec || row.dtype !== ref.dtype ||
        row.revision !== ref.revision || row.digest !== ref.digest || !Array.isArray(row.shape) ||
        row.shape.length !== ref.shape.length || row.shape.some((size, index) => size !== ref.shape[index]))) {
        throw new ModelError("INVALID_RESOURCE", subjectId, "Resource descriptor disagrees with " + ref.id);
    }
    return ref;
}
