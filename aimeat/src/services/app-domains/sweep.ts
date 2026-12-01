/**
 * @file src/services/app-domains/sweep.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The round the node makes over apps' own addresses every ten minutes (core job
 *   `app-domains-sweep`, services/job-seeding.ts): the DNS checks that are due, and the lifecycle
 *   decided 2026-11-15.
 *   - A failing address (its DNS stopped pointing here) is suspended FAIL_SUSPEND_DAYS after it started
 *     failing and removed FAIL_REMOVE_DAYS after; its owner is told each time.
 *   - An address whose DNS was never right is removed UNVERIFIED_REMOVE_DAYS after it was added.
 *   - An address past the end date an operator approved it to ends (its owner is told once) and is
 *     removed FAIL_REMOVE_DAYS later; a declined one FAIL_REMOVE_DAYS after the decision.
 *   - The server's certificate task silent for TASK_LATE_HOURS opens one incident on the Security page.
 * @structure sweepAppDomains
 * @usage const out = await sweepAppDomains({ storage, config });
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { logger } from '../../utils/logger.js';
import { recordSecurityIncident, securityOwner } from '../security-incident.js';
import { listAllDomains, updateDomain, retire, type DomainCtx } from './store.js';
import { refreshAppDomains } from './registry.js';
import { checkDomain } from './check.js';
import { tellOwner } from './notify.js';
import { taskHealth, noteTaskIncident } from './cert-task.js';
import { changed } from './service.js';
import {
  stateOf, withEvent, cleared, FAIL_SUSPEND_DAYS, FAIL_REMOVE_DAYS, UNVERIFIED_REMOVE_DAYS, type AppDomainRecord,
} from './contract.js';

const DAY = 86_400_000;
const after = (iso: string | undefined, days: number, now: number) => !!iso && Date.parse(iso) + days * DAY <= now;

async function removeByNode(ctx: DomainCtx, r: AppDomainRecord, reason: string): Promise<void> {
  await ctx.storage.deleteAppDomain(r.domain);
  await retire(ctx, [r.domain]);
  await tellOwner(ctx, r, 'app_domain_removed', { reason });
  logger.info('app-domains: removed by the node', { domain: r.domain, reason });
}

export async function sweepAppDomains(ctx: DomainCtx): Promise<{ checked: number; suspended: number; removed: number; ended: number }> {
  const out = { checked: 0, suspended: 0, removed: 0, ended: 0 };
  const now = Date.now();
  const at = new Date(now).toISOString();
  for (const r of await listAllDomains(ctx)) {
    try {
      const state = stateOf(r, at);
      if (state === 'failing' && after(r.failingSince, FAIL_REMOVE_DAYS, now)) {
        await removeByNode(ctx, r, `Its DNS has not pointed to this server for ${FAIL_REMOVE_DAYS} days.`); out.removed++; continue;
      }
      if (state === 'suspended' && r.suspended?.by === 'node' && after(r.failingSince, FAIL_REMOVE_DAYS, now)) {
        await removeByNode(ctx, r, `Its DNS has not pointed to this server for ${FAIL_REMOVE_DAYS} days.`); out.removed++; continue;
      }
      if (state === 'failing' && after(r.failingSince, FAIL_SUSPEND_DAYS, now)) {
        const reason = `Its DNS has not pointed to this server for ${FAIL_SUSPEND_DAYS} days. Fix the records; it is removed ${FAIL_REMOVE_DAYS} days after it started failing.`;
        const next = await updateDomain(ctx, r.domain, cur => withEvent({ ...cur, suspended: { by: 'node', at, reason } }, { at, kind: 'suspended', by: 'node', note: reason }));
        if (next) await tellOwner(ctx, next, 'app_domain_suspended', { reason });
        out.suspended++;
      }
      if (state === 'waiting_dns' && !r.verifiedAt && after(r.addedAt, UNVERIFIED_REMOVE_DAYS, now)) {
        await removeByNode(ctx, r, `Its DNS records were not found in ${UNVERIFIED_REMOVE_DAYS} days.`); out.removed++; continue;
      }
      if (state === 'ended') {
        if (after(r.approval.until, FAIL_REMOVE_DAYS, now)) { await removeByNode(ctx, r, 'Its end date passed 30 days ago.'); out.removed++; continue; }
        if (!r.history.some(e => e.kind === 'ended' && e.at >= String(r.approval.until))) {
          const next = await updateDomain(ctx, r.domain, cur => withEvent(cur, { at, kind: 'ended', by: 'node' }));
          if (next) await tellOwner(ctx, next, 'app_domain_ended');
          out.ended++;
        }
        continue;
      }
      if (state === 'declined') {
        if (after(r.approval.decidedAt, FAIL_REMOVE_DAYS, now)) { await removeByNode(ctx, r, 'It was declined 30 days ago.'); out.removed++; }
        continue;
      }
      // A suspended address is checked too, so the owner sees when their fix took; an operator's
      // suspension stays until an operator resumes it.
      if (r.nextCheckAt <= at) {
        const checked = await checkDomain(ctx, r.domain);
        out.checked++;
        // A node suspension lifts when the DNS points here again.
        if (checked?.suspended?.by === 'node' && checked.dns?.pointsHere && !checked.dns.error) {
          await updateDomain(ctx, r.domain, cur => withEvent(cleared(cur, true), { at, kind: 'resumed', by: 'node', note: 'its DNS points here again' }));
        }
      }
    } catch (err) {
      logger.warn('app-domains: the sweep skipped one address', { domain: r.domain, error: String(err) });
    }
  }
  await lateTask(ctx);
  if (out.checked || out.suspended || out.removed || out.ended) await changed(ctx);
  else await refreshAppDomains(ctx); // a certificate past its end date takes an address off the served list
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
    detail: `The server's certificate task for apps' own addresses has not run since ${since}. New addresses get no certificate, and an expiring one is not renewed. Check its systemd timer (aimeat-app-domains-certs.timer) and its log.`,
    source: 'app-domains', params: { since },
  }).catch(err => { logger.warn('app-domains: the late-task incident was not recorded', { error: String(err) }); });
}
