/**
 * @file src/services/federation/work/receive.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One signed work step from another server, whichever way it came (federation phase
 *   5.3): over a direct link (POST /v1/federation/work, whose 'federation-peer' credential verified the
 *   link and its signature) or through a network's hub (network/relay-receive.ts, whose envelope
 *   checks verified the sender's credential and the roles' routed work). The caller names the sending
 *   node and its key; the step's own signature is read with that key (wire.ts readWorkStep), and the
 *   step goes to the side of the work it is for.
 * @structure receiveWorkStep() · WorkStepSender
 * @version-history
 *   v1.5.0 — 2026-12-24 — A forget step goes to receiveForget (Jouni, 2026-12-24).
 *   v1.4.0 — 2026-12-23 — Every refusal carries this server's signature (signedRefusal; security review portion 47,
 *     F-99db906758).
 *   v1.3.0 — 2026-12-23 — A new request from a peer in its de-peering grace is refused with the reason
 *     (409 PEERING_STOPPED); every other step is taken (Jouni, 2026-12-23).
 *   v1.2.0 — 2026-12-15 — A settlement step goes to receiveSettlement (federation phase 5.4).
 *   v1.1.0 — 2026-12-15 — A status step for a row this node holds as the provider's is the home's cancellation (change-prover run).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { SignedWorkStep, Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { error } from '../../../middleware/envelope.js';
import { livePeersOf } from '../../peer/registry.js';
import { peeringStopped } from './send.js';
import { readWorkStep, refusalFor, type WorkStep } from './wire.js';
import { receiveStatus } from './requester.js';
import { receiveHomeCancel, receiveRating, receiveRequest } from './provider.js';
import { receiveDisputeStep } from './dispute.js';
import { receiveSettlement } from './settlement.js';
import { receiveForget } from './forget-party.js';

type Answer = { status: number; body: unknown };

/** The server a step came from, as the transport verified it. */
export interface WorkStepSender {
  node: string;
  /** Its node key: pinned on the direct link, or named by its membership credential. */
  publicKey: string;
  via: 'peer' | 'hub';
  network?: string;
  /** The network agreement the step came across, when the sender is of a partner network. */
  agreement?: string;
}

/** The refusal of a new request from a peer whose peering is being stopped here; null for any other sender. */
function leaving(deps: { config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> }, node: string): { status: number; body: unknown } | null {
  const peer = (deps.peers ?? livePeersOf<PeerInfo>(deps.config.nodeId))?.get(node);
  return peer?.status === 'depeering'
    ? { status: 409, body: error(deps.config.nodeId, 'PEERING_STOPPED', peeringStopped(node, peer.depeerGraceEnd)) } : null;
}

/** Read `signed` from `from` and run it; answers the status and envelope to give the sending server. */
export async function receiveWorkStep(
  deps: { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> }, from: WorkStepSender, signed: unknown,
): Promise<{ status: number; body: unknown }> {
  const read = await readWorkStep(signed, { fromNode: from.node, publicKey: from.publicKey, thisNodeId: deps.config.nodeId });
  if (!read.ok) return { status: read.status, body: error(deps.config.nodeId, read.code, read.message) };
  return signedRefusal(deps, read.step, await runStep(deps, from, read.step, read.signed));
}

/**
 * A refusal with this server's signature in `error.details.refusal` (wire.ts refusalFor), so the sender
 * knows that this server gave it and not a hub on the way (security review portion 47, F-99db906758). A server
 * error is not signed: it says nothing about the step.
 */
async function signedRefusal(deps: { storage: Storage; config: AimeatConfig }, step: WorkStep, answer: Answer): Promise<Answer> {
  if (answer.status < 400 || answer.status >= 500) return answer;
  const body = answer.body as { error?: { code?: string; details?: unknown } } | null;
  if (!body?.error) return answer;
  const details = body.error.details && typeof body.error.details === 'object' ? body.error.details as Record<string, unknown> : {};
  const code = body.error.code ?? '';
  const now = typeof details.status === 'string' ? details.status : code === 'NOT_FOUND' ? 'not_found' : undefined;
  const refusal = await refusalFor(deps.storage, deps.config.nodeId, step, { code, http: answer.status, ...(now ? { now } : {}) });
  return refusal ? { status: answer.status, body: { ...body, error: { ...body.error, details: { ...details, refusal } } } } : answer;
}

/** The step, by its name and the side of the work this server holds. */
async function runStep(
  deps: { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> }, from: WorkStepSender, step: WorkStep, signed: SignedWorkStep,
): Promise<Answer> {
  switch (step.step) {
    // A peer in its de-peering grace finishes the work that is open and starts none (Jouni, 2026-12-23).
    // An older sender reads the refusal as any other: it returns what it held and names the reason.
    case 'request': return leaving(deps, from.node) ?? receiveRequest(deps, { node: from.node, via: from.via, ...(from.network ? { network: from.network } : {}), ...(from.agreement ? { agreement: from.agreement } : {}) }, step, signed);
    // A status from the provider's server moves this home's row; from the home, only a cancellation of the provider's.
    case 'status': return (await deps.storage.getWork(step.tracking_code))?.federation?.side === 'provider'
      ? receiveHomeCancel(deps, from.node, step, signed)
      : receiveStatus(deps, from.node, step, signed);
    case 'rating': return receiveRating(deps, from.node, step, signed);
    case 'dispute': return receiveDisputeStep(deps, from.node, step, signed);
    case 'settlement': return receiveSettlement(deps, from.node, step, signed);
    case 'forget': return receiveForget(deps, from.node, step);
    default: return { status: 400, body: error(deps.config.nodeId, 'VALIDATION_ERROR', 'An ack answers a step; it is never sent on its own.') };
  }
}
