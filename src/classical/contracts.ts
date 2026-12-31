/**
 * Defines the public classical session, its immutable observations and host contributions.
 * Requests use SI values and report the duration, work and losses accepted by one transaction.
 */

import type { IModelClasses, IModelLink, IPhysicsModel, IPose3, Vec3 } from "../model/index.js";
import type { IGasView } from "./gas.js";

/** A scalar or a row-major field with components on the last axes. All session values are in SI. */
export type NumericValue = number | readonly number[];

/** A load in world coordinates, applied at the centre of mass if pointWorld is omitted. */
export interface IExternalLoad {
    readonly bodyId: string;
    readonly force: Vec3;
    readonly pointWorld?: Vec3;
    readonly torque?: Vec3;
}

/** Sum of the loads on one body, with moments taken about the centre of mass. */
export interface IWrench {
    readonly bodyId: string;
    readonly force: Vec3;
    readonly torque: Vec3;
}

/** The state of one rigid body at a fixed revision. */
export interface IBodyView {
    readonly id: string;
    readonly pose: IPose3;
    readonly velocity: Vec3;
    readonly angularVelocity: Vec3;
}

/** Field values and role bindings for a single session. A producer can have several readers. */
export interface IFieldView {
    readonly id: string;
    readonly quantityKind: string;
    readonly unit: string;
    readonly value: NumericValue;
    readonly producerId?: string;
    readonly bindings: readonly { readonly ownerId: string; readonly role: string }[];
}

/** One existing contact OLINK in world coordinates and SI units. Separation removes it. */
export interface IContactView {
    /** Unique for this uninterrupted contact until the session is reset. */
    readonly id: string;
    readonly bodyId: string;
    readonly interfaceId: string;
    readonly supportId: string;
    /** Stable identity of the patch, independent of the current point or sampling cell. */
    readonly patchId: string;
    readonly gap: number;
    readonly contactPoint: Vec3;
    readonly normal: Vec3;
    readonly area: number;
    readonly pressure: number;
    readonly normalForce: number;
    readonly tangentialForce: Vec3;
}

/** Area budget (m²) of a contact plane with a declared finite measure. */
export interface IInterfaceView {
    readonly id: string;
    readonly area: number;
    readonly coveredArea: number;
    readonly exposedArea: number;
}

/** Instantaneous SI flux at the published state. Positive flow runs from source to destination. */
export type ITransferView = {
    /** Design Transfer ID. A template can have one entry per contact. */
    readonly id: string;
    readonly sourceId: string;
    readonly destinationId: string;
    readonly contactId?: string;
} & (
    | { readonly kind: "thermalConductance"; readonly area: number; readonly heatFlow: number }
    | { readonly kind: "ohmic"; readonly current: number; readonly power: number }
    | { readonly kind: "molarDiffusion"; readonly area: number; readonly speciesId: string; readonly molarFlow: number }
);

/** Immutable published state. Session revision and elapsed seconds both start at zero. */
export interface ISimulationSnapshot {
    readonly modelId: string;
    readonly revision: number;
    readonly clockSeconds: number;
    readonly bodies: readonly IBodyView[];
    readonly fields: readonly IFieldView[];
    readonly contacts: readonly IContactView[];
    readonly interfaces: readonly IInterfaceView[];
    /** Transfer rates at this revision, in W, A and mol/s. Contact entries exist only during contact. */
    readonly transfers: readonly ITransferView[];
    /** Isothermal gas states derived from the canonical inventories. */
    readonly gases: readonly IGasView[];
}

/** Read-only inputs shared by all evaluators within one substep. */
export interface IReadonlyPhysicalSnapshot extends ISimulationSnapshot,
    Pick<IPhysicsModel, "resolve" | "getProperty" | "incoming" | "outgoing"> {
    /** External forces and moments combined per body. */
    readonly loads: readonly IWrench[];
    /** Resolve an explicit or session-only field through an owner and role. */
    fieldId(ownerId: string, role: string): string | undefined;
    /** Sample in support coordinates. A uniform field needs no position. */
    sampleField(fieldId: string, position?: readonly number[]): NumericValue;
}

/** Pure evaluator output. Rates are SI increments per second, summed by canonical field before integration. */
export interface IContribution {
    readonly fieldRates?: readonly { readonly fieldId: string; readonly rate: NumericValue }[];
    /**
     * Replace the host links. Omission retains them, [] clears them.
     * A prescribed contact overrides its support/plane pair. Give every new contact
     * and its addressable medium, field and transfer relations fresh IDs.
     */
    readonly sessionLinks?: readonly IModelLink[];
}

/** Host-supplied synchronous evaluator. It must not mutate external state or retain writable session data. */
export interface ISimulationLaw {
    /** Stable identity for evaluation order and failures. */
    readonly id: string;
    /** Read one immutable stage and return contributions without publishing anything. */
    evaluate(view: IReadonlyPhysicalSnapshot, dt: number): IContribution;
}

/** Substep limits in seconds, with a work limit per request. */
export interface ISimulationOptions {
    /** Optional native constructors generated for the compiled schema. */
    readonly classes?: IModelClasses;
    /** Upper bound, default 0.002 s. */
    readonly maxStep: number;
    /** Lower bound, default 1e-7 s. */
    readonly minStep: number;
    /** Maximum charged attempts per request, including retries with contributions. Default 10,000. */
    readonly maxSubsteps: number;
    /** Evaluate in stable ID order by default. False keeps registration order. */
    readonly deterministic: boolean;
    /** Trusted evaluators supplied at bind time, never read from a design document. */
    readonly laws?: readonly ISimulationLaw[];
}

/** One diagnostic for a rejected request or substep. */
export interface IStepDiagnostic {
    readonly code: string;
    readonly subjectId?: string;
    readonly message: string;
}

/** Physical budgets in joules and moles. Unmodelled exchanges contribute zero. */
export interface IStepBalance {
    /** Signed work from loads, electrical sources and takeover or restoration of solver springs. */
    readonly externalWork: number;
    /** Work of imposed voltages, included in externalWork. */
    readonly electricalWork: number;
    /** Net heat supplied to capacities by host temperature rates. */
    readonly externalHeat: number;
    /** Net energy stored by finite heat capacities. */
    readonly thermalEnergyChange: number;
    readonly energyResidual: number;
    /** Total mechanical loss including the share transferred to thermal recipients. */
    readonly dissipatedEnergy: number;
    /** Sliding work received by capacities or thermostats, included in dissipatedEnergy. */
    readonly frictionHeat: number;
    /** Mechanical loss without a thermal recipient, including damping and compaction. */
    readonly nonThermalDissipation: number;
    /** Positive when a thermostat receives energy from the simulated system. */
    readonly heatToThermostats: number;
    readonly maxSpeciesResidual: number;
}

/** A rejected request commits no time, state or balance. */
export interface IStepReport {
    readonly ok: boolean;
    readonly revision: number;
    readonly acceptedDuration: number;
    /** Attempt count excluding discarded stability probes with no field rates or session link replacement. */
    readonly substeps: number;
    readonly diagnostics: readonly IStepDiagnostic[];
    readonly balance: IStepBalance;
}

/** An independent classical session bound to one compiled physical system. */
export interface IPhysicsSimulation {
    /** Return the last committed state, including during an evaluation. */
    read(): ISimulationSnapshot;
    /** Advance by a positive duration in seconds or return the unchanged snapshot with diagnostics. */
    step(duration: number, loads?: readonly IExternalLoad[]): {
        readonly snapshot: ISimulationSnapshot;
        readonly report: IStepReport;
    };
    /** Restore the initial state, clearing the clock, revision and transient links. */
    reset(): ISimulationSnapshot;
    /** Release the session's references. Repeated disposal is harmless. */
    dispose(): void;
}
