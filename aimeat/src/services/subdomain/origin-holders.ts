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
 *   the last change. A change counts for as long as a browser could still hold something from before it
 *   (`KEPT_DAYS`, the cookie's own lifetime).
 *
 *   THE RECORD ENDS KEPT_DAYS AFTER THE LAST VISIT (Jouni, 2026-12-25). Every visit to the origin comes
 *   here, one with a valid cookie too, and the first one of a day writes the time of the visit. So an
 *   origin that somebody still opens never loses its holder, and an address has one write a day at
 *   most. The daily sweep of the held app addresses removes the records of origins nobody visited in
 *   that time: no browser has a cookie of theirs any more.
 * @structure ORIGIN_HOLDERS_GAII · KEPT_DAYS · originChangedHands(storage, origin, mark, now?) ·
 *   sweepOriginHolders(storage, now?)
 * @usage if (await originChangedHands(storage, 'app:notes', mark)) clearStorage();
 *   await sweepOriginHolders(storage);   // daily
 * @version-history
 *   v1.1.0 — 2026-12-25 — Each visit keeps the record (one write a day), and the daily sweep removes a record
 *     400 days after the last visit (security review, decisions of portions 53 and 54).
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53, F-5667b8bee3).
 */
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

/** The namespace of the records: a node-level principal that no account can be. */
export const ORIGIN_HOLDERS_GAII = '__origin_holders__';

/** How long a change of holder counts, and how long a record stays after the last visit: the longest a browser keeps a cookie. */
export const KEPT_DAYS = 400;

const DAY_MS = 86_400_000;
const PREFIX = 'holder.';
/** Records the sweep reads at a time. */
const PAGE = 500;

interface OriginHolder { mark: string | null; changedAt: string | null; seenAt: string | null }

const text = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function parse(v: unknown): OriginHolder {
  const r = (v ?? {}) as Partial<OriginHolder>;
  return { mark: text(r.mark), changedAt: text(r.changedAt), seenAt: text(r.seenAt) };
}

/**
 * Has this origin passed from another holder to the one `mark` names, within KEPT_DAYS? Records the
 * holder it serves now and, once a day, the visit. `origin` names the origin family and its label,
 * never a request header.
 */
export async function originChangedHands(storage: Storage, origin: string, mark: string, now = new Date()): Promise<boolean> {
  const at = await updateRecord(storage, ORIGIN_HOLDERS_GAII, `${PREFIX}${origin}`, parse, (cur) => {
    if (cur.mark !== mark) return { mark, changedAt: cur.mark ? now.toISOString() : null, seenAt: now.toISOString() };
    if (cur.seenAt && now.getTime() - Date.parse(cur.seenAt) < DAY_MS) return UNCHANGED;
    return { ...cur, seenAt: now.toISOString() };
  }, { tag: 'origin-holder' });
  return !!at.changedAt && now.getTime() - Date.parse(at.changedAt) < KEPT_DAYS * DAY_MS;
}

/** The last visit of a record; one from before 2026-12-25 names none, and the time it was written counts. */
const lastVisit = (r: MemoryRecord): number => Date.parse(parse(r.value).seenAt ?? r.updatedAt);

/**
 * Remove the records of the origins nobody visited in KEPT_DAYS, and answer how many. Each is removed on
 * the version that was read, so a visit that comes in the meantime keeps its record.
 */
export async function sweepOriginHolders(storage: Storage, now = new Date()): Promise<number> {
  const before = now.getTime() - KEPT_DAYS * DAY_MS;
  let removed = 0;
  for (let after: string | undefined; ;) {
    const page = await storage.listMemory(ORIGIN_HOLDERS_GAII, { prefix: PREFIX, limit: PAGE, ...(after ? { after } : {}) });
    for (const r of page) {
      if (lastVisit(r) < before && await storage.deleteMemoryIfVersion(ORIGIN_HOLDERS_GAII, r.key, r.version)) removed++;
    }
    if (page.length < PAGE) return removed;
    after = page[page.length - 1].key;
  }
}
