/**
 * @file src/utils/memory-tags.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many tags a memory record has, and how long they are: the numbers, and the one check
 *   that the single write, the patch and an entry of a batch ask with the stored record in hand.
 *
 *   A NEW LIST over the limit is refused: the single write and the patch on REST and over MCP, and the
 *   entry in a bulk write. The tags a record already has, sent back unchanged, are accepted whatever their
 *   number.
 *
 *   A RESTORE KEEPS THE RECORD, ALWAYS. A record stored before the limit comes back with the tags it had,
 *   up to the restore's own ceiling. A tag takes no room from the memory quota, so a list with no ceiling
 *   would store any amount beside it. Past the ceiling the first tags are stored, and `leftOut` says how
 *   many were not, for the answer's warning.
 *
 *   ONE TAG IS THE NODE'S OWN. APP_REMOVED_TAG says who read a removed app's tool list, and the app's return
 *   gives the list that reader back. A request that brings the mark itself gets the narrow form of it, so
 *   nobody makes a list public with a tag, and a request that leaves it out does not take it off the record.
 * @structure MEMORY_TAGS_MAX · MEMORY_TAG_LENGTH_MAX · APP_REMOVED_TAG · batchTags(sent, stored, { restoring })
 * @usage
 *   const checked = batchTags(item.tags, existing?.tags, { restoring });
 *   if ('refused' in checked) return failed(checked.refused);
 * @version-history
 *   v1.1.0 — 2026-12-27 — The single write and the patch ask it too, aimeat_memory_write among them, which
 *     counted no tags (Jouni, 2026-12-27).
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72/73, 72-4).
 */
import { INPUT_LIMITS } from '../models/input-limits.js';

/** The most tags a write gives a record. */
export const MEMORY_TAGS_MAX = 20;
/** The longest tag a write gives a record, in characters. */
export const MEMORY_TAG_LENGTH_MAX = 64;
/** What a restore stores of a record that has more, and what a request body may carry before the record is read. */
export const RESTORED_TAGS_MAX = 200;
export const RESTORED_TAG_LENGTH_MAX = INPUT_LIMITS.name;

/**
 * The tag of a tool list whose app was removed with its package, followed by who read it before
 * and a digest of what they read (`app-removed:public:<digest>`), so that the app gives it back when it
 * returns (services/app/removed-app-tools.ts).
 */
export const APP_REMOVED_TAG = 'app-removed:';

/** The mark among a record's tags, when it has one. */
export const removedAppMark = (tags: readonly string[] | undefined): string | undefined => tags?.find(t => t.startsWith(APP_REMOVED_TAG));

const fits = (tag: unknown, longest: number): tag is string => typeof tag === 'string' && tag.length <= longest;

/** A removal mark in a request that the record does not have says "the owner's side read it": only the removal itself may say more. */
const ownMark = (tag: unknown, stored: readonly string[] | undefined): unknown =>
  typeof tag === 'string' && tag.startsWith(APP_REMOVED_TAG) && !stored?.includes(tag) ? `${APP_REMOVED_TAG}owner` : tag;

/**
 * The tags to store for one write, or why it is refused. `stored` are the tags of the record
 * under the key now; `restoring`: the entry comes from a backup of a record that a node stored.
 */
export function batchTags(
  sent: unknown, stored: readonly string[] | undefined, opts: { restoring?: boolean } = {},
): { tags: string[]; leftOut: number } | { refused: string } {
  if (!Array.isArray(sent)) return { tags: [], leftOut: 0 };
  if (stored && sent.length === stored.length && sent.every((tag, i) => tag === stored[i])) return { tags: [...stored], leftOut: 0 };
  const tags = sent.map(tag => ownMark(tag, stored));
  // The mark the record has stays on it whatever the request says, and does not count in the limit.
  const mark = removedAppMark(stored);
  const left = mark && !tags.includes(mark) ? [mark] : [];
  if (opts.restoring) {
    const kept = tags.filter(tag => fits(tag, RESTORED_TAG_LENGTH_MAX)).slice(0, RESTORED_TAGS_MAX);
    return { tags: [...kept, ...left], leftOut: tags.length - kept.length };
  }
  const counted = tags.filter(tag => tag !== mark);
  if (counted.length <= MEMORY_TAGS_MAX && tags.every(tag => fits(tag, MEMORY_TAG_LENGTH_MAX))) return { tags: [...tags as string[], ...left], leftOut: 0 };
  return {
    refused: `tags is a list of at most ${MEMORY_TAGS_MAX} tags, each a text of at most ${MEMORY_TAG_LENGTH_MAX} characters `
      + `(this entry has ${tags.length}). Send fewer or shorter tags, or put the words in the value.`,
  };
}

/** The warning of a restored record that was stored without all of its tags. */
export function tagsLeftOutWarning(key: string, leftOut: number, sent: number): { key: string; code: 'TAGS_LEFT_OUT'; message: string } {
  return {
    key, code: 'TAGS_LEFT_OUT',
    message: `The record is restored, and ${leftOut} of ${sent} tags were left out: a restore keeps the first ${RESTORED_TAGS_MAX} tags `
      + `of at most ${RESTORED_TAG_LENGTH_MAX} characters each.`,
  };
}
