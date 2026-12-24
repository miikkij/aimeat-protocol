/**
 * @file src/services/federation/network/member-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The second signature of a member's request to the hub of its network. The signature every
 *   version sends (signed-node-request.ts) is over the network's name, the member, the hub, the time and a
 *   nonce, so whoever saw one unused request could spend it on another route of that hub: a read turned into
 *   a leave. This one is over the method, the path and the body as well, in one more header beside the
 *   first, with the same key.
 *
 *   VERSIONS. A hub on an older version ignores the header. A member on an older version sends none and is
 *   taken as before. For a day after a member last sent one, the hub refuses its requests without it
 *   (hub-requests.ts REQUEST_SIGNED_HOLDS_MS), so a node put back to an older version is taken again a
 *   day later, or at once with a new code.
 *
 *   THE PATH is read from `/v1/` on, query included, so a hub that its proxy serves under a prefix reads
 *   the same one. The host is not in it: the first signature names the hub.
 * @structure REQUEST_SIGNATURE_HEADER · signMemberRequest() · requestSignature()
 * @usage
 *   const headers = await signMemberRequest(storage, config, m, { method: 'POST', url, body });
 *   await peerFetch(url, { method: 'POST', headers, body });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 47).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { SignedRequestView } from '../../../utils/request-context.js';
import { sign, verify } from '../../../auth/keypair.js';
import { signNodeRequest } from '../../signed-node-request.js';

export const REQUEST_SIGNATURE_HEADER = 'x-request-signature';

type Headers = Record<string, string | string[] | undefined>;
const pick = (headers: Headers, name: string): string => { const v = headers[name]; return (Array.isArray(v) ? v[0] : v) ?? ''; };

/** The text the signature covers. The parts of the first signature tie the two together. */
function requestText(headers: Headers, method: string, url: string, body: string | Buffer): string {
  const at = url.indexOf('/v1/');
  return [
    'aimeat-member-request:v1', pick(headers, 'x-source-node'), pick(headers, 'x-audience'), pick(headers, 'x-timestamp'), pick(headers, 'x-nonce'),
    method.toUpperCase(), at < 0 ? url : url.slice(at), createHash('sha256').update(body).digest('hex'),
  ].join('\n');
}

/** The headers of this node's request to the hub of `m`: both signatures, or none when the node has no key yet. */
export async function signMemberRequest(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, m: { network: string; hub: string }, request: { method: string; url: string; body?: string },
): Promise<Record<string, string>> {
  const headers = await signNodeRequest(storage, config, m.hub, { network: m.network });
  const key = await storage.getNodeKey();
  if (!key?.privateKey || !headers['x-signature']) return headers;
  return { ...headers, [REQUEST_SIGNATURE_HEADER]: await sign(key.privateKey, requestText(headers, request.method, request.url, request.body ?? '')) };
}

/** What an arriving request carries: no such signature, one that is this request's, or one that is not. */
export async function requestSignature(headers: Headers, publicKey: string, request: SignedRequestView | undefined): Promise<'absent' | 'valid' | 'invalid'> {
  const signature = pick(headers, REQUEST_SIGNATURE_HEADER);
  if (!signature) return 'absent';
  if (!request) return 'invalid';
  // The exact bytes, which server.ts keeps for a request with this header; a body read without them is
  // written out again, the same text for the JSON a node sends.
  const parsed = request.body !== undefined && request.body !== null && Object.keys(request.body as object).length ? JSON.stringify(request.body) : '';
  const text = requestText(headers, request.method, request.originalUrl, request.rawBody ?? parsed);
  return await verify(publicKey, text, signature) ? 'valid' : 'invalid';
}
