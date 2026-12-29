/**
 * Produces the canonical description shared by the compiler and generated class registry.
 * It detects incompatible fields, inheritance or link contracts before instances are bound.
 */

import { GraphAtt, GraphLink } from "@cyanmycelium/graph-core/graph";
import type { PhysicsSchema } from "./schema.js";

/** Canonical structural contract of a checked schema. Validators stay on the design side. */
export function schemaSignature(snapshot: PhysicsSchema): string {
    const types = [...snapshot.definitions()].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return JSON.stringify(types.map(type => {
        const bases = (type.extends ?? []).map(base => base.id).sort();
        if (type instanceof GraphAtt) {
            const options = snapshot.options(type);
            return ["ATT", type.id, bases, type.owner.id, snapshot.attributeKeys.get(type), options.kind,
                !!type.required, !!options.derived, options.unit, options.defaultValue];
        }
        if (type instanceof GraphLink) {
            return ["LINK", type.id, bases, type.ini.id, type.fin.id, snapshot.isTransient(type),
                type.minOut ?? 0, type.maxOut, type.minIn ?? 0, type.maxIn];
        }
        return ["CLASS", type.id, bases, snapshot.isAbstract(type)];
    }));
}
