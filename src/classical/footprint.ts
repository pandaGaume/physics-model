/**
 * Distributes a local settlement increment over the same contact disc used for overlap checks.
 * Translate the sampled disc with the interpolation weights of its centre. No single grid
 * point wins a tie. The cached footprint contains geometry only, never a depth or a pressure.
 */

import type { Vec3 } from "../model/values.js";
import type { BoundField } from "./fields.js";
import { gridCoordinate } from "./sampling.js";

type Grid = Extract<BoundField["sampling"], { kind: "regularGrid" }>;

export interface Footprint {
    readonly cells: readonly number[];
    readonly weights: readonly number[];
}

/** A single loaded node on a coarse grid gives ordinary multilinear distribution.
 * A resolved plane gives full displacement inside the disc and partial coverage at its edge.
 * Grids without two surface axes represent a point measurement in their own coordinates.
 */
export function bindFootprint(grid: Grid, area: number): (local: Vec3) => Footprint {
    const { counts, spacing } = grid;
    const squaredRadius = area / Math.PI;
    const plane = counts.length === 2;
    const rx = plane ? Math.floor(Math.sqrt(squaredRadius) / spacing[0]) : 0;
    const ry = plane ? Math.floor(Math.sqrt(squaredRadius) / spacing[1]) : 0;
    const axes = counts.length;
    let last: Vec3 | undefined, cached: Footprint;
    return local => {
        if (last && local[0] === last[0] && (axes < 2 || local[1] === last[1]) &&
            (axes < 3 || local[2] === last[2])) return cached;
        const u = gridCoordinate(grid, 0, local[0]);
        const v = axes > 1 ? gridCoordinate(grid, 1, local[1]) : 0;
        const w = axes > 2 ? gridCoordinate(grid, 2, local[2]) : 0;
        const x = Math.floor(u), y = Math.floor(v), z = Math.floor(w);
        const a = u - x, b = v - y, c = w - z;
        const ny = counts[1] ?? 1, nz = counts[2] ?? 1;
        const cells: number[] = [], weights: number[] = [];
        const firstX = Math.max(0, x - rx), endX = Math.min(counts[0] - 1, Math.ceil(u) + rx);
        const firstY = Math.max(0, y - ry), endY = Math.min(ny - 1, Math.ceil(v) + ry);
        for (let i = firstX; i <= endX; i++) {
            // Squared half-width in the two discs centred at x and x+1. A negative value
            // excludes the row. Singleton/profile axes have no transverse neighbours.
            const left = squaredRadius - ((i - x) * spacing[0]) ** 2;
            const right = squaredRadius - ((i - x - 1) * spacing[0]) ** 2;
            for (let j = firstY; j <= endY; j++) {
                let weight: number;
                if (rx === 0 && ry === 0) {
                    weight = (i === x ? 1 - a : a) * (j === y ? 1 - b : b);
                } else {
                    const lower = ((j - y) * spacing[1]) ** 2, upper = ((j - y - 1) * spacing[1]) ** 2;
                    const first = (lower <= left ? 1 - b : 0) + (upper <= left ? b : 0);
                    const second = (lower <= right ? 1 - b : 0) + (upper <= right ? b : 0);
                    weight = (1 - a) * first + a * second;
                }
                if (!weight) continue;
                const cell = (i * ny + j) * nz + z;
                cells.push(cell);
                weights.push(weight * (1 - c));
                if (c) {
                    cells.push(cell + 1);
                    weights.push(weight * c);
                }
            }
        }
        last = local;
        return cached = { cells, weights };
    };
}

// Cells are emitted once each, in row-major order. Disjoint footprints need no
// per-sample map, including a stationary landing on a fine grid.
function intersects(a: readonly number[], b: readonly number[]): boolean {
    if (a[a.length - 1] < b[0] || b[b.length - 1] < a[0]) return false;
    let i = 0, j = 0;
    while (i < a.length && j < b.length) {
        if (a[i] === b[j]) return true;
        if (a[i] < b[j]) i++;
        else j++;
    }
    return false;
}

/** Combine simultaneous loads before touching the grid, including writes through aliases.
 * Apply the material rate limit once to the total displacement of each sample.
 */
export function combineLoads(loads: readonly { footprint: Footprint; displacement: number }[], limit: number): Footprint | undefined {
    let shared = false;
    for (let i = 1; i < loads.length && !shared; i++) {
        for (let j = 0; j < i; j++) {
            if (intersects(loads[i].footprint.cells, loads[j].footprint.cells)) {
                shared = true;
                break;
            }
        }
    }
    if (!shared) return;
    const sum = new Map<number, number>();
    for (const { footprint: { cells, weights }, displacement } of loads) {
        for (let i = 0; i < cells.length; i++) {
            const cell = cells[i];
            sum.set(cell, (sum.get(cell) ?? 0) + weights[i] * displacement);
        }
    }
    const cells: number[] = [], weights: number[] = [];
    for (const [cell, total] of sum) {
        cells.push(cell);
        weights.push(Math.min(limit, total));
    }
    return { cells, weights };
}
