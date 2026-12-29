/**
 * Resolves a native TypeScript key for each ATT across the complete inheritance graph.
 * Compilation and code generation share the result, including qualified names for homonyms.
 */

import type { IAtt, IClass } from "@cyanmycelium/graph-core/graph";
import { ModelError } from "./contracts.js";

// Visit each declaration once, including a common ancestor of two bases.
export function visibleAttributes(definition: IClass): Set<IAtt> {
    const attributes = new Set<IAtt>();
    const hierarchy = new Set([definition]);
    for (const type of hierarchy) {
        for (const att of type.atts()) attributes.add(att);
        for (const base of type.extends ?? []) hierarchy.add(base);
    }
    return attributes;
}

/** Resolve one field key per declaration for the entire checked schema, including the declaring bases. */
export function resolveAttributeKeys(definitions: Iterable<IClass>): ReadonlyMap<IAtt, string> {
    const keys = new Map<IAtt, string>();
    const scopes = new Map<IClass, Set<IAtt>>();
    const qualify = (att: IAtt): void => {
        if (!att.qualifiedName) throw new ModelError("INVALID_SCHEMA", att.id, "Missing qualified attribute name");
        keys.set(att, att.qualifiedName);
    };

    for (const type of definitions) {
        const attributes = visibleAttributes(type);
        if (!attributes.size) continue;
        scopes.set(type, attributes);
        const local = new Map<string, IAtt>();
        for (const att of attributes) {
            const name = att.metadata?.name;
            if (!name?.trim()) throw new ModelError("INVALID_SCHEMA", att.id, "Missing attribute name");
            const previous = local.get(name);
            if (previous) {
                qualify(previous);
                qualify(att);
            } else {
                local.set(name, att);
                if (!keys.has(att)) keys.set(att, name);
            }
        }
    }

    // Qualifying in a descendant can introduce a collision in another branch.
    for (const [type, attributes] of scopes) {
        const occupied = new Set<string>();
        for (const att of attributes) {
            const key = keys.get(att)!;
            if (occupied.has(key)) throw new ModelError("INVALID_SCHEMA", type.id, "Ambiguous generated key " + key);
            occupied.add(key);
        }
    }
    return keys;
}
