/**
 * Samples SI fields in support coordinates with nearest or multilinear interpolation.
 * Grid axes precede component axes in the row-major buffer, so vectors share scalar grid indexing.
 */

import { ModelError } from "../model/contracts.js";
import type { BoundField } from "./fields.js";

type SampledField = Pick<BoundField, "id" | "sampling" | "componentShape">;
type Grid = Extract<BoundField["sampling"], { kind: "regularGrid" }>;

/** Use identical roundoff rules for interpolation, nearest field reads and path clipping.
 * Keep out-of-grid coordinates intact so a sweep from an airborne point can be clipped later.
 */
export function gridCoordinate(grid: Grid, axis: number, x: number): number {
    const last = grid.counts[axis] - 1, origin = grid.origin[axis], spacing = grid.spacing[axis];
    if (x === origin) return 0;
    if (x === origin + last * spacing) return last;
    const u = (x - origin) / spacing;
    // Knots and nearest-neighbour boundaries can both pick up noise in a rotated frame.
    const half = Math.round(2 * u) / 2;
    return Math.abs(u - half) <= 4 * Number.EPSILON * Math.max(1, last) ? half : u;
}

function coordinatesOf(id: string, grid: Grid, position: readonly number[], airborne = false): number[] | undefined {
    const coordinates = new Array<number>(grid.counts.length);
    for (let i = 0; i < coordinates.length; i++) {
        const u = gridCoordinate(grid, i, position[i]);
        if (!Number.isFinite(u) || u < 0 || u > grid.counts[i] - 1) {
            if (airborne && Number.isFinite(u)) return undefined;
            throw new ModelError("OUTSIDE_FIELD", id, `Position outside the grid on axis ${i}`);
        }
        coordinates[i] = u;
    }
    return coordinates;
}

// Differentiate the multilinear interpolant by interpolating neighbour differences.
// Exact interior knots use the mean of both slopes. Single-sample axes have zero slope.
function scalarGradient(
    data: readonly number[], counts: readonly number[], spacing: readonly number[],
    coordinates: readonly number[], gradient: number[],
): void {
    let stride = 1;
    for (let axis = counts.length - 1; axis >= 0; axis--) {
        const x = coordinates[axis];
        const left = Math.max(0, Math.ceil(x) - 1), right = Math.min(counts[axis] - 1, Math.floor(x) + 1);
        let slope = 0;
        if (right !== left) {
            for (let mask = 0; mask < 2 ** (counts.length - 1); mask++) {
                let index = 0, bit = 0, weight = 1;
                for (let j = 0; j < counts.length; j++) {
                    if (axis === j) {
                        index = index * counts[j] + left;
                        continue;
                    }
                    const lower = Math.floor(coordinates[j]), fraction = coordinates[j] - lower;
                    const upper = (mask >> bit++) & 1;
                    index = index * counts[j] + lower + upper;
                    weight *= upper ? fraction : 1 - fraction;
                }
                if (weight) slope += weight * (data[index + stride * (right - left)] - data[index]);
            }
            slope /= (right - left) * spacing[axis];
        }
        gradient[axis] = slope;
        stride *= counts[axis];
    }
}

/** Sample a bound SI value in support coordinates. Components occupy the trailing row-major axes. */
export function sampleField(
    field: SampledField, value: number | readonly number[], position?: readonly number[], gradient?: [number, number, number],
): number | readonly number[] {
    const { id, sampling, componentShape } = field;
    const grid = sampling.kind === "regularGrid" ? sampling : undefined;
    if ((grid && position?.length !== grid.counts.length) ||
        (position !== undefined && (!Array.isArray(position) || !position.every(Number.isFinite)))) {
        throw new ModelError("INVALID_SAMPLE_POSITION", id, "Expected finite coordinates on each support axis");
    }

    const width = componentShape.reduce((size, n) => size * n, 1);
    const data = typeof value === "number" ? [value] : value;
    const counts = grid?.counts ?? [];
    if (data.length !== counts.reduce((size, n) => size * n, width)) {
        throw new ModelError("INVALID_FIELD_SHAPE", id, "Sample buffer does not match the field shape");
    }

    const coordinates = grid ? coordinatesOf(id, grid, position!)! : [];

    if (grid?.interpolation === "nearest") {
        for (let i = 0; i < coordinates.length; i++) coordinates[i] = Math.round(coordinates[i]);
    }
    if (gradient && !componentShape.length && grid?.interpolation === "linear") {
        scalarGradient(data, counts, grid.spacing, coordinates, gradient);
    }
    const result = interpolate(id, grid, coordinates, data, width, grid?.interpolation === "linear");
    return componentShape.length ? Object.freeze(result) : result[0];
}

/** Reconstruct a continuous surface even when field queries select the nearest sample.
 * Geometry and elastic energy use the same weights.
 */
export function depthAt(
    id: string, grid: Grid, data: readonly number[], local: readonly number[], airborne: boolean,
    gradient?: [number, number, number],
): number {
    const coordinates = coordinatesOf(id, grid, local, airborne);
    if (!coordinates) return 0;
    const { counts, spacing } = grid;
    let cell = 0, atNode = true;
    for (let i = 0; i < coordinates.length; i++) {
        if (!Number.isInteger(coordinates[i])) {
            atNode = false;
            break;
        }
        cell = cell * counts[i] + coordinates[i];
    }
    if (atNode) {
        // At a sample only the two neighbours on each axis contribute to its derivative.
        if (gradient) {
            let stride = 1;
            for (let axis = counts.length - 1; axis >= 0; axis--) {
                const left = coordinates[axis] > 0 ? 1 : 0;
                const right = coordinates[axis] < counts[axis] - 1 ? 1 : 0;
                gradient[axis] = left + right ? (data[cell + right * stride] - data[cell - left * stride]) /
                    ((left + right) * spacing[axis]) : 0;
                stride *= counts[axis];
            }
        }
        return data[cell];
    }
    if (counts.length === 2) {
        const x = Math.floor(coordinates[0]), y = Math.floor(coordinates[1]);
        const u = coordinates[0] - x, v = coordinates[1] - y;
        if (u && v) {
            // The common bilinear case needs four reads for both height and slope.
            const i = x * counts[1] + y, j = i + counts[1];
            const a = data[i], b = data[j], c = data[i + 1], d = data[j + 1];
            if (gradient) {
                gradient[0] = ((1 - v) * (b - a) + v * (d - c)) / spacing[0];
                gradient[1] = ((1 - u) * (c - a) + u * (d - b)) / spacing[1];
            }
            // Interpolate differences so a flat patch remains exactly flat after a shift.
            const lower = a + u * (b - a), upper = c + u * (d - c);
            const depth = lower + v * (upper - lower);
            if (!Number.isFinite(depth)) throw new ModelError("INVALID_FIELD_VALUE", id, "Non-finite field sample");
            return depth;
        }
    }
    if (gradient) scalarGradient(data, counts, spacing, coordinates, gradient);
    return interpolate(id, grid, coordinates, data, 1, true)[0];
}

function interpolate(
    id: string, grid: Grid | undefined, coordinates: readonly number[], data: readonly number[], width: number, linear: boolean,
): number[] {
    const counts = grid?.counts ?? [];
    // At most eight corners in 3D. A uniform field has no grid axes and one sample.
    const result = new Array<number>(width).fill(0);
    const corners = linear ? 2 ** counts.length : 1;
    for (let mask = 0; mask < corners; mask++) {
        let index = 0, weight = 1;
        for (let axis = 0; axis < counts.length; axis++) {
            const lower = Math.floor(coordinates[axis]);
            const fraction = coordinates[axis] - lower;
            const upper = (mask >> axis) & 1;
            index = index * counts[axis] + lower + upper;
            weight *= upper ? fraction : 1 - fraction;
        }
        if (!weight) continue;
        for (let i = 0; i < width; i++) result[i] += weight * data[index * width + i];
    }
    if (!result.every(Number.isFinite)) {
        throw new ModelError("INVALID_FIELD_VALUE", id, "Non-finite field sample");
    }
    return result;
}
