/**
 * @file src/services/app/error-review.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The upkeep of the app error records (error-reports.ts) that is not the owner's: the
 *   operator marks an app's errors as looked at, and the daily job removes errors nobody has seen for
 *   MAX_AGE_DAYS.
 *
 *   THE REVIEW is one time on the app's own error record, `reviewed_at`: the operator's list
 *   (error-overview.ts) shows an app again only when an error is seen after it. The caller sends the
 *   newest `last_seen` they had in front of them as `until`, so an error that arrives between the read
 *   and the press is not marked unseen. It sits on that record, so it goes with it when the owner
 *   deletes the app or the account is erased, and the owner's own list is not changed.
 *   The one implementation behind POST /v1/admin/app-errors/review and
 *   aimeat_admin_app_errors_review.
 * @structure reviewAppErrors · sweepOldAppErrors
 * @usage const out = await reviewAppErrors(storage, config, { owner: 'alice', app: 'shop.html', until });
 * @version-history
 *   2026-12-30 — A record the daily run cannot read is left out alone; the other accounts' old errors go
 *     (security review portion 98, V2-7).
 *   2026-12-25 — The daily run pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.0.0 — 2026-12-23 — Initial (wish-appivirheiden-kuittaus-yll-pit-j-n-listalta).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { resolveAppFilename } from '../app-record/app-ref.js';
import { APP_ERRORS_PREFIX, appErrorsKey, dropOld, parseRecord } from './error-reports.js';

export type ReviewAnswer =
  | { refusal: { status: 400 | 404; code: 'BAD_REQUEST' | 'NOT_FOUND'; message: string } }
  | { answer: { owner: string; app: string; reviewed_at: string } };

/** Mark one app's errors as looked at by the operator, up to `until` (now when left out). The caller has checked the operator role. */
export async function reviewAppErrors(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
  input: { owner: string; app: string; until?: string }, nowMs = Date.now(),
): Promise<ReviewAnswer> {
  const untilMs = input.until === undefined ? nowMs : Date.parse(input.until);
  if (!Number.isFinite(untilMs)) return { refusal: { status: 400, code: 'BAD_REQUEST', message: '`until` must be a time as the list gives it in last_seen (ISO 8601)' } };
  const none = { refusal: { status: 404 as const, code: 'NOT_FOUND' as const, message: `No page errors are kept for ${input.owner}/${input.app}` } };
  const owner = localAccountOf(input.owner);
  if (!owner) return none;
  const app = await resolveAppFilename(storage, { ownerName: owner }, input.app);
  const ownerGhii = `${owner}@${config.nodeId}`;
  // Never later than now: a later time would hide errors that have not happened yet.
  const at = new Date(Math.min(untilMs, nowMs)).toISOString();
  const out = await updateRecord(storage, ownerGhii, appErrorsKey(app), parseRecord(app), (cur) => {
    // No record, or an emptied one: nothing to mark, and none is made here.
    if (!cur.items.length || (cur.reviewed_at && cur.reviewed_at >= at)) return UNCHANGED;
    return { ...cur, reviewed_at: at };
  }, { tag: 'app-errors', visibility: 'owner' });
  if (!out.items.length) return none;
  emitChange('signals', ownerGhii, [appErrorsKey(app)]);
  return { answer: { owner, app, reviewed_at: out.reviewed_at ?? at } };
}

/** The daily run: takes the errors not seen for MAX_AGE_DAYS out of every app's record. Answers how many records changed and how many errors went. */
export async function sweepOldAppErrors(storage: Storage, nowMs = Date.now()): Promise<{ apps: number; removed: number }> {
  // Every record is read before the first write: a write moves a record in the listing.
  const due: Array<{ owner: string; key: string }> = [];
  const PAGE = 200;
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemory({ prefix: APP_ERRORS_PREFIX, limit: PAGE, after });
    for (const r of items) {
      try {
        const rec = parseRecord(r.key.slice(APP_ERRORS_PREFIX.length))(r.value);
        if (dropOld(rec, nowMs) !== rec) due.push({ owner: r.ownerGaii, key: r.key });
      } catch (err) {
        logger.warn('[app-error-retention] a record could not be read; the run goes on with the others', { key: r.key, error: String(err) });
      }
    }
    if (items.length < PAGE) break;
    after = items.at(-1);
  }
  let apps = 0;
  let removed = 0;
  for (const d of due) {
    try {
      let gone = 0;
      await updateRecord(storage, d.owner, d.key, parseRecord(d.key.slice(APP_ERRORS_PREFIX.length)), (cur) => {
        const kept = dropOld(cur, nowMs);
        gone = cur.items.length - kept.items.length;
        return gone ? kept : UNCHANGED;
      }, { tag: 'app-errors', visibility: 'owner' });
      if (gone) { apps += 1; removed += gone; }
    } catch (err) {
      logger.warn('[app-error-retention] a record was not tidied; the next run tries again', { key: d.key, error: String(err) });
    }
  }
  if (removed) logger.info('[app-error-retention] old app errors removed', { apps, removed });
  return { apps, removed };
}
