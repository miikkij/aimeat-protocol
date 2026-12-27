/**
 * @file src/services/identity-record/move-wire.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node-to-node messages of a home move (federation phase 4, 4.2): how one is sent
 *   and how one is checked. Every message is a request signed by the sending node with its node key
 *   (services/signed-node-request.ts), over the message's kind, its request id and a hash of its
 *   body, and is taken only from an active peer of this node. What a message may do is the caller's
 *   check (move-home.ts, move-new.ts, moved-notice.ts); this module only says who sent it and that it
 *   is unchanged.
 *
 *   THE MESSAGES.
 *     move-request    new home to old home: the person asks to move here.
 *     move-confirmed  old home to new home: the person confirmed; the log, the agents and the morsels.
 *     move-records    new home to old home: the next page of the person's memory records.
 *     move-files      new home to old home: the next page of the person's files (move-files.ts).
 *     move-done       new home to old home: everything arrived.
 *     person-moved    old home to every peer: the person's new log.
 * @structure MOVE_KINDS · MoveMessage · moveBodyHash() · personMoveRefusal() · sendMove()
 * @usage
 *   const out = await sendMove(deps, peer, 'move-request', body);
 *   const checked = await personMoveRefusal(config, peers, req.headers, req.body);
 * @version-history
 *   v1.0.0 — 2026-12-14 — Initial (federation phase 4, 4.2).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { checkNodeRequest, signNodeRequest } from '../signed-node-request.js';
import { peerFetch } from '../../utils/peer-fetch.js';

export const MOVE_KINDS = ['move-request', 'move-confirmed', 'move-records', 'move-files', 'move-done', 'person-moved'] as const;
export type MoveKind = typeof MOVE_KINDS[number];

/** A checked message: the node that signed it, and its body. */
export interface MoveMessage { node: string; kind: MoveKind; body: Record<string, unknown> }

type Refusal = { ok: false; status: number; code: string; message: string };

/** SHA-256 of the body as JSON, hex: both sides get the same string, since JSON keeps the key order. */
export function moveBodyHash(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body ?? {})).digest('hex');
}

/** The route path each message is sent to. */
export const MOVE_PATHS: Record<MoveKind, string> = {
  'move-request': '/v1/federation/person/move-request',
  'move-confirmed': '/v1/federation/person/move-confirmed',
  'move-records': '/v1/federation/person/move-records',
  'move-files': '/v1/federation/person/move-files',
  'move-done': '/v1/federation/person/move-done',
  'person-moved': '/v1/federation/person/moved',
};

/**
 * Check a move message: signed by an active peer of this node with the key this node pinned for it,
 * over its kind, request id and body. Nothing is read from the body before the signature verified.
 */
export async function personMoveRefusal(
  config: Pick<AimeatConfig, 'nodeId'>, peers: ReadonlyMap<string, PeerInfo> | undefined,
  headers: Record<string, string | string[] | undefined>, body: unknown,
): Promise<{ ok: true; message: MoveMessage } | Refusal> {
  const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
  const kind = typeof b.kind === 'string' && (MOVE_KINDS as readonly string[]).includes(b.kind) ? b.kind as MoveKind : null;
  if (!kind) return { ok: false, status: 400, code: 'VALIDATION_ERROR', message: `A move message names its kind: ${MOVE_KINDS.join(', ')}.` };
  const requestId = typeof b.request_id === 'string' ? b.request_id : '';
  const checked = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: { kind, request_id: requestId, body_hash: moveBodyHash(b) },
    keyOf: (source) => {
      const peer = peers?.get(source);
      if (!peer || peer.status !== 'active' || !peer.publicKey) return { ok: false, status: 403, code: 'NOT_A_PEER', message: 'Only an active peer of this node sends a move message.' };
      return { publicKey: peer.publicKey, pqPublicKey: peer.pqPublicKey ?? null, pqPinnedAt: peer.pqPinnedAt ?? null };
    },
    missingMessage: 'A move message is signed by the node it comes from (x-source-node, x-timestamp, x-audience, x-nonce, x-signature).',
    badSignatureMessage: 'The move message is not signed with the key this node holds for that peer, or it changed on the way.',
  });
  if (!checked.ok) return checked;
  return { ok: true, message: { node: checked.nodeId, kind, body: b } };
}

/**
 * The largest answer a move message takes: a page of records (move-home.ts recordsPage, at most
 * 2 MB, or one record of the node's largest size with its JSON escaping).
 */
export const MOVE_ANSWER_MAX_BYTES = 8 * 1024 * 1024;

/** Send a move message to `peer`, signed by this node. Answers the peer's data, or the refusal. */
export async function sendMove(
  deps: { storage: Storage; config: Pick<AimeatConfig, 'nodeId' | 'federationTimeoutMs'> },
  peer: Pick<PeerInfo, 'nodeId' | 'url'>, kind: MoveKind, body: Record<string, unknown>,
): Promise<{ ok: true; data: Record<string, unknown> } | Refusal> {
  const full: Record<string, unknown> = { ...body, kind };
  const requestId = typeof full.request_id === 'string' ? full.request_id : '';
  const headers = await signNodeRequest(deps.storage, deps.config, peer.nodeId, { kind, request_id: requestId, body_hash: moveBodyHash(full) });
  if (!headers['x-signature']) return { ok: false, status: 503, code: 'NO_NODE_KEY', message: `${deps.config.nodeId} has no signing key yet.` };
  const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}${MOVE_PATHS[kind]}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...headers }, body: JSON.stringify(full),
  }, { timeoutMs: deps.config.federationTimeoutMs * 4, maxBytes: MOVE_ANSWER_MAX_BYTES });
  if (!answer.ok) return { ok: false, status: 502, code: 'NODE_UNREACHABLE', message: `${peer.nodeId} did not answer (${answer.reason}).` };
  const envelope = (answer.json ?? {}) as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
  if (answer.status >= 400 || !envelope.data) {
    return { ok: false, status: answer.status >= 400 ? answer.status : 502, code: envelope.error?.code ?? 'MOVE_REFUSED', message: envelope.error?.message ?? `${peer.nodeId} refused the move message.` };
  }
  return { ok: true, data: envelope.data };
}
