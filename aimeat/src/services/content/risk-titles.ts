/**
 * @file src/services/content/risk-titles.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which records of one list are held from the reader. A title, a heading, a snippet and a
 *   reference are words of the item, so a list, an overview or a search that shows them for an item the
 *   full read keeps back gives the held words out. Such an answer names a held item by its id and says
 *   `held: true`; the full read of the item has its marks and says who releases it.
 *
 *   ONE QUESTION FOR THE WHOLE LIST (risk-read.ts heldFromReaderMany): one read of the stored marks and
 *   one approver question per home, never one per row. A record of the reader's own person is never held
 *   from their AIs, so it is not asked about.
 *
 *   A QUERY IS A QUESTION ABOUT THE WORDS. A held item that a search found is left out when the query is
 *   not in its key, because the hit alone tells that the held words match.
 * @structure ListedRecord · heldRecords · nameOfHeld · keyHasQuery
 * @usage const held = await heldRecords(deps, reader, records); title: held.has(rec) ? null : titleOf(rec)
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 41).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { heldFromReaderMany, type RiskReader } from './risk-read.js';
import { riskTextOf } from '../content-risk/risk-text.js';
import { placeOfItem } from './internal/risk-held.js';

/** What the hold decision reads of a listed record. */
export type ListedRecord = Pick<MemoryRecord, 'ownerGaii' | 'key' | 'value' | 'aiProvenanceId'>;

/** The records, by reference, whose words this reader does not get. Empty for a person and with the marks off. */
export async function heldRecords<R extends ListedRecord>(
  deps: { storage: Storage; config: AimeatConfig }, reader: RiskReader, records: readonly R[],
): Promise<ReadonlySet<R>> {
  if (deps.config.contentRiskMode === 'off' || reader.inPerson) return new Set();
  const asked = records.filter((r) => {
    const { home } = placeOfItem({ kind: 'memory', owner: r.ownerGaii, key: r.key });
    return !(home.kind === 'person' && home.owner === reader.ownerGhii);
  });
  if (!asked.length) return new Set();
  // The words are taken out of a value only when the decision reads them.
  const held = await heldFromReaderMany(deps, reader, asked.map((r) => ({
    subject: { kind: 'memory' as const, owner: r.ownerGaii, key: r.key }, provenanceId: r.aiProvenanceId, get text() { return riskTextOf(r.value); },
  })));
  return new Set(asked.filter((_, i) => held[i]));
}

/** What a list calls a held record: the last part of its key, without the ending of its copy. */
export function nameOfHeld(key: string): string {
  return key.replace(/\.(?:draft|latest|version\.\d+)$/u, '').split('.').pop() || key;
}

/** Whether every word of the query is in the key: the hit then says nothing about the item's words. */
export function keyHasQuery(query: string, key: string): boolean {
  const words = query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
  const name = key.toLowerCase();
  return words.length > 0 && words.every((word) => name.includes(word));
}
