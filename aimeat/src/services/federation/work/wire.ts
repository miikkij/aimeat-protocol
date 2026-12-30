/**
 * @file src/services/federation/work/wire.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One step of work between two servers, as its server signs it (federation phase 5.3,
 *   decision V8 of 2026-12-14). The requester's home and the provider's server each keep a row of the
 *   same work item under the same tracking code, and every step either of them takes reaches the other
 *   as a signed step: the request, each move of the status, the rating and each move of a dispute.
 *   The receiver answers each step with a signed `ack`, or a signed `refusal`. Both rows keep every step and every ack with
 *   its signature (WorkRecord.federation.steps), so neither server can later say otherwise.
 *
 *   WHAT IS SIGNED. The exact JSON text the sending server wrote: the receiver verifies the text as
 *   received and only then parses it, so no re-serialisation changes what the signature covers. The
 *   key is the sender's node key: the one pinned on a direct link, or the one the sender's membership
 *   credential names when the step came through a network's hub. Each step has its own id and send
 *   time, is read inside five minutes of this node's clock, and passes once.
 *
 *   HOW A STEP TRAVELS is send.ts; what a server does with one is requester.ts and provider.ts.
 * @structure WORK_STEP_KIND · WORK_STEP_MAX_BYTES · WorkStepName · WorkStatusMove · WorkDisputeEvent ·
 *   WorkStep · WorkStepBody · withoutWords() · ownPartyErased() · stepAfterErasure() · signWorkStep() · ackFor() ·
 *   refusalFor() · readWorkStep()
 * @version-history
 *   2026-12-30 — readWorkStep refuses a step with a field of another type, a NUL or half a surrogate pair
 *     (internal/step-fields.ts; security review portion 98, V3-5).
 *   v1.3.0 — 2026-12-24 — The step `forget`: finished work without the name of an erased person (Jouni, 2026-12-24).
 *   v1.2.0 — 2026-12-23 — The step `refusal`: a refusal carries the answering server's signature, as an ack does
 *     (security review portion 47, F-99db906758). A step is signed without the words of an erased account
 *     (F-1a18e09b81).
 *   v1.1.0 — 2026-12-15 — The step `settlement` and its body; the dispute moves of the provider's answers (federation phase 5.4).
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.3).
 */
import { randomUUID } from 'node:crypto';
import type { Storage, SignedWorkStep, WorkRecord } from '../../../storage/interface.js';
import { ERASED_PARTY_PREFIX } from '../../../storage/erased-party.js';
import { sign, verify } from '../../../auth/keypair.js';
import { NONCE_WINDOW_MS } from '../../request/nonce.js';
import { signedMessageRefusalOnNode } from '../../signed-node-request.js';
import { stepFieldsProblem } from './internal/step-fields.js';

export const WORK_STEP_KIND = 'aimeat.work-step/v1';

/** The largest step text read: the input or output of one work item, with room for the rest. */
export const WORK_STEP_MAX_BYTES = 1_000_000;

/**
 * What a step is: a new work item, a move of its status, a rating, a move of a dispute, the answer to
 * a step (`ack` when it was taken, `refusal` when it was not), the two servers' settlement
 * (federation phase 5.4; its tracking code is the settlement's id), or the request to put a pseudonym in
 * place of an erased person in finished work (`forget`, forget-party.ts; Jouni, 2026-12-24).
 */
export type WorkStepName = 'request' | 'status' | 'rating' | 'dispute' | 'ack' | 'refusal' | 'settlement' | 'forget';

const STEP_NAMES: readonly WorkStepName[] = ['request', 'status', 'rating', 'dispute', 'ack', 'refusal', 'settlement', 'forget'];

/** One work item a settlement takes in: who owes its toll ('from' the sender, or 'to' the receiver), and what came back in a dispute. */
export interface SettlementItem {
  tracking_code: string; owed_by: 'from' | 'to'; toll: number; refunded: number;
  /** A correction: settlement `settled_before` took the toll in, and this one carries only the refund a later dispute gave back. */
  settled_before?: string;
}

/** One money row of a period statement: a usage of one server's party at the other, in minor units. */
export interface MoneyRow { id: string; owed_by: 'from' | 'to'; amount: number; currency: string }

/** What a settlement says (federation phase 5.4). */
export interface SettlementBody {
  items: SettlementItem[];
  /** Morsels: positive when the receiver owes the sender, after refunds. */
  net: number;
  /** The money statement, at the end of a period: its rows, and per currency what the receiver owes the sender. */
  money?: { period_start: string; period_end: string; rows: MoneyRow[]; net: Record<string, number> };
}

/** The status moves the provider's server reports to the requester's home, and `cancelled` either way. */
export type WorkStatusMove = 'accepted' | 'in_progress' | 'rejected' | 'delivered' | 'cancelled';

/**
 * The moves of a dispute between the two servers. From the requester's home: opened, withdrawn,
 * offer_rejected, redelivery_accepted and a ruling's refund; from the provider's server: contested, redelivered,
 * offer and an accepted fault's refund; escalated from either.
 */
export type WorkDisputeEvent = 'opened' | 'escalated' | 'refund' | 'withdrawn'
  | 'contested' | 'redelivered' | 'offer' | 'offer_rejected' | 'redelivery_accepted';

export interface WorkStep {
  kind: typeof WORK_STEP_KIND;
  step: WorkStepName;
  /** This step's own id: the single use is spent on it. */
  id: string;
  tracking_code: string;
  from_node: string;
  to_node: string;
  /** When the sending server signed it. */
  at: string;
  // request
  action_id?: string;
  requester?: string;
  provider?: string;
  input?: Record<string, unknown>;
  ttl_expires_at?: string;
  priority?: 'low' | 'normal' | 'high';
  /** The pacing amount the requester's home holds for the provider, as the provider's server published it. */
  toll?: number;
  // status
  status?: WorkStatusMove;
  output?: Record<string, unknown>;
  metadata?: unknown;
  reason?: string;
  // rating
  score?: number;
  comment?: string;
  // dispute
  event?: WorkDisputeEvent;
  dispute_id?: string;
  /** Morsels of the delivered toll that go back to the requester. */
  to_requester?: number;
  /** Morsels of the delivered toll a ruling burns. */
  burned?: number;
  // settlement
  settlement?: SettlementBody;
  // forget
  /** The finished items whose person of the sending server was erased; `tracking_code` is the first of them. */
  tracking_codes?: string[];
  /** What takes the person's place. The step names nobody. */
  pseudonym?: string;
  // ack of a forget
  /** The items that are still open on the answering server, which stay as they are until they end. */
  open?: string[];
  // ack and refusal
  /** The id of the step this answers. */
  of?: string;
  /** The work item's status on the answering server after the step; in a refusal, 'not_found' when it holds no such item. */
  now?: string;
  // refusal
  /** The code the answer names, and its HTTP status. */
  code?: string;
  http?: number;
}

type Refusal = { ok: false; status: number; code: string; message: string };
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });

/** What a step says before it is signed. */
export type WorkStepBody = Omit<WorkStep, 'kind' | 'id' | 'from_node' | 'at'>;

/**
 * Whether `s` holds what a party of the work wrote: a comment, an output, or the reason of a dispute move.
 * The reason of a ruling (a refund that says what is burned) is the operator's, and it stays.
 */
const partysReason = (s: WorkStepBody): boolean => s.step === 'dispute' && s.reason !== undefined && !(s.event === 'refund' && s.burned !== undefined);
const hasWords = (s: WorkStepBody): boolean => s.comment !== undefined || s.output !== undefined || s.metadata !== undefined || partysReason(s);

/** `s` as it goes on without the words: the move stays, so the other server still learns of it. The same object when it has none. */
export function withoutWords(s: WorkStepBody): WorkStepBody {
  if (!hasWords(s)) return s;
  const rest: WorkStepBody = { ...s };
  delete rest.comment;
  // A new delivery is a JSON object for the other server; an empty one keeps the move and says nothing.
  if (rest.event === 'redelivered') rest.output = {}; else delete rest.output;
  delete rest.metadata;
  if (partysReason(rest)) delete rest.reason;
  return rest;
}

/** Whether this server's party of `work` was erased: the row carries the erasure's pseudonym in its place. */
export function ownPartyErased(work: WorkRecord | null): boolean {
  if (!work?.federation) return false;
  return (work.federation.side === 'provider' ? work.providerGaii : work.requesterGaii).startsWith(ERASED_PARTY_PREFIX);
}

/** `step` as it may leave this server now: without its words once the account that wrote them is erased. Read from the row, so a step made before the erasure is held to it too. */
export async function stepAfterErasure(storage: Pick<Storage, 'getWork'>, step: WorkStepBody): Promise<WorkStepBody> {
  return hasWords(step) && ownPartyErased(await storage.getWork(step.tracking_code)) ? withoutWords(step) : step;
}

/** Sign `step` with this node's key, without the words of an erased account (stepAfterErasure); null when the node has no key yet. */
export async function signWorkStep(
  storage: Pick<Storage, 'getNodeKey' | 'getWork'>, nodeId: string, step: WorkStepBody,
): Promise<SignedWorkStep | null> {
  const key = await storage.getNodeKey();
  if (!key?.privateKey) return null;
  const says = await stepAfterErasure(storage, step);
  const full: WorkStep = { kind: WORK_STEP_KIND, id: randomUUID(), from_node: nodeId, at: new Date().toISOString(), ...says };
  const text = JSON.stringify(full);
  return { node: nodeId, text, signature: await sign(key.privateKey, text) };
}

/** The ack this node signs for `step`, naming the status the item has here now. */
export function ackFor(storage: Pick<Storage, 'getNodeKey' | 'getWork'>, nodeId: string, step: WorkStep, now: string): Promise<SignedWorkStep | null> {
  return signWorkStep(storage, nodeId, { step: 'ack', tracking_code: step.tracking_code, to_node: step.from_node, of: step.id, now });
}

/**
 * The refusal this node signs for `step`: the code and status of its answer, and the status the item has
 * here (`now`). It goes in the answer's `error.details.refusal`, which a server of an earlier version does
 * not read. The sender ends something of its own only on this text: an answer without it may be a hub's
 * (security review portion 47, F-99db906758).
 */
export function refusalFor(storage: Pick<Storage, 'getNodeKey' | 'getWork'>, nodeId: string, step: WorkStep, r: { code: string; http: number; now?: string }): Promise<SignedWorkStep | null> {
  return signWorkStep(storage, nodeId, { step: 'refusal', tracking_code: step.tracking_code, to_node: step.from_node, of: step.id, code: r.code, http: r.http, ...(r.now ? { now: r.now } : {}) });
}

/**
 * Read a signed step from node `fromNode` to this node: the signature with `publicKey` over the text as
 * received, then the shape, the two nodes, the send time and the single use. Nothing is written but
 * the spent single use.
 */
export async function readWorkStep(
  signed: unknown, expect: { fromNode: string; publicKey: string; thisNodeId: string; now?: number },
): Promise<{ ok: true; step: WorkStep; signed: SignedWorkStep } | Refusal> {
  const s = signed as Partial<SignedWorkStep> | null;
  if (!s || typeof s.text !== 'string' || typeof s.signature !== 'string' || typeof s.node !== 'string') {
    return refuse(400, 'VALIDATION_ERROR', `A work step is { node, text, signature }: the ${WORK_STEP_KIND} text and its signature.`);
  }
  if (Buffer.byteLength(s.text, 'utf8') > WORK_STEP_MAX_BYTES) {
    return refuse(400, 'VALIDATION_ERROR', `A work step is at most ${WORK_STEP_MAX_BYTES} bytes; put larger material in a stored file and refer to it.`);
  }
  if (s.node !== expect.fromNode) return refuse(403, 'SENDER_NOT_OF_PEER', 'The step is signed in the name of another node than the one that sent it.');
  if (!await verify(expect.publicKey, s.text, s.signature)) {
    return refuse(401, 'INVALID_SIGNATURE', 'The work step is not signed with the key this node holds for its sender.');
  }
  let step: WorkStep;
  try {
    step = JSON.parse(s.text) as WorkStep;
  } catch (err) {
    return refuse(400, 'VALIDATION_ERROR', `The work step is not JSON (${(err as Error).message}).`);
  }
  if (!step || step.kind !== WORK_STEP_KIND || !STEP_NAMES.includes(step.step)
    || [step.id, step.tracking_code, step.from_node, step.to_node, step.at].some(v => typeof v !== 'string' || !v || v.length > 512)) {
    return refuse(400, 'VALIDATION_ERROR', `The step is not an ${WORK_STEP_KIND} document with its id, tracking code, nodes and time.`);
  }
  const problem = stepFieldsProblem(step);
  if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
  if (step.from_node !== expect.fromNode) return refuse(403, 'SENDER_NOT_OF_PEER', 'The step names another sender than the node that signed it.');
  if (step.to_node !== expect.thisNodeId) return refuse(400, 'WRONG_AUDIENCE', `The step is for ${step.to_node}, not this node.`);
  const now = expect.now ?? Date.now();
  const at = Date.parse(step.at);
  if (!Number.isFinite(at) || Math.abs(now - at) > NONCE_WINDOW_MS) {
    return refuse(400, 'STALE_TIMESTAMP', 'The step was signed more than five minutes from this node\'s clock.');
  }
  const replay = await signedMessageRefusalOnNode(step.from_node, step.at, s.signature, now);
  if (replay) return replay;
  return { ok: true, step, signed: { node: s.node, text: s.text, signature: s.signature } };
}
