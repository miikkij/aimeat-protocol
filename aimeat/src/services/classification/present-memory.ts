/**
 * @file src/services/classification/present-memory.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one way a memory value is shown to a caller (TARGET-082, spec §13.2 group 1). It
 *   does the two things every memory read owes its reader, in one call: the classification check
 *   (reader.show) and the credential mask (a key on the secret-records list reads as
 *   `{ configured: true }`, services/secret/records.ts). Before this file, the mask was applied at
 *   21 places one by one and was missing from six more; a check added the same way would have had
 *   the same holes.
 *   A notice of a direct message quotes the message, so a reader without the mailbox permission gets it
 *   without the quote (services/notifications/withheld.ts).
 * @structure presentedValue(reader, record) · presentMemories(reader, records) · presentHits(reader, records) ·
 *   presentMemory(reader, record) · classificationWarningOf(record)
 * @usage
 *   const shown = await presentMemories(reader, items);
 *   res.json({ items: shown.map(r => ({ key: r.key, value: r.value })) });
 * @version-history
 *   v1.2.0 — 2026-12-22 — presentedValue and presentHits: the message a notice quotes follows the mailbox
 *     permission on every memory read and search (security review portion 32, F-70a23f8c4b).
 *   v1.1.0 — 2026-09-29 — V4: classificationWarningOf, for answers that pick fields.
 *   v1.0.0 — 2026-09-29 — TARGET-082 V1. Initial.
 */
import { shownMemoryValue } from '../secret/records.js';
import { memoryTarget } from './labels.js';
import type { ContentReader } from './reader.js';
import { withheldFrom, withoutQuote } from '../notifications/withheld.js';

/** The fields this reads. Every memory record shape the node hands out has them. */
export interface PresentableMemory {
  key: string;
  value: unknown;
  ownerGaii: string;
}

/** A stored value as this reader may see it: the credential mask, and a notice without the message it quotes. */
export function presentedValue(reader: ContentReader, record: { key: string; value: unknown }): unknown {
  return withheldFrom(reader, record) ? withoutQuote(record.value, reader) : shownMemoryValue(record.key, record.value);
}

/** The records this reader may see, each with its value as it may be shown. Order is kept. */
export async function presentMemories<T extends PresentableMemory>(reader: ContentReader, records: readonly T[]): Promise<T[]> {
  const shown = await reader.show(records, r => memoryTarget(r.ownerGaii, r.key));
  return shown.map(r => ({ ...r, value: presentedValue(reader, r) }));
}

/**
 * presentMemories for the hits of a search: a notice whose message this reader may not read is left out,
 * because the match itself would say which words the message holds.
 */
export async function presentHits<T extends PresentableMemory>(reader: ContentReader, records: readonly T[]): Promise<T[]> {
  return presentMemories(reader, records.filter(r => !withheldFrom(reader, r)));
}

/** The warning reader.show put on a record, for an answer that lists its fields one by one. */
export function classificationWarningOf(record: object): { label: string; name: string; says: string } | null {
  const w = (record as { classificationWarning?: { label: string; name: string; says: string } }).classificationWarning;
  return w ?? null;
}

/** One record, or null when this reader may not see it. */
export async function presentMemory<T extends PresentableMemory>(reader: ContentReader, record: T): Promise<T | null> {
  const [shown] = await presentMemories(reader, [record]);
  return shown ?? null;
}
