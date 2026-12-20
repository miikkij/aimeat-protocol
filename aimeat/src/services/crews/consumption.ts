/**
 * @file src/services/crews/consumption.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent's last runs used, next to its crew definition: tokens and model calls
 *   per run, their median, and the price where the node's usage ledger knows it. crewState (ops.ts)
 *   puts it on GET /v1/agents/:name/crew and aimeat_crew_get, so the Crew tab and a chat session read
 *   the same numbers.
 *
 *   TWO SOURCES, EACH FOR WHAT IT COUNTS. The runtime writes its own rollup to the agent's key
 *   `agents.<agent>.statistics.custom.runs` after every run (crewaimeat run_stats.py: `recent`, its last
 *   ten runs with `tokens_total` and `llm_requests`). It counts every model call the run made. The
 *   ledger counts only the calls reported to it. aimeat-crewai up to 0.45.1 left out every call whose
 *   answer was a tool call (usage_telemetry.py skipped crewai's `tool_call` events; reported since the
 *   release after 0.45.1), so an agent that works through tools on such a runtime has most of its
 *   calls missing there: measured 2026-12-12..20 on one agent, 52 calls in the ledger against 133 in
 *   run_stats. Tokens and calls therefore come from the agent's key, and the price from the ledger,
 *   which is the only place a price is kept.
 *
 *   A PRICE IS SHOWN AS WHAT IT IS. The ledger groups a run's calls by `runId`, the task id. When it
 *   holds at least as many priced calls as the run made, the price is the run's price (`complete`).
 *   When it holds fewer, or some are unpriced, the sum is a floor and says so (`complete: false`, with
 *   how many calls it priced). When it holds none, the price is unknown (null), never zero.
 *
 *   WHO SEES A PRICE. The ledger is read with `wallet:read` (routes/ledger.ts); a caller without that
 *   word gets the tokens and calls and no `cost` at all (`price_visible: false`).
 *
 *   THE RUN BUDGET. A definition may carry `run_budget` {tokens, model_calls}: the most one run may
 *   use, set by the owner (crewaimeat spec doc-mxjmoayizfx0, section 11). The node stores it verbatim,
 *   as it stores required_outcome, and acts on nothing in it: the runtime stops the run. This module
 *   only hands it back beside the numbers, and a run the budget stopped reads outcome `budget`.
 * @structure RUN_BUDGET_FEATURE · RUN_STATS_KEY() · RunConsumption · CrewConsumption · median() ·
 *   readCrewConsumption()
 * @usage const consumption = await readCrewConsumption(storage, agent, { nodeId, priceVisible, budget, reader });
 * @version-history
 *   v1.0.0 -- 2026-12-20 -- Initial (wish-agentin-crew-v-lilehti-n-ytt-ajojen-kulutuksen-ja-ajon-katon).
 */
import type { Storage, AgentRecord, AgentUsageEvent } from '../../storage/interface.js';
import type { ContentReader } from '../classification/reader.js';
import { presentMemory } from '../classification/present-memory.js';
import { logger } from '../../utils/logger.js';

/** The feature name a runtime declares when it stops a run at the definition's `run_budget`. */
export const RUN_BUDGET_FEATURE = 'run_budget';

/** The key the runtime writes its run rollup to, in the agent's own namespace. */
export const RUN_STATS_KEY = (agentName: string): string => `agents.${agentName}.statistics.custom.runs`;

/** The most runs read from the rollup: crewaimeat keeps ten, and each one costs one ledger read. */
const MAX_RUNS = 10;

export interface RunCost {
  /** The sum of the priced ledger calls of this run, in US dollars. */
  usd: number;
  /** True when the ledger priced every call the run made; false when `usd` is a floor. */
  complete: boolean;
  /** How many calls of this run the ledger priced. */
  priced_calls: number;
}

export interface RunConsumption {
  at: string | null;
  /** The task the run did; the ledger's runId. */
  task: string | null;
  /** `model` (a crew ran) or `deterministic` (code answered), as the runtime wrote it. */
  path: string | null;
  /** As the runtime wrote it: `ok`, `error`, and `budget` for a run the run budget stopped. */
  outcome: string | null;
  duration_s: number | null;
  tokens: number | null;
  model_calls: number | null;
  /** Only for a caller with wallet:read; null when the ledger has no call of this run. */
  cost?: RunCost | null;
}

export interface CrewConsumption {
  /** When the runtime last wrote its rollup, as it wrote it. */
  updated: string | null;
  window_days: number | null;
  /** Newest first. */
  runs: RunConsumption[];
  median: { tokens: number | null; model_calls: number | null; usd?: number | null };
  /** The largest run of `runs`, a reference for whoever sets a run budget. */
  largest: { tokens: number | null; model_calls: number | null };
  /** The live definition's `run_budget`, verbatim; null when it has none. */
  budget: unknown;
  /** Whether `cost` and `median.usd` were read for this caller (wallet:read). */
  price_visible: boolean;
}

const count = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.round(v) : null);
const seconds = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : null);
const text = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);

/** The middle value of the numbers given (the mean of the two middle ones for an even count); null for none. */
export function median(values: readonly (number | null)[]): number | null {
  const xs = values.filter((v): v is number => typeof v === 'number').sort((a, b) => a - b);
  if (!xs.length) return null;
  const mid = Math.floor(xs.length / 2);
  return xs.length % 2 ? xs[mid]! : (xs[mid - 1]! + xs[mid]!) / 2;
}

function costOf(events: readonly AgentUsageEvent[], modelCalls: number | null): RunCost | null {
  if (!events.length) return null;
  const priced = events.filter(e => typeof e.costUsd === 'number');
  const usd = priced.reduce((s, e) => s + (e.costUsd as number), 0);
  const complete = priced.length === events.length && modelCalls !== null && priced.length >= modelCalls;
  return { usd: Math.round(usd * 1e6) / 1e6, complete, priced_calls: priced.length };
}

/**
 * The agent's last runs as its runtime reported them, with the price where the ledger has it. Null
 * when the runtime has written no rollup: nothing is known, which is not the same as no use.
 */
export async function readCrewConsumption(
  storage: Storage,
  agent: AgentRecord,
  opts: { nodeId: string; priceVisible: boolean; budget: unknown; reader: ContentReader },
): Promise<CrewConsumption | null> {
  const stored = await storage.getMemory(agent.gaii, RUN_STATS_KEY(agent.name));
  // The rollup is the agent's own record, read as every agent-authored statistic is (the Quality tab):
  // through the caller's classification reader.
  const rec = stored ? await presentMemory(opts.reader, stored) : null;
  const value = rec?.value && typeof rec.value === 'object' && !Array.isArray(rec.value) ? rec.value as Record<string, unknown> : null;
  if (!value) return null;
  const recent = Array.isArray(value.recent) ? value.recent : [];
  const runs: RunConsumption[] = recent
    .filter((r): r is Record<string, unknown> => !!r && typeof r === 'object' && !Array.isArray(r))
    .slice(-MAX_RUNS)
    .reverse()
    .map(r => ({
      at: text(r.at),
      task: text(r.task),
      path: text(r.path),
      outcome: text(r.outcome),
      duration_s: seconds(r.duration_s),
      tokens: count(r.tokens_total),
      model_calls: count(r.llm_requests),
    }));

  if (opts.priceVisible) {
    // The ledger is keyed by the paying owner's GHII, as routes/ledger.ts reads it.
    const ownerGhii = `${agent.owner}@${opts.nodeId}`;
    await Promise.all(runs.map(async (run) => {
      if (!run.task) { run.cost = null; return; }
      try {
        const events = await storage.listUsageEvents({ ownerGhii, agentGaii: agent.gaii, runId: run.task, limit: 1000 });
        run.cost = costOf(events, run.model_calls);
      } catch (err) {
        logger.warn('crew consumption: ledger read failed, price left unknown', { agent: agent.gaii, task: run.task, error: String(err) });
        run.cost = null;
      }
    }));
  }

  const completeCosts = runs.map(r => (r.cost?.complete ? r.cost.usd : null));
  return {
    updated: text(value.updated),
    window_days: count(value.window_days),
    runs,
    median: {
      tokens: median(runs.map(r => r.tokens)),
      model_calls: median(runs.map(r => r.model_calls)),
      ...(opts.priceVisible ? { usd: median(completeCosts) } : {}),
    },
    largest: {
      tokens: runs.reduce<number | null>((m, r) => (r.tokens !== null && (m === null || r.tokens > m) ? r.tokens : m), null),
      model_calls: runs.reduce<number | null>((m, r) => (r.model_calls !== null && (m === null || r.model_calls > m) ? r.model_calls : m), null),
    },
    budget: opts.budget ?? null,
    price_visible: opts.priceVisible,
  };
}
