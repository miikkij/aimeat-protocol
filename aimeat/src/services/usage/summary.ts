/**
 * @file src/services/usage/summary.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Owner-scoped usage + quota + count summary for the profile Home dashboard.
 *   Aggregates the EXPENSIVE-to-compute usage figures (memory byte-sum, storage byte-sum,
 *   micro-memory byte-sum — each a full scan) together with cheap counts (agents, organisms,
 *   apps, extensions, cortexes, services, morsels) into ONE payload, behind a short-lived
 *   in-memory TTL cache keyed by owner. The home page polls this on load / live-update; without
 *   the cache every visit would re-scan the owner's whole keyspace.
 *
 *   The 60s TTL + per-owner key + invalidation now ride the generic cache layer (services/cache.ts);
 *   this file just supplies the compute + the keying/tagging convention.
 * @structure
 *   - getOwnerUsageSummary(config, storage, ownerName) — cached summary (computes on miss/expiry)
 *   - invalidateOwnerUsage(ownerName) — drop one owner's cache entry (e.g. after a big delete)
 *   - USAGE_CACHE_TTL_MS — cache lifetime (60s; staleness up to a minute is acceptable here)
 * @usage import { getOwnerUsageSummary } from './summary.js';
 * @version-history
 *   2026-12-29 — counts.agents leaves out the holder of a computer's connection.
 *   2026-12-27 — The limits are the account's own where the operator gave it them; `limits` has the agents,
 *     the schedules and the cortexes, and `ai` the month's amount (consumer accounts phase 6).
 *   2026-12-27 — With quota.per_account the memory and file figures are the ones the account's one quota
 *     is checked with (services/quota-record/account-scope.ts; consumer accounts phase 5).
 *   2026-12-17 — The extension count reads the owner's own extensions lean, without their action
 *     scripts (security review portion 27, C5).
 *   v1.1.0 — 2026-10-29 — The AI allowance left is the node's key's own limit when that is smaller.
 *   v1.0.0 — 2026-06-22 — Initial: quota usage (memory/storage/micro-memory) + counts + morsels,
 *     60s TTL in-memory cache, for the profile Home usage card.
 *   v1.1.0 — 2026-06-22 — Migrate the hand-rolled Map cache onto the generic cache layer
 *     (services/cache.ts): same 60s TTL, now invalidated precisely by event-bus tags.
 *   v1.2.0 — 2026-07-14 — Perf: memory bytes via a single sumMemoryBytesForOwners aggregate; the
 *     storage/micro/actions/counts fan-outs run concurrently (Promise.all) instead of ~500 serial
 *     round-trips per cache-miss.
 *   v1.3.0 — 2026-10-13 — `ai.own_key` counts a key on one of the owner's providers
 *     (ai/own-key-coverage.ts hasOwnAiKey), not only the legacy openrouter.apikey record, which node
 *     4.0.0 no longer writes.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { cached, invalidateKey, TTL } from '../cache.js';
import { allowanceLimitOf, monthSpentOf, readAllowance, remainingOf } from '../ai/allowance.js';
import { countedAgents } from '../agent/agent-limit.js';
import { cortexPerOwner } from '../quota/install-quotas.js';
import { limitsFor } from '../quota-record/own-limits.js';
import { allowanceShown } from '../ai/node-key-balance.js';
import { hasOwnAiKey } from '../ai/own-key-coverage.js';
import { loadOwnerAgents, loadOwnerEcoApps } from '../owner-scope/owner-identity.js';
import { accountUsage, fileBytesOf } from '../quota-record/account-scope.js';
import { runInReadScope } from '../../storage/read-scope/read-scope.js';
import { withoutAnchors } from '../agent-record/anchor.js';

/** How long a computed summary stays fresh. A minute of staleness is fine for a dashboard and keeps
 *  the full-scan byte computations off the request hot path on repeated visits. */
export const USAGE_CACHE_TTL_MS = TTL.dashboard;

/** Cache key for one owner's usage summary. */
const usageKey = (ownerName: string) => `usage:${ownerName}`;

/** Tags this summary is invalidated by. Domain-level tags fire on ANY write in that domain (the
 *  memory/agents/etc. write paths broadcast `emitChange(domain)` without an owner — safety net);
 *  the owner-scoped tags fire when a write does carry the owner (precise). Either drops this entry
 *  before its TTL, so the card reflects a fresh delete/write on the next poll. */
const usageTags = (ownerName: string): string[] => {
  const domains = ['memory', 'files', 'agents', 'organisms'];
  return [...domains.map(d => `domain:${d}`), ...domains.map(d => `owner:${ownerName}:${d}`)];
};

export interface QuotaUsage {
  used_bytes: number;
  max_bytes: number;
  /** 0–100, clamped; -1 when max is unbounded/unknown. */
  percent: number;
}

export interface OwnerUsageSummary {
  owner: string;
  memory: QuotaUsage & { used_keys: number; max_keys: number };
  storage: QuotaUsage & { used_files: number };
  counts: {
    agents: number;
    organisms: number;
    apps: { used: number; max: number };
    ecosystem_apps: number;
    extensions: { used: number; max: number };
    cortexes: number;
    services: { used: number; max: number };
  };
  /** What the account may have of each at most; `max` null is no limit. The agents the node makes itself are not counted. */
  limits: Record<'agents' | 'schedules' | 'cortexes', { used: number; max: number | null }>;
  /** Morsel balance is also shown in the profile stats bar; included here for client completeness. */
  morsels: { balance: number };
  /**
   * The AI limit a person actually has, which was the one quota they could not see anywhere.
   *
   * `own_key` true means there is no house limit at all: their own OpenRouter key pays and nothing
   * here applies. Otherwise the node's key pays until the allowance is gone, and `remaining_usd` is
   * how much of it is left. The grant is once per person and never renews, so a bar that fills is
   * a bar that stays full — which is exactly what a person needs to see coming.
   *
   * `monthly_usd` is an amount that is full again on the first of each month (UTC) and is used before the
   * grant; 0 is none. With one, `remaining_usd` and `percent` are of the month's amount and what is left
   * of the grant together.
   */
  ai: {
    own_key: boolean;
    granted_usd: number;
    spent_usd: number;
    remaining_usd: number;
    percent: number;
    monthly_usd: number;
    month_spent_usd: number;
  };
  cached_at: string;
  ttl_seconds: number;
}

const pct = (used: number, max: number): number =>
  max > 0 ? Math.min(100, Math.round((used / max) * 100)) : -1;

/** A limit whose 0 is "no limit", as null. */
const orNone = (max: number): number | null => (max > 0 ? max : null);

/** Compute the summary fresh (no cache). Several of these calls are full scans — callers should go
 *  through {@link getOwnerUsageSummary} so repeated visits hit the cache instead. */
async function computeOwnerUsageSummary(
  config: AimeatConfig, storage: Storage, ownerName: string,
): Promise<OwnerUsageSummary> {
  const ghii = `${ownerName}@${config.nodeId}`;
  // Shared IdentityMap-aware loaders: inside a read scope (the home dashboard composite) the agent/eco
  // lists are already resolved by AgentDbService, so this reuses them instead of a second fetch; a lone
  // GET /v1/owner/usage call falls back to a direct read. Either way one source, no duplication.
  const agents = await loadOwnerAgents(storage, ownerName);
  const ecoApps = await loadOwnerEcoApps(storage, ownerName);
  // Owner-scope identities: the human's GHII + every agent + every ecosystem app. Usage is keyed by
  // the writer, so the owner's true footprint is the union (mirrors GET /v1/memory owner-scope).
  const identities = [ghii, ...agents.map(a => a.gaii), ...ecoApps.map(e => e.geai)];

  // ── Memory (keys cheap via COUNT DISTINCT; bytes summed DB-side across ALL identities in one go) ──
  // Previously: countMemory + one sumMemoryBytes PER identity (an owner with ~100 agents = ~100 serial
  // round-trips just for the byte total). Now a single cross-identity aggregate.
  // With one quota for the account these are the numbers its check uses (services/quota-record/account-scope.ts).
  const together = await accountUsage({ storage, config }, ghii);
  const usedKeys = together?.used_keys ?? await storage.countMemory(identities);
  const memBytes = together?.used_bytes ?? await storage.sumMemoryBytesForOwners(identities);
  const limits = await limitsFor({ storage, config }, ghii);
  const memMax = limits.memoryQuotaMb * 1024 * 1024;

  // ── Storage files / actions — each a SINGLE cross-identity aggregate ──
  // Previously one listStorageFiles per identity + listActionsByProvider per agent — for an owner
  // with ~100 agents that was ~250-400 queries per cache-miss. Now: one sum for storage, one count
  // for actions. Everything runs concurrently.
  const storageMax = limits.storageQuotaMb * 1024 * 1024;

  const [
    storageAgg, services,
    organismsList, appsResult, extensionsList, cortexesList, ghiiRecord, schedules,
  ] = await Promise.all([
    storage.sumStorageBytesForOwners(identities),
    storage.countActionsForProviders(agents.map(a => a.gaii)),
    storage.listOrganisms({ member: ownerName, perPage: 10000 }),
    storage.listApps({ ownerGaii: ghii, limit: 1 }),
    // The owner's own, without scripts: only the count is read (security review portion 27, C5).
    storage.listExtensions({ installedBy: ownerName, lean: true }),
    storage.listCortexExtensions({ installedBy: ownerName }),
    storage.getGHIIByOwner(ownerName),
    storage.listScheduledJobs({ ownerScope: ghii }),
  ]);

  // The AI allowance, read through the same function the chat status uses so the two can never
  // disagree about a number the person is told twice.
  const [allowance, ownKey] = await Promise.all([
    readAllowance(storage, config, ghii),
    hasOwnAiKey(storage, ghii),
  ]);
  // The node's key's own limit when that is smaller (ai/node-key-balance.ts), as the chat status says it.
  const allowanceRemaining = (await allowanceShown(config, remainingOf(allowance))).remainingUsd;

  const storageBytes = together ? await fileBytesOf({ storage, config }, ghii) : storageAgg.bytes, storageFiles = storageAgg.count;

  // ── Counts ──
  const organisms = organismsList.length;
  const apps = appsResult.total;
  const extensions = extensionsList.filter(e => e.installedBy === ownerName).length;
  const cortexes = cortexesList.length;
  const cortexMax = cortexPerOwner(limits);

  return {
    owner: ownerName,
    memory: { used_keys: usedKeys, max_keys: limits.memoryMaxKeysPerAgent, used_bytes: memBytes, max_bytes: memMax, percent: pct(memBytes, memMax) },
    storage: { used_files: storageFiles, used_bytes: storageBytes, max_bytes: storageMax, percent: pct(storageBytes, storageMax) },
    counts: {
      agents: withoutAnchors(agents).length,
      organisms,
      apps: { used: apps, max: limits.maxAppsPerAgent },
      ecosystem_apps: ecoApps.length,
      extensions: { used: extensions, max: limits.maxExtensionsPerOwner },
      cortexes,
      services: { used: services, max: config.maxActionsPerAgent },
    },
    limits: {
      agents: { used: countedAgents(config, agents), max: orNone(limits.agentsMaxPerAccount) },
      schedules: { used: schedules.length, max: orNone(limits.scheduleMaxPerOwner) },
      cortexes: { used: cortexes, max: Number.isFinite(cortexMax) ? cortexMax : null },
    },
    morsels: { balance: ghiiRecord?.morselBalance ?? 0 },
    ai: {
      own_key: ownKey,
      granted_usd: allowance.granted_usd,
      spent_usd: allowance.spent_usd,
      remaining_usd: allowanceRemaining,
      percent: allowance.monthly_usd > 0
        ? pct(allowanceLimitOf(allowance) - remainingOf(allowance), allowanceLimitOf(allowance))
        : pct(allowance.spent_usd, allowance.granted_usd),
      monthly_usd: allowance.monthly_usd,
      month_spent_usd: monthSpentOf(allowance),
    },
    cached_at: new Date().toISOString(),
    ttl_seconds: Math.round(USAGE_CACHE_TTL_MS / 1000),
  };
}

/** Cached owner usage summary. Returns a cached copy while fresh (< {@link USAGE_CACHE_TTL_MS}),
 *  recomputing on miss/expiry. Safe to call on every dashboard load. */
export async function getOwnerUsageSummary(
  config: AimeatConfig, storage: Storage, ownerName: string,
): Promise<OwnerUsageSummary> {
  return cached(
    usageKey(ownerName),
    USAGE_CACHE_TTL_MS,
    // A read scope around the whole recompute: it fans across agents, memory, files and the ledger,
    // and loadOwnerAgents was already written to read through an IdentityMap — it just never had one
    // bound, so every call fell through to a direct read. Nested under an outer scope (the home
    // dashboard opens one) this joins it rather than starting a second.
    () => runInReadScope(() => computeOwnerUsageSummary(config, storage, ownerName)),
    usageTags(ownerName),
  );
}

/** Drop one owner's cached summary (force a fresh recompute on next read). */
export function invalidateOwnerUsage(ownerName: string): void {
  invalidateKey(usageKey(ownerName));
}
