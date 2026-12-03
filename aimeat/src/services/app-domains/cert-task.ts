/**
 * @file src/services/app-domains/cert-task.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's side of the server's certificate task (decided 2026-11-15: certbot, which
 *   production already runs). A systemd timer on the server (aimeat/deploy/app-domains-certs.mjs) asks
 *   the node which addresses need a certificate and which certificates to remove, runs certbot with the
 *   HTTP-01 challenge, and reports what happened. The node never runs certbot and never holds a key;
 *   it holds the list and the answers.
 *
 *   ASKING ONLY WHEN IT CAN WORK. An address is on the list only once its DNS points here (and an
 *   operator approved it, where one approves), and after a failure it waits longer each time, up to a
 *   day: Let's Encrypt refuses a name after 5 failed validations in an hour.
 *
 *   HEALTH. Each report is the task's run. No run for TASK_LATE_HOURS while there are addresses turns
 *   the admin page's task line red and opens one incident on the Security page (sweep.ts).
 * @structure taskTokenOk · taskWork · taskReport · taskHealth · readTaskRun · noteTaskIncident
 * @usage if (!taskTokenOk(config, req.get('authorization'))) return 404; res.json(await taskWork(ctx));
 * @version-history
 *   v1.0.1 — 2026-12-03 — The Authorization pattern is linear in the header's length (CodeQL alert 1847).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { timingSafeEqual, createHash } from 'node:crypto';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { logger } from '../../utils/logger.js';
import { listAllDomains, readDomain, updateDomain, readRetired, forgetRetired, type DomainCtx } from './store.js';
import { stateOf, isServed, withEvent, TASK_LATE_HOURS, type AppDomainRecord } from './contract.js';
import { tellOwner, tellOperators } from './notify.js';
import { changed } from './service.js';
import { emitChange } from '../event-bus.js';

const TASK_KEY = 'app-domains.task';
const systemOwner = (nodeId: string) => `system@${nodeId}`;

/** The Authorization header carries the configured token. Constant time; an unset token matches nothing. */
export function taskTokenOk(config: DomainCtx['config'], authorization: string | undefined): boolean {
  const want = config.appDomainsTaskToken;
  if (!want) return false;
  // `\s+` then a character that is not a space: the two parts cannot take the same characters, so the
  // match is linear in the header's length (CodeQL alert 1847: `\s+(.+)` was quadratic).
  const got = /^Bearer\s+(\S[^\r\n]*)$/i.exec(authorization ?? '')?.[1]?.trim() ?? '';
  const a = createHash('sha256').update(want).digest();
  const b = createHash('sha256').update(got).digest();
  return timingSafeEqual(a, b);
}

/** The work for one run: names to get a certificate for, names whose certificate to read, names to remove. */
export async function taskWork(ctx: DomainCtx) {
  const now = new Date().toISOString();
  const all = await listAllDomains(ctx);
  const issue = all.filter(r => stateOf(r, now) === 'waiting_certificate' && (!r.cert.nextTryAt || r.cert.nextTryAt <= now)).map(r => r.domain);
  // Every name that holds a certificate the node knows of: the task reads its end date, so a renewal
  // certbot made by itself shows on the pages.
  const keep = all.filter(r => r.cert.status === 'issued').map(r => r.domain);
  const known = new Set(all.map(r => r.domain));
  const remove = (await readRetired(ctx)).filter(d => !known.has(d));
  return { issue, keep, remove, at: now };
}

export interface TaskResult { domain: string; outcome: 'issued' | 'failed' | 'present' | 'absent' | 'removed'; expires_at?: string; error?: string }

interface TaskRun { spec: 'aimeat.app-domains-task/v1'; lastRunAt?: string; last?: Record<string, number>; incidentFor?: string }
const parseRun = (v: unknown): TaskRun => {
  const r = v as TaskRun | null | undefined;
  return r && r.spec === 'aimeat.app-domains-task/v1' ? r : { spec: 'aimeat.app-domains-task/v1' };
};

export async function readTaskRun(ctx: DomainCtx): Promise<TaskRun> {
  return parseRun((await ctx.storage.getMemory(systemOwner(ctx.config.nodeId), TASK_KEY))?.value);
}

/**
 * A certbot error as the node keeps it: one line, no file system path (the server's paths are nobody's
 * business on a page), at most 300 characters.
 */
export function cleanError(raw: unknown): string {
  return String(raw ?? '').replace(/\s+/g, ' ').replace(/(?:[A-Za-z]:)?[\\/](?:[\w.~-]+[\\/])+[\w.~-]*/g, '…').trim().slice(0, 300) || 'no reason given';
}

const backoff = (attempts: number) => Math.min(15 * 60_000 * 2 ** Math.max(0, attempts - 1), 24 * 3_600_000);

/** Apply one run's report. Unknown names are ignored. Answers how many of each outcome were applied. */
export async function taskReport(ctx: DomainCtx, results: TaskResult[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = { issued: 0, failed: 0, present: 0, absent: 0, removed: 0 };
  const now = new Date();
  const at = now.toISOString();
  const removed: string[] = [];
  for (const res of results.slice(0, 5000)) {
    if (!res || typeof res.domain !== 'string') continue;
    if (res.outcome === 'removed') { removed.push(res.domain); counts.removed++; continue; }
    const expires = res.expires_at && Number.isFinite(Date.parse(res.expires_at)) ? new Date(res.expires_at).toISOString() : undefined;
    const before = await readDomain(ctx, res.domain);
    if (!before) continue;
    const wasServed = isServed(stateOf(before, at));
    const after = await updateDomain(ctx, res.domain, cur => {
      switch (res.outcome) {
        case 'issued':
          return withEvent({ ...cur, cert: { status: 'issued', issuedAt: at, ...(expires ? { expiresAt: expires } : {}), attempts: 0, reportedAt: at } }, { at, kind: 'certificate', by: 'node', ...(expires ? { note: `valid until ${expires.slice(0, 10)}` } : {}) });
        case 'failed': {
          const attempts = cur.cert.attempts + 1;
          return withEvent({ ...cur, cert: { ...cur.cert, status: cur.cert.status === 'issued' ? 'issued' : 'failed', attempts, lastError: cleanError(res.error), nextTryAt: new Date(now.getTime() + backoff(attempts)).toISOString(), reportedAt: at } }, { at, kind: 'certificate_failed', by: 'node', note: cleanError(res.error) });
        }
        case 'present':
          if (cur.cert.status === 'issued' && cur.cert.expiresAt === expires) return UNCHANGED;
          return { ...cur, cert: { ...cur.cert, status: 'issued', ...(expires ? { expiresAt: expires } : {}), reportedAt: at } };
        case 'absent':
          // The server holds no certificate for a name the node thought had one: ask for it again.
          if (cur.cert.status !== 'issued') return UNCHANGED;
          return withEvent({ ...cur, cert: { status: 'none', attempts: 0, reportedAt: at } }, { at, kind: 'certificate_missing', by: 'node' });
        default:
          return UNCHANGED;
      }
    });
    if (!after) continue;
    counts[res.outcome] = (counts[res.outcome] ?? 0) + 1;
    await afterReport(ctx, before, after, wasServed, res, at);
  }
  if (removed.length) await forgetRetired(ctx, removed);
  await updateRecord<TaskRun>(ctx.storage, systemOwner(ctx.config.nodeId), TASK_KEY, parseRun,
    cur => ({ ...cur, lastRunAt: at, last: counts }), { tag: 'app-domains' });
  // A certificate issued or gone changes which addresses are answered.
  if (counts.issued || counts.present || counts.absent) await changed(ctx);
  else emitChange('app-domains');
  return counts;
}

async function afterReport(ctx: DomainCtx, before: AppDomainRecord, after: AppDomainRecord, wasServed: boolean, res: TaskResult, at: string): Promise<void> {
  try {
    if (!wasServed && isServed(stateOf(after, at))) {
      await updateDomain(ctx, after.domain, cur => withEvent(cur, { at, kind: 'live', by: 'node' }));
      await tellOwner(ctx, after, 'app_domain_live');
    }
    // The operators hear of the first failure and every fifth after it, not of each retry.
    if (res.outcome === 'failed' && (after.cert.attempts === 1 || after.cert.attempts % 5 === 0)) {
      await tellOperators(ctx, 'app_domain_certificate_failed', after, { error: cleanError(res.error).slice(0, 200) });
    }
  } catch (err) {
    logger.warn('app-domains: a report was applied but not announced', { domain: before.domain, error: String(err) });
  }
}

/** The task's health for the admin page. Late: a token is set, there are addresses, and no run for TASK_LATE_HOURS. */
export async function taskHealth(ctx: DomainCtx) {
  const run = await readTaskRun(ctx);
  const configured = !!ctx.config.appDomainsTaskToken;
  const any = (await ctx.storage.listAppDomains({ limit: 1 })).length > 0;
  const lastMs = run.lastRunAt ? Date.parse(run.lastRunAt) : 0;
  const late = configured && any && Date.now() - lastMs > TASK_LATE_HOURS * 3_600_000;
  return { configured, last_run_at: run.lastRunAt ?? null, last: run.last ?? null, late, late_after_hours: TASK_LATE_HOURS };
}

/** Remember which late run an incident was opened for, so one silence opens one incident. True when this is new. */
export async function noteTaskIncident(ctx: DomainCtx, lastRunAt: string): Promise<boolean> {
  let isNew = false;
  await updateRecord<TaskRun>(ctx.storage, systemOwner(ctx.config.nodeId), TASK_KEY, parseRun, cur => {
    if (cur.incidentFor === lastRunAt) return UNCHANGED;
    isNew = true;
    return { ...cur, incidentFor: lastRunAt };
  }, { tag: 'app-domains' });
  return isNew;
}
