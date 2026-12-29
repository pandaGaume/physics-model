/**
 * Samples SI fields in support coordinates with nearest or multilinear interpolation.
 * Grid axes precede component axes in the row-major buffer, so vectors share scalar grid indexing.
 */

import { ModelError } from "../model/contracts.js";
import type { BoundField } from "./fields.js";

type SampledField = Pick<BoundField, "id" | "sampling" | "componentShape">;

/** Sample a bound SI value in support coordinates. Components occupy the trailing row-major axes. */
export function sampleField(
    field: SampledField, value: number | readonly number[], position?: readonly number[],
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

    const coordinates = grid?.counts.map((count, axis) => {
        const x = position![axis], origin = grid.origin[axis], spacing = grid.spacing[axis];
        const last = count - 1;
        // A decimal grid endpoint may round to either side of the final sample.
        const u = x === origin ? 0 : x === origin + last * spacing ? last : (x - origin) / spacing;
        const tolerance = 4 * Number.EPSILON * Math.max(1, last);
        if (!Number.isFinite(u) || u < -tolerance || u > last + tolerance) {
            throw new ModelError("OUTSIDE_FIELD", id, `Position outside the grid on axis ${axis}`);
        }
        const nearest = Math.round(u);
        return grid.interpolation === "nearest" || Math.abs(u - nearest) <= tolerance ? nearest : u;
    }) ?? [];

    // At most eight corners in 3D. A uniform field has no grid axes and one sample.
    const result = new Array<number>(width).fill(0);
    const corners = grid?.interpolation === "linear" ? 2 ** counts.length : 1;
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
    return componentShape.length ? Object.freeze(result) : result[0];
}
