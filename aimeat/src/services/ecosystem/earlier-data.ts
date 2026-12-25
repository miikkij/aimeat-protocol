/**
 * @file src/services/ecosystem/earlier-data.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a removed ecosystem app left in the store, and what the owner is told about it when
 *   an app asks to connect under the same name. The removal keeps what the app stored, because it is the
 *   owner's data. The identity `eco:<app>#<owner>@<node>` is built from the name, so the next app of that
 *   name reads and writes the same place. The approval therefore says how much is there, when the earlier
 *   app was removed and whether the new request carries the same key, and the owner can delete it first.
 *
 *   The removal leaves its note under the removed app's own identity, so the note goes with the data:
 *   with the owner's delete, and with the account deletion.
 * @structure
 *   - REMOVED_NOTE_KEY, noteRemoval(storage, record) · keptData(storage, geai) — how much is there
 *   - earlierDataOf(storage, geai, requestKey) — the view on a pending request and an approval, or null
 *   - EARLIER_DATA_CHOICES, earlierDataChoice(value) — what an approval may answer
 *   - clearRemovalNote(storage, geai) — an approved app starts without the note
 * @usage const earlier = live ? null : await earlierDataOf(storage, geai, request.publicKey);
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-e3312b3adf).
 */
import type { EcosystemAppRecord, Storage } from '../../storage/interface.js';

/** The note a removal leaves under the removed app's identity. */
export const REMOVED_NOTE_KEY = 'ecosystem.removed';

/** How much an identity holds: its memory records, the deleted ones that can still be restored included, and its files. */
export interface KeptData { records: number; files: number }

export interface EarlierData extends KeptData {
  /** When the owner removed the earlier app. Absent for an app removed before 2026-12-25. */
  removed_at?: string;
  /** Whether the request carries the earlier app's key. Absent when the earlier key is not known. */
  same_key?: boolean;
}

export async function keptData(storage: Storage, geai: string): Promise<KeptData> {
  const [held, binned, files, note] = await Promise.all([
    storage.countMemory([geai], { archived: 'include' }),
    storage.listDeletedMemory(geai),
    storage.listStorageFiles(geai),
    storage.getMemory(geai, REMOVED_NOTE_KEY),
  ]);
  return { records: held - (note ? 1 : 0) + binned.filter(r => r.key !== REMOVED_NOTE_KEY).length, files: files.length };
}

/** Write down when this app was removed and which key it had, when it leaves data behind. */
export async function noteRemoval(storage: Storage, record: Pick<EcosystemAppRecord, 'geai' | 'publicKey'>): Promise<KeptData> {
  const kept = await keptData(storage, record.geai);
  if (!kept.records && !kept.files) return kept;
  const now = new Date().toISOString();
  await storage.setMemory({
    ownerGaii: record.geai, key: REMOVED_NOTE_KEY, visibility: 'private', tags: ['ecosystem'], ttlHours: null,
    value: { removed_at: now, public_key: record.publicKey },
    version: 1, createdAt: now, updatedAt: now,
  });
  return kept;
}

/** What an earlier app of this identity left, for an identity with no app record; null when nothing is there. */
export async function earlierDataOf(storage: Storage, geai: string, requestKey: string | undefined): Promise<EarlierData | null> {
  const kept = await keptData(storage, geai);
  if (!kept.records && !kept.files) return null;
  const note = (await storage.getMemory(geai, REMOVED_NOTE_KEY))?.value as { removed_at?: unknown; public_key?: unknown } | undefined;
  return {
    ...kept,
    ...(typeof note?.removed_at === 'string' ? { removed_at: note.removed_at } : {}),
    ...(typeof note?.public_key === 'string' && note.public_key && requestKey ? { same_key: note.public_key === requestKey } : {}),
  };
}

export async function clearRemovalNote(storage: Storage, geai: string): Promise<void> {
  await storage.deleteMemory(geai, REMOVED_NOTE_KEY);
}

/** What the owner's approval may say about the earlier data: `keep` is what an approval without the field does. */
export const EARLIER_DATA_CHOICES = ['keep', 'delete'] as const;
export function earlierDataChoice(value: unknown): 'keep' | 'delete' | null {
  if (value === undefined || value === null) return 'keep';
  return EARLIER_DATA_CHOICES.includes(value as 'keep') ? value as 'keep' | 'delete' : null;
}
