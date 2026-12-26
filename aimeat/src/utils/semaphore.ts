/**
 * @file src/utils/semaphore.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A counting semaphore for work inside one process: at most `limit` runs at once, the rest
 *   wait in the order they came. A run that ends hands its place to the first one waiting, so a caller
 *   that arrives at that moment cannot take it too and pass the limit.
 * @structure Semaphore
 * @usage const reads = new Semaphore(2); await reads.run(() => read(file));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Moved from services/decide/internal/pacer.ts, for the table file reader; the place is handed over.
 */
export class Semaphore {
    private active = 0;
    private readonly waiting: Array<() => void> = [];
    constructor(private readonly limit: number) {}

    async run<T>(fn: () => Promise<T>): Promise<T> {
        if (this.active >= Math.max(1, this.limit)) await new Promise<void>(resolve => this.waiting.push(resolve));
        else this.active++;
        try {
            return await fn();
        } finally {
            const next = this.waiting.shift();
            if (next) next(); else this.active--;
        }
    }
}
