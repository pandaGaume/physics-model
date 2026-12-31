/**
 * Checks scalar and vector sampling in the coordinates of a field's support.
 * Interpolation must preserve component order at grid boundaries and on singleton axes.
 */
import { describe, expect, it } from "vitest";
import { depthAt, sampleField } from "../src/classical/sampling.js";
import { rampLimit } from "../src/classical/settlement.js";

const uniform = { id: "constant", sampling: { kind: "uniform" }, componentShape: [] } as const;
const grid = {
    id: "grid", componentShape: [],
    sampling: { kind: "regularGrid", counts: [3], origin: [-1], spacing: [2], interpolation: "linear" },
} as const;

describe("sampling SI fields in support coordinates", () => {
    it("keeps nearest lookup independent of the continuous depth", () => {
        const sampling = { ...grid.sampling, interpolation: "nearest" } as const;
        const data = [1, 2, 3];
        for (const x of [-Number.EPSILON, 0, Number.EPSILON]) {
            expect(sampleField({ ...grid, sampling }, data, [x])).toBe(2);
            expect(depthAt("depth", sampling, data, [x], false)).toBe(1.5);
        }
        const gradient: [number, number, number] = [0, 0, 0];
        const left = depthAt("depth", sampling, data, [-1e-8], false, gradient);
        expect(left).toBeCloseTo(1.5 - 5e-9, 14);
        expect(gradient).toEqual([0.5, 0, 0]);
        expect(sampleField({ ...grid, sampling }, data, [-1e-8])).toBe(1);
    });

    it("derives contact height and slope from the same interpolant at samples, edges and interior points", () => {
        const surface = { ...grid, sampling: { ...grid.sampling,
            counts: [3, 3], origin: [0, 0], spacing: [2, 0.5],
        } };
        const data = [1, 4, 7, 5, 6, 3, 4, 1, 2];
        for (const x of [0, 0.25, 2, 3.75, 4]) for (const y of [0, 0.2, 0.5, 0.8, 1]) {
            const slope: [number, number, number] = [0, 0, 0], expected: typeof slope = [0, 0, 0];
            const depth = sampleField(surface, data, [x, y], expected);
            const contact = depthAt("depth", { ...surface.sampling, interpolation: "nearest" }, data, [x, y], false, slope);
            expect(contact).toBeCloseTo(depth as number, 13);
            slope.forEach((value, i) => expect(value).toBeCloseTo(expected[i], 13));
        }
    });

    it("detects intermediate changes of slope in either direction and on each axis", () => {
        for (const axis of [0, 1, 2]) {
            const counts = [2, 2, 2], origin = [0, 0, 0], spacing = [1, 2, 3];
            counts[axis] = 5;
            const sampling = { ...grid.sampling, counts, origin, spacing };
            const depth: number[] = [];
            for (let x = 0; x < counts[0]; x++) for (let y = 0; y < counts[1]; y++) for (let z = 0; z < counts[2]; z++) {
                const p = [x, y, z];
                depth.push(p[axis] === 2 && p[(axis + 1) % 3] === 1 ? 0.01 : 0);
            }
            const from: [number, number, number] = [0.5, 1, 1.5], to: typeof from = [...from];
            to[axis] = 3.5 * spacing[axis];
            const forward = rampLimit(sampling, depth, from, to, -0.02, -0.02, 0.002, Math.sqrt(0.001));
            expect(forward).toBeGreaterThan(0);
            expect(forward).toBeLessThan(0.002 / 3);
            expect(rampLimit(sampling, depth, to, from, -0.02, -0.02, 0.002, Math.sqrt(0.001))).toBe(forward);
            expect(rampLimit(sampling, depth, to, from, 0.002, 0.001, 0.002, Math.sqrt(0.001))).toBe(Infinity);
        }
    });

    it("bounds a diagonal sweep with equal end depths through a single 3D cell", () => {
        const sampling = { ...grid.sampling, counts: [2, 2, 2], origin: [0, 0, 0], spacing: [1, 1, 1] };
        const data = [0.01, 0.01, 0.01, 0, 0.01, 0, 0, 0.01];
        const a = [0, 0, 0] as const, b = [1, 1, 1] as const;
        const limit = rampLimit(sampling, data, a, b, -0.009, -0.009, 0.002, Math.sqrt(0.001));
        expect(limit).toBeGreaterThan(0);
        expect(limit).toBeLessThanOrEqual(0.002 / 64);
        expect(rampLimit(sampling, data, b, a, -0.009, -0.009, 0.002, Math.sqrt(0.001))).toBe(limit);
        expect(rampLimit(sampling, data, a, [1, 0, 0], -0.009, -0.009, 0.002, Math.sqrt(0.001))).toBe(Infinity);
    });

    it("differentiates multilinear depth in physical coordinates including border samples", () => {
        const field = { ...grid, sampling: {
            ...grid.sampling, counts: [2, 2, 2], origin: [0, 0, 0], spacing: [2, 3, 5],
        } };
        const data: number[] = [];
        for (const x of [0, 2]) for (const y of [0, 3]) for (const z of [0, 5]) {
            data.push(2 * x + 3 * y + x * y * z);
        }
        for (const point of [[0, 0, 0], [1, 1.5, 2.5], [2, 3, 5]]) {
            const gradient: [number, number, number] = [0, 0, 0];
            const [x, y, z] = point;
            sampleField(field, data, point, gradient);
            expect(gradient).toEqual([2 + y * z, 3 + x * z, x * y]);
        }
        const gradient: [number, number, number] = [0, 0, 0];
        sampleField(grid, [0, 3, 0], [1], gradient);
        expect(gradient).toEqual([0, 0, 0]);
    });

    it("keeps a scalar distinct from a vector and returns immutable detached components", () => {
        expect(sampleField(uniform, 0)).toBe(0);
        expect(sampleField(uniform, [12])).toBe(12);
        expect(sampleField({ ...uniform, componentShape: [1] }, [12])).toEqual([12]);
        const values = [1, 2, 3, 4];
        const sample = sampleField({ ...uniform, componentShape: [2, 2] }, values, [42, 0]);
        values[0] = 9;
        expect(sample).toEqual([1, 2, 3, 4]);
        expect(Object.isFrozen(sample)).toBe(true);
    });

    it("uses the nearest sample or linear weights on a translated and scaled grid", () => {
        const nearest = { ...grid, sampling: { ...grid.sampling, interpolation: "nearest" } } as const;
        const data = [2, 6, 14];
        expect(sampleField(grid, data, [1.5])).toBe(8);
        expect(sampleField(nearest, data, [1.5])).toBe(6);
        expect(sampleField(nearest, data, [2])).toBe(14);
        expect(sampleField(grid, data, [-1])).toBe(2);
        expect(sampleField(grid, data, [3])).toBe(14);
        for (const field of [grid, nearest]) {
            for (const position of [[-1.0001], [3.0001]]) {
                expect(() => sampleField(field, data, position)).toThrow(expect.objectContaining({
                    code: "OUTSIDE_FIELD", subjectId: "grid",
                }));
            }
        }
    });

    it("interpolates each vector component on a non-square row-major grid", () => {
        const field = {
            ...grid, componentShape: [2],
            sampling: { ...grid.sampling, counts: [2, 3], origin: [0, 0], spacing: [1, 1] },
        };
        const data = [0, 0, 1, 2, 2, 4, 10, 20, 11, 22, 12, 24];
        const sample = sampleField(field, data, [0.25, 1.5]);
        expect(sample).toEqual([4, 8]);
        expect(Object.isFrozen(sample)).toBe(true);
        expect(sampleField(field, data, [1, 2])).toEqual([12, 24]);
    });

    it("combines all eight corners with multilinear weights", () => {
        const field = {
            ...grid, sampling: { ...grid.sampling, counts: [2, 2, 2], origin: [0, 0, 0], spacing: [1, 1, 1] },
        };
        // f(x,y,z) = 4x + 2y + z + 8xyz
        expect(sampleField(field, [0, 1, 2, 3, 4, 5, 6, 15], [0.25, 0.5, 0.75])).toBe(3.5);
    });

    it("accepts roundoff at an upper edge and treats a singleton axis as a point", () => {
        const field = {
            ...grid, sampling: { ...grid.sampling, counts: [1, 4], origin: [5, 0], spacing: [2, 0.1] },
        };
        expect(sampleField(field, [1, 2, 3, 4], [5, 0.3])).toBe(4);
        expect(() => sampleField(field, [1, 2, 3, 4], [5.1, 0.3])).toThrow(/outside/);
    });

    it("requires a position of the correct rank and a finite result", () => {
        for (const position of [undefined, [], [0, 0], [NaN], [Infinity]]) {
            expect(() => sampleField(grid, [1, 2, 3], position)).toThrow(
                expect.objectContaining({ code: "INVALID_SAMPLE_POSITION" }),
            );
        }
        expect(() => sampleField(grid, [1, 2], [0])).toThrow(expect.objectContaining({ code: "INVALID_FIELD_SHAPE" }));
        expect(() => sampleField(grid, [1, NaN, 3], [0])).toThrow(expect.objectContaining({ code: "INVALID_FIELD_VALUE" }));
        expect(() => sampleField(uniform, Infinity)).toThrow(expect.objectContaining({ code: "INVALID_FIELD_VALUE" }));
    });
});
