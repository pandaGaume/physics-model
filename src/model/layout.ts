/**
 * Indexes each type's ancestors, visible ATT keys and applicable LINK cardinalities at compilation.
 * Session insertions use that index to check required fields, endpoints and affected bounds locally.
 * Layout here describes the lookup tables shared by instances of the same compiled type.
 */

import { GraphLink, GraphOLink, type IAtt, type IClass, type ILink, type INode, type IOlink } from "@cyanmycelium/graph-core/graph";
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
    readonly defaultResources: readonly { att: IAtt; id: string }[];
    readonly transient: boolean;
    /** Full bounds for implicit fields, their permanent relations and their endpoints. */
    readonly fieldBounds: readonly Bound[];
    /** Only bounds that a transient insertion may affect on this type. */
    readonly bounds: readonly Bound[];
}

export function compileLayouts(schema: PhysicsSchema): ReadonlyMap<IClass, Layout> {
    const layouts = new Map<IClass, Layout>();
    for (const type of schema.definitions()) {
        const hierarchy = new Set([type]);
        const transient = type instanceof GraphLink && schema.isTransient(type);
        const fields = new Map<string, IAtt>();
        const fieldBounds: Bound[] = [];
        for (const ancestor of hierarchy) {
            for (const base of ancestor.extends ?? []) hierarchy.add(base);
            for (const att of ancestor.atts()) fields.set(schema.attributeKeys.get(att)!, att);
            for (const role of ancestor.nsc()) {
                if (role.minOut || role.maxOut !== undefined) {
                    fieldBounds.push({ role, outgoing: true, min: role.minOut ?? 0, max: role.maxOut ?? Infinity });
                }
            }
            for (const role of ancestor.psc()) {
                if (role.minIn || role.maxIn !== undefined) {
                    fieldBounds.push({ role, outgoing: false, min: role.minIn ?? 0, max: role.maxIn ?? Infinity });
                }
            }
        }
        const defaultResources: { att: IAtt; id: string }[] = [];
        for (const att of fields.values()) {
            const options = schema.options(att);
            if (options.kind === "resource" && typeof options.defaultValue === "string") {
                defaultResources.push({ att, id: options.defaultValue });
            }
        }
        const bounds = fieldBounds.filter(({ min, max, role }) =>
            (transient && min > 0) || (max < Infinity && schema.isTransient(role)));
        layouts.set(type, { hierarchy, fields, bounds, fieldBounds, transient, defaultResources });
    }
    return layouts;
}

/** A transient LINK must have compatible endpoints and bind every required ATT, even if it expires. */
export function checkLinkShape(
    link: IOlink, fields: ReadonlyMap<IAtt, unknown>, layouts: ReadonlyMap<IClass, Layout>,
    source: INode = link.oini!, target: INode = link.ofin!,
): void {
    const { ini, fin } = link.class!;
    if (!layouts.get(source.class!)!.hierarchy.has(ini) || !layouts.get(target.class!)!.hierarchy.has(fin)) {
        throw new ModelError("INVALID_INSTANCE", link.id, `Expected endpoints ${ini.id} and ${fin.id}`);
    }
    checkRequired(link, fields, layouts.get(link.class!)!);
}

function checkRequired(node: INode, fields: ReadonlyMap<IAtt, unknown>, layout: Layout): void {
    for (const [key, att] of layout.fields) {
        // A constructor slot or an initializer cannot stand in for an actual binding.
        if (att.required && !fields.has(att)) {
            throw new ModelError("INVALID_INSTANCE", node.id, `${key} is required`);
        }
    }
}

/** Guard only the inserted links and the capacities of their endpoints. The design is already valid. */
export function bindSessionLinks(
    links: ReadonlyMap<IOlink, ReadonlyMap<IAtt, unknown>>, layouts: ReadonlyMap<IClass, Layout>,
): void {
    const layout = (node: INode) => layouts.get(node.class!)!;
    const affected = new Set<INode>(links.keys());
    for (const [link, fields] of links) {
        checkLinkShape(link, fields, layouts);
        affected.add(link.oini!).add(link.ofin!);
    }
    for (const node of affected) {
        for (const bound of layout(node).bounds) checkBound(node, bound, layouts);
    }
}

function checkBound(node: INode, { role, outgoing, min, max }: Bound, layouts: ReadonlyMap<IClass, Layout>): void {
    const adjacent = outgoing ? node.onsc() : node.opsc();
    let count = 0;
    for (const edge of adjacent) if (layouts.get(edge.class!)!.hierarchy.has(role)) count++;
    if (count < min || count > max) {
        const bound = (count < min ? "min" : "max") + (outgoing ? "Out" : "In");
        throw new ModelError("INVALID_INSTANCE", node.id, `${role.id}.${bound} violated, found ${count}`);
    }
}

/** Complete implicit fields once, before the first simulation view. The generated
 * bindings use permanent roles, so transient-only limits would miss fieldOn.
 */
export function bindImplicitFields(
    added: ReadonlyMap<INode, ReadonlyMap<IAtt, unknown>>, layouts: ReadonlyMap<IClass, Layout>,
): void {
    const affected = new Set(added.keys());
    for (const [node, fields] of added) {
        if (node instanceof GraphOLink) {
            checkLinkShape(node, fields, layouts);
            affected.add(node.oini!).add(node.ofin!);
        } else checkRequired(node, fields, layouts.get(node.class!)!);
    }
    for (const node of affected) {
        for (const bound of layouts.get(node.class!)!.fieldBounds) checkBound(node, bound, layouts);
    }
}
