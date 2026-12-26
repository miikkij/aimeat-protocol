/**
 * @file src/utils/sized-cache.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A cache inside one process that is bounded by the size of what it holds, for values whose
 *   size differs a thousand times from one to the next. The value used longest ago goes first, and one
 *   that is larger than the whole cache is not kept.
 * @structure SizedCache<V>
 * @usage const lists = new SizedCache<Entry[]>(64 * 1024 * 1024, l => l.length * 100); lists.set(key, list);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial, for the file lists of shared folders (security review, portion 80).
 */
export class SizedCache<V> {
    private readonly held = new Map<string, { value: V; size: number }>();
    private total = 0;

    constructor(private readonly max: number, private readonly sizeOf: (value: V) => number) {}

    /** The size of everything it holds. */
    get size(): number { return this.total; }

    get(key: string): V | undefined {
        const hit = this.held.get(key);
        if (!hit) return undefined;
        // A Map keeps the order of insertion, so the value used last is moved to the end.
        this.held.delete(key);
        this.held.set(key, hit);
        return hit.value;
    }

    set(key: string, value: V): void {
        this.delete(key);
        const size = this.sizeOf(value);
        if (size > this.max) return;
        this.held.set(key, { value, size });
        this.total += size;
        for (const oldest of this.held.keys()) {
            if (this.total <= this.max) return;
            this.delete(oldest);
        }
    }

    delete(key: string): void {
        const hit = this.held.get(key);
        if (!hit) return;
        this.held.delete(key);
        this.total -= hit.size;
    }
}
