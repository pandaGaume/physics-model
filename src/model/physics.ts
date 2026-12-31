/**
 * Loads the ordered CLASS, LINK and ATT declarations from physics.schema.json at design time.
 * The declaration ID connects each definition to its MCP phrases before the graph is compiled.
 */

import type { IClass, IMcpGrammar } from "@cyanmycelium/graph-core/graph";
import { ModelError } from "./contracts.js";
import { copyData } from "./document.js";
import { compileFields } from "./fields.js";
import { checkGeometry, checkMeasureAliases } from "./geometry.js";
import english from "./grammars/default/en.json" with { type: "json" };
import french from "./grammars/default/fr.json" with { type: "json" };
import { checkInteractions, checkSessionInteractions } from "./interactions.js";
import { checkStructure, checkMedia } from "./structure.js";
import catalogue from "./physics.schema.json" with { type: "json" };
import { PhysicsSchema, type AttributeKind, type IAttributeOptions } from "./schema.js";

// MCP phrase keys use the full declaration ID, including the declaring owner of an ATT.
function guidance(phrases: Readonly<Record<string, string>>, id: string): Required<IMcpGrammar> {
    return { description: phrases[id + ".description"], instructions: phrases[id + ".instructions"] };
}

// Each editable schema owns its metadata. graph-core resolves regional locales and the English fallback.
function bindGrammars({ id, metadata }: IClass): void {
    metadata!.grammar = guidance(english.phrases, id);
    metadata!.grammars = { fr: guidance(french.phrases, id) };
}

interface AttributeDeclaration extends Omit<IAttributeOptions, "kind" | "validate"> {
    readonly name: string;
    readonly kind: string;
    readonly validate?: string;
    readonly enum?: readonly string[];
    readonly extensions?: Record<string, unknown>;
}

// JSON imports widen literals to strings. Resolve storage kinds and executable constraints at design time.
const kinds = ["string", "boolean", "number", "integer", "object", "array", "resource", "fieldValue"] satisfies AttributeKind[];
const vector = (length: number) => (v: unknown): v is number[] =>
    Array.isArray(v) && v.length === length && v.every(Number.isFinite);
const vector3 = vector(3);
const validators = new Map<string, (v: unknown) => boolean>([
    ["nonblank", v => typeof v === "string" && v.trim().length > 0],
    ["positive", v => typeof v === "number" && v > 0],
    ["nonnegative", v => typeof v === "number" && v >= 0],
    ["nonpositive", v => typeof v === "number" && v <= 0],
    ["porosity", v => typeof v === "number" && v >= 0 && v < 1],
    ["vector3", vector3],
    ["vector9", vector(9)],
    ["unitVector3", v => vector3(v) && Math.abs(Math.hypot(...v) - 1) <= 1e-12],
]);

function declareAttribute(schema: PhysicsSchema, owner: string, declaration: AttributeDeclaration): void {
    const { name, kind, validate, enum: choices, extensions, ...options } = declaration;
    const type = kinds.find(item => item === kind);
    if (!type) throw new ModelError("INVALID_SCHEMA", owner + "." + name, "Unknown attribute kind " + kind);
    const check = validate === undefined ? undefined : validators.get(validate);
    if (validate !== undefined && (!check || choices)) {
        throw new ModelError("INVALID_SCHEMA", owner + "." + name, "Unknown or conflicting validator " + validate);
    }
    const test = choices ? (value: unknown) => typeof value === "string" && choices.includes(value) : check;
    const att = schema.attribute(owner, name, test ? { kind: type, ...options, validate: test } : { kind: type, ...options });
    bindGrammars(att);
    // Schema extensions are mutable until compilation. Keep each builder independent of the JSON module.
    if (extensions) att.metadata!.extensions = copyData(extensions, att.id) as Record<string, unknown>;
}

/** Create the V1 physical catalogue from its ordered declarations. Extend it before loading a model. */
export function createPhysicsSchema(): PhysicsSchema {
    const schema = new PhysicsSchema();
    for (const definition of catalogue.declarations) {
        const { kind, id } = definition;
        if (kind === "CLASS") {
            bindGrammars(schema.define(id, definition.extends, definition.abstract));
        } else if (kind === "LINK" && definition.ini && definition.fin) {
            bindGrammars(schema.link(id, definition.ini, definition.fin, definition));
        } else {
            throw new ModelError("INVALID_SCHEMA", id, "Expected a CLASS or a LINK with both endpoints");
        }
        for (const att of definition.atts ?? []) declareAttribute(schema, id, att);
    }

    schema.validateWith(checkStructure);
    schema.validateWith(checkGeometry);
    schema.validateWith(checkMedia);
    schema.validateWith(checkInteractions);
    schema.compileBindings = (design, fields) => {
        checkMeasureAliases(design, fields);
        const checkContactFields = compileFields(design);
        return (session, additions) => {
            checkMeasureAliases(session, additions);
            checkContactFields(session);
            checkSessionInteractions(session);
        };
    };
    return schema;
}
