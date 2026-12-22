/**
 * @file src/services/metered/access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description THE chokepoint for "may this principal make this priced call, and what does it cost?".
 *
 *   Every priced capability on this node is reachable through several doors: the raw extension route,
 *   the app-tool endpoint, its MCP twin, the capability route, the commerce checkout, agent-work
 *   delivery. Settlement was already shared. The DECISIONS around it were not — owner-free lived in
 *   four places and was missing from a fifth, "is this priced" in two that disagreed, and each door
 *   re-derived the sequence before calling the shared part. Every one of the six money defects found
 *   on 2026-07-27 was a door that forgot a step the other doors remembered. That is a property of the
 *   shape, not of any one author.
 *
 *   So the rule this file encodes is the one `pacing.ts` already stated and only half-applied: money,
 *   metering and abuse limits belong at the chokepoint EVERY path shares. A door's remaining job is
 *   to name the product and render the answer.
 *
 *   IT WRITES NO HTTP. The previous gate took an Express `Response` and sent its own 402s, which is
 *   why the MCP path had to fabricate a fake Response object to call it at all. A decision is a value;
 *   turning it into a status code is the door's business. `metered-response.ts` does that for HTTP
 *   doors, and MCP renders the same value as text.
 *
 *   THE RESULT OF A METERED CALL GOES TO THE BUYER ONLY (Data Governance Act 2022/868, art. 12(a); plan
 *   doc-mvwxcas3dom3, D7.5). This chokepoint decides and settles; the door hands the capability's answer
 *   to the caller that paid for it, and no node-side analytics or AI path reads it on the way. A change
 *   that makes one read it adds that code path to NODE_SIDE_READERS_OF_EXCHANGED_DATA
 *   (services/data-intermediation/art12.ts), which the compliance report's Article 12 row (a) states.
 * @structure MeteredOutcome · authoriseMeteredCall · providerOwnerOfCoordinate
 * @usage
 *   const outcome = await authoriseMeteredCall({ config, storage, caller, product });
 *   if (outcome.kind === 'settled') { try { …invoke… } catch { await outcome.refund(); } }
 * @version-history
 *   v1.7.0 — 2026-12-22 — `seller_deactivated`: a paid contract waits while its seller's account is
 *     deactivated, refused before the metering, the pacing and the settlement. A grant and a contract
 *     that costs the buyer nothing go on (Jouni, 2026-12-22).
 *   v1.6.0 — 2026-12-16 — An allowed use of a forwarded call is noted for the provider's view of where its users came from (federation phase A.4).
 *   v1.5.0 — 2026-12-13 — A sold AI function's coordinate `aifn:<owner>/<name>` names its seller and counts as an exchange sale.
 *   v1.4.2 — 2026-11-04 — The actor kind is usageActorOfRoles (services/caller-facts.ts), the same
 *     answers for every role list (codebase analysis 2026-11-03, item B1).
 *   v1.4.1 — 2026-11-04 — The usage record names an ecosystem app's call as the app's (actor kind
 *     `eco`): the recorder tested a role `eco` no token carries, so the call was recorded as the
 *     owner's (codebase analysis 2026-11-03, item A3).
 *   v1.4.0 — 2026-11-01 — An outside party's call (caller `party:<owner>/<name>@<node>`) is settled
 *     inside what it paid in advance, with no pacing; one that would charge again answers
 *     `prepaid_ended` (plan doc-mvwxcas3dom3, D5.4).
 *   v1.3.2 — 2026-11-01 — The header states that a metered result goes to the buyer only (plan D7.5).
 *   v1.3.1 — 2026-10-31 — The contract's state, rate window, a grant's carried ceiling and the budget
 *     are asked before the pacing is charged, so a call they refuse moves no morsels; a settlement that
 *     refuses after the pacing (the morsel price not covered, the money rail failing) gives the pacing
 *     back. A refused call kept its pacing charge (secaudit 2026-10-31,
 *     f-secaudit2026oct31-extra-metered-pacing-order).
 *   v1.3.0 — 2026-10-31 — `productRefusal`: a door's check of what the found entitlement would run,
 *     asked before the pacing and the settlement, answers `refused_product` with nothing charged. The
 *     app-tool doors resolved their binding after the settle, refunded a mis-bound capability and kept
 *     the charge for a missing one (secaudit 2026-10-31 inv-05).
 *   v1.2.1 — 2026-10-13 — A grant on a source priced in the 4.0.0 form (one pacing amount, carried as
 *     the morsel-rail list price with an explicit toll of 0) has the provider pay that pacing amount;
 *     with only the toll it burned nothing, so a granted call of such a source was not paced at all.
 *     A 3.x source with a separate toll is paced as before (the 4.0.0 sweep, e2e-money-audit).
 *   v1.2.0 — 2026-10-11 — The pacing toll is charged with chargePacing: part burns, the operator share follows the fee policy, and the rest is credited to the provider (ruling decision-morseli-on-tahdistus-ei-hinta-tarjouksen-kaksi-arvoa). Under a grant the provider pays it and all of it burns.
 *   v1.1.2 — 2026-10-05 — The app's spend word is asked with scopeIsCovered (secaudit 2026-10, C3).
 *   v1.1.1 — 2026-09-26 — The caller's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.1.0 — 2026-07-30 — A settled outcome now also carries `accrue()`, the other half of `refund()`:
 *     the door calls it after a successful invoke so the provider's beneficiaries are booked. Kept on
 *     the outcome rather than given its own entry point, because a second door is how the six money
 *     defects of 2026-07-27 got in.
 *   v1.0.0 — 2026-07-28 — Extracted from routes/extensions/entitlement-gate.ts so one function owns the
 *     whole sequence, and the owner-free rule finally applies on every door (an owner calling their own
 *     app-tool was paying the platform rake to themselves).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { scopeIsCovered } from '../../utils/scope-coverage.js';
import {
  readEntitlementForCall, budgetAllows, computeCharge,
  type MeteredEntitlement,
} from './entitlements.js';
import {
  settleMeteredCharge, chargePacing, resolvePacingToll,
  type SettlementResult, type BeneficiaryAccrual,
} from './settlement.js';
import { commerceFeePercent } from '../marketplace-fee.js';
import { recordUsageCall } from '../usage/usage-buffer.js';
import { isPartyRef } from '../parties/contract.js';
import type { UsageActorKind, UsageOutcome, UsageSurface } from '../../storage/interface.js';
import { usageActorOfRoles } from '../caller-facts.js';
import { noteMemberUse } from '../federation/member-act/money.js';
import { deactivatedSince } from '../account/deactivated.js';

/** The permission a hosted app needs before it may draw on its owner's contracts. */
export const SPEND_SCOPE = 'contract:spend';

/** What a metered call is being made AGAINST — the coordinate the price is attached to. */
export interface MeteredProduct {
  /** Metered coordinate: an extension name, `apptool:{owner}/{appId}`, or `agentwork:{owner}/{agent}`. */
  ext: string;
  /** Metered coordinate: the action id, the tool name, or the task type. */
  action: string;
  /** Human label for messages, e.g. `nuotta.html/search`. */
  label: string;
  /**
   * The owner who SELLS this. Derivable from an `apptool:`/`agentwork:` coordinate; a raw extension
   * coordinate carries no owner, so that door passes `ext.installedBy`.
   */
  providerOwner?: string | null;
}

/**
 * The answer. Every branch a door could need, as a value — so no door has to know the sequence that
 * produced it, and none of them can accidentally skip a step by rendering early.
 */
export type MeteredOutcome =
  /** The caller is the provider. Their own capability is free, and no toll is burned. */
  | { kind: 'free_owner' }
  /** Nothing authorises this call. The door decides what to offer instead (402, a checkout, a price list). */
  | { kind: 'no_right' }
  /** A hosted app is calling, and its owner never gave it permission to spend. */
  | { kind: 'scope_required'; scope: string }
  /** The app may spend, but has reached the ceiling its owner set for it. */
  | { kind: 'app_cap_reached'; capMorsels: number; spentMorsels: number }
  /** A right exists but is not usable right now. */
  | { kind: 'inactive'; entitlement: MeteredEntitlement }
  /** The seller's account is deactivated (`since`, YYYY-MM-DD): the paid contract waits. Nothing was charged. */
  | { kind: 'seller_deactivated'; entitlement: MeteredEntitlement; since: string }
  | { kind: 'refused_rate'; entitlement: MeteredEntitlement }
  | { kind: 'refused_budget'; entitlement: MeteredEntitlement }
  /** A provider's grant has reached the ceiling they were willing to carry. */
  | { kind: 'refused_grant_cap'; entitlement: MeteredEntitlement }
  /** The door's own check of what this entitlement would run refused it (MeteredCallArgs.productRefusal). Nothing was charged. */
  | { kind: 'refused_product'; entitlement: MeteredEntitlement; refusal: ProductRefusal }
  /** The payer could not cover the pacing toll or the price. */
  | { kind: 'insufficient'; entitlement: MeteredEntitlement | null; needed: number; carried: boolean }
  /** An outside party's prepaid contract (a month, or a block of reads) is used up; it buys again. */
  | { kind: 'prepaid_ended'; entitlement: MeteredEntitlement }
  /** Payment could not be moved; the caller was NOT charged. */
  | { kind: 'settlement_failed'; entitlement: MeteredEntitlement; reason: string }
  /**
   * Charged (possibly 0, under a grant or within a bundle quota) and recorded. Invoke now, then call
   * exactly one of the two callbacks: `refund()` if the work failed, so money never leaves without
   * delivery, or `accrue()` if it succeeded, so anyone the provider owes a share of this call is
   * booked. `accrue()` takes the beneficiaries the capability named for THIS call, if any.
   */
  | {
      kind: 'settled'; entitlement: MeteredEntitlement; charged: number;
      refund: () => Promise<void>; accrue: BeneficiaryAccrual;
    };

/**
 * Which usage surface a metered coordinate belongs to. The coordinate already encodes it, so the
 * door does not get to declare its own and cannot disagree with the next door about the same call.
 */
function surfaceOfCoordinate(coordExt: string): UsageSurface {
  if (coordExt.startsWith('apptool:')) return 'apptool';
  if (coordExt.startsWith('agentwork:')) return 'exchange';
  // A sold AI function (services/ai-functions/sale.ts) is an exchange sale like agent work.
  if (coordExt.startsWith('aifn:')) return 'exchange';
  return 'extension';
}

/** `alice/app.html` out of `apptool:alice/app.html`; '' for anything that is not an app coordinate. */
function appIdOfCoordinate(coordExt: string): string {
  return coordExt.startsWith('apptool:') ? coordExt.slice('apptool:'.length) : '';
}

export function actorKindOf(session?: { roles: string[] } | null): UsageActorKind {
  // An ecosystem app's session carries the role `ecosystem` (auth/middleware.ts); `eco` is the usage
  // stream's name for that kind. The rule is usageActorOfRoles (services/caller-facts.ts).
  return usageActorOfRoles(session?.roles ?? []);
}

/**
 * Record what this gate decided, for every branch. THE GATE, not the doors: six doors reach this
 * function, and the whole reason it exists is that a door forgets a step the other doors remember.
 * Counting is no different from charging in that respect.
 *
 * DURATION IS 0 HERE, DELIBERATELY. This records the DECISION, which happens before the work does,
 * so there is nothing to have timed yet. Recording again after the invoke would count every call
 * twice, and exactly-once counting is worth more than a duration this stream can get elsewhere:
 * per-capability latency is already measured by call-timing.ts (p50/p95 per coordinate), and the
 * surfaces that are NOT behind this gate (MCP, an app open) time themselves.
 */
function recordMeteredDecision(args: {
  caller: string;
  product: MeteredProduct;
  session?: { roles: string[] } | null;
  outcome: UsageOutcome;
  reason: string;
  charged?: number;
  unit?: 'morsels' | 'money' | '';
  entitlementId?: string;
  providerGhii?: string;
}): void {
  // A use a forwarded call made: the provider's view says which server it came from (federation phase A.4).
  // An owner's own call is no use by others (change-prover run of phase A.4).
  if (args.outcome === 'ok' && args.reason !== 'free_owner' && args.providerGhii) noteMemberUse(args.caller, args.providerGhii, `${args.product.ext}/${args.product.action}`);
  recordUsageCall({
    // The PAYER's account, which for an app grant is the human behind it — the same resolution the
    // charge itself uses, so the report and the money agree on whose call this was.
    ownerGhii: ownerGhiiOf(args.caller),
    actorGaii: args.caller,
    actorKind: actorKindOf(args.session),
    surface: surfaceOfCoordinate(args.product.ext),
    coordinate: `${args.product.ext}/${args.product.action}`,
    appId: appIdOfCoordinate(args.product.ext),
    counterpartyGhii: args.providerGhii ?? '',
    outcome: args.outcome,
    reason: args.reason,
    chargedUnits: args.charged ?? 0,
    unit: args.unit ?? '',
    entitlementId: args.entitlementId ?? '',
    meta: { label: args.product.label },
  });
}

/**
 * The owner selling at a coordinate, when the coordinate says so. `apptool:alice/app.html` and
 * `agentwork:alice/bot` both name their seller; a bare extension name does not, so that door supplies it.
 */
export function providerOwnerOfCoordinate(coordExt: string): string | null {
  for (const prefix of ['apptool:', 'agentwork:', 'aifn:']) {
    if (coordExt.startsWith(prefix)) {
      const rest = coordExt.slice(prefix.length);
      const slash = rest.indexOf('/');
      return slash > 0 ? rest.slice(0, slash) : rest || null;
    }
  }
  return null;
}

/**
 * When the spend permission began to exist. A grant given BEFORE this could not have been asked for
 * it, so refusing it now would revoke access the owner already granted, without asking them anything.
 */
const SPEND_SCOPE_INTRODUCED = Date.parse('2026-07-28T00:00:00Z');

/**
 * Should an app without the spend permission be let through anyway?
 *
 * Only when its grant predates the permission. A new rule cannot reach backwards and cancel consent
 * that was properly given under the old one — the owner said yes to an app that had no way to ask
 * this question, and the first they would learn of the change is their app breaking mid-use. That is
 * exactly what happened when this gate shipped: a live app stopped working for its user with a 403,
 * having done nothing wrong.
 *
 * It expires by re-consent rather than by date: the moment the owner re-approves the app, the grant
 * is reissued with whatever scopes it now asks for, and this stops applying to it.
 */
function grandfathered(grant: { createdAt?: string } | null): boolean {
  if (!grant?.createdAt) return false;
  const created = Date.parse(grant.createdAt);
  return Number.isFinite(created) && created < SPEND_SCOPE_INTRODUCED;
}

/**
 * May this session spend its owner's money — and is it under its ceiling? Returns the refusal, or
 * null when spending is allowed. Exported because the permission has to be checked at EVERY place
 * that actually charges, not only in the entitlement chokepoint: the uncontracted per-call channel
 * in paywall.ts settles on its own and would otherwise be a way around the permission.
 *
 * Call it ONLY where a charge is about to happen. Asking it of a free call is what locked hosted
 * apps out of their own free capabilities.
 */
export async function appSpendRefusal(
  storage: Storage,
  session?: { roles: string[]; scopes: string[]; appGrantId?: string | null } | null,
): Promise<{ kind: 'scope_required'; scope: string } | { kind: 'app_cap_reached'; capMorsels: number; spentMorsels: number } | null> {
  if (!session?.roles.includes('app')) return null;
  const appGrant = session.appGrantId ? await storage.getAppGrant(session.appGrantId) : null;
  if (!scopeIsCovered(session.scopes, SPEND_SCOPE) && !grandfathered(appGrant)) {
    return { kind: 'scope_required', scope: SPEND_SCOPE };
  }
  // The permission answers WHETHER; the ceiling answers HOW MUCH. Read before the call rather than
  // after, so an app is stopped at its limit instead of discovering it by exceeding it.
  if (appGrant && appGrant.spendCapMorsels !== null && appGrant.spendCapMorsels !== undefined
      && (appGrant.spentMorsels ?? 0) >= appGrant.spendCapMorsels) {
    return { kind: 'app_cap_reached', capMorsels: appGrant.spendCapMorsels, spentMorsels: appGrant.spentMorsels ?? 0 };
  }
  return null;
}

/**
 * Decide, and settle, one metered call. The whole sequence, in the one place every door shares:
 *
 *   1. OWNER-FREE — calling your own capability costs nothing, and burns no toll. Checked FIRST,
 *      before any lookup, because a provider is not a consumer of themselves. This used to live in
 *      three separate doors and be absent from the fourth, so an owner reaching their own app-tool
 *      through the app-tool endpoint paid the platform rake to themselves.
 *   2. THE RIGHT — a provider's grant if one is active, else the contract, both keyed to the owner
 *      who pays (see `metered-entitlements.ts`).
 *   3. STATE, RATE, CEILINGS — the contract's own limits, and a grant's separate carried ceiling.
 *      They write nothing, so a call they refuse is refused before anything is charged.
 *   4. PACING — charged before the settlement, so a paced-out call is refused before a payment moves.
 *      On a grant the provider carries it. When the settlement then refuses, the pacing is given back.
 *   5. SETTLE + ATTRIBUTE — move the value, apply the rake, advance the meter, record WHO called.
 */
export interface MeteredCallArgs {
  config: AimeatConfig;
  storage: Storage;
  /** The exact principal making the call — an agent GAII, a GEAI, or an owner GHII. */
  caller: string;
  product: MeteredProduct;
  /**
   * The session behind the call, when there is one. Absent on paths where the payer is not the
   * requester (agent-work settles against the consumer's contract on the PROVIDER's request), and a
   * missing session is never treated as a permission — it simply skips a check that does not apply.
   */
  session?: { roles: string[]; scopes: string[]; appGrantId?: string | null } | null;
  /**
   * The door's check of what this entitlement would run, asked after the entitlement is found and
   * before anything is charged. An app-tool door resolves the binding from the entitlement's pinned
   * interface version here, so a tool with no binding, a missing capability or a capability its app's
   * owner does not own is refused with nothing to give back. Null lets the call go on.
   */
  productRefusal?: (entitlement: MeteredEntitlement) => Promise<ProductRefusal | null>;
}

/** What a door's productRefusal answers: the status, code and sentence it would have sent. */
export interface ProductRefusal { statusCode: number; code: string; message: string }

/**
 * Decide, settle, and RECORD. The recording wraps the decision rather than sitting inside it, for
 * the same reason this file exists at all: `decideMeteredCall` has ten returns, and a per-return
 * `recordUsageCall(...)` is ten chances to forget one. Wrapped, a new branch is counted the day it
 * is written, whether or not its author thought about telemetry.
 */
export async function authoriseMeteredCall(args: MeteredCallArgs): Promise<MeteredOutcome> {
  const outcome = await decideMeteredCall(args);
  const ent = 'entitlement' in outcome ? outcome.entitlement : null;
  const shared = {
    caller: args.caller, product: args.product, session: args.session,
    entitlementId: ent?.entitlementId ?? '',
    providerGhii: ent?.providerGhii ?? args.product.providerOwner ?? '',
  };

  switch (outcome.kind) {
    case 'free_owner':
      // A provider calling their own capability. It happened, it cost nothing, and it belongs in
      // the count — otherwise a capability's own author is invisible in their own usage.
      recordMeteredDecision({ ...shared, outcome: 'ok', reason: 'free_owner' });
      break;
    case 'settled':
      recordMeteredDecision({
        ...shared, outcome: 'ok', reason: '',
        charged: outcome.charged, unit: outcome.entitlement.unit,
      });
      break;
    case 'settlement_failed':
      // The system failing, not refusing: the caller was authorised and was not charged.
      recordMeteredDecision({ ...shared, outcome: 'error', reason: outcome.reason });
      break;
    default:
      // Every refusal kind. This is the half that had no record anywhere before: a refused call is
      // demand that was not served, and it is the most actionable row in the whole stream.
      recordMeteredDecision({ ...shared, outcome: 'refused', reason: outcome.kind });
      break;
  }
  return outcome;
}

/** Does this right cost its buyer anything: a price of any model, or the pacing? A provider's grant never does. */
function costsTheBuyer(config: AimeatConfig, ent: MeteredEntitlement): boolean {
  if (ent.grant) return false;
  const p = ent.pricing;
  const price = Math.max(ent.pricePerCall, p.model === 'bundle' ? p.blockPrice : 0, p.model === 'subscription' ? p.periodPrice : 0);
  return price > 0 || resolvePacingToll(config, ent.tollMorsels) > 0;
}

async function decideMeteredCall(args: MeteredCallArgs): Promise<MeteredOutcome> {
  const { config, storage, caller, product, session } = args;

  // 1. Own capability → free. Before the lookup: a provider holding a contract against themselves
  //    (which happens, because nothing stopped them buying it) must still not be charged for it.
  const providerOwner = product.providerOwner ?? providerOwnerOfCoordinate(product.ext);
  const callerOwner = localAccountName(caller);
  if (providerOwner && callerOwner === providerOwner) return { kind: 'free_owner' };

  // 2. Whatever authorises this call — a grant wins over a contract while it is active.
  //
  //    BEFORE the app-spend checks below, deliberately. Those checks are about SPENDING, and nothing
  //    is spent when nothing authorises a charge: an app asked for permission to spend before we
  //    knew whether this call costs anything, so a hosted app could not call its own free capability
  //    without holding a money permission it had no use for. (That is how TINKI's own app was locked
  //    out of its own extension — the door answered SCOPE_DENIED for a call that was free.)
  //    `no_right` means no charge is authorised here; the caller's door decides what to offer, and
  //    every path that actually charges re-checks the permission (see below and paywall.ts step 3.9).
  const ent = await readEntitlementForCall(storage, caller, product.ext, product.action);
  if (!ent) return { kind: 'no_right' };

  // 2a. A paid contract waits while its seller's account is deactivated, whatever it sells (a data
  //     package, an extension action, an app tool, a function, agent work): nobody answers for the sale
  //     then, as for a buyer with no account here (exchange/party-buy.ts). Asked before the limits, the
  //     pacing and the settlement, so nothing is counted or charged. The contract is not touched, and it
  //     works again when the account opens. What costs the buyer nothing goes on: the data a deactivated
  //     account left to the node's people stays.
  if (ent.state === 'active' && costsTheBuyer(config, ent)) {
    const since = await deactivatedSince(storage, ent.providerGhii);
    if (since) return { kind: 'seller_deactivated', entitlement: ent, since };
  }

  // 2b. A hosted app spends its OWNER's money. Reading their memory and buying on their behalf are
  //     different favours, and an app grant presents the owner's own GHII, so without this the
  //     narrowest grant there is reached any contract they held. Checked after owner-free (an app
  //     calling its own owner's capability costs nobody anything) and after the entitlement lookup
  //     (a free call spends nothing).
  const refusal = await appSpendRefusal(storage, session);
  if (refusal) return refusal;
  // 2c. The door's own question about what this entitlement would run, before the pacing and the
  //     settlement below: a refusal here leaves nothing to give back (secaudit 2026-10-31 inv-05).
  const productRefusal = args.productRefusal ? await args.productRefusal(ent) : null;
  if (productRefusal) return { kind: 'refused_product', entitlement: ent, refusal: productRefusal };
  const appGrant = session?.appGrantId ? await storage.getAppGrant(session.appGrantId) : null;

  // 3. Limits: the contract's state, its rate window, a grant's carried ceiling and the budget. They
  //    read the entitlement and write nothing, so they are asked BEFORE the pacing below: a call they
  //    refuse leaves no pacing rows and moves no morsels (secaudit 2026-10-31,
  //    f-secaudit2026oct31-extra-metered-pacing-order). They were asked after it, and a refused call
  //    kept its pacing charge.
  if (ent.state !== 'active') return { kind: 'inactive', entitlement: ent };

  const decision = computeCharge(ent, Date.now());
  if (!decision.allowed) return { kind: 'refused_rate', entitlement: ent };

  // A grant's ceiling is on what the PROVIDER carries. The consumer spends nothing, so the ordinary
  // budget check below can never fire on one, and "carry them up to 500 morsels" would mean nothing.
  if (ent.grant && ent.grant.capCarriedUnits !== null
      && ent.grant.carriedUnits + ent.grant.listPricePerCall > ent.grant.capCarriedUnits) {
    return { kind: 'refused_grant_cap', entitlement: ent };
  }

  if (!budgetAllows(ent, decision.chargeUnits)) return { kind: 'refused_budget', entitlement: ent };

  // 3b. An outside party (services/parties/) has no account to charge and no morsel balance: it paid
  //     its contract in advance at the purchase (services/exchange/party-buy.ts). A call inside what it
  //     paid is settled at 0 with no pacing (the party's own rate limit paces it); a call that would
  //     charge again (a new month, a new block) is refused and the party buys again (plan D5.4).
  if (isPartyRef(caller)) {
    if (decision.chargeUnits > 0) return { kind: 'prepaid_ended', entitlement: ent };
    const settled = await settleMeteredCharge({ config, storage, ent, caller, product, charge: 0, newPricing: decision.pricing });
    if (settled.kind === 'insufficient') return { kind: 'prepaid_ended', entitlement: ent };
    if (settled.kind === 'failed') return { kind: 'settlement_failed', entitlement: ent, reason: settled.reason };
    return { kind: 'settled', entitlement: ent, charged: 0, refund: settled.refund, accrue: settled.accrue };
  }

  // 4. Pacing, on every call the limits allow. The one brake that bounds RATE rather than total
  //    spend, which is the property a money budget does not have.
  //    Part of the pacing burns, the operator share goes where the fee policy sends it, and the rest
  //    is credited to the provider. A grant covers both halves of a price, so the provider pays the
  //    pacing, and with no one else to credit the whole amount burns.
  //    A source priced in the 4.0.0 form has one pacing amount, carried as the morsel-rail per-call
  //    amount with an explicit toll of 0 beside it (listingTerms, resolveExtActionPricing). On a grant
  //    nothing else charges that amount (the grant's own pricePerCall is 0 and its list price is only
  //    counted as carried), so the provider pays it here; with the toll alone a granted
  //    call of such a source burned nothing and the brake was off.
  const tollOnlyGrant = !!ent.grant && ent.unit === 'morsels' && ent.tollMorsels === 0 && ent.grant.listPricePerCall > 0;
  const toll = tollOnlyGrant ? ent.grant!.listPricePerCall : resolvePacingToll(config, ent.tollMorsels);
  const paced = await chargePacing({
    config, storage, caller, label: product.label, amount: toll,
    payer: ent.grant ? ent.providerGhii : null,
    providerGhii: ent.grant ? null : ent.providerGhii,
    feePercent: ent.rakePercent ?? commerceFeePercent(config),
  });
  if (!paced) return { kind: 'insufficient', entitlement: ent, needed: toll, carried: !!ent.grant };

  // 5. Move it, and record who caused it.
  const settled: SettlementResult = await settleMeteredCharge({
    config, storage, ent, caller, product, charge: decision.chargeUnits, newPricing: decision.pricing,
  });
  // The settlement's own atomic debit (or the money rail) is the decision here, so it can only refuse
  // after the pacing above was charged. The pacing is given back on that refusal, because the call
  // does not run and the answer tells the caller nothing was charged.
  if (settled.kind === 'insufficient') {
    await paced.reverse();
    return { kind: 'insufficient', entitlement: ent, needed: settled.needed, carried: false };
  }
  if (settled.kind === 'failed') {
    await paced.reverse();
    return { kind: 'settlement_failed', entitlement: ent, reason: settled.reason };
  }
  // What the app spent of its owner's money, so the ceiling means something on the next call. Only
  // morsels are counted against it: a money charge is denominated in micro-units and the two are not
  // the same number, so summing them into one ceiling would be the bug this file already fixed once.
  if (appGrant && settled.charged > 0 && ent.unit === 'morsels') {
    await storage.updateAppGrant(appGrant.grantId, { spentMorsels: (appGrant.spentMorsels ?? 0) + settled.charged });
  }
  return {
    kind: 'settled', entitlement: ent, charged: settled.charged,
    refund: settled.refund, accrue: settled.accrue,
  };
}
