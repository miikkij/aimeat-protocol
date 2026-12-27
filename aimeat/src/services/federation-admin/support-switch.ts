/**
 * @file src/services/federation-admin/support-switch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which peer answers this node's `support@operators`, changed in one place for
 *   PUT /v1/federation/peers/:nodeId (`support_upstream`), PUT /v1/federation/peers/:nodeId/support and
 *   aimeat_admin_federation_support_set, and what still waits for the server that answered before.
 *
 *   A WAITING MESSAGE STAYS WHERE IT WAS SENT. A message written while the support server was away is
 *   addressed to that server and waits in the retry job (services/message-delivery/delivery.ts). Pointing support
 *   at another server does not re-address it: its text was written to the first one. The operator who
 *   makes the change read nothing about it, so every change now answers how many messages wait, for
 *   which server, and until when each is tried (Jouni, 2026-12-24).
 *
 *   EVERY OTHER SERVER, NOT ONLY THE ONE THIS CALL TOOK THE FLAG FROM. An active support server is
 *   switched off in one call and the next one switched on in a second, so the second call would see no
 *   earlier server. The count is read from the messages: each waiting one to `support@<another node>`.
 * @structure SupportWaiting · supportUpstreamRefusal() · takeSupportFromOthers() · recordSupportMove() ·
 *   supportStanding() · setSupportUpstream()
 * @usage const out = await setSupportUpstream({ config, storage, peers }, 'aimeat-prod-002', true);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial: the rules moved unchanged from routes/federation-peer/peers.ts, with the
 *     count of waiting messages and a call of its own for an agent (Jouni, 2026-12-24).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { resolveSupportRoute, SUPPORT_LOCAL_PART } from '../message-record/support-route.js';
import { noteSupportUpstreamChoice } from '../federation/support-upstream.js';
import { isHomePeer } from '../federation-record/tiers.js';

/** Messages to support at one server that is not the one chosen now. */
export interface SupportWaiting {
  node_id: string;
  messages: number;
  /** When the oldest of them was written, and when that one is given up (messageRetryTtlHours). */
  oldest_at: string;
  oldest_given_up_at: string;
}

export interface SupportStanding {
  /** The peer that answers support here, or null when this node's own operators do. */
  support_answered_by: string | null;
  support_waiting: SupportWaiting[];
  /** One sentence an AI can say to the operator; null when nothing waits. */
  support_waiting_note: string | null;
}

interface Refusal { status: number; code: string; message: string }

/**
 * Why support cannot be pointed at `nodeId`, or null. One peer at most answers it: a support request
 * that goes to two servers serves neither. A peer that may not deliver messages here cannot answer,
 * and neither can a person's home computer.
 */
export function supportUpstreamRefusal(peers: ReadonlyMap<string, PeerInfo>, nodeId: string, allowMessaging: boolean | undefined): Refusal | null {
  // As PUT /v1/federation/peers/:nodeId answers: support for everyone here never goes to one person's computer.
  const named = peers.get(nodeId);
  if (named && isHomePeer(named)) {
    return { status: 409, code: 'HOME_COMPUTER', message: 'This is the home computer of a person with an account here, so it cannot answer support for this server. Choose another server.' };
  }
  const held = [...peers.values()].find(p => p.nodeId !== nodeId && p.status === 'active' && p.supportUpstream);
  if (held) {
    return { status: 409, code: 'ONE_UPSTREAM_ONLY', message: `Support on this node is already answered by ${held.nodeId}. Turn that off before pointing it here.` };
  }
  if (allowMessaging === false) {
    return { status: 409, code: 'MESSAGING_DISABLED', message: 'This peer may not deliver messages here, so it cannot answer support. Enable allow_messaging first.' };
  }
  return null;
}

/**
 * Take the support flag off every other peer in memory and answer which had it: a server that is down
 * or parked (an active one was refused above) does not take support back when it answers again.
 * Synchronous, so the caller commits its own peer in the same step and no request sees two answers.
 */
export function takeSupportFromOthers(peers: ReadonlyMap<string, PeerInfo>, nodeId: string): PeerInfo[] {
  const from = [...peers.values()].filter(p => p.nodeId !== nodeId && p.supportUpstream);
  for (const p of from) p.supportUpstream = false;
  return from;
}

/** Store what takeSupportFromOthers changed, and the operator's choice about each, which holds over a restart. */
export async function recordSupportMove(storage: Storage, config: AimeatConfig, from: readonly PeerInfo[]): Promise<void> {
  for (const p of from) {
    await storage.saveFederationPeer(p, { fields: ['supportUpstream'] });
    await noteSupportUpstreamChoice(storage, config, p.nodeId, false);
  }
}

/** Who answers support here now, and how many messages wait for any other server that was asked. */
export async function supportStanding(config: AimeatConfig, storage: Storage, peers: ReadonlyMap<string, PeerInfo>): Promise<SupportStanding> {
  const route = resolveSupportRoute(peers.values());
  const now = route.kind === 'upstream' ? route.nodeId : null;
  const prefix = `${SUPPORT_LOCAL_PART}@`;
  const waiting = (await storage.countOutboundWaiting(prefix))
    .map(w => ({ node: w.recipient.slice(prefix.length), ...w }))
    .filter(w => w.node !== '' && w.node !== now && w.node !== config.nodeId)
    .map((w): SupportWaiting => ({
      node_id: w.node, messages: w.count, oldest_at: w.oldestAt,
      oldest_given_up_at: new Date(Date.parse(w.oldestAt) + config.messageRetryTtlHours * 3600_000).toISOString(),
    }));
  return {
    support_answered_by: now,
    support_waiting: waiting,
    support_waiting_note: waiting.length === 0 ? null
      : `${waiting.map(w => `${w.messages} ${w.messages === 1 ? 'message' : 'messages'} to support still ${w.messages === 1 ? 'waits' : 'wait'} for ${w.node_id}`).join('; ')}. `
        + `A waiting message is sent only to the server it was written to, when that server answers, and is given up ${config.messageRetryTtlHours} hours after it was written. `
        + 'It does not move to the server chosen now: a person who needs an answer sooner writes again.',
  };
}

export type SetSupportResult =
  | { ok: true; view: { node_id: string; support_upstream: boolean } & SupportStanding }
  | ({ ok: false } & Refusal);

/**
 * Point this node's support at one peer, or take it back to this node's own operators. The one
 * implementation behind PUT /v1/federation/peers/:nodeId/support and aimeat_admin_federation_support_set.
 */
export async function setSupportUpstream(
  deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }, nodeId: string, on: unknown,
): Promise<SetSupportResult> {
  const { config, storage, peers } = deps;
  if (typeof on !== 'boolean') {
    return { ok: false, status: 400, code: 'INVALID_INPUT', message: '`support` is true (this peer answers support here) or false (it does not).' };
  }
  const peer = peers.get(nodeId);
  if (!peer) return { ok: false, status: 404, code: 'NOT_FOUND', message: `Peer not found: ${nodeId}` };
  const refused = on ? supportUpstreamRefusal(peers, nodeId, peer.allowMessaging) : null;
  if (refused) return { ok: false, ...refused };
  const from = on ? takeSupportFromOthers(peers, nodeId) : [];
  peer.supportUpstream = on;
  await recordSupportMove(storage, config, from);
  await storage.saveFederationPeer(peer, { fields: ['supportUpstream'] });
  await noteSupportUpstreamChoice(storage, config, nodeId, on);
  return { ok: true, view: { node_id: nodeId, support_upstream: on, ...await supportStanding(config, storage, peers) } };
}
