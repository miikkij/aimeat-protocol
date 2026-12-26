/**
 * @file src/services/metered/internal/entitlement-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored shape of a metered entitlement: the contract or grant that authorises a call,
 *   its price, its pricing state, its budget and what it sells. Types only, so the pure meter
 *   (./meter.ts) and the stored records (./entitlements.ts) share them without importing each other.
 * @structure EntitlementUnit · PricingSpec · ChargeDecision · EntitlementBudget · PaidTerm · the sellable
 *   surfaces · EntitlementGrant · CallerUsage · MeteredEntitlement · SpendReservation
 * @usage import type { MeteredEntitlement } from '../entitlements.js';   // re-exported there
 * @version-history
 *   2026-12-23 — EntitlementGrant.sources: the decisions a grant stands on (security review portion 43, m47).
 *   2026-12-22 — prepaidSales: which prepaid sales a contract holds, so one sale is added once (security review
 *     portion 36, F-5945c2e8a0).
 *   v1.1.0 — 2026-12-22 — PaidTerm: which paid period or block a contract is in and how many calls count in
 *     it, so the refund of the call that paid for it ends it, and SpendReservation: a call counted before
 *     money moves (security review portion 36, F-559e9a9ae7, F-8158e52bc6).
 *   v1.0.0 — 2026-12-22 — Moved verbatim out of ./entitlements.ts, which had reached the file limit.
 */

/** The unit an entitlement is priced + budgeted in. Kept single-unit-per-entitlement so money micros and
 *  morsels are NEVER conflated (commerce `money.ts` micros ≠ morsel counts). `money` prices are integer
 *  6-decimal MICRO-units; `morsels` prices are whole morsels. Slice-1 uses `morsels` (fully in-repo,
 *  atomic settlement); the `money` rail (Stripe Connect, EE) is the identical seam. */
export type EntitlementUnit = 'money' | 'morsels';

/**
 * The PRICING MODEL — what triggers a charge, orthogonal to the settlement rail (unit). Carries its own
 * mutable state so the gateway can advance it per call. Amounts are in the entitlement's `unit`.
 *   - `per_call`      — charge `pricePerCall` every call (the base model).
 *   - `bundle`        — buy a block of `blockSize` calls for `blockPrice`; each call draws down
 *     `callsRemaining`; hitting 0 refills (charges another `blockPrice`).
 *   - `subscription`  — pay `periodPrice` per `periodSeconds` window; within the period calls are free but
 *     rate-limited to `callsPerWindow` per `windowSeconds`; period expiry renews (charges again).
 */
export type PricingSpec =
  | { model: 'per_call' }
  | { model: 'bundle'; blockSize: number; blockPrice: number; callsRemaining: number }
  | {
      model: 'subscription'; periodSeconds: number; periodPrice: number;
      callsPerWindow: number; windowSeconds: number;
      validUntil: string; windowStart: string; windowCount: number;
    };

/** What to charge for ONE call + the advanced pricing state to persist (computed by `computeCharge`). */
export interface ChargeDecision {
  allowed: boolean;
  reason?: string;      // when !allowed, e.g. 'rate_limited'
  chargeUnits: number;  // amount to settle for THIS call (0 within a bundle quota / subscription period)
  pricing: PricingSpec; // updated state to persist on commit
}

/** Per-entitlement spend ceiling, expressed in the entitlement's `unit`. `capUnits: null` = uncapped. */
export interface EntitlementBudget {
  capUnits: number | null;
  spentUnits: number;
  calls: number;
}

/**
 * The paid period (subscription) or block (bundle) a contract is in now. The call that opened it paid for
 * it, and the money and the right it paid for end together: when that call fails and no other call counts
 * in the term, the price goes back and the term ends; when others count in it, the term stays and so does
 * the price (./meter.ts uncountCall). Absent on `per_call`, on a term opened before 2026-12-22 and on what
 * an outside party paid for in advance.
 */
export interface PaidTerm {
  id: string;
  /** How many calls count in this term, those still running included. */
  calls: number;
  /**
   * Set while the call that opened the term is being charged. Nobody else calls inside the term until the
   * charge is booked. `at` tells an opening whose process stopped from one that is going on.
   */
  opening?: { at: string; charge: number; before: PricingSpec };
}

/**
 * The sellable surface a contract binds to when it is NOT a raw extension action — an app-tool a provider
 * app sells cross-app (TARGET-045 Gap 1). The metered coordinate (`ext`/`action`) stays the shared key; this
 * pins the immutable INTERFACE VERSION so the metered call routes to the frozen snapshot's binding even after
 * the provider ships a new app version. `null`/absent = the classic ext-action surface.
 */
export interface AppToolSurface {
  kind: 'app-tool';
  ownerName: string;
  appId: string;
  tool: string;
  ifaceVersion: number;
}

/**
 * The sellable surface for AGENT WORK (TARGET-045 Gap 2) — a provider agent sells a TASK TYPE it performs.
 * Unlike a data/app-tool call (synchronous), agent work is ASYNC: a task is started, the agent delivers, and
 * the per-task price is metered ON DELIVERY. The metered coordinate is `agentwork:{owner}/{agent}` + taskType.
 */
export interface AgentWorkSurface {
  kind: 'agent-work';
  ownerName: string;
  agentName: string;
  taskType: string;
  /**
   * Set only when the listing was projected from an APP-TOOL manifest's unbound (task-shape) tool
   * rather than from the agent's own offers doc. It is what lets a reconcile scoped to that app find
   * this listing again: the metered coordinate is `agentwork:{owner}/{agent}`, which carries no trace
   * of the app, so without this the source could create a listing it could never retire.
   */
  appId?: string;
}

/**
 * The sellable surface for a DATA PACKAGE (plan doc-mvwxcas3dom3, D5.1): one owner's package sold as a
 * metered feed. The coordinate is `datapkg:{owner}/{name}` + `read`, and a metered call is one data
 * read (an OData entity set, a row window, the CSV of a resource). `ifaceVersion` pins the package's
 * Table Schemas at accept time (services/exchange/datapackage.ts): the contract reads the versions whose
 * schemas are that interface, so a schema change leaves the contract on the versions it was signed for.
 */
export interface DatapackageSurface {
  kind: 'datapackage';
  ownerName: string;
  packageName: string;
  ifaceVersion: number;
  /** How the source sells it: a month of reads, or each read. */
  model: 'per_month' | 'per_read';
}

/**
 * The sellable surface for a sold AI FUNCTION (services/ai-functions/internal/sale.ts): one run per call, on the
 * author's AI. The coordinate is `aifn:{owner}/{name}` + `run`; `version` is the one listed, while a run
 * takes the function's current version, as a caller with no pin does.
 */
export interface AiFunctionSurface {
  kind: 'ai-function';
  ownerName: string;
  name: string;
  version: string;
}

/** The sellable surface a contract binds to when it is not a raw ext-action. */
export type SellableSurface = AppToolSurface | AgentWorkSurface | DatapackageSurface | AiFunctionSurface;

/**
 * What makes an entitlement a GRANT rather than a purchase: the provider decided this consumer may
 * call, and the provider carries it. Present only on grants — its absence is what "this is a bought
 * contract" means, on every read path.
 *
 * `pricePerCall` on a grant is 0, so nothing settles and the consumer is billed in neither half of the
 * price. That would also make the provider's cost invisible (a zero meter reads the same at one call
 * and at a million), so the LIST price is kept here and accumulated per call: `carriedUnits` is what
 * the provider gave away, in the listing's own unit.
 */
export interface EntitlementGrant {
  /** The provider owner who issued it — the only principal who may revoke it. */
  grantedBy: string;
  /** What one call WOULD have cost at the listing price, in the entitlement's `unit`. */
  listPricePerCall: number;
  /** Accumulated `listPricePerCall` across the calls this grant has served. The carried cost. */
  carriedUnits: number;
  /** Ceiling on `carriedUnits` — how much the provider is willing to carry. `null` = no ceiling. */
  capCarriedUnits: number | null;
  /** Free-text reason the provider recorded (e.g. the app role this represents). */
  note: string;
  /** The app + role this grant stands for, when an app issued it on an approval. Lets a demotion in
   *  that app find and withdraw exactly the grants the approval created. */
  reason: { appId: string; role: string } | null;
  /** Every decision the right stands on, the newest last (./grant-sources.ts). Absent on a grant written
   *  before 2026-12-23, whose one source is `reason`. `reason`, `note` and `capCarriedUnits` are the newest's. */
  sources?: GrantSource[];
  issuedAt: string;
}

/** One decision that gives a grant: a membership of an app, or the provider's own act with no app. */
export interface GrantSource {
  /** "owner/filename", or null for a grant the provider gave outside any app. */
  appId: string | null;
  role: string | null;
  /** The ceiling and the note this decision set, which hold again when a newer one ends. */
  capCarriedUnits: number | null;
  note: string;
}

/**
 * What ONE principal did under a right that belongs to their owner.
 *
 * The bill goes to the human either way — they hold the balance — but "who used this" is a different
 * question from "who pays for it", and collapsing the two throws away the answer to the first. An
 * owner looking at 118 calls should be able to see that their composer agent made all of them.
 */
export interface CallerUsage {
  calls: number;
  /** Settled in the entitlement's unit. Always 0 under a grant, where nothing settles. */
  spentUnits: number;
  /** List price this caller consumed under a grant — the provider's carried cost, attributed. */
  carriedUnits: number;
  lastUsedAt: string;
}

/** The stored shape of one entitlement (the `value` of the memory record). */
export interface MeteredEntitlement {
  entitlementId: string;
  /** Who may call: an app GEAI, an owner GHII, or a full GAII. Verified against the caller on every charge. */
  consumerGaii: string;
  /** The consuming app id ("owner/filename") when the consumer is an app — powers the per-app cost surface (G3). */
  appId: string | null;
  /** Who gets paid (the seller GHII). */
  providerGhii: string;
  /** Provider capability coordinates. Slice-1 = an extension action; a hop = one (ext, action) pair. */
  ext: string;
  action: string;
  /** Human/machine label, e.g. `fi.ytunnus.validate`. */
  capabilityLabel: string;
  /** The unit price + budget are expressed in. */
  unit: EntitlementUnit;
  /** Base per-call price, in `unit` (micros for money, whole morsels for morsels). Charged directly for
   *  `per_call`; the reference/base for other models (bundle/subscription set their own amounts). */
  pricePerCall: number;
  /** Currency when `unit === 'money'` (e.g. EUR/USD); ignored for morsels. */
  currency: string | null;
  /** The pricing model + its mutable state. Defaults to `{ model: 'per_call' }`. */
  pricing: PricingSpec;
  /** The paid period or block the contract is in, and the one before it (see {@link PaidTerm}). */
  term?: PaidTerm | null;
  priorTerm?: { id: string; calls: number } | null;
  /**
   * What the buyer had paid for and gave up by accepting ANOTHER plan or seller: the block's calls that
   * were left, or the end of the period. Accepting the same plan again keeps it, and this stays absent.
   */
  droppedPaid?: { model: 'bundle'; callsRemaining: number } | { model: 'subscription'; validUntil: string } | null;
  /** The prepaid sales this contract holds (an outside party's purchase ids, the newest 50), so one is added once. */
  prepaidSales?: string[];
  /** The outside party this contract was made with. The slot is keyed on the party's NAME, which a later party may take. */
  partyUid?: string;
  budget: EntitlementBudget;
  /** Platform cut override (0–100). `null` = use the node's configured marketplace fee. */
  rakePercent: number | null;
  /**
   * Morsels burned per call to PACE this contract, pinned at accept time like the price is. Null
   * means the capability declared none and the node's default applies. A burn, never revenue: it
   * bounds the call RATE, which is the one thing a money budget cannot do.
   */
  tollMorsels?: number | null;
  /** The sellable surface when this contract is for an app-tool (Gap 1) or agent-work (Gap 2); absent for a
   *  raw ext-action. App-tool calls route to the pinned interface binding; agent-work settles on delivery. */
  surface?: SellableSurface | null;
  /** Set when the provider carries this access instead of billing it — see {@link EntitlementGrant}. */
  grant?: EntitlementGrant | null;
  /** Per-principal breakdown of {@link EntitlementBudget}. Keyed by the exact caller GAII/GHII. */
  callers?: Record<string, CallerUsage>;
  /** The contract this entitlement was minted under (an EXCHANGE contract or a `wsengage.*` id). */
  contractRef: string;
  /** Who carries the trust-ramp / escrow risk, per the contract. */
  escrowParty: 'consumer' | 'provider' | null;
  state: 'active' | 'paused' | 'exhausted' | 'revoked';
  /**
   * The seller ended it, and what the buyer had paid for still runs: when the seller said so. No call opens a
   * new period or block, and the contract reads as revoked once nothing paid is left (./meter.ts asItStands).
   */
  endsWithTerm?: string;
  /** An account that was a party to it was erased: nothing of it passes to the next holder of the name (./holder.ts). */
  endedByErasure?: true;
  /**
   * When this agreement began: set at the first acceptance, at one after the contract had ended and at one on
   * other terms, and kept when the same terms are accepted again. A proposal to change the terms names the
   * agreement it was made on by it (services/exchange/proposals.ts). Absent on one made before 2026-12-22.
   */
  agreedAt?: string;
  createdAt: string;
  createdBy: string;
  updatedAt: string;
}

/**
 * One call counted on the stored contract BEFORE any money moves (reserveSpend in ./entitlements.ts):
 * what was counted, so that commitSpend can confirm it and refundSpend can take exactly it back from the
 * record as it is then, whatever other calls and acceptances wrote in between.
 */
export interface SpendReservation {
  entitlementId: string;
  /** Which slot it was counted in: the provider's grant, or the bought contract. */
  grant: boolean;
  consumerGaii: string;
  ext: string;
  action: string;
  /** The exact principal that made the call. The bill is the owner's; the call is theirs. */
  caller: string | null;
  /** What the call is charged, and what a provider carries for it under a grant. */
  charge: number;
  carried: number;
  /** The paid term the call counts in, whether this call opened it, and its rate window. */
  termId: string | null;
  opened: boolean;
  windowStart: string | null;
  /** The pricing state from before this call: what an ended term goes back to. */
  before: PricingSpec;
  /** Set once the call was taken back, so a second refund of it changes nothing. */
  takenBack?: boolean;
  /** The entitlement as stored with the call counted. */
  entitlement: MeteredEntitlement;
}
