/**
 * @file src/services/federation/work/send.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How one signed work step reaches the other server (federation phase 5.3), the way a
 *   direct message does (services/message-delivery/delivery.ts): over the direct link when there is one, and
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
 *   status, its own answer and its signed refusal (wire.ts refusalFor); stepOutcome says what the answer
 *   means for a step that can be sent again.
 * @structure StepSent · errorOf() · stepOutcome() · peeringStopped() · linkRefusal() · sendWorkStep()
 * @version-history
 *   2026-12-24 — linkRefusal takes the toll: a link without payments (a home computer) carries no paid work.
 *   v1.5.0 — 2026-12-23 — The other server's signed refusal is read (`refusal`), and stepOutcome is the one reading of an
 *     answer for every step that can be sent again (security review portion 47, F-99db906758, C6).
 *   v1.4.0 — 2026-12-23 — A link in its de-peering grace carries the steps of open work and refuses a new
 *     request with the reason (Jouni, 2026-12-23).
 *   v1.3.0 — 2026-12-23 — `notSent` says that a step never left this server, so a dispute whose refund went
 *     nowhere is not held for an answer (security review portion 43).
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
import { readPeerStatus } from '../internal/peer-answer.js';
import { readWorkStep, type WorkStep } from './wire.js';
import { logger } from '../../../utils/logger.js';

/** What came of one step: the other server's answer and its signed ack, or why it went nowhere. */
export type StepSent =
  | {
    ok: true; status: number; json: unknown;
    /** The other server's signed ack of the step, read; null when its answer carried none (a refusal). */
    ack: { step: WorkStep; signed: SignedWorkStep } | null;
    /** The other server's signed refusal of the step, read. Absent when the answer is not signed: a server of an earlier version, or a hub. */
    refusal?: WorkStep;
    via: 'peer' | 'hub'; network?: string;
    /** The network agreement the step went across, when the other server is of a partner network. */
    agreement?: string;
  }
  | {
    ok: false; status: number; code: 'NO_ROUTE' | 'UNREACHABLE' | 'POLICY_DENIED' | 'NODE_KEY_MISSING'; message: string;
    /** The step never left this server. Absent when it may have reached the other one, whose answer is not known. */
    notSent?: true;
  };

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
 * The signed ack or refusal inside an answer, read with `key`; null when there is none, it does not
 * verify, or it answers another step: its `of` must be the sent step's id and its tracking code the same,
 * so an ack of one step is never kept as the proof of another (change-prover run of phase 5.3).
 */
async function signedAnswer(
  name: 'ack' | 'refusal', answer: unknown, key: string, deps: Deps, fromNode: string, sent: SignedWorkStep,
): Promise<{ step: WorkStep; signed: SignedWorkStep } | null> {
  if (!answer) return null;
  let mine: Partial<WorkStep>;
  try {
    mine = JSON.parse(sent.text) as Partial<WorkStep>;
  } catch (err) {
    logger.warn('work send: this node\'s own step did not parse', { error: (err as Error).message });
    return null;
  }
  const read = await readWorkStep(answer, { fromNode, publicKey: key, thisNodeId: deps.config.nodeId });
  if (!read.ok || read.step.step !== name || read.step.of !== mine.id || read.step.tracking_code !== mine.tracking_code) return null;
  return { step: read.step, signed: read.signed };
}

/** What the other server signed about the step: its ack, or its refusal. */
async function signedIn(json: unknown, key: string, deps: Deps, fromNode: string, sent: SignedWorkStep): Promise<Pick<Extract<StepSent, { ok: true }>, 'ack' | 'refusal'>> {
  const body = json as { data?: { ack?: unknown }; error?: { details?: { refusal?: unknown } } } | null;
  const ack = await signedAnswer('ack', body?.data?.ack, key, deps, fromNode, sent);
  const refusal = ack ? null : await signedAnswer('refusal', body?.error?.details?.refusal, key, deps, fromNode, sent);
  return { ack, ...(refusal ? { refusal: refusal.step } : {}) };
}

/** The other server's own words for a step it did not take, without the signed text, which is for this server. */
export function errorOf(sent: Extract<StepSent, { ok: true }>): { code?: string; message?: string; details?: unknown } | undefined {
  const e = (sent.json as { error?: { code?: string; message?: string; details?: unknown } } | null)?.error;
  if (!e?.details || typeof e.details !== 'object' || !('refusal' in e.details)) return e;
  const rest = Object.entries(e.details).filter(([name]) => name !== 'refusal');
  return { ...e, details: rest.length ? Object.fromEntries(rest) : undefined };
}

/**
 * What came of a step for the queue that holds it: 'taken' with the other server's signed ack; 'refused'
 * when the same step would be refused again; 'again' for everything else.
 *
 * A refusal counts on the other server's signature. A server of an earlier version signs none, so its
 * unsigned 4xx counts over the direct link, whose address the operator approved. Through a hub it does
 * not: the hub answers 403, 404 and 429 in the same form for reasons of its own, and a dispute or a
 * cancellation it refused for a moment must still arrive (security review portion 47, F-99db906758).
 */
export function stepOutcome(sent: StepSent): 'taken' | 'again' | 'refused' {
  if (!sent.ok) return sent.code === 'POLICY_DENIED' && sent.status === 403 ? 'refused' : 'again';
  if (sent.ack) return 'taken';
  if (sent.refusal) return readPeerStatus(sent.refusal.http ?? sent.status) === 'again' ? 'again' : 'refused';
  return sent.via === 'peer' && readPeerStatus(sent.status) === 'final' ? 'refused' : 'again';
}

/** Whether the step asks for new work. This node wrote the text; one it cannot read counts as a request. */
function isRequest(signed: SignedWorkStep): boolean {
  try {
    return (JSON.parse(signed.text) as Partial<WorkStep>).step === 'request';
  } catch (err) {
    logger.warn('work send: this node\'s own step did not parse', { error: (err as Error).message });
    return true;
  }
}

/** Why a new request is refused while the peering with `node` ends, for the person or agent that asked. */
export function peeringStopped(node: string, graceEnd?: string | null): string {
  return `The peering between this server and ${node} has been stopped, so new requests between them are refused. `
    + `Work that was open before that is finished and settled${graceEnd ? ` until ${graceEnd}` : ''}.`;
}

/**
 * Whether the direct link with `targetNode` refuses routed work: a link that is not up, or one that
 * carries none (a visiting-tier peer, allowRouting false). Null when there is no direct link or it
 * carries work. Asked before anything is sent or held: the requester asks it before it reads the
 * provider's price, so a visiting peer is never contacted and no escrow is held for it. With `toll`,
 * paid work over a link that settles nothing (allowSettlement false) is refused too: the provider's
 * share could never cross it, so the work would be done unpaid.
 *
 * A link in its de-peering grace takes no new request and carries every step of work that is already
 * open, so that work finishes, is delivered and is settled as agreed (Jouni, 2026-12-23).
 */
export function linkRefusal(deps: Deps, targetNode: string, step: 'request' | 'open' = 'request', toll = 0): { status: number; code: 'POLICY_DENIED'; message: string } | null {
  const link = linkTo(deps, targetNode);
  if (!link) return null;
  if (link.status === 'depeering' && step === 'request') {
    return { status: 409, code: 'POLICY_DENIED', message: peeringStopped(targetNode, link.depeerGraceEnd) };
  }
  if (link.status !== 'active' && link.status !== 'degraded' && link.status !== 'depeering') {
    return { status: 503, code: 'POLICY_DENIED', message: `The link with ${targetNode} is ${link.status}, so no work goes to it now.` };
  }
  if (link.allowRouting === false) {
    return { status: 403, code: 'POLICY_DENIED', message: `The link with ${targetNode} carries no routed work.` };
  }
  if (toll > 0 && link.allowSettlement === false) {
    return { status: 403, code: 'POLICY_DENIED', message: `The link with ${targetNode} carries no payments, so only free work crosses it.` };
  }
  return null;
}

/** Send `signed` to node `targetNode`. Never throws. */
export async function sendWorkStep(deps: Deps, targetNode: string, signed: SignedWorkStep): Promise<StepSent> {
  const link = linkTo(deps, targetNode);
  if (link) {
    const refused = linkRefusal(deps, targetNode, isRequest(signed) ? 'request' : 'open');
    if (refused) return { ok: false, notSent: true, ...refused };
    const key = await deps.storage.getNodeKey();
    if (!key?.privateKey) return { ok: false, status: 503, code: 'NODE_KEY_MISSING', message: 'This node has no node key yet.', notSent: true };
    const timestamp = new Date().toISOString();
    const text = workTransportText(deps.config.nodeId, signed, timestamp);
    const signature = await sign(key.privateKey, text);
    const audience = await audienceProof(key.privateKey, text, link.nodeId);
    const r = await peerFetch(`${link.url}/v1/federation/work`, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'x-source-node': deps.config.nodeId },
      body: JSON.stringify({ source_node: deps.config.nodeId, step: signed, timestamp, signature, ...audience }),
    }, { timeoutMs: deps.config.federationTimeoutMs * 2 });
    if (!r.ok) return { ok: false, status: 502, code: 'UNREACHABLE', message: `${targetNode} did not answer: ${r.message}.`, ...(r.notSent ? { notSent: true as const } : {}) };
    return { ok: true, status: r.status, json: r.json ?? null, ...await signedIn(r.json, link.publicKey, deps, targetNode, signed), via: 'peer' };
  }
  const out = await relaySend(deps, 'work', targetNode, { step: signed });
  if (!out.route) {
    return { ok: false, status: 404, code: 'NO_ROUTE', message: `This server has no link with ${targetNode} and shares no network with it whose rules let your roles work together.`, notSent: true };
  }
  if (!out.ok) return { ok: false, status: 502, code: 'UNREACHABLE', message: `${targetNode} could not be reached through the hub of ${out.network}: ${out.message}.` };
  return { ok: true, status: out.status, json: out.json, ...await signedIn(out.json, out.key, deps, targetNode, signed), via: 'hub', network: out.network, ...(out.agreement ? { agreement: out.agreement } : {}) };
}
