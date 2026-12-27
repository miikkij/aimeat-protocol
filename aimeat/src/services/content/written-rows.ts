/**
 * @file src/services/content/written-rows.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of the rows of one answer whose words another account wrote, for a
 *   list the node builds from its own tables and not from stored content: the waiting list of the home
 *   (services/home/internal/waiting-risk.ts) and Ask someone who knows (services/help/internal/risk.ts). The caller says of
 *   each row whether somebody else wrote it. One risk read for all rows. The person in person gets no
 *   field, and a row of the person's own words is left as it is.
 *
 *   MARKS ONLY. The rows are read as `external`, which no rule holds (risk-held.ts), so no word is taken
 *   out of an answer here.
 * @structure WrittenRow · writtenByOther(caller, writer) · withWrittenRisk(deps, caller, rows)
 * @usage const marked = await withWrittenRisk(deps, caller, rows.map(r => ({ row: r, outside: writtenByOther(caller, r.author), ref: `x:${r.id}`, words: [r.text] })));
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved out of services/home/internal/waiting-risk.ts, for the help inbox too (security
 *     review portion 79, lead 6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { riskForRead, withRisk, type ReadItem } from './risk-read.js';

export interface WrittenRow<R> {
  row: R;
  /** Somebody other than the caller's own account wrote some of the words. */
  outside: boolean;
  /** What the marks name the row by. */
  ref: string;
  /** The words of the row, whole. */
  words: ReadonlyArray<string | null | undefined>;
}

/** Whether `writer` (a GHII, a GAII or a bare account name) is another account than the caller's. */
export function writtenByOther(caller: Pick<CallerContext, 'owner' | 'ownerGhii'>, writer: string): boolean {
  return writer !== caller.owner && ownerGhiiOf(writer) !== caller.ownerGhii;
}

/** The rows in their order, each with the marks of its words when somebody else wrote them. */
export async function withWrittenRisk<R extends object>(
  deps: { storage: Storage; config: AimeatConfig }, caller: CallerContext, rows: ReadonlyArray<WrittenRow<R>>,
): Promise<R[]> {
  const outside = caller.inPerson ? [] : rows.filter(r => r.outside);
  if (!outside.length) return rows.map(r => r.row);
  const read = await riskForRead(deps, caller, outside.map(({ ref, words }): ReadItem => ({
    subject: { kind: 'external', owner: caller.ownerGhii, ref },
    text: words.filter((w): w is string => typeof w === 'string' && !!w.trim()).join('\n\n'),
  })));
  const risk = new Map(outside.map((r, i) => [r, read.items[i] ?? null]));
  return rows.map(r => withRisk(r.row as Record<string, unknown>, risk.get(r) ?? null, []) as R);
}
