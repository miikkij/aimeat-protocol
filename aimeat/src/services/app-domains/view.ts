/**
 * @file src/services/app-domains/view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the owner, an operator and an AI are shown about an app's own addresses. One
 *   shape for the REST answer, the MCP tool answer and the pages, so all three say the same thing.
 *
 *   TURNS (decided 2026-11-15): every address says whose turn it is, what to do, and what the node
 *   saw last. The five steps: 1 the owner adds the DNS records, 2 the node checks them, 3 an operator
 *   approves (or it is not needed here), 4 the node fetches the certificate, 5 live.
 * @structure domainToApi · turnOf · recordsFor · appDomainsView · operatorDomainsView
 * @usage res.json(success(nodeId, await appDomainsView(ctx, 'alice', 'calendar.html', false)));
 * @version-history
 *   v1.1.0 — 2026-12-22 — The certificate task's error is for the operators; approval.request_id;
 *     kept_suspensions in the operators' view (security review portion 30, F-076fe2b03d, F-bea5fe2e01,
 *     F-b9b1be5f52).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { domainToUnicode } from 'node:url';
import { listKeptSuspensions, KEPT_BY } from '../app-domains-record/suspensions.js';
import { stateOf, isServed, requestIdOf, FAIL_SUSPEND_DAYS, FAIL_REMOVE_DAYS, type AppDomainRecord, type AppDomainState } from '../app-domains-record/contract.js';
import { domainsMode, attachUnder, readiness } from './internal/policy.js';
import { listDomainsOfApp, listAllDomains, type DomainCtx } from '../app-domains-record/store.js';
import { seenText } from './internal/check.js';
import { taskHealth } from './cert-task.js';
import { resolveAppUrls } from '../app-address/urls.js';

export interface DnsRecordToAdd { type: 'TXT' | 'A' | 'AAAA' | 'CNAME'; name: string; value: string; why: 'ownership' | 'points_here' }

/** The records the owner adds: the TXT, and the A/AAAA for the name, or a CNAME for a name under their domain. */
export function recordsFor(config: DomainCtx['config'], r: AppDomainRecord): { records: DnsRecordToAdd[]; cname_instead: DnsRecordToAdd | null } {
  const records: DnsRecordToAdd[] = [{ type: 'TXT', name: `_aimeat.${r.domain}`, value: `aimeat-verify=${r.token}`, why: 'ownership' }];
  for (const ip of config.appDomainsIpv4) records.push({ type: 'A', name: r.domain, value: ip, why: 'points_here' });
  for (const ip of config.appDomainsIpv6) records.push({ type: 'AAAA', name: r.domain, value: ip, why: 'points_here' });
  const cname = config.appDomainsCnameTarget ? { type: 'CNAME' as const, name: r.domain, value: config.appDomainsCnameTarget, why: 'points_here' as const } : null;
  // No address configured, only a CNAME target: the CNAME is the record, not the alternative.
  if (records.length === 1 && cname) return { records: [...records, cname], cname_instead: null };
  return { records, cname_instead: cname };
}

export interface Turn { step: 1 | 2 | 3 | 4 | 5; whose: 'owner' | 'node' | 'operator' | null; what: string }

/** Whose turn it is, and what happens next. */
export function turnOf(r: AppDomainRecord, state: AppDomainState, now: string): Turn {
  switch (state) {
    case 'waiting_dns':
      return { step: 1, whose: 'owner', what: `Add the DNS records where the domain was bought. The node checks them by itself; last check: ${seenText(r.dns)}.` };
    case 'waiting_approval':
      return { step: 3, whose: 'operator', what: 'The records are right. An operator of this server approves the domain next.' };
    case 'waiting_certificate': {
      // The owner hears that it failed and when it is tried again; the error is the operator's to read.
      const retry = r.cert.status === 'failed' && r.cert.nextTryAt && r.cert.nextTryAt > now ? ` The last try failed; the next is after ${r.cert.nextTryAt.slice(0, 16).replace('T', ' ')} UTC.` : '';
      return { step: 4, whose: 'node', what: `The server fetches the certificate, usually within minutes.${retry}` };
    }
    case 'live':
      return { step: 5, whose: null, what: `Live at https://${r.domain}/.` };
    case 'failing':
      return { step: 5, whose: 'owner', what: `The domain no longer points to this server (${seenText(r.dns)}). Fix the DNS records: it is suspended ${FAIL_SUSPEND_DAYS} days and removed ${FAIL_REMOVE_DAYS} days after ${String(r.failingSince).slice(0, 10)}.` };
    case 'suspended':
      return { step: 5, whose: r.suspended?.by === 'node' ? 'owner' : 'operator', what: `Suspended: ${r.suspended?.reason ?? ''}` };
    case 'declined':
      return { step: 3, whose: 'owner', what: `Declined: ${r.approval.note ?? ''} Ask again with a new reason, or remove the domain.` };
    case 'ended':
      return { step: 3, whose: 'owner', what: 'The end date the operators approved has passed. Ask again with a new reason, or remove the domain.' };
  }
}

/** What the owner reads of a certificate that could not be fetched: what they can look at, and who has the error. */
const OWNER_CERT_ERROR = 'The server could not get the certificate, and it tries again. Check that the domain\'s A and AAAA records name only the addresses in `records` and that no CAA record of the domain keeps Let\'s Encrypt out. If both are right, ask the operators of this server: they read the error.';

/**
 * One address as every endpoint and tool answers it. `operator`: the reader is an operator, who also
 * reads the certificate task's own error; it can name the server's addresses and set-up, so the owner
 * reads what they can act on instead (security review portion 30, F-076fe2b03d).
 */
export function domainToApi(config: DomainCtx['config'], r: AppDomainRecord, reader: { operator: boolean }, now = new Date().toISOString()) {
  const certError = (error: string) => (reader.operator ? error : OWNER_CERT_ERROR);
  const state = stateOf(r, now);
  const { records, cname_instead } = recordsFor(config, r);
  return {
    domain: r.domain, display: r.display, app: `${r.owner}/${r.filename}`, owner: r.owner, filename: r.filename,
    url: `https://${r.domain}/`, state, served: isServed(state), primary: r.primary, others: r.others,
    turn: turnOf(r, state, now),
    records, cname_instead,
    dns: r.dns ? { checked_at: r.dns.checkedAt, txt: r.dns.txt, points_here: r.dns.pointsHere, a: r.dns.a, aaaa: r.dns.aaaa, cname: r.dns.cname, foreign: r.dns.foreign, ...(r.dns.more ? { more: r.dns.more } : {}), ...(r.dns.error ? { error: r.dns.error } : {}), seen: seenText(r.dns) } : null,
    next_check_at: r.nextCheckAt, verified_at: r.verifiedAt ?? null,
    approval: {
      required: r.approval.required, status: r.approval.status, request_id: r.approval.required ? requestIdOf(r) : null, reason: r.approval.reason ?? null, until: r.approval.until ?? null,
      under: r.approval.under ?? null, decided_by: r.approval.decidedBy ?? null, decided_at: r.approval.decidedAt ?? null, note: r.approval.note ?? null,
    },
    certificate: {
      status: r.cert.status, issued_at: r.cert.issuedAt ?? null, expires_at: r.cert.expiresAt ?? null,
      last_error: r.cert.lastError ? certError(r.cert.lastError) : null, next_try_at: r.cert.nextTryAt ?? null,
    },
    failing_since: r.failingSince ?? null, suspended: r.suspended ?? null,
    added_by: r.addedBy, added_at: r.addedAt,
    history: r.history.slice(-30).map(e => (e.kind === 'certificate_failed' && e.note ? { ...e, note: certError(e.note) } : e)),
  };
}

export type DomainApi = ReturnType<typeof domainToApi>;

/** The node's settings an owner needs to read, shared by both views. */
function settingsView(ctx: DomainCtx) {
  const ready = readiness(ctx.config);
  return {
    mode: domainsMode(ctx.config), ready: ready.ready, missing: ready.missing, certificates: ready.certificates,
    max_per_app: ctx.config.appDomainsMaxPerApp, max_per_owner: ctx.config.appDomainsMaxPerOwner,
    ipv4: ctx.config.appDomainsIpv4, ipv6: ctx.config.appDomainsIpv6, cname_target: ctx.config.appDomainsCnameTarget || null,
  };
}

/** The owner's view of one app's addresses, or null when the owner has no such app. */
export async function appDomainsView(ctx: DomainCtx, owner: string, filename: string, isOperator: boolean) {
  if (!(await ctx.storage.getApp(`${owner}@${ctx.config.nodeId}`, filename))) return null;
  const list = await listDomainsOfApp(ctx, owner, filename);
  const now = new Date().toISOString();
  const under = await attachUnder(ctx, owner, isOperator);
  const urls = await resolveAppUrls(ctx.config, ctx.storage, [{ owner, filename }]);
  return {
    ...settingsView(ctx),
    // Whether this owner adds without an operator's approval, and on what grounds.
    may_add_directly: under !== null, adds_under: under,
    app: `${owner}/${filename}`,
    // The app's address on this node, which keeps working beside its own addresses.
    app_url: urls[`${owner}/${filename}`] ?? null,
    others: list[0]?.others ?? 'redirect',
    domains: list.map(r => domainToApi(ctx.config, r, { operator: isOperator }, now)),
  };
}

/**
 * The operators' view of every address on the node, with counts by who is waiting, and the names whose
 * suspension is kept without an address (suspensions.ts): each is lifted by resuming the name.
 */
export async function operatorDomainsView(ctx: DomainCtx, filter: { state?: string } = {}) {
  const all = await listAllDomains(ctx);
  const now = new Date().toISOString();
  const held = new Map((await listKeptSuspensions(ctx)).map(k => [k.domain, k]));
  // A suspension that came back with the name: the operators read the reason one of them wrote.
  const withReason = (r: AppDomainRecord): AppDomainRecord => {
    const k = r.suspended?.by === KEPT_BY ? held.get(r.domain) : undefined;
    return k && r.suspended ? { ...r, suspended: { ...r.suspended, reason: k.reason } } : r;
  };
  const rows = all.map(r => domainToApi(ctx.config, withReason(r), { operator: true }, now));
  const present = new Set(all.map(r => r.domain));
  const kept = [...held.values()].filter(k => !present.has(k.domain)).map(k => ({ ...k, display: domainToUnicode(k.domain) || k.domain }));
  // Not working: its DNS points away, it is suspended, or its last certificate try failed.
  const broken = (r: DomainApi) => r.state === 'failing' || r.state === 'suspended' || (r.state === 'waiting_certificate' && r.certificate.status === 'failed');
  const counts = {
    all: rows.length,
    live: rows.filter(r => r.state === 'live').length,
    waiting_operator: rows.filter(r => r.approval.required && r.approval.status === 'waiting').length,
    waiting_owner: rows.filter(r => !broken(r) && r.turn.whose === 'owner').length,
    // The server's turn and going well: the certificate is being fetched.
    in_progress: rows.filter(r => r.state === 'waiting_certificate' && r.certificate.status !== 'failed').length,
    failing: rows.filter(broken).length,
    expiring: rows.filter(r => r.certificate.expires_at && Date.parse(r.certificate.expires_at) - Date.parse(now) < 30 * 86_400_000).length,
    suspended: rows.filter(r => r.state === 'suspended').length,
  };
  const pick = filter.state
    ? rows.filter(r => filter.state === 'waiting_operator' ? r.approval.required && r.approval.status === 'waiting' : r.state === filter.state)
    : rows;
  return { ...settingsView(ctx), policy: ctx.config.appDomainsPolicy, counts, task: await taskHealth(ctx), kept_suspensions: kept, domains: pick };
}
