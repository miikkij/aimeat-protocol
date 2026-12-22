/**
 * @file src/services/exchange/proposals.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Contract RENEGOTIATION for EXCHANGE (TARGET-045). A live contract (metered entitlement) can be
 *   renegotiated instead of blindly revoked + re-accepted: either party PROPOSES new terms (a new per-call
 *   price and/or a new budget cap + a note — e.g. "the upstream API got pricier"), a message is delivered to
 *   the counterparty (Profile > Messages), and when the counterparty ACCEPTS, the old contract is archived to
 *   history (with its final spend + period) and a fresh one takes effect at the agreed terms. Mutual consent
 *   is the authority: whoever proposes, the OTHER party's acceptance makes the new price legitimate (so a
 *   consumer-proposed price only binds once the provider accepts, and vice-versa). Memory-backed (no new
 *   table), stored under a system namespace, surfaced to the two parties by the authorised routes.
 *
 *   CONSENT TO ONE AGREEMENT. A proposal names the agreement it was made on (`on`), and changes that one
 *   only: a contract that ended, went to another seller or was accepted anew on other terms since is another
 *   agreement, and nobody consented to changing it. One decision ends a proposal: it is claimed on its
 *   record's version before the contract is touched, so of an accept and a withdrawal at the same moment
 *   one counts. The new contract is built from the live one as it is when it is written.
 *
 *   WHO RAISES WHAT MAY BE SPENT ANSWERS FOR IT. An agent that proposes or accepts, on the buyer's side, a
 *   higher price or a higher cap on a contract in money needs the daily purchase limit its owner sets, as for
 *   a contract it accepts (services/metered/agent-contract-limit.ts), and the contract names it from then on.
 * @structure ContractProposal · newProposalId · proposalView · getProposal · listProposalsForOwner ·
 *   proposeChange · decideProposal · supersedeWithProposal (archive old + write new at the agreed terms)
 * @usage
 *   const made = await proposeChange({ storage, config }, { owner, principal, ext, action, newCapUnits, ... });
 *   const done = await decideProposal({ storage, config }, { id, owner, principal, decision: 'accept' });
 * @version-history
 *   2026-12-22 — A proposal is tied to the agreement it was made on (F-f979f0818b); a decision is claimed
 *     before the contract changes (F-f9beb1c15d); the new contract is built from the live one, so a month paid
 *     at the same moment stays (change-prover); an agent that raises the spending needs a daily limit; a
 *     stranger hears NOT_FOUND (F-dbcc71c66a). Proposing and deciding moved here from routes/exchange.ts and
 *     mcp/exchange-run.ts, which each had a copy (security review portion 36).
 *   2026-12-16 — proposalView moved here from routes/exchange.ts as it was, so aimeat_exchange_proposals
 *     answers the same view (portion 17 coherence remark 12).
 *   2026-10-27 — listProposalsForOwner reads only the service's own namespace (secaudit2026oct26).
 *   2026-10-27 — supersedeWithProposal answers 'ended' for a revoked contract instead of minting an
 *     active one, and keeps a consumer's pause when the provider accepts (secaudit2026oct26,
 *     exchange-proposals:accept-reactivates-ended-contract).
 *   v1.1.1 — 2026-09-26 — ownerOfGaii takes the account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-07-27 — Supersede reads the CONTRACT, not whatever currently authorises the call: a
 *     provider's grant is not terms to renegotiate.
 *   v1.0.0 — 2026-07-21 — Initial renegotiation: propose / accept (supersede + archive) / decline / withdraw.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountName } from '../../utils/gaii.js';
import { agentAcceptRefusal } from '../metered/agent-contract-limit.js';
import { sameSeller } from '../metered/coordinate.js';
import { heldSince, madeByEarlierHolder } from '../metered/holder.js';
import { changeTerms, readContractForCall, type EntitlementUnit, type MeteredEntitlement } from '../metered/entitlements.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

const NS = 'exchange-proposal';
const keyOf = (id: string): string => `xprop.${id}`;

export const ownerOfGaii = (gaii: string): string => localAccountName(gaii);

/** A proposed change to a live contract, pending the counterparty's decision. */
export interface ContractProposal {
  proposalId: string;
  /** The contract being renegotiated — its metered coordinate + parties. */
  consumerGaii: string;
  providerGhii: string;
  ext: string;
  action: string;
  capabilityLabel: string;
  /** The agreement it was made on. Absent on a proposal made before 2026-12-22, which is held to `currentTerms`. */
  on?: { entitlementId: string; agreedAt: string | null; currency: string | null };
  /** Who initiated the change, and who must accept it. */
  proposedByRole: 'provider' | 'consumer';
  proposerGhii: string;
  proposerOwner: string;
  /** The exact principal that proposed (an agent, or the person), for what it may raise. Absent before 2026-12-22. */
  proposedBy?: string;
  counterpartyGhii: string;
  counterpartyOwner: string;
  /** Proposed new terms — `null` means "leave unchanged". */
  newPricePerCall: number | null;
  newCapUnits: number | null;
  note: string;
  /** A snapshot of the current terms (for the diff shown to the counterparty + the history). */
  currentTerms: { unit: EntitlementUnit; pricePerCall: number; pricingModel: string; capUnits: number | null };
  /** `accepting` while one acceptance holds the claim and changes the contract; shown as pending. */
  status: 'pending' | 'accepting' | 'accepted' | 'declined' | 'withdrawn';
  acceptingAt?: string;
  createdAt: string;
  resolvedAt: string | null;
}

/** The refusal when the contract a proposal changes was revoked: what happened and what to do. */
export const CONTRACT_ENDED_TEXT = 'This contract was ended (revoked by the consumer or by an account erasure), so a change to its terms '
  + 'cannot apply. The consumer starts a new contract by accepting the offering again; decline this proposal to close it.';
/** The refusal when the contract is another agreement now than the one the proposal was made on. */
const CONTRACT_CHANGED_TEXT = 'This proposal was made on an earlier contract: since then the contract has ended or has other terms, so the change '
  + 'does not apply to it and nothing was changed. Decline or withdraw this proposal, and propose the change again on the contract as it is now.';

/** The contract ref of the contract a proposal made. */
const refOf = (p: ContractProposal): string => `proposal:${p.proposalId}`;

/** How long an acceptance holds its claim: far longer than changing the contract takes. */
const ACCEPT_HOLD_MS = 120_000;

export function newProposalId(): string { return `prop-${randomUUID().slice(0, 12)}`; }

/** A proposal on the wire: the one shape GET /v1/exchange/proposals and aimeat_exchange_proposals answer. */
export function proposalView(p: ContractProposal): Record<string, unknown> {
  return {
    proposal_id: p.proposalId, consumer_gaii: p.consumerGaii, provider: p.providerGhii,
    ext: p.ext, action: p.action, capability: p.capabilityLabel,
    proposed_by: p.proposedByRole, proposer_owner: p.proposerOwner, counterparty_owner: p.counterpartyOwner,
    new_price_per_call: p.newPricePerCall, new_cap_units: p.newCapUnits, note: p.note,
    current_terms: p.currentTerms, status: p.status === 'accepting' ? 'pending' : p.status, created_at: p.createdAt, resolved_at: p.resolvedAt,
  };
}

export async function getProposal(storage: Storage, id: string): Promise<ContractProposal | null> {
  const rec = await storage.getMemory(NS, keyOf(id));
  return rec ? (rec.value as ContractProposal) : null;
}

/** Every proposal an owner is party to (as proposer OR counterparty, either role), newest first. */
export async function listProposalsForOwner(storage: Storage, owner: string): Promise<ContractProposal[]> {
  const since = await heldSince(storage, owner);
  // Only the service's own namespace holds a proposal; a record under the same key elsewhere is not one (secaudit2026oct26).
  const { items } = await listAllMemoryPages(storage, { prefix: 'xprop.', ownerPrefix: NS });
  return items.filter(r => r.ownerGaii === NS).map(r => r.value as ContractProposal)
    .filter(v => v && v.proposalId && (v.proposerOwner === owner || v.counterpartyOwner === owner)
      // An earlier holder of the account name was the party then (services/metered/holder.ts).
      && new Date(v.createdAt).getTime() >= since)
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/** Is the live contract still the agreement this proposal was made on? */
function sameAgreement(p: ContractProposal, live: MeteredEntitlement): boolean {
  if (!sameSeller(live.providerGhii, p.providerGhii) || live.unit !== p.currentTerms.unit || live.pricePerCall !== p.currentTerms.pricePerCall) return false;
  if (p.on) {
    return live.entitlementId === p.on.entitlementId && (live.agreedAt ?? null) === p.on.agreedAt && (live.currency ?? null) === p.on.currency;
  }
  return (live.pricing?.model ?? 'per_call') === p.currentTerms.pricingModel && (live.agreedAt ?? live.createdAt) <= p.createdAt;
}

/** Does this change let more of the consumer's money be spent than the contract as it stands does? */
function raisesSpend(p: Pick<ContractProposal, 'newPricePerCall' | 'newCapUnits'>, live: MeteredEntitlement): boolean {
  const cap = p.newCapUnits !== null && live.budget.capUnits !== null && p.newCapUnits > live.budget.capUnits;
  // A new price makes a plan a price per call, so any price on a plan is one the consumer did not pay before.
  const price = p.newPricePerCall !== null && p.newPricePerCall > 0
    && (p.newPricePerCall > live.pricePerCall || (live.pricing?.model ?? 'per_call') !== 'per_call');
  return cap || price;
}

export type SupersedeRefusal = 'gone' | 'ended' | 'changed' | 'raises';

/**
 * Apply an accepted proposal: write a fresh contract at the agreed terms under the SAME coordinate, built from
 * the live one as it is when it is written, and archive the one it replaces (superseded). Price change → the
 * contract moves to a straightforward per-call model at the new price (plan renegotiation is a separate
 * re-accept); an unchanged field keeps its value, a paid period or block included. The new contract starts a
 * fresh meter (spend 0) — the old totals live on in the archived history entry. Applying it twice is once.
 *
 * `buyer` is the principal that consented for the consumer. With `noLimit` it is an agent that may not raise
 * the spending: accepting a raise is refused, and any other change keeps what the cap has already counted, so
 * the change gives it no new room. Returns the new entitlement, null if the live contract vanished, or why it
 * does not apply.
 */
export async function supersedeWithProposal(
  storage: Storage, proposal: ContractProposal, opts: { buyer?: string; noLimit?: boolean } = {},
): Promise<MeteredEntitlement | null | Exclude<SupersedeRefusal, 'gone'>> {
  const ref = refOf(proposal);
  const now = new Date().toISOString();
  const freshId = randomUUID();
  const already: { live: MeteredEntitlement | null } = { live: null };
  const out = await changeTerms<SupersedeRefusal>(storage, proposal, proposal.proposalId, (live) => {
    already.live = null;
    if (!live) return { refuse: 'gone' };
    if (live.contractRef === ref) { already.live = live; return { refuse: 'changed' }; }
    // A renegotiation changes the terms of a contract; it never brings back one that was switched off.
    // Revoked (by the consumer or by an account erasure) is terminal: the consumer resumes by accepting
    // the offering again. A pause the consumer set stands when the provider accepts; the consumer's own
    // accept is the consumer's act and resumes it, as before (secaudit2026oct26).
    if (live.state === 'revoked') return { refuse: 'ended' };
    if (!sameAgreement(proposal, live)) return { refuse: 'changed' };
    const raises = raisesSpend(proposal, live);
    // What the consumer's agent proposed was asked when it proposed it; a call asks the limit again.
    if (raises && opts.noLimit && proposal.proposedByRole === 'provider') return { refuse: 'raises' };
    const meter = opts.noLimit && !raises ? { spentUnits: live.budget.spentUnits, calls: live.budget.calls } : { spentUnits: 0, calls: 0 };
    const newPrice = proposal.newPricePerCall ?? live.pricePerCall;
    const priceChanged = newPrice !== live.pricePerCall;
    return {
      to: {
        ...live, callers: undefined, droppedPaid: undefined, entitlementId: freshId, pricePerCall: newPrice, contractRef: ref,
        // Whoever consents, for the consumer, to spend more answers for the contract from here on.
        consumerGaii: raises && opts.buyer ? opts.buyer : live.consumerGaii,
        // A price change resets to a clean per-call model; otherwise the live pricing state and its paid term go on.
        ...(priceChanged ? {
          pricing: { model: 'per_call' as const }, term: null,
          priorTerm: live.term ? { id: live.term.id, calls: live.term.calls } : live.priorTerm ?? null,
        } : {}),
        budget: { capUnits: proposal.newCapUnits ?? live.budget.capUnits, ...meter },
        state: live.state === 'paused' && proposal.proposedByRole === 'consumer' ? 'paused' : 'active',
        agreedAt: now, createdAt: now, createdBy: proposal.counterpartyOwner, updatedAt: now,
      },
    };
  });
  if ('entitlement' in out) return out.entitlement;
  if (already.live) return already.live;
  return out.refuse === 'gone' ? null : out.refuse;
}

type Deps = { storage: Storage; config: AimeatConfig };
interface Refusal { ok: false; status: number; code: string; message: string }
const refuse = (status: number, code: string, message: string): Refusal => ({ ok: false, status, code, message });
/** What the other party is told, sent by the surface as the node's own notice. */
export interface ProposalNotice { to: string; subject: string; body: string }

/** Propose new terms for a live contract, as its consumer or as its provider. */
export async function proposeChange({ storage, config }: Deps, i: {
  owner: string; /** The caller's resolved identity. */ principal: string;
  ext: string; action: string; consumerGaii: string; newPricePerCall: number | null; newCapUnits: number | null; note: string;
}): Promise<{ ok: true; proposal: ContractProposal; notice: ProposalNotice } | Refusal> {
  const { owner, principal } = i;
  const ent = await readContractForCall(storage, i.consumerGaii, i.ext, i.action);
  const isConsumer = !!ent && ownerOfGaii(ent.consumerGaii) === owner;
  const isProvider = !!ent && ownerOfGaii(ent.providerGhii) === owner;
  // A stranger hears what a missing contract answers: who buys what is not theirs to learn.
  if (!ent || (!isConsumer && !isProvider) || await madeByEarlierHolder(storage, ent)) return refuse(404, 'NOT_FOUND', 'No such contract');
  if (i.newPricePerCall === null && i.newCapUnits === null) {
    return refuse(400, 'BAD_REQUEST', 'Propose at least a new_price_per_call or new_cap_units');
  }
  if (isConsumer && raisesSpend(i, ent)) {
    const noLimit = await buyerLimit({ storage, config }, principal, i, ent, 'propose this change');
    if (noLimit) return { ok: false, ...noLimit };
  }
  const counterpartyGhii = isConsumer ? ent.providerGhii : ent.consumerGaii;
  const proposal: ContractProposal = {
    proposalId: newProposalId(), consumerGaii: ent.consumerGaii, providerGhii: ent.providerGhii,
    ext: i.ext, action: i.action, capabilityLabel: ent.capabilityLabel,
    on: { entitlementId: ent.entitlementId, agreedAt: ent.agreedAt ?? null, currency: ent.currency ?? null },
    proposedByRole: isConsumer ? 'consumer' : 'provider', proposedBy: principal,
    proposerGhii: isConsumer ? ent.consumerGaii : ent.providerGhii, proposerOwner: owner,
    counterpartyGhii, counterpartyOwner: ownerOfGaii(counterpartyGhii),
    newPricePerCall: i.newPricePerCall, newCapUnits: i.newCapUnits, note: i.note.slice(0, 2000),
    currentTerms: { unit: ent.unit, pricePerCall: ent.pricePerCall, pricingModel: (ent.pricing?.model ?? 'per_call'), capUnits: ent.budget.capUnits },
    status: 'pending', createdAt: new Date().toISOString(), resolvedAt: null,
  };
  await storage.createMemoryIfAbsent({
    key: keyOf(proposal.proposalId), ownerGaii: NS, value: proposal, visibility: 'private', tags: ['exchange-proposal'], ttlHours: null,
    version: 1, createdAt: proposal.createdAt, updatedAt: proposal.createdAt,
  });
  const priceLine = i.newPricePerCall === null ? ''
    : ent.unit === 'money' ? `price → ${i.newPricePerCall} ${ent.currency ?? ''}/call` : `pacing → ${i.newPricePerCall} morsels/call`;
  const capLine = i.newCapUnits !== null ? `budget cap → ${i.newCapUnits}` : '';
  return {
    ok: true, proposal,
    notice: {
      to: proposal.counterpartyOwner, subject: 'EXCHANGE — contract change proposed',
      body: `${owner} proposed a change to your contract for ${ent.capabilityLabel}: ${[priceLine, capLine].filter(Boolean).join(', ')}. ${proposal.note ? `Note: ${proposal.note}. ` : ''}Review it in the EXCHANGE app (Proposals) to accept or decline.`,
    },
  };
}

/** The refusal of a buyer's agent that has no daily purchase limit, on a contract in money; null for anyone else. */
function buyerLimit(deps: Deps, principal: string, p: { newPricePerCall: number | null }, ent: MeteredEntitlement, act: string) {
  return agentAcceptRefusal(deps, { consumerGaii: principal, unit: ent.unit, currency: ent.currency, charge: Math.max(1, p.newPricePerCall ?? ent.pricePerCall), act });
}

export type ProposalDecision = 'accept' | 'decline' | 'withdraw';
export type DecisionOutcome =
  | { ok: true; proposal: ContractProposal; entitlement?: MeteredEntitlement; notice?: ProposalNotice }
  | Refusal;

/** Accept or decline a proposal as its counterparty, or withdraw it as its proposer. One decision counts. */
export async function decideProposal(deps: Deps, i: {
  id: string; owner: string; /** The caller's resolved identity. */ principal: string; decision: ProposalDecision;
}): Promise<DecisionOutcome> {
  const { storage } = deps;
  const { owner, decision } = i;
  const since = await heldSince(storage, owner);
  const out: { refusal: Refusal | null; p: ContractProposal | null } = { refusal: null, p: null };
  const nowMs = Date.now();
  await updateRecord<ContractProposal | null>(storage, NS, keyOf(i.id), v => (v ?? null) as ContractProposal | null, async (cur) => {
    out.p = null;
    const open = !!cur && (cur.status === 'pending'
      || (cur.status === 'accepting' && nowMs - new Date(cur.acceptingAt ?? 0).getTime() > ACCEPT_HOLD_MS));
    if (!cur || !open || new Date(cur.createdAt).getTime() < since) {
      out.refusal = refuse(404, 'NOT_FOUND', 'No such pending proposal');
      return UNCHANGED;
    }
    if (decision === 'withdraw' ? cur.proposerOwner !== owner : cur.counterpartyOwner !== owner) {
      out.refusal = refuse(403, 'FORBIDDEN', decision === 'withdraw' ? 'Only the proposer may withdraw' : `Only the counterparty may ${decision} this proposal`);
      return UNCHANGED;
    }
    // An acceptance that stopped after it changed the contract is an acceptance: it is not declined later.
    if (cur.status === 'accepting' && decision !== 'accept'
      && (await readContractForCall(storage, cur.consumerGaii, cur.ext, cur.action))?.contractRef === refOf(cur)) {
      out.refusal = refuse(404, 'NOT_FOUND', 'This proposal was already accepted and its terms are in effect');
      return { ...cur, status: 'accepted', resolvedAt: cur.acceptingAt ?? new Date(nowMs).toISOString() };
    }
    out.refusal = null;
    const at = new Date(nowMs).toISOString();
    out.p = decision === 'accept' ? { ...cur, status: 'accepting', acceptingAt: at }
      : { ...cur, status: decision === 'decline' ? 'declined' : 'withdrawn', resolvedAt: at };
    return out.p;
  }, { tag: 'exchange-proposal' });
  if (out.refusal) return out.refusal;
  const p = out.p!;
  if (decision === 'withdraw') return { ok: true, proposal: p };
  if (decision === 'decline') {
    return { ok: true, proposal: p, notice: { to: p.proposerOwner, subject: 'EXCHANGE — contract change declined', body: `${owner} declined your proposed change to ${p.capabilityLabel}. The contract is unchanged.` } };
  }

  /** End the claim this acceptance holds: accepted, or pending again when nothing changed. */
  const settle = async (status: 'accepted' | 'pending'): Promise<ContractProposal> => {
    const done = await updateRecord<ContractProposal | null>(storage, NS, keyOf(p.proposalId), v => (v ?? null) as ContractProposal | null, (cur) => {
      if (!cur || cur.status !== 'accepting' || cur.acceptingAt !== p.acceptingAt) return UNCHANGED;
      return { ...cur, acceptingAt: undefined, status, resolvedAt: status === 'accepted' ? new Date().toISOString() : null };
    }, { tag: 'exchange-proposal' });
    return done ?? p;
  };
  try {
    // Who consents for the consumer: the one who proposed, or the one who accepts now.
    const buyer = p.proposedByRole === 'consumer' ? p.proposedBy : i.principal;
    const live = await readContractForCall(storage, p.consumerGaii, p.ext, p.action);
    const noLimit = live && buyer ? await buyerLimit(deps, buyer, p, live, 'accept this change') : null;
    const ent = await supersedeWithProposal(storage, p, { ...(buyer ? { buyer } : {}), noLimit: !!noLimit });
    if (ent && typeof ent !== 'string') {
      return {
        ok: true, proposal: await settle('accepted'), entitlement: ent,
        notice: { to: p.proposerOwner, subject: 'EXCHANGE — contract change accepted', body: `${owner} accepted your proposed change to ${p.capabilityLabel}. The new contract is in effect; the previous one is in your contract history.` },
      };
    }
    await settle('pending');
    if (!ent) return refuse(409, 'CONTRACT_GONE', 'The contract no longer exists');
    if (ent === 'ended') return refuse(409, 'CONTRACT_ENDED', CONTRACT_ENDED_TEXT);
    if (ent === 'raises') return { ok: false, ...noLimit! };
    return refuse(409, 'CONTRACT_CHANGED', CONTRACT_CHANGED_TEXT);
  } catch (err) {
    await settle('pending');
    throw err;
  }
}
