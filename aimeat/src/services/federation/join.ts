/**
 * @file src/services/federation/join.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description This node asks another AIMEAT node to become its peer: the operator's join, from the admin
 *   route POST /v1/admin/federation/join and the MCP tool aimeat_admin_federation_join alike.
 *
 *   THE STEPS. Read the target's card (/.well-known/aimeat), introduce this node to it signed with the
 *   node's own key (the one this node's card publishes and every other federation message is signed with)
 *   and naming the target (audienceProof, which a node from 3.27.0 requires), and keep a local approved
 *   request with the tier this node gives the target. The target's operator approves the request on their
 *   Federation page (or it is approved at once under an open policy). Then the keys are exchanged: this
 *   node asks for a while (completeJoin), and the target's approval also calls this node's key exchange,
 *   which admits the target at the tier the local request names (routes/federation-peer/lifecycle.ts).
 *
 *   Every refusal says what to do next, because the person reading it is the operator or their AI, and a
 *   bare "introduction failed" is what left a join stuck with no way forward (2026-12-22).
 * @structure JOIN_TIERS · JoinTier · JoinDeps · JoinOut · joinNode() · completeJoin() · readApprovalStatus()
 * @usage const out = await joinNode({ config, storage, peers }, { url: 'https://aimeat.io', tier: 'contact' });
 * @version-history
 *   v1.2.0 — 2026-12-23 — A join the operator took back while the other node decided saves no peer:
 *     completeJoin reads its request again, and the wait stops (security review portion 46, F-720664c656).
 *     The target's own text is cut and named as its words, in `their_message` (F-9107d2a673).
 *   v1.1.0 — 2026-12-22 — The command aimeat join calls joinNode too: `background: false` leaves the
 *     wait and the key exchange to the caller, readApprovalStatus is one round of the wait, and
 *     completeJoin answers whether the peer was saved. A peer already in storage counts as a peer,
 *     also when this process's list does not have it (the command runs beside the node). A request id
 *     the target answers with updates a row here only when that row is the same node's request: a target
 *     answering with another node's waiting request id is refused, and that request stays waiting
 *     (change-prover run 2026-12-22, test/unit/federation-join-request-prover.test.ts).
 *   v1.0.0 — 2026-12-22 — Moved out of routes/admin/monitoring.ts, with three fixes: the node's own key
 *     signs the introduction (it was the environment's key, or a key made in memory and lost at a
 *     restart), the introduction names its target (every node from 3.27.0 refused it without), and the
 *     operator chooses the tier (it was always member).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { sign } from '../../auth/keypair.js';
import { audienceProof } from '../signed-node-request.js';
import { deriveTierFlags, type PeerTier } from '../federation-record/tiers.js';
import { performKeyExchange } from './helpers.js';
import { emitChange } from '../event-bus.js';
import { validateOutboundUrl, safeFetch, stripTrailingSlashes } from '../../utils/url-validator.js';
import { readJson } from '../../utils/read-capped.js';
import { isPeerId, peerCode, peerError, peerSays, peerWords } from '../../utils/peer-words.js';
import { logger } from '../../utils/logger.js';

/** The tiers an operator may give a node it joins; genesis is never asked for this way. */
export const JOIN_TIERS = ['contact', 'visiting', 'member'] as const;
export type JoinTier = (typeof JOIN_TIERS)[number];

/** A node card, an introduction answer or a join status: a few kilobytes (secaudit 2026-10, C6). */
const JOIN_ANSWER_MAX_BYTES = 256 * 1024;
const POLL_INTERVAL_MS = 10_000;
const MAX_POLL_DURATION_MS = 30 * 60_000;

export interface JoinDeps { config: AimeatConfig; storage: Storage; peers?: Map<string, PeerInfo> }
export type JoinOut =
  | { ok: true; body: { target_node_id: string; target_url: string; request_id: string; status: string; tier: JoinTier; message: string; /** The other node's own words, cut and named as its own. */ their_message?: string; next: string } }
  | { ok: false; status: number; code: string; message: string };

const refuse = (status: number, code: string, message: string): JoinOut => ({ ok: false, status, code, message });

/** Ask the node at `url` to become this node's peer, at `tier` on this side once it accepts. */
export async function joinNode(
  deps: JoinDeps, input: { url: unknown; role?: unknown; tier?: unknown; background?: boolean },
): Promise<JoinOut> {
  const { config, storage, peers } = deps;
  if (!input.url || typeof input.url !== 'string') return refuse(400, 'INVALID_INPUT', 'url is required: the other node\'s address, such as https://aimeat.io.');
  if (input.tier !== undefined && !(JOIN_TIERS as readonly unknown[]).includes(input.tier)) {
    return refuse(400, 'INVALID_INPUT', `tier is one of ${JOIN_TIERS.join(', ')}: contact for messages only, visiting for a trial, member for full work together.`);
  }
  const tier: JoinTier = (input.tier as JoinTier | undefined) ?? 'member';
  const role = input.role === 'operator' || input.role === 'contributor' ? input.role : 'contributor';
  // A scan, not /\/+$/: that pattern is quadratic on an address ending in many slashes.
  const targetUrl = stripTrailingSlashes(input.url);

  const ssrfCheck = await validateOutboundUrl(targetUrl);
  if (!ssrfCheck.valid) return refuse(400, 'INVALID_URL', `This address cannot be used: ${ssrfCheck.reason}. Give the other node's public https address.`);

  // 1. The target's card.
  let card: { node_id?: string; protocol?: string };
  try {
    // safeFetch, not fetch: the URL is the one the operator typed, checked above, and every redirect hop
    // is checked again (secaudit 2026-10, C6). The answer is read under a ceiling.
    const disc = await safeFetch(`${targetUrl}/.well-known/aimeat`, { signal: AbortSignal.timeout(10_000) });
    if (!disc.ok) throw new Error(`HTTP ${disc.status}`);
    card = ((await readJson(disc, JOIN_ANSWER_MAX_BYTES)) as { data?: typeof card }).data ?? {};
  } catch (e) {
    return refuse(502, 'DISCOVERY_FAILED', `${targetUrl} did not answer with an AIMEAT node card (${e instanceof Error ? e.message : String(e)}). Check the address and that the node is up.`);
  }
  if (card.protocol !== 'aimeat') return refuse(502, 'NOT_AIMEAT', `${targetUrl} is not an AIMEAT node: its card does not say protocol aimeat.`);
  if (!isPeerId(card.node_id)) return refuse(502, 'DISCOVERY_FAILED', `${targetUrl} names no node id on its card, so this node cannot say whom it introduces itself to.`);
  const targetNodeId = card.node_id;
  if (targetNodeId === config.nodeId) return refuse(400, 'SELF_NODE_ID', 'That address is this node itself.');
  if (peers?.has(targetNodeId) || await storage.getFederationPeer(targetNodeId)) {
    return refuse(409, 'ALREADY_PEER', `${targetNodeId} is already a peer of this node. Change its tier or switch it on on the Federation page, or with aimeat_admin_federation.`);
  }

  // 2. The node's own key, the one its card publishes.
  const nodeKey = await storage.getNodeKey();
  if (!nodeKey) return refuse(503, 'NODE_KEY_MISSING', 'This node has no key yet, so it cannot introduce itself. Try again in a minute.');

  // 3. The introduction, signed and naming its target.
  const timestamp = new Date().toISOString();
  const signed = `${config.nodeId}${config.baseUrl}${timestamp}`;
  const signature = await sign(nodeKey.privateKey, signed);
  const audience = await audienceProof(nodeKey.privateKey, signed, targetNodeId);
  let answer: { data?: { request_id?: string; status?: string; message?: string }; error?: { code?: string; message?: string } };
  let httpStatus: number;
  try {
    const r = await safeFetch(`${targetUrl}/v1/federation/peer/introduce`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        node_id: config.nodeId, node_url: config.baseUrl, node_type: config.nodeType, public_key: nodeKey.publicKey,
        role, message: '', signature, timestamp, ...audience,
      }),
      signal: AbortSignal.timeout(15_000),
    });
    httpStatus = r.status;
    answer = (await readJson(r, JOIN_ANSWER_MAX_BYTES)) as typeof answer;
  } catch (e) {
    return refuse(502, 'INTRODUCTION_FAILED', `${targetUrl} did not answer the introduction (${e instanceof Error ? e.message : String(e)}). Try again later.`);
  }
  if (httpStatus < 200 || httpStatus >= 300) {
    // The other node's code and words, cut and named as its own: an AI with operator tools reads this.
    const said = peerError(answer);
    return refuse(httpStatus === 429 ? 429 : 502, 'INTRODUCTION_REFUSED',
      `${targetNodeId} refused the introduction with ${said.code || `HTTP ${httpStatus}`}. ${peerSays(targetNodeId, said.message) || 'It gave no reason.'} ${refusalHint(said.code, config)}`);
  }
  if (answer.data?.request_id !== undefined && !isPeerId(answer.data.request_id)) {
    return refuse(502, 'INTRODUCTION_REFUSED', `${targetNodeId} answered with a request id no AIMEAT node gives, so nothing was saved. Tell its operator.`);
  }

  // 4. A local approved request, so this node recognises the target at the key exchange, with the tier
  // this node gives it (the key-exchange route admits at the request's tier; routes/federation-peer/lifecycle.ts).
  const requestId = answer.data?.request_id ?? `local-${Date.now()}`;
  const now = new Date().toISOString();
  // A join asked again while the first waits: the target answers with the same request, and this node keeps
  // one request for it, at the tier asked last. The id is the target's choice, so a row under it is updated
  // only when it is a request of that same node; a target answering with the id of another node's waiting
  // request would otherwise approve it, and the key exchange would admit that node with no operator's yes.
  const existing = await storage.getPeeringRequest(requestId);
  if (existing && existing.fromNodeId !== targetNodeId) {
    logger.warn('join: the target answered with the id of a request another node holds here; nothing was written', { targetUrl, targetNodeId, requestId, holder: existing.fromNodeId });
    return refuse(502, 'INTRODUCTION_REFUSED', `${targetNodeId} answered with a request id that another node's request holds on this node, so nothing was saved. Tell ${targetNodeId}'s operator; an AIMEAT node gives every request an id of its own.`);
  }
  if (existing) {
    await storage.updatePeeringRequest(requestId, { status: 'approved', tier, fromNodeUrl: targetUrl });
  } else {
    await storage.createPeeringRequest({
      id: requestId, fromNodeId: targetNodeId, fromNodeUrl: targetUrl, toNodeId: config.nodeId,
      status: 'approved', tier, createdAt: now, updatedAt: now,
    });
  }
  emitChange('config');
  const status = peerCode(answer.data?.status) || 'pending';
  // A caller that stays to the end (the command aimeat join, background: false) waits with
  // readApprovalStatus and calls completeJoin itself, so nothing is started here for it.
  if (input.background === false) return { ok: true, body: joinAnswer(config, targetNodeId, targetUrl, requestId, status, tier, answer.data?.message) };
  if (status === 'auto_approved') {
    // Answered as approved already, so a failure here is logged rather than reported (the answer is sent).
    void completeJoin(deps, targetUrl, targetNodeId, tier, requestId).catch((err: unknown) => {
      logger.error('join: the join was auto-approved but completing it failed', { targetUrl, targetNodeId, error: err instanceof Error ? err.message : String(err) });
    });
  } else {
    pollForApproval(deps, targetUrl, targetNodeId, requestId, tier);
  }
  return { ok: true, body: joinAnswer(config, targetNodeId, targetUrl, requestId, status, tier, answer.data?.message) };
}

/** The answer of a join the target took: what was sent and what happens next. */
function joinAnswer(
  config: AimeatConfig, targetNodeId: string, targetUrl: string, requestId: string, status: string, tier: JoinTier, message?: string,
): Extract<JoinOut, { ok: true }>['body'] {
  return {
    target_node_id: targetNodeId, target_url: targetUrl, request_id: requestId, status, tier,
    message: 'Introduction sent.',
    ...(peerWords(message) ? { their_message: peerSays(targetNodeId, message) } : {}),
    next: status === 'auto_approved'
      ? `${targetNodeId} accepted at once. The keys are being exchanged; the peer shows as active on the Federation page in a moment.`
      : `${targetNodeId}'s operator approves the request on their Federation page. When they do, the peer appears here as active at tier ${tier}. Tell them this node's id, ${config.nodeId}, so they know the request is yours.`,
  };
}

/** What the operator does about a refusal the target gave, by its code. */
function refusalHint(code: string | undefined, config: AimeatConfig): string {
  switch (code) {
    case 'AUDIENCE_REQUIRED': case 'WRONG_AUDIENCE': case 'UNAUTHORIZED': case 'INVALID_SIGNATURE': case 'MISSING_SIGNATURE':
      return 'This node\'s introduction was not accepted as signed; update this node to the newest version and try again.';
    case 'STALE_TIMESTAMP':
      return 'The two nodes\' clocks differ by more than five minutes: set this server\'s clock right and try again.';
    case 'PEER_HTTPS_REQUIRED':
      return `The other node takes an https address only, and this node's address is ${config.baseUrl}: set AIMEAT_BASE_URL to the public https address.`;
    case 'SELF_NODE_ID':
      return `The other node runs under the same node id, ${config.nodeId}; one of the two must have another id.`;
    case 'PEER_KEY_MISMATCH':
      return `The other node holds the id ${config.nodeId} under another key. Its operator frees it (DELETE /v1/federation/peers/${config.nodeId}?emergency=true) and you try again.`;
    case 'TOO_MANY_INTRODUCTIONS': case 'RATE_LIMITED':
      return 'Wait a few minutes and try again.';
    default:
      return 'Tell the other node\'s operator the code above; the reason is on their side.';
  }
}

/** Whether this node's own approval of the join still stands: removing the peer or the request takes it back. */
async function joinStillWanted(storage: Storage, requestId: string): Promise<boolean> {
  const status = (await storage.getPeeringRequest(requestId))?.status;
  return status === 'approved' || status === 'auto_approved';
}

/**
 * Save the target as a local peer once the keys are exchanged; true when the peer is saved. `requestId`
 * is the join this completes: when its request here is gone or no longer approved, the operator took the
 * join back while the other node decided, and nothing is saved.
 */
export async function completeJoin(
  deps: JoinDeps, targetUrl: string, targetNodeId: string, tier: PeerTier = 'member', requestId?: string,
): Promise<boolean> {
  const { config, storage, peers } = deps;
  const takenBack = async (): Promise<boolean> => {
    if (requestId === undefined || await joinStillWanted(storage, requestId)) return false;
    logger.info(`Join: the request to ${targetNodeId} was taken back on this node, so no peer was saved`, { targetUrl, requestId });
    return true;
  };
  if (await takenBack()) return false;
  // An existing peer is never replaced by a join: the id comes from the target's own card, and a target
  // claiming the id of a peer this node already has would take over its url and key.
  if (peers?.has(targetNodeId) || await storage.getFederationPeer(targetNodeId)) {
    logger.warn(`Join: ${targetNodeId} is already a peer of this node; nothing was changed`, { targetUrl });
    return false;
  }
  // The key first, the peer after: a peer saved active with no key took the first key any caller sent to
  // POST /v1/federation/key-exchange (that route checks rotation only against a key it has).
  const result = await performKeyExchange(targetUrl, config, storage, targetNodeId);
  if (!result.success || !result.peerPublicKey) {
    logger.warn(`Join: key exchange with ${targetNodeId} failed, so no peer was saved: ${result.error ?? 'no public key received'}`, { targetUrl });
    return false;
  }
  if (await takenBack()) return false;
  if (peers?.has(targetNodeId) || await storage.getFederationPeer(targetNodeId)) {
    logger.warn(`Join: ${targetNodeId} became a peer while the keys were exchanged; nothing was changed`, { targetUrl });
    return false;
  }
  const now = new Date().toISOString();
  const newPeer: PeerInfo = {
    nodeId: targetNodeId, url: targetUrl, publicKey: result.peerPublicKey, status: 'active', addedAt: now, lastSeen: now,
    ...deriveTierFlags(tier), tier,
  };
  if (peers) peers.set(targetNodeId, newPeer);
  await storage.saveFederationPeer(newPeer);
  logger.info(`Join complete: peer ${targetNodeId} added at tier ${tier} and keys exchanged`);
  emitChange('federation');
  return true;
}

/** One round of the wait: the status the target gives the request, or undefined when it did not answer. */
export async function readApprovalStatus(targetUrl: string, requestId: string): Promise<string | undefined> {
  const resp = await safeFetch(`${targetUrl}/v1/federation/peer/introduce/${encodeURIComponent(requestId)}/status`, { signal: AbortSignal.timeout(10_000) });
  if (!resp.ok) return undefined;
  return ((await readJson(resp, JOIN_ANSWER_MAX_BYTES)) as { data?: { status?: string } }).data?.status;
}

/** Ask the target for a while whether its operator approved; the target's own key exchange also completes it. */
function pollForApproval(deps: JoinDeps, targetUrl: string, targetNodeId: string, requestId: string, tier: PeerTier): void {
  const startedAt = Date.now();
  // process-local: a restart or a second process loses the poll; the target's key exchange on approval still completes the join.
  const timer = setInterval(async () => {
    if (Date.now() - startedAt > MAX_POLL_DURATION_MS) {
      clearInterval(timer);
      logger.warn(`Join poll for ${targetNodeId} ended after ${MAX_POLL_DURATION_MS / 60_000}min; the target's approval still completes it through its key exchange`);
      return;
    }
    try {
      if (!await joinStillWanted(deps.storage, requestId)) {
        clearInterval(timer);
        logger.info(`Join poll for ${targetNodeId} ended: the request was taken back on this node`, { requestId });
        return;
      }
      const status = await readApprovalStatus(targetUrl, requestId);
      if (status === 'approved' || status === 'auto_approved') {
        clearInterval(timer);
        logger.info(`Join request ${requestId} approved by ${targetNodeId}`);
        try {
          await completeJoin(deps, targetUrl, targetNodeId, tier, requestId);
        } catch (err) {
          logger.error('The join was approved but completing it failed. It will NOT be retried: the poll has stopped.', {
            requestId, targetUrl, targetNodeId, error: err instanceof Error ? err.message : String(err),
          });
        }
      } else if (status === 'rejected') {
        clearInterval(timer);
        logger.info(`Join request ${requestId} rejected by ${targetNodeId}`);
        await deps.storage.updatePeeringRequest(requestId, { status: 'rejected' });
        emitChange('federation');
      }
    } catch (err) {
      // A network error during the poll: the next round tries again.
      logger.warn('join: the approval poll continues after a failed round', { error: String(err) });
    }
  }, POLL_INTERVAL_MS);
}
