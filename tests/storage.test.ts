/**
 * Forked field storage owns only its written pages. A rejected branch cannot change
 * a published temperature, a gas correction or the values held by another branch.
 */
import { expect, test } from "vitest";
import { FieldValues, SparseValues } from "../src/classical/storage.js";

test("writes on either side of a fork detach the modified page, including additions and deletions", () => {
    const original = new SparseValues<number>();
    for (let i = 0; i < 500; i++) original.set(String(i), i);
    const branch = original.fork();
    original.set("32", 999);
    original.delete("0");
    branch.set("33", 123);
    branch.delete("499");
    branch.set("extra", 12);
    const second = branch.fork();
    second.delete("extra");
    second.set("0", 10);
    expect(original.has("0")).toBe(false);
    expect(original.has("extra")).toBe(false);
    expect(original.get("499")).toBe(499);
    expect(original.get("33")).toBe(33);
    expect(branch.get("32")).toBe(32);
    expect(branch.get("0")).toBe(0);
    expect(branch.get("extra")).toBe(12);
    expect(second.get("extra")).toBeUndefined();
    expect(second.get("33")).toBe(123);
    expect(second.has("499")).toBe(false);
});

test("restoring initial scalar values and clearing carried moles preserves all earlier views", () => {
    const initial = new FieldValues(new Map([["t", 300]]));
    const first = initial.fork();
    first.set("t", 301);
    first.setCorrection("n", [1e-14, -1e-14]);
    const second = first.fork();
    second.set("t", 300);
    second.setCorrection("n", undefined);
    expect(initial.getCorrection("n")).toBeUndefined();
    expect(first.getCorrection("n")).toEqual([1e-14, -1e-14]);
    expect(Object.isFrozen(first.getCorrection("n"))).toBe(true);
    expect(second.getCorrection("n")).toBeUndefined();
    expect(first.get("t")).toBe(301);
    expect(second.get("t")).toBe(initial.get("t"));
});
