/**
 * @file src/services/ledger/usage-groups.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner's model calls per run and per capability, summed by the database over every call
 *   the filter admits, for GET /v1/ledger/usage/runs, /usage/overview and /usage/capabilities.
 *
 *   The routes read the newest 200 or 500 calls (never more than 1000) and added those up, so a run or a
 *   capability with older calls showed a cost that was too low, and nothing said so. `limit` bounds how
 *   many runs or capabilities are answered now, and `complete` is false when there are more of them.
 *
 *   A plain date as `to` means the whole day, as it does in GET /v1/ledger/usage. It was compared as text
 *   with a full time, so the day a caller named last was left out.
 * @structure usageWindow(from, to) · usageRuns(storage, filter) · usageCapabilities(storage, filter)
 * @usage const { count, runs, complete } = await usageRuns(storage, { ownerGhii, limit: 200 });
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-43e65d13fa).
 */
import type { Storage } from '../../storage/interface.js';
import type { UsageEventFilter, UsageEventGroup } from '../../storage/types/agents-messaging.js';

export interface RunGroup {
  run_id: string;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  cost_usd: number;
  unpriced_calls: number;
  calls: number;
  models: string[];
  first_ts: string;
  last_ts: string;
}

export interface CapabilityGroup {
  capability_id: string;
  cost_usd: number;
  total_tokens: number;
  calls: number;
  unpriced_calls: number;
  /** The agents that ran it. */
  producers: string[];
  /** The people who invoked it. */
  consumers: string[];
  last_ts: string;
}

/** Bounds as the events' own timestamps: a plain date starts at its first moment and ends at its last. */
export function usageWindow(from: string | undefined, to: string | undefined): { from?: string; to?: string } {
  return { from, to: to && /^\d{4}-\d{2}-\d{2}$/.test(to) ? `${to}T23:59:59.999Z` : to };
}

/** The runs, the newest first; calls with no run id are one group. `count` is every call the filter admits. */
export async function usageRuns(storage: Storage, filter: UsageEventFilter): Promise<{ count: number; runs: RunGroup[]; complete: boolean }> {
  const { groups, groupCount, calls } = await storage.sumUsageEvents('run', { ...filter, ...usageWindow(filter.from, filter.to) });
  return { count: calls, runs: groups.map(runView), complete: groups.length >= groupCount };
}

function runView(g: UsageEventGroup): RunGroup {
  return {
    run_id: g.key ?? '(no run)',
    prompt_tokens: g.promptTokens, completion_tokens: g.completionTokens, total_tokens: g.promptTokens + g.completionTokens,
    cost_usd: g.costUsd, unpriced_calls: g.unpricedCalls, calls: g.calls,
    models: g.models, first_ts: g.firstTs, last_ts: g.lastTs,
  };
}

/** The capabilities, the highest cost first. `count` is every call the filter admits. */
export async function usageCapabilities(
  storage: Storage, filter: UsageEventFilter,
): Promise<{ count: number; capabilities: CapabilityGroup[]; complete: boolean }> {
  const { groups, groupCount, calls } = await storage.sumUsageEvents('capability', { ...filter, hasCapability: true, ...usageWindow(filter.from, filter.to) });
  return {
    count: calls,
    capabilities: groups.map(g => ({
      capability_id: g.key ?? '', cost_usd: g.costUsd, total_tokens: g.promptTokens + g.completionTokens,
      calls: g.calls, unpriced_calls: g.unpricedCalls, producers: g.producers, consumers: g.consumers, last_ts: g.lastTs,
    })),
    complete: groups.length >= groupCount,
  };
}
