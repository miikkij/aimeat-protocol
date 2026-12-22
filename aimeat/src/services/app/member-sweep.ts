/**
 * @file src/services/app/member-sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Take the free access back when a membership term runs out.
 *
 *   Access itself stops on the clock: `getMember` returns nothing for a lapsed row, so a member who
 *   was not renewed is refused on their very next call whatever this sweep is doing. What the clock
 *   cannot do is withdraw the EXCHANGE grants, and those are the half that costs the provider money —
 *   a lapsed member with live grants keeps calling free, billed to the person who stopped selling to
 *   them. So the term ending and the grants ending are two acts, and this is the second one.
 *
 *   It is deliberately dumb: one prefix scan, no bookkeeping of its own, idempotent. A sweep that
 *   kept its own list of what it had already done would be a third copy of the truth, which is the
 *   thing this whole area exists to remove.
 * @structure sweepLapsedMemberships(storage, config) → { swept, revoked, failed }
 * @usage started from server-bootstrap/service-init.ts on a low-frequency timer
 * @version-history
 *   v1.4.0 — 2026-12-22 — The hourly run also ends the checkouts whose completion stopped after their payment
 *     (commerce/session-close.ts sweepStoppedCheckouts; security review portion 34, F-4abec88323).
 *   v1.3.0 — 2026-12-17 — A lapsed membership ends through member-end.ts endMembership: every free grant
 *     under the app is taken back, also when the row listed no offerings (coherence C3), the notice goes
 *     to the member's address of whatever node (remark 12), and a row a renewal extended after the list
 *     was read stays (F-055e57a776; security review portion 24).
 *   v1.2.0 — 2026-12-01 — The sweep also clears old purchases of one product of an app
 *     (commerce/product-sale.ts).
 *   v1.1.0 — 2026-11-27 — A self-serve term's expiry notice leads to the app's join page, where a new
 *     term is bought; the sweep also clears old membership purchases made without an account.
 *   v1.0.2 — 2026-11-20 — The app name comes from services/app/app-ref.ts (appDisplayName) instead
 *     of a regex of this file's own; no change in behaviour.
 *   v1.0.1 — 2026-11-14 — notify() passes i18n so the notification is written in its recipient's
 *     language (notiftext.app_member_expired, app_member_expired_self_serve).
 *   v1.0.0 — 2026-07-30 — Initial (TARGET-055): the expiry axis.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listLapsed, isLive, type AppMemberRecord } from './members.js';
import { appDisplayName } from './app-ref.js';
import { endMembership } from './member-end.js';
import { notify } from '../notify.js';
import { logger } from '../../utils/logger.js';
import { sweepGuestPurchases } from '../../commerce/membership-guest.js';
import { sweepProductPurchases } from '../../commerce/product-sale.js';
import { sweepStoppedCheckouts } from '../../commerce/session-close.js';

export interface SweepResult {
  swept: number;
  revoked: number;
  failed: number;
}

/** The app's owner, which is the first segment of `owner/file.html`. */
function ownerOf(appId: string): string {
  return String(appId).split('/')[0] ?? '';
}

/**
 * Withdraw everything a lapsed membership was carrying, then remove the row.
 *
 * The row goes rather than being marked: `since` belongs to a term that ended, and re-approving
 * somebody starts a fresh one. Leaving a dead row on the roster would also make the seat count wrong,
 * which is the kind of quiet arithmetic error that only shows up when a full app refuses somebody.
 */
export async function sweepLapsedMemberships(
  storage: Storage, config: AimeatConfig, appId?: string,
): Promise<SweepResult> {
  let lapsed: AppMemberRecord[];
  try {
    const all = await listLapsed(storage);
    lapsed = appId ? all.filter(r => r.appId === appId) : all;
  } catch (err) {
    logger.warn('app-member sweep: could not read the roster, leaving everything as it is', { error: String(err) });
    return { swept: 0, revoked: 0, failed: 0 };
  }
  const out: SweepResult = { swept: 0, revoked: 0, failed: 0 };

  for (const rec of lapsed) {
    const owner = ownerOf(rec.appId);
    if (!owner) continue;
    try {
      // The one end of a membership (member-end.ts): the row, and every free grant under the app
      // whatever the row listed. Only while the row as stored still lapsed: a renewal paid after the
      // list was read extended it, and it stays (security review portion 24, C3 and F-055e57a776).
      const ended = await endMembership(storage, config.nodeId, rec.appId, rec.owner, {
        note: 'membership term ended',
        onlyIf: (cur) => !!cur.expiresAt && !isLive(cur),
      });
      if (!ended) continue;
      const sync = ended.access;
      out.revoked += sync.revoked.length;
      out.failed += sync.failed.length;
      // A grant that would not come back means this account may still be calling free, which is
      // worth saying out loud rather than counting as done.
      if (sync.failed.length) {
        logger.warn('app-member sweep: a lapsed membership kept some free access', {
          appId: rec.appId, member: rec.owner, failed: sync.failed.length,
        });
      }
      out.swept += 1;

      try {
        const appFile = rec.appId.split('/')[1];
        const appName = (appFile !== undefined ? appDisplayName(appFile) : undefined) ?? rec.appId;
        await notify(storage, ended.address, {
          type: 'app_member_expired',
          title: `Your access to ${appName} has ended`,
          body: rec.renewal === 'self-serve'
            ? 'The term ran out. You can take another one whenever you like.'
            : 'The term ran out. Ask the owner if you need it back.',
          // A term meant to be bought again leads to the app's join page, where it is bought.
          link: rec.renewal === 'self-serve'
            ? `/v1/app-join?app=${encodeURIComponent(rec.appId)}`
            : `/v1/apps/${encodeURIComponent(owner)}/${encodeURIComponent(rec.appId.split('/')[1] ?? '')}?mode=inline`,
          i18n: {
            key: rec.renewal === 'self-serve' ? 'app_member_expired_self_serve' : 'app_member_expired',
            vars: { app: appName },
          },
        });
      } catch (err) {
        // The membership ended whether or not a bell rang.
        logger.warn('app-member sweep: expiry notification failed', { error: String(err) });
      }
    } catch (err) {
      out.failed += 1;
      logger.warn('app-member sweep: could not finish one lapsed membership', {
        appId: rec.appId, member: rec.owner, error: String(err),
      });
    }
  }

  if (out.swept) {
    logger.info('app-member sweep: lapsed memberships closed', out as unknown as Record<string, unknown>);
  }
  // The same hour clears purchases made without an account that were never paid, and paid ones a
  // month after they became memberships (commerce/membership-guest.ts).
  if (!appId) {
    await sweepGuestPurchases(storage).catch(err => logger.warn('app-member sweep: old membership purchases were not cleared', { error: String(err) }));
    // And the purchases of one product of an app: never paid, refunded, or past their end (commerce/product-sale.ts).
    await sweepProductPurchases(storage).catch(err => logger.warn('app-member sweep: old product purchases were not cleared', { error: String(err) }));
    // And the checkouts whose completion stopped after their payment (commerce/session-close.ts).
    await sweepStoppedCheckouts(storage, config).catch(err => logger.warn('app-member sweep: stopped checkouts were not ended', { error: String(err) }));
  }
  return out;
}
