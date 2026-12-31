/**
 * Bound the variation of a continuous settlement surface along a trial path.
 * Grid indices select interpolation samples. Crossing a cell never creates a vertical face.
 */

import type { ISampling, Vec3 } from "../model/values.js";
import { gridCoordinate } from "./sampling.js";

type Grid = Extract<ISampling, { kind: "regularGrid" }>;

function segment(grid: Grid, from: Vec3, to: Vec3) {
    const { counts } = grid;
    const start = counts.map((_, i) => gridCoordinate(grid, i, from[i]));
    const finish = counts.map((_, i) => gridCoordinate(grid, i, to[i]));
    const delta = finish.map((x, i) => x - start[i]);
    // Clip the sweep to the sampled domain. Airborne points may be outside the grid.
    let first = 0, last = 1;
    for (let i = 0; i < counts.length; i++) {
        if (!delta[i]) {
            if (start[i] < 0 || start[i] > counts[i] - 1) return;
            continue;
        }
        const a = -start[i] / delta[i], b = (counts[i] - 1 - start[i]) / delta[i];
        first = Math.max(first, Math.min(a, b));
        last = Math.min(last, Math.max(a, b));
    }
    if (first > last) return;
    const clip = (x: number, i: number) => Math.max(0, Math.min(counts[i] - 1, x));
    const a = start.map((x, i) => clip(x + first * delta[i], i));
    const b = finish.map((x, i) => clip(x - (1 - last) * delta[i], i));
    return { a, b, first, last };
}

/** A directional derivative inside a multilinear cell is a sum of weighted edge differences.
 * Evaluate the weights on the swept interval, so a nearby steep edge off the path cannot
 * force a retry. The derivatives are expressed in metres per trial, independent of spacing.
 */
function bounds(
    counts: readonly number[], data: readonly number[], cell: number[], a: number[], delta: number[],
    begin: number, end: number,
) {
    let first = 0, middle = 0, last = 0, start = 0, finish = 0, stride = 1, sampled = false;
    for (let axis = counts.length - 1; axis >= 0; axis--) {
        if (delta[axis]) {
            for (let mask = 0; mask < 2 ** (counts.length - 1); mask++) {
                let index = 0, bit = 0, left = 1, right = 1, mixed = 1;
                for (let i = 0; i < counts.length; i++) {
                    const high = i === axis ? 0 : (mask >> bit++) & 1;
                    index = index * counts[i] + cell[i] + high;
                    if (i !== axis) {
                        const x = a[i] - cell[i] + begin * delta[i], y = a[i] - cell[i] + end * delta[i];
                        const u = high ? x : 1 - x, v = high ? y : 1 - y;
                        // For three axes the product of two linear weights is quadratic.
                        // Its middle Bernstein coefficient uses both endpoint pairings.
                        mixed = (left * v + right * u) / 2;
                        left *= u;
                        right *= v;
                    }
                }
                if (!left && !right && !mixed) continue;
                const lo = data[index], edge = data[index + stride] - lo;
                first += left * edge * delta[axis];
                middle += mixed * edge * delta[axis];
                last += right * edge * delta[axis];
                if (!sampled) {
                    start += left * (lo + edge * (a[axis] - cell[axis] + begin * delta[axis]));
                    finish += right * (lo + edge * (a[axis] - cell[axis] + end * delta[axis]));
                }
            }
            sampled = true;
        }
        stride *= counts[axis];
    }
    return { lower: Math.min(first, middle, last), upper: Math.max(first, middle, last), start, finish };
}

/** Bound the time spent loading a spring on a ramp using the actual gap and depth rate.
 * The spring time is sqrt(mass / stiffness). A steeper slope increases the frequency
 * of the tangential response in proportion to its grade, even for an arbitrarily short sweep.
 */
export function rampLimit(
    grid: Grid, depths: readonly number[], from: Vec3, to: Vec3, clearFrom: number, clearTo: number, dt: number,
    springTime: number,
): number {
    if (Math.min(clearFrom, clearTo) >= 0) return Infinity;
    const path = segment(grid, from, to);
    if (!path) return Infinity;
    const { a, b, first, last } = path;
    const { counts, spacing } = grid;
    const delta = b.map((x, i) => x - a[i]);
    const length = Math.hypot(...delta.map((d, i) => d * spacing[i]));
    if (!length) return Infinity;
    const cell = a.map((x, i) => b[i] < x ? Math.ceil(x) - 1 : Math.floor(x));
    const clear = clearFrom + first * (clearTo - clearFrom), rise = (last - first) * (clearTo - clearFrom);
    let begin = 0, min = Infinity, max = -Infinity, compression = 0;
    for (;;) {
        let end = 1, axis = -1;
        for (let i = 0; i < counts.length; i++) {
            if (!delta[i]) continue;
            const boundary = cell[i] + (delta[i] > 0 ? 1 : 0);
            const t = (boundary - a[i]) / delta[i];
            if (t < end) {
                end = t;
                axis = i;
            }
        }
        if (end > begin) {
            const { lower, upper, start, finish } = bounds(counts, depths, cell, a, delta, begin, end);
            // Bound the gap from both ends, including contacts between two clear endpoints.
            const forward = clear + begin * rise + start + Math.min(0, lower + rise) * (end - begin);
            const backward = clear + end * rise + finish - Math.max(0, upper + rise) * (end - begin);
            const gap = Math.max(forward, backward);
            if (gap < 0) {
                compression = Math.max(compression, -gap);
                min = Math.min(min, lower);
                max = Math.max(max, upper);
            }
        }
        if (axis < 0) break;
        begin = end;
        cell[axis] += Math.sign(delta[axis]);
    }
    if (!compression) return Infinity;
    const grade = Math.max(Math.abs(min), Math.abs(max)) / length;
    if (!grade) return Infinity;
    // Resolve the tangential spring time in 128 increments. Across bends, target a
    // gap error below 1/64 of the compression. Bound this extra refinement to
    // 1024 increments per spring time as compression tends to zero at first touch.
    const bend = max - min;
    const smooth = springTime / (128 * grade);
    const corner = bend ? Math.max(springTime / 1024, dt * (last - first) * compression / (64 * bend)) : Infinity;
    const limit = Math.min(smooth, corner);
    return limit < dt ? limit : Infinity;
}
