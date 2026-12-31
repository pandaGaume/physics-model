/**
 * Splits a request into equal steps. Planning and evaluation compare the same rounded
 * step duration against every mechanical, thermal and material stability bound.
 */

import { ModelError } from "../model/contracts.js";
import type { ISimulationOptions } from "./contracts.js";

// A duration accumulated from several frames can differ slightly from a single division.
const tolerance = 8 * Number.EPSILON;

export function exceedsLimit(dt: number, limit: number): boolean {
    return dt > limit * (1 + tolerance);
}

/** Repartition the remaining time without leaving a final fraction below the minimum step. */
export function partition(
    duration: number, clock: number, options: ISimulationOptions, limit: number, used: number, rejected = Infinity,
): number {
    if (!Number.isFinite(duration) || duration <= 0 || !Number.isFinite(clock + duration) || clock + duration <= clock) {
        throw new ModelError("INVALID_DURATION", "step", "Expected a positive, representable duration in seconds");
    }
    if (exceedsLimit(options.minStep, limit)) {
        throw new ModelError("MIN_STEP", "step", "Stability requires a smaller substep");
    }
    const bound = Math.min(options.maxStep, limit);
    // Test the actual quotient used by the integrator. Rounding the ratio separately can
    // otherwise select the same rejected step again when it falls near an integer boundary.
    let steps = Math.max(1, Math.floor(duration / bound));
    if (exceedsLimit(duration / steps, bound)) steps++;
    if (!Number.isSafeInteger(steps) || steps > options.maxSubsteps - used) {
        throw new ModelError("MAX_SUBSTEPS", "step", "Requested duration exceeds the substep budget");
    }
    const dt = duration / steps;
    if (duration < options.minStep || exceedsLimit(options.minStep, dt)) {
        throw new ModelError("MIN_STEP", "step", "No partition fits the minimum substep");
    }
    if (dt >= rejected || exceedsLimit(dt, bound)) {
        throw new ModelError("MIN_STEP", "step", "No smaller representable step satisfies the stability bound");
    }
    return steps;
}
