/**
 * @file public/js/services/app-domains.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The calls of an app on its own domain (src/routes/app-domains.ts), as thin wrappers over
 *   the shared api.js helpers. The owner's side serves the app detail's section "Own addresses"
 *   (views/appcat/sections/domains.js); the operator's side serves the admin page "App addresses"
 *   (views/admin/app-domains-tab.js). Every call resolves to the AIMEAT envelope and throws on a
 *   refusal, with the server's `code` on the error.
 * @structure seenWords · turnWords · getAppDomains · addAppDomain · setAppDomains · checkAppDomain · removeAppDomain ·
 *   getAdminAppDomains · decideAppDomain · suspendAppDomain · resumeAppDomain · adminRemoveAppDomain
 * @usage import { getAppDomains } from '/js/services/app-domains.js';
 * @version-history
 *   v1.0.1 — 2026-12-22 — A decision names the request on the screen; words for an address of an internal network.
 *   v1.0.0 — 2026-12-01 — Initial (wish-appille-oma-domain-fqdn).
 */
import { apiGet, apiPost, apiPatch, apiDelete } from '/js/api.js';
import { t } from '/js/i18n.js';
import { date, dateTime } from '/js/format.js';

const W = (key, vars) => t('appcat.domains.' + key, vars);

/** What the node's last DNS check saw, in the page's language (both pages show it). */
export function seenWords(dns) {
  if (!dns) return W('seen.notYet');
  if (dns.error) return W('seen.error', { error: dns.error });
  const all = [...(dns.a || []), ...(dns.aaaa || [])];
  const txt = dns.txt ? W('seen.txtFound') : W('seen.txtMissing');
  const where = all.length === 0 ? W('seen.noAddress')
    : dns.foreign && dns.foreign.length ? W('seen.foreign', { addresses: dns.foreign.map(addressWords).join(', ') }) : W('seen.pointsHere', { addresses: all.join(', ') });
  return `${txt} ${where}`;
}

/** An address as the node answers it: one of an internal network has no address in it, only this mark (services/app-domains/internal/dns.ts). */
const addressWords = (a) => (a === 'private address' ? W('seen.privateAddress') : a);

/** Whose turn it is and what happens next, in the page's language: the server's `turn` composed from its data. */
export function turnWords(dom) {
  const seen = seenWords(dom.dns);
  switch (dom.state) {
    case 'waiting_dns': return W('turn.waiting_dns', { seen });
    case 'waiting_approval': return W('turn.waiting_approval');
    case 'waiting_certificate':
      return dom.certificate.status === 'failed' && dom.certificate.next_try_at
        ? W('turn.waiting_certificateRetry', { when: dateTime(dom.certificate.next_try_at) })
        : W('turn.waiting_certificate');
    case 'live': return W('turn.live', { url: dom.url });
    case 'failing': return W('turn.failing', { seen, since: date(dom.failing_since) });
    // Suspended before it was added here (services/app-domains/internal/suspensions.ts): nobody wrote this owner a reason.
    case 'suspended': if (dom.suspended && dom.suspended.by === 'operator') return W('turn.suspendedEarlier');
      return W(dom.suspended && dom.suspended.by === 'node' ? 'turn.suspendedByNode' : 'turn.suspended', { reason: (dom.suspended && dom.suspended.reason) || '' });
    case 'declined': return W('turn.declined', { note: dom.approval.note || '' });
    case 'ended': return W('turn.ended');
    default: return '';
  }
}

const enc = encodeURIComponent;
const appPath = (owner, filename) => `/v1/apps/${enc(owner)}/${enc(filename)}/domains`;
const adminPath = (domain) => `/v1/admin/app-domains/${enc(domain)}`;

// ── The owner's side ──
/** The app's addresses: mode, ready, may_add_directly, others, domains. */
export const getAppDomains = (owner, filename) => apiGet(appPath(owner, filename));
/** Add one: { domain, primary?, reason?, until? }. 201 added, 202 requested or asked_again. */
export const addAppDomain = (owner, filename, body) => apiPost(appPath(owner, filename), body);
/** { primary?, others? } */
export const setAppDomains = (owner, filename, body) => apiPatch(appPath(owner, filename), body);
/** Check one address's DNS now. */
export const checkAppDomain = (owner, filename, domain) => apiPost(`${appPath(owner, filename)}/${enc(domain)}/check`, {});
/** Remove one address. */
export const removeAppDomain = (owner, filename, domain) => apiDelete(`${appPath(owner, filename)}/${enc(domain)}`);

// ── The operator's side ──
/** Every address on the node; `state` narrows it ("waiting_operator" is the approval queue). */
export const getAdminAppDomains = (state) => apiGet('/v1/admin/app-domains' + (state ? `?state=${enc(state)}` : ''));
/** Approve or decline the request on the screen (`requestId`, approval.request_id); a decline names its note. */
export const decideAppDomain = (domain, decision, note, requestId) => apiPost(`${adminPath(domain)}/decision`, { decision, ...(note ? { note } : {}), ...(requestId ? { request_id: requestId } : {}) });
export const suspendAppDomain = (domain, reason) => apiPost(`${adminPath(domain)}/suspend`, { reason });
export const resumeAppDomain = (domain) => apiPost(`${adminPath(domain)}/resume`, {});
export const adminRemoveAppDomain = (domain) => apiDelete(adminPath(domain));
