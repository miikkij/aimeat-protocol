/**
 * @file src/services/ai/usage-record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Today's AI usage record for one owner: its shape, the read, and the one write that
 *   folds a call into it and appends the ledger event. Text completions, transcriptions and decisions
 *   share this record, so the daily budget covers all of them.
 *
 *   A PURE MOVE out of ai/completion.ts (max-file-lines), which re-exports every name, so no
 *   importer changed. The reasons each function is the way it is stayed with the functions.
 * @structure UsageRecord · todayKey · parseUsageRecord · getTodayUsage · OTHER_APPS · USAGE_NAME_LIMITS · recordAiUsage
 * @usage import { getTodayUsage, recordAiUsage, type UsageRecord } from './completion.js';
 * @version-history
 *   v1.8.1 — 2026-12-23 — A negative or non-finite cost, token count or audio length is counted as 0 with a
 *     warning, so no provider's figure lowers the day (security review portion 42).
 *   v1.8.0 — 2026-12-22 — The stored day is parsed (parseUsageRecord): one broken entry the account wrote
 *     made every later call fail to be recorded, after its provider was paid. A day that cannot be
 *     written is logged, and the ledger event is still written (security review portion 31).
 *   v1.7.0 — 2026-12-22 — The day is written on its version (updateRecord), so two processes lose no
 *     call (F-f10a2f89f9); it keeps a row for at most 200 app ids of at most 300 characters and sums the
 *     rest under `_other`, except an app with a cap of its own and an app the node identified
 *     (F-f3cebfaa19); an app id such as `__proto__` is one more row (F-0856a54d03; security review
 *     portion 31).
 *   v1.6.0 — 2026-12-05 — `region` and `labelRank` on a call: the ledger event records where the call was
 *     processed and the highest classification of the stored content it was given (privacy proof).
 *   v1.5.0 — 2026-11-07 — The write emits the `ai-usage` change, so the sign-in pill's bolt follows today's spend live.
 *   v1.4.1 — 2026-11-05 — Moved unchanged from src/services/ai-usage-record.ts to src/services/ai/usage-record.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.4.0 — 2026-11-02 — `verifiedApp` on a call: the ledger names an ecosystem app as who asked
 *     beside its owner who paid (aiAskerOf; secaudit2026nov02d round 13).
 *   v1.3.0 — 2026-10-03 — A call that names no app is filed under its endpoint (`source`) instead of
 *     `_unknown`, and `per_agent` splits each agent's spend by app or endpoint.
 *   v1.2.0 — 2026-09-28 — `priceRef` on a call: the ledger cites where a caller-priced cost came from
 *     (the model catalogue's snapshot, or the estimate), not the provider (System 2 plan, V4).
 *   v1.1.0 — 2026-09-20 — `per_agent` and the `agent` a call names, for the per-agent daily cap; the
 *     key scope may say 'agent'.
 *   v1.0.0 — 2026-09-20 — Extracted from ai/completion.ts, unchanged.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { recordUsageEvent } from '../usage-metering/metering.js';
import { recordAccountEvent } from '../account/events.js';
import { canonicalAiAppId, mergePerApp, savedAppQuota } from './app-id.js';
import { CAS_ATTEMPTS, updateRecord } from '../record-cas.js';
import { addAgentSpend, aiAskerOf } from './agent-keys.js';
import { emitChange } from '../event-bus.js';
import { aiContentRank } from '../classification/ai-use-rank.js';
import { nameMap } from '../../utils/name-map.js';

export interface UsageRecord {
  /** ISO date key (YYYY-MM-DD). */
  date: string;
  total_cost_usd: number;
  total_calls: number;
  total_tokens: number;
  /** Audio seconds transcribed today. Optional: records written before speech-to-text existed do not
   *  have it, and every reader treats a missing value as 0. */
  audio_seconds?: number;
  per_app: Record<string, { cost_usd: number; calls: number; tokens: number; audio_seconds?: number }>;
  /** Spend by the owner's agents, by bare agent name: what the per-agent daily cap is checked
   *  against (services/ai/agent-keys.ts). Absent on a day no agent spent. */
  per_agent?: Record<string, {
    cost_usd: number; calls: number; tokens: number;
    /** The same agent's spend split by app, or by endpoint for a call that named no app. */
    per_app?: Record<string, { cost_usd: number; calls: number; tokens: number }>;
  }>;
  updated_at: string;
}

export function todayKey(): string {
  return new Date().toISOString().slice(0, 10);
}

export const emptyUsage = (): UsageRecord => ({
  date: todayKey(), total_cost_usd: 0, total_calls: 0, total_tokens: 0,
  per_app: {}, updated_at: new Date().toISOString(),
});

const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);
const objectOf = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});

/** The spend entries of a stored map by name. One that is no entry is left out, and an amount that is
 *  no amount counts as 0. */
function spendRows(v: unknown): UsageRecord['per_app'] {
  const out: UsageRecord['per_app'] = nameMap();
  for (const [name, e] of Object.entries(objectOf(v))) {
    if (!e || typeof e !== 'object') continue;
    const s = e as Record<string, unknown>;
    out[name] = {
      cost_usd: amount(s.cost_usd), calls: amount(s.calls), tokens: amount(s.tokens),
      ...(s.audio_seconds !== undefined ? { audio_seconds: amount(s.audio_seconds) } : {}),
    };
  }
  return out;
}

/**
 * A stored day as a UsageRecord. The record is in the account's own memory, where the account writes
 * too, so it can hold anything; it is read here and never trusted to have its shape. A broken entry is
 * left out and a broken amount counts as nothing, so a call on the node's key is recorded whatever the
 * account wrote (security review portion 31).
 */
export function parseUsageRecord(v: unknown, day = todayKey()): UsageRecord {
  const o = objectOf(v);
  const perAgent: NonNullable<UsageRecord['per_agent']> = nameMap();
  const agents = objectOf(o.per_agent);
  for (const [name, spend] of Object.entries(spendRows(agents))) {
    const apps = (agents[name] as Record<string, unknown>).per_app;
    perAgent[name] = { cost_usd: spend.cost_usd, calls: spend.calls, tokens: spend.tokens, ...(apps !== undefined ? { per_app: spendRows(apps) } : {}) };
  }
  return {
    date: typeof o.date === 'string' ? o.date : day,
    total_cost_usd: amount(o.total_cost_usd), total_calls: amount(o.total_calls), total_tokens: amount(o.total_tokens),
    ...(o.audio_seconds !== undefined ? { audio_seconds: amount(o.audio_seconds) } : {}),
    per_app: spendRows(o.per_app),
    ...(Object.keys(perAgent).length ? { per_agent: perAgent } : {}),
    updated_at: typeof o.updated_at === 'string' ? o.updated_at : new Date().toISOString(),
  };
}

/** Read today's usage record for an owner (used by the daily_limit constraint + the usage route). */
export async function getTodayUsage(storage: Storage, gaii: string): Promise<UsageRecord> {
  return parseUsageRecord((await storage.getMemory(gaii, `ai-usage.${gaii}.${todayKey()}`))?.value);
}

// getUsageHistory and its UsageWindow / UsageHistory shapes live in ai-usage-history.ts since
// 2026-09-09 (a pure move, max-file-lines). The per-day records are still written below.

/** The name that holds the spend of the apps past USAGE_NAME_LIMITS. */
export const OTHER_APPS = '_other';

/**
 * The app ids one day's record keeps a row for, and the longest id that gets one. An app id is text the
 * caller writes, the record is read before every AI call of the account and kept for good, so without
 * a bound a caller that sends a new id each time makes every later call slower. 200 is above what one
 * account uses in a day, and 300 characters hold an owner name and the longest file name.
 */
export const USAGE_NAME_LIMITS = { names: 200, chars: 300 } as const;

/**
 * The name one call's spend is filed under in the day's record: `key`, or OTHER_APPS when the day is
 * full or the id is too long. Never folded: a name the day already has, the endpoint's own name, the
 * app the node identified, and an app the owner set a daily cap for, because the cap is checked against
 * that app's row. An app folded here has no cap of its own, so the daily budget is its limit, and the
 * totals count every call. `day` is the record's `per_app` with one name per app (mergePerApp).
 */
async function rowNameOf(
  storage: Storage, gaii: string, call: { appId?: string; verifiedApp?: string }, key: string, day: Record<string, unknown>,
): Promise<string> {
  if (!canonicalAiAppId(call.appId, gaii) || Object.hasOwn(day, key)) return key;
  if (key.length <= USAGE_NAME_LIMITS.chars && Object.keys(day).length < USAGE_NAME_LIMITS.names) return key;
  if (call.verifiedApp && canonicalAiAppId(call.verifiedApp, gaii) === key) return key;
  const settings = (await storage.getMemory(gaii, 'openrouter.settings'))?.value as { app_quotas?: Parameters<typeof savedAppQuota>[0] } | undefined;
  return savedAppQuota(settings?.app_quotas, call.appId!, gaii) !== undefined ? key : OTHER_APPS;
}

/**
 * Record what yesterday cost, once. Silent when there was no spend: "you spent nothing" is not news,
 * and a feed that says it every morning is a feed people stop reading.
 */
async function reportYesterdaysSpend(
  storage: Storage, gaii: string, config?: AimeatConfig,
): Promise<void> {
  const yesterday = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const rec = parseUsageRecord((await storage.getMemory(gaii, `ai-usage.${gaii}.${yesterday}`))?.value, yesterday);
  if (!(rec.total_cost_usd > 0)) return;
  await recordAccountEvent(storage, {
    ownerGhii: gaii,
    kind: 'ai_spend_daily',
    subject: yesterday,
    link: '/v1/profile?tab=usage',
    data: {
      day: yesterday,
      amount: `$${rec.total_cost_usd < 1 ? rec.total_cost_usd.toFixed(4) : rec.total_cost_usd.toFixed(2)}`,
      calls: String(rec.total_calls ?? 0),
    },
  }, config);
}

/**
 * Fold one call into today's usage record and persist it. Text completions and transcriptions share
 * ONE record, so the daily budget covers both and the spend charts show them together — an owner
 * whose budget is being eaten by voice messages sees it in the same place as everything else.
 *
 * IT WRITES TWO PLACES, AND THEY ARE NOT REDUNDANT. The per-day memory record is the LIVE budget
 * counter: it must be readable in one get before every completion, so it stays a single small key
 * and carries no model dimension. The ledger event is the REPORTING row: append-only, priced,
 * carrying model, provider and appId. Before this, only the first existed, which is why per-app
 * model reporting had no data behind it. Both are written here rather than at the two call sites,
 * so a third caller cannot arrive and write only one of them.
 */
const usageWrites = new WeakMap<Storage, Map<string, Promise<unknown>>>();

/**
 * The day's record, changed on its version. Another process that writes the same account without a
 * pause can win all of updateRecord's attempts, and a call given up on here is spend no budget counts,
 * so the write waits a few milliseconds and starts again, at most WRITE_ROUNDS times. Any other failure
 * is thrown at once.
 */
const WRITE_ROUNDS = 6;
async function writeDay(
  storage: Storage, gaii: string, day: string, add: (usage: UsageRecord) => Promise<UsageRecord>,
): Promise<UsageRecord> {
  for (let round = 1; ; round++) {
    let attempts = 0;
    try {
      return await updateRecord<UsageRecord>(
        storage, gaii, `ai-usage.${gaii}.${day}`, v => parseUsageRecord(v, day),
        (usage) => { attempts++; return add(usage); },
        { tag: 'ai', tags: ['ai', 'usage'] },
      );
    } catch (err) {
      if (attempts < CAS_ATTEMPTS || round >= WRITE_ROUNDS) throw err;
      await new Promise(r => setTimeout(r, 5 + Math.random() * 20 * round));
    }
  }
}

/** The figures one call adds to a day: each a finite number of 0 or more. */
const CALL_FIGURES = ['costUsd', 'tokens', 'audioSeconds', 'promptTokens', 'completionTokens'] as const;

/**
 * The call with every figure that cannot be an amount counted as 0. The figures come from providers'
 * answers: a negative one would lower the day's spend and open a full budget again, and one that is no
 * number would make every later sum of the day no number.
 */
function countable<T extends Partial<Record<typeof CALL_FIGURES[number], number>>>(gaii: string, call: T): T {
  const broken = CALL_FIGURES.filter(k => call[k] !== undefined && !(Number.isFinite(call[k]) && (call[k] as number) >= 0));
  if (!broken.length) return call;
  logger.warn('[ai] a call was recorded with a figure that is no amount; it is counted as 0', {
    gaii, figures: broken.map(k => `${k}=${String(call[k])}`).join(', '),
  });
  return { ...call, ...Object.fromEntries(broken.map(k => [k, 0])) };
}

/** Serialize the read/modify/write across overlapping voice stages on this node. */
export async function recordAiUsage(...args: Parameters<typeof appendAiUsage>): Promise<UsageRecord> {
  const [storage, gaii] = args;
  args[3] = countable(gaii, args[3]);
  // Read in the caller's own call chain, before the write waits for the one before it: the highest
  // classification of the stored content this chain gave to a model (classification/ai-use-rank.ts).
  if (args[3].labelRank === undefined) args[3] = { ...args[3], labelRank: aiContentRank() };
  let pending = usageWrites.get(storage);
  if (!pending) { pending = new Map(); usageWrites.set(storage, pending); }
  const previous = pending.get(gaii) ?? Promise.resolve();
  const next = previous.then(() => appendAiUsage(...args), () => appendAiUsage(...args));
  pending.set(gaii, next);
  try { return await next; } finally { if (pending.get(gaii) === next) pending.delete(gaii); }
}

async function appendAiUsage(
  // `before`, the record as the caller read it before the call, is not what is added to: the write reads
  // the stored one. Only when that write fails is the call counted on it, for the caller's figures.
  storage: Storage, gaii: string, before: UsageRecord,
  call: {
    costUsd: number; tokens: number; audioSeconds?: number; appId?: string;
    /** Ledger dimensions. Omitted only by a caller that genuinely has no model to name. */
    model?: string; provider?: string; promptTokens?: number; completionTokens?: number;
    source?: string;
    /** Which key paid. The ledger has carried this dimension since it was written; before the node
     *  had a key of its own there was only one possible answer, so it was hardcoded. */
    apiKeyScope?: 'agent' | 'own' | 'node';
    /** The bare name of the owner's agent that asked, when one did. Feeds `per_agent`. */
    agent?: string;
    /** The app the node identified (the plan's, never a body's app_id): an ecosystem app `eco:<app>`
     *  is named in the ledger as who asked. */
    verifiedApp?: string;
    /** What the ledger cites for `costUsd` when the caller priced it: a catalogue snapshot, `estimate`. */
    priceRef?: string;
    /** Where the call was processed (ai/internal/call-plan.ts callRegionOf). Omitted: the ledger says ''. */
    region?: string;
    /** The highest classification rank of the stored content the call was given; recordAiUsage fills it. */
    labelRank?: number | null;
  },
  /** The node's config, so the event window is the operator's number. Optional: the two callers
   *  have it, and a caller that does not gets the default rather than a compile error. */
  config?: AimeatConfig,
): Promise<UsageRecord> {
  // A call that names no app is filed under the endpoint it came through (`ai-image`, `ai-embed`,
  // `ai-complete`, `llm-proxy`), never under `_unknown`: a crew's picture made with its own agent
  // token sat in `_unknown` beside its text calls under `llm-proxy`, and the owner could not tell
  // who spent it (hosted check, 2026-10-03). `_unknown` is left only for a caller that names neither.
  const appKey = canonicalAiAppId(call.appId, gaii) || call.source || '_unknown';
  const day = todayKey();
  let row = appKey;
  let firstOfDay = false;
  const add = async (usage: UsageRecord): Promise<UsageRecord> => {
    // Folded on write, so a day that began under an older name continues as one app.
    const perApp = mergePerApp(usage.per_app, gaii);
    row = await rowNameOf(storage, gaii, call, appKey, perApp);
    firstOfDay = (usage.total_calls ?? 0) === 0;
    const existing = perApp[row] ?? { cost_usd: 0, calls: 0, tokens: 0 };
    perApp[row] = {
      cost_usd: existing.cost_usd + call.costUsd,
      calls: existing.calls + 1,
      tokens: existing.tokens + call.tokens,
      audio_seconds: (existing.audio_seconds ?? 0) + (call.audioSeconds ?? 0),
    };
    return {
      date: day,
      total_cost_usd: usage.total_cost_usd + call.costUsd,
      total_calls: usage.total_calls + 1,
      total_tokens: usage.total_tokens + call.tokens,
      audio_seconds: (usage.audio_seconds ?? 0) + (call.audioSeconds ?? 0),
      per_app: perApp,
      ...(usage.per_agent || call.agent ? { per_agent: addAgentSpend(usage.per_agent, call.agent, { ...call, app: row }) } : {}),
      updated_at: new Date().toISOString(),
    };
  };
  // Written on the version that was read (services/record-cas.ts): two processes on one database each
  // have a queue of their own, and a plain write of the one that read first removed the other's call.
  // The provider has been paid by now, so a day that cannot be written takes away neither the answer
  // nor the ledger event below: it is logged, and the call is counted in the figures handed back.
  const updated = await writeDay(storage, gaii, day, add).catch(async (err: unknown) => {
    logger.warn('[ai] the day\'s usage record was not written; today\'s budget does not count this call', { gaii, costUsd: call.costUsd, error: String(err) });
    const known = parseUsageRecord(before, day);
    const counted = await add(known).catch((again: unknown) => {
      logger.warn('[ai] the call is not in the figures handed back', { gaii, error: String(again) });
      return { ...known, date: day };
    });
    firstOfDay = false;
    return counted;
  });
  // The sign-in pill's bolt reads today's spend: tell the owner's open pages, through the live
  // stream, so it turns red when the budget runs out without anyone asking again.
  emitChange('ai-usage', gaii);
  // THE DAY BEFORE, told once. A row per completion would be the loudest thing on the account and
  // the least interesting; what a person wants told is what a day cost. No calls in the record this
  // write replaced means this is the first call of a new UTC day for them, so yesterday's record is
  // final and can be reported — one extra read per owner per active day, and no marker to keep in step.
  if (firstOfDay) {
    void reportYesterdaysSpend(storage, gaii, config).catch(err =>
      logger.warn('[ai] daily spend digest is best-effort', { gaii, error: String(err) }));
  }

  // The reporting half. Best-effort on purpose: the owner has already been served and the budget
  // counter above is already correct, so a ledger failure must not surface as a failed completion.
  // It is logged rather than swallowed, because an operator seeing this knows spend is happening
  // that their reports will not show.
  if (call.model) {
    try {
      await recordUsageEvent(storage, {
        // The ledger names who asked beside who paid: an agent's or an ecosystem app's call is paid by its owner.
        agentGaii: aiAskerOf(gaii, { ...(call.agent ? { agent: call.agent } : {}), ...(call.verifiedApp ? { app: call.verifiedApp } : {}) }),
        ownerGhii: gaii,
        model: call.model,
        provider: call.provider,
        promptTokens: call.promptTokens ?? 0,
        completionTokens: call.completionTokens ?? 0,
        // The provider's own figure when we have it. `costUsd` here is already either the exact
        // reported cost or this node's estimate, and priceUsd() prefers what it is given.
        providerCostUsd: call.costUsd,
        ...(call.priceRef ? { priceRef: call.priceRef } : {}),
        source: call.source ?? 'ai-complete',
        // The ledger's split is who is BILLED: the node's key, or the person's own money. An
        // agent's key is the person's own money, so it is 'own' here; the decision record and
        // today's `per_agent` are where the agent is named.
        apiKeyScope: call.apiKeyScope === 'node' ? 'node' : 'own',
        // The name of the day's row, so the reports sum by the same bounded names.
        appId: row === OTHER_APPS ? OTHER_APPS : canonicalAiAppId(call.appId, gaii) ?? '',
        surface: 'app',
        region: call.region ?? '',
        labelRank: call.labelRank ?? null,
      });
    } catch (err) {
      logger.warn('[ai] ledger event failed; the budget counter is still correct', {
        gaii, model: call.model, error: String(err),
      });
    }
  }

  return updated;
}
