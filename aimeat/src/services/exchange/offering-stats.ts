/**
 * @file src/services/exchange/offering-stats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How an EXCHANGE offering is used: its reputation figures, which everyone reads, and the
 *   seller's own list of who holds a contract against it. Derived from the contracts themselves (each carries
 *   its own call and spend counters), so there is no separate metrics table.
 *
 *   ONE READ OF THE CONTRACTS FOR ANY NUMBER OF LISTINGS (offeringStatsOf). The public browse with `stats=1`
 *   ran offeringStats for all listings at once, and each read every contract and grant of the node, so one
 *   small request without a session cost listings times contracts (security review portion 36, F-9f5e00e0ad).
 * @structure OfferingStats · ConsumerRow · offeringStatsOf(storage, offerings) · offeringStats(storage, o) ·
 *   offeringConsumers(storage, o) · sellerContracts(storage, sellerGhii, page)
 * @usage
 *   const stats = await offeringStatsOf(storage, page);   // Map by offeringId
 *   const rows = await offeringConsumers(storage, o);     // the seller's own view; the route authorises
 * @version-history
 *   v1.0.0 — 2026-12-22 — Moved out of ./market.ts. offeringStatsOf reads the contracts once (F-9f5e00e0ad);
 *     the contracts are matched on the seller's account, so a listing its agent made counts too (F-be69762e83).
 */
import type { Storage } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { readCallTiming } from '../telemetry/call-timing.js';
import { listAllEntitlements, listEntitlementsByProvider, type EntitlementUnit, type MeteredEntitlement } from '../metered/entitlements.js';
import { heldSince } from '../metered/holder.js';
import { paidLeft } from '../metered/meter.js';
import type { Offering } from './market.js';
import { pageOf, type Page } from './market-limits.js';

/**
 * Usage/reputation for an offering — the "is this API actually used, and successful?" signal: a real,
 * tamper-resistant record of demand.
 */
export interface OfferingStats {
  activeContracts: number;     // live entitlements (state === 'active')
  totalContracts: number;      // every entitlement ever minted against this capability
  totalCalls: number;          // metered calls served across all contracts
  totalSettledUnits: number;   // value settled to the provider, in the offering's unit
  consumers: number;           // distinct consuming identities
  listedAt: string;            // when the offering was first listed
  lastUsedAt: string | null;   // most recent contract activity (proxy: latest entitlement update with calls)
  /** Observed delivery time, so a service commitment can be proposed from evidence rather than guessed.
   *  Null until the capability has actually served calls (call-timing.ts). */
  timing: { count: number; p50Ms: number; p95Ms: number; maxMs: number } | null;
}

/**
 * True when an entitlement was minted on THIS offering's rail. A capability priced in both morsels and
 * money projects two offerings over one (provider, ext, action) coordinate, so matching on the coordinate
 * alone showed each listing the other's contracts — and summed two units into one `totalSettledUnits`
 * that claims to be "in the offering's unit". A morsel listing then reported a EUR balance beside a
 * "1 morsel per call" price.
 */
function sameRail(e: { unit: EntitlementUnit; currency?: string | null }, o: Offering): boolean {
  if (e.unit !== o.unit) return false;
  return o.unit !== 'money' || (e.currency ?? 'EUR') === (o.currency ?? 'EUR');
}

const coordinate = (providerGhii: string, ext: string, action: string): string => `${ownerGhiiOf(providerGhii)}|${ext}|${action}`;

/** Timing records read at the same time, so one browse does not take every database connection. */
const TIMING_READS_AT_ONCE = 10;

async function statsFrom(storage: Storage, o: Offering, ents: readonly MeteredEntitlement[]): Promise<OfferingStats> {
  const consumers = new Set(ents.map(e => e.consumerGaii));
  let totalCalls = 0, totalSettledUnits = 0, activeContracts = 0, lastUsedAt: string | null = null;
  for (const e of ents) {
    totalCalls += e.budget.calls;
    totalSettledUnits += e.budget.spentUnits;
    if (e.state === 'active') activeContracts += 1;
    if (e.budget.calls > 0 && (!lastUsedAt || e.updatedAt > lastUsedAt)) lastUsedAt = e.updatedAt;
  }
  // Observed delivery time comes from the timing record, not from the entitlements: a contract knows what
  // it paid, only the call itself knows how long it took.
  const t = await readCallTiming(storage, ownerGhiiOf(o.providerGhii), o.ext, o.action);
  return {
    activeContracts, totalContracts: ents.length, totalCalls, totalSettledUnits,
    consumers: consumers.size, listedAt: o.createdAt, lastUsedAt,
    timing: t ? { count: t.count, p50Ms: t.p50Ms, p95Ms: t.p95Ms, maxMs: t.maxMs } : null,
  };
}

/** The usage of many offerings, by offering id. The contracts of the node are read once. */
export async function offeringStatsOf(storage: Storage, offerings: readonly Offering[]): Promise<Map<string, OfferingStats>> {
  const out = new Map<string, OfferingStats>();
  if (!offerings.length) return out;
  // A contract with an earlier holder of the seller's account name is not this seller's (services/metered/holder.ts).
  const since = new Map<string, number>();
  for (const seller of new Set(offerings.map(o => ownerGhiiOf(o.providerGhii)))) since.set(seller, await heldSince(storage, seller));
  const wanted = new Set(offerings.map(o => coordinate(o.providerGhii, o.ext, o.action)));
  const byCoordinate = new Map<string, MeteredEntitlement[]>();
  for (const e of await listAllEntitlements(storage)) {
    const key = coordinate(e.providerGhii, e.ext, e.action);
    if (!wanted.has(key) || new Date(e.createdAt).getTime() < (since.get(ownerGhiiOf(e.providerGhii)) ?? 0)) continue;
    const at = byCoordinate.get(key);
    if (at) at.push(e); else byCoordinate.set(key, [e]);
  }
  for (let i = 0; i < offerings.length; i += TIMING_READS_AT_ONCE) {
    await Promise.all(offerings.slice(i, i + TIMING_READS_AT_ONCE).map(async (o) => {
      const ents = (byCoordinate.get(coordinate(o.providerGhii, o.ext, o.action)) ?? []).filter(e => sameRail(e, o));
      out.set(o.offeringId, await statsFrom(storage, o, ents));
    }));
  }
  return out;
}

/** The usage of one offering. */
export async function offeringStats(storage: Storage, o: Offering): Promise<OfferingStats> {
  return (await offeringStatsOf(storage, [o])).get(o.offeringId)!;
}

/**
 * The provider's DATA-LINEAGE view: who holds a contract against this offering, how much they have consumed,
 * and when they last used it — answering "where is my data used, by whom, and how much?". One row per live
 * or historical contract. Provider-only (the route authorises); the consuming identity is shown so the
 * provider can see each relationship, and end a contract in which nothing paid is left (./contract-end.ts).
 */
export interface ConsumerRow {
  consumerGaii: string;
  appId: string | null;
  contractRef: string;
  /** The coordinate the contract is held at: what the seller names to end it or to propose a change. */
  ext: string;
  action: string;
  /** What the contract is for, in words. */
  capability: string;
  unit: EntitlementUnit;
  /** The money currency; null on a contract without a money price. */
  currency: string | null;
  calls: number;
  settledUnits: number;
  /** The pacing toll this contract carries per call, beside its money price. */
  tollMorsels: number;
  /** Pacing charged across this contract's calls: `calls * tollMorsels`. The name is kept for its
   *  readers; since 2026-10-11 only the burn rate's share of it burns (chargePacing). */
  burnedMorsels: number;
  /** True when the PROVIDER carries this consumer rather than billing them (an EXCHANGE grant). */
  granted: boolean;
  /**
   * WHO under that consumer actually called, and how much each of them used. The row above is the
   * human who pays; this is their agents, apps and ecosystem apps, plus the human's own direct calls.
   * Empty on contracts that predate the breakdown — the totals are still right, only unattributed.
   */
  callers: Array<{ gaii: string; calls: number; settledUnits: number; carriedUnits: number; lastUsedAt: string }>;
  /**
   * What a granted consumer's calls have cost the provider, in the listing's unit — the list price
   * they chose not to charge, accumulated. Zero on a paying contract, where `settledUnits` is the
   * figure that means something.
   */
  carriedUnits: number;
  state: string;
  /** What the buyer has paid for and not used yet; null when nothing is left, and then the seller may end the contract. */
  paidLeft: { model: 'subscription'; validUntil: string } | { model: 'bundle'; callsRemaining: number } | null;
  /** The seller ended it with the paid term: it ends when `paidLeft` is used, with no new charge. */
  endsWithTerm: boolean;
  lastUsedAt: string;
}

/**
 * List the consumers holding contracts against an offering (provider lineage/consumption log).
 *
 * `settledUnits` is REVENUE in the contract's own unit; the pacing morsels a combined price also
 * burns are a wallet transaction and appear nowhere on the entitlement's meter. A provider reading
 * only `settledUnits` therefore sees half of what their price charges, and cannot derive the other
 * half either: a contract signed before its listing carried a toll has calls but no burn, so
 * `calls * (the listing's toll today)` would invent morsels that were never taken. The toll is read
 * from the CONTRACT, which froze it at accept, so the figure is what that consumer actually paid.
 */
export async function offeringConsumers(storage: Storage, o: Offering): Promise<ConsumerRow[]> {
  const nowMs = Date.now();
  return (await listEntitlementsByProvider(storage, ownerGhiiOf(o.providerGhii)))
    .filter(e => e.ext === o.ext && e.action === o.action && sameRail(e, o))
    .map(e => consumerRow(e, nowMs))
    .sort((a, b) => b.calls - a.calls);
}

/**
 * Every contract buyers hold with one seller, for all products at once, a page at a time: the ones that work
 * first, then by the last use. A contract goes on after its listing is taken down (Jouni, 2026-12-22), and
 * then no listing leads to it, so this is where the seller finds it and may end it (./contract-end.ts).
 */
export async function sellerContracts(
  storage: Storage, sellerGhii: string, page: Page,
): Promise<{ consumers: ConsumerRow[]; count: number; total: number; next_offset: number | null }> {
  const nowMs = Date.now();
  const all = (await listEntitlementsByProvider(storage, ownerGhiiOf(sellerGhii)))
    .sort((a, b) => Number(a.state === 'revoked') - Number(b.state === 'revoked') || (a.updatedAt < b.updatedAt ? 1 : -1));
  const { rows, total, nextOffset } = pageOf(all, page);
  return { consumers: rows.map(e => consumerRow(e, nowMs)), count: rows.length, total, next_offset: nextOffset };
}

function consumerRow(e: MeteredEntitlement, nowMs: number): ConsumerRow {
  const toll = typeof e.tollMorsels === 'number' && e.tollMorsels > 0 ? e.tollMorsels : 0;
  return {
    consumerGaii: e.consumerGaii, appId: e.appId, contractRef: e.contractRef, ext: e.ext, action: e.action,
    capability: e.capabilityLabel, unit: e.unit, currency: e.unit === 'money' ? e.currency ?? 'EUR' : null,
    calls: e.budget.calls, settledUnits: e.budget.spentUnits,
    tollMorsels: toll, burnedMorsels: toll * e.budget.calls,
    // A guest belongs on the same list as a customer, marked as one. Leaving grants out would
    // show a provider a consumption log with the consumption they are paying for missing.
    granted: !!e.grant, carriedUnits: e.grant?.carriedUnits ?? 0,
    callers: Object.entries(e.callers ?? {})
      .map(([gaii, u]) => ({ gaii, calls: u.calls, settledUnits: u.spentUnits, carriedUnits: u.carriedUnits ?? 0, lastUsedAt: u.lastUsedAt }))
      .sort((x, y) => y.calls - x.calls),
    state: e.state, paidLeft: e.state === 'revoked' ? null : paidLeft(e, nowMs), endsWithTerm: !!e.endsWithTerm && e.state !== 'revoked', lastUsedAt: e.updatedAt,
  };
}
