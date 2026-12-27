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
 *   ASKING TO DELETE only a certificate this task got. The server's certbot may hold certificates of
 *   other sites, so a name reaches `remove` only when its record said that the task reported a
 *   certificate for it (store.ts retire), and a report is applied only where the node had asked for it.
 *
 *   HEALTH. Each report is the task's run. No run for TASK_LATE_HOURS while there are addresses turns
 *   the admin page's task line red and opens one incident on the Security page (sweep.ts).
 * @structure taskTokenOk · taskWork · taskReport · taskHealth · readTaskRun · noteTaskIncident
 * @usage if (!taskTokenOk(config, req.get('authorization'))) return 404; res.json(await taskWork(ctx));
 * @version-history
 *   v1.1.1 — 2026-12-22 — An address removed while a report is applied leaves its certificate on the removal
 *     list, just before the write and just after it (change-prover, portion 30).
 *   v1.1.0 — 2026-12-22 — A name goes to `remove` only with a certificate this task got; a report is applied
 *     only where it was asked for; one run's work fits one report (security review portion 30, F-a7bee05be2).
 *   v1.0.1 — 2026-12-03 — The Authorization pattern is linear in the header's length (CodeQL alert 1847).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { timingSafeEqual, createHash } from 'node:crypto';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { logger } from '../../utils/logger.js';
import { listAllDomains, readDomain, updateDomain, readRetired, forgetRetired, retireIssued, type DomainCtx } from '../app-domains-record/store.js';
import { stateOf, isServed, withEvent, hasCertificate, TASK_LATE_HOURS, type AppDomainRecord } from '../app-domains-record/contract.js';
import { tellOwner, tellOperators } from './internal/notify.js';
import { changed } from './service.js';
import { emitChange } from '../event-bus.js';

/** The most results one report holds (routes/apps/app-domains.ts ReportSchema), so the most names one run's work names. */
const REPORT_MAX = 5000;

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
  const issue = all.filter(r => stateOf(r, now) === 'waiting_certificate' && (!r.cert.nextTryAt || r.cert.nextTryAt <= now)).map(r => r.domain).slice(0, 1000);
  // A retired name whose new row is proven keeps its certificate: the task is asked for it anyway. One
  // that somebody only named again does not, so the certificate never outlives its address for a claim.
  const inUse = new Set(all.filter(r => !!r.verifiedAt || hasCertificate(r)).map(r => r.domain));
  const remove = (await readRetired(ctx)).filter(d => !inUse.has(d)).slice(0, 1000);
  // Every name that holds a certificate the node knows of: the task reads its end date, so a renewal
  // certbot made by itself shows on the pages. The ones that end first come first, and one run's report
  // holds at most REPORT_MAX results.
  const keep = all.filter(r => r.cert.status === 'issued')
    .sort((a, b) => (a.cert.expiresAt ?? '').localeCompare(b.cert.expiresAt ?? '')).map(r => r.domain).slice(0, REPORT_MAX - issue.length - remove.length);
  await updateTaskRun(ctx, cur => ((cur.asked ?? []).join() === issue.join() ? UNCHANGED : { ...cur, asked: issue }));
  return { issue, keep, remove, at: now };
}

export interface TaskResult { domain: string; outcome: 'issued' | 'failed' | 'present' | 'absent' | 'removed'; expires_at?: string; error?: string }

/** `asked`: the names the last work asked a certificate for. */
interface TaskRun { spec: 'aimeat.app-domains-task/v1'; lastRunAt?: string; last?: Record<string, number>; incidentFor?: string; asked?: string[] }
const parseRun = (v: unknown): TaskRun => {
  const r = v as TaskRun | null | undefined;
  return r && r.spec === 'aimeat.app-domains-task/v1' ? r : { spec: 'aimeat.app-domains-task/v1' };
};

async function updateTaskRun(ctx: DomainCtx, mutate: (cur: TaskRun) => TaskRun | typeof UNCHANGED): Promise<void> {
  await updateRecord<TaskRun>(ctx.storage, systemOwner(ctx.config.nodeId), TASK_KEY, parseRun, mutate, { tag: 'app-domains' });
}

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

/**
 * Whether the node would have asked for this result: a certificate for a name whose owner proved it, an
 * end date or an absence for a certificate the node knows of. What a report says beyond that is not
 * written, so no report makes an unproven name served or names a certificate the task did not get.
 */
function asked(outcome: TaskResult['outcome'], r: AppDomainRecord): boolean {
  if (outcome === 'issued' || outcome === 'failed') return !!r.verifiedAt;
  return (outcome === 'present' || outcome === 'absent') && r.cert.status === 'issued';
}

/** Apply one run's report. Results the node did not ask for are not applied. Answers how many of each outcome were applied. */
export async function taskReport(ctx: DomainCtx, results: TaskResult[]): Promise<Record<string, number>> {
  const counts: Record<string, number> = { issued: 0, failed: 0, present: 0, absent: 0, removed: 0 };
  const now = new Date();
  const at = now.toISOString();
  const retired = new Set(await readRetired(ctx));
  const wanted = new Set((await readTaskRun(ctx)).asked ?? []);
  /**
   * Names whose certificate the task deleted: they leave the removal list. A name with a new certificate
   * stays on it: the work leaves a name in use out (taskWork), and taking it off here could drop the
   * entry a removal of the address wrote a moment ago.
   */
  const deleted: string[] = [];
  /** Names it got a certificate for that no proven address stands behind: removed or gone while certbot ran or this report was applied. */
  const unclaimed: string[] = [];
  for (const res of results.slice(0, REPORT_MAX)) {
    if (!res || typeof res.domain !== 'string') continue;
    if (res.outcome === 'removed') { if (retired.has(res.domain)) { deleted.push(res.domain); counts.removed++; } continue; }
    const expires = res.expires_at && Number.isFinite(Date.parse(res.expires_at)) ? new Date(res.expires_at).toISOString() : undefined;
    const before = await readDomain(ctx, res.domain);
    const wasServed = !!before && isServed(stateOf(before, at));
    let applied = false;
    const after = await updateDomain(ctx, res.domain, cur => {
      applied = asked(res.outcome, cur);
      if (!applied) return UNCHANGED;
      switch (res.outcome) {
        case 'issued':
          return withEvent({ ...cur, cert: { status: 'issued', issuedAt: at, ...(expires ? { expiresAt: expires } : {}), attempts: 0, reportedAt: at } }, { at, kind: 'certificate', by: 'node', ...(expires ? { note: `valid until ${expires.slice(0, 10)}` } : {}) });
        case 'failed': {
          const attempts = cur.cert.attempts + 1;
          return withEvent({ ...cur, cert: { ...cur.cert, status: cur.cert.status === 'issued' ? 'issued' : 'failed', attempts, lastError: cleanError(res.error), nextTryAt: new Date(now.getTime() + backoff(attempts)).toISOString(), reportedAt: at } }, { at, kind: 'certificate_failed', by: 'node', note: cleanError(res.error) });
        }
        case 'present':
          if (cur.cert.expiresAt === expires) return UNCHANGED;
          return { ...cur, cert: { ...cur.cert, ...(expires ? { expiresAt: expires } : {}), reportedAt: at } };
        case 'absent':
          // The server holds no certificate for a name the node thought had one: ask for it again.
          return withEvent({ ...cur, cert: { status: 'none', attempts: 0, reportedAt: at } }, { at, kind: 'certificate_missing', by: 'node' });
        default:
          return UNCHANGED;
      }
    });
    if (!after || !applied) {
      if (res.outcome === 'issued' && wanted.has(res.domain)) unclaimed.push(res.domain);
      continue;
    }
    counts[res.outcome] = (counts[res.outcome] ?? 0) + 1;
    await afterReport(ctx, after, wasServed, res, at);
  }
  if (deleted.length) await forgetRetired(ctx, deleted);
  // The certificate goes at the next run, unless the name is in use by then.
  if (unclaimed.length) await retireIssued(ctx, unclaimed);
  await updateTaskRun(ctx, cur => ({ ...cur, lastRunAt: at, last: counts }));
  // A certificate issued or gone changes which addresses are answered.
  if (counts.issued || counts.present || counts.absent || unclaimed.length) await changed(ctx);
  else emitChange('app-domains');
  return counts;
}

async function afterReport(ctx: DomainCtx, after: AppDomainRecord, wasServed: boolean, res: TaskResult, at: string): Promise<void> {
  try {
    if (!wasServed && isServed(stateOf(after, at))) {
      // Removed since: nothing is live, and nobody is told so.
      const still = await updateDomain(ctx, after.domain, cur => (isServed(stateOf(cur, at)) ? withEvent(cur, { at, kind: 'live', by: 'node' }) : UNCHANGED));
      if (still && isServed(stateOf(still, at))) await tellOwner(ctx, still, 'app_domain_live');
    }
    // The operators hear of the first failure and every fifth after it, not of each retry.
    if (res.outcome === 'failed' && (after.cert.attempts === 1 || after.cert.attempts % 5 === 0)) {
      await tellOperators(ctx, 'app_domain_certificate_failed', after, { error: cleanError(res.error).slice(0, 200) });
    }
  } catch (err) {
    logger.warn('app-domains: a report was applied but not announced', { domain: after.domain, error: String(err) });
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
  await updateTaskRun(ctx, cur => {
    isNew = cur.incidentFor !== lastRunAt;
    if (!isNew) return UNCHANGED;
    return { ...cur, incidentFor: lastRunAt };
  });
  return isNew;
}
