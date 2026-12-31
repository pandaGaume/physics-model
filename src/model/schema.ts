/**
 * Builds an extensible catalogue on graph-core declarations and records the model's constraints.
 * Compilation takes an isolated snapshot so later edits cannot change an active session.
 */

import {
    GraphAtt, GraphClass, GraphLink, GraphOLink, checkSchema, isA,
    type IAtt, type IClass, type ILink, type INode, type IProperty,
} from "@cyanmycelium/graph-core/graph";
import { freezeData, ModelError, type IPhysicsModel, type ModelRule } from "./contracts.js";
import { resolveAttributeKeys } from "./attribute-keys.js";

/** JSON data representation for one attribute declaration. A resource value is an id. */
export type AttributeKind = "string" | "boolean" | "number" | "integer" | "object" | "array" | "resource" | "fieldValue";

/** Value constraints supplementing the native required flag of a graph attribute. */
export interface IAttributeOptions {
    /** Storage representation. */
    readonly kind: AttributeKind;
    /** Require a non-null value on each applicable instance. */
    readonly required?: boolean;
    /** Read-only property of a session. A design cannot provide an initial binding. */
    readonly derived?: boolean;
    /** Implicit design value when the field is omitted. Never serialized as an explicit binding. */
    readonly defaultValue?: number | string | boolean | readonly number[];
    /** SI unit of this value when applicable. */
    readonly unit?: string;
    /** Additional constraint, evaluated only after the kind check. */
    readonly validate?: (value: unknown) => boolean;
}

/** Validate the declared JSON representation before any domain-specific check. */
export function matches(kind: AttributeKind, value: unknown): boolean {
    switch (kind) {
        case "integer": return Number.isSafeInteger(value);
        case "number": return Number.isFinite(value);
        case "array": return Array.isArray(value);
        case "object": return !!value && typeof value === "object" && !Array.isArray(value);
        case "fieldValue": return Number.isFinite(value) || typeof value === "string" ||
            (Array.isArray(value) ? value.every(Number.isFinite) : !!value && typeof value === "object");
        case "resource": return typeof value === "string";
        default: return typeof value === kind;
    }
}

/** Native multiplicities and lifetime of a link declaration. */
export interface ILinkOptions {
    /** Minimum number from each source. */
    readonly minOut?: number;
    /** Maximum number from each source. */
    readonly maxOut?: number;
    /** Minimum number ending at each target. */
    readonly minIn?: number;
    /** Maximum number ending at each target. */
    readonly maxIn?: number;
    /** Restrict this relation to the in-memory session. */
    readonly transient?: boolean;
}

/** @internal Alias groups resolved on a design or on newly added session links. */
type BoundFields = ReadonlyMap<INode, ReadonlyMap<IAtt, IProperty | undefined>>;

/** @internal Dynamic invariants that depend on the compiled design. */
export type SessionRule = (session: IPhysicsModel, additions: BoundFields) => void;

/** Named native declarations for one physical model and its extensions. */
export class PhysicsSchema {
    private readonly declarations = new Map<string, IClass>();
    private readonly abstractClasses = new Set<IClass>();
    private readonly transientLinks = new Set<ILink>();
    private readonly attributes = new Map<IAtt, IAttributeOptions>();
    private readonly checks: ModelRule[] = [];
    private keys?: ReadonlyMap<IAtt, string>;

    /** @internal Prepare the domain-specific guards for new transient links once at compilation. */
    compileBindings?: (design: IPhysicsModel, fields: BoundFields) => SessionRule;

    /** @internal Complete generation scope, including link and attribute declarations. */
    definitions(): readonly IClass[] {
        return [...this.declarations.values()];
    }

    /** @internal The same compiled field keys are used by TypeScript generation and graph binding. */
    get attributeKeys(): ReadonlyMap<IAtt, string> {
        if (!this.keys) throw new ModelError("INVALID_SCHEMA", "schema", "Attribute keys require a schema snapshot");
        return this.keys;
    }

    /** Find a declaration by its stable id, including inherited attribute owners. */
    definition(id: string): IClass | undefined {
        return this.declarations.get(id);
    }

    /** Declare a class with one optional direct base. */
    define(id: string, baseId?: string, abstract = false): GraphClass {
        const base = baseId === undefined ? undefined : this.requireDefinition(baseId);
        const definition = new GraphClass();
        if (base) {
            this.checkBase(id, definition, base);
            definition.extends = [base];
        }
        this.register(id, definition);
        if (abstract) this.abstractClasses.add(definition);
        return definition;
    }

    /** Declare a relation. An endpoint may itself be a declared relation. */
    link(id: string, ini: string, fin: string, options: ILinkOptions = {}): GraphLink {
        this.checkId(id);
        const link = new GraphLink(this.requireDefinition(ini), this.requireDefinition(fin));
        for (const bound of ["minOut", "maxOut", "minIn", "maxIn"] as const) {
            if (options[bound] !== undefined) link[bound] = options[bound];
        }
        this.register(id, link);
        if (options.transient) this.transientLinks.add(link);
        return link;
    }

    /** Declare a field on an object or link. Its full id is ownerId plus a dot and name. */
    attribute(ownerId: string, name: string, options: IAttributeOptions): GraphAtt {
        const owner = this.requireDefinition(ownerId);
        const id = `${ownerId}.${name}`;
        this.checkId(id);
        if (owner instanceof GraphAtt) {
            throw new ModelError("INVALID_OWNER", id, "An attribute must belong to a class or a link");
        }
        // Required fields are read natively by graph-core. Never shadow graph methods or endpoints.
        if (!/^[A-Za-z][A-Za-z0-9_]*$/.test(name) || name in GraphOLink.prototype ||
            name === "class" || owner.atts().some(att => att.metadata?.name === name)) {
            throw new ModelError("INVALID_ATTRIBUTE", id, "Reserved or already declared field");
        }
        if (options.defaultValue !== undefined && (options.required || options.derived ||
            !matches(options.kind, options.defaultValue) || (options.validate && !options.validate(options.defaultValue)))) {
            throw new ModelError("INVALID_DEFAULT", id, "Expected a valid default for an optional design attribute");
        }
        const att = new GraphAtt(owner);
        att.required = options.required ?? false;
        this.register(id, att, name);
        const settings = { ...options };
        if (Array.isArray(settings.defaultValue)) settings.defaultValue = Object.freeze([...settings.defaultValue]);
        this.attributes.set(att, Object.freeze(settings));
        return att;
    }

    /** Return the declared kind, unit and optional domain check of an attribute. */
    options(att: IAtt): IAttributeOptions {
        const options = this.attributes.get(att);
        if (!options) throw new ModelError("UNKNOWN_ATTRIBUTE", att.id, "Foreign attribute");
        return options;
    }

    /** Check whether this class is restricted to use as a base. */
    isAbstract(definition: IClass): boolean {
        return this.abstractClasses.has(definition);
    }

    /** Check whether this link is excluded from design persistence. */
    isTransient(link: ILink): boolean {
        if (this.transientLinks.has(link)) return true;
        if (link.extends?.length) {
            for (const base of this.transientLinks) if (isA(link, base)) return true;
        }
        return false;
    }

    /** Add a domain rule that reads the complete resolved graph. */
    validateWith(rule: ModelRule): void {
        this.checks.push(rule);
    }

    /** Rules to apply after native endpoint and cardinality validation. */
    get rules(): readonly ModelRule[] {
        return this.checks;
    }

    /** Validate all native declarations before creating any instances. */
    check(): void {
        for (const [id, definition] of this.declarations) {
            // Plugins can edit extends. Validate every base before the snapshot reconnects it by id.
            for (const base of definition.extends ?? []) this.checkBase(id, definition, base);
            const issues = checkSchema(definition);
            if (issues.length) throw new ModelError("INVALID_SCHEMA", id, issues.join(", "));
            // A session must not extend a design-only role after its domain rules have run.
            if (definition instanceof GraphLink && this.isTransient(definition) &&
                definition.extends?.some(base => base instanceof GraphLink && !this.isTransient(base))) {
                throw new ModelError("INVALID_LIFETIME", id, "A session link cannot specialize a persistent relation");
            }
        }
    }

    /** @internal Capture the declarations and rules for a loaded model without freezing its builder. */
    snapshot(): PhysicsSchema {
        this.check();
        const copy = new PhysicsSchema();
        // Native clones retain references to their original definitions. Reconnect them
        // only after every declaration has a copy, including LINK and ATT endpoints.
        for (const [id, source] of this.declarations) {
            const target: IClass = source.clone();
            target.id = id;
            copy.declarations.set(id, target);
            if (this.isAbstract(source)) copy.abstractClasses.add(target);
        }
        const resolve = (source: IClass) => copy.requireDefinition(source.id);
        for (const target of copy.declarations.values()) {
            if (target.extends) target.extends = target.extends.map(resolve);
            if (target instanceof GraphLink) {
                target.ini = resolve(target.ini);
                target.fin = resolve(target.fin);
            } else if (target instanceof GraphAtt) {
                target.owner = resolve(target.owner);
            }
        }
        for (const link of this.transientLinks) copy.transientLinks.add(resolve(link) as ILink);
        for (const [att, options] of this.attributes) copy.attributes.set(resolve(att) as IAtt, { ...options });
        copy.checks.push(...this.checks);
        copy.compileBindings = this.compileBindings;
        copy.keys = resolveAttributeKeys(copy.declarations.values());
        for (const type of copy.declarations.values()) {
            freezeData(type.metadata);
            Object.freeze(type.extends);
            Object.freeze(type.atts());
            Object.freeze(type.nsc());
            Object.freeze(type.psc());
            Object.freeze(type.onsc());
            Object.freeze(type.opsc());
            Object.freeze(type);
        }
        return copy;
    }

    private checkBase(id: string, definition: IClass, base: IClass): void {
        if (this.declarations.get(base.id) !== base) {
            throw new ModelError("INVALID_BASE", id, "Expected a base from this schema");
        }
        // Ordinary CLASS bases are shared. Only LINKs have endpoints and only ATTs have an owner.
        if (base instanceof GraphLink && !(definition instanceof GraphLink)) {
            throw new ModelError("INVALID_BASE", id, "Only a LINK can specialize the LINK " + base.id);
        }
        if (base instanceof GraphAtt && !(definition instanceof GraphAtt)) {
            throw new ModelError("INVALID_BASE", id, "Only an ATT can specialize the ATT " + base.id);
        }
    }

    private requireDefinition(id: string): IClass {
        const definition = this.definition(id);
        if (!definition) throw new ModelError("UNKNOWN_DEFINITION", id, "Unknown definition");
        return definition;
    }

    private checkId(id: string): void {
        if (!id.trim() || this.declarations.has(id)) {
            throw new ModelError("INVALID_DEFINITION", id, "Missing or duplicate id");
        }
    }

    private register(id: string, definition: IClass, name = id): void {
        this.checkId(id);
        definition.id = id;
        definition.metadata = { name };
        this.declarations.set(id, definition);
    }
}
