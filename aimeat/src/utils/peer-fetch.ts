/**
 * @file src/utils/peer-fetch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one fetch for a request to another node of the federation: a peer the operator
 *   linked, at the address its own card answered with.
 *
 *   WHY NOT safeFetch. safeFetch refuses private and loopback addresses, and a federation may run
 *   on a private network, so peer calls were written as bare fetch() calls, each listed in
 *   security/outbound-fetch-exemptions.json with the same sentence (34 of them). Each of those
 *   followed redirects, waited as long as the peer liked unless it set its own timeout, and read the
 *   whole answer with json() or text() (secaudit 2026-10, C6). A redirect is how a peer address
 *   becomes another address, which the operator never approved.
 *
 *   WHAT IT DOES. Refuses a redirect (`redirect: 'error'`), stops after `timeoutMs`, and hands back the
 *   status, the headers and the body read under `maxBytes` (utils/read-capped.ts). The caller adds
 *   its own Ed25519 signature, as each signed request type has its own message; this adds the
 *   ML-DSA-65 signature over the whole request beside it (auth/pq-request.ts), so every request to a
 *   peer carries the post-quantum half without each caller writing it.
 *
 *   AN ADDRESS ANOTHER PARTY NAMED goes through peerFetchNamed (utils/peer-fetch-named.ts), which never
 *   opens a private address. The parts both share are exported here.
 * @structure PEER_ANSWER_MAX_BYTES · PeerAnswer · peerHeaders(url, init) · peerFailure(err, timeoutMs) ·
 *   readPeerAnswer(res, maxBytes) · peerFetch(url, init, opts)
 * @usage
 *   const out = await peerFetch(`${peer.url}/v1/federation/card`, { headers }, { timeoutMs: 10_000 });
 *   if (!out.ok) return refuse(out.reason);
 *   const card = out.json;
 * @version-history
 *   2026-12-25 — neverConnected is exported: a publish asks the same question of its provider (portion 54).
 *   2026-12-24 — peerHeaders, peerFailure and readPeerAnswer taken out as they were, for peerFetchNamed. The
 *     addresses a request names go there, so code scanning 1884 no longer ends at this call (1936).
 *   2026-12-24 — A home computer's URL goes through the connection it holds open here (utils/home-route.ts).
 *   v1.4.0 — 2026-12-23 — A peer once reached at a public address is not reached at a private one later:
 *     its name could change what it answers and this node's heartbeat went to a host of the internal
 *     network (utils/public-origin.ts; security review portion 46, F-e9993a9110).
 *   v1.3.0 — 2026-12-23 — `notSent` says that no connection was made, so a caller knows the request had no effect
 *     (security review portion 46, F-e8f42fc428).
 *   v1.2.0 — 2026-12-16 — A peer whose address passes validateOutboundUrl connects through the
 *     connect-time guard (utils/outbound-connect-guard.ts), as safeFetch does: three callers take the
 *     address from a request, check it, and then connected with a second, unchecked lookup, so a name
 *     could answer a public address to the check and a private one to the connect (CodeQL 1884).
 *   v1.1.0 — 2026-12-03 — Adds the ML-DSA-65 request signature headers (auth/pq-request.ts).
 *   v1.0.0 — 2026-10-05 — Initial (secaudit 2026-10, C6).
 */
import { readBodyCapped } from './read-capped.js';
import { pqRequestHeaders } from '../auth/pq-request.js';
import { validateOutboundUrl } from './url-validator.js';
import { guardedDispatcher, connectRefusal } from './outbound-connect-guard.js';
import { isPublicOrigin, reachedPublic } from './public-origin.js';
import { homeFetch, homeIdOf } from './home-route.js';

/** The most of one answer this node reads from a peer: 4 MB, the outbound read ceiling. */
export const PEER_ANSWER_MAX_BYTES = 4 * 1024 * 1024;

export type PeerAnswer =
  | { ok: true; status: number; headers: Headers; text: string; json: unknown }
  | {
    ok: false; reason: 'unreachable' | 'redirect' | 'too-large' | 'timeout'; message: string; status?: number;
    /** No connection to the peer was made, so the request never reached it. Absent when it may have. */
    notSent?: true;
  };

/** What a connect that never opened reports: the peer got nothing. A reset or a closed socket is not here. */
const NOT_CONNECTED = new Set(['ECONNREFUSED', 'ENOTFOUND', 'EAI_AGAIN', 'EHOSTUNREACH', 'ENETUNREACH', 'UND_ERR_CONNECT_TIMEOUT']);

/** Did `err` happen before a connection was open? Every cause is read; several addresses fail as one AggregateError. */
export function neverConnected(err: unknown): boolean {
  let e = err as { code?: unknown; cause?: unknown } | undefined;
  for (let depth = 0; depth < 4 && e && typeof e === 'object'; depth++) {
    if (typeof e.code === 'string' && NOT_CONNECTED.has(e.code)) return true;
    e = e.cause as typeof e;
  }
  return false;
}

/** The caller's headers with the post-quantum half of a request to a peer (auth/pq-request.ts), over the whole request. */
export function peerHeaders(url: string, init: RequestInit): Headers {
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(pqRequestHeaders(url, { method: init.method, body: init.body, headers: init.headers }))) headers.set(k, v);
  return headers;
}

/** Why a request to a peer brought no answer. `refusedNote` is added when the connect-time guard refused the address. */
export function peerFailure(err: unknown, timeoutMs: number, refusedNote = ''): PeerAnswer {
  const e = err as { name?: string; message?: string; cause?: { message?: string } };
  if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
    return { ok: false, reason: 'timeout', message: `The peer did not answer within ${timeoutMs} ms.` };
  }
  const refused = connectRefusal(err);
  if (refused) return { ok: false, reason: 'unreachable', notSent: true, message: `${refused.message}${refusedNote}` };
  // fetch reports a refused redirect as a TypeError whose cause names it.
  if (/redirect/i.test(String(e?.cause?.message ?? err))) {
    return { ok: false, reason: 'redirect', message: 'The peer answered with a redirect, which a peer request does not follow.' };
  }
  // safeFetch refused the address before it connected.
  const notSent = neverConnected(err) || /^Fetch blocked: /.test(e?.message ?? '');
  return { ok: false, reason: 'unreachable', message: `The peer could not be reached: ${String(err).slice(0, 200)}`, ...(notSent ? { notSent: true as const } : {}) };
}

/** The peer's answer, its body read under `maxBytes`. */
export async function readPeerAnswer(res: Response, maxBytes: number): Promise<PeerAnswer> {
  const body = await readBodyCapped(res, maxBytes);
  if (body === null) {
    return { ok: false, reason: 'too-large', status: res.status, message: `The peer's answer passed ${maxBytes} bytes.` };
  }
  const text = body.toString('utf8');
  let json: unknown;
  // eslint-disable-next-line aimeat/no-silent-catch -- a body that is not JSON is answered as text: `json` undefined is the answer
  try { json = text ? JSON.parse(text) : undefined; } catch { json = undefined; }
  return { ok: true, status: res.status, headers: res.headers, text, json };
}

/**
 * One request to a peer node. `ok` is about the transport, not the status: a 404 from the peer is
 * `{ ok: true, status: 404 }`, so a caller reads the peer's own refusal. `json` is the parsed body,
 * or undefined when it is not JSON.
 */
export async function peerFetch(
  url: string, init: RequestInit = {},
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<PeerAnswer> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const headers = peerHeaders(url, init);
  // A peer whose address passes the outbound check connects through the connect-time guard, so the
  // name cannot answer a private address when the socket opens (DNS rebinding). A peer the operator
  // placed on a private network does not pass the check and connects as before. One this node has
  // reached at a public address stays guarded: its name may not lead to a private one now.
  // A home computer has no address: its request goes through the connection it holds open here.
  const home = homeIdOf(url) !== null;
  const publicNow = !home && (await validateOutboundUrl(url)).valid;
  const guarded = !home && (publicNow || isPublicOrigin(url));
  let res: Response;
  try {
    const signal = init.signal ?? AbortSignal.timeout(timeoutMs);
    if (home) res = await homeFetch(url, { ...init, headers, signal });
    else res = await fetch(url, {
      ...init, headers, redirect: 'error', signal,
      ...(guarded ? { dispatcher: guardedDispatcher() } as Record<string, unknown> : {}),
    });
  } catch (err) {
    return peerFailure(err, timeoutMs, publicNow ? ''
      : '. This peer had a public address before. If the peer moved to a private network, the operator saves its address again: PUT /v1/federation/peers/<node id> { "url": "…" }.');
  }
  if (publicNow) reachedPublic(url);
  return readPeerAnswer(res, opts.maxBytes ?? PEER_ANSWER_MAX_BYTES);
}
