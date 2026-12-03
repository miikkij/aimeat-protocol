/**
 * @file src/services/app-domains/names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a domain name an owner types becomes: its ASCII form (punycode for an IDN, which
 *   is what DNS and the table keep), the Unicode form a person reads, or the reason it is refused.
 *
 *   REFUSED: anything that is not a plain host name of at least two labels; an IP address; a name
 *   under one of this node's own names (the apex, the app, portfolio, company and page hosts), which
 *   the node already answers and whose cookies and sign-in it holds; `localhost` and the reserved test
 *   and example names, which no certificate authority signs. The leading `https://`, a path and a
 *   trailing dot are taken off, because people paste addresses.
 * @structure normalizeDomain · nodeOwnHosts
 * @usage const n = normalizeDomain(config, 'Jouluisäkalenteri.fi'); // { ok, ascii: 'xn--jouluiskalenteri-...', display }
 * @version-history
 *   v1.0.1 — 2026-12-03 — The host part is cut by index scans (hostOf), not by a pattern whose work
 *     grew with the square of the input's length (CodeQL alert 1848).
 *   v1.0.0 — 2026-12-01 — Initial.
 */
import { domainToASCII, domainToUnicode } from 'node:url';
import { isIP } from 'node:net';
import type { AimeatConfig } from '../../config.js';

type Hosts = Pick<AimeatConfig, 'baseUrl' | 'appHost' | 'portfolioHost' | 'coHost' | 'pageHost' | 'appDomainsCnameTarget'>;

/** The names this node answers itself; a domain equal to one or under one is refused. */
export function nodeOwnHosts(config: Hosts): string[] {
  const apex = URL.canParse(config.baseUrl) ? new URL(config.baseUrl).hostname.toLowerCase() : '';
  return [apex, config.appHost, config.portfolioHost, config.coHost, config.pageHost, config.appDomainsCnameTarget]
    .map(h => (h || '').toLowerCase()).filter(Boolean);
}

/** Top-level names no public certificate authority signs (RFC 2606, RFC 6761, RFC 8375). */
const RESERVED_TLDS = new Set(['localhost', 'local', 'test', 'example', 'invalid', 'internal', 'lan', 'home', 'arpa', 'onion']);
const LABEL = /^(?!-)[a-z0-9-]{1,63}(?<!-)$/;

/**
 * The host part of what an owner typed: the scheme, the path, query or fragment, a port and a final
 * dot taken off. Index scans, so a long input costs time linear in its length (CodeQL 1848: the
 * `[/?#].*$` pattern it replaces scanned to the end from every separator before a line break).
 */
function hostOf(raw: string): string {
  let t = raw;
  const scheme = /^[a-z][a-z0-9+.-]*:\/\//.exec(t);
  if (scheme) t = t.slice(scheme[0].length);
  const cut = t.search(/[/?#]/);
  if (cut >= 0) t = t.slice(0, cut);
  const colon = t.lastIndexOf(':');
  if (colon >= 0 && colon < t.length - 1 && /^\d+$/.test(t.slice(colon + 1))) t = t.slice(0, colon);
  return t.endsWith('.') ? t.slice(0, -1) : t;
}

export type NormalizedDomain ={ ok: true; ascii: string; display: string } | { ok: false; code: string; message: string };

/**
 * The domain as stored, or why it is refused. `allowTestNames` admits the reserved test names
 * (`*.test`), for a node whose DNS answers come from the test stand-in (config app_domains.dns_fake).
 */
export function normalizeDomain(config: Hosts, input: unknown, allowTestNames = false): NormalizedDomain {
  const bad = (code: string, message: string): NormalizedDomain => ({ ok: false, code, message });
  const text = hostOf(typeof input === 'string' ? input.trim().toLowerCase() : '');
  if (!text) return bad('INVALID_DOMAIN', 'Give the domain without https://, for example calendar.example.com.');
  if (isIP(text) || text.startsWith('[')) return bad('INVALID_DOMAIN', 'Give a name, not an IP address.');
  const ascii = domainToASCII(text);
  if (!ascii || ascii.length > 253) return bad('INVALID_DOMAIN', `"${text}" is not a valid domain name.`);
  const labels = ascii.split('.');
  if (labels.length < 2 || !labels.every(l => LABEL.test(l))) return bad('INVALID_DOMAIN', `"${text}" is not a valid domain name.`);
  const tld = labels[labels.length - 1];
  if (/^\d+$/.test(tld)) return bad('INVALID_DOMAIN', `"${text}" is not a valid domain name.`);
  // The node's own names first: on a node whose app host is under a reserved name (apps.localhost),
  // a name under it is the node's, and that is the reason the owner reads.
  for (const own of nodeOwnHosts(config)) {
    if (ascii === own || ascii.endsWith('.' + own)) {
      return bad('DOMAIN_OF_THIS_NODE', `${ascii} is one of this server's own names. Give a domain you hold yourself.`);
    }
  }
  if (RESERVED_TLDS.has(tld) && !(allowTestNames && tld === 'test')) {
    return bad('INVALID_DOMAIN', `.${tld} is a reserved name that no certificate authority signs. Use a domain you have registered.`);
  }
  return { ok: true, ascii, display: domainToUnicode(ascii) || ascii };
}
