/**
 * Generates TypeScript interfaces, concrete classes and mixins from a checked schema.
 * ATT values become native fields. The emitted registry identifies the schema it was built for.
 */

import { GraphAtt, GraphLink, type IClass } from "@cyanmycelium/graph-core/graph";
import { visibleAttributes } from "./attribute-keys.js";
import type { AttributeKind, PhysicsSchema } from "./schema.js";
import { schemaSignature } from "./signature.js";

const valueTypes: Record<AttributeKind, string> = {
    string: "string",
    boolean: "boolean",
    number: "number",
    integer: "number",
    object: "Readonly<Record<string, unknown>>",
    array: "readonly unknown[]",
    resource: "string",
    fieldValue: "number | string | readonly number[] | Readonly<Record<string, unknown>>",
};

// Reserve underscores for dots. Escape all other punctuation, including underscores and the escape marker.
function interfaceName(type: IClass): string {
    const id: string = type.id;
    return "I_" + id.replace(/[^A-Za-z0-9]/gu, c => c === "." ? "_" : "$" + c.codePointAt(0)!.toString(16) + "$");
}

function ordered<T extends IClass>(types: Iterable<T>): T[] {
    return [...types].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** Generate a standalone TypeScript module for a complete schema, without writing files or creating instances. */
export function generateTypescript(schema: PhysicsSchema): string {
    return emitInterfaces(schema.snapshot());
}

function emitInterfaces(snapshot: PhysicsSchema): string {
    const selected = new Set(snapshot.definitions().filter(type => !(type instanceof GraphAtt)));
    for (const type of selected) {
        for (const base of type.extends ?? []) selected.add(base);
        // A LINK can also target a materialized property.
        if (type instanceof GraphLink) selected.add(type.ini).add(type.fin);
    }
    const types = ordered(selected);
    if (!types.length) return "export {};\n";

    // Distinguish even structurally identical endpoints. Each base admits its concrete descendants.
    const concrete = new Map<IClass, string[]>();
    for (const type of types) {
        if (snapshot.isAbstract(type)) continue;
        const hierarchy = new Set([type]);
        for (const ancestor of hierarchy) {
            const ids = concrete.get(ancestor) ?? [];
            ids.push(JSON.stringify(type.id));
            concrete.set(ancestor, ids);
            for (const base of ancestor.extends ?? []) hierarchy.add(base);
        }
    }

    const lines: string[] = [];
    for (const type of types) {
        const bases = ordered(new Set(type.extends)).map(interfaceName);
        const clause = bases.length ? " extends " + bases.join(", ") : "";
        lines.push(
            `export interface ${interfaceName(type)}${clause} {`,
            "    readonly id: string;",
            `    readonly class: { readonly id: ${concrete.get(type)?.join(" | ") ?? "never"} };`,
        );
        if (type instanceof GraphLink) {
            lines.push(
                `    readonly oini: ${interfaceName(type.ini)};`,
                `    readonly ofin: ${interfaceName(type.fin)};`,
            );
        } else if (type instanceof GraphAtt) {
            lines.push(
                `    readonly owner: ${interfaceName(type.owner)};`,
                `    readonly value: ${valueTypes[snapshot.options(type).kind]};`,
            );
        }
        for (const att of ordered(type.atts())) {
            const key = JSON.stringify(snapshot.attributeKeys.get(att)!);
            const value = valueTypes[snapshot.options(att).kind];
            lines.push(`    readonly ${key}${att.required ? "" : "?"}: ${value};`);
        }
        lines.push("}", "");
    }
    return lines.join("\n");
}

/** Design-time exporter for native TypeScript classes bound by a compiled model. */
export class TypescriptClassBuilder {
    /** Capture the schema to export. The schema is snapshotted when build runs. */
    constructor(private readonly schema: PhysicsSchema) {}

    /** Emit an ESM module containing interfaces, mixin factories and the default constructor table. */
    build(): string {
        const schema = this.schema.snapshot();
        const types = ordered(schema.definitions().filter(type => !(type instanceof GraphAtt)));
        const imports = new Set(types.map(type => type instanceof GraphLink ? "GraphOLink" : "GraphNode"));
        const lines: string[] = [];
        if (imports.size) {
            lines.push(
                `import { ${[...imports].sort().join(", ")} } from "@cyanmycelium/graph-core/graph";`, "",
                emitInterfaces(schema),
                "type Constructor<T> = new (...args: any[]) => T;",
                "// Only the compiled graph can create or clone a fully bound instance.",
                "type ModelClass<T> = abstract new (...args: never[]) => T & { readonly clone: never };", "",
            );
        }
        const nodes: string[] = [], links: string[] = [];
        for (const type of types) {
            const link = type instanceof GraphLink;
            const base = link ? "GraphOLink" : "GraphNode";
            const name = interfaceName(type).slice(2);
            const result = `ModelClass<InstanceType<T> & I_${name}>`;
            lines.push(
                `export function with_${name}<T extends Constructor<${base}>>(Base: T): ${result} {`,
                `    class C_${name} extends Base {`,
                "        constructor(...args: any[]) {",
                `            if (args[2]?.id !== ${JSON.stringify(type.id)}) throw new TypeError("Use compiled.instantiate()");`,
                "            super(...args);",
                "        }",
                '        override clone(): never { throw new TypeError("Use graph.clone()"); }',
            );
            for (const att of ordered(visibleAttributes(type))) {
                const { kind, defaultValue } = schema.options(att);
                const key = schema.attributeKeys.get(att)!;
                const field = "readonly " + (/^[A-Za-z][A-Za-z0-9_]*$/.test(key) ? key : `[${JSON.stringify(key)}]`);
                if (defaultValue === undefined) {
                    // ES2022 creates the native slots in a fixed order before the compiled binder fills them.
                    lines.push(`        ${field}${att.required ? "!" : "?"}: ${valueTypes[kind]};`);
                } else {
                    const literal = JSON.stringify(defaultValue);
                    const initial = Array.isArray(defaultValue) ? `Object.freeze(${literal})` : literal;
                    lines.push(`        ${field}: ${valueTypes[kind]} = ${initial};`);
                }
            }
            lines.push("    }", `    return C_${name} as unknown as ${result};`, "}", "");
            if (!schema.isAbstract(type)) {
                (link ? links : nodes).push(`        [${JSON.stringify(type.id)}]: with_${name}(${base}),`);
            }
        }
        lines.push("export const modelClasses = {", `    schemaSignature: ${JSON.stringify(schemaSignature(schema))} as string,`,
            "    nodes: {", ...nodes, "    },", "    links: {", ...links,
            "    },", "} as const;", "");
        return lines.join("\n");
    }
}
