/**
 * @file src/services/home/internal/waiting-risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of the waiting rows whose words another account wrote (a question,
 *   a request to join, an invitation, a task ordered from the person's agent). An AI reads the waiting
 *   list first, so such a row carries `content_risk` as the message read, the sign-in row and the reply
 *   row do. The words are checked whole, before the row cuts them. The person in person gets no field,
 *   and words that the person or their own agents wrote are left as they are.
 * @structure OutsideRow · withOutsideRisk(deps, caller, rows)
 * @usage return withOutsideRisk(deps, caller, asked.map(q => ({ row, writer: q.asker, words: [q.subject, q.question] })));
 * @version-history
 *   v1.1.0 — 2026-12-26 — The marking is services/content/written-rows.ts, which Ask someone who knows
 *     uses too. No behaviour change (security review portion 79, lead 6).
 *   v1.0.0 — 2026-12-26 — Initial (security review, F-bd9609ade1).
 */
import { withWrittenRisk, writtenByOther } from '../../content/written-rows.js';
import type { CallerContext } from '../../caller-context.js';
import type { WaitingDeps, WaitingRow } from '../waiting.js';

export interface OutsideRow {
    row: WaitingRow;
    /** Who wrote the words: a GHII, a GAII or a bare account name; empty when the node does not know. */
    writer: string | null | undefined;
    /** The words the row's `subject` and `detail` are cut from, whole. */
    words: ReadonlyArray<string | null | undefined>;
}

/** The rows, each with the marks of its words when somebody else wrote them. One risk read for all. */
export async function withOutsideRisk(deps: WaitingDeps, caller: CallerContext, rows: readonly OutsideRow[]): Promise<WaitingRow[]> {
    return withWrittenRisk(deps, caller, rows.map(({ row, writer, words }) => ({
        row, words, outside: !!writer && writtenByOther(caller, writer), ref: `waiting:${row.kind}:${row.id}`,
    })));
}
