/**
 * @file src/auth/pq-request.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The post-quantum half of a request from one node to another: an ML-DSA-65 signature
 *   over the whole request, in one header, beside whatever Ed25519 signature the request already
 *   carries in its own format.
 *
 *   WHY THE WHOLE REQUEST. A node signs each kind of message over its own text (the body fields of a
 *   replicate, the headers of a package request, a dozen formats). The ML-DSA-65 signature does not
 *   repeat each of them: it covers the method, the target host and path, a time, and the SHA-256 of
 *   the exact body bytes, which hold every field the Ed25519 signature covers. So one function on the
 *   sending side (utils/peer-fetch.ts, and the senders that use safeFetch: message-attachments/duplication.ts,
 *   federation/remote-templates.ts, the package requests through packages/peer/package-node-auth.ts
 *   signedPackageHeaders, and the sale requests in packages/sale/package-sale-client.ts) signs every message,
 *   and one check on the receiving side verifies any of them (decision of 2026-12-03, "A post-quantum
 *   signature is Ed25519 and ML-DSA-65 side by side, both must verify").
 *
 *   THE MESSAGE, lines joined by "\n": `aimeat-pq-request:v1`, the method in capitals, the target
 *   host as the request's Host header carries it (lower case), the path with its query, the
 *   timestamp (ISO 8601), and the lowercase hex SHA-256 of the body (of nothing for a request
 *   without one). The receiver reads the same from the request: Host must reach the node unchanged,
 *   which the deployment guide already requires (docs/operations/production-deployment.md).
 *
 *   THE KEY. The node's own ML-DSA-65 key (auth/node-pq-key.ts), filed here under its node id by
 *   initializeNode (auth/node-keys.ts). Before that, and in a process with no node key, nothing is
 *   signed and the request goes as it did before.
 * @structure PQ_SIGNATURE_HEADER · PQ_TIMESTAMP_HEADER · setRequestSigningKey · pqRequestMessage ·
 *   pqRequestHeaders(url, init) · checkPqRequest(req, publicKey) · spendPqSignature(req)
 * @usage
 *   const headers = { ...ownHeaders, ...pqRequestHeaders(url, { method: 'POST', body }) };
 *   const check = checkPqRequest(req, peer.pqPublicKey);   // { present, ok, reason }
 *   if (check.present && check.ok && !await spendPqSignature(req)) refuse('replayed');
 * @version-history
 *   v1.1.0 — 2026-12-14 — The signed host must be one of this node's own names (./own-host.ts), not
 *     only the Host header the sender wrote, and spendPqSignature makes a signature single-use, so a
 *     request signed for another node, or one sent twice, is refused (F-93f1a2fa79).
 *   v1.0.1 — 2026-12-04 — The description names every safeFetch sender: the package and sale requests
 *     had been left without the signature, and a repository that pinned a node's key refused them.
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import { createHash } from 'node:crypto';
import { mlDsaSign, mlDsaVerify, type NodeMlDsaKey } from './node-pq-key.js';
import { PerNode, sessionConfig } from './node-auth.js';
import { isOwnHost } from './own-host.js';
import { spendOnce } from '../services/ephemeral-claims.js';

export const PQ_SIGNATURE_HEADER = 'x-aimeat-pq-signature';
export const PQ_TIMESTAMP_HEADER = 'x-aimeat-pq-timestamp';

/** The time a signature may be from now, either way: the five minutes the Ed25519 formats allow. */
const WINDOW_MS = 5 * 60_000;

/**
 * The key each node's requests are signed with, filed under its node id (auth/node-auth.ts PerNode):
 * a process that serves two nodes, as the multi-node E2E suites do, signs each node's requests with
 * that node's own key, read for the node the code runs as.
 */
// process-local: nothing breaks; every process of a node files the same key, derived from the same node key, in initializeNode.
const signingKeys = new PerNode<Pick<NodeMlDsaKey, 'privateKey'> | null>('last');

/** The key `nodeId`'s requests to peers are signed with; null stops signing (a test, a process without a node key). */
export function setRequestSigningKey(key: Pick<NodeMlDsaKey, 'privateKey'> | null, nodeId?: string | null): void {
  signingKeys.set(key, nodeId);
}

/** The text an ML-DSA-65 request signature covers. */
export function pqRequestMessage(method: string, host: string, path: string, timestamp: string, body: Buffer): string {
  return [
    'aimeat-pq-request:v1', method.toUpperCase(), host.toLowerCase(), path, timestamp,
    createHash('sha256').update(body).digest('hex'),
  ].join('\n');
}

/** The body as bytes, when it is a kind this can hash; null for a stream or a form, which go unsigned. */
function bodyBytes(body: unknown): Buffer | null {
  if (body === undefined || body === null) return Buffer.alloc(0);
  if (typeof body === 'string') return Buffer.from(body, 'utf8');
  if (body instanceof Uint8Array) return Buffer.from(body);
  return null;
}

/**
 * The node a request says it comes from: its `x-source-node` header, or the sending node a body of
 * the federation formats names. Every node-to-node message names its sender; the signer uses it to
 * choose among the nodes this process serves.
 */
function namedSender(headers: unknown, bytes: Buffer): string | null {
  const h = new Headers(headers as ConstructorParameters<typeof Headers>[0]).get('x-source-node');
  if (h) return h;
  // The first sender field in the JSON text. It only chooses among the nodes of this process (one in
  // production), so a field read from the wrong level can do no more than fail that request's check.
  const m = /"(?:source_node|from_node_id|from_node|requesting_node|node_id)"\s*:\s*"([^"\\]{1,200})"/.exec(bytes.toString('utf8'));
  return m ? m[1] : null;
}

/**
 * The two headers that sign a request to `url` with the sending node's ML-DSA-65 key, or none when
 * the node has no key yet or the body is not text or bytes. The sending node is the one the request
 * names (namedSender) when this process serves it, else the node the code runs as.
 */
export function pqRequestHeaders(url: string, init: { method?: string; body?: unknown; headers?: unknown }, now = Date.now()): Record<string, string> {
  const bytes = bodyBytes(init.body);
  if (!bytes) return {};
  const signingKey = signingKeys.getFor(namedSender(init.headers, bytes));
  if (!signingKey) return {};
  const target = new URL(url);
  const timestamp = new Date(now).toISOString();
  const signature = mlDsaSign(signingKey, pqRequestMessage(init.method ?? 'GET', target.host, `${target.pathname}${target.search}`, timestamp, bytes));
  return { [PQ_SIGNATURE_HEADER]: signature, [PQ_TIMESTAMP_HEADER]: timestamp };
}

/** The parts of an arriving request the check reads. `rawBody` is kept by server.ts when the header is there. */
export interface PqSignedRequest {
  method: string;
  originalUrl: string;
  headers: Record<string, string | string[] | undefined>;
  rawBody?: Buffer;
  body?: unknown;
}

export type PqCheck = { present: false } | { present: true; ok: true } | { present: true; ok: false; reason: string };

const pick = (headers: PqSignedRequest['headers'], name: string): string | undefined => {
  const v = headers[name];
  return Array.isArray(v) ? v[0] : v;
};

/** Does the request carry an ML-DSA-65 signature header at all? */
export function carriesPqSignature(req: Pick<PqSignedRequest, 'headers'>): boolean {
  return typeof pick(req.headers, PQ_SIGNATURE_HEADER) === 'string';
}

/**
 * Check a request's ML-DSA-65 signature against `publicKey` (base64). `present: false` when the
 * request carries none; otherwise `ok`, or the reason it fails (a time outside five minutes, a
 * signature that does not verify over this request).
 */
export function checkPqRequest(req: PqSignedRequest, publicKey: string, now = Date.now()): PqCheck {
  const signature = pick(req.headers, PQ_SIGNATURE_HEADER);
  if (typeof signature !== 'string') return { present: false };
  const timestamp = pick(req.headers, PQ_TIMESTAMP_HEADER) ?? '';
  const at = Date.parse(timestamp);
  if (!Number.isFinite(at) || Math.abs(now - at) > WINDOW_MS) {
    return { present: true, ok: false, reason: 'The post-quantum signature\'s time is missing or outside the 5-minute window.' };
  }
  // The exact bytes when server.ts kept them; a body parsed without them is serialised back, which
  // is the same text for the JSON a node sends.
  const bytes = req.rawBody ?? (req.body !== undefined && req.body !== null && Object.keys(req.body as object).length ? Buffer.from(JSON.stringify(req.body), 'utf8') : Buffer.alloc(0));
  const host = pick(req.headers, 'host') ?? '';
  // The signed host must be this node's own name, not only the Host header the sender wrote: a
  // request signed for another node, sent here with that node's Host, verified as meant for this one.
  // A process that serves no registered node (a unit harness, the CLI) has no names to compare with.
  const config = sessionConfig();
  if (config && !isOwnHost(host, config)) {
    return { present: true, ok: false, reason: 'The post-quantum signature names another host than this node. A node signs a request for the node it sends it to.' };
  }
  if (!mlDsaVerify(publicKey, pqRequestMessage(req.method, host, req.originalUrl, timestamp, bytes), signature)) {
    return { present: true, ok: false, reason: 'The post-quantum signature does not verify over this request with the key this node holds for the sender.' };
  }
  return { present: true, ok: true };
}

/** The requests whose signature this process spent already: one request asked twice is not a replay. */
const spentOnRequest = new WeakSet<object>();

/**
 * Spend the ML-DSA-65 signature of a request that checkPqRequest answered ok: true the first time, on
 * every process of the node (services/ephemeral-claims.ts, kind 'pq-signature'), false for the same
 * signature again while its time can still be fresh. The spend lasts two windows from now, because a
 * time up to one window ahead is fresh until one window after itself. Asked after the signature
 * verified, so a forged request cannot use up a real one; the same request object asked again (a
 * route and the strategy before it) answers true.
 */
export async function spendPqSignature(req: PqSignedRequest, now = Date.now()): Promise<boolean> {
  if (spentOnRequest.has(req)) return true;
  const signature = pick(req.headers, PQ_SIGNATURE_HEADER);
  if (typeof signature !== 'string') return true;
  const key = createHash('sha256').update(Buffer.from(signature, 'base64')).digest('hex');
  const first = await spendOnce('pq-signature', key, now + 2 * WINDOW_MS, now);
  if (first) spentOnRequest.add(req);
  return first;
}
