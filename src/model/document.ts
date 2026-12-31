/**
 * Reads untrusted design records and detaches temporary LINK rows returned by evaluators.
 * This boundary checks JSON structure before the model resolves definitions, references and endpoints.
 */

import { ModelError, type IModelDocument, type IModelLink, type IModelNode, type IResourceRef } from "./contracts.js";

type RecordValue = Record<string, unknown>;

function invalid(id: string, field: string): never {
    throw new ModelError("INVALID_DOCUMENT", id, `Invalid or missing ${field}`);
}

function record(value: unknown, id: string, keys?: readonly string[]): RecordValue {
    if (!value || typeof value !== "object" || Array.isArray(value) ||
        (Object.getPrototypeOf(value) !== Object.prototype && Object.getPrototypeOf(value) !== null)) {
        invalid(id, "record");
    }
    if (keys) {
        for (const key of Object.keys(value)) if (!keys.includes(key)) invalid(id, key);
    }
    return value as RecordValue;
}

function text(value: unknown, id: string, field: string): string {
    if (typeof value !== "string" || !value.trim()) invalid(id, field);
    return value;
}

function natural(value: unknown, id: string, field: string): number {
    if (typeof value !== "number" || !Number.isSafeInteger(value) || value < 0) invalid(id, field);
    return value;
}

function list(value: unknown, id: string, field: string): unknown[] {
    if (!Array.isArray(value)) invalid(id, field);
    return Array.from(value);
}

// Reject data that would silently change on a JSON round trip. Copy each occurrence:
// identity sharing is explicit through property ids, never inferred from JS references.
export function copyData(value: unknown, subject: string, path = new Set<object>()): unknown {
    if (value === null || typeof value === "boolean" || typeof value === "string" || Number.isFinite(value)) return value;
    if (typeof value !== "object" || path.has(value)) invalid(subject, "JSON value");
    path.add(value);
    const copy = Array.isArray(value)
        ? Array.from(value, entry => copyData(entry, subject, path))
        : Object.fromEntries(Object.entries(record(value, subject)).map(([key, entry]) => [key, copyData(entry, subject, path)]));
    path.delete(value);
    return copy;
}

function readNode(raw: unknown, section: string, link: boolean): IModelNode {
    const keys = ["id", "definition", "values", "refs"];
    if (link) keys.push("ini", "fin");
    const row = record(raw, section, keys);
    const id = text(row.id, section, "id");
    const node: IModelNode = { id, definition: text(row.definition, id, "definition") };
    if (row.values !== undefined) node.values = record(copyData(row.values, id), id);
    if (row.refs !== undefined) {
        node.refs = Object.fromEntries(Object.entries(record(row.refs, id)).map(([name, ref]) => [name, text(ref, id, name)]));
    }
    return node;
}

export function readLinks(data: unknown): IModelLink[] {
    return list(data, "document", "links").map((raw, i) => {
        const node = readNode(raw, `links[${i}]`, true);
        const row = raw as RecordValue;
        return { ...node, ini: text(row.ini, node.id, "ini"), fin: text(row.fin, node.id, "fin") };
    });
}

// Compare the detached JSON data, never the evaluator's mutable objects.
// Only the order of object keys is immaterial. Arrays retain their order.
function sameValue(a: unknown, b: unknown): boolean {
    if (Object.is(a, b)) return true;
    if (!a || !b || typeof a !== "object" || typeof b !== "object") return false;
    if (Array.isArray(a)) {
        return Array.isArray(b) && a.length === b.length && a.every((value, i) => sameValue(value, b[i]));
    }
    return !Array.isArray(b) && sameFields(a as RecordValue, b as RecordValue);
}

function sameFields(a?: RecordValue, b?: RecordValue): boolean {
    if (a === b) return true;
    if (!a) return !b || Object.keys(b).length === 0;
    if (!b) return Object.keys(a).length === 0;
    const keys = Object.keys(a);
    if (keys.length !== Object.keys(b).length) return false;
    for (const key of keys) {
        if (!Object.hasOwn(b, key) || !sameValue(a[key], b[key])) return false;
    }
    return true;
}

/** @internal Empty values or refs mean no bindings. Relation order remains observable in adjacency. */
export function sameLinks(a: readonly IModelLink[], b: readonly IModelLink[]): boolean {
    if (a.length !== b.length) return false;
    for (let i = 0; i < a.length; i++) {
        const x = a[i], y = b[i];
        if (x.id !== y.id || x.definition !== y.definition || x.ini !== y.ini || x.fin !== y.fin ||
            !sameFields(x.values, y.values) || !sameFields(x.refs, y.refs)) return false;
    }
    return true;
}

function readResource(raw: unknown, index: number): IResourceRef {
    const field = `resources[${index}]`;
    const row = record(raw, field, ["id", "dtype", "codec", "shape", "revision", "digest"]);
    const id = text(row.id, field, "id");
    const ref: IResourceRef = {
        id,
        dtype: text(row.dtype, id, "dtype"),
        codec: text(row.codec, id, "codec"),
        shape: list(row.shape, id, "shape").map(size => natural(size, id, "shape")),
        revision: natural(row.revision, id, "revision"),
    };
    if (row.digest !== undefined) ref.digest = text(row.digest, id, "digest");
    return ref;
}

export function readDocument(data: unknown): IModelDocument {
    const doc = record(data, "document", ["id", "revision", "nodes", "links", "properties", "resources"]);
    const id = text(doc.id, "document", "id");
    const result: IModelDocument = {
        id,
        revision: natural(doc.revision, id, "revision"),
        nodes: list(doc.nodes, id, "nodes").map((raw, i) => readNode(raw, `nodes[${i}]`, false)),
        links: readLinks(doc.links),
    };
    if (doc.properties !== undefined) {
        result.properties = list(doc.properties, id, "properties").map((raw, i) => {
            const field = `properties[${i}]`;
            const row = record(raw, field, ["id", "att", "owner", "value"]);
            const key = text(row.id, field, "id");
            return {
                id: key,
                att: text(row.att, key, "att"),
                owner: text(row.owner, key, "owner"),
                value: copyData(row.value, key),
            };
        });
    }
    if (doc.resources !== undefined) result.resources = list(doc.resources, id, "resources").map(readResource);
    return result;
}
