/**
 * @file src/services/classification/decided.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Did a moderator decide against a memory record a reader is about to be shown? The record is
 *   gone for every reader but its owner and the operator, also inside an organism: the content itself was
 *   judged. A document's copies (`.draft`, `.latest`, `.version.N`) are one record here, as they are for a
 *   label (label-rows.ts memoryTarget), so a decision on the published copy covers its versions.
 *   With moderation.hide_closed_content off, or with nothing decided, every answer is no and nothing is read.
 * @structure decidedRecordOwner(target) · withoutDecidedRecords(storage, items, targetOf, reader)
 * @usage const open = await withoutDecidedRecords(storage, items, targetOf, { principal, auth });
 * @version-history
 *   v1.0.1 — 2026-12-28 — The list of decided records is made once per refresh of the decisions, not once per
 *     row asked (security review portion 85, B-7).
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 1).
 */
import type { Storage, ContentLabelTarget } from '../../storage/interface.js';
import { withheldForSql, withheldReading } from '../../storage/withheld-state.js';
import { decisionKeepsFrom, type WithheldReader } from '../known/withheld.js';
import { memoryTarget } from './label-rows.js';

interface DecidedRecord { owner: string; id: string }

const addressOf = (t: ContentLabelTarget): string => `${t.scope}\u0000${t.key}`;

// process-local: made of this process's own copy of the decisions, and made again when that copy is replaced.
let kept: { reading: number; records: Map<string, DecidedRecord> | null } = { reading: -1, records: null };

/** The decided records by their label address; null when there are none. A list asks this for each of its rows. */
function decidedRecords(): Map<string, DecidedRecord> | null {
  const reading = withheldReading();
  if (kept.reading !== reading) kept = { reading, records: readDecidedRecords() };
  return kept.records;
}

function readDecidedRecords(): Map<string, DecidedRecord> | null {
  const { ids } = withheldForSql('memory');
  if (ids.length === 0) return null;
  const out = new Map<string, DecidedRecord>();
  for (const id of ids) {
    const at = id.indexOf('::');
    if (at <= 0) continue;
    const owner = id.slice(0, at);
    out.set(addressOf(memoryTarget(owner, id.slice(at + 2))), { owner, id });
  }
  return out;
}

/** The account that holds the record a moderator decided against at this address, or null. */
export function decidedRecordOwner(target: ContentLabelTarget): string | null {
  return target.kind === 'memory' ? decidedRecords()?.get(addressOf(target))?.owner ?? null : null;
}

/** The items without the records a decision keeps from this reader. */
export async function withoutDecidedRecords<T>(
  storage: Storage, items: readonly T[], targetOf: (item: T) => ContentLabelTarget | null, reader: WithheldReader,
): Promise<T[]> {
  const decided = decidedRecords();
  if (!decided) return [...items];
  const out: T[] = [];
  for (const item of items) {
    const target = targetOf(item);
    const hit = target?.kind === 'memory' ? decided.get(addressOf(target)) : undefined;
    if (!hit || !(await decisionKeepsFrom(storage, { type: 'memory', id: hit.id }, hit.owner, reader))) out.push(item);
  }
  return out;
}
