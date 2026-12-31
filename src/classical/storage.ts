/**
 * Stores canonical SI values separately from field metadata. Only modified pages are copied
 * between stages. Settlement grids are private to a request until publication.
 */

import type { NumericValue } from "./contracts.js";
import type { Footprint } from "./footprint.js";

// A session assigns each key a stable slot on its first write. The index contains no
// physical state and may be shared even when a candidate is discarded.
const pageSize = 32;
interface Page<T> {
    readonly owner: object;
    readonly items: (T | undefined)[];
}

/** Copy the page directory on fork and detach only pages written in the new stage. */
export class SparseValues<T> {
    private owner = {};

    constructor(
        private readonly slots = new Map<string, number>(),
        private readonly pages: (Page<T> | undefined)[] = [],
    ) {}

    fork(): SparseValues<T> {
        this.owner = {};
        return new SparseValues(this.slots, this.pages.slice());
    }

    get(key: string): T | undefined {
        const slot = this.slots.get(key);
        return slot === undefined ? undefined : this.pages[Math.floor(slot / pageSize)]?.items[slot % pageSize];
    }

    has(key: string): boolean {
        return this.get(key) !== undefined;
    }

    set(key: string, value: T): void {
        let slot = this.slots.get(key);
        if (slot === undefined) {
            slot = this.slots.size;
            this.slots.set(key, slot);
        }
        this.write(slot, value);
    }

    delete(key: string): void {
        const slot = this.slots.get(key);
        if (slot !== undefined) this.write(slot, undefined);
    }

    private write(slot: number, value: T | undefined): void {
        const i = Math.floor(slot / pageSize);
        let page = this.pages[i];
        if (page?.owner !== this.owner) {
            page = { owner: this.owner, items: page ? page.items.slice() : [] };
            this.pages[i] = page;
        }
        page.items[slot % pageSize] = value;
    }
}

interface InventoryCorrection {
    readonly carry?: readonly number[];
    /** Moles removed at each component's uninterrupted prescribed rate. */
    readonly withdrawal?: {
        readonly until: number;
        readonly rate: readonly number[];
        readonly moles: readonly number[];
    };
}

/** A stage owns its changes and never keeps a chain of earlier stages. */
export class FieldValues {
    constructor(
        private readonly initial: ReadonlyMap<string, NumericValue>,
        private readonly changes = new SparseValues<NumericValue>(),
        private corrections?: SparseValues<InventoryCorrection>,
    ) {}

    get(key: string): NumericValue | undefined {
        return this.changes.get(key) ?? this.initial.get(key);
    }

    fork(): FieldValues {
        return new FieldValues(this.initial, this.changes.fork(), this.corrections?.fork());
    }

    set(key: string, value: NumericValue): void {
        if (Object.is(value, this.initial.get(key))) this.changes.delete(key);
        else this.changes.set(key, typeof value === "number" ? value : Object.freeze(value));
    }

    getCorrection(key: string): readonly number[] | undefined {
        return this.corrections?.get(key)?.carry;
    }

    getWithdrawal(key: string, start: number): InventoryCorrection["withdrawal"] {
        const withdrawal = this.corrections?.get(key)?.withdrawal;
        // The end and the next start are the same published clock value. A missing
        // contribution advances the clock without retaining credit for past draws.
        return withdrawal?.until === start ? withdrawal : undefined;
    }

    setCorrection(key: string, correction: readonly number[] | undefined, withdrawal?: InventoryCorrection["withdrawal"]): void {
        if (correction || withdrawal) (this.corrections ??= new SparseValues()).set(key, {
            carry: correction && Object.freeze(correction), withdrawal,
        });
        else this.corrections?.delete(key);
    }

    compact(key: string, patch: Footprint, displacement: number, cap: number, grids: PrivateGrids): void {
        const grid = this.get(key) as readonly number[];
        this.changes.set(key, grids.write(grid, patch, displacement, cap));
    }
}

export type GridReader = (value: NumericValue, sampling?: boolean) => NumericValue;

interface Edit {
    readonly buffer: number[];
    readonly cells: readonly number[];
    readonly previous: readonly number[];
}

/** One writable copy per active grid. Retained evaluator views can replay later edits backwards. */
export class PrivateGrids {
    private readonly owned = new Set<readonly number[]>();
    private readonly edits?: Edit[];

    constructor(observed: boolean) {
        if (observed) this.edits = [];
    }

    write(source: readonly number[], patch: Footprint, displacement: number, cap: number): readonly number[] {
        const buffer = this.owned.has(source) ? source as number[] : [...source];
        if (buffer !== source) this.owned.add(buffer);
        const { cells, weights } = patch;
        // A retained view needs one undo record per footprint, not one object per sample.
        if (this.edits) {
            const previous = new Array<number>(cells.length);
            for (let i = 0; i < cells.length; i++) previous[i] = buffer[cells[i]];
            this.edits.push({ buffer, cells, previous });
        }
        for (let i = 0; i < cells.length; i++) {
            const cell = cells[i];
            buffer[cell] = Math.min(cap, buffer[cell] + weights[i] * displacement);
        }
        return buffer;
    }

    capture(): GridReader | undefined {
        const { edits, owned } = this;
        if (!edits?.length) return undefined;
        const cursor = edits.length;
        let copies: Map<readonly number[], readonly number[]> | undefined;
        return (value, sampling) => {
            if (typeof value === "number" || !owned.has(value)) return value;
            // A point sample returns a scalar or a new frozen vector, never the source buffer.
            if (sampling && cursor === edits.length) return value;
            const cached = copies?.get(value);
            if (cached) return cached;
            const copy = [...value];
            for (let i = edits.length - 1; i >= cursor; i--) {
                const { buffer, cells, previous } = edits[i];
                if (buffer !== value) continue;
                for (let j = 0; j < cells.length; j++) copy[cells[j]] = previous[j];
            }
            (copies ??= new Map()).set(value, Object.freeze(copy));
            return copy;
        };
    }

    finish(): void {
        for (const grid of this.owned) Object.freeze(grid);
    }
}
