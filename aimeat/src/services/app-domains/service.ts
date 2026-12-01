/**
 * @file src/services/app-domains/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner gives their app addresses of its own (wish-appille-oma-domain-fqdn, brief
 *   doc-mwh5tj0322hx). ONE IMPLEMENTATION: the REST routes (routes/app-domains.ts) and the MCP tools
 *   (mcp/app-domains.ts) call these functions, so a chat and a screen read and change one record the
 *   same way. The operator's side is operator.ts.
 *
 *   ADD. The owner gives a domain they hold. The node refuses one of its own names, a name another
 *   app has, and one past the node's limits. It shows the two DNS records and checks them at once.
 *   On a node where an operator approves (policy.ts), the owner gives a reason and may give an end
 *   date, and the operators are asked; elsewhere they are told. The app's first address is its
 *   primary. Adding a declined or ended address of the same app again asks again.
 *
 *   SET. Which address is primary, and what the app's other addresses do: redirect to the primary
 *   (one origin, one sign-in, one browser storage; recommended) or each serve the app as its own site.
 *
 *   REMOVE. The row goes, the certificate goes to the server task's removal list (store.ts retire).
 * @structure DomainActor · DomainResult · addDomain · setDomains · removeDomain · checkOwnDomain ·
 *   removeDomainsOfApp · removeDomainsOfOwner · changed
 * @usage const r = await addDomain(ctx, actor, { filename: 'calendar.html', domain: 'calendar.example.com' });
 * @version-history
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { randomBytes } from 'node:crypto';
import { recordAppAudit } from '../app/audit.js';
import { ensureAppSubdomain } from '../subdomain/names.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { normalizeDomain } from './names.js';
import { domainsMode, attachUnder, readiness } from './policy.js';
import {
  readDomain, listDomainsOfApp, listDomainsOfOwner, insertDomain, updateDomain, retire, forgetRetired, UNCHANGED,
  type DomainCtx,
} from './store.js';
import { refreshAppDomains } from './registry.js';
import { checkDomain } from './check.js';
import { tellOperators } from './notify.js';
import { APP_DOMAIN_SPEC, withEvent, appIdOf, type AppDomainRecord, type AppDomainApproval } from './contract.js';

/** Who acts: the principal, the account it acts for, and whether that account is an operator's. */
export interface DomainActor {
  principal: string;
  /** The bare account name the principal acts for. */
  owner: string;
  operator: boolean;
}

export type DomainFail = { ok: false; status: number; code: string; message: string };
export type DomainResult<T> = { ok: true; data: T } | DomainFail;

export const fail = (status: number, code: string, message: string): DomainFail => ({ ok: false, status, code, message });

/** Read the served addresses again and tell the pages. */
export async function changed(ctx: DomainCtx): Promise<void> {
  await refreshAppDomains(ctx);
  emitChange('app-domains');
  emitChange('apps');
}

export function audit(ctx: DomainCtx, r: AppDomainRecord, by: string, action: 'domain.added' | 'domain.set' | 'domain.decided' | 'domain.suspended' | 'domain.resumed' | 'domain.removed', detail: Record<string, string | number> = {}): void {
  recordAppAudit(ctx.storage, { ownerGhii: `${r.owner}@${ctx.config.nodeId}`, filename: r.filename, by, action, detail: { domain: r.domain, ...detail } })
    .catch(err => { logger.warn('app-domains: the app audit line was not written', { domain: r.domain, error: String(err) }); });
}

function checkReason(reason: unknown): string | DomainFail {
  const r = typeof reason === 'string' ? reason.trim().replace(/\s+/g, ' ') : '';
  if (r.length < 3) return fail(400, 'REASON_REQUIRED', 'An operator approves addresses on this server. Give the reason: who the address is for and what they do there.');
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
  if (!/html/i.test(app.mimeType)) return fail(422, 'NOT_A_PAGE', 'Only an HTML app can have an address of its own.');
  if (app.operatorHidden) return fail(403, 'APP_HIDDEN', 'An operator has taken this app down, so it cannot have an address of its own.');
  return null;
}

export interface AddInput { filename: string; domain: unknown; primary?: unknown; reason?: unknown; until?: unknown }

/** Add an address to the actor's own app, or ask again for a declined or ended one. */
export async function addDomain(ctx: DomainCtx, actor: DomainActor, input: AddInput): Promise<DomainResult<{ domain: AppDomainRecord; outcome: 'added' | 'requested' | 'asked_again' }>> {
  if (domainsMode(ctx.config) === 'off') return fail(403, 'APP_DOMAINS_OFF', 'The operators of this server have switched addresses of apps\' own off.');
  const ready = readiness(ctx.config);
  if (!ready.ready) return fail(503, 'APP_DOMAINS_NOT_SET_UP', `This server is not set up to serve apps at their own addresses yet (missing: ${ready.missing.join(', ')}). Its operators set it up.`);
  const name = normalizeDomain(ctx.config, input.domain, !!ctx.config.appDomainsDnsFake);
  if (!name.ok) return fail(400, name.code, name.message);
  const bad = await ownApp(ctx, actor.owner, input.filename);
  if (bad) return bad;
  // The address stands in for the app's own origin, so the app needs one (services/subdomain/names.ts).
  const label = await ensureAppSubdomain(ctx.storage, ctx.config, actor.owner, input.filename);
  if (!label) return fail(409, 'NO_APP_ADDRESS', 'This app has no address of its own on the app host, which an address of its own stands in for. Ask an operator.');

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
    : { required: true, status: 'waiting', reason, ...(until ? { until } : {}) };
  const at = new Date().toISOString();

  const existing = await readDomain(ctx, name.ascii);
  if (existing) {
    if (existing.owner !== actor.owner || existing.filename !== input.filename) {
      return fail(409, 'DOMAIN_TAKEN', `${name.display} is already the address of another app on this server.`);
    }
    if (existing.approval.status !== 'declined' && !(existing.approval.until && existing.approval.until <= at)) {
      return fail(409, 'DOMAIN_ALREADY_ADDED', `${name.display} is already an address of this app.`);
    }
    // Asked again after a decline or past the end date: a new approval, the rest kept.
    const again = await updateDomain(ctx, name.ascii, cur => withEvent({ ...cur, approval }, { at, kind: 'requested', by: actor.principal, ...(reason ? { note: reason } : {}) }));
    if (!again) return fail(404, 'NOT_FOUND', 'Address not found');
    if (approval.required) await tellOperators(ctx, 'app_domain_requested', again);
    await changed(ctx);
    return { ok: true, data: { domain: again, outcome: 'asked_again' } };
  }

  const ofApp = await listDomainsOfApp(ctx, actor.owner, input.filename);
  if (ofApp.length >= ctx.config.appDomainsMaxPerApp) {
    return fail(409, 'TOO_MANY_DOMAINS', `An app may have ${ctx.config.appDomainsMaxPerApp} addresses of its own on this server.`);
  }
  const ofOwner = await listDomainsOfOwner(ctx, actor.owner);
  if (ofOwner.length >= ctx.config.appDomainsMaxPerOwner) {
    return fail(409, 'TOO_MANY_DOMAINS', `One person may give their apps ${ctx.config.appDomainsMaxPerOwner} addresses on this server.`);
  }
  const primary = ofApp.length === 0 || input.primary === true;
  const record: AppDomainRecord = {
    spec: APP_DOMAIN_SPEC, domain: name.ascii, display: name.display, owner: actor.owner, filename: input.filename,
    primary, others: ofApp[0]?.others ?? 'redirect', token: randomBytes(10).toString('hex'),
    addedBy: actor.principal, addedAt: at, approval, dns: null, nextCheckAt: at,
    cert: { status: 'none', attempts: 0 },
    history: [{ at, kind: 'added', by: actor.principal, ...(reason ? { note: reason } : {}) }],
  };
  if (!(await insertDomain(ctx, record))) return fail(409, 'DOMAIN_TAKEN', `${name.display} is already the address of an app on this server.`);
  await forgetRetired(ctx, [record.domain]);
  if (primary) {
    for (const other of ofApp.filter(d => d.primary)) {
      await updateDomain(ctx, other.domain, cur => (cur.primary ? withEvent({ ...cur, primary: false }, { at, kind: 'primary', by: actor.principal, note: `primary is now ${record.domain}` }) : UNCHANGED));
    }
  }
  audit(ctx, record, actor.principal, 'domain.added', { under: under ?? 'request' });
  await tellOperators(ctx, approval.required ? 'app_domain_requested' : 'app_domain_added', record);
  // The records may be in place already (a domain moved from elsewhere): check at once.
  const checked = await checkDomain(ctx, record.domain) ?? record;
  await changed(ctx);
  return { ok: true, data: { domain: checked, outcome: approval.required ? 'requested' : 'added' } };
}

/** The address, if it is the actor's own (or the actor is an operator). */
export async function ownDomain(ctx: DomainCtx, actor: DomainActor, domain: unknown): Promise<DomainResult<AppDomainRecord>> {
  const name = normalizeDomain(ctx.config, domain, true);
  if (!name.ok) return fail(404, 'NOT_FOUND', 'Address not found');
  const r = await readDomain(ctx, name.ascii);
  if (!r || (r.owner !== actor.owner && !actor.operator)) return fail(404, 'NOT_FOUND', 'Address not found');
  return { ok: true, data: r };
}

/** Check the actor's own address now. */
export async function checkOwnDomain(ctx: DomainCtx, actor: DomainActor, domain: unknown): Promise<DomainResult<AppDomainRecord>> {
  const own = await ownDomain(ctx, actor, domain);
  if (!own.ok) return own;
  const after = await checkDomain(ctx, own.data.domain);
  if (!after) return fail(404, 'NOT_FOUND', 'Address not found');
  await changed(ctx);
  return { ok: true, data: after };
}

export interface SetInput { filename: string; primary?: unknown; others?: unknown }

/** Set the app's primary address, and what its other addresses do. */
export async function setDomains(ctx: DomainCtx, actor: DomainActor, input: SetInput): Promise<DomainResult<AppDomainRecord[]>> {
  const ofApp = await listDomainsOfApp(ctx, actor.owner, input.filename);
  if (ofApp.length === 0) return fail(404, 'NOT_FOUND', 'This app has no addresses of its own.');
  let primary: string | undefined;
  if (input.primary !== undefined) {
    const name = normalizeDomain(ctx.config, input.primary, true);
    primary = name.ok ? ofApp.find(d => d.domain === name.ascii)?.domain : undefined;
    if (!primary) return fail(400, 'INVALID_INPUT', 'primary is one of this app\'s own addresses.');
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

/** Remove the actor's own address (an operator may remove any). */
export async function removeDomain(ctx: DomainCtx, actor: DomainActor, domain: unknown): Promise<DomainResult<{ removed: string }>> {
  const own = await ownDomain(ctx, actor, domain);
  if (!own.ok) return own;
  const r = own.data;
  await ctx.storage.deleteAppDomain(r.domain);
  await retire(ctx, [r.domain]);
  // The app keeps a primary while it has addresses: the oldest one left takes over.
  if (r.primary) {
    const left = await listDomainsOfApp(ctx, r.owner, r.filename);
    if (left[0]) await updateDomain(ctx, left[0].domain, cur => withEvent({ ...cur, primary: true }, { at: new Date().toISOString(), kind: 'primary', by: 'node', note: `${r.domain} was removed` }));
  }
  audit(ctx, r, actor.principal, 'domain.removed');
  await changed(ctx);
  return { ok: true, data: { removed: r.domain } };
}

/** Every address of one app goes (the app is deleted): rows, and certificates to the removal list. */
export async function removeDomainsOfApp(ctx: DomainCtx, owner: string, filename: string): Promise<number> {
  const rows = await ctx.storage.deleteAppDomainsByApp(appIdOf(owner, filename));
  if (rows.length === 0) return 0;
  await retire(ctx, rows.map(r => r.domain));
  await changed(ctx);
  return rows.length;
}

/** Every address of one owner goes (account erasure). */
export async function removeDomainsOfOwner(ctx: DomainCtx, owner: string): Promise<number> {
  const list = await listDomainsOfOwner(ctx, owner);
  const n = await ctx.storage.deleteAppDomainsByOwner(`${owner}@${ctx.config.nodeId}`);
  if (list.length) await retire(ctx, list.map(r => r.domain));
  if (n) await changed(ctx);
  return n;
}
