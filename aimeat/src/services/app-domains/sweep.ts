/**
 * @file src/services/app-domains/sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The round the node makes over apps' own addresses every ten minutes (core job
 *   `app-domains-sweep`, services/core-jobs/job-seeding.ts): the DNS checks that are due, and the lifecycle
 *   decided 2026-11-15.
 *   - A failing address (its DNS stopped pointing here) is suspended FAIL_SUSPEND_DAYS after it started
 *     failing and removed FAIL_REMOVE_DAYS after; its owner is told each time.
 *   - An address whose DNS was never right is removed UNVERIFIED_REMOVE_DAYS after it was added.
 *   - An address past the end date an operator approved it to ends (its owner is told once) and is
 *     removed FAIL_REMOVE_DAYS later; a declined one FAIL_REMOVE_DAYS after the decision.
 *   - One that was verified and is not served (its DNS was lost before it had a certificate, or its
 *     certificate ran out since) is removed FAIL_REMOVE_DAYS after its DNS was lost.
 *   - The server's certificate task silent for TASK_LATE_HOURS opens one incident on the Security page.
 *   The lifecycle runs first and asks no DNS; then the checks that are due, the longest waiting first,
 *   CHECKS_AT_ONCE at a time.
 * @structure sweepAppDomains · removalReason · lifecycle · checkOne
 * @usage const out = await sweepAppDomains({ storage, config });
 * @version-history
 *   v1.1.0 — 2026-12-22 — Every write asks the current record again; a verified address that lost its DNS is
 *     removed; the node's removal promotes the next primary and writes the audit line; checks run side by
 *     side (security review portion 30, F-07530c3f46, F-66ab7bc7e5, F-faa06e4c06, coherence C3).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { logger } from '../../utils/logger.js';
import { recordSecurityIncident, securityOwner } from '../security-incident.js';
import { listAllDomains, updateDomain, UNCHANGED, type DomainCtx } from '../app-domains-record/store.js';
import { refreshAppDomains } from '../app-domains-record/registry.js';
import { checkDomain } from './internal/check.js';
import { tellOwner } from './internal/notify.js';
import { taskHealth, noteTaskIncident } from './cert-task.js';
import { changed, removeAddress } from './service.js';
import {
  stateOf, withEvent, cleared, FAIL_SUSPEND_DAYS, FAIL_REMOVE_DAYS, UNVERIFIED_REMOVE_DAYS, type AppDomainRecord,
} from '../app-domains-record/contract.js';

const DAY = 86_400_000;
const after = (iso: string | undefined, days: number, now: number) => !!iso && Date.parse(iso) + days * DAY <= now;

/** Checks that run at the same time, so one owner's slow name servers do not hold the others up. */
const CHECKS_AT_ONCE = 10;
/** No check starts later than this into a round; what is left is the first of the next one. */
const CHECKS_FOR_MS = 5 * 60_000;

/** Why the node removes this address now, or null when it stays. Asked again of the current record at the removal. */
function removalReason(r: AppDomainRecord, at: string, now: number): string | null {
  const gone = `Its DNS has not pointed to this server for ${FAIL_REMOVE_DAYS} days.`;
  switch (stateOf(r, at)) {
    case 'failing': return after(r.failingSince, FAIL_REMOVE_DAYS, now) ? gone : null;
    case 'suspended': return r.suspended?.by === 'node' && after(r.failingSince, FAIL_REMOVE_DAYS, now) ? gone : null;
    case 'waiting_dns':
      if (!r.verifiedAt) return after(r.addedAt, UNVERIFIED_REMOVE_DAYS, now) ? `Its DNS records were not found in ${UNVERIFIED_REMOVE_DAYS} days.` : null;
      // Verified once, and its DNS was lost before it had a certificate or its certificate ran out since.
      return after(r.failingSince ?? r.lostSince, FAIL_REMOVE_DAYS, now) ? `Its DNS records have not been right for ${FAIL_REMOVE_DAYS} days.` : null;
    case 'ended': return after(r.approval.until, FAIL_REMOVE_DAYS, now) ? 'Its end date passed 30 days ago.' : null;
    case 'declined': return after(r.approval.decidedAt, FAIL_REMOVE_DAYS, now) ? 'It was declined 30 days ago.' : null;
    default: return null;
  }
}

const endNoted = (r: AppDomainRecord) => r.history.some(e => e.kind === 'ended' && e.at >= String(r.approval.until));

/**
 * The lifecycle of one address, without a DNS question. The list was read at the start of the round,
 * so each write asks the current record the same question again and writes nothing when the answer
 * changed since: an operator may have suspended it, the owner may have removed it, and another owner may
 * have added the name. True when the address is still there for a check.
 */
async function lifecycle(ctx: DomainCtx, r: AppDomainRecord, at: string, now: number, out: SweepCounts): Promise<boolean> {
  const reason = removalReason(r, at, now);
  if (reason) {
    const gone = await removeAddress(ctx, r.domain, 'node', cur => cur.addedAt === r.addedAt && cur.owner === r.owner && removalReason(cur, at, now) !== null);
    if (!gone) return false;
    out.removed++;
    await tellOwner(ctx, gone, 'app_domain_removed', { reason });
    logger.info('app-domains: removed by the node', { domain: r.domain, reason });
    return false;
  }
  const state = stateOf(r, at);
  if (state === 'failing' && after(r.failingSince, FAIL_SUSPEND_DAYS, now)) {
    const why = `Its DNS has not pointed to this server for ${FAIL_SUSPEND_DAYS} days. Fix the records; it is removed ${FAIL_REMOVE_DAYS} days after it started failing.`;
    let done = false;
    const next = await updateDomain(ctx, r.domain, cur => {
      done = stateOf(cur, at) === 'failing' && after(cur.failingSince, FAIL_SUSPEND_DAYS, now);
      return done ? withEvent({ ...cur, suspended: { by: 'node', at, reason: why } }, { at, kind: 'suspended', by: 'node', note: why }) : UNCHANGED;
    });
    if (next && done) { out.suspended++; await tellOwner(ctx, next, 'app_domain_suspended', { reason: why }); }
  }
  if (state === 'ended' && !endNoted(r)) {
    let done = false;
    const next = await updateDomain(ctx, r.domain, cur => {
      done = stateOf(cur, at) === 'ended' && !endNoted(cur);
      return done ? withEvent(cur, { at, kind: 'ended', by: 'node' }) : UNCHANGED;
    });
    if (next && done) { out.ended++; await tellOwner(ctx, next, 'app_domain_ended'); }
  }
  return state !== 'ended' && state !== 'declined';
}

/**
 * One due DNS check. A suspended address is checked too, so the owner sees when their fix took; an
 * operator's suspension stays until an operator resumes it, and the node's own lifts when the DNS
 * points here again.
 */
async function checkOne(ctx: DomainCtx, domain: string, out: SweepCounts): Promise<void> {
  const checked = await checkDomain(ctx, domain);
  out.checked++;
  const lifts = (r: AppDomainRecord) => r.suspended?.by === 'node' && !!r.dns?.pointsHere && !r.dns.error;
  if (!checked || !lifts(checked)) return;
  await updateDomain(ctx, domain, cur => (lifts(cur)
    ? withEvent(cleared(cur, true), { at: new Date().toISOString(), kind: 'resumed', by: 'node', note: 'its DNS points here again' }) : UNCHANGED));
}

interface SweepCounts { checked: number; suspended: number; removed: number; ended: number }

export async function sweepAppDomains(ctx: DomainCtx): Promise<SweepCounts> {
  const out: SweepCounts = { checked: 0, suspended: 0, removed: 0, ended: 0 };
  const now = Date.now();
  const at = new Date(now).toISOString();
  const skipped = (domain: string, err: unknown) => logger.warn('app-domains: the sweep skipped one address', { domain, error: String(err) });
  const due: AppDomainRecord[] = [];
  for (const r of await listAllDomains(ctx)) {
    try {
      if (await lifecycle(ctx, r, at, now, out) && r.nextCheckAt <= at) due.push(r);
    } catch (err) { skipped(r.domain, err); }
  }
  // An address past its end date or its certificate's leaves the served list before DNS is asked.
  await refreshAppDomains(ctx);
  due.sort((a, b) => a.nextCheckAt.localeCompare(b.nextCheckAt));
  await Promise.all(Array.from({ length: CHECKS_AT_ONCE }, async () => {
    for (let r = due.shift(); r && Date.now() - now < CHECKS_FOR_MS; r = due.shift()) {
      try { await checkOne(ctx, r.domain, out); } catch (err) { skipped(r.domain, err); }
    }
  }));
  await lateTask(ctx);
  if (out.checked || out.suspended || out.removed || out.ended) await changed(ctx);
  return out;
}

/** One incident per silence of the certificate task. */
async function lateTask(ctx: DomainCtx): Promise<void> {
  const health = await taskHealth(ctx);
  if (!health.late) return;
  const since = health.last_run_at ?? 'never';
  if (!(await noteTaskIncident(ctx, since))) return;
  await recordSecurityIncident(ctx.storage, ctx.config, {
    type: 'app_domains_task_late', code: 'APP_DOMAINS_TASK_LATE', actorGhii: securityOwner(ctx.config.nodeId),
    detail: `The server's certificate task for apps' own domains has not run since ${since}. New domains get no certificate, and an expiring one is not renewed. Check its systemd timer (aimeat-app-domains-certs.timer) and its log.`,
    source: 'app-domains', params: { since },
  }).catch(err => { logger.warn('app-domains: the late-task incident was not recorded', { error: String(err) }); });
}
