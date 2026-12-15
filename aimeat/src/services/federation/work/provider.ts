/**
 * @file src/services/federation/work/provider.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The provider's server in work between two servers (federation phase 5.3, decisions V6
 *   to V8 of 2026-12-14). A person or agent of another server asks an agent or person of this one for
 *   work; the request arrives signed by the requester's home (send.ts, wire.ts), and this node keeps a
 *   row of the item under the same tracking code. The provider sees it in their inbox and works it
 *   with the same routes and MCP tools as local work.
 *
 *   THE REQUEST. The requester must be of the node that signed it; the provider, the action and its
 *   pacing amount must be this node's as published; the two may not be one owner; the provider's
 *   queue has room; the pre_work_request hook agrees. The escrow is held at the requester's home, so
 *   this row holds none.
 *
 *   EVERY MOVE GOES HOME FIRST. The requester's home holds the escrow, so it moves first: accepting,
 *   starting, rejecting and delivering send the signed status step there (tellRequesterHome), and this
 *   node writes its own status only after the home's signed ack. When the home answers that the item
 *   is cancelled or expired there, or that it holds no such item, this node cancels its row too. A
 *   home that does not answer leaves both rows as they were, and the provider can try again.
 *
 *   THE DELIVERY credits the provider here with the toll, as `federation_work_earned` against the
 *   requester's server, after the home settled its side. Those morsels come from nothing until the two
 *   servers settle (phase 5.4), so the daily ceiling on morsels another server adds counts them
 *   (settlement-ceiling.ts), and a delivery past it is refused before anything moves.
 * @structure receiveRequest() · tellRequesterHome() · deliveryRoom() · creditDelivery() · receiveHomeCancel() · receiveRating()
 * @version-history
 *   v1.2.0 — 2026-12-15 — deliveryRoom also holds a network agreement's cap per period (federation phase 5.4).
 *   v1.1.0 — 2026-12-15 — receiveHomeCancel: the home ended the item (its party left), and this row is cancelled too (change-prover run).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SignedWorkStep, WorkRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { isIdentityShaped } from '../../local-identity.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { refuseWorkBetween } from '../../work/parties.js';
import { isWorkPayload } from '../../work/work-payload.js';
import { executeHooks } from '../../hooks.js';
import { emitChange } from '../../event-bus.js';
import { refreshTrustScore } from '../../trust.js';
import { settlementRoom, settlementRefusalMessage } from '../../settlement-ceiling.js';
import { ackFor, signWorkStep, type WorkStatusMove, type WorkStep } from './wire.js';
import { sendWorkStep } from './send.js';
import { recordWorkUsage } from './usage.js';
import { periodOf, settlementTermsOf } from './settlement.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
type Answer = { status: number; body: unknown };
type Refusal = { ok: false; status: number; code: string; message: string; details?: unknown };

const TRACKING_CODE = /^tc-\d{10,16}-[0-9a-f]{8}$/;
/** The longest a requester's home may ask the work to stay open, as one server allows (routes/work.ts ttl_hours). */
const MAX_TTL_MS = 30 * 24 * 3600_000;

/** A person or agent of this node who can provide work. */
async function providerExists(storage: Storage, nodeId: string, gaii: string): Promise<boolean> {
  if (await storage.getAgent(gaii)) return true;
  return !gaii.includes('#') && gaii.endsWith(`@${nodeId}`) && !!await storage.getGHII(gaii);
}

/**
 * A request step from the requester's home `fromNode`: checked as the header says, then stored as a
 * pending item of the provider. Answers the signed ack, or the refusal the home cancels its row on.
 */
export async function receiveRequest(
  deps: Deps, from: { node: string; via: 'peer' | 'hub'; network?: string; agreement?: string }, step: WorkStep, signed: SignedWorkStep,
): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string, details?: unknown): Answer => ({ status, body: error(config.nodeId, code, message, undefined, details) });
  const { tracking_code: tc, action_id, requester, provider, input, ttl_expires_at, toll } = step;
  if (!TRACKING_CODE.test(tc) || typeof action_id !== 'string' || !action_id || typeof requester !== 'string' || typeof provider !== 'string'
    || typeof toll !== 'number' || !Number.isInteger(toll) || toll < 0 || typeof ttl_expires_at !== 'string') {
    return refuse(400, 'VALIDATION_ERROR', 'A work request names its tracking code, action, requester, provider, toll and expiry.');
  }
  if (!isWorkPayload(input)) return refuse(400, 'VALIDATION_ERROR', 'The input of a work request is a JSON object.');
  // A node speaks for its own people only: the requester is of the node that signed the request.
  if (!isIdentityShaped(requester) || parseGaiiLoose(requester).node !== from.node) {
    return refuse(403, 'SENDER_NOT_OF_PEER', `The requester ${requester} is not on ${from.node}, the server that signed the request.`);
  }
  if (!isIdentityShaped(provider) || parseGaiiLoose(provider).node !== config.nodeId || !await providerExists(storage, config.nodeId, provider)) {
    return refuse(404, 'NOT_FOUND', `${provider} is not a person or agent of this server.`);
  }
  const between = refuseWorkBetween(requester, provider);
  if (between) return refuse(400, between.code, between.message);
  const expires = Date.parse(ttl_expires_at);
  if (!Number.isFinite(expires) || expires <= Date.now() || expires - Date.now() > MAX_TTL_MS) {
    return refuse(400, 'VALIDATION_ERROR', 'The work request expires in the future and within 30 days.');
  }
  const existing = await storage.getWork(tc);
  if (existing) return refuse(409, 'CONFLICT', `This server already holds a work item ${tc}.`);
  const action = await storage.getAction(action_id, provider);
  if (!action) return refuse(404, 'ACTION_NOT_FOUND', `${provider} publishes no action "${action_id}" here.`);
  const published = action.pricing.tollMorsels ?? 0;
  const expected = step.priority === 'high' ? published * 2 : published;
  if (toll !== expected) {
    return refuse(409, 'PRICE_CHANGED', `The action paces ${expected} morsels now, not ${toll}. Ask again.`, { toll: expected });
  }
  const open = (await storage.listWorkByProvider(provider)).filter(w => ['pending', 'accepted', 'in_progress'].includes(w.status)).length;
  if (open >= config.workQueueMaxPending) {
    return refuse(429, 'QUEUE_FULL', `Provider ${provider} has ${open} pending work items (max ${config.workQueueMaxPending})`);
  }
  const hook = await executeHooks(config, storage, 'pre_work_request', { requester_gaii: requester, action_id, provider_gaii: provider });
  if (!hook.allowed) return refuse(403, 'HOOK_REJECTED', hook.reason ?? 'Work request denied by extension hook');

  const now = new Date().toISOString();
  const ack = await ackFor(storage, config.nodeId, step, 'pending');
  if (!ack) return refuse(503, 'NODE_KEY_MISSING', 'This server has no node key yet.');
  const work = await storage.createWork({
    trackingCode: tc, status: 'pending', actionId: action_id, providerGaii: provider, requesterGaii: requester,
    input: input as Record<string, unknown>,
    // The pacing amount the requester's home holds; nothing is held here (inEscrow 0).
    cost: { toll, networkFee: 0, total: toll, inEscrow: 0 },
    ttlExpiresAt: new Date(expires).toISOString(), createdAt: now, updatedAt: now,
    federation: { side: 'provider', peerNode: from.node, via: from.via, ...(from.network ? { network: from.network } : {}), ...(from.agreement ? { agreement: from.agreement } : {}), steps: [signed, ack] },
  });
  recordWorkUsage(work, 'provider', from.node, 'ok', '', 'request');
  emitChange('work');
  return { status: 201, body: success(config.nodeId, { tracking_code: tc, status: 'pending', ack }) };
}

/**
 * Tell the requester's home that this node's provider moves work item `work` to `move.status`, and
 * read its answer. Ok with the home's ack; otherwise the refusal to give the provider. When the home
 * no longer holds the item open, this node's row is cancelled too.
 */
export async function tellRequesterHome(
  deps: Deps, work: WorkRecord,
  move: { status: WorkStatusMove; output?: Record<string, unknown>; metadata?: unknown; reason?: string },
): Promise<{ ok: true } | Refusal> {
  const { storage, config } = deps;
  const f = work.federation;
  if (!f || f.side !== 'provider') return { ok: true };
  const step = await signWorkStep(storage, config.nodeId, {
    step: 'status', tracking_code: work.trackingCode, to_node: f.peerNode, status: move.status,
    ...(move.output !== undefined ? { output: move.output } : {}),
    ...(move.metadata !== undefined ? { metadata: move.metadata } : {}),
    ...(move.reason ? { reason: move.reason } : {}),
  });
  if (!step) return { ok: false, status: 503, code: 'NODE_KEY_MISSING', message: 'This server has no node key yet.' };
  const sent = await sendWorkStep(deps, f.peerNode, step);
  if (!sent.ok) {
    recordWorkUsage(work, 'provider', f.peerNode, 'error', sent.code, move.status);
    return { ok: false, status: 502, code: 'REQUESTER_HOME_UNREACHABLE', message: `The requester's server ${f.peerNode} could not be told, so nothing changed: ${sent.message} Try again later.` };
  }
  const answer = sent.json as { error?: { code?: string; message?: string; details?: { status?: unknown } } } | null;
  const homeStatus = typeof answer?.error?.details?.status === 'string' ? answer.error.details.status : '';
  if (sent.status === 404 || ['cancelled', 'expired'].includes(homeStatus)) {
    // The home no longer holds it open: it returned the escrow there, and this row follows.
    await storage.transitionWorkStatus(work.trackingCode, ['pending', 'accepted', 'in_progress'], 'cancelled', new Date().toISOString());
    emitChange('work');
    return { ok: false, status: 409, code: 'CONFLICT', message: `The requester's server ${f.peerNode} no longer holds this work open (${homeStatus || 'not found'}), so it was cancelled here too.` };
  }
  if (sent.status >= 300 || !sent.ack) {
    recordWorkUsage(work, 'provider', f.peerNode, 'refused', answer?.error?.code ?? `http_${sent.status}`, move.status);
    return { ok: false, status: sent.status >= 400 && sent.status < 500 ? sent.status : 502, code: answer?.error?.code ?? 'PEER_REFUSED', message: `The requester's server ${f.peerNode} did not take the step: ${answer?.error?.message ?? 'its answer carried no signed acknowledgement'}.` };
  }
  await storage.appendWorkStep(work.trackingCode, step);
  await storage.appendWorkStep(work.trackingCode, sent.ack.signed);
  recordWorkUsage(work, 'provider', f.peerNode, 'ok', '', move.status);
  return { ok: true };
}

/**
 * Whether the daily ceiling on morsels another server adds leaves room for this delivery's toll, and,
 * for work across a network agreement that names a cap, the agreement's cap for the period (phase 5.4).
 */
export async function deliveryRoom(deps: Deps, work: WorkRecord): Promise<{ ok: true } | Refusal> {
  const f = work.federation;
  if (!f || f.side !== 'provider' || work.cost.toll <= 0) return { ok: true };
  const room = await settlementRoom(deps.config, deps.storage, f.peerNode, work.cost.toll);
  if (!room.ok) return { ok: false, status: 429, code: 'QUOTA_EXCEEDED', message: settlementRefusalMessage(room, work.cost.toll) };
  if (f.agreement) {
    const terms = await settlementTermsOf(deps.storage, f.agreement);
    if (terms.cap_morsels !== undefined) {
      const period = periodOf(terms.period_days);
      const used = await deps.storage.sumTransactionsSince(['federation_work_earned'], period.start, f.peerNode);
      if (used + work.cost.toll > terms.cap_morsels) {
        return { ok: false, status: 429, code: 'AGREEMENT_CAP', message: `The network agreement allows ${terms.cap_morsels} morsels a period for work ${f.peerNode} asked for; ${used} were credited since ${period.start.slice(0, 10)}. Nothing moved; deliver after ${period.end.slice(0, 10)}, or the two hubs agree a larger cap.`, details: { cap_morsels: terms.cap_morsels, used, period_end: period.end } };
      }
    }
  }
  return { ok: true };
}

/** The provider's toll, credited here against the requester's server. Call inside the delivery's transaction. */
export async function creditDelivery(storage: Storage, work: WorkRecord): Promise<void> {
  const f = work.federation;
  if (!f || f.side !== 'provider' || work.cost.toll <= 0) return;
  if (!await storage.creditBalance(work.providerGaii, work.cost.toll)) return;
  await storage.addTransaction({
    id: `tx-${randomUUID()}`, gaii: work.providerGaii, type: 'federation_work_earned', amount: work.cost.toll,
    // The other server, which the per-server settlement ceiling counts by; the requester is on the work item.
    counterpartyGaii: f.peerNode, trackingCode: work.trackingCode, timestamp: new Date().toISOString(),
  });
}

/**
 * A `cancelled` status step from the requester's home: the item ended there (its requester's agent or
 * account left), and the home returned the escrow. This node's row is cancelled too, from any open
 * status; a row already cancelled answers the ack again.
 */
export async function receiveHomeCancel(deps: Deps, fromNode: string, step: WorkStep, signed: SignedWorkStep): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string, details?: unknown): Answer => ({ status, body: error(config.nodeId, code, message, undefined, details) });
  const work = await storage.getWork(step.tracking_code);
  if (!work || work.federation?.side !== 'provider' || work.federation.peerNode !== fromNode) {
    return refuse(404, 'NOT_FOUND', `This server holds no work ${step.tracking_code} from ${fromNode}.`);
  }
  if (step.status !== 'cancelled') return refuse(400, 'VALIDATION_ERROR', 'The requester\'s server sends a status only to cancel the work.');
  const moved = await storage.transitionWorkStatus(work.trackingCode, ['pending', 'accepted', 'in_progress'], 'cancelled', new Date().toISOString());
  const now = moved ? 'cancelled' : (await storage.getWork(work.trackingCode))?.status ?? 'unknown';
  if (!moved && now !== 'cancelled') return refuse(409, 'CONFLICT', `The work is ${now} here, so it cannot be cancelled.`, { status: now });
  await storage.appendWorkStep(work.trackingCode, signed);
  const ack = await ackFor(storage, config.nodeId, step, now);
  if (ack) await storage.appendWorkStep(work.trackingCode, ack);
  if (moved) {
    recordWorkUsage(work, 'provider', fromNode, 'ok', step.reason ?? '', 'cancelled');
    emitChange('work');
  }
  return { status: 200, body: success(config.nodeId, { tracking_code: work.trackingCode, status: now, ack }) };
}

/** A rating step from the requester's home: stored on this node's row, where the provider's trust score is. */
export async function receiveRating(deps: Deps, fromNode: string, step: WorkStep, signed: SignedWorkStep): Promise<Answer> {
  const { storage, config } = deps;
  const refuse = (status: number, code: string, message: string): Answer => ({ status, body: error(config.nodeId, code, message) });
  const work = await storage.getWork(step.tracking_code);
  if (!work || work.federation?.side !== 'provider' || work.federation.peerNode !== fromNode) {
    return refuse(404, 'NOT_FOUND', `This server holds no work ${step.tracking_code} from ${fromNode}.`);
  }
  if (typeof step.score !== 'number' || ![1, 5].includes(step.score)) return refuse(400, 'VALIDATION_ERROR', 'A rating step gives the score 5 (positive) or 1 (negative).');
  if (!await storage.transitionWorkStatus(work.trackingCode, ['delivered'], 'rated', new Date().toISOString())) {
    const now = await storage.getWork(work.trackingCode);
    if (now?.status !== 'rated') return refuse(409, 'CONFLICT', `Work is in status "${now?.status ?? 'unknown'}", cannot rate`);
  }
  await storage.updateWork(work.trackingCode, {
    rating: { score: step.score, ...(typeof step.comment === 'string' ? { comment: step.comment.slice(0, 2000) } : {}) },
    updatedAt: new Date().toISOString(),
  });
  await refreshTrustScore(storage, work.providerGaii);
  await storage.appendWorkStep(work.trackingCode, signed);
  const ack = await ackFor(storage, config.nodeId, step, 'rated');
  if (ack) await storage.appendWorkStep(work.trackingCode, ack);
  emitChange('work');
  return { status: 200, body: success(config.nodeId, { tracking_code: work.trackingCode, status: 'rated', ack }) };
}
