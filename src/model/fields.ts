/**
 * Checks field storage, units, shape and ownership against the physical catalogue at compilation.
 * The resulting session rule reuses these bindings when contacts add or remove field roles.
 */

import { ModelError, resolveResource, type IPhysicsModel, type ModelRule } from "./contracts.js";
import { checkUnit, fieldRule, registeredQuantity } from "./units.js";
import type { ISampling, ISpeciesAmount } from "./values.js";

function quantityId(name: string): string {
    return registeredQuantity(name) ?? name.toLowerCase();
}

function sameArray(a: readonly number[], b: readonly number[]): boolean {
    return a.length === b.length && a.every((v, i) => v === b[i]);
}

function extent(n: number): boolean {
    return Number.isSafeInteger(n) && n > 0;
}

function samplingAxes(id: string, sampling: ISampling, dimension: number): readonly number[] {
    if (sampling.kind === "uniform") return [];
    if (sampling.kind !== "regularGrid" || dimension < 1 || dimension > 3 ||
        !Array.isArray(sampling.counts) || sampling.counts.length !== dimension || !sampling.counts.every(extent) ||
        !Array.isArray(sampling.origin) || sampling.origin.length !== dimension || !sampling.origin.every(Number.isFinite) ||
        !Array.isArray(sampling.spacing) || sampling.spacing.length !== dimension ||
        !sampling.spacing.every(n => Number.isFinite(n) && n > 0) ||
        (sampling.interpolation !== "nearest" && sampling.interpolation !== "linear")) {
        throw new ModelError("INVALID_SAMPLING", id, "Expected uniform sampling or a regular grid matching the support axes");
    }
    return sampling.counts;
}

function checkStorage(model: IPhysicsModel, id: string, shape: readonly number[]): void {
    const value = model.getProperty(id, "physics.Field.initialValue");
    const size = shape.reduce((n, axis) => n * axis, 1);
    if (!extent(size)) throw new ModelError("INVALID_FIELD_SHAPE", id, "Unsafe field element count");
    // Inline arrays are flattened row-major. A descriptor retains every axis, components last.
    if (typeof value === "number") {
        if (shape.length === 0 && Number.isFinite(value)) return;
    } else if (Array.isArray(value)) {
        if (value.length === size && value.every(Number.isFinite)) return;
    } else {
        const resource = resolveResource(model, id, value);
        if (sameArray(resource.shape, shape)) return;
    }
    throw new ModelError("INVALID_FIELD_SHAPE", id, `Expected a field value of shape [${shape}]`);
}

function readField(model: IPhysicsModel, id: string) {
    const quantity = model.getProperty<string>(id, "physics.Field.quantityKind")!;
    const unit = checkUnit(id, quantity, model.getProperty<string>(id, "physics.Field.unit")!);
    const components = model.getProperty<number[]>(id, "physics.Field.componentShape")!;
    if (!components.every(extent)) throw new ModelError("INVALID_FIELD_SHAPE", id, "Invalid component extent");

    const domain = model.outgoing(id, "physics.fieldOn")[0]!.ofin!.id;
    const dimension = model.getProperty<number>(domain, "physics.PhysicalDomain.dimension")!;
    const frame = model.outgoing(id, "physics.fieldFrame")[0]?.ofin ?? model.outgoing(domain, "physics.domainFrame")[0]?.ofin;
    if (frame && model.getProperty(frame.id, "physics.ReferenceFrame.dimension") !==
        model.getProperty(domain, "physics.PhysicalDomain.embeddingDimension")) {
        throw new ModelError("INVALID_FIELD_FRAME", id, "Frame dimension must match the embedding dimension");
    }

    const sampling = model.getProperty<ISampling>(id, "physics.Field.sampling")!;
    const counts = samplingAxes(id, sampling, dimension);
    checkStorage(model, id, [...counts, ...components]);
    const key = model.propertyId(id, "physics.Field.initialValue") ?? id;
    return { key, quantity: quantityId(quantity), unit, components, sampling, domain, frame };
}

type Field = ReturnType<typeof readField>;

function compatible(a: Field, b: Field): boolean {
    if (a.quantity !== b.quantity || a.unit !== b.unit || !sameArray(a.components, b.components) ||
        a.sampling.kind !== b.sampling.kind) return false;
    if (a.sampling.kind === "regularGrid" && b.sampling.kind === "regularGrid") {
        return a.domain === b.domain && a.frame === b.frame &&
            sameArray(a.sampling.counts, b.sampling.counts) && sameArray(a.sampling.origin, b.sampling.origin) &&
            sameArray(a.sampling.spacing, b.sampling.spacing) && a.sampling.interpolation === b.sampling.interpolation;
    }
    return !a.components.length || a.frame === b.frame;
}

function checkRole(model: IPhysicsModel, link: string, owner: string, role: string, field: Pick<Field, "quantity" | "components">): void {
    const rule = fieldRule(role);
    if (!rule) return;
    const { quantity, components: shape } = rule;
    if (field.quantity !== quantity) {
        throw new ModelError("INVALID_FIELD_ROLE", link, `Expected ${quantity} for ${role}`);
    }
    if (role === "pressure" && model.getProperty(owner, "physics.contact.pressure") !== undefined) {
        throw new ModelError("DUPLICATE_PRESSURE", link, "Contact pressure is already present on the contact");
    }
    const species = model.getProperty<readonly ISpeciesAmount[]>(owner, "physics.FluidMedium.initialMoles");
    const matches = shape === "species"
        ? field.components.length === 1 && (!species || field.components[0] === species.length)
        : sameArray(field.components, shape);
    if (!matches) throw new ModelError("INVALID_FIELD_SHAPE", link, `Invalid component shape for ${role}`);
}

/** Identify the owner of the V1 write for a normalized role, including implicit session fields. */
export function produces(model: IPhysicsModel, owner: string, role: string): boolean {
    if (role === "temperature") return model.getProperty(owner, "physics.Medium.thermalMode") === "lumped";
    if (role === "molarinventory") return model.getProperty(owner, "physics.FluidMedium.phase") === "gas";
    if (role === "pressure" && model.isA(owner, "physics.contact")) {
        return model.getProperty(owner, "physics.contact.active") === true;
    }
    if (role !== "pressure" && role !== "density" && role !== "settlement") return false;
    const kernel = role === "settlement" ? "snowCompaction" : "idealGas";
    const writers = model.incoming(owner, "physics.lawForMedium").filter(link => {
        const law = link.oini!.id;
        return model.getProperty(law, "physics.PhysicalLaw.enabled") !== false &&
            model.getProperty(law, "physics.PhysicalLaw.kernelKind") === kernel;
    });
    if (writers.length > 1) {
        throw new ModelError("MULTIPLE_PRODUCERS", owner, `Multiple active laws produce ${role}`);
    }
    return writers.length === 1;
}

/** Compile storage metadata and design producers once. Only contact bindings can change in a session. */
export function compileFields(model: IPhysicsModel): ModelRule {
    const fields = new Map<string, Field>();
    const canonical = new Map<string, Field>();
    for (const { id } of model.instances("physics.Field")) {
        const field = readField(model, id);
        const previous = canonical.get(field.key);
        if (previous && !compatible(previous, field)) {
            throw new ModelError("INVALID_ALIAS", id, `Incompatible metadata for shared value ${field.key}`);
        }
        fields.set(id, field);
        canonical.set(field.key, field);
    }

    // Only explicit property aliases share identity across distinct fields.
    const writers = new Map<string, string>();
    bindFields(model, fields, writers, ["physics.gravityField", "physics.representationField", "physics.interfaceField"]);
    return session => bindFields(session, fields, new Map(), ["physics.contactField"], writers);
}

function bindFields(
    model: IPhysicsModel, fields: ReadonlyMap<string, Field>, writers: Map<string, string>, types: readonly string[],
    designWriters?: ReadonlyMap<string, string>,
): void {
    const used = new Map<string, Set<string>>();
    for (const type of types) {
        for (const { id } of model.instances(type)) {
            const { ini: owner, fin } = model.ends(id);
            // An implicit uniform field exists only in this session and has no persisted fieldOn link.
            const field = fields.get(fin) ?? {
                key: fin,
                quantity: quantityId(model.getProperty<string>(fin, "physics.Field.quantityKind")!),
                components: model.getProperty<number[]>(fin, "physics.Field.componentShape")!,
            };
            const name = type === "physics.gravityField" ? "gravity" : model.getProperty<string>(id, type + ".role")!;
            const role = fieldRule(name) ? name.toLowerCase() : name;
            if (type !== "physics.contactField" || role === "pressure") {
                const assigned = used.get(owner) ?? new Set<string>();
                if (assigned.has(role)) throw new ModelError("DUPLICATE_FIELD_ROLE", id, `Repeated ${role} on ${owner}`);
                assigned.add(role);
                used.set(owner, assigned);
            }
            checkRole(model, id, owner, role, field);
            if (!produces(model, owner, role)) continue;
            const previous = writers.get(field.key) ?? designWriters?.get(field.key);
            if (previous) {
                throw new ModelError("MULTIPLE_PRODUCERS", id, `${previous} already produces ${field.key}`);
            }
            writers.set(field.key, owner);
        }
    }
}
