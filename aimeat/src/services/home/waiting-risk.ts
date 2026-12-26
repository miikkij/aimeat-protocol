/**
 * @file src/services/home/waiting-risk.ts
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
 *   v1.0.0 — 2026-12-26 — Initial (security review, F-bd9609ade1).
 */
import { ownerGhiiOf } from '../../utils/gaii.js';
import { riskForRead, withRisk, type ReadItem } from '../content/risk-read.js';
import type { CallerContext } from '../caller-context.js';
import type { WaitingDeps, WaitingRow } from './waiting.js';

export interface OutsideRow {
    row: WaitingRow;
    /** Who wrote the words: a GHII, a GAII or a bare account name; empty when the node does not know. */
    writer: string | null | undefined;
    /** The words the row's `subject` and `detail` are cut from, whole. */
    words: ReadonlyArray<string | null | undefined>;
}

/** The rows, each with the marks of its words when somebody else wrote them. One risk read for all. */
export async function withOutsideRisk(deps: WaitingDeps, caller: CallerContext, rows: readonly OutsideRow[]): Promise<WaitingRow[]> {
    const own = (writer: string) => writer === caller.owner || ownerGhiiOf(writer) === caller.ownerGhii;
    const outside = caller.inPerson ? [] : rows.filter(r => !!r.writer && !own(r.writer));
    if (!outside.length) return rows.map(r => r.row);
    const items = outside.map(({ row, words }): ReadItem => ({
        subject: { kind: 'external', owner: caller.ownerGhii, ref: `waiting:${row.kind}:${row.id}` },
        text: words.filter((w): w is string => typeof w === 'string' && !!w.trim()).join('\n\n'),
    }));
    const read = await riskForRead(deps, caller, items);
    const risk = new Map(outside.map((r, i) => [r.row, read.items[i] ?? null]));
    return rows.map(({ row }) => withRisk(row as WaitingRow & Record<string, unknown>, risk.get(row) ?? null, ['subject', 'detail']));
}
