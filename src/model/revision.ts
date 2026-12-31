/**
 * Indexes connected components of a design and projects the adjacency affected by a session change.
 * Earlier snapshots and disjoint components keep their own stable object identities.
 */

import { GraphOLink, isChildRelation, type INode, type IOlink } from "@cyanmycelium/graph-core/graph";
import type { IModelDocument, IModelLink } from "./contracts.js";

/** Precompute connected components once. A contact cannot affect a disjoint circuit's adjacency. */
export function components(doc: IModelDocument): ReadonlyMap<string, string> {
    const parents = new Map<string, string>();
    const root = (id: string) => {
        let current = id;
        while (parents.has(current)) current = parents.get(current)!;
        while (id !== current) {
            const next = parents.get(id)!;
            parents.set(id, current);
            id = next;
        }
        return current;
    };
    const join = (a: string, b: string) => {
        const left = root(a), right = root(b);
        if (left !== right) parents.set(left, right);
    };
    for (const edge of doc.links) {
        join(edge.id, edge.ini);
        join(edge.id, edge.fin);
    }
    for (const field of doc.properties ?? []) join(field.id, field.owner);
    for (const id of parents.keys()) root(id);
    return parents;
}

function adjacent(
    original: IOlink[], local: IOlink[], resolve: (node: INode) => INode,
) {
    let list: IOlink[] | undefined;
    return (filter?: (link: IOlink) => boolean) => {
        if (!list) {
            list = original.map(resolve) as IOlink[];
            for (const link of local) list.push(link);
            Object.freeze(list);
        }
        return filter ? list.filter(filter) : list;
    };
}

/** A revision owns its new edges. Permanent endpoints are projected lazily, once per identity. */
export class Revision {
    readonly #touched: ReadonlySet<string>;
    readonly #local = new Map<INode, INode>();
    #sealed = false;

    constructor(
        rows: readonly IModelLink[] | Revision,
        private readonly groups: ReadonlyMap<string, string>,
        private readonly lookup: (id: string) => INode | undefined,
        private readonly project: (node: INode) => INode,
    ) {
        // A new view of the same topology shares the component index only.
        // Its instances and their endpoints still belong to this view.
        if (rows instanceof Revision) {
            this.#touched = rows.#touched;
            return;
        }
        const touched = new Set<string>();
        for (const { id, ini, fin } of rows) {
            // A temporary OLINK is itself a possible endpoint. A later view of
            // this topology must also project leaf relations with no dependants.
            touched.add(id);
            touched.add(groups.get(ini) ?? ini);
            touched.add(groups.get(fin) ?? fin);
        }
        this.#touched = touched;
    }

    resolve(id: string): INode | undefined {
        const source = this.lookup(id);
        return source && this.view(source);
    }

    /** Project only the instances actually returned by a query. */
    view(source: INode): INode {
        if (!this.#touched.has(this.groups.get(source.id) ?? source.id)) return source;
        return this.#connected(source);
    }

    // Both endpoints and the LINK itself are in the same precomputed component.
    // Following an existing edge needs neither an ID lookup nor another component check.
    readonly #connected = (source: INode): INode => {
        let view = this.#local.get(source);
        if (!view) {
            view = this.project(source);
            this.#local.set(source, view);
            if (this.#sealed) this.#freeze(view, source);
        }
        return view;
    };

    // Before publication GraphOLink's setters add only the new links to the local adjacency lists.
    // Once frozen all routes, including navigation through permanent relations, resolve in this revision.
    #freeze(view: INode, source: INode): void {
        const out = source.onsc(), incoming = source.opsc();
        const addedOut = view.onsc(), addedIn = view.opsc();
        Object.freeze(addedOut);
        Object.freeze(addedIn);
        // Most relations have no attached permanent edges. Keep their native adjacency in that case.
        if (out.length) Object.defineProperty(view, "onsc", { value: adjacent(out, addedOut, this.#connected) });
        if (incoming.length) {
            Object.defineProperty(view, "opsc", { value: adjacent(incoming, addedIn, this.#connected) });
            // GraphNode.parent only sees locally wired edges. A Child edge inherited
            // from the source must resolve its parent in this view, on first access.
            const child = incoming.find(isChildRelation);
            if (child && !addedIn.some(isChildRelation)) {
                Object.defineProperty(view, "parent", { get: () => this.#connected(child.oini!) });
            }
        }
        if (source instanceof GraphOLink) {
            Object.defineProperties(view, {
                oini: { get: () => this.#connected(source.oini!) },
                ofin: { get: () => this.#connected(source.ofin!) },
            });
        }
        Object.freeze(view);
    }

    seal(): void {
        this.#sealed = true;
        for (const [source, view] of this.#local) this.#freeze(view, source);
    }
}
