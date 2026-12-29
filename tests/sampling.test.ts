/**
 * Checks scalar and vector sampling in the coordinates of a field's support.
 * Interpolation must preserve component order at grid boundaries and on singleton axes.
 */
import { describe, expect, it } from "vitest";
import { sampleField } from "../src/classical/sampling.js";

const uniform = { id: "constant", sampling: { kind: "uniform" }, componentShape: [] } as const;
const grid = {
    id: "grid", componentShape: [],
    sampling: { kind: "regularGrid", counts: [3], origin: [-1], spacing: [2], interpolation: "linear" },
} as const;

describe("sampling SI fields in support coordinates", () => {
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
