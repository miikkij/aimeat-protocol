/**
 * @file src/services/subdomain/origin-holders.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which holder each served origin had last, and when it passed to another one, kept on the
 *   node. A visitor's browser names the holder it saw in a cookie (routes/origin-owner-cookie.ts), and
 *   that cookie can be gone: a browser keeps a limited number of cookies for one site, so a page of
 *   another label can fill the site's share and push it out. The node's own record then says whether
 *   the origin ever had another holder.
 *
 *   ONE RECORD PER ORIGIN, under a namespace no account is: the holder's mark (a hash) and the time of
 *   the last change. It is read only for a visit that has no valid cookie, and written only when the
 *   holder changed or the origin is new. A change counts for as long as a browser could still hold
 *   something from before it (`KEPT_DAYS`, the cookie's own lifetime).
 * @structure ORIGIN_HOLDERS_GAII · KEPT_DAYS · originChangedHands(storage, origin, mark, now?)
 * @usage if (await originChangedHands(storage, 'app:notes', mark)) clearStorage();
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53, F-5667b8bee3).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

/** The namespace of the records: a node-level principal that no account can be. */
export const ORIGIN_HOLDERS_GAII = '__origin_holders__';

/** How long a change of holder counts: the longest a browser keeps a cookie. */
export const KEPT_DAYS = 400;

interface OriginHolder { mark: string | null; changedAt: string | null }

function parse(v: unknown): OriginHolder {
  const r = (v ?? {}) as Partial<OriginHolder>;
  return { mark: typeof r.mark === 'string' ? r.mark : null, changedAt: typeof r.changedAt === 'string' ? r.changedAt : null };
}

/**
 * Has this origin passed from another holder to the one `mark` names, within KEPT_DAYS? Records the
 * holder it serves now. `origin` names the origin family and its label, never a request header.
 */
export async function originChangedHands(storage: Storage, origin: string, mark: string, now = new Date()): Promise<boolean> {
  const at = await updateRecord(storage, ORIGIN_HOLDERS_GAII, `holder.${origin}`, parse,
    cur => (cur.mark === mark ? UNCHANGED : { mark, changedAt: cur.mark ? now.toISOString() : null }), { tag: 'origin-holder' });
  return !!at.changedAt && now.getTime() - Date.parse(at.changedAt) < KEPT_DAYS * 86_400_000;
}
