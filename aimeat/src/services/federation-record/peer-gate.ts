/**
 * @file src/services/federation-record/peer-gate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Is this peer allowed through this door at all? One answer, so a new permission word
 *   cannot be enforced on seven doors and forgotten on the eighth.
 *
 *   Every inbound federation route had opened with the same four lines: find the peer by source node,
 *   refuse unless `status === 'active'`, refuse without a public key, verify the signature. Eight
 *   copies, and three of the doors behind them had no capability check of any kind — a peer that was
 *   active and signed could deliver messages, announce to every human on the node, and move morsels
 *   onto its ledger, whatever its tier said.
 *
 *   That is the shape the `contact` tier cannot survive. A tier promising "messages and nothing else"
 *   is a promise made at the doors, so the capability is checked HERE, once, and the caller is handed
 *   the peer only if it is genuinely entitled to be there.
 *
 *   ORDER MATTERS AND IS DELIBERATE. The capability is refused BEFORE the route reads the body,
 *   writes a row or credits a balance. Three defects in this codebase have had the same shape:
 *   bytes written before the name was claimed, a paywall standing down before comparing the
 *   coordinate, a response sent before the work it announced. A gate that runs after the effect is
 *   not a gate.
 *
 *   WHAT THIS DOES NOT DO: verify the signature. Each route signs a different canonical payload, and
 *   folding eight payload shapes into one helper would hide the thing most worth reading. The route
 *   keeps its own `verify()` call and uses `peer.publicKey` from the result.
 * @structure
 *   - peerTakesMessages() — the outbound check: may a message be sent to this peer
 *   - PeerCapability — the permission words a door can name
 *   - PeerGateResult — the peer, or the refusal to send
 *   - gatePeer() — find, check active, check the capability
 *   - directLinkRefusal() — a node that comes through a network, held to its direct link
 *   - selfNodeIdMessage() — the refusal for a peer under this node's own id
 * @usage
 *   const gate = gatePeer(peers, source_node, 'allowMessaging');
 *   if (!gate.ok) { res.status(gate.status).json(error(config.nodeId, gate.code, gate.message)); return; }
 *   // ...then verify the signature against gate.peer.publicKey
 * @version-history
 *   v1.8.0 — 2026-12-23 — A `depeering` peer whose grace is over is refused; WORK_STEP_PEERS and
 *     `graceRequired` for a step of work (security review portion 46).
 *   v1.7.0 — 2026-12-23 — directLinkRefusal(), moved from network/relay-receive.ts so that a member's
 *     download request meets it too (security review portion 47).
 *   v1.6.0 — 2026-12-23 — Where an active peer passes, one that is only marked down (degraded, offline,
 *     unreachable) passes too. Its message proves that it is up, and the sender read the refusal as
 *     final, so a message sent in the first minutes after a break was lost.
 *   v1.5.0 — 2026-10-29 — gatePeer() refuses a source node equal to the id of the node that owns the
 *     peer map (peer-registry.ts), whatever path put such a peer in it (secaudit2026oct26 round 8c,
 *     federation-07).
 *   v1.4.0 — 2026-10-27 — selfNodeIdMessage(): the one sentence every admission path gives a node id
 *     equal to this node's own (secaudit2026oct26).
 *   v1.3.0 — 2026-10-05 — gatePeer() takes `null` for a door that needs an active, keyed peer and no
 *     capability flag: the home node's answer to a federated sign-in (routes/federation-auth.ts),
 *     which had no peer check at all (secaudit 2026-10, D1).
 *   v1.2.0 — 2026-10-01 — peerTakesMessages(): the outbound check the message paths share (status and
 *     messaging flag), next to the inbound one.
 *   v1.1.0 — 2026-09-03 — `allowRouting` is out of the vocabulary. No door ever asked for it, so its
 *     refusal text had never been sent to anyone, and it pointed the wrong way: routing is the
 *     SENDER's policy, checked in routes/federation-sync/routing.ts against its own record of the
 *     target. A permission word enforced on no door does not exist. The flag itself is untouched.
 *   v1.0.0 — 2026-08-23 — Initial, with the contact tier: message/receipt/storage-grant, broadcast,
 *     settlement, presence, memory-list and templates each name a word now.
 */
import type { PeerInfo } from '../federation.js';
import { LIVENESS_RECOVERABLE, ownNodeIdOf } from '../peer/registry.js';

/**
 * The permission words an inbound door may require. Deliberately a subset of the peer's flags: the
 * ones that are not capabilities of a DOOR (peerMode, federationAuthScopes, supportUpstream) have no
 * business being asked for here, and leaving them out means a typo is a compile error.
 */
export type PeerCapability =
  | 'shareCatalogue'
  | 'replicateMemory'
  | 'allowMessaging'
  | 'allowBroadcast'
  | 'allowSettlement'
  | 'allowRouting';
// `allowRouting` LEFT this list on 2026-09-03 and came back the same week, and both moves were
// right. It went because no door asked for it, so its refusal had never been sent to anyone and it
// pointed the wrong way: routing is the SENDER's policy, decided in its own record of the target
// (routes/federation-sync/routing.ts). It is back because services/federation/relay-claim.ts is the door the
// removal named as the precondition — a peer now SIGNS a relay claim with its node key, so a
// receiver can tell a relayed call from a direct one and refuse the relationship rather than the
// caller. The word is enforced on a real door now, which is the only thing that ever made it exist.
// The historical note it replaced: It also pointed the wrong way: routing is decided by the SENDER, in its own record of the
// target (routes/federation-sync/routing.ts), not by the receiver of a relayed call. A permission
// word enforced on no door does not exist, so it is out of the vocabulary rather than left here
// implying a check that is not made. The flag itself is untouched: it is a real policy, just not an
// inbound one. Adding a receiving-side gate needs a SIGNED relay claim first — see the spec draft.

export type PeerGateResult =
  | { ok: true; peer: PeerInfo }
  | { ok: false; status: number; code: string; message: string };

/** What a refused capability is called to the peer. Never names the tier: a peer is told what it may
 *  not do here, not how this node has it filed. */
const DENIED: Record<PeerCapability, string> = {
  shareCatalogue: 'This peer may not read or sync the catalogue on this node',
  replicateMemory: 'This peer may not replicate memory to or from this node',
  allowMessaging: 'This peer may not deliver messages to this node',
  allowBroadcast: 'This peer may not broadcast to this node',
  allowSettlement: 'This peer may not settle balances on this node',
  // Named as a RELATIONSHIP, not as a permission of the original caller: a relayed call is
  // refused because of the link between the two nodes, and no credential the caller holds can
  // change that. Saying it any other way sends the end user looking for a fault of their own.
  allowRouting: 'This node does not accept relayed requests from that peer',
};

/**
 * Resolve the peer behind `sourceNode` and decide whether it may use a door requiring `capability`.
 *
 * A missing source node, an unknown peer and a peer that is parked or not admitted are one answer on purpose:
 * 403 FORBIDDEN, saying only that the caller is not an active peer here. Distinguishing them would
 * turn this route into a way to enumerate a node's federation partners, and the peer list of a node
 * running managed instances is its customer list.
 *
 * A missing public key is refused here rather than later, because every caller's next move is to
 * verify a signature against it and "no key on file" is not a verification failure.
 */
export function gatePeer(
  peers: Map<string, PeerInfo>,
  sourceNode: unknown,
  // null: the door needs an active peer with a key and no capability flag of its own (the home
  // node's answer to a federated sign-in, which checks the tier's ceiling itself).
  capability: PeerCapability | null,
  opts?: {
    /** Statuses accepted instead of the default `['active']`. Settlement passes `['active',
     *  'depeering']`, because money already owed must still land while a link is being taken down;
     *  every other door wants an active peer and should not pass this. */
    acceptStatuses?: readonly string[];
    /** A `depeering` peer passes only inside a grace whose end is stored and not over (a step of work). */
    graceRequired?: boolean;
  },
): PeerGateResult {
  const accept = opts?.acceptStatuses ?? ['active'];
  const forbidden = { ok: false as const, status: 403, code: 'FORBIDDEN', message: 'Source node is not an active peer' };

  if (typeof sourceNode !== 'string' || !sourceNode) return forbidden;
  // A peer speaks for the people of its node id, so a peer under this node's own id would speak for
  // every person here. Every admission path refuses that id; this refuses it at every door too, for
  // a row any other path wrote (secaudit2026oct26 round 8c).
  if (sourceNode === ownNodeIdOf(peers)) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: `${sourceNode} is this node's own id, so no peer uses it here.` };
  }
  const peer = [...peers.values()].find(p => p.nodeId === sourceNode);
  // `active` stands for every status that only says whether the peer answers: this node's last word on
  // a peer it could not reach is no refusal of a message the peer signs now. The status itself stays,
  // because nothing is verified yet; the peer's next heartbeat lifts it.
  const accepted = peer && (accept.includes(peer.status) || (accept.includes('active') && LIVENESS_RECOVERABLE.has(peer.status)));
  if (!accepted) return forbidden;
  // A peer the operator stopped passes in its grace. One whose end has passed is being removed: a
  // finished grace, or an emergency removal that stopped part way (peer-remove.ts, peer-end.ts).
  if (peer.status === 'depeering') {
    const end = peer.depeerGraceEnd ? Date.parse(peer.depeerGraceEnd) : NaN;
    if (Number.isNaN(end) ? opts?.graceRequired : end <= Date.now()) return forbidden;
  }

  // Absent means true for every capability except the ones a legacy row never had. The row mappers
  // already apply that default, so an undefined here is a peer built in memory by a caller that
  // forgot a flag — treat it as absent-means-allowed to match the stored rows rather than inventing
  // a third behaviour, and let the round-trip test hold the providers to it.
  if (capability && peer[capability] === false) {
    return { ok: false, status: 403, code: 'POLICY_DENIED', message: DENIED[capability] };
  }

  if (!peer.publicKey) {
    return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Peer has no public key on file for signature verification' };
  }

  return { ok: true, peer };
}

/**
 * Who may send a step of work: an active peer, and one the operator stopped, inside its grace, so that
 * open work is delivered and settled as agreed (Jouni, 2026-12-23). A new request from a stopped peer is
 * refused with its reason where the step is read (work/receive.ts). Used by the direct route
 * (routes/federation-sync/work.ts) and by a step that comes through a network's hub.
 */
export const WORK_STEP_PEERS = { acceptStatuses: ['active', 'depeering'], graceRequired: true } as const;

/**
 * A node that comes through a network, held to the direct link this node also has with it: a link the
 * operator parked, or one with `capability` off, stops what comes through the network as it stops what
 * comes over the link, and the hub cannot vouch for the node with a key other than the one pinned on
 * the link. Null when it may pass, and when this node has no link with it. Used by the relayed envelope
 * (network/relay-receive.ts) and the download request of a member (network/relay-attachments.ts).
 */
export function directLinkRefusal(
  peers: Map<string, PeerInfo>, node: string, publicKey: string, capability: PeerCapability,
  opts?: Parameters<typeof gatePeer>[3],
): Extract<PeerGateResult, { ok: false }> | null {
  if (![...peers.values()].some(p => p.nodeId === node)) return null;
  const gate = gatePeer(peers, node, capability, opts);
  if (!gate.ok) return gate;
  if (gate.peer.publicKey === publicKey) return null;
  return { ok: false, status: 403, code: 'KEY_MISMATCH', message: `${node} signs its direct link with another key than the one its network credential names.` };
}

/**
 * The refusal sentence for a peer under this node's own node id (400 SELF_NODE_ID). A peer speaks for
 * the people of its node id, so such a peer would speak for every person here; the introduction, the
 * key exchange, an approval and a direct add refuse it, and a stored one is not loaded
 * (secaudit2026oct26, peer-node-id-equal-to-own-node-id).
 */
export function selfNodeIdMessage(thisNodeId: string): string {
  return `${thisNodeId} is this node's own id, so it cannot be a peer here. Nothing was stored. A node joins under its own id.`;
}

/**
 * The OUTBOUND twin, for the message paths (message-delivery.ts, message-attachments/duplication.ts): whether a
 * message, a read receipt or an attachment request is sent to this peer. A link that is up, or up and
 * flaky, with messaging on. Anything else (not yet activated, approved and never switched on, leaving,
 * parked by the operator, down, or messaging off) is not sent to: a message is for a link the operator
 * keeps, and a conversation needs both directions of the flag (2026-10-01).
 */
export function peerTakesMessages(peer: PeerInfo): boolean {
  return (peer.status === 'active' || peer.status === 'degraded') && peer.allowMessaging !== false;
}
