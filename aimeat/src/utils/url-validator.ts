/**
 * @file url-validator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SSRF guard for outbound HTTP. `validateOutboundUrl` rejects URLs
 *   that target private/reserved/loopback addresses (including via DNS — checks
 *   ALL resolved A/AAAA records, normalises IPv4-mapped IPv6, blocks CGNAT). Use
 *   `safeFetch` for any fetch of a user/peer-supplied URL: it re-validates every
 *   redirect hop with `redirect: 'manual'`, so an allowed host cannot 3xx-bounce
 *   the request to an internal target.
 * @usage const resp = await safeFetch(url, { method, headers, body });
 * @version-history
 *   2026-12-29 — `unsigned`: a request that names no node is not signed with this node's key.
 *   2026-12-26 — A 307/308 that would resend a body from https to http is refused, also on the same host
 *     (security review portion 76).
 *   2026-12-24 — A `toPeer` answer through the guard notes the origin as public (utils/public-origin.ts), so
 *     peerFetch does not follow its name to a private address after its card was read (code scanning 1936).
 *   2026-12-24 — A home computer's URL is valid, and safeFetch reaches it only with `toPeer` (utils/home-route.ts).
 *   2026-12-19 -- isLinkLocalHost reads every spelling of an address that carries a link-local one
 *     (`::ffff:a9fe:a9fe`, NAT64, 6to4) through blockedIpReason; it read only the dotted forms, so an
 *     operator-named origin written as an IPv4-mapped IPv6 address reached 169.254.169.254
 *     (change-prover run of the event targets, finding 3).
 *   2026-10-19 -- Comment at safeFetch's fetch call: why CodeQL js/request-forgery 1745 is a false
 *     positive there. No code change.
 *   2026-10-16 — The loopback exception is decided on an address (a literal, or what a name resolves to),
 *     not on host text starting with "127." (QA audit S4-01), and safeFetch connects every validated hop
 *     through the connect-time guard, so the socket opens only to an address that was checked (QA audit
 *     S4-02). blockedIpReason moved to utils/blocked-ip.ts unchanged.
 *   v2.8.0 — 2026-10-14 — An IPv6 literal is checked and looked up without its brackets, so it is
 *     refused by the literal check on every operating system. The bracketed form reached the lookup,
 *     which Windows resolved and Linux refused: the address was refused on both, with two wordings,
 *     and a unit test pinning one was red in CI since 2026-10-02 (QA audit 2026-10-14, CI1).
 *   v2.7.0 — 2026-10-08 — `allowHosts`: exact hostnames one call may reach, checked on every hop, so
 *     an extension that declares `network: { hosts }` cannot be redirected off its list.
 *   v2.6.0 — 2026-09-23 — `allowOrigins`: the exact origins (scheme, host, port) ONE caller may reach
 *     although they are private, named by the operator. The decision provider call passes the
 *     origins in AIMEAT_DECIDE_PROVIDER_EGRESS, so a public node can reach its own model containers
 *     without AIMEAT_ALLOW_PRIVATE_EGRESS, which opens loopback to every fetch the server makes. A
 *     redirect to any other origin is checked as before, and link-local is never allowed.
 *   v1.0.0 — pre-2026-06 — Initial single-hop validator.
 *   v2.0.0 — 2026-06-20 — Security (H-3): block-all-resolved-records, CGNAT +
 *     IPv4-mapped-IPv6 + alt-encoding coverage, and add redirect-revalidating
 *     safeFetch to close the redirect/DNS-rebind SSRF bypass.
 *   v2.1.0 — 2026-07-10 — Loopback egress now gated by AIMEAT_ALLOW_PRIVATE_EGRESS (config resolves
 *     it from the security profile; AIMEAT_DEV_MODE kept as a back-compat alias). RFC1918/link-local
 *     stay blocked regardless.
 *   v2.5.0 — 2026-09-17 — A redirect that leaves the origin always drops Authorization, Cookie and
 *     Proxy-Authorization; 301/302 turn a POST into a GET and 303 anything into a GET, without the
 *     body; a 307/308 that would resend a body to another host is refused. Every hop repeated the
 *     method, the body and any credential the caller forgot to name, so an A2A push secret and an
 *     OAuth token call's client_secret reached whatever host a redirect named.
 *   v2.4.0 — 2026-09-06 — `sensitiveHeaders`: names the caller drops when a redirect leaves the
 *     origin they were meant for. The hop was re-validated for SSRF and then followed with the same
 *     headers, so an allowed address could 302 and collect whatever was in Authorization. It
 *     matters now because ctx.fetch resolves the owner's vault into that header, and the script
 *     that sent it was never allowed to see the value it would be handing away.
 *   v2.3.0 — 2026-09-06 — stripTrailingSlashes, for the callers that normalise an address someone
 *     else supplied before appending a path. `replace(/\/+$/, '')` on such an address is quadratic
 *     on a long run of slashes (CodeQL js/polynomial-redos, alerts 1609 and 1610).
 *   v2.2.0 — 2026-07-14 — Web Bot Auth seam: an optional outbound-request signer
 *     (setOutboundRequestSigner) stamps RFC 9421 Signature headers on every hop AFTER validation.
 *     Best-effort and additive only — a signer failure never blocks the fetch, and no guard changes.
 */
import { URL } from 'node:url';
import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { logger } from '../utils/logger.js';
import { blockedIpReason, isLoopbackIp, isLoopbackLiteral, loopbackEgressAllowed } from './blocked-ip.js';
import { guardedDispatcher, connectRefusal } from './outbound-connect-guard.js';
import { homeFetch, homeIdOf } from './home-route.js';
import { reachedPublic } from './public-origin.js';

/**
 * Whether an address is link-local (169.254/16, fe80::/10). The cloud metadata service lives there,
 * so no allowlist opens it: an origin naming one is refused where the list is read and here.
 */
export function isLinkLocalHost(host: string): boolean {
  const h = host.toLowerCase().replace(/^\[|\]$/g, '');
  if (/^169\.254\./.test(h) || /^fe[89ab][0-9a-f]:/.test(h) || /^::ffff:169\.254\./.test(h)) return true;
  // Every other spelling of an address that carries a link-local one, decided on the address a
  // connect would use: `::ffff:a9fe:a9fe` (how new URL() rewrites `[::ffff:169.254.169.254]`), NAT64
  // and 6to4. Until 2026-12-19 only the dotted forms above were read, so the rewritten form passed.
  return isIP(h) !== 0 && /link-local/i.test(blockedIpReason(h) ?? '');
}

export async function validateOutboundUrl(
  urlStr: string, opts: { allowOrigins?: readonly string[] } = {},
): Promise<{ valid: boolean; reason?: string }> {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return { valid: false, reason: 'Invalid URL format' };
  }

  // Only allow http/https
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return { valid: false, reason: `Protocol ${parsed.protocol} not allowed` };
  }

  // A home computer that joined this node: no DNS answers the name, so only peerFetch and a safeFetch
  // with `toPeer` reach it, through the connection it holds open here (utils/home-route.ts).
  if (homeIdOf(urlStr)) return { valid: true };

  const hostname = parsed.hostname.toLowerCase();
  // URL.hostname keeps an IPv6 literal's brackets ("[::1]"). The literal check and the lookup take the
  // address without them, so a literal is decided here on every operating system: the bracketed form
  // went to the lookup, which Windows resolved and Linux refused (QA audit 2026-10-14, CI1).
  const host = hostname.replace(/^\[|\]$/g, '');

  // An origin the operator named for this one caller: exact scheme, host and port, never a range.
  // The host is the operator's own word, so neither the private-range check nor DNS applies to it.
  if (opts.allowOrigins?.includes(parsed.origin) && !isLinkLocalHost(hostname)) {
    return { valid: true };
  }

  // Loopback egress is allowed only when private egress is permitted. config.ts normalises
  // AIMEAT_ALLOW_PRIVATE_EGRESS from the security profile at boot (`local` default true so a dev
  // node can reach a local Ollama / webhook; `public` default false); AIMEAT_DEV_MODE stays a
  // back-compat alias. RFC1918/link-local/cloud-metadata remain blocked below regardless.
  //
  // Decided on the ADDRESS: `localhost`, `::1` or a literal 127.0.0.0/8 address passes here, and any
  // other name is resolved below, where a loopback answer passes and every other blocked answer is
  // refused. The test was a pattern on the host text, so a DNS name starting with "127." skipped the
  // lookup and could resolve to a private or metadata address (QA audit S4-01).
  const allowPrivate = loopbackEgressAllowed();
  if (allowPrivate && isLoopbackLiteral(host)) {
    return { valid: true };
  }

  // Block bare localhost hostnames outright.
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    return { valid: false, reason: 'Localhost not allowed' };
  }

  // If the host is a literal IP, check it directly (covers ::ffff: forms etc.).
  const literalReason = blockedIpReason(host);
  if (literalReason) return { valid: false, reason: literalReason };

  // Resolve via DNS and reject if ANY resolved address is blocked. Using
  // { all: true } defeats round-robin records where only some entries are
  // private. (getaddrinfo also normalises decimal/octal/hex IPv4 encodings.)
  try {
    const records = await lookup(host, { all: true });
    if (records.length === 0) return { valid: false, reason: 'DNS resolution returned no records' };
    for (const { address } of records) {
      const reason = blockedIpReason(address);
      if (reason && !(allowPrivate && isLoopbackIp(address))) return { valid: false, reason: `Resolved to ${reason}` };
    }
  } catch {
    return { valid: false, reason: 'DNS resolution failed' };
  }

  return { valid: true };
}

/**
 * A base URL with its trailing slashes off, ready to have a path appended.
 *
 * A scan rather than `replace(/\/+$/, '')`: that pattern makes the engine retry from every slash in
 * a run before it can fail, so an address someone else supplied ending in thousands of slashes
 * costs quadratic time. Same answer, one pass, whatever arrives.
 */
export function stripTrailingSlashes(url: string): string {
  let end = url.length;
  while (end > 0 && url.charCodeAt(end - 1) === 47 /* '/' */) end -= 1;
  return url.slice(0, end);
}

export interface SafeFetchInit extends RequestInit {
  /** Send no Web Bot Auth signature, which names this node's address and key: for a request that promises to name nobody. */
  unsigned?: boolean;
  /** Max redirect hops to follow (each re-validated). Default 5. */
  maxRedirects?: number;
  /**
   * Header names to DROP the moment a redirect leaves the origin they were meant for.
   *
   * A redirect is re-validated for SSRF and then followed with the same headers, which is fine for
   * `Accept` and wrong for a credential: an address the caller allowed can answer 302 and collect
   * whatever was in `Authorization`. curl and every browser drop the credential on a cross-host
   * redirect for exactly this reason.
   *
   * Opt-in rather than always-on, and named by the CALLER, because only the caller knows which of
   * its headers carry a secret. `ctx.fetch` passes the headers it resolved a `{{secret:NAME}}` into
   * — the ones that hold somebody's key and that the script itself was never allowed to see.
   *
   * Compared case-insensitively; the origin is scheme + host + port.
   */
  sensitiveHeaders?: string[];
  /**
   * Exact origins (`http://127.0.0.1:8811`, `http://laya:8000`) this call may reach although they are
   * private. Named by the operator, never by a user. Each hop is compared on its own, so a redirect
   * out of the list is checked like any other address.
   */
  allowOrigins?: readonly string[];
  /**
   * Exact hostnames (lowercase, no port, no suffix match) this call may reach at all. Checked on
   * EVERY hop before the SSRF validation, so a redirect to a host outside the list is refused rather
   * than followed. It narrows and never widens: a listed host still passes validateOutboundUrl.
   * An extension's manifest `network: { hosts }` is the caller that names it.
   */
  allowHosts?: readonly string[];
  /**
   * This call goes to another AIMEAT, which may be a home computer that joined this node
   * (utils/home-route.ts). Named only by the callers that send a federation request; every other
   * fetch to a home computer's name is refused, and a redirect never reaches one.
   */
  toPeer?: boolean;
}

/**
 * Web Bot Auth seam: when set (AIMEAT_WEB_BOT_AUTH_SIGN=true at boot), every safeFetch hop is
 * stamped with the returned headers (RFC 9421 Signature / Signature-Input / Signature-Agent)
 * AFTER URL validation. Per-hop because @authority changes across redirects. Best-effort: a
 * signer error or null result leaves the request unsigned — signing must never break egress.
 */
/** Dropped on every redirect that leaves the original origin, whatever the caller named. */
const ALWAYS_SENSITIVE_HEADERS = ['authorization', 'cookie', 'proxy-authorization'];

type OutboundRequestSigner =(targetUrl: string) => Promise<Record<string, string> | null>;
let outboundSigner: OutboundRequestSigner | null = null;

export function setOutboundRequestSigner(signer: OutboundRequestSigner | null): void {
  outboundSigner = signer;
}

/**
 * SSRF-safe fetch. Validates the URL, then fetches with `redirect: 'manual'` and
 * re-validates every `Location` before following it — so a host that passes
 * validation cannot 3xx-redirect the request to an internal address. Throws
 * `Fetch blocked: <reason>` on a blocked URL/hop or on exceeding the redirect cap.
 *
 * Every validated hop connects through guardedDispatcher() (utils/outbound-connect-guard.ts), whose
 * lookup checks the addresses the socket is opened to, so a name that answers differently between
 * the check and the connect (DNS rebinding) is refused at connect time. An origin the operator named
 * in `allowOrigins` connects without it: the operator's own word decides that host.
 */
export async function safeFetch(urlStr: string, init: SafeFetchInit = {}): Promise<Response> {
  const { maxRedirects = 5, sensitiveHeaders = [], allowOrigins, allowHosts, toPeer, unsigned = false, ...fetchInit } = init;
  const hostList = allowHosts ? allowHosts.map(h => h.toLowerCase()) : null;
  let target = urlStr;
  // The origin the caller's headers were meant for. Once a redirect leaves it, anything the caller
  // named as sensitive is dropped: the SSRF re-validation below proves the new host is not
  // internal, and proves nothing at all about whether it should be handed somebody's credential.
  const originOf = (u: string): string => {
    try { return new URL(u).origin; } catch (err) {
      // Unparseable: treat the whole string as its own origin, which makes the comparison below
      // FAIL and therefore drops the sensitive headers. The safe direction when we cannot tell.
      logger.warn('safeFetch: could not read an origin from this URL', { error: String(err) });
      return u;
    }
  };
  const firstOrigin = originOf(urlStr);
  const hostOf = (u: string): string => (URL.canParse(u) ? new URL(u).hostname.toLowerCase() : u);
  const firstHost = hostOf(urlStr);
  // The credential headers every browser drops on a cross-origin redirect, whether or not the caller
  // named them. A caller that forgot to name one (an A2A push target's Authorization did) handed its
  // secret to whatever host the first one redirected to.
  const sensitive = [...new Set([...ALWAYS_SENSITIVE_HEADERS, ...sensitiveHeaders.map(h => h.toLowerCase())])];
  // What the request is on this hop. A redirect can change the method and drop the body.
  let method = (fetchInit.method ?? 'GET').toUpperCase();
  let body = fetchInit.body;
  let headers = fetchInit.headers;
  for (let hop = 0; hop <= maxRedirects; hop++) {
    if (hostList) {
      const h = URL.canParse(target) ? new URL(target).hostname.toLowerCase() : null;
      if (!h || !hostList.includes(h)) {
        throw new Error(`Fetch blocked: ${h ? `host ${h}` : 'this address'} is not one of the hosts this caller may reach (${hostList.join(', ')})${hop > 0 ? ', and a redirect named it' : ''}.`);
      }
    }
    const check = await validateOutboundUrl(target, allowOrigins ? { allowOrigins } : {});
    if (!check.valid) throw new Error(`Fetch blocked: ${check.reason}`);
    if (homeIdOf(target)) {
      if (!toPeer || hop > 0) throw new Error('Fetch blocked: a home computer answers only the AIMEAT it joined.');
      const answer = await homeFetch(target, fetchInit);
      if (answer.status >= 300 && answer.status < 400) throw new Error('Fetch blocked: a home computer answered with a redirect.');
      return answer;
    }
    let hopHeaders = headers;
    if (originOf(target) !== firstOrigin) {
      const stripped = new Headers(headers);
      const dropped = sensitive.filter(name => stripped.has(name));
      for (const name of dropped) stripped.delete(name);
      hopHeaders = stripped;
      if (dropped.length) {
        logger.warn('safeFetch: a redirect left the original origin, so the sensitive headers were dropped', {
          from: firstOrigin, to: originOf(target), dropped: dropped.join(', '),
        });
      }
    }
    // The connection is pinned to the checked address (QA audit S4-02), except for an origin the
    // operator listed for this caller, which may be a private address on purpose.
    const operatorOrigin = !!allowOrigins?.includes(originOf(target));
    let hopInit: RequestInit = {
      ...fetchInit, method, body, headers: hopHeaders, redirect: 'manual',
      ...(operatorOrigin ? {} : { dispatcher: guardedDispatcher() } as Record<string, unknown>),
    };
    if (outboundSigner && !unsigned) {
      try {
        const sigHeaders = await outboundSigner(target);
        if (sigHeaders) {
          // From hopHeaders, not fetchInit.headers: signing must not resurrect a credential the
          // cross-origin rule above just dropped.
          const headers = new Headers(hopHeaders);
          for (const [k, v] of Object.entries(sigHeaders)) headers.set(k, v);
          hopInit = { ...hopInit, headers };
        }
      } catch (err) { logger.warn('safeFetch: unsigned is fine — signing is additive, never a gate', { error: String(err) }); }
    }
    let resp: Response;
    try {
      // CodeQL js/request-forgery reports this call because `target` is caller-supplied: this function
      // exists to fetch an address its caller does not control (an OAuth client metadata URL, a link
      // to unfurl, a peer's base URL). The guard is above and per hop: the host allowlist, then
      // validateOutboundUrl, then guardedDispatcher(), which checks the address the socket opens to
      // (not used only for an origin the operator listed), and every redirect comes back through
      // this loop. The query has no model for that guard.
      resp = await fetch(target, hopInit);
    } catch (err) {
      // A refusal at connect time arrives as fetch's "fetch failed" with the reason as its cause.
      const refused = connectRefusal(err);
      if (refused) throw new Error(refused.message, { cause: err });
      throw err;
    }
    // A node that answered here is on the public internet: a later peerFetch to it stays guarded.
    if (toPeer && !operatorOrigin) reachedPublic(target);
    if (resp.status >= 300 && resp.status < 400 && resp.headers.has('location')) {
      const next = new URL(resp.headers.get('location') as string, target).toString();
      // THE BODY. Every hop repeated the method and the body, so an OAuth token call's client_secret
      // or refresh token went to whatever host a 302 named. fetch's own rule: 301 and 302 turn a POST
      // into a GET, 303 turns anything but GET and HEAD into a GET, and the body goes with it.
      const becomesGet = ((resp.status === 301 || resp.status === 302) && method === 'POST')
        || (resp.status === 303 && method !== 'GET' && method !== 'HEAD');
      if (becomesGet) {
        method = 'GET';
        body = undefined;
        const trimmed = new Headers(headers);
        trimmed.delete('content-type');
        trimmed.delete('content-length');
        headers = trimmed;
      } else if (body !== undefined && body !== null && hostOf(next) !== firstHost) {
        // 307 and 308 keep the body by definition. To the same host (http upgraded to https) that is
        // what the caller sent it to; to another host it is somebody's secret handed on, so refuse.
        throw new Error('Fetch blocked: a redirect to another host would resend the request body');
      } else if (body !== undefined && body !== null && new URL(target).protocol === 'https:' && new URL(next).protocol === 'http:') {
        // The same host, but the caller sent the body encrypted and this hop would send it as plain text.
        throw new Error('Fetch blocked: a redirect from https to http would resend the request body as plain text');
      }
      target = next;
      continue;
    }
    return resp;
  }
  throw new Error('Fetch blocked: too many redirects');
}
