/**
 * @file src/utils/memory-lifetime.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of a memory record's `ttl_hours`, asked by the single write, the merge
 *   patch and the batch write before anything is stored.
 *
 *   WHY IT IS CHECKED. The end of a record is its creation time plus `ttl_hours`, and the cleanup job
 *   deletes a record whose end has passed. Storage reads null and 0 as no end and every other number
 *   as a lifetime, so a negative one (used elsewhere for "no limit") gave a record that the cleanup
 *   deleted at its next run, and the write had answered success. A lifetime set on an older record
 *   counts from its creation, so a short one can be over at the moment it is written: the same loss.
 *
 *   WHAT IS NOT CHECKED AGAIN. The lifetime a record already has, written back unchanged: a record
 *   stored before a limit keeps its other fields writable.
 * @structure MEMORY_TTL_HOURS_MAX · lifetimeProblem(hours) · lifetimeRefusal(hours, stored, now)
 * @usage
 *   const refused = lifetimeRefusal(input.ttlHours, existing);
 *   if (refused) return { ok: false, ...refused };
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review U8, coherence C3).
 */

/** The longest lifetime a record may be given, in hours: 100 years. Longer is written as no end. */
export const MEMORY_TTL_HOURS_MAX = 876_000;

const NO_END = 'To keep the record with no end, send ttl_hours: null.';

/** What is wrong with `hours` as a lifetime, whatever record it is for; null when nothing is. */
export function lifetimeProblem(hours: unknown): string | null {
  if (hours === undefined || hours === null) return null;
  if (typeof hours !== 'number' || !Number.isFinite(hours)) {
    return `ttl_hours is a number of hours, a fraction allowed. ${NO_END}`;
  }
  if (hours < 0) return `ttl_hours cannot be negative (you sent ${hours}): the record would be deleted at once. ${NO_END}`;
  if (hours > MEMORY_TTL_HOURS_MAX) return `ttl_hours is at most ${MEMORY_TTL_HOURS_MAX}, which is 100 years (you sent ${hours}). ${NO_END}`;
  return null;
}

/** The refusal of a lifetime about to be written, or null. `stored` is the record it is written to, when there is one. */
export function lifetimeRefusal(
  hours: unknown, stored?: { ttlHours?: number | null; createdAt: string } | null, now = Date.now(),
): { status: 400; code: 'VALIDATION_ERROR'; message: string } | null {
  if (stored && typeof hours === 'number' && hours === stored.ttlHours) return null;
  const problem = lifetimeProblem(hours);
  if (problem) return { status: 400, code: 'VALIDATION_ERROR', message: problem };
  if (stored && typeof hours === 'number' && hours > 0) {
    const age = (now - Date.parse(stored.createdAt)) / 3_600_000;
    if (age >= hours) {
      return {
        status: 400, code: 'VALIDATION_ERROR',
        message: `ttl_hours counts from the creation of the record, and this record was created ${Math.floor(age)} hours ago, `
          + `so with ttl_hours: ${hours} it would be deleted at once. Send more than ${Math.ceil(age)}, or delete the record. ${NO_END}`,
      };
    }
  }
  return null;
}
