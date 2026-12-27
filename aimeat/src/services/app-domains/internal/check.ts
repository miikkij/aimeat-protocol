/**
 * @file src/services/app-domains/internal/check.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One DNS check of one address, and what it changes. Called when the owner adds an
 *   address, when they (or their AI) ask for a check, and by the sweep when a check is due.
 *
 *   THE RULES. The first time the TXT record and the pointing record are both right, the address is
 *   verified, and its owner is told. After that only the pointing record counts: a live address whose
 *   name stops pointing here is failing from that check (contract.ts), and its owner is told at once;
 *   one that points here again is live again. A lookup that failed (a timeout, a refused query) is
 *   recorded and changes nothing else, so a resolver's bad minute does not take an address down; one
 *   that fails again and again is asked less often. A verified address without a valid certificate
 *   whose records are wrong is marked `lostSince`, from which the sweep counts its removal.
 * @structure checkDomain · checkChanged · nextCheckAt · seenText
 * @usage const r = await checkDomain(ctx, 'calendar.example.com');
 * @version-history
 *   v1.1.0 — 2026-12-22 — lostSince; failed lookups wait longer; an answer for an earlier row of the name
 *     is not written on a new one; checkChanged (security review portion 30, F-66ab7bc7e5, F-faa06e4c06,
 *     F-0bbf46a4b5).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { logger } from '../../../utils/logger.js';
import { checkDns } from './dns.js';
import { readDomain, updateDomain, UNCHANGED, type DomainCtx } from '../../app-domains-record/store.js';
import { stateOf, withEvent, cleared, type AppDomainRecord, type DnsSeen } from '../../app-domains-record/contract.js';
import { tellOwner } from './notify.js';

const MIN = 60_000;

/**
 * When the next check of this record is due: every 10 minutes for the first day of waiting, else
 * hourly. A name whose lookups fail in a row (`failures`) waits twice as long each time, at most 6 hours.
 */
export function nextCheckAt(r: AppDomainRecord, now: Date, failures = 0): string {
  const waiting = !r.verifiedAt && now.getTime() - Date.parse(r.addedAt) < 24 * 60 * MIN;
  const base = waiting ? 10 : 60;
  const minutes = failures > 1 ? Math.max(base, Math.min(360, 10 * 2 ** Math.min(failures, 10))) : base;
  return new Date(now.getTime() + minutes * MIN).toISOString();
}

/** What a page shows of a record that a DNS check may change. */
const shown = (r: AppDomainRecord, at: string) => JSON.stringify([
  stateOf(r, at), r.dns && [r.dns.txt, r.dns.pointsHere, r.dns.a, r.dns.aaaa, r.dns.cname, r.dns.foreign, r.dns.error ?? null],
]);

/** Whether a check changed anything a page or the served list shows, beyond the time of the check. */
export function checkChanged(before: AppDomainRecord, after: AppDomainRecord): boolean {
  const at = new Date().toISOString();
  return shown(before, at) !== shown(after, at);
}

/** What the check saw, in one line for a person: the addresses and whether they are this server's. */
export function seenText(seen: DnsSeen | null): string {
  if (!seen) return 'not checked yet';
  if (seen.error) return `the lookup failed (${seen.error})`;
  const all = [...seen.a, ...seen.aaaa];
  const more = seen.more ? ` and ${seen.more} more` : '';
  const where = all.length === 0 ? 'no address' : seen.foreign.length ? `${seen.foreign.join(', ')}${more}, which is not this server` : all.join(', ');
  return `TXT ${seen.txt ? 'found' : 'not found'}; points to ${where}`;
}

/**
 * Check one address now and store what was seen. Returns the record after the check, or null when
 * the address does not exist. Never throws on a DNS failure.
 */
export async function checkDomain(ctx: DomainCtx, domain: string): Promise<AppDomainRecord | null> {
  const before = await readDomain(ctx, domain);
  if (!before) return null;
  const seen = await checkDns(ctx.config, domain, before.token);
  const now = new Date();
  const at = now.toISOString();
  const told: Array<'app_domain_dns_ok' | 'app_domain_failing'> = [];
  const after = await updateDomain(ctx, domain, cur => {
    told.length = 0;
    // The row was removed and added again, or the name moved, while DNS was asked: the answer is not this row's.
    if (cur.token !== before.token || cur.addedAt !== before.addedAt) return UNCHANGED;
    let next: AppDomainRecord = { ...cur, nextCheckAt: nextCheckAt(cur, now) };
    if (seen.error) {
      // The last good answer stays; only the failure is noted.
      const failures = (cur.dns?.failures ?? 0) + 1;
      return { ...next, nextCheckAt: nextCheckAt(cur, now, failures), dns: { ...(cur.dns ?? seen), checkedAt: seen.checkedAt, error: seen.error, failures } };
    }
    next = { ...next, dns: seen };
    const certOk = cur.cert.status === 'issued' && (!cur.cert.expiresAt || cur.cert.expiresAt > at);
    if (!cur.verifiedAt && seen.txt && seen.pointsHere) {
      next = withEvent({ ...next, verifiedAt: at }, { at, kind: 'dns_ok', by: 'node' });
      told.push('app_domain_dns_ok');
    }
    if (cur.verifiedAt && seen.pointsHere && cur.failingSince) {
      next = withEvent(cleared(next, false), { at, kind: 'dns_ok', by: 'node', note: 'points here again' });
    }
    if (cur.verifiedAt && !seen.pointsHere && certOk && !cur.failingSince) {
      next = withEvent({ ...next, failingSince: at }, { at, kind: 'dns_lost', by: 'node', note: seenText(seen) });
      told.push('app_domain_failing');
    }
    if (next.verifiedAt && stateOf(next, at) === 'waiting_dns') return { ...next, lostSince: cur.lostSince ?? at };
    if (next.lostSince) { next = { ...next }; delete next.lostSince; }
    return next;
  });
  if (!after) return null;
  for (const type of told) {
    await tellOwner(ctx, after, type, { seen: seenText(seen) }).catch(err => {
      logger.warn('app-domains: the owner was not told', { domain, type, error: String(err) });
    });
  }
  logger.info('app-domains: checked', { domain, state: stateOf(after, at), txt: seen.txt, pointsHere: seen.pointsHere, error: seen.error });
  return after;
}
