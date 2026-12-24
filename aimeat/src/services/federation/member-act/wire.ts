/**
 * @file src/services/federation/member-act/wire.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a home node sends when it forwards one tool call of its person to a node where the
 *   person has a member account, and the receipt that node answers with (federation phase 3, decisions
 *   V1, V3 and V7 of 2026-12-13). Both sides read this file, so the two cannot sign different things.
 *
 *   THE REQUEST. POST /v1/federation/act with `{ request_id, ghii, agent, scopes, tool, input }`, signed
 *   by the home node (services/signed-node-request.ts signNodeRequest) over the fields of
 *   actSignedFields(): the person, when their home account was made, the acting agent, the scopes,
 *   the tool, the request id and the SHA-256 of the input as JSON. So the input cannot be changed on the way, and the signed request is
 *   taken once (the nonce).
 *
 *   THE RECEIPT. The node that ran the call signs `{ request_id, node, home, ghii, agent, tool, status,
 *   result_hash, at }` with its own key. The home node checks it with the key it holds for that peer
 *   and keeps both signatures with the usage row (decision V7, P20): its own over the request, and the
 *   other node's over the answer.
 * @structure ActBody · actBodySchema · inputHash() · actSignedFields() · ACT_WAIT_HEADER · actWaitMs() ·
 *   receiptQuerySchema · receiptQueryFields() · ActReceipt · receiptMessage() · signReceipt() · receiptValid() · receiptSignedBy()
 * @usage const headers = await signNodeRequest(storage, config, peer.nodeId, actSignedFields(body));
 * @version-history
 *   v1.5.0 — 2026-12-23 — A receipt carries the node's ML-DSA-65 signature too; receipt-pq.ts asks for it (security
 *     review portion 46).
 *   v1.4.0 — 2026-12-23 — The home's wait as a header, and the question for the receipt of a call it got no answer to
 *     (security review portion 46, F-e8f42fc428).
 *   v1.3.0 — 2026-12-16 — `money_room` in the call and `money`, the charges, in the receipt, each signed only when present
 *     (federation phase A.3).
 *   v1.2.0 — 2026-12-16 — `pacing_hold` in the call and `paced` in the receipt, each signed only when present, so a
 *     call that holds nothing signs the same fields as before (federation phase A.2).
 *   v1.1.0 — 2026-12-14 — `person_id`, the person's persistent identifier, among the signed fields
 *     (federation phase 4, 4.1).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { createHash } from 'node:crypto';
import { z } from 'zod';
import { sign, verify } from '../../../auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaSign } from '../../../auth/node-pq-key.js';
import { NODE_ID_SCHEMA } from '../../../tool-catalog/member-node.js';
import { INPUT_LIMITS } from '../../../models/input-limits.js';

/** The most one forwarded call holds of the person's balance (federation phase A.2, pacing.ts). */
export const FORWARD_HOLD_MAX = 1000;

/** The largest tool input a forwarded call carries, as JSON. The same as one memory value. */
export const ACT_INPUT_MAX_BYTES = 1024 * 1024;

export const actBodySchema = z.object({
  request_id: z.string().max(INPUT_LIMITS.id).regex(/^fa-[a-z0-9]{8,64}$/),
  /** The person, a GHII of the sending node. */
  ghii: z.string().min(3).max(320),
  /** Who acts at home: the agent's GAII, or the person's GHII when they act in person. */
  agent: z.string().min(3).max(400),
  /** What the actor may do at home. The receiving node narrows it further and never widens it. */
  scopes: z.array(z.string().min(1).max(120)).max(200),
  tool: z.string().min(3).max(120),
  input: z.record(z.string(), z.unknown()),
  /**
   * When the person's home account was made. The member account holds the time of the account it
   * was made for (FED-35), so a newcomer under a freed home name never acts in a former person's.
   */
  ghii_created_at: z.string().max(INPUT_LIMITS.name).optional(),
  /** The person's persistent identifier (federation phase 4): the member account is found by it. */
  person_id: z.string().max(32).regex(/^ap1-[A-Za-z0-9_-]{22}$/).optional(),
  /** Morsels the home node holds of the person's balance for what the call paces (federation phase A.2). */
  pacing_hold: z.number().int().min(1).max(FORWARD_HOLD_MAX).optional(),
  /** What the person's day limit at home leaves in money, per currency in micro-units (federation phase A.3). */
  money_room: z.record(z.string().length(3).regex(/^[A-Z]{3}$/), z.number().int().min(0)).optional(),
}).strict();

/** One money charge a receipt signs: the tracking code, the amount in micro-units and the currency. */
const moneyChargeSchema = z.object({
  id: z.string().min(1).max(INPUT_LIMITS.id), amount: z.number().int().min(1), currency: z.string().length(3).regex(/^[A-Z]{3}$/),
}).strict();

/** A money room as one string: the currencies in code-point order, so both nodes sign the same text. */
export function moneyRoomText(room: Record<string, number> | undefined): string {
  return room ? JSON.stringify(Object.keys(room).sort().map(c => [c, room[c]])) : '';
}

export type ActBody = z.infer<typeof actBodySchema>;

/** SHA-256 of the input as JSON, hex. JSON.stringify keeps the key order, so both sides get one string. */
export function inputHash(input: unknown): string {
  return createHash('sha256').update(JSON.stringify(input ?? {})).digest('hex');
}

/** The fields the home node's signature covers. */
export function actSignedFields(body: ActBody): Record<string, string> {
  return {
    request_id: body.request_id,
    ghii: body.ghii,
    agent: body.agent,
    scopes: [...body.scopes].sort().join(' '),
    tool: body.tool,
    input_hash: inputHash(body.input),
    ghii_created_at: body.ghii_created_at ?? '',
    person_id: body.person_id ?? '',
    // Only when the call holds something: a call without a hold signs what it signed before phase A.2.
    ...(body.pacing_hold ? { pacing_hold: String(body.pacing_hold) } : {}),
    ...(body.money_room ? { money_room: moneyRoomText(body.money_room) } : {}),
  };
}

/**
 * How long the home waits for the answer, in ms, as a header of the call. It is not among the signed fields
 * and not in the body, whose shape an older server checks strictly, so such a server takes the call as before.
 * It can only make the wait shorter than what the receiver allows by itself.
 */
export const ACT_WAIT_HEADER = 'x-act-wait-ms';
/** How long a home waits when the call does not say: what every version before the header waited. */
export const DEFAULT_FORWARD_MS = 15_000;
const ACT_WAIT_MAX_MS = 60_000;

/** How long the home of this call waits for its answer. */
export function actWaitMs(headers: Record<string, string | string[] | undefined>): number {
  const raw = headers[ACT_WAIT_HEADER];
  const n = Number(Array.isArray(raw) ? raw[0] : raw);
  return Number.isFinite(n) && n >= 1 ? Math.min(Math.trunc(n), ACT_WAIT_MAX_MS) : DEFAULT_FORWARD_MS;
}

/** The question a home asks about a call it got no answer to. */
export const receiptQuerySchema = z.object({ request_id: z.string().max(INPUT_LIMITS.id).regex(/^fa-[a-z0-9]{8,64}$/) }).strict();

/** The fields the home's signature over that question covers; `asks` keeps it apart from a call. */
export function receiptQueryFields(requestId: string): Record<string, string> {
  return { asks: 'receipt', request_id: requestId };
}

export interface ActReceipt {
  request_id: string;
  /** The node that ran the call. */
  node: string;
  /** The home node that asked. */
  home: string;
  ghii: string;
  agent: string;
  tool: string;
  /** The status the tool answered with on the node that ran it. */
  status: number;
  result_hash: string;
  at: string;
  /** The morsels of the home's hold the call used (federation phase A.2); absent when it held nothing. */
  paced?: number;
  /** The money charges the call booked for the member account (federation phase A.3); absent when none. */
  money?: Array<{ id: string; amount: number; currency: string }>;
  signature: string;
  /** The same text signed with the node's ML-DSA-65 key; a home of an older version does not read it. */
  pq_signature?: string;
}

export const receiptSchema = z.object({
  request_id: z.string().max(INPUT_LIMITS.id), node: NODE_ID_SCHEMA, home: NODE_ID_SCHEMA,
  ghii: z.string().max(INPUT_LIMITS.id), agent: z.string().max(INPUT_LIMITS.id), tool: z.string().max(INPUT_LIMITS.name),
  status: z.number().int(), result_hash: z.string().max(INPUT_LIMITS.id), at: z.string().max(INPUT_LIMITS.name),
  paced: z.number().int().min(0).max(FORWARD_HOLD_MAX).optional(),
  money: z.array(moneyChargeSchema).max(100).optional(),
  signature: z.string().max(INPUT_LIMITS.key),
  pq_signature: z.string().max(16_384).optional(),
});

/** The string a receipt's signature covers. The key order is the wire format. */
export function receiptMessage(r: Omit<ActReceipt, 'signature' | 'pq_signature'>): string {
  return `aimeat-member-act-receipt\n${JSON.stringify({
    request_id: r.request_id, node: r.node, home: r.home, ghii: r.ghii, agent: r.agent,
    tool: r.tool, status: r.status, result_hash: r.result_hash, at: r.at,
    ...(r.paced !== undefined ? { paced: r.paced } : {}),
    ...(r.money?.length ? { money: r.money } : {}),
  })}`;
}

export async function signReceipt(privateKey: string, r: Omit<ActReceipt, 'signature' | 'pq_signature'>): Promise<ActReceipt> {
  const text = receiptMessage(r);
  return { ...r, signature: await sign(privateKey, text), pq_signature: mlDsaSign(deriveNodeMlDsaKey(privateKey), text) };
}

/** Is this receipt signed by `publicKey`, for this request, over this result? */
export async function receiptValid(
  publicKey: string, receipt: ActReceipt, expect: { request_id: string; node: string; home: string; result: unknown },
): Promise<boolean> {
  return receipt.result_hash === inputHash(expect.result) && receiptSignedBy(publicKey, receipt, expect);
}

/** Is this receipt signed by `publicKey`, for this request? Asked alone for a receipt fetched later, which comes without the result. */
export async function receiptSignedBy(
  publicKey: string, receipt: ActReceipt, expect: { request_id: string; node: string; home: string },
): Promise<boolean> {
  if (receipt.request_id !== expect.request_id || receipt.node !== expect.node || receipt.home !== expect.home) return false;
  const { signature, ...signed } = receipt;
  return verify(publicKey, receiptMessage(signed), signature);
}
