/**
 * Indexes each type's ancestors, visible ATT keys and applicable LINK cardinalities at compilation.
 * Session insertions use that index to check required fields, endpoints and affected bounds locally.
 * Layout here describes the lookup tables shared by instances of the same compiled type.
 */

import { GraphLink, type IAtt, type IClass, type ILink, type INode, type IOlink } from "@cyanmycelium/graph-core/graph";
import { ModelError } from "./contracts.js";
import type { PhysicsSchema } from "./schema.js";

interface Bound {
    role: ILink;
    outgoing: boolean;
    min: number;
    max: number;
}

/** Lookup tables fixed by the schema, shared by every instance of the compiled design. */
export interface Layout {
    readonly hierarchy: ReadonlySet<IClass>;
    readonly fields: ReadonlyMap<string, IAtt>;
    readonly transient: boolean;
    readonly bounds: readonly Bound[];
}

export function compileLayouts(schema: PhysicsSchema): ReadonlyMap<IClass, Layout> {
    const layouts = new Map<IClass, Layout>();
    for (const type of schema.definitions()) {
        const hierarchy = new Set([type]);
        const transient = type instanceof GraphLink && schema.isTransient(type);
        const fields = new Map<string, IAtt>();
        const bounds: Bound[] = [];
        for (const ancestor of hierarchy) {
            for (const base of ancestor.extends ?? []) hierarchy.add(base);
            for (const att of ancestor.atts()) fields.set(schema.attributeKeys.get(att)!, att);
            for (const role of ancestor.nsc()) {
                if ((transient && role.minOut) || (role.maxOut !== undefined && schema.isTransient(role))) {
                    bounds.push({ role, outgoing: true, min: role.minOut ?? 0, max: role.maxOut ?? Infinity });
                }
            }
            for (const role of ancestor.psc()) {
                if ((transient && role.minIn) || (role.maxIn !== undefined && schema.isTransient(role))) {
                    bounds.push({ role, outgoing: false, min: role.minIn ?? 0, max: role.maxIn ?? Infinity });
                }
            }
        }
        layouts.set(type, { hierarchy, fields, bounds, transient });
    }
    return layouts;
}

/** Guard only the inserted links and the capacities of their endpoints. The design is already valid. */
export function bindSessionLinks(
    links: ReadonlyMap<IOlink, ReadonlyMap<IAtt, unknown>>, layouts: ReadonlyMap<IClass, Layout>,
): void {
    const layout = (node: INode) => layouts.get(node.class!)!;
    const affected = new Set<INode>(links.keys());
    for (const [link, fields] of links) {
        const { ini, fin } = link.class!;
        const source = link.oini!, target = link.ofin!;
        if (!layout(source).hierarchy.has(ini) || !layout(target).hierarchy.has(fin)) {
            throw new ModelError("INVALID_INSTANCE", link.id, `Expected endpoints ${ini.id} and ${fin.id}`);
        }
        for (const [key, att] of layout(link).fields) {
            // A constructor slot or an initializer cannot stand in for an actual binding.
            if (att.required && !fields.has(att)) {
                throw new ModelError("INVALID_INSTANCE", link.id, `${key} is required`);
            }
        }
        affected.add(source).add(target);
    }
    for (const node of affected) {
        for (const { role, outgoing, min, max } of layout(node).bounds) {
            const adjacent = outgoing ? node.onsc() : node.opsc();
            let count = 0;
            for (const edge of adjacent) if (layout(edge).hierarchy.has(role)) count++;
            if (count < min || count > max) {
                const bound = (count < min ? "min" : "max") + (outgoing ? "Out" : "In");
                throw new ModelError("INVALID_INSTANCE", node.id, `${role.id}.${bound} violated, found ${count}`);
            }
        }
    }
}
