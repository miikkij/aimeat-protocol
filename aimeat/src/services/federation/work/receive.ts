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
 *   v1.2.0 — 2026-12-15 — A settlement step goes to receiveSettlement (federation phase 5.4).
 *   v1.1.0 — 2026-12-15 — A status step for a row this node holds as the provider's is the home's cancellation (change-prover run).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { error } from '../../../middleware/envelope.js';
import { readWorkStep } from './wire.js';
import { receiveStatus } from './requester.js';
import { receiveHomeCancel, receiveRating, receiveRequest } from './provider.js';
import { receiveDisputeStep } from './dispute.js';
import { receiveSettlement } from './settlement.js';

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

/** Read `signed` from `from` and run it; answers the status and envelope to give the sending server. */
export async function receiveWorkStep(
  deps: { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> }, from: WorkStepSender, signed: unknown,
): Promise<{ status: number; body: unknown }> {
  const read = await readWorkStep(signed, { fromNode: from.node, publicKey: from.publicKey, thisNodeId: deps.config.nodeId });
  if (!read.ok) return { status: read.status, body: error(deps.config.nodeId, read.code, read.message) };
  const { step } = read;
  switch (step.step) {
    case 'request': return receiveRequest(deps, { node: from.node, via: from.via, ...(from.network ? { network: from.network } : {}), ...(from.agreement ? { agreement: from.agreement } : {}) }, step, read.signed);
    // A status from the provider's server moves this home's row; from the home, only a cancellation of the provider's.
    case 'status': return (await deps.storage.getWork(step.tracking_code))?.federation?.side === 'provider'
      ? receiveHomeCancel(deps, from.node, step, read.signed)
      : receiveStatus(deps, from.node, step, read.signed);
    case 'rating': return receiveRating(deps, from.node, step, read.signed);
    case 'dispute': return receiveDisputeStep(deps, from.node, step, read.signed);
    case 'settlement': return receiveSettlement(deps, from.node, step, read.signed);
    default: return { status: 400, body: error(deps.config.nodeId, 'VALIDATION_ERROR', 'An ack answers a step; it is never sent on its own.') };
  }
}
