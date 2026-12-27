/**
 * @file src/services/exchange/contract-end.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Ending an EXCHANGE contract, from either side.
 *
 *   THE BUYER may pause or end their own contract at any time (switchContractOff). Written once for
 *   POST /v1/exchange/entitlements/off and aimeat_exchange_contract_off; an extension's short name is found
 *   here as the acceptance finds it (coherence remark 6).
 *
 *   THE SELLER may end a contract in which nothing paid is left (endContractAsSeller; Jouni, 2026-12-22). A
 *   contract goes on after its listing is taken down, so a seller who wants no more work needs a way to say
 *   so to the buyers they have. A paid period or block runs to its end: the refusal says what is left. The
 *   decision is made on the stored contract when it is written, so a buyer whose call pays for a period at
 *   the same moment keeps it. Both parties get the event, and the buyer gets a message.
 *
 *   WITH THE PAID TERM (`when: 'term_ends'`; Jouni, 2026-12-22). The first call after a paid period pays for the
 *   next one, so a buyer who calls often leaves the seller no moment with nothing paid. The seller says it once:
 *   the paid term works to its end, no call opens a new one, and the contract has then ended by itself
 *   (metered/meter.ts asItStands). The buyer is told at once, and `keep` takes it back until then.
 * @structure switchContractOff · CONTRACT_END_WHEN · endContractAsSeller · contractEndView · normaliseConsumer · ContractEndRefusal
 * @usage
 *   const off = await switchContractOff(storage, { consumerGaii, owner, ext, action, mode: 'revoke' });
 *   const out = await endContractAsSeller({ storage, config }, { owner, consumer: 'bob', ext, action });
 * @version-history
 *   v1.1.0 — 2026-12-23 — `when`: the seller ends a contract with its paid term, and may take that back.
 *     normaliseConsumer takes the full name of a person's outside app, as the list of consumers shows it.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 36, coherence C3 and remark 6). normaliseConsumer
 *     moved here from routes/exchange.ts.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { isGEAI, localAccountName, parseGEAI } from '../../utils/gaii.js';
import { findExtension } from '../component-address/address.js';
import {
  changeEntitlement, noteContractEnded, pauseEntitlement, readContractForCall, revokeEntitlement, type MeteredEntitlement,
} from '../metered/entitlements.js';
import { heldSince, isEarlierHolders } from '../metered/holder.js';
import { asItStands, paidLeft, type GivenUp } from '../metered/meter.js';
import { isPartyRef } from '../parties/contract.js';
import { givenUpView, periodEndWords } from './accept.js';
import { sendExchangeNotice } from './notice.js';

export interface ContractEndRefusal { ok: false; status: number; code: string; message: string; details?: Record<string, unknown> }

/**
 * A person or agent of this node as a request names them, in the form a contract keeps: `alice` and
 * `bot#alice` get the node added, a full identity of this node is taken as it is, anything else is null. An
 * identity of another node is null too: this node's gate only sees principals it authenticated.
 */
export function normaliseConsumer(raw: string, nodeId: string): string | null {
  const v = raw.trim();
  if (!v || /\s/.test(v)) return null;
  // An app of a person here holds its contract under its own full name (`eco:drum-news#alice@node`).
  if (isGEAI(v)) return parseGEAI(v)?.node === nodeId ? v : null;
  // A bare name is the owner; a bare `bot#alice` names an agent on this node. Both complete the same way.
  if (!v.includes('@')) {
    return /^[A-Za-z0-9_.-]+(#[A-Za-z0-9_.-]+)?$/.test(v) ? `${v}@${nodeId}` : null;
  }
  const [local, node, ...rest] = v.split('@');
  if (rest.length || !local || !node || node !== nodeId) return null;
  return /^[A-Za-z0-9_.-]+(#[A-Za-z0-9_.-]+)?$/.test(local) ? v : null;
}

/** The contract `consumerGaii` holds at the coordinate; a short extension name reaches the stored one. */
async function contractAt(
  storage: Storage, consumerGaii: string, owner: string, ext: string, action: string, purpose?: 'manage',
): Promise<MeteredEntitlement | null> {
  const exact = await readContractForCall(storage, consumerGaii, ext, action);
  if (exact) return exact;
  const stored = await findExtension(storage, ext, owner, purpose);
  return stored && stored.name !== ext ? readContractForCall(storage, consumerGaii, stored.name, action) : null;
}

/** The buyer pauses (reversible) or ends their own contract, whatever is left in it. */
export async function switchContractOff(storage: Storage, i: {
  /** The caller's resolved identity and account name. */ consumerGaii: string; owner: string;
  ext: string; action: string; mode: 'pause' | 'revoke';
}): Promise<{ ok: true; ext: string; action: string; mode: 'pause' | 'revoke'; applied: boolean } | ContractEndRefusal> {
  const ent = await contractAt(storage, i.consumerGaii, i.owner, i.ext, i.action);
  if (!ent || localAccountName(ent.consumerGaii) !== i.owner) {
    return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No entitlement of yours for that capability' };
  }
  const applied = await (i.mode === 'revoke' ? revokeEntitlement : pauseEntitlement)(storage, i.consumerGaii, ent.ext, ent.action);
  return { ok: true, ext: ent.ext, action: ent.action, mode: i.mode, applied };
}

const NOT_YOURS = 'You have no contract with that buyer for that capability';

const paidCalls = (n: number): string => `${n} paid ${n === 1 ? 'call' : 'calls'}`;
/** What is left, for the seller who asked to end it now. */
function leftText(left: GivenUp, ending: boolean): string {
  const what = left.model === 'subscription' ? `The buyer has paid for a period that runs until ${periodEndWords(left.validUntil)}.` : `The buyer has ${paidCalls(left.callsRemaining)} left.`;
  const then = left.model === 'subscription' ? 'at that moment' : 'when they are used';
  return `${what} ${ending ? `The contract ends ${then}, as you asked before.`
    : `End it with when "term_ends": then the contract ends ${then}, and the buyer is not charged again.`}`;
}

/** What the buyer is told when the seller ends the contract with its paid term, or takes that back. */
function termNotice(seller: string, label: string, left: GivenUp, ends: boolean): { subject: string; body: string } {
  const rest = left.model === 'subscription' ? `the period you have paid for runs until ${periodEndWords(left.validUntil)}` : `you have ${paidCalls(left.callsRemaining)} left`;
  return ends
    ? {
      subject: 'EXCHANGE — contract ends when your paid term is used',
      body: `${seller} ends your contract for ${label} when what you have paid for is used: ${rest}, and it works to its end. You are not charged for a new ${left.model === 'subscription' ? 'period' : 'block'}. `
        + 'If the offering is still listed then, you can accept it again for a new contract.',
    }
    : {
      subject: 'EXCHANGE — your contract goes on',
      body: `${seller} took back the end of your contract for ${label}, so it goes on as before: ${rest}, and the first call after that pays for a new ${left.model === 'subscription' ? 'period' : 'block'}.`,
    };
}

/**
 * When the seller's end takes effect: `now`, refused while something paid is left; `term_ends`, at once when
 * nothing paid is left and otherwise when it is used; `keep` takes back an end that has not come yet.
 */
export const CONTRACT_END_WHEN = ['now', 'term_ends', 'keep'] as const;
export type ContractEndWhen = typeof CONTRACT_END_WHEN[number];

/** What the call answers on every surface. `ends_with_term` is what the buyer uses before the contract ends; null when no end is waiting. */
export function contractEndView(out: { entitlement: MeteredEntitlement; already: boolean }): Record<string, unknown> {
  const e = out.entitlement;
  return {
    consumer: e.consumerGaii, ext: e.ext, action: e.action, state: e.state, already_ended: out.already,
    ends_with_term: e.endsWithTerm && e.state !== 'revoked' ? givenUpView(paidLeft(e, Date.now())) : null,
  };
}

/** The seller ends a contract: at once when nothing paid is left, or when the paid term is used. */
export async function endContractAsSeller(deps: { storage: Storage; config: AimeatConfig }, i: {
  /** The caller's account name: the seller. */ owner: string;
  /** The buyer: an account, one of its agents, or an outside party's reference (`party:…`). */ consumer: string;
  ext: string; action: string; /** `now` when absent. */ when?: ContractEndWhen;
}): Promise<{ ok: true; entitlement: MeteredEntitlement; /** The contract had ended before this call. */ already: boolean } | ContractEndRefusal> {
  const { storage, config } = deps;
  const when = i.when ?? 'now';
  const refuse = (status: number, code: string, message: string, details?: Record<string, unknown>): ContractEndRefusal =>
    ({ ok: false, status, code, message, ...(details ? { details } : {}) });
  if (!i.consumer || !i.ext || !i.action) return refuse(400, 'BAD_REQUEST', 'consumer, ext and action are required');
  const consumer = isPartyRef(i.consumer) ? i.consumer : normaliseConsumer(i.consumer, config.nodeId);
  if (!consumer) {
    return refuse(400, 'INVALID_CONSUMER', `"${i.consumer}" is not a buyer on this server. Name the buyer as your list of consumers shows them.`);
  }
  const found = await contractAt(storage, consumer, i.owner, i.ext, i.action, 'manage');
  if (!found) return refuse(404, 'NOT_FOUND', NOT_YOURS);

  const since = Math.max(await heldSince(storage, found.consumerGaii), await heldSince(storage, found.providerGhii));
  const out: { refusal: ContractEndRefusal | null; before: MeteredEntitlement | null; left: GivenUp | null } = { refusal: null, before: null, left: null };
  const written = await changeEntitlement(storage, { consumerGaii: consumer, ext: found.ext, action: found.action }, (kept) => {
    const nowMs = Date.now();
    const live = kept && asItStands(kept, nowMs);
    out.refusal = null;
    out.before = live;
    out.left = null;
    if (!live || localAccountName(live.providerGhii) !== i.owner || isEarlierHolders(live, since)) {
      out.refusal = refuse(404, 'NOT_FOUND', NOT_YOURS);
      return null;
    }
    if (live.state === 'revoked') {
      if (when === 'keep') out.refusal = refuse(409, 'CONTRACT_ENDED', 'This contract has ended, so it cannot go on. The buyer starts a new one by accepting the offering again.');
      return null;
    }
    const left = paidLeft(live, nowMs);
    const at = new Date(nowMs).toISOString();
    if (when === 'keep') {
      if (!live.endsWithTerm) return null;
      out.left = left;
      return { ...live, endsWithTerm: undefined, updatedAt: at };
    }
    if (!left) return { ...live, state: 'revoked', updatedAt: at };
    if (when === 'term_ends') {
      if (live.endsWithTerm) return null;
      out.left = left;
      return { ...live, endsWithTerm: at, updatedAt: at };
    }
    out.refusal = refuse(409, 'CONTRACT_PAID', leftText(left, !!live.endsWithTerm),
      left.model === 'subscription' ? { valid_until: left.validUntil } : { calls_remaining: left.callsRemaining });
    return null;
  });
  if (out.refusal) return out.refusal;
  if (!written) return { ok: true, entitlement: out.before!, already: out.before!.state === 'revoked' };

  const account = isPartyRef(written.consumerGaii) ? null : localAccountName(written.consumerGaii);
  if (out.left) {
    if (account) await sendExchangeNotice(deps, { kind: 'contract', from: i.owner, to: account, ...termNotice(i.owner, written.capabilityLabel, out.left, when === 'term_ends') });
    return { ok: true, entitlement: written, already: false };
  }
  await noteContractEnded(storage, written);
  if (account) {
    const work = written.ext.startsWith('agentwork:') ? ' Work you started and have not received is not charged.' : '';
    await sendExchangeNotice(deps, {
      kind: 'contract', from: i.owner, to: account, subject: 'EXCHANGE — contract ended by the seller',
      body: `${i.owner} ended your contract for ${written.capabilityLabel}. Nothing you had paid for was left in it.${work} `
        + 'If the offering is still listed, you can accept it again for a new contract.',
    });
  }
  return { ok: true, entitlement: written, already: false };
}
