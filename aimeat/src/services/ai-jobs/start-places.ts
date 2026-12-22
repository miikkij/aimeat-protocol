/**
 * @file src/services/ai-jobs/start-places.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The queue places of job starts that are accepted but not yet in the runner's live map.
 *
 *   A start counts the queued jobs, then reads its prompt and its files and takes its turn in the AI
 *   call limit, and only then enters the live map. Starts sent together were all counted before any of
 *   them had entered, so the queue ceilings (ai.job_max_queued_per_owner, ai.job_max_queued) let any
 *   number of them through. A start now holds a place from the count to the live map, and the count
 *   includes the held places.
 * @structure StartPlaces.count · StartPlaces.take
 * @usage
 *   const giveBack = places.take(account);   // right after the count, with no await between
 *   try { await prepare(); } finally { giveBack(); }   // and no await before the live map is set
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33, F-241bd2ef03).
 */
export class StartPlaces {
    /** Held places per account (the owner's GHII). The queue they stand in is this process's own. */
    private readonly held = new Map<string, number>();

    /** Places held now, of one account or of all. */
    count(account?: string): number {
        if (account !== undefined) return this.held.get(account) ?? 0;
        let n = 0;
        for (const places of this.held.values()) n += places;
        return n;
    }

    /** Hold one place, and answer the function that gives it back. */
    take(account: string): () => void {
        this.held.set(account, this.count(account) + 1);
        return () => {
            const left = this.count(account) - 1;
            if (left > 0) this.held.set(account, left);
            else this.held.delete(account);
        };
    }
}
