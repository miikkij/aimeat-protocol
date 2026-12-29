/**
 * @file src/services/app/internal/names-in-blocks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a variable of a page's code stands for at a position: the value given to it nearest
 *   before that position, in a block that is still open there; when there is none, the value given last.
 *   A reading of names for data-model-use.ts, which finds the assignments.
 *
 *   THE COST. A page may hold hundreds of thousands of assignments to one name and as many uses of it
 *   (security review portion 90, E-1), so neither may go through the list. Blocks lie one inside the
 *   other, so the values whose block is open at a position form a chain from the nearest to the
 *   outermost. Each value keeps the next of its chain and one further away, and a lookup steps over the
 *   closed ones in a number of steps that grows with the logarithm of the list.
 * @structure Chain · NamesInBlocks (set, get, has)
 * @usage const names = new NamesInBlocks((at) => endOfBlock(at));
 *   names.set('loans', 'loan', 120); names.get('loans', 400); // 'loan'
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial, from the list in data-model-use.ts with the same answers.
 */

/** Values in the order of their positions, whose blocks lie one inside the other. Index 0 stands for none. */
class Chain {
    private readonly at = [-1];
    private readonly end = [Infinity];
    private readonly kind = [''];
    /** The nearest earlier value whose block holds this one, how many there are, and one further away. */
    private readonly up = [0];
    private readonly depth = [0];
    private readonly far = [0];

    get last(): number { return this.at.at(-1)!; }

    push(at: number, end: number, kind: string): void {
        const up = this.openAt(this.at.length - 1, at);
        const far = this.far[up]!;
        this.at.push(at);
        this.end.push(end);
        this.kind.push(kind);
        this.up.push(up);
        this.depth.push(this.depth[up]! + 1);
        this.far.push(this.depth[up]! - this.depth[far]! === this.depth[far]! - this.depth[this.far[far]!]! ? this.far[far]! : up);
    }

    /** The value `i`, or the nearest of its chain, whose block is open at `position`. */
    private openAt(i: number, position: number): number {
        while (this.end[i]! < position) i = this.end[this.far[i]!]! < position ? this.far[i]! : this.up[i]!;
        return i;
    }

    /** The value that holds at `position`, or null. */
    holdsAt(position: number): { at: number; kind: string } | null {
        let lo = 0;
        let hi = this.at.length;
        while (hi - lo > 1) {
            const mid = (lo + hi) >> 1;
            if (this.at[mid]! <= position) lo = mid; else hi = mid;
        }
        const i = this.openAt(lo, position);
        return i ? { at: this.at[i]!, kind: this.kind[i]! } : null;
    }
}

interface Given {
    /** One chain for each reading of the code that gave values: within a reading the positions only grow. */
    inBlocks: Chain[];
    /** The values whose block is not known. They hold to the end of the code, so they lie in no block. */
    toTheEnd: Chain[];
    positions: Set<number>;
    last: string;
}

export class NamesInBlocks {
    private readonly given = new Map<string, Given>();

    /** `endOf` answers where the block round a position ends, or undefined when it is not known. */
    constructor(private readonly endOf: (at: number) => number | undefined) {}

    /** The name stands for `kind` from `at` to the end of its block; '' for something that is no kind. */
    set(name: string, kind: string, at: number): void {
        let g = this.given.get(name);
        if (!g) this.given.set(name, g = { inBlocks: [], toTheEnd: [], positions: new Set(), last: '' });
        const end = this.endOf(at);
        const chains = end === undefined ? g.toTheEnd : g.inBlocks;
        if (!chains.length || chains.at(-1)!.last > at) chains.push(new Chain());
        chains.at(-1)!.push(at, end ?? Infinity, kind);
        g.positions.add(at);
        g.last = kind;
    }

    /** Whether a value was given at exactly this position. */
    has(name: string, at: number): boolean {
        return this.given.get(name)?.positions.has(at) ?? false;
    }

    /** What the name stands for at a position, or null. */
    get(name: string, at: number): string | null {
        const g = this.given.get(name);
        if (!g) return null;
        let near: { at: number; kind: string } | null = null;
        for (const chain of [...g.inBlocks, ...g.toTheEnd]) {
            const found = chain.holdsAt(at);
            if (found && (!near || found.at >= near.at)) near = found;
        }
        return (near ? near.kind : g.last) || null;
    }
}
