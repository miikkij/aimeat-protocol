/**
 * @file src/services/app-domains/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner gives their app addresses of its own (wish-appille-oma-domain-fqdn, brief
 *   doc-mwh5tj0322hx). ONE IMPLEMENTATION: the REST routes (routes/apps/app-domains.ts) and the MCP tools
 *   (mcp/app-domains.ts) call these functions, so a chat and a screen read and change one record the
 *   same way. The operator's side is operator.ts.
 *
 *   ADD. The owner gives a domain they hold. The node refuses one of its own names, a name another
 *   app has, and one past the node's limits. It shows the two DNS records and checks them at once.
 *   On a node where an operator approves (policy.ts), the owner gives a reason and may give an end
 *   date, and the operators are asked; elsewhere they are told. The app's first address is its
 *   primary. Adding a declined or ended address of the same app again asks again. A name another
 *   account's app has goes to the account that proves it with the TXT record (claim.ts), and a name an
 *   operator suspended comes back suspended (suspensions.ts).
 *
 *   SET. Which address is primary, and what the app's other addresses do: redirect to the primary
 *   (one origin, one sign-in, one browser storage; recommended) or each serve the app as its own site.
 *
 *   REMOVE. The row goes, a certificate the server's task got goes to its removal list (store.ts retire),
 *   and the oldest address left becomes primary when the primary one went.
 * @structure DomainActor · DomainResult · addDomain · setDomains · ownDomain · removeAddress · removeDomain ·
 *   checkOwnDomain · changed (re-exported from remove-all.ts)
 * @usage const r = await addDomain(ctx, actor, { filename: 'calendar.html', domain: 'calendar.example.com' });
 * @version-history
 *   2026-12-25 — addDomain reads the account first and hands it to insertDomain: an address added while the
 *     account was erased is not stored (security review portion 60).
 *   v1.1.0 — 2026-12-22 — An account that proves a name gets it; an operator's suspension stands when the name
 *     comes back; the limits are counted with the insert; one removal for the owner, the operator and the
 *     node; a check and a removal ask the app that was named (security review portion 30, F-039001aab5,
 *     F-7f76245d60, F-b9b1be5f52, F-14ae24c5f0, F-a7bee05be2, coherence C3 and C5).
 *   v1.0.1 — 2026-12-02 — changed, removeDomainsOfApp and removeDomainsOfOwner moved to remove-all.ts:
 *     the delete sweep imported them from here, and this file's audit import led back to the sweep.
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { recordAppAudit } from '../app-audit/audit.js';
import { ensureAppSubdomain } from '../subdomain/names.js';
import { accountsNow } from '../account/late-write.js';
import { logger } from '../../utils/logger.js';
import { changed } from './remove-all.js';
import { normalizeDomain } from './names.js';
import { domainsMode, attachUnder, readiness } from './internal/policy.js';
import { readDomain, recordOf, listDomainsOfApp, insertDomain, updateDomain, removeRow, UNCHANGED, type DomainCtx } from '../app-domains-record/store.js';
import { claimToken, holdsNameNow, proofRecord, takenMessage } from './internal/claim.js';
import { keptSuspension, KEPT_BY } from '../app-domains-record/suspensions.js';
import { checkDomain, checkChanged } from './internal/check.js';
import { tellOperators, tellOwner } from './internal/notify.js';
import { APP_DOMAIN_SPEC, withEvent, cleared, suspendedByOperator, type AppDomainRecord, type AppDomainApproval } from '../app-domains-record/contract.js';

/** Who acts: the principal, the account it acts for, and whether that account is an operator's. */
export interface DomainActor {
  principal: string;
  /** The bare account name the principal acts for. */
  owner: string;
  operator: boolean;
}

/** `details.proof`: the TXT record that proves a taken domain is the caller's, for a page to show. */
export type DomainFail = { ok: false; status: number; code: string; message: string; details?: { proof: { name: string; value: string } } };
export type DomainResult<T> = { ok: true; data: T } | DomainFail;

export const fail = (status: number, code: string, message: string): DomainFail => ({ ok: false, status, code, message });

export { changed };

export function audit(ctx: DomainCtx, r: AppDomainRecord, by: string, action: 'domain.added' | 'domain.set' | 'domain.decided' | 'domain.suspended' | 'domain.resumed' | 'domain.removed', detail: Record<string, string | number> = {}): void {
  recordAppAudit(ctx.storage, { ownerGhii: `${r.owner}@${ctx.config.nodeId}`, filename: r.filename, by, action, detail: { domain: r.domain, ...detail } })
    .catch(err => { logger.warn('app-domains: the app audit line was not written', { domain: r.domain, error: String(err) }); });
}

function checkReason(reason: unknown): string | DomainFail {
  const r = typeof reason === 'string' ? reason.trim().replace(/\s+/g, ' ') : '';
  if (r.length < 3) return fail(400, 'REASON_REQUIRED', 'An operator approves own domains on this server. Give the reason: who the domain is for and what they do there.');
  if (r.length > 500) return fail(400, 'INVALID_INPUT', 'The reason is at most 500 characters.');
  return r;
}

/** An end date: absent, or a date after today (YYYY-MM-DD or ISO). Stored as the end of that day, UTC. */
function checkUntil(until: unknown): string | undefined | DomainFail {
  if (until === undefined || until === null || until === '') return undefined;
  const text = String(until).trim();
  const day = /^\d{4}-\d{2}-\d{2}$/.test(text) ? `${text}T23:59:59.999Z` : text;
  const t = Date.parse(day);
  if (!Number.isFinite(t) || t <= Date.now()) return fail(400, 'INVALID_INPUT', 'until is a date after today, such as 2027-01-31.');
  return new Date(t).toISOString();
}

/** The app an owner names, if it can have an address of its own. */
async function ownApp(ctx: DomainCtx, owner: string, filename: string): Promise<DomainFail | null> {
  const app = await ctx.storage.getApp(`${owner}@${ctx.config.nodeId}`, filename);
  if (!app) return fail(404, 'NOT_FOUND', 'App not found');
  if (!/html/i.test(app.mimeType)) return fail(422, 'NOT_A_PAGE', 'Only an HTML app can have an own domain.');
  if (app.operatorHidden) return fail(403, 'APP_HIDDEN', 'An operator has taken this app down, so it cannot have an own domain.');
  return null;
}

export interface AddInput { filename: string; domain: unknown; primary?: unknown; reason?: unknown; until?: unknown }

/** Add an address to the actor's own app, or ask again for a declined or ended one. */
export async function addDomain(ctx: DomainCtx, actor: DomainActor, input: AddInput): Promise<DomainResult<{ domain: AppDomainRecord; outcome: 'added' | 'requested' | 'asked_again' }>> {
  if (domainsMode(ctx.config) === 'off') return fail(403, 'APP_DOMAINS_OFF', 'The operators of this server have switched own domains for apps off.');
  const ready = readiness(ctx.config);
  if (!ready.ready) return fail(503, 'APP_DOMAINS_NOT_SET_UP', `This server is not set up to serve apps on own domains yet (missing: ${ready.missing.join(', ')}). Its operators set it up.`);
  const name = normalizeDomain(ctx.config, input.domain, !!ctx.config.appDomainsDnsFake);
  if (!name.ok) return fail(400, name.code, name.message);
  const accounts = await accountsNow(ctx.storage, `${actor.owner}@${ctx.config.nodeId}`);
  const bad = await ownApp(ctx, actor.owner, input.filename);
  if (bad) return bad;
  // The address stands in for the app's own origin, so the app needs one (services/subdomain/names.ts).
  const label = await ensureAppSubdomain(ctx.storage, ctx.config, actor.owner, input.filename);
  if (!label) return fail(409, 'NO_APP_ADDRESS', 'This app has no address of its own on the app host, which an own domain stands in for. Ask an operator.');

  const under = await attachUnder(ctx, actor.owner, actor.operator);
  let reason: string | undefined;
  if (!under) {
    const r = checkReason(input.reason);
    if (typeof r !== 'string') return r;
    reason = r;
  }
  const until = checkUntil(input.until);
  if (until && typeof until !== 'string') return until;
  const approval: AppDomainApproval = under
    ? { required: false, status: 'not_needed', under }
    : { required: true, status: 'waiting', requestId: randomBytes(6).toString('hex'), reason, ...(until ? { until } : {}) };
  const at = new Date().toISOString();

  const row = await ctx.storage.getAppDomain(name.ascii);
  const existing = row ? recordOf(row) : null;
  const token = await claimToken(ctx, actor.owner, name.ascii, existing && existing.owner !== actor.owner ? existing.token : undefined);
  const taken: DomainFail = { ...fail(409, 'DOMAIN_TAKEN', takenMessage(name.display, name.ascii, token)), details: { proof: proofRecord(name.ascii, token) } };
  if (existing && existing.owner !== actor.owner) {
    // The name goes to the account that proves it (claim.ts); naming it takes nothing from anybody.
    if (!(await holdsNameNow(ctx.config, existing, token))) return taken;
  } else if (existing) {
    if (existing.filename !== input.filename) {
      return fail(409, 'DOMAIN_TAKEN', `${name.display} is already the own domain of another app of yours, ${existing.filename}. Remove it there first.`);
    }
    if (existing.approval.status !== 'declined' && !(existing.approval.until && existing.approval.until <= at)) {
      return fail(409, 'DOMAIN_ALREADY_ADDED', `${name.display} is already an own domain of this app.`);
    }
    // Asked again after a decline or past the end date: a new approval, the rest kept.
    const again = await updateDomain(ctx, name.ascii, cur => withEvent({ ...cur, label, approval }, { at, kind: 'requested', by: actor.principal, ...(reason ? { note: reason } : {}) }));
    if (!again) return fail(404, 'NOT_FOUND', 'Domain not found');
    if (approval.required) await tellOperators(ctx, 'app_domain_requested', again);
    await changed(ctx);
    return { ok: true, data: { domain: again, outcome: 'asked_again' } };
  }

  const ofApp = await listDomainsOfApp(ctx, actor.owner, input.filename);
  const primary = ofApp.length === 0 || input.primary === true;
  // Read after the row: a removal keeps the suspension before its row goes (store.ts removeRow).
  const stopped = (!!existing && suspendedByOperator(existing)) || !!(await keptSuspension(ctx, name.ascii));
  const suspension = stopped ? { by: KEPT_BY, at, reason: 'An operator of this server suspended this domain before it was added here. It is served after an operator resumes it.' } : undefined;
  const record: AppDomainRecord = {
    spec: APP_DOMAIN_SPEC, domain: name.ascii, display: name.display, owner: actor.owner, filename: input.filename,
    label, primary, others: ofApp[0]?.others ?? 'redirect', token,
    addedBy: actor.principal, addedAt: at, approval, dns: null, nextCheckAt: at,
    cert: { status: 'none', attempts: 0 }, ...(suspension ? { suspended: suspension } : {}),
    history: [
      { at, kind: 'added', by: actor.principal, ...(reason ? { note: reason } : {}) },
      ...(suspension ? [{ at, kind: 'suspended', by: suspension.by, note: suspension.reason }] : []),
    ],
  };
  switch (await insertDomain(ctx, record, accounts, existing && row ? row : undefined)) {
    case 'taken': return taken;
    case 'app_full': return fail(409, 'TOO_MANY_DOMAINS', `An app may have ${ctx.config.appDomainsMaxPerApp} own domains on this server.`);
    case 'owner_full': return fail(409, 'TOO_MANY_DOMAINS', `One person may give their apps ${ctx.config.appDomainsMaxPerOwner} own domains on this server.`);
  }
  // An operator lifted the kept suspension between the read of it and the insert: it does not come back.
  if (suspension && !(await keptSuspension(ctx, name.ascii))) {
    await updateDomain(ctx, name.ascii, cur => (cur.addedAt === at && cur.suspended?.by === KEPT_BY
      ? withEvent(cleared(cur, true), { at: new Date().toISOString(), kind: 'resumed', by: KEPT_BY }) : UNCHANGED));
  }
  if (existing) {
    await afterRemoval(ctx, existing, 'node');
    await tellOwner(ctx, existing, 'app_domain_removed', { reason: 'Another account on this server proved with the domain\'s own TXT record that it holds the domain, and yours was no longer there.' });
  }
  if (primary) {
    // One primary, also when several first addresses arrive at once: the asked one, else the oldest.
    const primaries = (await listDomainsOfApp(ctx, actor.owner, input.filename)).filter(d => d.primary);
    const stays = input.primary === true ? record.domain : primaries[0]?.domain;
    for (const other of primaries.filter(d => d.domain !== stays)) {
      await updateDomain(ctx, other.domain, cur => (cur.primary ? withEvent({ ...cur, primary: false }, { at, kind: 'primary', by: actor.principal, note: `primary is now ${stays}` }) : UNCHANGED));
    }
  }
  audit(ctx, record, actor.principal, 'domain.added', { under: under ?? 'request' });
  await tellOperators(ctx, approval.required ? 'app_domain_requested' : 'app_domain_added', record);
  // The records may be in place already (a domain moved from elsewhere): check at once.
  const checked = await checkDomain(ctx, record.domain) ?? record;
  await changed(ctx);
  return { ok: true, data: { domain: checked, outcome: approval.required ? 'requested' : 'added' } };
}

/**
 * The address the caller named. With `filename` (every owner endpoint and tool names the app), it is
 * the address of that app of the actor's own, or not found. Without it, the actor is an operator, who
 * acts on any address.
 */
export async function ownDomain(ctx: DomainCtx, actor: DomainActor, domain: unknown, filename?: string): Promise<DomainResult<AppDomainRecord>> {
  const name = normalizeDomain(ctx.config, domain, true);
  const r = name.ok ? await readDomain(ctx, name.ascii) : null;
  const theirs = !!r && (filename === undefined ? actor.operator : r.owner === actor.owner && r.filename === filename);
  return r && theirs ? { ok: true, data: r } : fail(404, 'NOT_FOUND', 'Domain not found');
}

/** Check an address of the actor's own app now. */
export async function checkOwnDomain(ctx: DomainCtx, actor: DomainActor, input: { filename: string; domain: unknown }): Promise<DomainResult<AppDomainRecord>> {
  const own = await ownDomain(ctx, actor, input.domain, input.filename);
  if (!own.ok) return own;
  const after = await checkDomain(ctx, own.data.domain);
  if (!after) return fail(404, 'NOT_FOUND', 'Domain not found');
  // A check that saw what the last one saw changes no page and no served address.
  if (checkChanged(own.data, after)) await changed(ctx);
  return { ok: true, data: after };
}

export interface SetInput { filename: string; primary?: unknown; others?: unknown }

/** Set the app's primary address, and what its other addresses do. */
export async function setDomains(ctx: DomainCtx, actor: DomainActor, input: SetInput): Promise<DomainResult<AppDomainRecord[]>> {
  const ofApp = await listDomainsOfApp(ctx, actor.owner, input.filename);
  if (ofApp.length === 0) return fail(404, 'NOT_FOUND', 'This app has no own domains.');
  let primary: string | undefined;
  if (input.primary !== undefined) {
    const name = normalizeDomain(ctx.config, input.primary, true);
    primary = name.ok ? ofApp.find(d => d.domain === name.ascii)?.domain : undefined;
    if (!primary) return fail(400, 'INVALID_INPUT', 'primary is one of this app\'s own domains.');
  }
  let others: 'redirect' | 'site' | undefined;
  if (input.others !== undefined) {
    if (input.others !== 'redirect' && input.others !== 'site') return fail(400, 'INVALID_INPUT', 'others is "redirect" or "site".');
    others = input.others;
  }
  if (!primary && !others) return fail(400, 'INVALID_INPUT', 'Give primary, others, or both.');
  const at = new Date().toISOString();
  for (const d of ofApp) {
    await updateDomain(ctx, d.domain, cur => {
      let next = cur;
      if (primary && cur.primary !== (cur.domain === primary)) next = withEvent({ ...next, primary: cur.domain === primary }, { at, kind: 'primary', by: actor.principal, note: `primary is ${primary}` });
      if (others && cur.others !== others) next = withEvent({ ...next, others }, { at, kind: 'mode', by: actor.principal, note: others });
      return next === cur ? UNCHANGED : next;
    });
  }
  audit(ctx, ofApp[0], actor.principal, 'domain.set', { ...(primary ? { primary } : {}), ...(others ? { others } : {}) });
  await changed(ctx);
  return { ok: true, data: await listDomainsOfApp(ctx, actor.owner, input.filename) };
}

/** What follows for the app when one of its addresses went: the next primary, and the audit line. */
async function afterRemoval(ctx: DomainCtx, r: AppDomainRecord, by: string): Promise<void> {
  // The app keeps a primary while it has addresses: the oldest one left takes over.
  if (r.primary) {
    const left = await listDomainsOfApp(ctx, r.owner, r.filename);
    if (left[0] && !left.some(d => d.primary)) {
      await updateDomain(ctx, left[0].domain, cur => withEvent({ ...cur, primary: true }, { at: new Date().toISOString(), kind: 'primary', by: 'node', note: `${r.domain} was removed` }));
    }
  }
  audit(ctx, r, by, 'domain.removed');
}

/**
 * Remove one address of an app that goes on: the row (store.ts removeRow), the next primary and the
 * audit line. The owner's removal, the operator's and the node's own (sweep.ts) all come here. `still`
 * is asked of the current record. Null when nothing was removed.
 */
export async function removeAddress(ctx: DomainCtx, domain: string, by: string, still: (cur: AppDomainRecord) => boolean): Promise<AppDomainRecord | null> {
  const gone = await removeRow(ctx, domain, still);
  if (gone) await afterRemoval(ctx, gone, by);
  return gone;
}

/** Remove an address of the actor's own app; without `filename`, an operator removes any. */
export async function removeDomain(ctx: DomainCtx, actor: DomainActor, input: { filename?: string; domain: unknown }): Promise<DomainResult<{ removed: string }>> {
  const own = await ownDomain(ctx, actor, input.domain, input.filename);
  if (!own.ok) return own;
  const { owner, filename } = own.data;
  const gone = await removeAddress(ctx, own.data.domain, actor.principal, cur => cur.owner === owner && cur.filename === filename);
  if (!gone) return fail(404, 'NOT_FOUND', 'Domain not found');
  await changed(ctx);
  return { ok: true, data: { removed: gone.domain } };
}

