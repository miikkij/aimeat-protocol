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
 * @structure ContractProposal · newProposalId · proposalView · putProposal · getProposal · listProposalsForOwner ·
 *   supersedeWithProposal (archive old + mint new at the agreed terms)
 * @usage
 *   const p = await putProposal(storage, {...});
 *   const ent = await supersedeWithProposal(storage, proposal, existingEntitlement);
 * @version-history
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
import type { Storage } from '../../storage/interface.js';
import { localAccountName } from '../../utils/gaii.js';
import {
  archiveEntitlement, createEntitlement, pauseEntitlement, readContractForCall,
  type EntitlementUnit, type MeteredEntitlement,
} from '../metered/entitlements.js';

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
  /** Who initiated the change, and who must accept it. */
  proposedByRole: 'provider' | 'consumer';
  proposerGhii: string;
  proposerOwner: string;
  counterpartyGhii: string;
  counterpartyOwner: string;
  /** Proposed new terms — `null` means "leave unchanged". */
  newPricePerCall: number | null;
  newCapUnits: number | null;
  note: string;
  /** A snapshot of the current terms (for the diff shown to the counterparty + the history). */
  currentTerms: { unit: EntitlementUnit; pricePerCall: number; pricingModel: string; capUnits: number | null };
  status: 'pending' | 'accepted' | 'declined' | 'withdrawn';
  createdAt: string;
  resolvedAt: string | null;
}

/** The refusal when the contract a proposal changes was revoked: what happened and what to do. */
export const CONTRACT_ENDED_TEXT = 'This contract was ended (revoked by the consumer or by an account erasure), so a change to its terms '
  + 'cannot apply. The consumer starts a new contract by accepting the offering again; decline this proposal to close it.';

export function newProposalId(): string { return `prop-${randomUUID().slice(0, 12)}`; }

/** A proposal on the wire: the one shape GET /v1/exchange/proposals and aimeat_exchange_proposals answer. */
export function proposalView(p: ContractProposal): Record<string, unknown> {
  return {
    proposal_id: p.proposalId, consumer_gaii: p.consumerGaii, provider: p.providerGhii,
    ext: p.ext, action: p.action, capability: p.capabilityLabel,
    proposed_by: p.proposedByRole, proposer_owner: p.proposerOwner, counterparty_owner: p.counterpartyOwner,
    new_price_per_call: p.newPricePerCall, new_cap_units: p.newCapUnits, note: p.note,
    current_terms: p.currentTerms, status: p.status, created_at: p.createdAt, resolved_at: p.resolvedAt,
  };
}

export async function putProposal(storage: Storage, p: ContractProposal): Promise<ContractProposal> {
  const now = new Date().toISOString();
  await storage.setMemory({
    key: keyOf(p.proposalId), ownerGaii: NS, value: p,
    visibility: 'private', tags: ['exchange-proposal'], ttlHours: null, version: 1,
    createdAt: p.createdAt || now, updatedAt: now,
  });
  return p;
}

export async function getProposal(storage: Storage, id: string): Promise<ContractProposal | null> {
  const rec = await storage.getMemory(NS, keyOf(id));
  return rec ? (rec.value as ContractProposal) : null;
}

/** Every proposal an owner is party to (as proposer OR counterparty, either role), newest first. */
export async function listProposalsForOwner(storage: Storage, owner: string): Promise<ContractProposal[]> {
  // Only the service's own namespace holds a proposal; a record under the same key elsewhere is not one (secaudit2026oct26).
  const { items } = await storage.listAllMemory({ prefix: 'xprop.', ownerPrefix: NS, limit: 5000 });
  return items.filter(r => r.ownerGaii === NS).map(r => r.value as ContractProposal)
    .filter(v => v && v.proposalId && (v.proposerOwner === owner || v.counterpartyOwner === owner))
    .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
}

/**
 * Apply an accepted proposal: archive the live entitlement to history (superseded), then mint a fresh one at
 * the agreed terms under the SAME coordinate. Price change → the contract moves to a straightforward per-call
 * model at the new price (plan renegotiation is a separate re-accept); an unchanged field keeps its value.
 * The new contract starts a fresh meter (spend 0) — the old totals live on in the archived history entry.
 * Returns the new entitlement, or null if the live contract vanished.
 */
export async function supersedeWithProposal(
  storage: Storage, proposal: ContractProposal,
): Promise<MeteredEntitlement | null | 'ended'> {
  const existing = await readContractForCall(storage, proposal.consumerGaii, proposal.ext, proposal.action);
  if (!existing) return null;
  // A renegotiation changes the terms of a contract; it never brings back one that was switched off.
  // Revoked (by the consumer or by an account erasure) is terminal: the consumer resumes by accepting
  // the offering again. A pause the consumer set stands when the provider accepts; the consumer's own
  // accept is the consumer's act and resumes it, as before (secaudit2026oct26).
  if (existing.state === 'revoked') return 'ended';
  const keepPaused = existing.state === 'paused' && proposal.proposedByRole === 'consumer';
  await archiveEntitlement(storage, existing, 'superseded', proposal.proposalId);
  const newPrice = proposal.newPricePerCall ?? existing.pricePerCall;
  const priceChanged = proposal.newPricePerCall != null && proposal.newPricePerCall !== existing.pricePerCall;
  const newCap = proposal.newCapUnits != null ? proposal.newCapUnits : existing.budget.capUnits;
  const minted = await createEntitlement(storage, {
    consumerGaii: existing.consumerGaii, appId: existing.appId, providerGhii: existing.providerGhii,
    ext: existing.ext, action: existing.action, capabilityLabel: existing.capabilityLabel,
    unit: existing.unit, pricePerCall: newPrice, currency: existing.currency,
    // A price change resets to a clean per-call model; otherwise keep the existing pricing state.
    pricing: priceChanged ? { model: 'per_call' } : existing.pricing,
    capUnits: newCap, rakePercent: existing.rakePercent, contractRef: `proposal:${proposal.proposalId}`,
    surface: existing.surface, escrowParty: existing.escrowParty, createdBy: proposal.counterpartyOwner,
    // Renegotiating a price does not renegotiate the brake: pacing carries across unchanged.
    tollMorsels: existing.tollMorsels ?? null,
    carrySpend: null,   // renegotiation = a fresh meter; the old spend is preserved in the archive
  });
  if (!keepPaused) return minted;
  await pauseEntitlement(storage, minted.consumerGaii, minted.ext, minted.action);
  return (await readContractForCall(storage, minted.consumerGaii, minted.ext, minted.action)) ?? minted;
}
