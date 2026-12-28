/**
 * @file src/services/federation-acts/forward.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The home node's half of a forwarded tool call (federation phase 3, decisions V1, V3, V5
 *   and V7 of 2026-12-13): a person's AI, connected to their home node only, calls a tool for an
 *   organism, a workspace or an app on another node where the person has a member account, and this
 *   node sends the call there and hands back the answer.
 *
 *   ONE IMPLEMENTATION. The node MCP's wrapper (mcp/member-node-forward.ts), POST
 *   /v1/federation/forward (routes/federation-sync/member-act.ts, which the connector MCP and the CLI
 *   dispatch call) and aimeat_discover's search of the person's other nodes (discover.ts) all call
 *   forwardToolCall().
 *
 *   WHAT THIS NODE CHECKS before anything leaves: the call started here (one that another server sent
 *   goes no further, Core FED-60); the tool is one that is forwarded (tool-catalog/member-node.ts); the
 *   caller may use it here (its scopes cover the tool, as the MCP surface already asks); the other node
 *   is an active peer; and the person has let this node act for them there (consent.ts; without it 403
 *   CONSENT_REQUIRED with the address where they allow it).
 *   The other node checks everything again on its side (act.ts) and narrows the scopes further.
 *
 *   THE ANSWER keeps the other node's status and code for a refusal. The receipt it signs is checked
 *   with the key this node holds for that peer, and the call is recorded as one usage row of the
 *   surface `federation`, with this node's signature over the request and the other node's over the
 *   answer (V7). The member account's organisms there, which come with every answer, update the
 *   person's membership map (memberships.ts).
 * @structure ForwardCaller · forwardCallerOf() · sentHereRefusal() · ForwardRefusal · registerForwarding() · forwardingDeps() · forwardToolCall() · nodeForCall()
 * @usage const out = await forwardToolCall(deps, caller, { node, tool, input });
 * @version-history
 *   2026-12-28 — A call that another server sent here is refused for every tool, in this one place (security
 *     review portion 89).
 *   2026-12-28 — A refusal the other node wrote says so (`refused_there`), so the AI that reads it is told that
 *     the words are data (security review portion 87).
 *   2026-12-24 — An answer that comes after the account was erased, or its connection ended, writes nothing on the membership map.
 *   2026-12-24 — A connected home account's calls to the AIMEAT the computer joined run in its person's account there (home-link/home-account.ts).
 *   2026-12-23 — A receipt needs the server's ML-DSA-65 signature too once it has sent one (receipt-pq.ts; security
 *     review portion 46).
 *   2026-12-23 — A receipt may charge only what the call allowed; a call with no answer keeps its hold and room until
 *     the other server says how it ended; an address to press comes from this node alone; an organism two servers
 *     name stays with the first (security review portion 46, F-9302488c61, F-e8f42fc428, F-836339cdaa, F-15f08bd55a).
 *   2026-12-16 — A call that can charge money carries the room the person's money limit leaves (`money_room`); the
 *     receipt's `money` goes to the person's tally, the counter and the usage rows of the statement (federation phase A.3).
 *   2026-12-16 — A call that paces carries a hold of the person's balance (`pacing_hold`); the receipt's `paced`
 *     settles it, the rest comes back, and a call without a valid receipt returns all of it (federation phase A.2).
 *   2026-12-14 — The call carries the person's persistent identifier, signed (federation phase 4, 4.1).
 *   v1.0.0 — 2026-12-13 — Initial (federation phase 3).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { PeerInfo } from '../federation.js';
import { signNodeRequest } from '../signed-node-request.js';
import { PerNode } from '../../auth/node-auth.js';
import { peerFetch } from '../../utils/peer-fetch.js';
import { HOME_ACCOUNT_TOOLS, isForwardedTool } from '../../tool-catalog/member-node.js';
import { scopeAllowsTool } from '../../tool-catalog/scopes.js';
import { heldScopes } from '../../auth/effective-scopes.js';
import type { CallerContext } from '../caller-context.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { usageActorOfPrincipal } from '../caller-facts.js';
import { logger } from '../../utils/logger.js';
import { ACT_INPUT_MAX_BYTES, ACT_WAIT_HEADER, DEFAULT_FORWARD_MS, actSignedFields, receiptSchema, receiptValid, type ActBody } from '../federation/member-act/wire.js';
import { receiptPqValid } from '../federation/member-act/receipt-pq.js';
import { actConsentRefusal, hasActConsent, withoutPress } from './internal/consent.js';
import { accountEndedThere, linkedAccount, notConnectedRefusal, organismsThere } from '../home-link/home-account.js';
import { hiddenOwnerRecordRefusal, READ_AS_OWNER_REQUIRED } from '../owner-scope/scope-read.js';
import { homeLogOf } from '../identity-record/person-store.js';
import { cleanOrganisms, forgetMemberNode, nodeOfOrganism, recordMembershipsWhile, sameAccount } from '../federation/member-act/memberships.js';
import { holdForForward, PACED_TOOLS } from '../federation/member-act/pacing.js';
import { reserveMoneyRoom } from '../federation/member-act/money.js';
import { closeOpenCall, openCall, settleOpenCall, type CallReceipt } from '../federation/member-act/open-calls.js';
import { utcDayOf } from '../federation-record/use-counter.js';
import { workSpentToday } from '../federation/work/requester.js';

export interface ForwardDeps { storage: Storage; config: AimeatConfig; peers: ReadonlyMap<string, PeerInfo> | undefined }

/** Who asks: the principal at home (an agent's GAII or the person's GHII), the person, and what it may do. */
export interface ForwardCaller {
  principal: string; ownerGhii: string; scopes: readonly string[];
  /**
   * The server that sent this call here, when one did (CallerContext.relay): it is not sent on. The token
   * with this mark is made in act.ts and used in this process on the tools' own routes, never on an MCP session.
   */
  relay?: string;
}

/** The caller of a forwarded call from the request's caller. A service or a route builds it here, so no mark is left out. */
export function forwardCallerOf(caller: Pick<CallerContext, 'principal' | 'ownerGhii' | 'auth' | 'relay'>): ForwardCaller {
  // The person in person holds every word a person may hold (auth/effective-scopes.ts heldScopes).
  return { principal: caller.principal, ownerGhii: caller.ownerGhii, scopes: heldScopes(caller.auth), ...(caller.relay ? { relay: caller.relay } : {}) };
}

/** Why a call that another server sent here is not sent on: what it may do and use was decided for this server (Core FED-60). Null for any other call. */
export function sentHereRefusal(caller: { relay?: string }): { status: 403; code: 'NOT_FORWARDED'; message: string } | null {
  return caller.relay
    ? { status: 403, code: 'NOT_FORWARDED', message: 'This call came from another server, so it runs here only and is not sent on to a third one.' } : null;
}

export interface ForwardRefusal {
  ok: false; status: number; code: string; message: string; details?: unknown; node: string;
  /** The other node wrote the message, so it is text from outside for the AI that reads it (tool-catalog/others-text.ts). */
  refused_there?: true;
}
export interface ForwardSuccess {
  ok: true; node: string; result: unknown; request_id: string;
  /** The morsels of the person's balance the call paced on the other server, when it could pace (phase A.2). */
  paced?: number;
  /** The money the other server charged the call, as its receipt signs it (phase A.3). */
  money?: Array<{ id: string; amount: number; currency: string }>;
}

/** Each node's storage, config and live peer registry, filed at start (server-bootstrap/service-init.ts). */
const filed = new PerNode<ForwardDeps>('none');

/** File a node, so its MCP surface can forward (mcp/member-node-forward.ts reads it). */
export function registerForwarding(deps: ForwardDeps, nodeId?: string): void {
  filed.set(deps, nodeId);
}

/** The filed deps of `nodeId`, or undefined when that node filed none. */
export function forwardingDeps(nodeId: string): ForwardDeps | undefined {
  const d = filed.getFor(nodeId);
  return d && d.config.nodeId === nodeId ? d : undefined;
}

function refusal(node: string, status: number, code: string, message: string, details?: unknown): ForwardRefusal {
  return { ok: false, status, code, message, node, ...(details !== undefined ? { details } : {}) };
}

/** A refusal with the code and the message the other node answered. */
function refusalFromThere(...args: Parameters<typeof refusal>): ForwardRefusal {
  return { ...refusal(...args), refused_there: true };
}

/**
 * The node a call goes to, or null for this node: `node` when the caller named another one, else the
 * node of the call's organism on the person's membership map when this node does not hold it.
 */
export async function nodeForCall(
  deps: Pick<ForwardDeps, 'storage' | 'config'>, ownerGhii: string, input: Record<string, unknown>,
): Promise<string | null> {
  const named = typeof input.node === 'string' ? input.node.trim() : '';
  if (named) return named === deps.config.nodeId ? null : named;
  const organismId = typeof input.organism_id === 'string' ? input.organism_id : '';
  if (!organismId || await deps.storage.getOrganism(organismId)) return null;
  return nodeOfOrganism(deps.storage, ownerGhii, organismId);
}

/** Send one tool call of `caller` to `node`, and give back its answer. Never throws. */
export async function forwardToolCall(
  deps: ForwardDeps, caller: ForwardCaller,
  call: { node: string; tool: string; input: Record<string, unknown>; timeoutMs?: number },
): Promise<ForwardSuccess | ForwardRefusal> {
  const { storage, config } = deps;
  const { node, tool } = call;
  const { node: _drop, ...input } = call.input;
  void _drop;
  const sentHere = sentHereRefusal(caller);
  if (sentHere) return refusal(node, sentHere.status, sentHere.code, sentHere.message);
  if (!isForwardedTool(tool)) {
    return refusal(node, 400, 'NOT_FORWARDED', `${tool} works on this server only; it is not sent to another one.`);
  }
  if (node === config.nodeId) return refusal(node, 400, 'SAME_NODE', `${node} is this server; call ${tool} without node.`);
  if (!scopeAllowsTool([...caller.scopes], tool)) {
    return refusal(node, 403, 'SCOPE_DENIED', `This session may not use ${tool} here, so it is not sent to ${node} either.`);
  }
  const peer = deps.peers?.get(node);
  if (!peer || peer.status !== 'active') {
    return refusal(node, 404, 'NOT_A_PEER', `${config.nodeId} has no active link to ${node}, so it cannot send the call there.`);
  }
  // The AIMEAT this computer joined: the account connected there acts in its person's own account, whose
  // balance paces the call there, and which charges no money for it (services/home-link/).
  const own = await linkedAccount(deps, caller.ownerGhii, node);
  if (!own) {
    const r = await notConnectedRefusal(deps, caller.ownerGhii, node);
    if (r) return refusal(node, r.status, r.code, r.message);
    if (HOME_ACCOUNT_TOOLS.has(tool)) return refusal(node, 400, 'NOT_FORWARDED', `${tool} works on this server only; it is not sent to ${node}.`);
  }
  if (!own && !await hasActConsent(storage, caller.ownerGhii, node)) {
    const r = actConsentRefusal(config, node);
    return refusal(node, r.status, r.code, r.message, r.details);
  }
  // When the person's account here was made: the other node opens only the member account made for
  // this very person, never one a former holder of the name left there (FED-35).
  const createdAt = (await storage.getGHII(caller.ownerGhii))?.createdAt;
  const body: ActBody = {
    request_id: `fa-${randomBytes(12).toString('hex')}`,
    ghii: caller.ownerGhii, agent: caller.principal, scopes: [...caller.scopes], tool, input,
    ...(createdAt && Number.isFinite(Date.parse(createdAt)) ? { ghii_created_at: new Date(createdAt).toISOString() } : {}),
    // The persistent identifier: the other node finds the member account by it (federation phase 4).
    person_id: (await homeLogOf(storage, config, caller.ownerGhii)).id,
  };
  if (Buffer.byteLength(JSON.stringify(body)) > ACT_INPUT_MAX_BYTES) {
    return refusal(node, 413, 'TOO_LARGE', `The input is larger than ${ACT_INPUT_MAX_BYTES} bytes, the most one forwarded call carries.`);
  }
  // A call that can pace takes a hold of the person's balance with it (phase A.2). The receipt settles
  // it: what it says the call used stays out, the rest comes back.
  const day = utcDayOf();
  const hold = own ? 0 : await holdForForward({ storage }, {
    ownerGhii: caller.ownerGhii, tool, requestId: body.request_id, node,
    workSpent: () => workSpentToday(storage, caller.ownerGhii),
  });
  if (hold > 0) body.pacing_hold = hold;
  // The money the person's limit leaves today travels with a call that can charge money (phase A.3).
  // Reserved at once, so a second call at the same moment finds it taken; settled on the receipt.
  const moneyRoom = !own && PACED_TOOLS.has(tool) ? await reserveMoneyRoom(storage, caller.ownerGhii) : null;
  if (moneyRoom) body.money_room = moneyRoom;
  const text = JSON.stringify(body);
  const started = Date.now();
  const waitMs = call.timeoutMs ?? DEFAULT_FORWARD_MS;
  const used = {
    request_id: body.request_id, node, owner: caller.ownerGhii, principal: caller.principal, tool, hold, room: moneyRoom,
    day, opened_at: new Date(started).toISOString(),
  };
  const headers = await signNodeRequest(storage, config, node, actSignedFields(body));
  if (!headers['x-signature']) {
    await settleOpenCall(storage, used, null);
    return refusal(node, 503, 'NO_NODE_KEY', `${config.nodeId} has no signing key yet, so it cannot send calls to other servers.`);
  }
  // Kept before it leaves, so what it used is counted also when its answer comes late or this server
  // stops meanwhile (open-calls.ts). A tool that cannot use anything needs no record.
  const paces = PACED_TOOLS.has(tool);
  if (paces) {
    try {
      await openCall(storage, used, waitMs);
    } catch (err) {
      await settleOpenCall(storage, used, null);
      logger.error('A forwarded call could not be recorded, so it was not sent', { node, tool, error: (err as Error).message });
      return refusal(node, 503, 'CALL_NOT_RECORDED', `${config.nodeId} could not record the call, so it was not sent. Try again.`);
    }
  }
  /** Settle by the receipt, or give everything back when the call did not run. */
  const settle = async (receipt: CallReceipt) => (paces ? await closeOpenCall(storage, body.request_id, receipt) : await settleOpenCall(storage, used, receipt)) ?? { paced: 0, charges: [] };
  const unknownEnd = paces ? ` The call may still have run there: do not repeat it before you have looked.${hold > 0 ? ` ${hold} morsels stay held until ${node} says how it ended.` : ''}` : '';
  const answer = await peerFetch(`${peer.url.replace(/\/+$/, '')}/v1/federation/act`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', [ACT_WAIT_HEADER]: String(waitMs), ...headers }, body: text,
  }, { timeoutMs: waitMs });
  const record = (outcome: 'ok' | 'refused' | 'error', reason: string, receiptSignature = '', paced = 0) => recordUsageCall({
    ownerGhii: caller.ownerGhii, actorGaii: caller.principal, actorKind: usageActorOfPrincipal(caller.principal), surface: 'federation',
    coordinate: `${tool}@${node}`, outcome, reason, durationMs: Date.now() - started,
    ...(paced > 0 ? { chargedUnits: paced, unit: 'morsels' } : {}),
    meta: { request_id: body.request_id, direction: 'out', home_signature: headers['x-signature'], receipt_signature: receiptSignature, ...(hold > 0 ? { pacing_hold: hold, paced } : {}) },
  });
  if (!answer.ok) {
    record('error', answer.reason);
    if (answer.notSent) {
      await settle(null);
      return refusal(node, 502, 'NODE_UNREACHABLE', `${node} did not answer (${answer.reason}). Try again later.`);
    }
    // It may have arrived: what it can use stays taken until the other server says how it ended.
    return refusal(node, 502, 'NODE_UNREACHABLE', `${node} did not answer (${answer.reason}).${unknownEnd || ' Try again later.'}`);
  }
  const envelope = (answer.json ?? {}) as { data?: Record<string, unknown>; error?: { code?: string; message?: string } };
  if (answer.status >= 400 || !envelope.data) {
    const code = envelope.error?.code ?? 'FORWARD_REFUSED';
    // Refused before it ran (no receipt): nothing of the hold or the room was used. A server error, and a
    // refusal because the call was taken already, do not say that; the end is asked for later.
    if (answer.status >= 400 && answer.status < 500 && code !== 'CALL_TAKEN') await settle(null);
    record(answer.status === 403 || answer.status === 401 ? 'refused' : 'error', code);
    // The node said the person has no member account there: it leaves the person's map.
    if (code === 'NO_MEMBER_ACCOUNT') await forgetMemberNode(storage, caller.ownerGhii, node).catch(err => logger.warn('The membership map could not be updated', { node, error: (err as Error).message }));
    if (own && code === 'HOME_ACCOUNT_NOT_CONNECTED') await accountEndedThere(deps, caller.ownerGhii, node).catch(err => logger.warn('home-link: the end of the connected account could not be written', { node, error: (err as Error).message }));
    return refusalFromThere(node, answer.status >= 400 ? answer.status : 502, code, envelope.error?.message ?? `${node} did not run the call.`);
  }
  const data = envelope.data;
  const receipt = receiptSchema.safeParse(data.receipt);
  const ok = data.ok === true;
  const signedOver = ok ? data.result : data.error;
  if (!receipt.success || !await receiptValid(peer.publicKey, receipt.data, { request_id: body.request_id, node, home: config.nodeId, result: signedOver })
    || !await receiptPqValid(storage, peer, receipt.data)) {
    record('error', 'BAD_RECEIPT');
    logger.warn('A forwarded call came back without a valid receipt', { node, tool });
    return refusal(node, 502, 'BAD_RECEIPT', `${node} answered without a valid signed receipt, so the answer is not used.${unknownEnd}`);
  }
  try {
    // The account may have been erased, or its connection ended, while the call ran.
    const organisms = cleanOrganisms(data.memberships);
    if (own) await organismsThere(deps, caller.ownerGhii, node, organisms);
    else await recordMembershipsWhile(storage, caller.ownerGhii, node, organisms, () => sameAccount(storage, caller.ownerGhii, createdAt));
  } catch (err) {
    logger.warn('The membership map could not be updated', { node, error: (err as Error).message });
  }
  const status = typeof data.status === 'number' ? data.status : 200;
  // What the receipt says the call used, within what the call allowed: the hold, the person's money tally,
  // the counter and one usage row per charge for the money statement (open-calls.ts settleOpenCall).
  const { paced, charges } = await settle(receipt.data);
  if (!ok) {
    const e = (data.error ?? {}) as { code?: string; message?: string; details?: unknown };
    record(status === 403 || status === 401 ? 'refused' : 'error', e.code ?? 'FORWARD_REFUSED', receipt.data.signature, paced);
    // The permission that is missing is this agent's own, here: the person allows it on this server.
    const ask = own && e.code === READ_AS_OWNER_REQUIRED
      ? hiddenOwnerRecordRefusal({ key: String(input.key ?? ''), visibility: 'private' }, caller.principal, config.baseUrl) : null;
    if (ask) return refusal(node, status, ask.error, `${ask.message} ${ask.how_to_fix}`, { ...(ask.allow_url ? { allow_url: ask.allow_url } : {}), one_press: ask.one_press });
    return refusalFromThere(node, status, e.code ?? 'FORWARD_REFUSED', e.message ?? `${node} refused the call.`, withoutPress(e.details));
  }
  record('ok', '', receipt.data.signature, paced);
  return { ok: true, node, result: data.result, request_id: body.request_id, ...(hold > 0 ? { paced } : {}), ...(charges.length ? { money: charges } : {}) };
}
