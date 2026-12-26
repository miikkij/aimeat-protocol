/**
 * @file src/services/place/draft-binding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The draft a person approved for publishing: who holds it, its version and the digest
 *   of its value. An approval to publish a workspace record names a draft by its key alone, so the
 *   draft could be rewritten between the approval and the publish and the person's yes went to a
 *   value nobody read. Two approvals use this binding (unit review 2026-12-10, F-9d2fa4f7f9):
 *     - the publish review gate (routes/organisms/gates.ts): the approval stores the binding when it is
 *       filed, and publishDraft (services/workspace/operations/gate.ts) publishes only that draft;
 *     - the agent policy's held publish (services/place/namespace-access.ts): the binding's digest is
 *       part of what the approval was asked for, so a rewritten draft asks again.
 *   The draft is picked as publishDraft picks it: the freshest copy of `<record>.draft`.
 * @structure DraftBinding · draftBindingOfRecord · readDraftBinding · sameDraftBinding · draftBindingOf
 * @usage
 *   const bound = await readDraftBinding(storage, base);            // at filing
 *   if (expect && !sameDraftBinding(draftBindingOfRecord(draft), expect)) refuse('DRAFT_CHANGED');
 * @version-history
 *   2026-12-12 — Initial (unit review 2026-12-10, F-9d2fa4f7f9).
 */
import { createHash } from 'node:crypto';
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import { stableStringify } from '../../utils/stable-json.js';
import { fresherRec } from './record-helpers.js';

/** The draft a publish approval was filed for: its holder, its version and the digest of its value. */
export interface DraftBinding { owner: string; version: number; digest: string }

/** The binding of one draft record. */
export function draftBindingOfRecord(draft: MemoryRecord): DraftBinding {
  return {
    owner: draft.ownerGaii, version: draft.version,
    digest: `sha256:${createHash('sha256').update(stableStringify(draft.value ?? null)).digest('hex')}`,
  };
}

/** The binding of the draft a publish of `base` would take (the freshest copy), or null when there is none. */
export async function readDraftBinding(storage: Storage, base: string): Promise<DraftBinding | null> {
  const { items } = await storage.listAllMemory({ prefix: `${base}.draft`, limit: 2000, excludeVersionRows: true });
  const draft = items.filter(r => r.key === `${base}.draft`).reduce<MemoryRecord | null>((best, r) => fresherRec(best, r), null);
  return draft ? draftBindingOfRecord(draft) : null;
}

export function sameDraftBinding(a: DraftBinding, b: DraftBinding): boolean {
  return a.owner === b.owner && a.version === b.version && a.digest === b.digest;
}

/** A binding stored in an approval's arguments, or null when the approval names none (filed before 2026-12-12). */
export function draftBindingOf(raw: unknown): DraftBinding | null {
  const b = raw as Partial<DraftBinding> | null | undefined;
  return b && typeof b.owner === 'string' && typeof b.version === 'number' && typeof b.digest === 'string'
    ? { owner: b.owner, version: b.version, digest: b.digest } : null;
}
