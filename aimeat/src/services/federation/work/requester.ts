/**
 * @file src/services/federation/work/requester.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The requester's home in work between two servers (federation phase 5.3, decisions V6,
 *   V7 and V8 of 2026-12-14). The person or agent asks for work from an agent of another server; this
 *   node holds the escrow, because the requester's balance is here, and the provider's server needs no
 *   member account and no balance for them.
 *
 *   ASKING. The pacing amount is read from the provider's server, where the action is published (GET
 *   /v1/actions/:gaii/:id, the public read). The escrow and this node's row are written in one
 *   transaction, and then the signed request goes out (send.ts). The provider's server checks the
 *   amount again: a changed one is refused (PRICE_CHANGED), and so is anything else it does not take.
 *   A refused or unanswered request cancels this node's row and returns the escrow, with the routing
 *   fee (§15).
 *
 *   THE STATUS COMES BACK. Every move the provider makes (accepted, started, rejected, delivered,
 *   cancelled) reaches this node as a signed step before the provider's server stores it: this node
 *   holds the escrow, so it moves first, and the provider's server follows its answer. A rejected or
 *   cancelled item returns the escrow here. A delivered one stores the output and settles: the toll
 *   leaves the requester's escrow as `federation_work_out`, owed to the provider's server until the
 *   two servers settle (phase 5.4), and the network fee is burned and shared as on one server.
 *
 *   THE RATING goes to the provider's server, where the provider's trust score is.
 * @structure providerAddress() · createRemoteWork() · receiveStatus() · tellProviderRating()
 * @version-history
 *   v1.4.0 — 2026-12-16 — The day budget counts forwarded calls beside agent work; workSpentToday() is shared with them (federation phase A.2).
 *   v1.3.0 — 2026-12-16 — A link that carries no routed work (a visiting-tier peer) is refused 403 POLICY_DENIED
 *     before the provider's server is asked its price or an escrow is held, as before phase 5.3 (nightly 2026-12-16).
 *   v1.2.0 — 2026-12-15 — The person's day budget for work from other servers (federation.work.budget) is read before a request (phase 5.4, P21).
 *   v1.1.0 — 2026-12-15 — A rating the provider's server does not take now is sent again later (outbox.ts; federation phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3; replaces the forward that no server took, M3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SignedWorkStep, WorkRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { calculateWorkCost, holdEscrow, returnEscrow, routingFee, settlePayment } from '../../morsel.js';
import { generateTrackingCode } from '../../../utils/tracking-code.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { stripTrailingSlashes, validateOutboundUrl } from '../../../utils/url-validator.js';
import { livePeersOf } from '../../peer/registry.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { recordWorkUsage } from './usage.js';
import { localAccountName, ownerGhiiOf } from '../../../utils/gaii.js';
import { identitiesActingFor } from '../../db/owner-identity.js';
import { findMember } from '../network/relay-send.js';
import { ackFor, signWorkStep, type WorkStatusMove, type WorkStep } from './wire.js';
import { sendWorkStep, linkRefusal } from './send.js';
import { enqueueWorkStep, waitsInOutbox } from './outbox.js';
import { withSettlementRoom } from '../../settlement-ceiling.js';
import { forwardSpentToday, useBudgetOf } from '../member-act/pacing.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
type Refusal = { error: string; status: number; code: string; details?: unknown };
type Answer = { status: number; body: unknown };

/**
 * The person's own record that limits work from other servers: the morsels their account (they and
 * their agents) may hold or spend on it in one UTC day. Absent: no limit. Written by the person or
 * their AI (aimeat_memory_write), read here before every request (federation phase 5.4, P21).
 */
export const WORK_BUDGET_KEY = 'federation.work.budget';

/** What the person `ownerGhii`'s agent work on other servers holds or spent today (UTC). */
export async function workSpentToday(storage: Storage, ownerGhii: string): Promise<number> {
  // The person is of this node, so their account name is local.
  const ownerName = localAccountName(ownerGhii);
  const since = new Date(Math.floor(Date.now() / 86_400_000) * 86_400_000).toISOString();
  const rows = await storage.listWorkByRequesters(await identitiesActingFor(storage, ownerName, ownerGhii));
  return rows
    .filter(w => w.federation?.side === 'requester' && w.createdAt >= since && !['cancelled', 'expired'].includes(w.status))
    .reduce((n, w) => n + (w.cost.total ?? 0), 0);
}

/**
 * A refusal when this request would take the requester's account past its day's budget, else null.
 * The budget covers agent work and forwarded calls together (federation phase A.2, member-act/pacing.ts).
 */
async function budgetRefusal(storage: Storage, requesterGaii: string, total: number): Promise<Refusal | null> {
  const ownerGhii = ownerGhiiOf(requesterGaii);
  const limit = await useBudgetOf(storage, ownerGhii);
  if (limit === null) return null;
  const spent = await workSpentToday(storage, ownerGhii) + await forwardSpentToday(storage, ownerGhii);
  if (spent + total <= limit) return null;
  return {
    error: `Your limit for work and use on other servers is ${limit} morsels a day (${WORK_BUDGET_KEY}); ${spent} are held or spent today, and this request needs ${total}. Nothing was held. Raise the limit or ask again tomorrow.`,
    status: 402, code: 'BUDGET_EXCEEDED', details: { morsels_per_day: limit, spent_today: spent, needed: total },
  };
}

/** The address of node `node`'s public routes: its direct link's, else the one its membership credential names. */
export async function providerAddress(deps: Deps, node: string): Promise<string | null> {
  const link = [...(deps.peers?.values() ?? []), ...(livePeersOf<PeerInfo>(deps.config.nodeId)?.values() ?? [])].find(p => p.nodeId === node);
  if (link) return stripTrailingSlashes(link.url);
  const found = await findMember(deps, node);
  return found ? stripTrailingSlashes(found.credential.node_url) : null;
}

/** The pacing amount of the provider's action, as its server publishes it; a refusal when it cannot be read. */
async function readToll(deps: Deps, node: string, provider: string, actionId: string): Promise<{ ok: true; toll: number } | ({ ok: false } & Refusal)> {
  const base = await providerAddress(deps, node);
  if (!base) {
    return { ok: false, status: 404, code: 'NO_ROUTE', error: `This server has no link with ${node} and shares no network with it whose rules let your roles work together.` };
  }
  const check = await validateOutboundUrl(base);
  if (!check.valid) return { ok: false, status: 400, code: 'INVALID_URL', error: `The address of ${node} is not one this server may reach: ${check.reason ?? 'blocked'}.` };
  const r = await peerFetch(`${base}/v1/actions/${encodeURIComponent(provider)}/${encodeURIComponent(actionId)}`, {}, { timeoutMs: deps.config.federationTimeoutMs });
  if (!r.ok) return { ok: false, status: 502, code: 'REMOTE_UNREACHABLE', error: `Remote node ${node} unreachable: ${r.message}` };
  if (r.status === 404) return { ok: false, status: 404, code: 'ACTION_NOT_FOUND', error: `${provider} publishes no action "${actionId}" on ${node}.` };
  const toll = (r.json as { data?: { pricing?: { toll_morsels?: unknown } } } | null)?.data?.pricing?.toll_morsels;
  if (r.status !== 200 || typeof toll !== 'number' || !Number.isInteger(toll) || toll < 0) {
    return { ok: false, status: 502, code: 'PEER_REFUSED', error: `${node} did not say what the action paces (HTTP ${r.status}).` };
  }
  return { ok: true, toll };
}

/**
 * Ask agent or person `body.provider_gaii` of node `providerNode` for work, in the name of
 * `requesterGaii` of this node. Answers the work item as stored here, or a refusal.
 */
export async function createRemoteWork(
  deps: Deps, requesterGaii: string, providerNode: string,
  body: { action_id: string; provider_gaii: string; input: Record<string, unknown>; ttl_hours?: number; callback_url?: string; priority?: 'low' | 'normal' | 'high' },
): Promise<{ work: WorkRecord } | Refusal> {
  const { storage, config } = deps;
  // A link that carries no routed work (a visiting-tier peer) is refused before its server is asked
  // anything or an escrow is held, as the forward before phase 5.3 refused it (nightly 2026-12-16).
  const refused = linkRefusal(deps, providerNode);
  if (refused) return { error: refused.message, status: refused.status, code: refused.code };
  const read = await readToll(deps, providerNode, body.provider_gaii, body.action_id);
  if (!read.ok) return { error: read.error, status: read.status, code: read.code };
  const toll = body.priority === 'high' ? read.toll * 2 : read.toll;
  const cost = calculateWorkCost(toll, config.burnRate);
  // The person's limit read and the hold written one at a time with every other such section in this
  // process (withSettlementRoom): two requests at once cannot both fit under the limit (change-prover run
  // of phase 5.4). Nothing in the section waits on the network.
  const held = await withSettlementRoom(async (): Promise<{ created: WorkRecord; trackingCode: string; request: SignedWorkStep; fee: ReturnType<typeof routingFee> } | Refusal> => {
    // The person's own limit on work from other servers, before anything is held (P21).
    const overBudget = await budgetRefusal(storage, requesterGaii, cost.total);
    if (overBudget) return overBudget;
    const now = new Date();
    const trackingCode = generateTrackingCode();
    const ttlExpiresAt = new Date(now.getTime() + (body.ttl_hours ?? 24) * 3600_000).toISOString();

    const request = await signWorkStep(storage, config.nodeId, {
      step: 'request', tracking_code: trackingCode, to_node: providerNode,
      action_id: body.action_id, requester: requesterGaii, provider: body.provider_gaii, input: body.input,
      ttl_expires_at: ttlExpiresAt, priority: body.priority ?? 'normal', toll,
    });
    if (!request) return { error: 'This node has no node key yet, so it cannot sign work for another server.', status: 503, code: 'NODE_KEY_MISSING' };

    // The 1-morsel routing fee (§15), taken as the request goes out and given back when no route is made.
    const fee = routingFee(storage, requesterGaii, { type: 'routing_fee', trackingCode });
    if (!(await fee.take())) return { error: 'Insufficient morsels for cross-node routing fee (1 morsel)', status: 402, code: 'INSUFFICIENT_MORSELS' };

    // The escrow and this node's row in ONE transaction (QA audit E6-03), before the request leaves.
    const created = await storage.transaction(async () => {
      if (!await holdEscrow(storage, requesterGaii, body.provider_gaii, trackingCode, cost.total)) return null;
      return storage.createWork({
        trackingCode, status: 'pending', actionId: body.action_id, providerGaii: body.provider_gaii, requesterGaii,
        input: body.input, cost, callbackUrl: body.callback_url, ttlExpiresAt,
        createdAt: now.toISOString(), updatedAt: now.toISOString(),
        federation: { side: 'requester', peerNode: providerNode, via: 'peer', steps: [request] },
      });
    });
    if (!created) {
      await fee.giveBack();
      const requester = await storage.getAgent(requesterGaii);
      return { error: `You need ${cost.total} morsels but have ${requester?.morselBalance ?? 0}`, status: 402, code: 'INSUFFICIENT_MORSELS', details: { required: cost.total, available: requester?.morselBalance ?? 0 } };
    }
    return { created, trackingCode, request, fee };
  });
  if ('error' in held) return held;
  const { created, trackingCode, request, fee } = held;

  const sent = await sendWorkStep(deps, providerNode, request);
  const undo = async (r: Refusal): Promise<Refusal> => {
    await storage.transaction(async () => {
      if (await storage.transitionWorkStatus(trackingCode, ['pending'], 'cancelled', new Date().toISOString())) await returnEscrow(storage, created);
    });
    await fee.giveBack();
    recordWorkUsage(created, 'requester', providerNode, r.status === 403 || r.status === 401 ? 'refused' : 'error', r.code, 'request');
    emitChange('work');
    return r;
  };
  if (!sent.ok) return undo({ error: sent.message, status: sent.status, code: sent.code });
  if (sent.status < 200 || sent.status >= 300 || !sent.ack) {
    const e = (sent.json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
    // 502, never the far node's own status: a client that ends its session on any 401 read the far
    // node's refusal as its own (decision 2026-10-16). The far status and answer are in details.
    return undo({
      error: `The provider's server refused the work request, so nothing was held here. ${e?.message ?? (sent.ack ? '' : 'Its answer carried no signed acknowledgement.')}`.trim(),
      status: 502, code: e?.code === 'PRICE_CHANGED' ? 'PRICE_CHANGED' : 'PEER_REFUSED',
      details: { routed_to: providerNode, peer_status: sent.status, peer_error: e ?? null },
    });
  }
  // Appended, not rewritten: the provider may have accepted already, and its step is in the row.
  await storage.appendWorkStep(trackingCode, sent.ack.signed, { via: sent.via, ...(sent.network ? { network: sent.network } : {}), ...(sent.agreement ? { agreement: sent.agreement } : {}) });
  recordWorkUsage(created, 'requester', providerNode, 'ok', '', 'request');
  emitChange('work');
  return { work: (await storage.getWork(trackingCode)) ?? created };
}

/** The statuses a move leaves from, and the status it reaches here. */
const MOVES: Record<WorkStatusMove, { from: string[]; to: string }> = {
  accepted: { from: ['pending'], to: 'accepted' },
  in_progress: { from: ['accepted'], to: 'in_progress' },
  rejected: { from: ['pending'], to: 'cancelled' },
  cancelled: { from: ['pending', 'accepted', 'in_progress'], to: 'cancelled' },
  delivered: { from: ['accepted', 'in_progress'], to: 'delivered' },
};

/**
 * A status step from the provider's server `fromNode` for a work item this node holds the escrow of.
 * This node moves first; the answer is its signed ack, or why it did not move (404 or 409 with the
 * status here, which the provider's server follows).
 */
export async function receiveStatus(deps: Deps, fromNode: string, step: WorkStep, signed: SignedWorkStep): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string, details?: unknown): Answer => ({ status, body: error(config.nodeId, code, message, undefined, details) });
  const work = await storage.getWork(step.tracking_code);
  if (!work || work.federation?.side !== 'requester' || work.federation.peerNode !== fromNode) {
    return refuse(404, 'NOT_FOUND', `This server holds no work ${step.tracking_code} asked of ${fromNode}.`);
  }
  const move = step.status ? MOVES[step.status] : undefined;
  if (!move) return refuse(400, 'VALIDATION_ERROR', 'A status step names accepted, in_progress, rejected, cancelled or delivered.');
  if (step.status === 'delivered' && step.output !== undefined && (typeof step.output !== 'object' || step.output === null || Array.isArray(step.output))) {
    return refuse(400, 'VALIDATION_ERROR', 'A delivered output is a JSON object.');
  }
  const at = new Date().toISOString();
  const moved = await storage.transaction(async () => {
    if (!await storage.transitionWorkStatus(work.trackingCode, move.from, move.to, at)) return false;
    if (move.to === 'cancelled') await returnEscrow(storage, work);
    if (move.to === 'delivered') {
      await settlePayment(storage, config, work, [], { providerElsewhere: fromNode });
      await storage.updateWork(work.trackingCode, {
        status: 'delivered', updatedAt: at,
        ...(step.output !== undefined ? { output: step.output } : {}),
        ...(step.metadata !== undefined ? { deliveryMetadata: step.metadata } : {}),
      });
    }
    return true;
  });
  const nowStatus = moved ? move.to : (await storage.getWork(work.trackingCode))?.status ?? 'unknown';
  // A step that arrives again after its move landed (the provider's server did not get the answer)
  // is answered with the ack again and changes nothing.
  if (!moved && nowStatus !== move.to) {
    return refuse(409, 'CONFLICT', `The work is ${nowStatus} here, so it cannot become ${move.to}.`, { status: nowStatus });
  }
  await storage.appendWorkStep(work.trackingCode, signed);
  const ack = await ackFor(storage, config.nodeId, step, nowStatus);
  if (ack) await storage.appendWorkStep(work.trackingCode, ack);
  if (moved) {
    recordWorkUsage(work, 'requester', fromNode, 'ok', '', step.status ?? '');
    if (work.callbackUrl && (move.to === 'delivered' || move.to === 'in_progress' || move.to === 'cancelled')) {
      const { fireWebhook } = await import('../../work/lifecycle.js');
      fireWebhook(work.callbackUrl, {
        event: `work.${move.to}`, tracking_code: work.trackingCode, status: move.to,
        ...(move.to === 'delivered' && step.output !== undefined ? { output: step.output } : {}),
        ...(move.to === 'delivered' && step.metadata !== undefined ? { metadata: step.metadata } : {}),
        timestamp: at,
      }, config.webhookMaxRetries);
    }
    emitChange('work');
  }
  return { status: 200, body: success(config.nodeId, { tracking_code: work.trackingCode, status: nowStatus, ack }) };
}

/** Tell the provider's server the rating given here; false when it could not be told. Never throws. */
export async function tellProviderRating(deps: Deps, work: WorkRecord, score: number, comment?: string): Promise<boolean> {
  const f = work.federation;
  if (!f || f.side !== 'requester') return true;
  try {
    const body = { step: 'rating' as const, tracking_code: work.trackingCode, to_node: f.peerNode, score, ...(comment ? { comment } : {}) };
    // An earlier move of this item waits in the outbox: this one goes after it, in order.
    if (await waitsInOutbox(deps.storage, work.trackingCode)) { await enqueueWorkStep(deps.storage, f.peerNode, body); return false; }
    const step = await signWorkStep(deps.storage, deps.config.nodeId, body);
    if (!step) return false;
    await deps.storage.appendWorkStep(work.trackingCode, step);
    const sent = await sendWorkStep(deps, f.peerNode, step);
    if (!sent.ok || sent.status >= 300 || !sent.ack) {
      logger.warn('The provider\'s server was not told the rating', { tracking_code: work.trackingCode, node: f.peerNode, status: sent.ok ? sent.status : sent.code });
      // Not reached, or a server error there: sent again later (outbox.ts); a refusal is not.
      if (!sent.ok || sent.status >= 500) await enqueueWorkStep(deps.storage, f.peerNode, body);
      return false;
    }
    await deps.storage.appendWorkStep(work.trackingCode, sent.ack.signed);
    return true;
  } catch (err) {
    logger.warn('The provider\'s server was not told the rating', { tracking_code: work.trackingCode, error: (err as Error).message });
    return false;
  }
}
