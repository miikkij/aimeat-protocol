/**
 * @file src/utils/memory-tags.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many tags a memory record has, and how long they are: the numbers the body schemas of
 *   the single write take from here, and the check of one entry of a batch, which no schema reads.
 *
 *   A NEW LIST over the limit fails its entry in a bulk write, as the single write refuses it. The tags a
 *   record already has, sent back unchanged, are accepted whatever their number.
 *
 *   A RESTORE KEEPS THE RECORD, ALWAYS. A record stored before the limit, or by the MCP tool, which counts
 *   no tags, comes back with the tags it had, up to the restore's own ceiling. A tag takes no room from the
 *   memory quota, so a list with no ceiling would store any amount beside it. Past the ceiling the first
 *   tags are stored, and `leftOut` says how many were not, for the answer's warning.
 * @structure MEMORY_TAGS_MAX · MEMORY_TAG_LENGTH_MAX · batchTags(tags, stored, { restoring })
 * @usage
 *   const checked = batchTags(item.tags, existing?.tags, { restoring });
 *   if ('refused' in checked) return failed(checked.refused);
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 72/73, 72-4).
 */
import { INPUT_LIMITS } from '../models/input-limits.js';

/** The most tags a write gives a record. */
export const MEMORY_TAGS_MAX = 20;
/** The longest tag a write gives a record, in characters. */
export const MEMORY_TAG_LENGTH_MAX = 64;
/** What a restore stores of a record that has more: this many tags, each as long as the MCP tool takes. */
const RESTORED_TAGS_MAX = 200;
const RESTORED_TAG_LENGTH_MAX = INPUT_LIMITS.name;

const fits = (tag: unknown, longest: number): tag is string => typeof tag === 'string' && tag.length <= longest;

/**
 * The tags to store for one batch entry, or why the entry is refused. `stored` are the tags of the record
 * under the key now; `restoring`: the entry comes from a backup of a record that a node stored.
 */
export function batchTags(
  tags: unknown, stored: readonly string[] | undefined, opts: { restoring?: boolean } = {},
): { tags: string[]; leftOut: number } | { refused: string } {
  if (!Array.isArray(tags)) return { tags: [], leftOut: 0 };
  if (stored && tags.length === stored.length && tags.every((tag, i) => tag === stored[i])) return { tags: [...stored], leftOut: 0 };
  if (opts.restoring) {
    const kept = tags.filter(tag => fits(tag, RESTORED_TAG_LENGTH_MAX)).slice(0, RESTORED_TAGS_MAX);
    return { tags: kept, leftOut: tags.length - kept.length };
  }
  if (tags.length <= MEMORY_TAGS_MAX && tags.every(tag => fits(tag, MEMORY_TAG_LENGTH_MAX))) return { tags: tags as string[], leftOut: 0 };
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
