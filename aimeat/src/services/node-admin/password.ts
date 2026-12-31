/**
 * @file src/services/node-admin/password.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one check of the node's admin password (AIMEAT_ADMIN_PASSWORD, or the one the node
 *   generated at boot), for every route that takes it: the admin setup pages (routes/admin.ts
 *   /v1/admin/setup/auth, /register, /token), POST /v1/admin/seed-examples, and the fleet service's
 *   operator routes (routes/build-with-you.ts).
 *
 *   WHY ONE. Until 2026-11-04 the password was compared in three places with three limits: the setup
 *   pages at 5 requests a minute, the build-with-you routes with a miss counter of their own, and
 *   seed-examples with only the node's global limit, so a guesser had hundreds of tries a second there
 *   and the doors' budgets added up (codebase analysis 2026-11-03, item A5 of duplication-drift, A12
 *   of the fix list). Now every door compares here and counts its wrong passwords in one count per
 *   address: security.admin_auth_rate_limit_max wrong passwords in security.admin_auth_rate_limit_window_ms
 *   (5 a minute by default). While an address is over the count, every password from it is refused,
 *   the right one too, so a guess gains nothing from the window. A right password is not counted, so
 *   the fleet service reads a place as often as it needs.
 *
 *   ACROSS PROCESSES. The routes ask checkAdminPasswordOnNode, which keeps the count in the node's
 *   storage (services/ephemeral-claims.ts), so N processes allow the count once, not N times. The
 *   synchronous checkAdminPassword gives the same answers from this process's memory.
 * @structure AdminPasswordCheck · checkAdminPassword(config, address, input) ·
 *   checkAdminPasswordOnNode(config, address, input) · adminPasswordLimitedMessage(check) ·
 *   resetAdminPasswordMisses()
 * @usage
 *   const pw = await checkAdminPasswordOnNode(config, req.ip ?? '', req.headers['x-admin-password']);
 *   if (pw.kind === 'limited') { res.setHeader('Retry-After', String(pw.retryAfterSec)); ... 429 }
 *   if (pw.kind !== 'ok') { ... 401 }
 * @version-history
 *   v1.2.4 — 2026-12-31 — The two are compared as bytes of the length of the configured password, without
 *     a digest of either (code scanning #2000).
 *   v1.2.3 — 2026-12-30 — The password is compared in its composed Unicode form (security review portion 98).
 *   v1.2.2 — 2026-12-30 — A password of another length gets the same constant-time compare: the two
 *     are compared as digests of one length.
 *   v1.2.1 — 2026-12-23 — The count is kept under ipRateKey, one count per IPv6 network (security
 *     review portion 45, F-0d0348377e).
 *   v1.2.0 — 2026-11-08 — checkAdminPasswordOnNode reserves the count before it compares, so wrong
 *     passwords sent together are compared only up to the count (secaudit2026nov08 round 14).
 *   v1.1.0 — 2026-11-04 — checkAdminPasswordOnNode: the count in the node's storage, and the routes ask
 *     it (codebase analysis 2026-11-03, HA stage 2).
 *   v1.0.0 — 2026-11-04 — Initial: the three compares and two counters moved here (codebase analysis
 *     2026-11-03, item A12).
 */
import { timingSafeEqual } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { getStats } from '../stats.js';
import { getPromMetrics } from '../telemetry/prometheus.js';
import { windowCounter } from '../ephemeral-claims.js';
import { ipRateKey } from '../../middleware/rate-limit.js';
import type { EphemeralCount } from '../../storage/repositories/ephemeral-claim.repository.js';

/** What one check answers. `missing`: no password was sent, which is not counted as a guess. */
export type AdminPasswordCheck =
  | { kind: 'ok' }
  | { kind: 'missing' }
  | { kind: 'wrong' }
  | { kind: 'limited'; retryAfterSec: number; max: number; windowSec: number };

/**
 * Wrong passwords per address, in the current window: a window counter (services/ephemeral-claims.ts)
 * that every process of the node shares through checkAdminPasswordOnNode. The synchronous
 * checkAdminPassword counts in this process's memory only. The key is ipRateKey, as in the request
 * limiters: the whole network (/64) for an IPv6 address, because one customer holds all of it.
 */
const misses = windowCounter('admin-password-miss');

type AdminPasswordConfig = Pick<AimeatConfig, 'adminPassword' | 'adminAuthRateLimitMax' | 'adminAuthRateLimitWindowMs'>;

/**
 * The compare takes the same time whether or not the two have one length: the input is written into a
 * buffer of the length of the configured password, cut or filled with zeros, and the lengths count only
 * after the compare has run. Both are read in their composed Unicode form, which a keyboard and a
 * settings file need not share.
 */
function matches(input: string, expected: string): boolean {
  const want = Buffer.from(expected.normalize('NFC'));
  const given = Buffer.from(input.normalize('NFC'));
  const sameSize = Buffer.alloc(want.length);
  given.copy(sameSize);
  const equal = timingSafeEqual(sameSize, want);
  return equal && given.length === want.length;
}

/** The answer before a wrong password is counted: missing, limited, ok, or null for a wrong one. */
function decide(config: AdminPasswordConfig, input: unknown, seen: EphemeralCount | null, now: number): AdminPasswordCheck | null {
  if (typeof input !== 'string' || !input) return { kind: 'missing' };
  const max = config.adminAuthRateLimitMax;
  if (seen && seen.expiresAt > now && seen.count >= max) {
    getStats()?.increment('rate_limit_hits_total');
    getPromMetrics()?.rateLimitHitsTotal.inc();
    return { kind: 'limited', retryAfterSec: Math.ceil((seen.expiresAt - now) / 1000), max, windowSec: Math.round(config.adminAuthRateLimitWindowMs / 1000) };
  }
  if (config.adminPassword && matches(input, config.adminPassword)) return { kind: 'ok' };
  return null;
}

/**
 * How a wrong password is counted: a window that ended at or before now starts again at 1 and ends
 * windowMs from now; otherwise the count rises and the window keeps its end.
 */
const missCount = (config: AdminPasswordConfig, now: number) => ({ now, windowMs: config.adminAuthRateLimitWindowMs, staleBefore: now + 1 });

/**
 * Check `input` against the node's admin password, counting a wrong one against `address` in this
 * process only. Only a non-empty password is a guess: a request that sends none is `missing` and
 * counts nothing. The routes ask checkAdminPasswordOnNode.
 */
export function checkAdminPassword(config: AdminPasswordConfig, address: string, input: unknown): AdminPasswordCheck {
  const now = Date.now();
  const key = ipRateKey(address);
  const answer = decide(config, input, typeof input === 'string' && input ? misses.here.read(key) : null, now);
  if (answer) return answer;
  misses.here.bump(key, missCount(config, now));
  return { kind: 'wrong' };
}

/** checkAdminPassword counted across every process of the node: the same count, limit and answers. */
export async function checkAdminPasswordOnNode(config: AdminPasswordConfig, address: string, input: unknown): Promise<AdminPasswordCheck> {
  if (typeof input !== 'string' || !input) return { kind: 'missing' };
  // RESERVE BEFORE THE COMPARE. The count is raised first, in one statement that answers the count
  // after it, and the password is compared only while that count is within the limit. Reading the count
  // and raising it after the compare let every request sent together read the same count, so a burst
  // was compared in full (secaudit2026nov08 round 14). A right password takes its count back, so the
  // count stays the number of wrong passwords, as before. A request that finds the count full takes
  // its count back too and tries again after a short wait: a right password sent together with others
  // finds their counts taken back by then, and a wrong one keeps its count, so the limit holds.
  const key = ipRateKey(address);
  for (let attempt = 0; ; attempt++) {
    const now = Date.now();
    const reserved = await misses.bump(key, missCount(config, now));
    if (reserved.count <= config.adminAuthRateLimitMax) {
      const answer = decide(config, input, null, now);
      if (!answer) return { kind: 'wrong' };
      await misses.release(key, now);
      return answer;
    }
    await misses.release(key, now);
    if (attempt >= FULL_COUNT_RETRIES) {
      return decide(config, input, { count: reserved.count - 1, expiresAt: reserved.expiresAt }, now) ?? { kind: 'wrong' };
    }
    await new Promise(r => setTimeout(r, 20 * (attempt + 1)));
  }
}

/** How often a request that found the count full tries again (20, 40, 60, 80 ms apart) before it is refused. */
const FULL_COUNT_RETRIES = 4;

/** The refusal sentence for an address over the count: the rule, why, and what to do now. */
export function adminPasswordLimitedMessage(check: { retryAfterSec: number; max: number; windowSec: number }): string {
  return `Too many wrong admin passwords came from this address: the node accepts ${check.max} wrong ones in ${check.windowSec} seconds, `
    + `and until that window ends it refuses every admin password from here, the right one too. Try again in ${check.retryAfterSec} seconds. `
    + 'The operator sets the count in Admin, Config ("Admin auth rate limit (max per window)").';
}

/** Forget every count this process holds. For a test that needs a clean start. */
export function resetAdminPasswordMisses(): void {
  misses.here.clearAll();
}
