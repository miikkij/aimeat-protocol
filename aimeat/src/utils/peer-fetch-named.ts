/**
 * @file src/utils/peer-fetch-named.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One request to another node at an address that another party named: a hub or a member
 *   in a request, a partner hub in a network agreement, a member's address in its credential, an anchor.
 *
 *   WHY NOT peerFetch. peerFetch also reaches a peer on a private network, because the operator may place
 *   one there. It cannot tell that peer from a name whose owner changed what it answers: when the check
 *   finds a private address it connects without the guard. The operator did not place these
 *   addresses, so here a private address is refused at the check and again when the socket opens
 *   (safeFetch, utils/url-validator.ts). A home computer that joined this node is reached as before.
 *
 *   The answer, the timeout, the size limit and the ML-DSA-65 signature are peerFetch's own.
 * @structure peerFetchNamed(url, init, opts)
 * @usage
 *   const out = await peerFetchNamed(`${hubUrl}/v1/federation/peer/introduce`, { method: 'POST', body }, { timeoutMs });
 *   if (!out.ok) return refuse(out.message);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (code scanning 1936).
 */
import { safeFetch } from './url-validator.js';
import { PEER_ANSWER_MAX_BYTES, peerFailure, peerHeaders, readPeerAnswer, type PeerAnswer } from './peer-fetch.js';

/** peerFetch for an address the operator of this node did not place: never a private one. */
export async function peerFetchNamed(
  url: string, init: RequestInit = {},
  opts: { timeoutMs?: number; maxBytes?: number } = {},
): Promise<PeerAnswer> {
  const timeoutMs = opts.timeoutMs ?? 10_000;
  const headers = peerHeaders(url, init);
  let res: Response;
  try {
    res = await safeFetch(url, { ...init, headers, signal: init.signal ?? AbortSignal.timeout(timeoutMs), maxRedirects: 0, toPeer: true });
  } catch (err) {
    return peerFailure(err, timeoutMs);
  }
  return readPeerAnswer(res, opts.maxBytes ?? PEER_ANSWER_MAX_BYTES);
}
