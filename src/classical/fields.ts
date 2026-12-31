/**
 * Binds in-scope fields to SI sample buffers and resolves implicit values from material attributes.
 * Aliases share storage. Contact changes update role lookup and producer ownership together.
 */

import { Quantity, quantityUnits } from "@spacexr/quantia";
import { ModelError, type IPhysicsModel } from "../model/contracts.js";
import { produces } from "../model/fields.js";
import { checkUnit, fieldRule, registeredQuantity } from "../model/units.js";
import type { IConstitutiveParameters, IFieldValue, ISampling, ISpeciesAmount } from "../model/values.js";
import type { IFieldView, NumericValue } from "./contracts.js";

type Binding = IFieldView["bindings"][number];

/** One visible field. Aliases share a canonical key and one authoritative producer. */
export interface BoundField extends IFieldView {
    readonly key: string;
    readonly sampling: ISampling;
    readonly componentShape: readonly number[];
}

/** Immutable indexes for a design or a candidate contact set. */
export interface FieldBindings {
    readonly fields: ReadonlyMap<string, BoundField>;
    readonly roles: ReadonlyMap<string, ReadonlyMap<string, string | undefined>>;
}

// Explicit targets are needed because the registry reference unit is not always SI (notably for angles).
const siKeys: Readonly<Record<string, string>> = {
    Timespan: "s", Temperature: "k", TemperatureDelta: "k", Mass: "kg", Power: "watt", Voltage: "volt",
    Current: "amp", Luminosity: "watt", Volume: "m3", Area: "m2", VolumetricFlow: "m3ps", Angle: "r",
    Length: "m", Speed: "mps", Frequency: "Hz", Acceleration: "mps2", Pressure: "Pa", Dimensionless: "none",
    AmountOfSubstance: "mol", MolarMass: "kgpmol", Density: "kgpm3", MassFlow: "kgps", MassConcentration: "kgpm3",
    MassSpecificHeat: "JpkgK", ThermalConductivity: "WpmK", DynamicViscosity: "Pas", Force: "N",
    Stiffness: "Npm", Torque: "Nm", Inductance: "H", MagneticFlux: "Wb", Resistance: "ohm",
    ApparentPower: "VA", ReactivePower: "var", Energy: "J", MomentOfInertia: "kgm2", MassMoment: "kgm",
    AngularVelocity: "radps", TorqueConstant: "NmpA", BackEmfConstant: "Vsprad",
    RotationalViscousFriction: "Nmsprad", Concentration: "fraction", ReactiveEnergy: "vars",
};

function toSI(id: string, quantityKind: string, unit: string, value: IFieldValue): { unit: string; value: NumericValue } {
    if (typeof value !== "number" && !Array.isArray(value)) {
        throw new ModelError("MISSING_FIELD_DATA", id, "The classical session needs numeric field samples");
    }
    const sourceKey = checkUnit(id, quantityKind, unit);
    const quantity = registeredQuantity(quantityKind);
    const units = quantity && quantityUnits(quantity);
    const target = quantity && units && units[siKeys[quantity]];
    if (!target || !units) throw new ModelError("UNSUPPORTED_UNIT", id, "No SI target for " + quantityKind);
    const convert = (sample: number): number => {
        let result: number;
        try {
            result = Quantity.Convert(sample, units[sourceKey], target);
        } catch {
            throw new ModelError("INVALID_FIELD_VALUE", id, "Cannot convert field sample to SI");
        }
        return result;
    };
    return {
        unit: target.symbol || "1",
        value: typeof value === "number" ? convert(value) : value.map(convert),
    };
}

/** Use the same physical bounds for the initial SI samples and for each candidate value. */
export function checkSamples(field: BoundField, value: NumericValue): void {
    const quantity = registeredQuantity(field.quantityKind);
    const nonnegative = quantity === "Density" || quantity === "Pressure" ||
        quantity === "AmountOfSubstance" || field.bindings.some(b => b.role === "settlement");
    const invalid = (v: number) => !Number.isFinite(v) || (quantity === "Temperature" && v <= 0) || (nonnegative && v < 0);
    if (typeof value === "number" ? invalid(value) : value.some(invalid)) {
        throw new ModelError("INVALID_FIELD_VALUE", field.id, "Field sample outside the physical range");
    }
}

/** Normalize only the standard roles. Extensions own the spelling of their names. */
export function fieldRole(name: string): string {
    return fieldRule(name)?.name ?? name;
}

/** Match inventory components and molar masses by the same locale-independent species order. */
export function sortedSpecies(amounts: readonly ISpeciesAmount[]): readonly ISpeciesAmount[] {
    return [...amounts].sort((a, b) => a.speciesId < b.speciesId ? -1 : a.speciesId > b.speciesId ? 1 : 0);
}

function explicitField(model: IPhysicsModel, id: string, bindings: readonly Binding[]): BoundField {
    const quantityKind = model.getProperty<string>(id, "physics.Field.quantityKind")!;
    const unit = model.getProperty<string>(id, "physics.Field.unit")!;
    const initial = model.getProperty<IFieldValue>(id, "physics.Field.initialValue")!;
    const sampling = model.getProperty<ISampling>(id, "physics.Field.sampling")!;
    const componentShape = model.getProperty<readonly number[]>(id, "physics.Field.componentShape")!;
    const si = toSI(id, quantityKind, unit, initial);
    const value = sampling.kind === "uniform" && !componentShape.length && typeof si.value !== "number"
        ? si.value[0] : si.value;
    const key = model.propertyId(id, "physics.Field.initialValue") ?? id;
    return { id, key, quantityKind, unit: si.unit, value, sampling, componentShape, bindings };
}

/** Bind only members of the selected system and fields they explicitly reference. */
export function bindFields(model: IPhysicsModel, members: ReadonlySet<string>): readonly BoundField[] {
    const bindings = new Map<string, Binding[]>();
    const fields: BoundField[] = [];
    for (const ownerId of [...members].sort()) {
        if (model.isA(ownerId, "physics.Field") && !bindings.has(ownerId)) bindings.set(ownerId, []);
        const assigned = new Set<string>();
        for (const type of ["physics.gravityField", "physics.representationField", "physics.interfaceField"]) {
            for (const link of model.outgoing(ownerId, type)) {
                const name = type === "physics.gravityField" ? "gravity" : model.getProperty<string>(link.id, type + ".role")!;
                const role = fieldRole(name);
                assigned.add(role);
                const id = link.ofin!.id;
                const list = bindings.get(id) ?? [];
                list.push({ ownerId, role });
                bindings.set(id, list);
            }
        }

        // Initial attributes supply missing fields in the session only. A shared property retains its identity.
        function uniform(role: string, value: BoundField["value"], attribute?: string) {
            if (assigned.has(role)) return;
            const quantityKind = fieldRule(role)!.quantity;
            const unit = quantityUnits(quantityKind)![siKeys[quantityKind]].symbol;
            const base = `session:${ownerId}:${role}`;
            let id = base;
            for (let i = 1; model.resolve(id) || model.resource(id); ++i) id = base + "#" + i;
            const key = attribute ? model.propertyId(ownerId, attribute) ?? id : id;
            fields.push({
                id, key, quantityKind, unit, value, sampling: { kind: "uniform" },
                componentShape: typeof value === "number" ? [] : [value.length], bindings: [{ ownerId, role }],
            });
        }
        if (model.isA(ownerId, "physics.PhysicalSystem")) uniform("gravity", [0, 0, 0]);
        if (!model.isA(ownerId, "physics.Medium")) continue;
        if (model.getProperty(ownerId, "physics.Medium.thermalMode") !== "none") {
            const att = "physics.Medium.initialTemperature";
            uniform("temperature", model.getProperty<number>(ownerId, att)!, att);
        }
        if (model.isA(ownerId, "physics.GranularMedium")) {
            const att = "physics.GranularMedium.initialSettlement";
            uniform("settlement", model.getProperty<number>(ownerId, att)!, att);
        }
        const att = "physics.FluidMedium.initialMoles";
        const species = model.getProperty<readonly ISpeciesAmount[]>(ownerId, att);
        if (species && model.getProperty(ownerId, "physics.FluidMedium.phase") === "gas") {
            uniform("molarInventory", sortedSpecies(species).map(item => item.moles), att);
            if (produces(model, ownerId, "pressure", members)) {
                // The gas law replaces both placeholders before the first snapshot is published.
                uniform("pressure", 0);
                uniform("density", 0);
            }
        }
    }

    for (const [id, list] of bindings) fields.push(explicitField(model, id, list));
    const writers = new Map<string, string>();
    for (const field of fields) {
        checkSamples(field, field.value);
        for (const { ownerId, role } of field.bindings) {
            if (!produces(model, ownerId, role.toLowerCase(), members)) continue;
            if (writers.has(field.key)) throw new ModelError("MULTIPLE_PRODUCERS", ownerId, "Shared field " + field.key);
            writers.set(field.key, ownerId);
        }
    }
    fields.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    return fields.map(field => ({ ...field, producerId: writers.get(field.key) }));
}

export type Compaction = Extract<IConstitutiveParameters, { kind: "snowCompaction" }>;

/** A local law owns its canonical buffer even without collision pairs. Check its initial cap once. */
export function bindCompaction(
    design: IPhysicsModel, members: ReadonlySet<string>, fields: ReadonlyMap<string, BoundField>,
): ReadonlyMap<string, Compaction> {
    const laws = new Map<string, Compaction>();
    for (const { key, id, producerId, bindings, value } of fields.values()) {
        if (!producerId || !bindings.some(b => b.ownerId === producerId && b.role === "settlement")) continue;
        for (const link of design.incoming(producerId, "physics.lawForMedium")) {
            const law = link.oini!.id;
            if (!members.has(law) || !design.getProperty(law, "physics.PhysicalLaw.enabled")) continue;
            const params = design.getProperty<IConstitutiveParameters>(law, "physics.ConstitutiveLaw.parameters")!;
            if (params.kind !== "snowCompaction") continue;
            const limit = params.maxSettlement;
            if (typeof value === "number" ? value > limit : value.some(sample => sample > limit)) {
                throw new ModelError("INVALID_SETTLEMENT", id, "Initial settlement exceeds the constitutive limit");
            }
            laws.set(key, params);
        }
    }
    return laws;
}

// A transient settlement role can impose a new constraint on an otherwise unrestricted length.
// Permanent settlement fields are already checked at bind and on each write.
const verifiedDepths = new WeakSet<readonly number[]>();

function checkContactDepth(field: BoundField, value: NumericValue): void {
    if (typeof value !== "number" && verifiedDepths.has(value)) return;
    checkSamples(field, value);
    if (typeof value !== "number" && Object.isFrozen(value)) verifiedDepths.add(value);
}

/** Rebind only the candidate's temporary roles, always starting from the immutable design indexes. */
export function bindContactFields(
    base: FieldBindings, graph: IPhysicsModel, values: Pick<ReadonlyMap<string, NumericValue>, "get">,
): FieldBindings {
    const links = graph.instances("physics.contactField");
    if (!links.length) return base;
    const added = new Map<string, Binding[]>();
    const writers = new Map<string, string>();
    const contacts = new Map<string, Map<string, string | undefined>>();
    for (const { id } of links) {
        const { ini: ownerId, fin } = graph.ends(id);
        const field = base.fields.get(fin);
        if (!field) throw new ModelError("UNKNOWN_FIELD", fin, "Contact field outside the selected system");
        const role = fieldRole(graph.getProperty<string>(id, "physics.contactField.role")!);
        const names = contacts.get(ownerId) ?? new Map<string, string | undefined>();
        // A non-pressure role can have several targets. Only a unique ID is addressable by role.
        names.set(role, names.has(role) && names.get(role) !== fin ? undefined : fin);
        contacts.set(ownerId, names);
        const bindings = added.get(fin) ?? [];
        bindings.push({ ownerId, role });
        added.set(fin, bindings);
        if (role !== "pressure") continue;
        if (typeof values.get(field.key) !== "number") {
            throw new ModelError("INVALID_FIELD_SHAPE", fin, "Contact pressure requires a uniform scalar field");
        }
        if (produces(graph, ownerId, role)) {
            if (field.producerId || writers.has(field.key)) {
                throw new ModelError("MULTIPLE_PRODUCERS", ownerId, "Shared field " + field.key);
            }
            writers.set(field.key, ownerId);
        }
    }

    const fields = new Map(base.fields);
    for (const field of base.fields.values()) {
        const bindings = added.get(field.id);
        const writer = writers.get(field.key);
        if (!bindings && !writer) continue;
        const bound = {
            ...field, producerId: writer ?? field.producerId,
            bindings: bindings ? [...field.bindings, ...bindings] : field.bindings,
        };
        if (bindings?.some(b => b.role === "settlement") && !field.bindings.some(b => b.role === "settlement")) {
            checkContactDepth(bound, values.get(field.key)!);
        }
        fields.set(field.id, bound);
    }
    const roles = new Map(base.roles);
    for (const [ownerId, names] of contacts) roles.set(ownerId, names);
    return { fields, roles };
}
