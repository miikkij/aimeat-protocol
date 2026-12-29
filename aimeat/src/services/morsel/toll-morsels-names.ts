/**
 * @file src/services/morsel/toll-morsels-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The write side of the pacing-amount rename (ruling
 *   decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll, 2026-10-13): a knowledge
 *   package's `sharing.morsel_price` and a capability's `cost.morsels` are `toll_morsels` from 4.0.0.
 *
 *   One rule for both, on every route that writes them:
 *     - `toll_morsels` alone: taken as it is.
 *     - the old name, alone or beside the new one: refused with 400 MORSEL_PRICE_REMOVED, which names
 *       the new one (MORSEL_PRICE_NAMES_REMOVED_IN in config/pacing.ts).
 *     - the amount is a number of at least 0, or 400 INVALID_INPUT.
 *   Reads of a row stored before the rename go through utils/toll-name.ts and answer the new name.
 *
 *   The generic memory routes refuse a manifest under `packages/{id}/manifest` that holds the old name
 *   with the same code (services/morsel/legacy-pacing-write.ts).
 * @structure TollNameRefusal · checkKnowledgeSharing · checkCapabilityCost · manifestWithTollName ·
 *   presentKnowledgeManifest
 * @usage
 *   const refused = checkKnowledgeSharing(pkg.sharing);
 *   if (refused) return res.status(refused.status).json(error(nodeId, refused.code, refused.message));
 * @version-history
 *   v2.0.1 — 2026-12-29 — manifestWithTollName: a stored manifest is written back under the new name, so
 *     its owner can still change it.
 *   v2.0.0 — 2026-12-28 — Node 5.0.0: the old names are refused. The code that stored them under the new
 *     name, the counters and TOLL_MORSELS_MISMATCH are gone, so the two functions check and change nothing.
 *   v1.1.0 — 2026-11-28 — presentKnowledgeManifest leaves out an entry line's `value` (secaudit2026nov26 F4).
 *   v1.0.0 — 2026-10-13 — Initial (decision-4-0-0-sharing-morsel-price-ja-cost-morsels-saavat-nimen-toll).
 */
import { MORSEL_PRICE_NAMES_REMOVED_IN } from '../../config/pacing.js';
import { TOLL_MORSELS, tollNameOnRead } from '../../utils/toll-name.js';

/** Why a write with a pacing amount was refused. */
export interface TollNameRefusal {
  ok: false;
  status: 400;
  code: 'MORSEL_PRICE_REMOVED' | 'INVALID_INPUT';
  message: string;
}

interface RenamedField {
  /** The 3.x key inside the object. */
  oldKey: string;
  /** Where the object sits, for the messages: `sharing` or `cost`. */
  parent: string;
}

const KNOWLEDGE_SHARING: RenamedField = { oldKey: 'morsel_price', parent: 'sharing' };
const CAPABILITY_COST: RenamedField = { oldKey: 'morsels', parent: 'cost' };

const isAmount = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0;

function refuse(code: TollNameRefusal['code'], message: string): TollNameRefusal {
  return { ok: false, status: 400, code, message };
}

/**
 * The refusal for an object that names the pacing amount by its old key or gives a bad amount, or
 * null. Anything that is not a plain object is left to the caller's own validation.
 */
function tollNameRefusal(obj: unknown, field: RenamedField): TollNameRefusal | null {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
  const rec = obj as Record<string, unknown>;
  const newPath = `${field.parent}.${TOLL_MORSELS}`;
  if (rec[field.oldKey] !== undefined) {
    return refuse('MORSEL_PRICE_REMOVED',
      `${field.parent}.${field.oldKey} was removed in ${MORSEL_PRICE_NAMES_REMOVED_IN}: a morsel is pacing, not a price. Send ${newPath}.`);
  }
  if (rec[TOLL_MORSELS] !== undefined && !isAmount(rec[TOLL_MORSELS])) {
    return refuse('INVALID_INPUT', `${newPath} is the pacing amount in whole morsels per use: a number of at least 0.`);
  }
  return null;
}

/** Why a knowledge package's `sharing` is refused on a write, or null. */
export function checkKnowledgeSharing(sharing: unknown): TollNameRefusal | null {
  return tollNameRefusal(sharing, KNOWLEDGE_SHARING);
}

/** Why a capability's `cost` is refused on a write, or null. */
export function checkCapabilityCost(cost: unknown): TollNameRefusal | null {
  return tollNameRefusal(cost, CAPABILITY_COST);
}

/**
 * A stored knowledge manifest with its pacing amount under `sharing.toll_morsels`. Every write that
 * changes a part of a stored manifest starts from this: written back as it was stored, a manifest from
 * before the rename is refused for a name its owner did not send, and an entry could not be closed.
 */
export function manifestWithTollName<T>(manifest: T): T {
  if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) return manifest;
  const { sharing } = manifest as { sharing?: unknown };
  if (!sharing || typeof sharing !== 'object') return manifest;
  return { ...manifest, sharing: tollNameOnRead(sharing, KNOWLEDGE_SHARING.oldKey) };
}

/**
 * A stored knowledge manifest as a reader is shown it: `sharing.toll_morsels`, never the old name, and
 * no entry line's `value`. An import before 2026-11-28 left each inline entry value on its line, so a
 * private entry's content went to the whole audience of the manifest; the content is the entry's own
 * record, read on that record's visibility (secaudit2026nov26 F4).
 */
export function presentKnowledgeManifest<T>(manifest: T): T {
  if (!manifest || typeof manifest !== 'object') return manifest;
  const m = manifest as { entries?: unknown };
  const entries = Array.isArray(m.entries) && m.entries.some(e => e && typeof e === 'object' && 'value' in e)
    ? m.entries.map(e => {
      if (!e || typeof e !== 'object' || !('value' in e)) return e;
      const line = { ...(e as Record<string, unknown>) };
      delete line.value;
      return line;
    })
    : undefined;
  return manifestWithTollName(entries ? { ...manifest, entries } : manifest);
}
