/**
 * Describes the serializable values carried by physical ATT declarations.
 * Tuple order, coordinate conventions and field shapes are shared by graph validation and simulation.
 */

import type { IResourceRef } from "./contracts.js";

/** Three components in the declared reference frame. */
export type Vec3 = readonly [number, number, number];
/** Unit quaternion in x, y, z, w order. */
export type Quat = readonly [number, number, number, number];
/** Nine entries in row-major order. */
export type Mat3 = readonly [...Vec3, ...Vec3, ...Vec3];
/** Translation in metres and rotation from local to parent coordinates. */
export interface IPose3 {
    readonly position: Vec3;
    readonly orientation: Quat;
}

/** Orthonormal row-major basis and translation in the parent frame. */
export interface IFrameTransform {
    readonly translation: readonly number[];
    readonly basis: readonly number[];
}

/** Embedded geometry or a reference to a resource in the same design. */
export type IGeometry =
    | { kind: "point"; position: readonly number[] }
    | { kind: "plane"; point: Vec3; normal: Vec3; area?: number }
    | { kind: "box"; min: readonly number[]; max: readonly number[] }
    | { kind: "sphere"; center: Vec3; radius: number }
    | { kind: "asset" | "topology"; resource: string | IResourceRef };

/** A body-local collision support. The optional medium is selected from bodyMedium. */
export interface ISupport {
    readonly id: string;
    readonly kind: "point" | "sphere";
    readonly centerBody: Vec3;
    readonly radius?: number;
    readonly patchArea: number;
    readonly mediumId?: string;
}

/** Species fractions in a single mass or mole basis. */
export interface IComposition {
    readonly basis: "mass" | "mole";
    readonly components: readonly { speciesId: string; fraction: number }[];
}

/** Initial amount in mol and molar mass in kg/mol. */
export interface ISpeciesAmount {
    readonly speciesId: string;
    readonly moles: number;
    readonly molarMass: number;
}

/** Uniform sampling or a regular grid with one to three axes. */
export type ISampling = { kind: "uniform" } | {
    kind: "regularGrid";
    origin: readonly number[];
    spacing: readonly number[];
    counts: readonly number[];
    interpolation: "nearest" | "linear";
};

/** A scalar, a flat row-major array, or a registered resource id or descriptor. */
export type IFieldValue = number | readonly number[] | string | IResourceRef;

/** Parameters of a V1 constitutive law in SI units. */
export type IConstitutiveParameters =
    | { kind: "idealGas" }
    | { kind: "lumpedThermal" }
    | { kind: "snowCompaction"; yieldPressure: number; plasticViscosity: number;
        maxSettlement: number; maxSettlementRate: number };

/** Parameters of a V1 transfer in SI units. */
export type ITransferParameters =
    | { kind: "contactPenalty"; stiffness: number; damping: number; friction: number;
        velocityEpsilon: number; heatFractionBody: number }
    | { kind: "thermalConductance"; coefficient: number }
    | { kind: "molarDiffusion"; speciesId: string; diffusivity: number; pathLength: number }
    | { kind: "ohmic"; conductance: number; heatFractionSource: number };
