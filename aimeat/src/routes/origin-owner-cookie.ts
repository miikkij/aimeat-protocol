/**
 * @file src/routes/origin-owner-cookie.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app's own origin clears its visitors' browser storage once when the origin's label
 *   passed to a different owner since that browser last saw it.
 *
 *   WHY. A removed app's label is held for its owner and released after apps.held_label_days
 *   (services/subdomain/held-app-labels.ts), and the operator can release or remap one at any time. The next app
 *   that takes the label serves on the same origin, where visitors' browsers still keep what the old
 *   app stored (its localStorage, IndexedDB, service workers, the SDK's stored session). The new
 *   owner's script could read it (secaudit2026oct26,
 *   held-app-labels.ts:sweepHeldAppLabels/released-label-reassigned-to-other-owner).
 *
 *   HOW. Every page the label's origin serves sets a host-only HttpOnly cookie naming the owner of the
 *   app it served: a hash of the account name and the account's creation time, so a name registered
 *   again by somebody else is a different owner. A visit that carries a cookie naming another owner
 *   gets `Clear-Site-Data: "storage"` once, with the new cookie. "storage" leaves cookies alone, so the
 *   visitor's sign-in on the node is not touched. A visit to an origin whose owner did not change, the
 *   first one included, sends no such header; the hold, the release and the reuse of labels are
 *   unchanged.
 *
 *   ONLY THE ORIGIN ITSELF SAYS THAT IT WAS CLEARED. All labels share one app domain, and a page of one
 *   may write cookies for the whole domain. So on an https node the cookie's name starts with
 *   `__Host-`, which a browser takes from this origin only, and a visit without that cookie asks the
 *   node's own record whether the origin ever had another owner (services/subdomain/origin-holders.ts).
 *   When it had, the storage is cleared once, for a browser that lost its cookie too.
 *
 *   THE OTHER ORIGIN FAMILIES. The portfolio origin `<username>.portfolio.<apex>` (its label is the
 *   account name, which erasure releases for reuse) and the company origin `{slug}.co.<apex>` (a
 *   deleted company's slug is free for any account) mark their holder the same way: the portfolio's
 *   account, and the company's owning account. The next holder gets the address as before; its first
 *   served page clears the old holder's storage in each visitor's browser once (secaudit2026oct26
 *   round 8c, subdomains.ts:ensureAppSubdomain:origin-handed-to-next-name-holder).
 * @structure ORIGIN_OWNER_COOKIE · ownerMark() · markOriginOwner()
 * @usage await markOriginOwner(req, res, storage, config, app);   // before the app's page is sent
 *   await markOriginOwner(req, res, storage, config, { ownerName: sub });   // a portfolio origin
 * @version-history
 *   2026-12-25 — A visit with a valid cookie also keeps the node's record of the origin, which now ends 400
 *     days after the last visit (security review, decisions of portions 53 and 54).
 *   2026-12-24 — The cookie is `__Host-aimeat_origin_owner` on https, the earlier name can no longer stop
 *     the clearing, and a visit without the cookie asks the node's own record of the origin's holder
 *     (security review portion 53, F-5667b8bee3).
 *   2026-10-29 — The portfolio and company origins call it too (secaudit2026oct26 round 8c).
 *   v1.0.0 — 2026-10-27 — Initial (secaudit2026oct26).
 */
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, AppRecord } from '../storage/interface.js';
import { originChangedHands, KEPT_DAYS } from '../services/subdomain/origin-holders.js';
import { cookieValue } from '../utils/cookies.js';
import { logger } from '../utils/logger.js';

/**
 * The cookie that names, as a hash, the owner of the app this origin last served to this browser. On an
 * https node its name starts with `__Host-`, so only this origin itself can write it.
 */
export const ORIGIN_OWNER_COOKIE = 'aimeat_origin_owner';

/** About 400 days, the longest a browser keeps a cookie. */
const MAX_AGE_MS = KEPT_DAYS * 24 * 60 * 60 * 1000;

/** The owner mark of an app: its account name and that account's creation time, hashed. */
export async function ownerMark(storage: Pick<Storage, 'getOwner'>, app: Pick<AppRecord, 'ownerName'>): Promise<string> {
  const owner = await storage.getOwner(app.ownerName);
  return createHash('sha256').update(`${app.ownerName.toLowerCase()}|${owner?.createdAt ?? ''}`).digest('base64url').slice(0, 22);
}

/**
 * The origin this request was routed to, by its family and label (middleware/subdomain.ts read both off
 * the Host nginx routed on), or null when the request names no label.
 */
function servedOrigin(req: Request): string | null {
  if (!req.subdomain) return null;
  if (req.appDomain) return `domain:${req.appDomain.domain}`;
  const family = req.portfolioOrigin ? 'portfolio' : req.coOrigin ? 'company' : req.appOrigin ? 'app' : 'apex';
  return `${family}:${req.subdomain}`;
}

/** Set the owner cookie for `app`, and clear this origin's storage when the browser last saw another owner here. */
export async function markOriginOwner(
  req: Request, res: Response, storage: Storage, config: Pick<AimeatConfig, 'baseUrl'>, app: Pick<AppRecord, 'ownerName'>,
): Promise<void> {
  const mark = await ownerMark(storage, app);
  const secure = config.baseUrl.startsWith('https:');
  const name = secure ? `__Host-${ORIGIN_OWNER_COOKIE}` : ORIGIN_OWNER_COOKIE;
  const seen = cookieValue(req.headers.cookie, name);
  const origin = servedOrigin(req);
  if (seen === mark) {
    // The visit keeps the node's record of this origin. The page needs nothing from it, so it opens also
    // when the record cannot be written; the next visit writes it.
    if (origin) await originChangedHands(storage, origin, mark).catch(err => logger.warn('The visit of an app address was not recorded', { error: String(err) }));
    return;
  }
  // The name of before 2026-12-24 on https: any label's page may have written it, so it can say that the
  // origin had another holder and it cannot say that the origin had none.
  const earlier = seen ?? (secure ? cookieValue(req.headers.cookie, ORIGIN_OWNER_COOKIE) : null);
  const passedOn = origin ? await originChangedHands(storage, origin, mark) : false;
  if (seen || (earlier && earlier !== mark) || passedOn) res.setHeader('Clear-Site-Data', '"storage"');
  // No `domain`: host-only, so it reaches only this origin.
  res.cookie(name, mark, { httpOnly: true, secure, sameSite: 'lax', path: '/', maxAge: MAX_AGE_MS });
}
