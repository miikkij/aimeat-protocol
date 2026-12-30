/**
 * @file src/services/living/internal/sources-for-model.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The source copies of a living document's section as a model may read them. A copy is a
 *   text the pulse took out of a stored record, and it lies in the document's own workspace, so the rules
 *   of the place it came from are asked about the record itself, beside the copy: its classification, the
 *   permission to use AI there, and the mode of a regulated data domain (classification/reader.ts
 *   useForAi). Until 2026-12-30 only the copy was asked about, so a text out of a regulated workspace went
 *   to an outside model from an ordinary one (security review portion 98).
 *
 *   PER MODE. block, and local with no local model to answer: useForAi() refuses, and the section fails with
 *   that reason. local: the call is held to a model on this server. protect and drop: the details in the
 *   text are replaced or removed, the names of the record among them. A text does not say which of its
 *   words are a name, so the record is read for them; a copy whose record is gone, or may not be read by
 *   this pulse, is left out of the call.
 *
 *   WHICH RECORD. A copy keeps the key of its record (`origin`, or `sourceKey` when `origin` names a task)
 *   and the identity that holds it (`producer`), and so do the copies the page writes. A source a person
 *   typed has neither and is asked about as the copy it is.
 * @structure LivingSource · sourceRecordOf() · sourcesForModel()
 * @usage
 *   const { given, leftOut } = await sourcesForModel(deps, { holder, reader, readsAll }, records, { capability: 'text', models });
 * @version-history
 *   v1.0.1 — 2026-12-30 — The refusal when no source is left is a ClassificationError with the same words, so a
 *     route answers it with its reason (security review portion 98).
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { Storage, MemoryRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import { ClassificationError, memoryTarget } from '../../classification/labels.js';
import { systemReader } from '../../classification/reader.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { visibleToSameOwnerReader } from '../../owner-scope/scope-read.js';

/** The value of one source copy (`living-src`). */
export interface LivingSource {
  id?: string; slot?: string; text?: string; active?: boolean;
  origin?: string; producer?: string | null; sourceKey?: string;
}

/** The record a copy was taken from, or null for a source with none (typed by a person, a page on the web). */
export function sourceRecordOf(src: LivingSource): { ownerGaii: string; key: string } | null {
  const key = src.sourceKey || (src.origin?.startsWith('task:') ? '' : src.origin);
  if (!key || typeof src.producer !== 'string' || !src.producer.includes('@')) return null;
  return { ownerGaii: src.producer, key };
}

/** Whose document it is, and whose reach this pulse reads with (../pulse.ts pulseReader). */
export interface PulseReach { holder: string; reader: string; readsAll: boolean }

/**
 * The active sources of a section, each with its text as the model of this call may read it, and how many
 * were left out. Throws ClassificationError when a source may not go to a model, and when none is left.
 */
export async function sourcesForModel(
  deps: { storage: Storage; config: AimeatConfig }, reach: PulseReach, copies: readonly MemoryRecord[], use: { capability: string; models: ModelsOfCall },
): Promise<{ given: LivingSource[]; leftOut: number }> {
  const rows = copies.map(rec => {
    const src = rec.value as LivingSource;
    const from = sourceRecordOf(src);
    return { src, copy: memoryTarget(rec.ownerGaii, rec.key), from, origin: from && memoryTarget(from.ownerGaii, from.key) };
  });
  const targets = rows.flatMap(r => (r.origin ? [r.copy, r.origin] : [r.copy]));
  const allowed = await systemReader(deps, reach.holder).useForAi(targets, { ...use, redacts: true });
  if (!allowed) return { given: rows.map(r => r.src), leftOut: 0 };

  const given: LivingSource[] = [];
  for (const { src, copy, from, origin } of rows) {
    if (!allowed.protects(copy) && !(origin && allowed.protects(origin))) { given.push(src); continue; }
    let record: unknown;
    if (from) {
      const rec = ownerGhiiOf(from.ownerGaii) === ownerGhiiOf(reach.holder) ? await deps.storage.getMemory(from.ownerGaii, from.key) : null;
      if (!rec || !(reach.readsAll || visibleToSameOwnerReader(rec, reach.reader))) continue;
      record = rec.value;
    }
    let text = allowed.protect(copy, src.text ?? '', record);
    if (origin) text = allowed.protect(origin, text, record);
    given.push({ ...src, text });
  }
  if (!given.length) {
    throw new ClassificationError('CLASSIFIED', 403, 'Every source of this section comes from a record of a regulated data domain that is gone or that this document may not read, so its names cannot be protected. Remove those sources, or add new ones.');
  }
  return { given, leftOut: rows.length - given.length };
}
