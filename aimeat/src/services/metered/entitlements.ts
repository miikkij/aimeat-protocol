/**
 * @file src/services/metered/entitlements.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description G1 — the durable METERED ENTITLEMENT primitive (EXCHANGE / TARGET-045). Generalises the
 *   single-use `ext-pay-token` into a lasting, budget-capped, contract-bound right: "consumer C may call
 *   provider P's capability (ext/action) at price X, under contract K, until budget B is spent." This is
 *   the object app-grants deliberately do NOT provide — a grant confers scopes (capability *classes*),
 *   never a priced call-right to a specific provider. An entitlement is server-minted by the
 *   contract-acceptance flow (a human in an MCP chat, or a closed negotiation agent) and consulted by the
 *   metered-call gateway (G2) on every call. Memory-backed (no new table — per
 *   docs/coding-guidelines/memory-contracts.md; keeps the node holding only refined data, EXCHANGE's
 *   design principle), stored under a system namespace and never client-readable.
 *
 *   EVERY CHANGE IS MADE ON THE STORED RECORD'S VERSION (changeSlot). A call, a renewal, a new acceptance,
 *   a pause and a revocation of one contract happen at the same time, and a write of the copy one of them
 *   read earlier took back what the others had written: a revoked contract came back, and a paid month was
 *   gone. A call is counted, and its limits are checked, in one such write before any money moves
 *   (reserveSpend); the arithmetic is pure and lives in ./meter.ts.
 * @structure entitlementKey · readEntitlementForCall · listEntitlementsByConsumer / ByProvider · createEntitlement ·
 *   reserveSpend · commitSpend · refundSpend · authorizeAndCharge · pauseEntitlement · revokeEntitlement ·
 *   issueGrant · revokeGrant · changeEntitlement · persistEntitlement · archiveEntitlement and its lists;
 *   the types (./entitlement-types.ts) and the meter (./meter.ts) are re-exported
 * @usage
 *   await createEntitlement(storage, { consumerGaii, providerGhii, ext, action, priceMoney, budget, contractRef, ... });
 *   const r = await reserveSpend(storage, ent, { caller, expectCharge });
 *   if (r.ok) { ...move the money...; await commitSpend(storage, r.reservation); }   // or refundSpend
 * @version-history
 *   2027-01-02 — A pacing amount is stored in a field of its own, never in the price (Core PACE-05;
 *     ./per-call-amount.ts). Both forms are read, and every write stores the new one.
 *   2026-12-23 — createEntitlement's carrySpend may ask the contract as it is written: two first sales to one
 *     buyer at the same moment both add what they sold; partyUid says whose it is (security review portion 48).
 *   2026-12-23 — A grant two decisions give ends when the last one ends: issueGrant keeps every source and
 *     revokeGrant can withdraw one (./grant-sources.ts; security review portion 43, m47).
 *   2026-12-23 — A contract the seller ended with its paid term reads as revoked once that is used (asItStands).
 *   2026-12-22 — A prepaid sale is added to a contract once (`prepaidSale`): a purchase whose process stopped is
 *     completed again (security review portion 36, F-5945c2e8a0).
 *   2026-12-22 — `droppedPaid` also names what was paid for in another currency, which an acceptance ended
 *     without a word (security review portion 36, coherence C4 at a purchase).
 *   2026-12-22 — A contract that ends tells both parties (noteContractEnded, coherence C5). An account's lists
 *     and history hold what its agents bought and sold (partyIs, C6). A contract replaced by an acceptance on
 *     other terms is kept in the history (C9). givenUp is the one answer to what a change ends (C4).
 *   2026-12-22 — A right or a list line of an earlier holder of an account name is not the present one's
 *     (./holder.ts), and a change of terms is decided on the contract it replaces (changeTerms; change-prover
 *     on portion 36, F-f979f0818b).
 *   2026-12-22 — A call is reserved on the stored version before money moves, and taken back as a change of
 *     the record as it is then (reserveSpend, commitSpend, refundSpend); the refund of the call that opened
 *     a period or a block ends it. Accepting the same plan again keeps what is paid for. Every write goes
 *     through changeSlot. Lists read every page. A right of another seller than the coordinate's is no
 *     right. The types moved to ./entitlement-types.ts and the arithmetic to ./meter.ts (security review
 *     portion 36: F-559e9a9ae7, F-8158e52bc6, F-56c366dc65, F-5e84c0855d, F-f25a68e802).
 *   2026-11-01 — SellableSurface gains DatapackageSurface: a data package sold as a metered feed, its
 *     Table Schemas pinned as an interface version (plan doc-mvwxcas3dom3, D5.1). A contract of an
 *     outside party (consumer `party:...`) records no account event for the party, which has no account.
 *   2026-11-01 — listAllEntitlements is exported: the data intermediation findings count the contracts
 *     with outside buyers (services/data-intermediation/internal/findings.ts; plan doc-mvwxcas3dom3, D7.3).
 *   2026-10-27 — The lists read only the service's own namespaces (serviceRows): NS for contracts,
 *     NS_GRANT for grants, NS_HISTORY for past contracts. An entitlement., entgrant. or me-hist. record
 *     any account wrote into its own memory was listed beside the real ones, so a provider's bulk
 *     revoke reached another provider's grant and the public offering stats counted it
 *     (secaudit2026oct26, listAllEntitlements:any-namespace-entitlement-records; the same fix also
 *     answers exchange:cross-namespace-prefix-scan-trusts-value).
 *   v1.7.0 — 2026-07-27 — A right is keyed to the OWNER, not to the exact caller, because the wallet
 *     already is: `debitBalance` collapses every GAII to its owner, so keying the right per-principal
 *     made one person hold two contracts for one product (measured on production: an agent's contract
 *     carried 118 calls and 17.70 EUR while its owner's sat unused). Who CALLED is kept instead as a
 *     per-caller breakdown, which is what agents having identities is for. `mergeOwnerEntitlements`
 *     folds the pre-existing duplicates together.
 *   v1.6.0 — 2026-07-27 — GRANTS: a provider may carry a consumer's access themselves (`grant` block,
 *     price 0, its own key space). A grant never overwrites a paid contract and wins over one while it is
 *     active, so "I approved you" is access rather than a bill — and what the provider is carrying is
 *     counted (`carriedUnits`) instead of vanishing into a zero meter.
 *   v1.5.0 — 2026-07-27 — A re-mint on a DIFFERENT rail starts a fresh meter. `spentUnits` is denominated
 *     in the entitlement's own unit, and a capability priced on both rails projects two offerings against
 *     one (consumer, ext, action) triple, so accepting the second re-minted the first and carried a EUR
 *     micro-unit balance onto a morsel contract — 0.22 EUR read back as 220 000 morsels on a live listing.
 *     Spend, calls and a bundle's callsRemaining now carry only when unit + currency are unchanged.
 *   v1.4.0 — 2026-07-25 — Contracts capture `tollMorsels` at signature: raising the pacing burn later
 *     governs new contracts, never ones already agreed.
 *   v1.3.0 — 2026-07-21 — Contract history: archiveEntitlement + listEntitlementHistoryByConsumer/ByProvider
 *     (superseded contracts survive the live-key overwrite for the "past contracts" view — renegotiation).
 *   v1.2.0 — 2026-07-21 — Add optional `surface` (AppToolSurface) so a contract can bind an app-tool's pinned
 *     interface version (Gap 1 cross-app selling); the (ext, action) coordinate stays the shared key.
 *   v1.1.0 — 2026-07-20 — Add `appId` dimension + listEntitlementsByApp for the per-app cost surface (G3)
 *   v1.0.0 — 2026-07-20 — Initial G1 entitlement object (EXCHANGE slice-1): create / lookup-by-call /
 *     authorize+charge (budget decrement) / pause / revoke. Read-modify-write budget counter — see the
 *     concurrency note on authorizeAndCharge (a dedicated atomic counter is deferred to G5).
 */
import { createHash, randomUUID } from 'node:crypto';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { recordAccountEvent } from '../account/events.js';
import { casPause } from '../record-cas.js';
import { sameSeller, sellerIsProvider } from './coordinate.js';
import { heldSince, isEarlierHolders, madeByEarlierHolder } from './holder.js';
import type { EntitlementUnit, GrantSource, MeteredEntitlement, PricingSpec, SellableSurface, SpendReservation } from './internal/entitlement-types.js';
import { addSource, grantSourcesOf, sourceFields } from './grant-sources.js';
import { readStoredContract, storedContract } from './per-call-amount.js';
import { asItStands, checkCall, countCall, givenUp, hasPaidTerm, paidLeft, samePlan, uncountCall, type CallRefusal } from './meter.js';

export type * from './internal/entitlement-types.js';
export { computeCharge, budgetAllows, givenUp, withoutPrepaid, CALLER_ROWS_MAX, CALLER_OVERFLOW } from './meter.js';

/** System namespace — server-side only, never surfaced to a client (mirrors `ext-pay-token`). */
export const NS_ENTITLEMENT = 'metered-entitlement';
const NS = NS_ENTITLEMENT;
/** History namespace — superseded (renegotiated) contracts are archived here so the record survives the
 *  live-key overwrite; the consumer/provider "past contracts" views read it. Append-only. */
export const NS_ENTITLEMENT_HISTORY = 'metered-entitlement-history';
const NS_HISTORY = NS_ENTITLEMENT_HISTORY;
/**
 * GRANT namespace — access a PROVIDER carries for someone instead of billing them.
 *
 * Deliberately its own key space rather than a zero-priced contract in the ordinary slot. One
 * `(consumer, ext, action)` triple has exactly one entitlement, so writing a grant there would
 * overwrite whatever contract the consumer had bought — a provider could destroy a paying customer's
 * terms by being generous, and revoking the gift would leave them with nothing rather than with what
 * they paid for. Two slots, and the grant wins while it is active.
 */
export const NS_GRANT_PUBLIC = 'metered-grant';
const NS_GRANT = NS_GRANT_PUBLIC;

/** Deterministic, dot-safe key: a call `(consumer, ext, action)` maps to exactly one entitlement, so the
 *  gateway does an O(1) `getMemory` lookup (no scan). GAII contains `@`/`#` — hashing sidesteps key-segment
 *  rules while staying reproducible. The full identifiers live in the value for verification. */
export function entitlementKey(consumerGaii: string, ext: string, action: string): string {
  return `entitlement.${coordinateHash(consumerGaii, ext, action)}`;
}

/** The same coordinate in the GRANT key space — a separate slot, so a gift never overwrites a purchase. */
export function grantKey(consumerGaii: string, ext: string, action: string): string {
  return `entgrant.${coordinateHash(consumerGaii, ext, action)}`;
}

/**
 * The slot a right lives in: the OWNER behind the caller, plus the coordinate.
 *
 * Keyed on the owner rather than the exact principal because that is who pays. An owner's agent, app
 * grant and ecosystem app all draw on the one balance, so giving each of them a separate right meant
 * the same human buying the same product more than once and holding meters that never met.
 */
function coordinateHash(consumerGaii: string, ext: string, action: string): string {
  const owner = ownerGhiiOf(consumerGaii);
  return createHash('sha256').update(`${owner}|${ext}|${action}`).digest('hex').slice(0, 32);
}

/** One contract or grant slot: whose, at which coordinate, and which of the two key spaces. */
export interface EntitlementSlot { consumerGaii: string; ext: string; action: string; grant?: boolean }

/** Tries a change of one slot takes before it gives up: many calls of one contract may run at once. */
const CHANGE_ATTEMPTS = 200;

/**
 * Change the record under `ns`/`key` from the value it holds when it is written. `change` gets the live value
 * (null when there is none) and answers the new one, or null to write nothing; it runs again on the newer
 * value when another writer got there first, so it depends only on what it is given. Answers the value
 * as stored after the change, or null when nothing was written.
 */
async function changeSlot(
  storage: Storage, ns: string, key: string, change: (live: MeteredEntitlement | null) => MeteredEntitlement | null,
): Promise<MeteredEntitlement | null> {
  for (let attempt = 0; attempt < CHANGE_ATTEMPTS; attempt++) {
    const rec = await storage.getMemory(ns, key);
    const value = change(readStoredContract(rec?.value));
    if (!value) return null;
    const record: MemoryRecord = {
      key, ownerGaii: ns, value: storedContract(value), visibility: 'private', tags: ['metered-entitlement'], ttlHours: null,
      version: (rec?.version ?? 0) + 1, createdAt: value.createdAt, updatedAt: value.updatedAt,
    };
    const written = rec ? await storage.setMemoryIfVersion(record, rec.version) : await storage.createMemoryIfAbsent(record);
    if (written) return value;
    await casPause(attempt);
  }
  throw new Error(`The contract ${key} kept changing while it was written; nothing was written`);
}

/** changeSlot by who holds the right and at which coordinate. For a caller that changes a live contract's own fields. */
export async function changeEntitlement(
  storage: Storage, slot: EntitlementSlot, change: (live: MeteredEntitlement | null) => MeteredEntitlement | null,
): Promise<MeteredEntitlement | null> {
  const key = (slot.grant ? grantKey : entitlementKey)(slot.consumerGaii, slot.ext, slot.action);
  return changeSlot(storage, slot.grant ? NS_GRANT : NS, key, change);
}

/**
 * Write a whole entitlement over whatever its slot holds. Only for a caller that has decided the whole
 * value: the owner-key merge (services/entitlement/merge.ts). Everything else changes the live one
 * (changeEntitlement), because a copy read earlier takes back what was written since.
 */
export async function persistEntitlement(storage: Storage, value: MeteredEntitlement): Promise<void> {
  // A grant lives in its own slot; writing it to the contract key is what would destroy a purchase.
  await changeEntitlement(storage, { consumerGaii: value.consumerGaii, ext: value.ext, action: value.action, grant: !!value.grant }, () => value);
}

/** Read the grant covering this exact call, whatever state it is in (revoked ones still read back). */
export async function readGrantForCall(
  storage: Storage, consumerGaii: string, ext: string, action: string,
): Promise<MeteredEntitlement | null> {
  const rec = await storage.getMemory(NS_GRANT, grantKey(consumerGaii, ext, action));
  return rec ? readStoredContract(rec.value) : null;
}

/** Read the bought contract for this call, ignoring any grant. */
export async function readContractForCall(
  storage: Storage, consumerGaii: string, ext: string, action: string,
): Promise<MeteredEntitlement | null> {
  const rec = await storage.getMemory(NS, entitlementKey(consumerGaii, ext, action));
  const ent = readStoredContract(rec?.value);
  return ent ? asItStands(ent, Date.now()) : null;
}

/**
 * Look up whatever authorises this exact call, or null.
 *
 * An ACTIVE grant wins over a bought contract: the provider said they would carry this consumer, and
 * billing them anyway while a grant is live is the one outcome an approval must never produce. A
 * revoked or exhausted grant steps aside and the consumer's own contract (if any) answers again — so
 * withdrawing a gift returns someone to what they bought rather than cutting them off.
 *
 * Every metered surface reaches this one function, which is why the grant needs no per-route wiring:
 * app-tool REST, the MCP twin, the raw extension door and agent-work delivery all read it.
 *
 * A RIGHT IS THE SELLER'S TO GIVE. The grant or the contract counts only when its provider is the account
 * that sells at this coordinate: the one the coordinate names, else `providerOwner` (who installed the
 * extension). A contract made with somebody else, from a forged listing or from an earlier holder of the
 * extension's name, set the price and took the money for a product another account delivered (security
 * review portion 36, F-f25a68e802). A surface that reads a raw extension coordinate passes providerOwner.
 *
 * COST: two keyed `getMemory` lookups per metered call instead of one, on the busiest path EXCHANGE
 * has. Both are O(1) by key, and the alternative — teaching every surface to ask twice — is how the
 * free-door bugs above got in. Use {@link readContractForCall} on paths that only ever mean the
 * bought contract (minting, renegotiation, the consumer's off-switch); they pay for one read and,
 * more importantly, cannot mistake a gift for terms.
 */
export async function readEntitlementForCall(
  storage: Storage, consumerGaii: string, ext: string, action: string, providerOwner?: string | null,
): Promise<MeteredEntitlement | null> {
  // A right of an earlier holder of the buyer's or the seller's account name is nobody's (./holder.ts).
  const holds = async (e: MeteredEntitlement | null): Promise<boolean> =>
    !!e && sellerIsProvider(e.providerGhii, ext, providerOwner) && !await madeByEarlierHolder(storage, e);
  const granted = await readGrantForCall(storage, consumerGaii, ext, action);
  if (granted?.state === 'active' && await holds(granted)) return granted;
  const bought = await readContractForCall(storage, consumerGaii, ext, action);
  return await holds(bought) ? bought : null;
}

/**
 * Every live entitlement on the node — bought contracts AND grants.
 *
 * Both are read, because every surface built on these lists is answering a question a grant is part
 * of: what does this app cost me, who is using my capability, what am I carrying. A list that quietly
 * skipped grants would show a provider a customer roster with their guests missing from it.
 */
export async function listAllEntitlements(storage: Storage): Promise<MeteredEntitlement[]> {
  const [bought, granted] = await Promise.all([
    serviceRows(storage, NS, 'entitlement.'),
    serviceRows(storage, NS_GRANT, 'entgrant.'),
  ]);
  const nowMs = Date.now();
  return [...bought, ...granted].map(r => readStoredContract(r.value)).filter(e => e !== null).map(e => asItStands(e, nowMs));
}

/**
 * The records under `prefix` in the service namespace `ns`, and nowhere else. The service writes its
 * rows only there (changeSlot, archiveEntitlement), while the key prefixes are open to any
 * memory writer, so a record of the same key shape in another namespace is not the service's
 * (the a2apeer rule, services/a2a/foreign.ts). ownerPrefix narrows the scan in the database; the exact
 * test keeps out a namespace that only starts with the same letters, such as the history namespace,
 * which starts with the contract namespace's name.
 *
 * EVERY row, in pages: what ends contracts, moves an app or keeps a buyer's data version decides on this
 * list, and it stopped at the first 5000 rows of the node in the order of a hashed key (security review
 * portion 36, F-5e84c0855d).
 */
export async function serviceRows(storage: Storage, ns: string, prefix: string): Promise<MemoryRecord[]> {
  const { items } = await listAllMemoryPages(storage, { prefix, ownerPrefix: ns });
  return items.filter(r => r.ownerGaii === ns);
}

/**
 * Every entitlement a consumer holds (for the app cost/contract surface, G3). Filtered prefix scan. For an
 * account that is every right it pays for, the ones its own agents and apps accepted included: they are
 * kept in the account's slot, and the list of the person who pays left them out (security review portion
 * 36, F-9c63994a6d). An agent asking for itself gets the ones it accepted.
 */
export async function listEntitlementsByConsumer(storage: Storage, consumerGaii: string): Promise<MeteredEntitlement[]> {
  const theirs = await sinceHeld(storage, consumerGaii);
  return (await listAllEntitlements(storage)).filter(v => partyIs(v.consumerGaii, consumerGaii) && theirs(v));
}

/**
 * Is `stored`, the buyer or the seller a contract names, the one `asked` asks for? An account is every
 * identity that acts in its name, so a contract one of its agents bought or sold is the account's too; an
 * agent that asks for itself is that one identity. The live lists and the history ask this one rule: the
 * history of a person left out the past contracts of their agents, and a seller whose agent had made the
 * listing saw none of its contracts (coherence C6).
 */
export function partyIs(stored: string, asked: string): boolean {
  return (ownerGhiiOf(asked) === asked ? ownerGhiiOf(stored) : stored) === asked;
}

/** Every entitlement a provider sells or carries (for the provider/earnings view). Filtered prefix scan. */
export async function listEntitlementsByProvider(storage: Storage, providerGhii: string): Promise<MeteredEntitlement[]> {
  const theirs = await sinceHeld(storage, providerGhii);
  return (await listAllEntitlements(storage)).filter(v => partyIs(v.providerGhii, providerGhii) && theirs(v));
}

/** Every entitlement a consuming app holds (the per-app cost/contract surface, G3). Filtered prefix scan. */
export async function listEntitlementsByApp(storage: Storage, appId: string): Promise<MeteredEntitlement[]> {
  const theirs = await sinceHeld(storage, appId.split('/')[0] ?? '');
  return (await listAllEntitlements(storage)).filter(v => v.appId === appId && theirs(v));
}

/** Every grant a provider has issued — "who am I carrying, and what has it cost me?". */
export async function listGrantsByProvider(storage: Storage, providerGhii: string): Promise<MeteredEntitlement[]> {
  const theirs = await sinceHeld(storage, providerGhii);
  const items = await serviceRows(storage, NS_GRANT, 'entgrant.');
  return items.map(r => readStoredContract(r.value)).filter(v => v !== null).filter(v => !!v.grant && partyIs(v.providerGhii, providerGhii) && theirs(v));
}

/**
 * For a list one account asks for by its name: was this contract made while the account held it? An earlier
 * holder's lines are not the present one's to read (./holder.ts). The other party's own list keeps them.
 */
async function sinceHeld(storage: Storage, account: string): Promise<(v: { createdAt: string }) => boolean> {
  const since = await heldSince(storage, account);
  return v => new Date(v.createdAt).getTime() >= since;
}

export interface CreateEntitlementInput {
  consumerGaii: string; appId?: string | null; providerGhii: string; ext: string; action: string; capabilityLabel?: string;
  unit: EntitlementUnit; pricePerCall: number; currency?: string | null;
  /**
   * The plan accepted, in its state before the first charge; or, from a caller that sells in advance, the
   * state the buyer has now paid for. A function builds that state from the one the contract holds when it
   * is written (null without `carrySpend`, or when the rail or the seller is another), so a call or another
   * renewal that finishes at the same moment is not written over.
   */
  pricing?: PricingSpec | null | ((live: PricingSpec | null) => PricingSpec);
  /** The sale `pricing` adds. A contract that holds this sale already keeps its state: the sale is added once. */
  prepaidSale?: string;
  capUnits?: number | null; rakePercent?: number | null; contractRef: string; surface?: SellableSurface | null;
  tollMorsels?: number | null;
  escrowParty?: 'consumer' | 'provider' | null; createdBy: string;
  /**
   * Carry the meter and what is paid over: the contract the caller read, or a question asked of the one that
   * stands when this is written (never of an ended one), for a caller whose sales may meet at the first one.
   */
  carrySpend?: MeteredEntitlement | ((live: MeteredEntitlement) => boolean) | null;
  /** The outside party the contract is made with, by its uid. */
  partyUid?: string;
  /** For a caller inside a storage transaction: takes the notice to both parties, which it runs after the commit. */
  after?: (follow: () => void) => void;
}

/** How many prepaid sales a contract names: a purchase waits an hour for its payment, so a repeated one is among the newest. */
const PREPAID_SALES_KEPT = 50;

/** Mint (or overwrite) an entitlement — called by the contract-acceptance flow after both sides agree.
 *  One `(consumer, ext, action)` triple has one entitlement; re-minting replaces it (e.g. renegotiated price),
 *  carrying spend forward only when explicitly asked — and only when the rail and the seller are unchanged
 *  (see below). What the buyer paid for in advance (the rest of a period or a block) stays when the same plan
 *  is accepted again; another plan starts anew, and `droppedPaid` says what was given up. */
export async function createEntitlement(storage: Storage, input: CreateEntitlementInput): Promise<MeteredEntitlement> {
  const now = new Date().toISOString();
  const nowMs = Date.now();
  const freshId = randomUUID();
  /** The contract this one takes the slot of, when its terms were others: another seller, unit, currency, price or plan, or an ended one. */
  const replaced: { was: MeteredEntitlement | null } = { was: null };
  const since = Math.max(await heldSince(storage, input.consumerGaii), await heldSince(storage, input.providerGhii));
  const stored = await changeEntitlement(storage, { consumerGaii: input.consumerGaii, ext: input.ext, action: input.action }, (kept) => {
    const live = kept && asItStands(kept, nowMs);
    // `spentUnits` is denominated in the entitlement's OWN unit, so it only means anything while the
    // rail stays the same. A capability priced on both rails projects two offerings against one
    // `(consumer, ext, action)` triple, so accepting the second one re-mints the first — and carrying
    // a money balance onto a morsel contract multiplies it by a million. Measured on a live listing:
    // 22 calls that settled 220 000 EUR micro-units (0.22 EUR) came back as 220 000 morsels next to a
    // "1 morsel per call" price. A rail change is a new meter, the same reading exchange-proposals
    // already applies to a renegotiation.
    const sameContract = !!live && sameSeller(live.providerGhii, input.providerGhii) && !isEarlierHolders(live, since);
    const sameRail = sameContract && live.unit === input.unit
      && (input.unit !== 'money' || (live.currency ?? 'EUR') === (input.currency ?? 'EUR'));
    // The meter carries over only when the caller asks, and then from the contract as it is now, not from
    // the copy the caller read. A contract with another seller is a new one with a meter of its own.
    const carry = input.carrySpend;
    const prev = sameContract && (typeof carry === 'function' ? live.state !== 'revoked' && carry(live) : !!carry) ? live : null;
    const carried = prev && sameRail ? prev.budget : { spentUnits: 0, calls: 0 };
    const paid = sameRail && hasPaidTerm(live.pricing, nowMs) ? live.pricing : null;
    // A sale whose process stopped after this write is completed again; what it added is in the contract.
    const held = !!input.prepaidSale && !!prev && sameRail && !!prev.prepaidSales?.includes(input.prepaidSale);
    const asked = held ? prev.pricing
      : typeof input.pricing === 'function' ? input.pricing(prev && sameRail ? prev.pricing : null) : input.pricing;
    const sales = [...(prev?.prepaidSales ?? []).filter(s => s !== input.prepaidSale), ...(input.prepaidSale ? [input.prepaidSale] : [])].slice(-PREPAID_SALES_KEPT);
    // A plan arrives with nothing paid in it. The buyer who accepts the plan they are in the middle of has
    // paid for the rest of the period or block, so that is what the contract keeps.
    const keepsPaid = !!paid && !!prev && (!asked || (samePlan(asked, paid) && !hasPaidTerm(asked, nowMs)));
    // A bundle's callsRemaining was bought in the old unit, so it does not survive a rail change either.
    const pricing = keepsPaid ? paid : asked ?? (prev && sameRail ? prev.pricing : null) ?? { model: 'per_call' as const };
    // The state written may also be the live one with the caller's top-up; its term goes on with it.
    const termGoesOn = !!live?.term && !!paid && samePlan(pricing, paid) && hasPaidTerm(pricing, nowMs);
    // The same terms accepted again go on with the agreement; one after the contract had ended is a new one.
    const sameTerms = sameRail && live.state !== 'revoked' && live.pricePerCall === input.pricePerCall && samePlan(pricing, live.pricing ?? { model: 'per_call' });
    const goesOn = !!prev && sameTerms;
    replaced.was = live && !sameTerms ? live : null;
    // Something paid for in another currency, or for money when the new contract is on pacing, ends here too.
    const otherRail = sameContract && !sameRail && live.state !== 'revoked' ? paidLeft(live, nowMs) : null;
    const dropped = paid && !keepsPaid && !(samePlan(pricing, paid) && hasPaidTerm(pricing, nowMs)) ? givenUp(paid, nowMs) : otherRail;
    return {
      entitlementId: prev?.entitlementId || freshId,
      consumerGaii: input.consumerGaii,
      appId: input.appId ?? prev?.appId ?? null,
      providerGhii: input.providerGhii,
      ext: input.ext,
      action: input.action,
      capabilityLabel: input.capabilityLabel || `${input.ext}/${input.action}`,
      unit: input.unit,
      pricePerCall: input.pricePerCall,
      currency: input.unit === 'money' ? (input.currency ?? 'EUR') : null,
      pricing,
      ...(termGoesOn ? { term: live.term } : {}),
      // A call still running in the period or block that ends here finds it, and is refunded or not by it.
      ...(live && (termGoesOn ? live.priorTerm : live.term ?? live.priorTerm)
        ? { priorTerm: termGoesOn ? live.priorTerm : live.term ? { id: live.term.id, calls: live.term.calls } : live.priorTerm } : {}),
      ...(dropped ? { droppedPaid: dropped } : held && prev.droppedPaid ? { droppedPaid: prev.droppedPaid } : {}),
      ...(sales.length ? { prepaidSales: sales } : {}),
      ...(input.partyUid || prev?.partyUid ? { partyUid: input.partyUid ?? prev?.partyUid } : {}),
      surface: input.surface ?? prev?.surface ?? null,
      budget: { capUnits: input.capUnits ?? null, spentUnits: carried.spentUnits, calls: carried.calls },
      rakePercent: input.rakePercent ?? null,
      // Captured at signature, like the price: a provider raising their pacing later governs NEW contracts.
      tollMorsels: input.tollMorsels ?? prev?.tollMorsels ?? null,
      contractRef: input.contractRef,
      escrowParty: input.escrowParty ?? null,
      state: 'active',
      // Absent stays absent while the agreement goes on, so a proposal made on it before still names it.
      ...(goesOn ? (prev.agreedAt ? { agreedAt: prev.agreedAt } : {}) : { agreedAt: now }),
      // The seller's end of it stands too: the same terms accepted again, for a higher cap say, open no new period.
      ...(goesOn && prev.endsWithTerm ? { endsWithTerm: prev.endsWithTerm } : {}),
      createdAt: prev?.createdAt || now,
      createdBy: prev?.createdBy || input.createdBy,
      updatedAt: now,
    };
  });
  const value = stored!;
  const was = typeof input.carrySpend === 'function' ? replaced.was : input.carrySpend ?? null;
  if (was && (was.unit !== value.unit || (was.currency ?? null) !== (value.currency ?? null))) {
    logger.info('Entitlement re-minted on a different rail: spend meter reset', {
      ext: input.ext, action: input.action, consumer: input.consumerGaii,
      from: `${was.unit}${was.currency ? ':' + was.currency : ''}`, to: `${value.unit}${value.currency ? ':' + value.currency : ''}`,
      droppedSpentUnits: was.budget.spentUnits, droppedCalls: was.budget.calls,
    });
  }
  // The contract that stood in this slot stays in its buyer's and seller's history, whichever term changed; a
  // renegotiated one always did, and one replaced by a new acceptance was lost (coherence C9). The same terms
  // accepted again are the same contract.
  if (replaced.was) await archiveEntitlement(storage, replaced.was, replaced.was.state === 'revoked' ? 'revoked' : 'superseded', null);
  const follow = (): void => noteContractStarted(storage, value);
  if (input.after) input.after(follow); else follow();
  return value;
}

/** What a change of terms decides on the live contract: the new one, or why nothing is written. */
export type TermsChange<R extends string> = { to: MeteredEntitlement } | { refuse: R };

/**
 * Replace a live contract by one on other terms, decided on the contract as it is when it is written, and keep
 * the one it replaced in the history. `decide` runs again when another writer got there first, so a call that
 * pays for a month at the same moment keeps it.
 */
export async function changeTerms<R extends string>(
  storage: Storage, slot: EntitlementSlot, proposalId: string, decide: (live: MeteredEntitlement | null) => TermsChange<R>,
): Promise<{ entitlement: MeteredEntitlement } | { refuse: R }> {
  const seen: { before: MeteredEntitlement | null; refuse: R | null } = { before: null, refuse: null };
  const written = await changeEntitlement(storage, slot, (live) => {
    const d = decide(live);
    seen.refuse = 'refuse' in d ? d.refuse : null;
    seen.before = live;
    return 'to' in d ? d.to : null;
  });
  if (!written) return { refuse: seen.refuse! };
  await archiveEntitlement(storage, seen.before!, 'superseded', proposalId);
  noteContractStarted(storage, written);
  return { entitlement: written };
}

/** Tell both parties that a contract began. */
function noteContractStarted(storage: Storage, value: MeteredEntitlement): void {
  // Both parties to the contract. A contract is an agreement between two accounts and each of them
  // acquired an obligation; telling only the buyer would leave the seller to notice they had sold
  // something by watching their balance.
  const contractLabel = value.capabilityLabel || `${value.ext}/${value.action}`;
  for (const side of new Set([ownerGhiiOf(value.consumerGaii), ownerGhiiOf(value.providerGhii)])) {
    // An outside party (a buyer with no account, services/exchange/party-buy.ts) has no account events.
    if (side.startsWith('party:')) continue;
    void recordAccountEvent(storage, {
      ownerGhii: side, kind: 'contract_started', actorGaii: value.createdBy,
      subject: value.entitlementId, link: '/v1/profile?tab=usage',
      data: { name: contractLabel },
    });
  }
}

/** Why a call was not counted: one of the contract's own limits, or the contract changed since it was read. */
export type ReserveRefusal = CallRefusal | 'changed' | 'gone';
export type ReserveOutcome =
  | { ok: true; reservation: SpendReservation }
  | { ok: false; reason: ReserveRefusal; entitlement: MeteredEntitlement | null };

/**
 * Count one call on the contract `ent` was read from, BEFORE any money moves: the limits are checked on the
 * value that is written, so of two calls at once the second sees the first (the budget, a grant's ceiling, the
 * rate window, the last call of a block). `expectCharge` is what the caller decided on; when the contract would
 * charge something else by now (a renewal, a new price, the block ran out), nothing is counted and the answer
 * is `changed`, so the caller reads again and decides again.
 *
 * After the money is booked, commitSpend; when it could not move or the work failed, refundSpend.
 */
export async function reserveSpend(
  storage: Storage, ent: MeteredEntitlement, opts: { caller?: string | null; expectCharge?: number },
): Promise<ReserveOutcome> {
  const out: { answer: ReserveOutcome } = { answer: { ok: false, reason: 'gone', entitlement: null } };
  await changeEntitlement(storage, { consumerGaii: ent.consumerGaii, ext: ent.ext, action: ent.action, grant: !!ent.grant }, (live) => {
    const nowMs = Date.now();
    out.answer = { ok: false, reason: live ? 'changed' : 'gone', entitlement: live };
    if (!live || live.entitlementId !== ent.entitlementId || live.unit !== ent.unit || live.currency !== ent.currency) return null;
    const checked = checkCall(live, nowMs);
    if (!checked.ok) { out.answer = { ok: false, reason: checked.reason, entitlement: live }; return null; }
    if (opts.expectCharge !== undefined && opts.expectCharge !== checked.decision.chargeUnits) return null;
    const { next, reservation } = countCall(live, checked.decision, nowMs, opts.caller ?? null);
    out.answer = { ok: true, reservation: { ...reservation, entitlement: next } };
    return next;
  });
  return out.answer;
}

/**
 * The money of a counted call is booked: other calls may use the period or block it opened. False when the
 * contract no longer holds that opening (its hold lapsed, or another plan was accepted meanwhile): the caller
 * then gives the money back. A call that opened nothing has nothing to confirm.
 */
export async function commitSpend(storage: Storage, reservation: SpendReservation | null | undefined): Promise<boolean> {
  if (!reservation?.opened || reservation.charge <= 0) return true;
  let held = false;
  await changeEntitlement(storage, reservation, (live) => {
    held = !!live?.term && live.term.id === reservation.termId;
    if (!held || !live!.term!.opening) return null;
    return { ...live!, term: { id: live!.term!.id, calls: live!.term!.calls }, updatedAt: new Date().toISOString() };
  });
  return held;
}

/**
 * Take a counted call back: its money could not move, or the work failed. Answers how much of the charge the
 * buyer gets back, which is the whole charge or nothing: a period or block that other calls use as well stays
 * open and paid for (./meter.ts uncountCall). A contract that was revoked, paused or replaced meanwhile stays so.
 */
export async function refundSpend(storage: Storage, reservation: SpendReservation | null | undefined): Promise<{ refund: number }> {
  if (!reservation || reservation.takenBack) return { refund: 0 };
  let refund = reservation.opened ? 0 : reservation.charge;
  await changeEntitlement(storage, reservation, (live) => {
    if (!live) return null;
    const back = uncountCall(live, reservation, Date.now());
    refund = back.refund;
    return back.next;
  });
  reservation.takenBack = true;
  return { refund };
}

/** Authorize one call on this right and count its charge, with no money rail beside it: the limits and the count of reserveSpend. */
export async function authorizeAndCharge(
  storage: Storage, consumerGaii: string, ext: string, action: string,
): Promise<{ ok: true; entitlement: MeteredEntitlement } | { ok: false; reason: string }> {
  const ent = await readEntitlementForCall(storage, consumerGaii, ext, action);
  if (!ent) return { ok: false, reason: 'no_entitlement' };
  const r = await reserveSpend(storage, ent, {});
  if (!r.ok) return { ok: false, reason: r.reason === 'budget' ? 'budget_exhausted' : r.reason === 'inactive' ? ent.state : r.reason };
  await commitSpend(storage, r.reservation);
  return { ok: true, entitlement: r.reservation.entitlement };
}

/** Pause (owner off-switch) — stops authorising without losing the record/spend history. */
export async function pauseEntitlement(storage: Storage, consumerGaii: string, ext: string, action: string): Promise<boolean> {
  return flip(storage, consumerGaii, ext, action, 'paused');
}

/** Revoke — terminal; the entitlement no longer authorises and must be re-minted to resume. */
export async function revokeEntitlement(storage: Storage, consumerGaii: string, ext: string, action: string): Promise<boolean> {
  return flip(storage, consumerGaii, ext, action, 'revoked');
}

/**
 * Issue (or re-issue) a grant: the provider carries this consumer's calls instead of billing them.
 *
 * Writes only the grant slot, so a consumer who was already paying keeps their contract untouched
 * underneath — and gets it back the moment the grant is withdrawn. Re-issuing carries the accumulated
 * `carriedUnits` forward, because what a provider has already given away does not un-happen when they
 * raise the ceiling.
 */
export async function issueGrant(
  storage: Storage,
  input: {
    consumerGaii: string; appId?: string | null; providerGhii: string; ext: string; action: string;
    capabilityLabel?: string; unit: EntitlementUnit; currency?: string | null; surface?: SellableSurface | null;
    tollMorsels?: number | null; listPricePerCall: number; capCarriedUnits?: number | null;
    note?: string; reason?: { appId: string; role: string } | null; grantedBy: string;
  },
): Promise<MeteredEntitlement> {
  const now = new Date().toISOString();
  const freshId = randomUUID();
  const since = Math.max(await heldSince(storage, input.consumerGaii), await heldSince(storage, input.providerGhii));
  const issued = await changeEntitlement(storage, { ...input, grant: true }, (live) => {
    // Another provider's grant at this coordinate, or an earlier holder's, is not one this provider carried.
    const prev = live && sameSeller(live.providerGhii, input.providerGhii) && !isEarlierHolders(live, since) ? live : null;
    const carriedForward = prev?.grant && prev.unit === input.unit ? prev.grant.carriedUnits : 0;
    // A right that is still given keeps the decisions it stands on; one that ended starts from this one.
    const { appId, ...given } = sourceFields(addSource(prev?.state === 'active' ? grantSourcesOf(prev) : [], {
      appId: input.reason?.appId ?? input.appId ?? null, role: input.reason?.role ?? null,
      capCarriedUnits: input.capCarriedUnits ?? null, note: (input.note ?? '').slice(0, 500),
    }));
    return {
      entitlementId: prev?.entitlementId || freshId,
      consumerGaii: input.consumerGaii,
      appId,
      providerGhii: input.providerGhii,
      ext: input.ext,
      action: input.action,
      capabilityLabel: input.capabilityLabel || `${input.ext}/${input.action}`,
      unit: input.unit,
      // Zero by construction: this is the whole point. A grant that charged anything would be a discount.
      pricePerCall: 0,
      currency: input.unit === 'money' ? (input.currency ?? 'EUR') : null,
      pricing: { model: 'per_call' },
      surface: input.surface ?? prev?.surface ?? null,
      budget: { capUnits: null, spentUnits: 0, calls: prev?.budget.calls ?? 0 },
      rakePercent: null,
      tollMorsels: input.tollMorsels ?? null,
      grant: {
        grantedBy: input.grantedBy,
        listPricePerCall: Math.max(0, Math.floor(input.listPricePerCall)),
        carriedUnits: carriedForward,
        ...given,
        issuedAt: prev?.grant?.issuedAt || now,
      },
      contractRef: `grant:${input.grantedBy}`,
      escrowParty: null,
      state: 'active',
      createdAt: prev?.createdAt || now,
      createdBy: input.grantedBy,
      updatedAt: now,
    };
  });
  return issued!;
}

/**
 * Withdraw a grant. Terminal and immediate: the next call reads `state !== 'active'` and falls back to
 * whatever the consumer bought for themselves, which for most of them is nothing.
 *
 * `under` withdraws one app's decision only: the right goes on while another source gives it
 * (./grant-sources.ts), with the ceiling that source set. Without it the whole right ends.
 */
export async function revokeGrant(
  storage: Storage, consumerGaii: string, ext: string, action: string, under?: (source: GrantSource) => boolean,
): Promise<boolean> {
  return !!(await changeEntitlement(storage, { consumerGaii, ext, action, grant: true }, live => {
    if (!live?.grant) return null;
    const updatedAt = new Date().toISOString();
    if (!under) return { ...live, state: 'revoked', updatedAt };
    const sources = grantSourcesOf(live);
    const left = sources.filter(s => !under(s));
    if (left.length === sources.length) return null;
    if (!left.length) return { ...live, state: 'revoked', updatedAt };
    const { appId, ...given } = sourceFields(left);
    return { ...live, appId, grant: { ...live.grant, ...given }, updatedAt };
  }));
}

/** The consumer's own off-switch acts on what the consumer BOUGHT — a grant is the provider's to withdraw. */
async function flip(
  storage: Storage, consumerGaii: string, ext: string, action: string, state: MeteredEntitlement['state'],
): Promise<boolean> {
  let found = false;
  const changed = await changeEntitlement(storage, { consumerGaii, ext, action }, live => {
    found = !!live;
    // A revoked contract stays revoked, at the time it ended: pausing one would say that it can go on.
    return live && live.state !== 'revoked' ? { ...live, state, updatedAt: new Date().toISOString() } : null;
  });
  if (changed?.state === 'revoked') await noteContractEnded(storage, changed);
  return found;
}

/**
 * Tell both parties that a contract ended. `except` is an account that is being erased: it has no feed any
 * more, and its name is not written into the other party's.
 */
export async function noteContractEnded(storage: Storage, ent: MeteredEntitlement, except?: string): Promise<void> {
  const label = ent.capabilityLabel || `${ent.ext}/${ent.action}`;
  for (const side of new Set([ownerGhiiOf(ent.consumerGaii), ownerGhiiOf(ent.providerGhii)])) {
    if (side.startsWith('party:') || (except && localAccountName(side) === except)) continue;
    await recordAccountEvent(storage, {
      ownerGhii: side, kind: 'contract_ended', subject: ent.entitlementId, link: '/v1/profile?tab=usage',
      data: { name: except && label.toLowerCase().includes(except) ? ent.action : label },
    });
  }
}

/** An archived (past) contract — a superseded entitlement snapshot kept for the history view. */
export interface EntitlementHistoryEntry extends MeteredEntitlement {
  archivedId: string;
  archivedAt: string;
  archiveReason: 'superseded' | 'revoked';
  supersededByProposal: string | null;
}

/**
 * Archive a copy of an entitlement to history (append-only) before the live record is overwritten by a
 * renegotiation (supersede) — so the old terms + final spend/period survive for the "past contracts" view.
 * Does NOT touch the live record. The `from → to` period is `createdAt → archivedAt`.
 */
export async function archiveEntitlement(
  storage: Storage, ent: MeteredEntitlement, reason: 'superseded' | 'revoked', proposalId?: string | null,
): Promise<void> {
  const now = new Date().toISOString();
  // No event here: a contract ends when it is revoked (flip, noteContractEnded), and one that is replaced
  // goes on, on other terms.
  const archivedId = randomUUID();
  const entry: EntitlementHistoryEntry = {
    ...ent, archivedId, archivedAt: now, archiveReason: reason, supersededByProposal: proposalId ?? null,
  };
  await storage.setMemory({
    key: `me-hist.${archivedId}`, ownerGaii: NS_HISTORY, value: storedContract(entry),
    visibility: 'private', tags: ['metered-entitlement-history'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
  });
}

/** Past (archived) contracts a consumer held — newest first. */
export async function listEntitlementHistoryByConsumer(storage: Storage, consumerGaii: string): Promise<EntitlementHistoryEntry[]> {
  const theirs = await sinceHeld(storage, consumerGaii);
  const items = await serviceRows(storage, NS_HISTORY, 'me-hist.');
  return items.map(r => readStoredContract(r.value) as EntitlementHistoryEntry | null).filter(v => v !== null)
    .filter(v => v.archivedId && partyIs(v.consumerGaii, consumerGaii) && theirs(v))
    .sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : -1));
}

/** Past (archived) contracts a provider sold — newest first. */
export async function listEntitlementHistoryByProvider(storage: Storage, providerGhii: string): Promise<EntitlementHistoryEntry[]> {
  const theirs = await sinceHeld(storage, providerGhii);
  const items = await serviceRows(storage, NS_HISTORY, 'me-hist.');
  return items.map(r => readStoredContract(r.value) as EntitlementHistoryEntry | null).filter(v => v !== null)
    .filter(v => v.archivedId && partyIs(v.providerGhii, providerGhii) && theirs(v))
    .sort((a, b) => (a.archivedAt < b.archivedAt ? 1 : -1));
}
