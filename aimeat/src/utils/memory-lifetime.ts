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
 *   stored before a limit keeps its other fields writable. The body schemas and the tool's input cannot
 *   see the stored record, so they ask only lifetimeFormProblem and leave the limit to the service. A
 *   record that comes back from a backup (`restoring`) keeps a lifetime over the limit, as it was stored,
 *   up to the one a database can add to a date.
 * @structure MEMORY_TTL_HOURS_MAX · lifetimeFormProblem(hours) · lifetimeRefusal(hours, stored, { restoring })
 * @usage
 *   const refused = lifetimeRefusal(input.ttlHours, existing);
 *   if (refused) return { ok: false, ...refused };
 * @version-history
 *   v1.1.0 — 2026-12-26 — The limit is for a new lifetime: `restoring`, and lifetimeFormProblem for the schemas.
 *   v1.0.0 — 2026-12-26 — Initial (security review U8, coherence C3).
 */

/** The longest lifetime a record may be given, in hours: 100 years. Longer is written as no end. */
export const MEMORY_TTL_HOURS_MAX = 876_000;
/** The longest one a restore stores. PostgreSQL adds it to the creation time in an index, which fails on a number far above it. */
const RESTORED_TTL_HOURS_MAX = 1_000_000_000;

const NO_END = 'To keep the record with no end, send ttl_hours: null.';

/** What is wrong with `hours` as a lifetime, whatever the record has now; null when nothing is. The limit is lifetimeRefusal's. */
export function lifetimeFormProblem(hours: unknown): string | null {
  if (hours === undefined || hours === null) return null;
  if (typeof hours !== 'number' || !Number.isFinite(hours)) {
    return `ttl_hours is a number of hours, a fraction allowed. ${NO_END}`;
  }
  return hours < 0 ? `ttl_hours cannot be negative (you sent ${hours}): the record would be deleted at once. ${NO_END}` : null;
}

/**
 * The refusal of a lifetime about to be written, or null. `stored` is the record it is written to, when
 * there is one. `restoring`: the record comes from a backup of one a node stored.
 */
export function lifetimeRefusal(
  hours: unknown, stored?: { ttlHours?: number | null; createdAt: string } | null, opts: { restoring?: boolean } = {},
): { status: 400; code: 'VALIDATION_ERROR'; message: string } | null {
  if (stored && typeof hours === 'number' && hours === stored.ttlHours) return null;
  const most = opts.restoring ? RESTORED_TTL_HOURS_MAX : MEMORY_TTL_HOURS_MAX;
  const problem = lifetimeFormProblem(hours) ?? (typeof hours === 'number' && hours > most
    ? `ttl_hours is at most ${most}${opts.restoring ? '' : ', which is 100 years'} (you sent ${hours}). ${NO_END}` : null);
  if (problem) return { status: 400, code: 'VALIDATION_ERROR', message: problem };
  if (stored && typeof hours === 'number' && hours > 0) {
    const age = (Date.now() - Date.parse(stored.createdAt)) / 3_600_000;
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
