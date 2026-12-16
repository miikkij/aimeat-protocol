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
 * @structure PEER_ANSWER_MAX_BYTES · PeerAnswer · peerFetch(url, init, opts)
 * @usage
 *   const out = await peerFetch(`${peer.url}/v1/federation/card`, { headers }, { timeoutMs: 10_000 });
 *   if (!out.ok) return refuse(out.reason);
 *   const card = out.json;
 * @version-history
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

/** The most of one answer this node reads from a peer: 4 MB, the outbound read ceiling. */
export const PEER_ANSWER_MAX_BYTES = 4 * 1024 * 1024;

export type PeerAnswer =
  | { ok: true; status: number; headers: Headers; text: string; json: unknown }
  | { ok: false; reason: 'unreachable' | 'redirect' | 'too-large' | 'timeout'; message: string; status?: number };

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
  // The post-quantum half of every request to a peer (auth/pq-request.ts), over the whole request.
  const headers = new Headers(init.headers);
  for (const [k, v] of Object.entries(pqRequestHeaders(url, { method: init.method, body: init.body, headers: init.headers }))) headers.set(k, v);
  // A peer whose address passes the outbound check connects through the connect-time guard, so the
  // name cannot answer a private address when the socket opens (DNS rebinding). A peer the operator
  // placed on a private network does not pass the check and connects as before.
  const guarded = (await validateOutboundUrl(url)).valid;
  let res: Response;
  try {
    // CodeQL js/request-forgery (code scanning 1884) reports this call because three callers pass an
    // address from a request body: a network agreement's partner hub, a hub to join, a member to
    // connect to. Each caller checks that address with validateOutboundUrl and reads the node's card
    // through safeFetch before it calls here, and the guard above holds the connect to the checked
    // addresses, so the alert is dismissed as a false positive with this reason.
    res = await fetch(url, {
      ...init, headers, redirect: 'error', signal: init.signal ?? AbortSignal.timeout(timeoutMs),
      ...(guarded ? { dispatcher: guardedDispatcher() } as Record<string, unknown> : {}),
    });
  } catch (err) {
    const e = err as { name?: string; cause?: { message?: string } };
    if (e?.name === 'TimeoutError' || e?.name === 'AbortError') {
      return { ok: false, reason: 'timeout', message: `The peer did not answer within ${timeoutMs} ms.` };
    }
    const refused = connectRefusal(err);
    if (refused) return { ok: false, reason: 'unreachable', message: refused.message };
    // fetch reports a refused redirect as a TypeError whose cause names it.
    if (/redirect/i.test(String(e?.cause?.message ?? err))) {
      return { ok: false, reason: 'redirect', message: 'The peer answered with a redirect, which a peer request does not follow.' };
    }
    return { ok: false, reason: 'unreachable', message: `The peer could not be reached: ${String(err).slice(0, 200)}` };
  }
  const maxBytes = opts.maxBytes ?? PEER_ANSWER_MAX_BYTES;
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
