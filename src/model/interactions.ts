/**
 * Checks constitutive parameters, transfer endpoints and contact templates in the design.
 * When transient links change, it checks active contacts, their local transfers and area budgets.
 */

import { ModelError, type IPhysicsModel } from "./contracts.js";
import type { IConstitutiveParameters, IGeometry, ISpeciesAmount, ISupport, ITransferParameters, Vec3 } from "./values.js";

type ParameterRules = Record<string, (value: unknown) => boolean>;
const positive = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v > 0;
const nonnegative = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;
const fraction = (v: unknown) => typeof v === "number" && v >= 0 && v <= 1;

const constitutive: Record<IConstitutiveParameters["kind"], ParameterRules> = {
    idealGas: {},
    lumpedThermal: {},
    snowCompaction: {
        yieldPressure: nonnegative, plasticViscosity: positive,
        maxSettlement: nonnegative, maxSettlementRate: nonnegative,
    },
};

const transfers: Record<ITransferParameters["kind"], ParameterRules> = {
    contactPenalty: {
        stiffness: positive, damping: nonnegative, friction: nonnegative,
        velocityEpsilon: positive, heatFractionBody: fraction,
    },
    thermalConductance: { coefficient: nonnegative },
    molarDiffusion: {
        speciesId: v => typeof v === "string" && v.trim().length > 0,
        diffusivity: nonnegative, pathLength: positive,
    },
    ohmic: { conductance: nonnegative, heatFractionSource: fraction },
};

function checkParameters(model: IPhysicsModel, law: string, type: "ConstitutiveLaw" | "Transfer"): void {
    const kernel = model.getProperty<string>(law, "physics.PhysicalLaw.kernelKind")!;
    const params = model.getProperty<Record<string, unknown>>(law, `physics.${type}.parameters`)!;
    const table: Record<string, ParameterRules> = type === "Transfer" ? transfers : constitutive;
    if (kernel !== params.kind || !Object.hasOwn(table, kernel)) {
        throw new ModelError("INVALID_KERNEL", law, `Expected matching ${type} kernelKind and parameters.kind`);
    }
    const rules = table[kernel]!;
    for (const [name, validate] of Object.entries(rules)) {
        if (!validate(params[name])) throw new ModelError("INVALID_PARAMETER", law, `Invalid ${kernel}.${name}`);
    }
    for (const name of Object.keys(params)) {
        if (name !== "kind" && !Object.hasOwn(rules, name)) {
            throw new ModelError("INVALID_PARAMETER", law, `Unknown ${kernel}.${name}`);
        }
    }
}

function enabled(model: IPhysicsModel, law: string): boolean {
    return model.getProperty(law, "physics.PhysicalLaw.enabled") !== false;
}

function participates(model: IPhysicsModel, surface: string, medium: string): boolean {
    return model.outgoing(surface, "physics.interfaceParticipant").some(link => link.ofin?.id === medium);
}

function checkConstitutiveLaws(model: IPhysicsModel): void {
    for (const law of model.instances("physics.ConstitutiveLaw")) {
        checkParameters(model, law.id, "ConstitutiveLaw");
    }
    const assigned = new Set<string>();
    const thermal = new Set<string>();
    for (const link of model.instances("physics.lawForMedium")) {
        const { ini: law, fin: medium } = model.ends(link.id);
        if (!enabled(model, law)) continue;
        const role = model.getProperty<string>(link.id, "physics.lawForMedium.role")!;
        const key = JSON.stringify([medium, role]);
        if (assigned.has(key)) throw new ModelError("DUPLICATE_LAW", link.id, `Multiple active laws for ${medium}.${role}`);
        assigned.add(key);
        const kernel = model.getProperty(law, "physics.PhysicalLaw.kernelKind");
        if (kernel === "idealGas") checkGas(model, link.id, medium);
        if (kernel === "lumpedThermal") {
            if (model.getProperty(medium, "physics.Medium.thermalMode") !== "lumped") {
                throw new ModelError("INVALID_MEDIUM", link.id, "A lumped thermal law needs a lumped medium");
            }
            if (thermal.has(medium)) {
                throw new ModelError("DUPLICATE_LAW", link.id, `Multiple active capacity laws for ${medium}`);
            }
            thermal.add(medium);
        }
        if (kernel === "snowCompaction" && !model.isA(medium, "physics.GranularMedium")) {
            throw new ModelError("INVALID_MEDIUM", link.id, "Snow compaction needs a granular medium");
        }
    }
}

function checkGas(model: IPhysicsModel, subject: string, medium: string): readonly ISpeciesAmount[] {
    const inventory = model.getProperty<readonly ISpeciesAmount[]>(medium, "physics.FluidMedium.initialMoles");
    if (model.getProperty(medium, "physics.FluidMedium.phase") !== "gas" ||
        model.getProperty(medium, "physics.Medium.thermalMode") !== "fixed" || !inventory) {
        throw new ModelError("INVALID_MEDIUM", subject, `Expected an isothermal gas with inventory at ${medium}`);
    }
    const domain = model.outgoing(medium, "physics.occupies")[0]!.ofin!.id;
    const volume = model.getProperty<number>(domain, "physics.PhysicalDomain.measure");
    const geometry = model.getProperty<{ kind: string }>(domain, "physics.PhysicalDomain.geometry")!;
    if (model.getProperty(domain, "physics.PhysicalDomain.dimension") !== 3 ||
        (volume === undefined ? geometry.kind !== "box" && geometry.kind !== "sphere" : volume <= 0)) {
        throw new ModelError("INVALID_VOLUME", subject, `Expected a positive gas volume at ${domain}`);
    }
    return inventory;
}

function checkExchange(model: IPhysicsModel, transfer: string, source: string, destination: string): void {
    if (source === destination) throw new ModelError("INVALID_EXCHANGE", transfer, "Expected two distinct media");
    if (!enabled(model, transfer)) return;
    const params = model.getProperty<ITransferParameters>(transfer, "physics.Transfer.parameters")!;
    if (params.kind === "molarDiffusion") {
        const species = (medium: string) => checkGas(model, transfer, medium).find(item => item.speciesId === params.speciesId);
        const a = species(source), b = species(destination);
        if (!a || !b || a.molarMass !== b.molarMass) {
            throw new ModelError("INVALID_SPECIES", transfer, `Missing or inconsistent species ${params.speciesId}`);
        }
    }
    if (params.kind === "thermalConductance" || params.kind === "ohmic") {
        const acceptsHeat = (medium: string) => (model.getProperty(medium, "physics.Medium.thermalMode") ?? "none") !== "none";
        const sourceShare = params.kind === "ohmic" ? params.heatFractionSource : undefined;
        if ((sourceShare !== 0 && !acceptsHeat(source)) || (sourceShare !== 1 && !acceptsHeat(destination))) {
            throw new ModelError("INVALID_EXCHANGE", transfer, "A medium receiving heat must enable thermal exchange");
        }
    }
}

function checkPenaltySurface(model: IPhysicsModel, id: string, surface: string): void {
    const geometry = model.getProperty<{ kind: string }>(surface, "physics.PhysicalDomain.geometry")!;
    if (geometry.kind !== "plane" || model.getProperty(surface, "physics.Interface.boundaryKind") !== "sharp") {
        throw new ModelError("INVALID_CONTACT_SURFACE", id, "The V1 contact penalty requires a sharp plane in 3D");
    }
}

function checkTransfer(model: IPhysicsModel, id: string): void {
    checkParameters(model, id, "Transfer");
    const binding = model.outgoing(id, "physics.transferOnInterface")[0];
    const surface = binding?.ofin?.id;
    const source = model.outgoing(id, "physics.transferSource")[0]?.ofin?.id;
    const destination = model.outgoing(id, "physics.transferDestination")[0]?.ofin?.id;
    if (binding && surface && model.getProperty(binding.id, "physics.transferOnInterface.mode") === "exposed") {
        const kernel = model.getProperty(id, "physics.PhysicalLaw.kernelKind");
        if (kernel === "contactPenalty") {
            throw new ModelError("INVALID_TRANSFER", id, "An exposed transfer cannot act on a contact");
        }
        if (enabled(model, id) && (kernel === "thermalConductance" || kernel === "molarDiffusion") &&
            model.getProperty(surface, "physics.PhysicalDomain.dimension") !== 2) {
            throw new ModelError("INVALID_EXCHANGE", id, "An exposed surface exchange requires a 2D interface");
        }
        if (!source || !destination || !participates(model, surface, source) || !participates(model, surface, destination)) {
            throw new ModelError("INVALID_TRANSFER", id, "Expected source and destination on the exposed interface");
        }
        checkExchange(model, id, source, destination);
        return;
    }
    // Both direct transfers and templates acquire their media from each local contact.
    if (source || destination) throw new ModelError("INVALID_TRANSFER", id, "A contact transfer cannot declare its own media");
    const penalty = enabled(model, id) && model.getProperty(id, "physics.PhysicalLaw.kernelKind") === "contactPenalty";
    if (surface && penalty) checkPenaltySurface(model, id, surface);
}

function checkContact(model: IPhysicsModel, id: string, active: boolean): void {
    const { ini: body, fin: surface } = model.ends(id);
    const supportId = model.getProperty(id, "physics.contact.supportId");
    const supports = model.getProperty<readonly ISupport[]>(body, "physics.RigidBody.supports");
    const support = supports?.find(s => s.id === supportId);
    if (!support) throw new ModelError("UNKNOWN_SUPPORT", id, `Unknown body support ${supportId}`);
    const target = model.outgoing(id, "physics.contactTargetMedium")[0]!.ofin!.id;
    if (!participates(model, surface, target)) {
        throw new ModelError("INVALID_TARGET", id, "Contact target is outside the interface");
    }
    const pad = model.outgoing(id, "physics.contactBodyMedium")[0]?.ofin?.id;
    if (pad && (!model.outgoing(body, "physics.bodyMedium").some(link => link.ofin?.id === pad) ||
        (support.mediumId !== undefined && support.mediumId !== pad))) {
        throw new ModelError("INVALID_MEDIUM", id, "Contact medium does not match the body support");
    }

    let penalties = 0;
    const bound = new Set<string>();
    for (const link of model.incoming(id, "physics.transferOnContact")) {
        const law = link.oini!.id;
        if (bound.has(law)) throw new ModelError("DUPLICATE_TRANSFER", link.id, `Repeated binding of ${law} on ${id}`);
        bound.add(law);
        const template = model.outgoing(law, "physics.transferOnInterface")[0];
        if (template && model.getProperty(template.id, "physics.transferOnInterface.mode") === "exposed") {
            throw new ModelError("INVALID_TRANSFER", law, "An exposed transfer cannot act on a contact");
        }
        if (template && template.ofin?.id !== surface) {
            throw new ModelError("INVALID_TRANSFER", link.id, "The contact lies outside the template interface");
        }
        if (!enabled(model, law)) continue;
        if (model.getProperty(law, "physics.PhysicalLaw.kernelKind") === "contactPenalty") {
            if (!template) checkPenaltySurface(model, law, surface);
            penalties++;
        } else {
            if (!pad) throw new ModelError("MISSING_MEDIUM", id, "The local exchange needs contactBodyMedium");
            checkExchange(model, law, pad, target);
        }
    }
    if (active && penalties !== 1) {
        throw new ModelError("INVALID_REACTION", id, "An active contact needs exactly one enabled contactPenalty binding");
    }
}

/** Validate V1 laws and interface bindings once when compiling the design. */
export function checkInteractions(model: IPhysicsModel): void {
    checkConstitutiveLaws(model);
    for (const transfer of model.instances("physics.Transfer")) checkTransfer(model, transfer.id);
}

/** Check the active patches and their local transfers against the compiled design. */
export function checkSessionInteractions(model: IPhysicsModel): void {
    const identities = new Set<string>(), patches = new Set<string>(), points = new Set<string>();
    const covered = new Map<string, number>();
    for (const { id } of model.instances("physics.contact")) {
        const { ini: body, fin: surface } = model.ends(id);
        const support = model.getProperty(id, "physics.contact.supportId");
        const patch = model.getProperty(id, "physics.contact.patchId");
        const identity = JSON.stringify([body, support, surface, patch]);
        if (identities.has(identity)) throw new ModelError("DUPLICATE_CONTACT", id, "Repeated contact identity");
        identities.add(identity);
        const active = model.getProperty(id, "physics.contact.active") === true;
        if (active) {
            const cell = JSON.stringify([surface, patch]);
            const point = model.getProperty<Vec3>(id, "physics.contact.contactPoint");
            const location = JSON.stringify([surface, point]);
            if (patches.has(cell) || (point && points.has(location))) {
                throw new ModelError("OVERLAPPING_CONTACTS", id, "Two active contacts occupy the same patch or point");
            }
            patches.add(cell);
            if (point) points.add(location);
            const area = model.getProperty<number>(id, "physics.contact.area");
            if (area !== undefined) covered.set(surface, (covered.get(surface) ?? 0) + area);
        }
        checkContact(model, id, active);
    }
    // Each patch contributes once, regardless of how many transfers use it.
    for (const [surface, total] of covered) {
        const geometry = model.getProperty<IGeometry>(surface, "physics.PhysicalDomain.geometry")!;
        const area = model.getProperty<number>(surface, "physics.PhysicalDomain.measure") ??
            (geometry.kind === "plane" ? geometry.area : undefined);
        if (area !== undefined && total - area > 1e-12 * area) {
            throw new ModelError("CONTACT_AREA_EXCEEDED", surface, `Active contacts cover ${total} m² of ${area} m²`);
        }
    }
}
