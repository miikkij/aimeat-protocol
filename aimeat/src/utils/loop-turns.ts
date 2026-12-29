/**
 * @file src/utils/loop-turns.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Long work on the main thread in parts: after a stated amount of work the event loop
 *   gets a turn, so other requests are answered between two parts. The amount is counted and not timed,
 *   so the parts are the same on every machine. The caller says what one unit is (here: characters read).
 * @structure loopTurns(units)
 * @usage const turn = loopTurns(65_536); for (const p of paths) { read(p); if (turn.due(p.length)) await turn.take(); }
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial, for the file lists of shared folders (security review, portion 90).
 */
import { setImmediate as nextTurn } from 'node:timers/promises';

export interface LoopTurns {
    /** Count `done` units. True when the event loop is to have its turn before more is done. */
    due(done: number): boolean;
    take(): Promise<void>;
}

/** Work of `units` at a time. */
export function loopTurns(units: number): LoopTurns {
    let since = 0;
    return {
        due: (done) => { since += done; return since >= units; },
        take: async () => { since = 0; await nextTurn(); },
    };
}
