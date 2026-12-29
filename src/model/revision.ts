/**
 * Indexes connected components of a design and projects the adjacency affected by a session change.
 * Earlier snapshots and disjoint components keep their own stable object identities.
 */

import { GraphOLink, type INode, type IOlink } from "@cyanmycelium/graph-core/graph";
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
    original: () => IOlink[], local: IOlink[], resolve: (id: string) => INode,
) {
    Object.freeze(local);
    let list: IOlink[] | undefined;
    return (filter?: (link: IOlink) => boolean) => {
        if (!list) {
            list = original().map(link => resolve(link.id) as IOlink).concat(local);
            Object.freeze(list);
        }
        return filter ? list.filter(filter) : list;
    };
}

/** A revision owns its new edges. Permanent endpoints are projected lazily, once per identity. */
export class Revision {
    readonly #touched = new Set<string>();
    readonly #local = new Map<INode, INode>();
    #sealed = false;

    constructor(
        rows: readonly IModelLink[],
        private readonly groups: ReadonlyMap<string, string>,
        private readonly lookup: (id: string) => INode | undefined,
        private readonly project: (node: INode) => INode,
    ) {
        for (const { ini, fin } of rows) {
            this.#touched.add(groups.get(ini) ?? ini);
            this.#touched.add(groups.get(fin) ?? fin);
        }
    }

    resolve(id: string): INode | undefined {
        const source = this.lookup(id);
        if (!source || !this.#touched.has(this.groups.get(id) ?? id)) return source;
        let view = this.#local.get(source);
        if (!view) {
            view = this.project(source);
            this.#local.set(source, view);
            if (this.#sealed) this.#freeze(view, source);
        }
        return view;
    }

    // Before publication GraphOLink's setters add only the new links to the local adjacency lists.
    // Once frozen all routes, including navigation through permanent relations, resolve in this revision.
    #freeze(view: INode, source: INode): void {
        const resolve = (id: string) => this.resolve(id)!;
        Object.defineProperties(view, {
            onsc: { value: adjacent(() => source.onsc(), view.onsc(), resolve) },
            opsc: { value: adjacent(() => source.opsc(), view.opsc(), resolve) },
        });
        if (source instanceof GraphOLink) {
            Object.defineProperties(view, {
                oini: { get: () => resolve(source.oini!.id) },
                ofin: { get: () => resolve(source.ofin!.id) },
            });
        }
        Object.freeze(view);
    }

    seal(): void {
        this.#sealed = true;
        for (const [source, view] of this.#local) this.#freeze(view, source);
    }
}
