/**
 * @file src/services/federation-intake/relay-receive.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A member's half of a relayed envelope (federation phase 5.1): the hub's request is
 *   checked first, then the envelope itself (relay-envelope.ts openEnvelope), then the inside runs the
 *   same code a direct peer's message, read receipt or reaction does.
 *
 *   THE HUB'S REQUEST. Signed with the hub's node key over the network and the envelope id
 *   (signed-node-request.ts), checked against the hub key this node pinned when it joined that
 *   network: only a hub of a network this node is in may hand it an envelope. This is the one
 *   verifier of the 'network-relay' credential (auth/credential-strategies-node.ts).
 *
 *   A DIRECT LINK STILL COUNTS. When this node also holds a direct link with the sender, that link
 *   decides as it does for a direct message: parked, not active or with messaging off, the envelope is
 *   refused; and the sender's credential must name the key pinned on the link.
 *
 *   THE INSIDE. A message runs services/message/federated-intake.ts with the sender's node as the
 *   node that signed (the envelope's own signature, checked), and no direct peer; it meets the same
 *   count of 600 a minute per sending node. A receipt marks the message read; a reaction runs
 *   applyRemoteReaction. Nothing is written before every check of the envelope passed.
 * @structure relayRequestRefusal() · receiveRelayed() · RelayedFrom
 * @version-history
 *   2026-12-23 — A step of work passes from a node whose direct link is in its grace, as it does over the
 *     link itself (peer-gate.ts WORK_STEP_PEERS; security review portion 46).
 *   2026-12-23 — A relayed read receipt runs the check a direct one does (message/read-receipt-in.ts): it
 *     counts from the node the message went to (security review portion 48).
 *   2026-12-23 — A sender with no direct link is held to the key this node knows it by (node-keys.ts);
 *     the check against a direct link moved to peer-gate.ts directLinkRefusal; from what a hub kept only
 *     the kinds it keeps are run (security review portion 47).
 *   2026-12-22 — A read receipt's live event names the sender's mailbox (services/message-record/mailbox-change.ts).
 *   2026-12-16 — receiveRelayed opens an envelope the hub kept at the time the hub took it (opts.heldAt, federation phase B.4).
 *   v1.3.0 — 2026-12-15 — An envelope of type `work` runs the step of work between two servers it carries
 *     (services/federation/work/receive.ts); a direct link holds it to routed work (federation phase 5.3).
 *   v1.2.0 — 2026-12-15 — An envelope from a partner network comes from the hub of this node's own network,
 *     which it names as the receiver's (federation phase 5.2).
 *   v1.1.0 — 2026-12-15 — A sender this node also links to directly is held to that link and its pinned key (change-prover).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { success, error } from '../../middleware/envelope.js';
import { checkNodeRequest } from '../signed-node-request.js';
import { receiveFederatedMessage, type FederatedWireMessage } from '../message/federated-intake.js';
import { inboundMessageTooLarge, takeInboundMessage } from '../message-record/inbound-limits.js';
import { applyRemoteReaction } from '../message/reactions.js';
import { applyRemoteReadReceipt } from '../message/read-receipt-in.js';
import { getMembership, type Membership } from '../federation/network/store.js';
import { directLinkRefusal, WORK_STEP_PEERS } from '../federation-record/peer-gate.js';
import type { MembershipCredential } from '../federation/network/documents.js';
import { checkNodeKey, claimOf } from '../federation/network/node-keys.js';
import { openEnvelope, relayFlagOf } from '../federation/network/relay-envelope.js';
import { isKeptKind } from '../federation/network/relay-hold.js';
import { receiveWorkStep } from '../federation/work/receive.js';

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** The hub that handed the envelope over, as the 'network-relay' credential verified it. */
export interface RelayedFrom { membership: Membership }

/** The hub's signed request: a hub of a network this node belongs to, by the key pinned at the join. Nothing is written. */
export async function relayRequestRefusal(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, headers: Record<string, string | string[] | undefined>, body: unknown,
): Promise<({ ok: true } & RelayedFrom) | Refusal> {
  const env = (body as { envelope?: { id?: unknown; network?: unknown; hub?: unknown; to_network?: unknown; to_hub?: unknown } } | null)?.envelope;
  if (!env || typeof env.id !== 'string' || typeof env.network !== 'string' || typeof env.hub !== 'string') {
    return refuse(400, 'VALIDATION_ERROR', 'The body is { envelope } with an id, a network and its hub.');
  }
  // The hub that hands the envelope over is the hub of this node's own network: the sender's, or, for
  // an envelope from a partner network of an agreement, the one it names as the receiver's (phase 5.2).
  const network = typeof env.to_network === 'string' ? env.to_network : env.network;
  const hub = typeof env.to_hub === 'string' ? env.to_hub : env.hub;
  const membership = await getMembership(storage, network, hub);
  if (!membership) return refuse(404, 'NOT_A_MEMBER', `This node is not a member of the network "${network}" of ${hub}.`);
  const checked = await checkNodeRequest(headers, {
    thisNodeId: config.nodeId,
    fields: { network, envelope: env.id },
    keyOf: (source) => (source === membership.hub
      ? { publicKey: membership.hubPublicKey, pqPublicKey: membership.hubPqPublicKey ?? null }
      : refuse(403, 'NOT_THE_HUB', 'Only the hub of the envelope\'s network hands this node a relayed envelope.')),
    missingMessage: 'A relayed envelope comes in a request the hub signs (x-source-node, x-timestamp, x-signature).',
    badSignatureMessage: 'The request is not signed with the hub key this node holds for the network.',
  });
  if (!checked.ok) return checked;
  return { ok: true, membership };
}

/** Open the envelope and run its inside; answers the status and envelope to give the hub. */
/** The receiver a member's sync runs what the hub kept for it with (member.ts MemberDeps.receiveHeld, phase B.4). */
export function heldReceiver(deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }): (envelope: unknown, heldAt: number) => Promise<{ status: number }> {
  return (envelope, heldAt) => receiveRelayed(deps, envelope, { heldAt });
}

export async function receiveRelayed(
  deps: { config: AimeatConfig; storage: Storage; peers: Map<string, PeerInfo> }, envelope: unknown,
  /** `heldAt`: the time the hub kept it for this node, an envelope handed over later (federation phase B.4). */
  opts: { heldAt?: number } = {},
): Promise<{ status: number; body: unknown }> {
  const { config, storage, peers } = deps;
  const answer = (r: Refusal) => ({ status: r.status, body: error(config.nodeId, r.code, r.message) });
  // The time the hub names opens an envelope up to HOLD_DAYS old, so it opens only what a hub keeps: a
  // step of work has its own outbox (work/outbox.ts) and is refused here before it is opened.
  if (opts.heldAt !== undefined && !isKeptKind((envelope as { type?: unknown } | null)?.type)) {
    return answer(refuse(400, 'NOT_A_KEPT_KIND', 'A hub keeps messages, read receipts and reactions for a member. Anything else is run only when it arrives.'));
  }
  const directOf = (node: string) => [...peers.values()].find(p => p.nodeId === node);
  // A node with no direct link is known by the key node-keys.ts keeps for it, so the hub of one network
  // cannot speak for a member of another.
  const senderRefusal = async (sender: MembershipCredential, m: Membership): Promise<Refusal | null> => {
    if (directOf(sender.node_id)) return null;
    const key = await checkNodeKey({ storage, config, peers }, claimOf(sender, m));
    return key.ok ? null : key;
  };
  const opened = await openEnvelope({ storage, nodeId: config.nodeId, config, senderRefusal, ...(opts.heldAt !== undefined ? { now: opts.heldAt } : {}) }, envelope);
  if (!opened.ok) return answer(opened);
  const from = opened.envelope.from_node;
  // A node this node also holds a direct link with is held to that link (change-prover, phase 5.1): a
  // work step to the link's routed work, everything else to its messages (relayFlagOf).
  const linked = directLinkRefusal(peers, from, opened.sender.public_key, relayFlagOf(opened.envelope.type),
    opened.envelope.type === 'work' ? WORK_STEP_PEERS : undefined);
  if (linked) return answer(linked);
  const inside = opened.payload as Record<string, unknown> | null;
  if (!inside || typeof inside !== 'object') return answer(refuse(400, 'VALIDATION_ERROR', 'The envelope\'s inside is an object.'));

  if (opened.envelope.type === 'work') {
    // A step of work between two servers, read with the key the sender's credential names (federation phase 5.3).
    return receiveWorkStep({ config, storage, peers }, {
      node: from, publicKey: opened.sender.public_key, via: 'hub', network: opened.membership.network,
      ...(opened.envelope.agreement ? { agreement: opened.envelope.agreement } : {}),
    }, inside.step);
  }

  if (opened.envelope.type === 'message') {
    const message = inside.message as FederatedWireMessage | undefined;
    if (!message || typeof message.id !== 'string' || typeof message.senderGhii !== 'string' || typeof message.recipientGhii !== 'string') {
      return answer(refuse(400, 'VALIDATION_ERROR', 'A relayed message is { message: { id, senderGhii, recipientGhii, … } }.'));
    }
    const tooLarge = inboundMessageTooLarge(message);
    if (tooLarge) return answer(refuse(400, 'VALIDATION_ERROR', tooLarge));
    const counted = takeInboundMessage(from);
    if (!counted.ok) return answer(refuse(429, 'RATE_LIMITED', `${from} may deliver ${counted.limit} messages a minute here. Try again in ${counted.retryAfterSec} s.`));
    return receiveFederatedMessage({ config, storage, peers }, { sourceNode: from, message, peer: null });
  }
  if (opened.envelope.type === 'receipt') {
    if (typeof inside.message_id !== 'string' || inside.kind !== 'read') return answer(refuse(400, 'VALIDATION_ERROR', 'A relayed receipt is { message_id, kind: "read", read_at }.'));
    await applyRemoteReadReceipt(storage, from, inside.message_id, inside.read_at);
    return { status: 200, body: success(config.nodeId, { ok: true }) };
  }
  const out = await applyRemoteReaction({ config, storage, peers }, from, inside as Parameters<typeof applyRemoteReaction>[2]);
  if (!out.ok) return answer(refuse(out.status, out.code, out.message));
  return { status: 200, body: success(config.nodeId, { ok: true, changed: out.changed }) };
}
