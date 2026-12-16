/**
 * @file src/services/federation/work/send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How one signed work step reaches the other server (federation phase 5.3), the way a
 *   direct message does (services/message/delivery.ts): over the direct link when there is one, and
 *   through the hub of a shared network when there is none (decision V1, "Viesti ja työ käyttävät samaa
 *   reittiä").
 *
 *   THE DIRECT LINK. The link must be up and carry routed work (`allowRouting`); a link the operator
 *   parked or turned routing off on is this node's word, so the step does not go round it through a
 *   hub either. The request is signed over the source node, the step and the send time, with the
 *   audience proof a message carries (POST /v1/federation/work).
 *
 *   THROUGH A HUB. relaySend (network/relay-send.ts) with the envelope type `work`, which the hub and
 *   the receiver hold to the roles' `allowRouting` rather than to messages.
 *
 *   THE ANSWER. The other server answers each step with its signed ack (wire.ts ackFor), read here
 *   with the key this node holds for that server. A step the other server refused comes back as its
 *   status and its own answer.
 * @structure StepSent · sendWorkStep()
 * @version-history
 *   v1.2.0 — 2026-12-16 — linkRefusal: the direct link's refusal of routed work, asked by the requester
 *     before it reads the price, so a visiting-tier peer is never contacted (nightly 2026-12-16).
 *   v1.1.0 — 2026-12-15 — An ack counts only for the step it names (`of`, tracking code) (change-prover run of phase 5.3).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage, SignedWorkStep } from '../../../storage/interface.js';
import type { PeerInfo } from '../../federation.js';
import { sign } from '../../../auth/keypair.js';
import { audienceProof } from '../../signed-node-request.js';
import { peerFetch } from '../../../utils/peer-fetch.js';
import { livePeersOf } from '../../peer/registry.js';
import { relaySend } from '../network/relay-send.js';
import { readWorkStep, type WorkStep } from './wire.js';
import { logger } from '../../../utils/logger.js';

/** What came of one step: the other server's answer and its signed ack, or why it went nowhere. */
export type StepSent =
  | {
    ok: true; status: number; json: unknown;
    /** The other server's signed ack of the step, read; null when its answer carried none (a refusal). */
    ack: { step: WorkStep; signed: SignedWorkStep } | null;
    via: 'peer' | 'hub'; network?: string;
    /** The network agreement the step went across, when the other server is of a partner network. */
    agreement?: string;
  }
  | { ok: false; status: number; code: 'NO_ROUTE' | 'UNREACHABLE' | 'POLICY_DENIED' | 'NODE_KEY_MISSING'; message: string };

type Deps = { storage: Storage; config: AimeatConfig; peers?: ReadonlyMap<string, PeerInfo> };

/** The canonical text the transport signature of a direct step covers. */
export function workTransportText(sourceNode: string, step: SignedWorkStep, timestamp: string): string {
  return JSON.stringify({ source_node: sourceNode, step, timestamp });
}

/** The direct link with `nodeId`: from the caller's map, else this node's live map. */
function linkTo(deps: Deps, nodeId: string): PeerInfo | undefined {
  const find = (m: ReadonlyMap<string, PeerInfo> | undefined) => m ? [...m.values()].find(p => p.nodeId === nodeId) : undefined;
  return find(deps.peers) ?? find(livePeersOf<PeerInfo>(deps.config.nodeId));
}

/**
 * The signed ack inside an answer, read with `key`; null when there is none, it does not verify, or it
 * answers another step: its `of` must be the sent step's id and its tracking code the same, so an ack
 * of one step is never kept as the proof of another (change-prover run of phase 5.3).
 */
async function ackIn(json: unknown, key: string, deps: Deps, fromNode: string, sent: SignedWorkStep): Promise<{ step: WorkStep; signed: SignedWorkStep } | null> {
  const answer = (json as { data?: { ack?: unknown } } | null)?.data?.ack;
  if (!answer) return null;
  let mine: Partial<WorkStep>;
  try {
    mine = JSON.parse(sent.text) as Partial<WorkStep>;
  } catch (err) {
    logger.warn('work send: this node\'s own step did not parse', { error: (err as Error).message });
    return null;
  }
  const read = await readWorkStep(answer, { fromNode, publicKey: key, thisNodeId: deps.config.nodeId });
  if (!read.ok || read.step.step !== 'ack' || read.step.of !== mine.id || read.step.tracking_code !== mine.tracking_code) return null;
  return { step: read.step, signed: read.signed };
}

/**
 * Whether the direct link with `targetNode` refuses routed work: a link that is not up, or one that
 * carries none (a visiting-tier peer, allowRouting false). Null when there is no direct link or it
 * carries work. Asked before anything is sent or held: the requester asks it before it reads the
 * provider's price, so a visiting peer is never contacted and no escrow is held for it.
 */
export function linkRefusal(deps: Deps, targetNode: string): { status: number; code: 'POLICY_DENIED'; message: string } | null {
  const link = linkTo(deps, targetNode);
  if (!link) return null;
  if (link.status !== 'active' && link.status !== 'degraded') {
    return { status: 503, code: 'POLICY_DENIED', message: `The link with ${targetNode} is ${link.status}, so no work goes to it now.` };
  }
  if (link.allowRouting === false) {
    return { status: 403, code: 'POLICY_DENIED', message: `The link with ${targetNode} carries no routed work.` };
  }
  return null;
}

/** Send `signed` to node `targetNode`. Never throws. */
export async function sendWorkStep(deps: Deps, targetNode: string, signed: SignedWorkStep): Promise<StepSent> {
  const link = linkTo(deps, targetNode);
  if (link) {
    const refused = linkRefusal(deps, targetNode);
    if (refused) return { ok: false, ...refused };
    const key = await deps.storage.getNodeKey();
    if (!key?.privateKey) return { ok: false, status: 503, code: 'NODE_KEY_MISSING', message: 'This node has no node key yet.' };
    const timestamp = new Date().toISOString();
    const text = workTransportText(deps.config.nodeId, signed, timestamp);
    const signature = await sign(key.privateKey, text);
    const audience = await audienceProof(key.privateKey, text, link.nodeId);
    const r = await peerFetch(`${link.url}/v1/federation/work`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-source-node': deps.config.nodeId },
      body: JSON.stringify({ source_node: deps.config.nodeId, step: signed, timestamp, signature, ...audience }),
    }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
    if (!r.ok) return { ok: false, status: 502, code: 'UNREACHABLE', message: `${targetNode} did not answer: ${r.message}.` };
    return { ok: true, status: r.status, json: r.json ?? null, ack: await ackIn(r.json, link.publicKey, deps, targetNode, signed), via: 'peer' };
  }
  const out = await relaySend(deps, 'work', targetNode, { step: signed });
  if (!out.route) {
    return { ok: false, status: 404, code: 'NO_ROUTE', message: `This server has no link with ${targetNode} and shares no network with it whose rules let your roles work together.` };
  }
  if (!out.ok) return { ok: false, status: 502, code: 'UNREACHABLE', message: `${targetNode} could not be reached through the hub of ${out.network}: ${out.message}.` };
  return { ok: true, status: out.status, json: out.json, ack: await ackIn(out.json, out.key, deps, targetNode, signed), via: 'hub', network: out.network, ...(out.agreement ? { agreement: out.agreement } : {}) };
}
