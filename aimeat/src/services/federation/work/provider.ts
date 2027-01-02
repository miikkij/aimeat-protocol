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
 *   node writes its own status only after the home's signed ack. When the home answers in a signed
 *   refusal that the item is cancelled or expired there, or that it holds no such item, this node
 *   cancels its row too. The same words without the home's signature change nothing: a hub on the way
 *   can write them, and a home of an earlier version does not sign them. Such an item stays open here,
 *   the provider can try again, and it ends at its own expiry (24 hours unless the requester asked for
 *   more, 30 days at most) by the work-timeout job; nothing is held for it on this server. A
 *   home that does not answer leaves both rows as they were, and the provider can try again.
 *
 *   THE DELIVERY credits the provider here with the toll, as `federation_work_earned` against the
 *   requester's server, after the home settled its side. Those morsels come from nothing until the two
 *   servers settle (phase 5.4), so the daily ceiling on morsels another server adds counts them
 *   (settlement/ceiling.ts), and a delivery past it is refused before anything moves.
 * @structure receiveRequest() · tellRequesterHome() · deliveryRoom() · creditDelivery() · receiveHomeCancel() · receiveRating()
 * @version-history
 *   2027-01-02 — The refusal of a changed pacing amount takes its code from morsel/pacing-names.ts.
 *   2026-12-27 — A withheld action is one its provider never published (consumer accounts phase 5).
 *   2026-12-26 — An agent hidden from the requester is answered as one that does not exist (consumer accounts phase 3).
 *   2026-12-26 — providerExists is the one in services/work-record/parties.ts, which local work asks too; it also counts an
 *     ecosystem app's GEAI (security review portion 69, coherence C1).
 *   2026-12-25 — A request for a private cortex's action is answered as for an action that does not exist.
 *   2026-12-24 — A paid request over a link that settles nothing is refused before it is stored.
 *   v1.3.0 — 2026-12-23 — A row is cancelled only on the home's signed refusal; one other server fills at most half of a
 *     provider's queue; a repeated cancellation or rating is answered and stores nothing (security review
 *     portion 47, F-99db906758, F-b30f489956, F-bd31e3eb57).
 *   v1.2.0 — 2026-12-15 — deliveryRoom also holds a network agreement's cap per period (federation phase 5.4).
 *   v1.1.0 — 2026-12-15 — receiveHomeCancel: the home ended the item (its party left), and this row is cancelled too (change-prover run).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SignedWorkStep, WorkRecord } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { success, error } from '../../../middleware/envelope.js';
import { isIdentityShaped } from '../../account-name/local-identity.js';
import { parseGaiiLoose } from '../../../utils/gaii.js';
import { providerExists, refuseWorkBetween } from '../../work-record/parties.js';
import { agentAddressHidden } from '../../known/agent.js';
import { isWorkPayload } from '../../work-record/work-payload.js';
import { executeHooks } from '../../hooks/hooks.js';
import { emitChange } from '../../event-bus.js';
import { pacingChangedCode } from '../../morsel/pacing-names.js';
import { refreshTrustScore } from '../../trust/trust.js';
import { takeLock } from '../../ephemeral-claims.js';
import { sentNow, settlementRoom, settlementRefusalMessage } from '../../settlement/ceiling.js';
import { ackFor, signWorkStep, type WorkStatusMove, type WorkStep } from './wire.js';
import { errorOf, linkRefusal, sendWorkStep } from './send.js';
import { recordWorkUsage } from './internal/usage.js';
import { periodOf, settlementTermsOf } from './settlement.js';
import { contentWithheld, ownerWithheld } from '../../../storage/withheld.js';

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };
type Answer = { status: number; body: unknown };
type Refusal = { ok: false; status: number; code: string; message: string; details?: unknown };

const TRACKING_CODE = /^tc-\d{10,16}-[0-9a-f]{8}$/;
/** The longest a requester's home may ask the work to stay open, as one server allows (routes/work.ts ttl_hours). */
const MAX_TTL_MS = 30 * 24 * 3600_000;

/**
 * Why `provider`'s queue takes no more from server `node` now, or null. The queue holds
 * `workQueueMaxPending` open items from everybody, and one other server fills at most half of it: its
 * requests take nothing on this server, so alone it could keep the queue full for everybody else for the
 * 30 days a request may stay open (security review portion 47, F-b30f489956). A server of an earlier version reads
 * the refusal as the full queue it already knows: it returns what it held.
 */
async function queueRefusal({ storage, config }: Deps, provider: string, node: string): Promise<{ message: string; details: Record<string, unknown> } | null> {
  const open = (await storage.listWorkByProvider(provider)).filter(w => ['pending', 'accepted', 'in_progress'].includes(w.status));
  if (open.length >= config.workQueueMaxPending) {
    return { message: `Provider ${provider} has ${open.length} pending work items (max ${config.workQueueMaxPending})`, details: { open: open.length, max: config.workQueueMaxPending } };
  }
  const share = Math.max(1, Math.floor(config.workQueueMaxPending / 2));
  const theirs = open.filter(w => w.federation?.side === 'provider' && w.federation.peerNode === node).length;
  if (theirs < share) return null;
  return {
    message: `${provider} has ${theirs} open work items from ${node}, and one other server may have ${share} at a time. Nothing was stored. Ask again when one of them is finished.`,
    details: { open_from_your_server: theirs, max_from_one_server: share },
  };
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
  if (!action || action.visibility === 'private' || contentWithheld(provider, 'action', action_id)) {
    return ownerWithheld(provider) || await agentAddressHidden(storage, config, provider, { principal: requester })
      ? refuse(404, 'NOT_FOUND', `${provider} is not a person or agent of this server.`)
      : refuse(404, 'ACTION_NOT_FOUND', `${provider} publishes no action "${action_id}" here.`);
  }
  const published = action.pricing.tollMorsels ?? 0;
  const expected = step.priority === 'high' ? published * 2 : published;
  if (toll !== expected) {
    // The peer that asks may run the release before, which knows this refusal by its old code only.
    return refuse(409, pacingChangedCode(true), `The action paces ${expected} morsels now, not ${toll}. Ask again.`, { toll: expected });
  }
  // The pay for a delivery comes over the direct link: one that settles nothing brings no paid work.
  const unpaid = from.via === 'peer' && toll > 0 ? linkRefusal(deps, from.node, 'request', toll) : null;
  if (unpaid) return refuse(unpaid.status, unpaid.code, unpaid.message);
  const full = await queueRefusal(deps, provider, from.node);
  if (full) return refuse(429, 'QUEUE_FULL', full.message, full.details);
  const hook = await executeHooks(config, storage, 'pre_work_request', { requester_gaii: requester, action_id, provider_gaii: provider });
  if (!hook.allowed) return refuse(403, 'HOOK_REJECTED', hook.reason ?? 'Work request denied by extension hook');

  const now = new Date().toISOString();
  const ack = await ackFor(storage, config.nodeId, step, 'pending');
  if (!ack) return refuse(503, 'NODE_KEY_MISSING', 'This server has no node key yet.');
  // Counted again and stored with the provider's queue held, so requests that arrive together do not pass the limit.
  const lock = await takeLock('work-queue', provider, { standMs: 30_000, waitMs: 5_000 });
  if (!lock) return refuse(503, 'BUSY', `Other requests to ${provider} are being stored. Ask again.`);
  let work: WorkRecord;
  try {
    const fullNow = await queueRefusal(deps, provider, from.node);
    if (fullNow) return refuse(429, 'QUEUE_FULL', fullNow.message, fullNow.details);
    work = await storage.createWork({
      trackingCode: tc, status: 'pending', actionId: action_id, providerGaii: provider, requesterGaii: requester,
      input: input as Record<string, unknown>,
      // The pacing amount the requester's home holds; nothing is held here (inEscrow 0).
      cost: { toll, networkFee: 0, total: toll, inEscrow: 0 },
      ttlExpiresAt: new Date(expires).toISOString(), createdAt: now, updatedAt: now,
      federation: { side: 'provider', peerNode: from.node, via: from.via, ...(from.network ? { network: from.network } : {}), ...(from.agreement ? { agreement: from.agreement } : {}), steps: [signed, ack] },
    });
  } finally {
    await lock.release();
  }
  recordWorkUsage(work, 'provider', from.node, 'ok', '', 'request');
  emitChange('work');
  return { status: 201, body: success(config.nodeId, { tracking_code: tc, status: 'pending', ack }) };
}

/** What a requester's home says of an item it no longer holds open, in its signed refusal (`now`). */
const CLOSED_AT_HOME: ReadonlySet<string> = new Set(['not_found', 'cancelled', 'expired']);

/**
 * Tell the requester's home that this node's provider moves work item `work` to `move.status`, and
 * read its answer. Ok with the home's ack; otherwise the refusal to give the provider. When the home
 * says in a signed refusal that it no longer holds the item open, this node's row is cancelled too.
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
  if (!sent.ack) {
    const why = errorOf(sent);
    // The home no longer holds it open, in its own signed words: it returned the escrow there, and this
    // row follows. Only its signature ends the work here (security review portion 47, F-99db906758).
    if (sent.refusal && CLOSED_AT_HOME.has(sent.refusal.now ?? '')) {
      await storage.transitionWorkStatus(work.trackingCode, ['pending', 'accepted', 'in_progress'], 'cancelled', new Date().toISOString());
      emitChange('work');
      return { ok: false, status: 409, code: 'CONFLICT', message: `The requester's server ${f.peerNode} no longer holds this work open (${sent.refusal.now === 'not_found' ? 'not found' : sent.refusal.now}), so it was cancelled here too.` };
    }
    recordWorkUsage(work, 'provider', f.peerNode, 'refused', why?.code ?? `http_${sent.status}`, move.status);
    const saidStatus = (why?.details as { status?: unknown } | undefined)?.status;
    if (!sent.refusal && (sent.status === 404 || (typeof saidStatus === 'string' && CLOSED_AT_HOME.has(saidStatus)))) {
      // A hub answers 404 in the same form for its own reasons, and a home of an earlier version signs no
      // refusal. Nothing changes here: the item stays until a signed answer comes or its time ends.
      return {
        ok: false, status: 502, code: 'PEER_ANSWER_UNSIGNED',
        message: `An answer came that ${f.peerNode} does not hold this work open, but without that server's signature, so nothing changed here. Try again later. If ${f.peerNode} has ended the work, it ends here at ${work.ttlExpiresAt}.`,
        details: { peer_status: sent.status, ends_at: work.ttlExpiresAt },
      };
    }
    return { ok: false, status: sent.status >= 400 && sent.status < 500 ? sent.status : 502, code: why?.code ?? 'PEER_REFUSED', message: `The requester's server ${f.peerNode} did not take the step: ${why?.message ?? 'its answer carried no signed acknowledgement'}.` };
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
      // A delivery on its way to that server counts as credited (settlement/ceiling.ts keepRoom).
      const used = await sentNow(deps.storage, f.peerNode) + await deps.storage.sumTransactionsSince(['federation_work_earned'], period.start, f.peerNode);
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
  const ack = await ackFor(storage, config.nodeId, step, now);
  // A repeat that changed nothing is answered and not stored: a row is read with every step it keeps.
  if (moved) {
    await storage.appendWorkStep(work.trackingCode, signed);
    if (ack) await storage.appendWorkStep(work.trackingCode, ack);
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
  const { score } = step;
  const rated = await storage.transaction(async () => {
    const at = new Date().toISOString();
    if (!await storage.transitionWorkStatus(work.trackingCode, ['delivered'], 'rated', at)) return false;
    await storage.updateWork(work.trackingCode, {
      rating: { score, ...(typeof step.comment === 'string' ? { comment: step.comment.slice(0, 2000) } : {}) }, updatedAt: at,
    });
    return true;
  });
  if (!rated) {
    // Work is rated once, as on one server. The same rating again is the home asking after a lost answer.
    const now = await storage.getWork(work.trackingCode);
    if (now?.status !== 'rated' || now.rating?.score !== score) return refuse(409, 'CONFLICT', `Work is in status "${now?.status ?? 'unknown'}", cannot rate`);
  }
  const ack = await ackFor(storage, config.nodeId, step, 'rated');
  if (rated) {
    await refreshTrustScore(storage, work.providerGaii);
    await storage.appendWorkStep(work.trackingCode, signed);
    if (ack) await storage.appendWorkStep(work.trackingCode, ack);
    emitChange('work');
  }
  return { status: 200, body: success(config.nodeId, { tracking_code: work.trackingCode, status: 'rated', ack }) };
}
