/**
 * @file src/services/message-delivery/delivery.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Cross-node delivery for human↔human direct messages. Signs an outbound message with
 *   the node Ed25519 key and POSTs it to the recipient node's federation receive endpoint; mirrors
 *   the signing/verification pattern used by memory replication. Also propagates read receipts and
 *   runs the retry job for messages that were queued while a peer was unreachable.
 * @structure
 *   - deliverDirectMessage(ctx, record) → 'delivered' | 'queued' | 'undeliverable'
 *   - sendReadReceipts(ctx, messages, readAt) — local update, or signed receipts to the senders' nodes
 *   - startMessageRetryJob(config, storage, peers) — periodic sweep (DECISION #6)
 * @usage import { deliverDirectMessage, startMessageRetryJob } from './delivery.js';
 * @version-history
 *   2026-12-27 -- A 409 AWAITING_ACCEPTANCE from the receiving node (a message of the sender waits there until
 *     the person accepts it) is undeliverable at once, direct and through a hub (consumer accounts phase 5).
 *   2026-12-25 -- The retry rounds are numbered, so every account's waiting messages have their turn
 *     (F-de32764715), and no read receipt is made for the reader's own sent message (F-a8093bfd30; security
 *     review portion 59).
 *   2026-12-24 -- A message written before a home computer joined under the recipient's node id is not sent to it; the sender is told.
 *   v1.13.0 -- 2026-12-22 -- An answer in a support ticket of another node travels with the id that node
 *     knows the ticket by (security review portion 32, F-d621a6466d). The read receipts of one thread are
 *     sent together, and the reader waits for other nodes at most one request timeout (F-6de19a768c).
 *   v1.12.0 -- 2026-12-16 -- A relayed message the hub keeps for an absent node (202 held) counts as delivered and is logged as held:<network> (federation phase B.4).
 *   v1.11.0 -- 2026-12-15 -- A message or read receipt for a node with no direct link goes through the hub of a network both are in (federation phase 5.1, deliverByRelay); a parked link is not gone round.
 *   v1.10.0 -- 2026-12-14 -- A sender that passes no peers (the welcome message, a help question, a fault report) is delivered through this node's live peer map (services/peer/registry.ts livePeersOf; phase 5, M4).
 *   v1.9.0 -- 2026-12-14 -- A 400 from the receiving node (a message over its limits, services/message-record/inbound-limits.ts) is undeliverable at once, not retried for a week (federation phase 5, M1).
 *   v1.8.0 -- 2026-12-14 -- A 410 RECIPIENT_MOVED from a moved person's old home: while it forwards, the message is delivered once to the new address it names; after that it is undeliverable with that address (federation phase 4).
 *   v1.7.0 -- 2026-11-04 -- The retry sweep runs in one node process per round (process-lease.ts claimedSweep; codebase analysis 2026-11-03, item HA 2.7).
 *   v1.6.0 -- 2026-10-17 -- The payload carries sentByAgent / sentByAgentName, the agent that sent the message in the sender's name.
 *   v1.5.0 -- 2026-10-06 -- A read receipt carries a delivery proof: the peer and the send time (deliveryProof; secaudit 2026-10 last items, D3).
 *   v1.4.0 -- 2026-10-06 -- A message names the peer it is for (audienceProof; secaudit 2026-10 follow-up, A7).
 *   v1.3.0 -- 2026-10-05 -- Requests to peer nodes go through peerFetch (utils/peer-fetch.ts): no redirect, a time limit, and the answer read under a ceiling (secaudit 2026-10, C6).
 *   v1.2.0 -- 2026-10-01 -- Messages and read receipts go only to a peer that is active or degraded
 *     (peerTakesMessages); a pending, approved, leaving or parked peer waits in the queue (incident
 *     outbound-federated-dm-read-receipt-and-attachment-grant-use--muptilp4). The plain fetch to the
 *     peer's url stays: it is the federation carve-out of security/outbound-fetch-exemptions.json
 *     (ruled 2026-07-10), and the peers a message reaches have an address an operator approved or the
 *     introduction checked; a peer a package path registers takes no messages.
 *   v1.1.0 -- 2026-10-01 -- A peer whose messaging is off gets no message, read receipt or attachment
 *     request from here: undeliverable, `peer_messaging_off`. Until then only the receiving route read
 *     the flag, so a packages-only peer (registered by a package grant, messaging off) still received
 *     every message addressed to someone at its node id (the peer-registration incident, finding F).
 *     A conversation needs both directions, so the flag now holds both.
 *   v1.0.0 -- 2026-06-16 -- Initial creation for user-to-user messaging (layer 3: federation delivery).
 */

import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage, DirectMessageRecord, MessageDeliveryLog } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { sign } from '../../auth/keypair.js';
import { audienceProof, deliveryProof } from '../signed-node-request.js';
import { ownerGhiiOf, parseGaiiLoose } from '../../utils/gaii.js';
import { deliveryTargetFor, LOCAL_TICKET_PREFIX } from '../../utils/messaging.js';
import { logger } from '../../utils/logger.js';
import { sweepReferenceAttachments } from '../message-attachments/duplication.js';
import { peerTakesMessages } from '../federation-record/peer-gate.js';
import { isHomePeer } from '../federation-record/tiers.js';
import { notify } from '../notify.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { claimedSweep } from '../process-lease.js';
import { livePeersOf } from '../peer/registry.js';
import { relaySend } from '../federation/network/relay-send.js';
import { emitMailboxChange } from '../message-record/mailbox-change.js';
import { AWAITING_ACCEPTANCE } from '../message-record/awaiting-acceptance.js';

export interface DeliveryCtx {
  config: AimeatConfig;
  storage: Storage;
  peers: Map<string, PeerInfo>;
}

/**
 * Did the receiving node refuse because a message of this sender waits there already, or the person
 * blocked them (account-limits.ts)? Not sent again by itself: the sender writes again once the person
 * has answered. Any other 409 stays in the queue, as before.
 */
const waitsForAcceptance = (answer: { status: number; json?: unknown }): boolean =>
  answer.status === 409 && (answer.json as { error?: { code?: unknown } } | undefined)?.error?.code === AWAITING_ACCEPTANCE;

/** Build the canonical signed payload for a message delivery. Key order MUST match the receiver.
 *  `recipientGhii` is the ACTUAL recipient (may be an agent/eco GAII) — preserved so the recipient node
 *  can store it and the agent can read its own DMs cross-node. `deliveryGhii` is the human GHII whose
 *  mailbox the copy lands in (the owner of an agent/eco recipient, or the recipient itself for a human),
 *  so the human still sees + gates the message. An older peer that ignores `deliveryGhii` falls back to
 *  `recipientGhii` as the mailbox owner (its receiver already parses owner+node from a GAII). */
function buildMessagePayload(config: AimeatConfig, record: DirectMessageRecord, deliveryGhii: string, farConversationId?: string) {
  return {
    source_node: config.nodeId,
    message: {
      id: record.id,
      // The id the RECEIVER knows the thread by: a support ticket from another node can have an id of
      // its own here (services/message/alias.ts), and the answer belongs beside the question there.
      conversationId: farConversationId ?? record.conversationId,
      subject: record.subject ?? null,
      senderGhii: record.senderGhii,
      recipientGhii: record.recipientGhii,
      deliveryGhii,
      body: record.body,
      attachments: record.attachments ?? null,
      interactive: record.interactive ?? null,
      broadcastId: record.broadcastId ?? null,
      respondable: record.respondable ?? null,
      replyToId: record.replyToId ?? null,
      // The agent that sent this in the sender's name. The receiving node keeps it only when the agent
      // belongs to the sender (routes/federation-sync/messaging.ts); an older node ignores both.
      sentByAgent: record.sentByAgent ?? null,
      sentByAgentName: record.sentByAgentName ?? null,
      createdAt: record.createdAt,
    },
    timestamp: new Date().toISOString(),
  };
}

/** The id `targetNode` knows this message's thread by, when the thread is a support ticket of that node
 *  that has an id of its own here (LOCAL_TICKET_PREFIX). Any other thread has one id on both nodes. */
async function farConversationIdOf(ctx: DeliveryCtx, record: DirectMessageRecord, targetNode: string): Promise<string | undefined> {
  if (!record.conversationId.startsWith(LOCAL_TICKET_PREFIX)) return undefined;
  const remote = (await ctx.storage.getConversation(record.conversationId))?.remote;
  return remote?.nodeId === targetNode ? remote.conversationId : undefined;
}

/**
 * The peer that is node `nodeId`: from the map the caller passed, else from this node's live map. A
 * sender with no request in hand (the welcome message, a help question) passes an empty map, and its
 * cross-node message waited for the retry job until 2026-12-14 (federation phase 5, M4).
 */
function peerForNode(peers: ReadonlyMap<string, PeerInfo>, nodeId: string, thisNodeId: string): PeerInfo | undefined {
  const find = (m: ReadonlyMap<string, PeerInfo>) => [...m.values()].find(p => p.nodeId === nodeId);
  return find(peers) ?? find(livePeersOf<PeerInfo>(thisNodeId) ?? new Map());
}

const WRITTEN_BEFORE_JOIN = 'written_before_join';

/** The sender hears that a message that waited for an unknown AIMEAT was not sent, and why. */
async function tellNotDelivered({ storage }: DeliveryCtx, record: DirectMessageRecord): Promise<void> {
  await notify(storage, ownerGhiiOf(record.ownerGhii), {
    type: 'message_not_delivered',
    title: 'A message was not delivered',
    body: `Your message to ${record.recipientGhii} waited because their AIMEAT was not known here. A home computer has now joined with that identifier, and the message was not sent to it. Send it again if you know whose computer it is.`,
    link: `/v1/profile#inbox/${record.conversationId}`,
    i18n: { key: 'message_not_delivered', vars: { to: record.recipientGhii } },
    messageId: record.id,
    accountSince: record.createdAt,
  }).catch(err => logger.warn('message delivery: the sender could not be told', { error: String(err) }));
}

/**
 * Attempt to deliver a queued outbound message to its recipient node. Updates the sender's copy
 * status and returns the outcome. Never throws.
 */
export async function deliverDirectMessage(
  ctx: DeliveryCtx, record: DirectMessageRecord, deliveryGhii: string = record.recipientGhii,
  /** A delivery already sent on from a moved recipient's old home: never sent on again. */
  hop = false,
): Promise<'delivered' | 'queued' | 'undeliverable'> {
  const { config, storage, peers } = ctx;
  const targetNode = parseGaiiLoose(deliveryGhii).node;
  const started = Date.now();

  // Operator telemetry — never carries content or participant identities, only routing/outcome.
  const log = (status: MessageDeliveryLog['status'], extra?: { httpStatus?: number; errorMessage?: string }) =>
    logDelivery(ctx, { messageId: record.id, origin: 'federation', targetNodeId: targetNode, status, latencyMs: Date.now() - started, ...extra });

  const peer = peerForNode(peers, targetNode, config.nodeId);
  if (!peer) {
    // No direct link: through the hub of a network both nodes are in (federation phase 5.1, V1).
    // No network knows the target either: queued for the retry job, as a missing peer always was.
    return deliverByRelay(ctx, record, deliveryGhii, targetNode, log);
  }
  // Written before this home computer joined, so it was meant for whoever the sender thought had the
  // id. An account holder let this computer in, not an operator, and it may be somebody else's.
  if (isHomePeer(peer) && Date.parse(record.createdAt) < Date.parse(peer.addedAt)) {
    await storage.updateMessageDeliveryStatus(record.id, 'undeliverable', { error: WRITTEN_BEFORE_JOIN });
    await log('undeliverable', { errorMessage: WRITTEN_BEFORE_JOIN });
    await tellNotDelivered(ctx, record);
    return 'undeliverable';
  }
  if (peer.status !== 'active' && peer.status !== 'degraded') {
    // Not a link that is up (unknown, pending, approved, leaving, parked, down): leave it queued; the
    // retry job tries again (no failure counted). Until 2026-10-01 only offline and unreachable were
    // held back, so a peer the operator had parked or was letting go still received messages. A link
    // the operator parked is this node's word, so it does not go round it through a hub either.
    await log('queued', { errorMessage: `peer_${peer.status}` });
    return 'queued';
  }

  // Messaging off is this node's word about the link, not a passing state: nothing is sent, and
  // nothing is queued to be sent later, because the retry job would send it the moment the flag moved.
  if (peer.allowMessaging === false) {
    await storage.updateMessageDeliveryStatus(record.id, 'undeliverable', { error: 'peer_messaging_off' });
    await log('undeliverable', { errorMessage: 'peer_messaging_off' });
    return 'undeliverable';
  }

  const nodeKey = await storage.getNodeKey();
  if (!nodeKey) { await log('queued', { errorMessage: 'no_node_key' }); return 'queued'; }

  const payload = buildMessagePayload(config, record, deliveryGhii, await farConversationIdOf(ctx, record, targetNode));
  const signed = JSON.stringify(payload);
  const signature = await sign(nodeKey.privateKey, signed);
  // The node it is for, with a second signature a peer on an older version ignores (A7).
  const audience = await audienceProof(nodeKey.privateKey, signed, peer.nodeId);

  try {
    const resp = await peerFetch(`${peer.url}/v1/federation/message`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-source-node': config.nodeId },
      body: JSON.stringify({ ...payload, signature, ...audience }),
    }, { timeoutMs: config.federationTimeoutMs });
    // Unreachable, a redirect, a timeout or an answer over the ceiling: kept queued, as a failed fetch was.
    if (!resp.ok) throw new Error(resp.message);
    if (resp.status >= 200 && resp.status < 300) {
      await storage.updateMessageDeliveryStatus(record.id, 'delivered', { deliveredAt: new Date().toISOString() });
      await log('delivered', { httpStatus: resp.status });
      return 'delivered';
    }
    if (resp.status === 410) {
      // The recipient moved their home (federation phase 4). While their old home forwards, the
      // message goes once to the new address, with the same id; after that it is undeliverable and
      // says where they are now.
      const answer = resp.json as { error?: { code?: string; details?: { moved_to?: unknown; forward?: unknown } } } | undefined;
      const to = answer?.error?.code === 'RECIPIENT_MOVED' && typeof answer.error.details?.moved_to === 'string' ? answer.error.details.moved_to : '';
      const target = to ? deliveryTargetFor(to) : '';
      if (to && answer?.error?.details?.forward === true && !hop && parseGaiiLoose(target).node !== targetNode) {
        await log('undeliverable', { httpStatus: resp.status, errorMessage: 'recipient_moved' });
        return deliverDirectMessage(ctx, { ...record, recipientGhii: to }, target, true);
      }
      const reason = to ? `recipient_moved:${to}` : 'gone';
      await storage.updateMessageDeliveryStatus(record.id, 'undeliverable', { error: reason });
      await log('undeliverable', { httpStatus: resp.status, errorMessage: reason });
      return 'undeliverable';
    }
    if (resp.status === 403 || resp.status === 400 || waitsForAcceptance(resp)) {
      // Recipient blocked the sender (or policy denied), or the message is over the receiver's limits
      // (services/message-record/inbound-limits.ts) — terminal, do not retry: the same bytes get the same answer.
      const reason = (resp.json as { error?: { code?: string } } | undefined)?.error?.code ?? 'rejected';
      await storage.updateMessageDeliveryStatus(record.id, 'undeliverable', { error: reason });
      await log('undeliverable', { httpStatus: resp.status, errorMessage: reason });
      return 'undeliverable';
    }
    // Transient remote error — keep queued for retry.
    await storage.updateMessageDeliveryStatus(record.id, 'queued', { error: `http_${resp.status}` });
    await log('queued', { httpStatus: resp.status, errorMessage: `http_${resp.status}` });
    return 'queued';
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'network_error';
    await storage.updateMessageDeliveryStatus(record.id, 'queued', { error: msg });
    await log('queued', { errorMessage: msg });
    return 'queued';
  }
}

/**
 * The message through a network's hub (services/federation/network/relay-send.ts), filed as a direct
 * delivery is: delivered on 2xx; undeliverable on a refusal the same bytes would get again (400, 403)
 * and on 410, whose new address a relayed send does not follow; queued for the retry job otherwise.
 */
async function deliverByRelay(
  ctx: DeliveryCtx, record: DirectMessageRecord, deliveryGhii: string, targetNode: string,
  log: (status: MessageDeliveryLog['status'], extra?: { httpStatus?: number; errorMessage?: string }) => Promise<void>,
): Promise<'delivered' | 'queued' | 'undeliverable'> {
  const { storage } = ctx;
  const { message } = buildMessagePayload(ctx.config, record, deliveryGhii, await farConversationIdOf(ctx, record, targetNode));
  const out = await relaySend(ctx, 'message', targetNode, { message });
  if (!out.route) { await log('queued', { errorMessage: 'no_peer' }); return 'queued'; }
  if (!out.ok) {
    await storage.updateMessageDeliveryStatus(record.id, 'queued', { error: `relay:${out.message}` });
    await log('queued', { errorMessage: `relay:${out.message}` });
    return 'queued';
  }
  if (out.status >= 200 && out.status < 300) {
    await storage.updateMessageDeliveryStatus(record.id, 'delivered', { deliveredAt: new Date().toISOString() });
    // 202 with `held`: the target is away and the hub keeps the envelope for it (relay-hold.ts). It is
    // not sent again from here: a new send is a new signature, and the person would get it twice.
    const held = (out.json as { data?: { held?: unknown } } | undefined)?.data?.held === true;
    await log('delivered', { httpStatus: out.status, errorMessage: `${held ? 'held' : 'relayed'}:${out.network}` });
    return 'delivered';
  }
  if (out.status === 400 || out.status === 403 || out.status === 410 || waitsForAcceptance(out)) {
    const reason = (out.json as { error?: { code?: string } } | undefined)?.error?.code ?? 'rejected';
    await storage.updateMessageDeliveryStatus(record.id, 'undeliverable', { error: reason });
    await log('undeliverable', { httpStatus: out.status, errorMessage: reason });
    return 'undeliverable';
  }
  await storage.updateMessageDeliveryStatus(record.id, 'queued', { error: `http_${out.status}` });
  await log('queued', { httpStatus: out.status, errorMessage: `http_${out.status}` });
  return 'queued';
}

/** Append a delivery-log row (best-effort; telemetry must never break delivery). */
export async function logDelivery(ctx: DeliveryCtx, entry: Omit<MessageDeliveryLog, 'id' | 'createdAt'>): Promise<void> {
  try {
    await ctx.storage.appendMessageDeliveryLog({ ...entry, id: randomUUID(), createdAt: new Date().toISOString() });
  } catch (err) { logger.warn('logDelivery: telemetry is best-effort', { error: String(err) }); }
}

/** Failed receipts in a row after which the rest for that node are left out: it does not answer now. */
const RECEIPT_FAILURES_BEFORE_STOP = 3;

/**
 * Tell the senders that these messages were read. A sender on this node is updated before this returns.
 * The receipts for other nodes go one after another per node, and the caller waits for them at most one
 * request timeout in all: a node that answers slowly holds up its own receipts, not the reader's page.
 * Best-effort — never throws for a receipt to another node.
 */
export async function sendReadReceipts(ctx: DeliveryCtx, messages: readonly DirectMessageRecord[], readAt: string): Promise<void> {
  const here: DirectMessageRecord[] = [];
  const byNode = new Map<string, DirectMessageRecord[]>();
  for (const m of messages) {
    // The reader's own sent copy: nobody read it, and a receipt would end its delivery.
    if (m.direction === 'outbound') continue;
    const node = parseGaiiLoose(m.senderGhii).node;
    if (node === ctx.config.nodeId) here.push(m);
    else byNode.set(node, [...(byNode.get(node) ?? []), m]);
  }
  for (const m of here) await ctx.storage.setMessageReadReceipt(m.id, readAt);
  emitMailboxChange(here.map(m => m.senderGhii));
  if (!byNode.size) return;

  const sending = Promise.all([...byNode].map(async ([node, list]) => {
    let failed = 0;
    for (const m of list) {
      failed = await receiptToNode(ctx, m, node, readAt) ? 0 : failed + 1;
      if (failed >= RECEIPT_FAILURES_BEFORE_STOP) return;
    }
  })).catch(err => { logger.warn('sendReadReceipts: continuing after a suppressed failure', { error: String(err) }); });
  let timer: ReturnType<typeof setTimeout> | undefined;
  await Promise.race([sending, new Promise<void>(done => { timer = setTimeout(done, ctx.config.federationTimeoutMs); })]);
  clearTimeout(timer);
}

/** One receipt to the sender's node: POST a signed receipt there. False when it did not arrive. */
async function receiptToNode(ctx: DeliveryCtx, message: DirectMessageRecord, senderNode: string, readAt: string): Promise<boolean> {
  const { config, storage, peers } = ctx;
  const peer = peerForNode(peers, senderNode, config.nodeId);
  if (!peer) {
    // No direct link: the receipt goes the way the message came, through a network's hub (phase 5.1).
    const out = await relaySend(ctx, 'receipt', senderNode, { message_id: message.id, kind: 'read', read_at: readAt });
    const arrived = out.route && out.ok && out.status < 300;
    if (out.route && !arrived) logger.warn('receiptToNode: the relayed receipt did not arrive', { node: senderNode });
    return arrived;
  }
  if (!peer.url || !peerTakesMessages(peer)) return false;
  const nodeKey = await storage.getNodeKey();
  if (!nodeKey) return false;
  const payload = { source_node: config.nodeId, message_id: message.id, kind: 'read' as const, timestamp: readAt };
  try {
    const signature = await sign(nodeKey.privateKey, JSON.stringify(payload));
    // The read time is not the send time: the delivery proof names the peer and the moment this goes out (D3).
    const proof = await deliveryProof(nodeKey.privateKey, JSON.stringify(payload), peer.nodeId);
    const sent = await peerFetch(`${peer.url}/v1/federation/message/receipt`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-source-node': config.nodeId },
      body: JSON.stringify({ ...payload, signature, ...proof }),
    }, { timeoutMs: config.federationTimeoutMs });
    if (!sent.ok) throw new Error(sent.message);
    return true;
  } catch (err) {
    /* best-effort: a lost read receipt only affects the sender's UI, not correctness */
    logger.warn('receiptToNode: continuing after a suppressed failure', { error: String(err) });
    return false;
  }
}

/**
 * Periodic retry of queued/failed outbound cross-node messages (DECISION #6). Only reachable peers
 * are attempted; messages older than the TTL are retired to `undeliverable`. Returns the interval
 * handle so the caller can clear it on shutdown.
 */
export function startMessageRetryJob(config: AimeatConfig, storage: Storage, peers: Map<string, PeerInfo>): ReturnType<typeof setInterval> {
  const ttlMs = config.messageRetryTtlHours * 3600_000;
  const ctx: DeliveryCtx = { config, storage, peers };
  // The number of the round, by which each account's messages take turns (storage/retry-turns.ts). From
  // the clock, so that node processes that share the rounds count the same way, and never the same
  // number twice.
  let round = 0;

  async function sweep(): Promise<void> {
    round = Math.max(round + 1, Math.floor(Date.now() / config.messageRetryIntervalMs));
    const turn = round;
    const pending = await storage.listOutboundForRetry(200, turn);
    const now = Date.now();
    for (const msg of pending) {
      // Only cross-node messages are deliverable here; local ones are delivered inline at send time.
      if (parseGaiiLoose(msg.recipientGhii).node === config.nodeId) continue;
      if (now - new Date(msg.createdAt).getTime() > ttlMs) {
        await storage.updateMessageDeliveryStatus(msg.id, 'undeliverable', { error: 'retry_ttl_expired' });
        continue;
      }
      await deliverDirectMessage(ctx, msg, deliveryTargetFor(msg.recipientGhii));
    }
    // Also re-attempt / expire held (reference) attachments on the recipient side (DECISION #10).
    await sweepReferenceAttachments(ctx, turn).catch(err => logger.error('attachment sweep failed', { error: (err as Error).message }));
    // Cap the delivery-telemetry log so it can't grow unbounded.
    await storage.pruneMessageDeliveryLogs(10000).catch(err => { logger.warn('sweep: continuing after a suppressed failure', { error: String(err) }); });
  }

  // One node process per round (process-lease.ts), so a queued message is not sent by two at once.
  return setInterval(claimedSweep(storage, config, 'message-retry', config.messageRetryIntervalMs, () => {
    sweep().catch(err => logger.error('message retry sweep failed', { error: (err as Error).message }));
  }), config.messageRetryIntervalMs);
}
