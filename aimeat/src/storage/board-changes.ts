/**
 * @file src/storage/board-changes.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The changes made to a list a board row or a board post row carries, for both storage
 *   providers: a reader list and a reaction record. Each provider reads the row and writes the answer
 *   inside one lock, so two changes at the same moment are both kept.
 *
 *   The keys of a reaction record are what readers type, so a key is looked up with Object.hasOwn and the
 *   record is built with Object.fromEntries: a mark that spells a name every object carries is an ordinary mark.
 * @structure Reactions · withReaction · withoutReaction · changedMembers
 * @usage const next = withReaction(row.reactions, emoji, gaii, 20); if (next !== 'limit') write(next);
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 32, F-53b220ffae, F-1236f8fbfc).
 */
import { ownerGhiiOf } from '../utils/gaii.js';

/** Who gave which mark: the mark, then the identities that gave it. */
export type Reactions = Record<string, string[]>;

/**
 * The record with `gaii`'s mark added. 'limit' when the person behind `gaii` (their own identity and
 * their agents together) already has `maxPerPerson` different marks here and this is a new one.
 */
export function withReaction(record: Reactions, emoji: string, gaii: string, maxPerPerson?: number): Reactions | 'limit' {
  const holders = Object.hasOwn(record, emoji) ? record[emoji] : [];
  if (holders.includes(gaii)) return record;
  if (maxPerPerson !== undefined) {
    const person = ownerGhiiOf(gaii);
    const held = Object.values(record).filter(by => by.some(g => ownerGhiiOf(g) === person)).length;
    if (held >= maxPerPerson) return 'limit';
  }
  return Object.fromEntries([...Object.entries(record).filter(([k]) => k !== emoji), [emoji, [...holders, gaii]]]);
}

/** The record without `gaii`'s mark, or null when there was none. A mark nobody holds any more goes. */
export function withoutReaction(record: Reactions, emoji: string, gaii: string): Reactions | null {
  const holders = Object.hasOwn(record, emoji) ? record[emoji] : [];
  if (!holders.includes(gaii)) return null;
  const left = holders.filter(g => g !== gaii);
  const rest = Object.entries(record).filter(([k]) => k !== emoji);
  return Object.fromEntries(left.length ? [...rest, [emoji, left]] : rest);
}

/**
 * The reader list after a change. 'full' when the change adds a name and the list would hold more than
 * `max`; a change that only removes always goes through, so a list from before the limit can be cut down.
 */
export function changedMembers(current: readonly string[], change: { add: readonly string[]; remove: readonly string[]; max: number }): string[] | 'full' {
  const next = new Set(current);
  for (const g of change.add) next.add(g);
  const grew = next.size > new Set(current).size;
  for (const g of change.remove) next.delete(g);
  return grew && next.size > change.max ? 'full' : [...next];
}
