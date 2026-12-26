/**
 * @file src/services/usage/internal/reported-use.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an agent's own report of a model call may put in the usage ledger. The numbers and
 *   the names are the reporter's claims: the node did not make the call and cannot check them.
 *
 *   SIZES. A report's strings are cut to a length, its token counts have a ceiling, and a cost over
 *   MAX_REPORTED_COST_USD is not taken: the price table prices that call instead, as when no cost is
 *   given. A model name of any length was stored, in the event and in the daily row that is never
 *   removed.
 *
 *   NAMES. The daily rollup keeps one row per agent, day, key scope, model, provider, organism and
 *   workspace, for good. A report with a new name each time made a new row each time. One agent has
 *   MAX_MODELS_PER_DAY different models and MAX_ROWS_PER_DAY rows a day; a call past them is counted
 *   under the common name `other`, with the cost its own model has. Nothing is refused and no token or
 *   cost is lost.
 *
 *   A name that has a row today passes at once. A new one is recorded under a lock of that agent, so
 *   reports at the same moment cannot each read the day before any of them has its row.
 * @structure MAX_* · OTHER · reportedText · reportedTokens · reportedCost · withDayNames(storage, use, record)
 * @usage await withDayNames(storage, input, (use) => recordUsageEvent(storage, use));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 43, F-9a47317052 and the lead's metering.ts:155).
 */
import type { Storage, AgentUsageDailyRecord } from '../../../storage/interface.js';
import { takeLock } from '../../ephemeral-claims.js';
import { ledgerTextPrice } from '../../ai/catalog/price.js';

/** The longest model name, provider name and id a report puts in the ledger. */
export const MAX_REPORTED_TEXT = 200;
/** The most tokens one report counts in one direction. One report may sum a whole run. */
export const MAX_REPORTED_TOKENS = 100_000_000;
/** A reported cost above this is not taken as the cost of a call. */
export const MAX_REPORTED_COST_USD = 1_000;
/** Different model names one agent has in the daily rollup of one day. */
export const MAX_MODELS_PER_DAY = 50;
/** Daily rollup rows one agent makes in one day, over every model, provider, organism and workspace. */
export const MAX_ROWS_PER_DAY = 500;
/** The name everything past those two limits is counted under. */
export const OTHER = 'other';

/** How long one new name holds the agent's day when its process stopped, and how long the next waits. */
const HOLD = { standMs: 10_000, waitMs: 5_000 };

/** A string claim of a report, trimmed and cut to the ledger's length. */
export function reportedText(v: unknown): string | undefined {
  if (typeof v !== 'string') return undefined;
  return v.trim().slice(0, MAX_REPORTED_TEXT).trim() || undefined;
}

/** A token count of a report: 0 for anything that is not a count, and at most the ceiling. */
export function reportedTokens(v: unknown): number {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 ? Math.min(v, MAX_REPORTED_TOKENS) : 0;
}

/** A cost of a report in dollars, or undefined when there is none the ledger takes. */
export function reportedCost(v: unknown): number | undefined {
  return typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= MAX_REPORTED_COST_USD ? v : undefined;
}

/** The parts of a usage event that name its daily row, and the ones its cost comes from. */
interface NamedUse {
  agentGaii: string; ownerGhii: string; model: string; provider?: string;
  apiKeyScope?: 'own' | 'node'; organismId?: string; workspaceId?: string;
  promptTokens?: number; completionTokens?: number; providerCostUsd?: number | null; priceRef?: string;
}

/** The use under the common name, with the cost its own model has: no price list knows `other`. */
function asOther<T extends NamedUse>(use: T): T {
  if (use.model === OTHER) return use;
  const { costUsd, priceRef } = ledgerTextPrice({
    model: use.model, provider: use.provider ?? 'unknown', providerCostUsd: use.providerCostUsd,
    promptTokens: use.promptTokens ?? 0, completionTokens: use.completionTokens ?? 0,
  });
  return {
    ...use, model: OTHER, provider: OTHER,
    ...(costUsd === null ? {} : { providerCostUsd: costUsd, priceRef: use.priceRef ?? priceRef ?? undefined }),
  };
}

/** The names a use is counted under, given the agent's rows of today: `known` when its row exists. */
function namesFor<T extends NamedUse>(use: T, rows: readonly AgentUsageDailyRecord[]): { use: T; known: boolean } {
  const has = (u: NamedUse) => rows.some(r => r.model === u.model && r.provider === (u.provider ?? 'unknown')
    && r.apiKeyScope === (u.apiKeyScope ?? 'own') && r.organismId === (u.organismId ?? '') && r.workspaceId === (u.workspaceId ?? ''));
  if (has(use)) return { use, known: true };
  const models = new Set(rows.map(r => r.model));
  models.delete(OTHER);
  let named = use;
  if (use.model !== OTHER && !models.has(use.model) && models.size >= MAX_MODELS_PER_DAY) {
    named = asOther(use);
  }
  if (!has(named) && rows.length >= MAX_ROWS_PER_DAY) {
    named = { ...asOther(named), provider: OTHER, organismId: undefined, workspaceId: undefined };
  }
  return { use: named, known: named !== use };
}

/** Record one reported use under the names the agent's day has room for. */
export async function withDayNames<T extends NamedUse, R>(storage: Storage, use: T, record: (use: T) => Promise<R>): Promise<R> {
  const day = new Date().toISOString().slice(0, 10);
  const rowsToday = () => storage.queryUsageDaily({ ownerGhii: use.ownerGhii, agentGaii: use.agentGaii, from: day, to: day });
  const first = namesFor(use, await rowsToday());
  if (first.known) return record(first.use);
  const lock = await takeLock('usage-day-names', `${use.agentGaii} ${day}`, HOLD);
  // Many new names of one agent at the same moment: the ones that waited out the lock have no own row.
  if (!lock) return record({ ...asOther(use), provider: OTHER, organismId: undefined, workspaceId: undefined });
  try {
    return await record(namesFor(use, await rowsToday()).use);
  } finally {
    await lock.release();
  }
}
