/**
 * @file src/services/usage/metering.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Records one agent LLM call into the usage ledger (LEDGER / TARGET-016):
 *   prices it (llm-pricing), writes the append-only event (source of truth), increments
 *   the daily rollup (derived), and emits the `agent-usage` SSE domain so FLEET updates
 *   without polling. This is the single choke point every ingest path routes through, so
 *   cost locking + price_ref stamping happen in exactly one place.
 * @structure
 *   - recordUsageEvent(storage, input) -- price + persist + rollup + emit; returns the event
 *   - usageEventsStored()              -- answers when the events being stored now are stored
 *   - extractUsageFields(data)          -- pull ledger fields from a telemetry llm_call payload
 * @usage
 *   import { recordUsageEvent } from './metering.js';
 * @version-history
 *   v1.5.0 -- 2026-12-23 -- An agent's report cannot say that the node's key paid (it put its own numbers
 *     on the owner's bill), and its names and numbers have limits (reported-use.ts; security review
 *     portion 43, F-9a47317052).
 *   v1.5.0 -- 2026-12-23 -- A name an agent reports is cut to 200 characters (F-0499263bb0), and a call it
 *     reports on the node's key is no spend of the node in the daily rollup (F-a279cecaa2; security
 *     review portion 49). usageEventsStored lets the rollup wait for an event whose time is set (F-57fda0a96c).
 *   v1.5.0 -- 2026-12-23 -- A reported call without a cost is priced by the model catalogue before the
 *     old table, so the ledger holds one price per model. Stored events keep theirs (security review
 *     portion 38, coherence C4).
 *   v1.4.1 -- 2026-12-22 -- The daily row of a call an agent reports is not under the node's key
 *     (key-scope.ts); the event keeps what was reported (security review portion 31).
 *   v1.4.0 -- 2026-12-05 -- `region` and `labelRank` on the input and the event (privacy proof).
 *   v1.3.0 -- 2026-09-28 -- `priceRef` on the input: a caller that priced the cost itself (the model
 *     catalogue, System 2 V4) says where the number came from, and the event cites that.
 *   v1.0.0 -- 2026-07-10 -- Initial creation for LEDGER TARGET-016 substrate
 *   v1.2.0 -- 2026-08-01 -- Optional provenanceId on a usage event (TARGET-058): a spend can be
 *     joined to the content it produced. Optional, so no existing ingest path changes.
 *   v1.1.0 -- 2026-07-11 -- After recording, re-evaluate the owner's budget (TARGET-017 alerts)
 */

import { randomUUID } from 'node:crypto';
import type { Storage, AgentUsageEvent } from '../../storage/interface.js';
import { priceUsd } from '../llm-pricing.js';
import { cataloguedTextPrice } from '../ai/catalog/price.js';
import { emitChange } from '../event-bus.js';
import { evaluateBudgetAlerts } from '../ledger/budget-alerts.js';
import { dailyKeyScope, TELEMETRY_SOURCE } from './key-scope.js';
import { reportedCost, reportedText, reportedTokens, withDayNames } from './reported-use.js';
import { logger } from '../../utils/logger.js';
import { ErasureHolds } from '../erasure/holds.js';

export interface UsageEventInput {
  /** Who consumed — full GAII (or GHII for owner-direct calls). */
  agentGaii: string;
  /** Whose account pays. */
  ownerGhii: string;
  model: string;
  /** anthropic | openai | openrouter | local | ... (defaults to 'unknown'). */
  provider?: string;
  promptTokens?: number;
  completionTokens?: number;
  /** Authoritative provider-reported cost (e.g. OpenRouter usage.cost); wins over the table. */
  providerCostUsd?: number | null;
  /**
   * Where `providerCostUsd` came from, when the caller priced it itself (the model catalogue's
   * snapshot, `catalog@<time>`, or `estimate`). Without it a given cost is cited as the provider's.
   */
  priceRef?: string;
  runId?: string;
  /** Ingest source label: crewaimeat | ai-complete | ... */
  source: string;
  /** self-host (own key) vs hosted (node key) — defaults to 'own'. */
  apiKeyScope?: 'own' | 'node';
  organismId?: string;
  workspaceId?: string;
  capabilityId?: string;
  /** The GHII that invoked a capability (consumer) — TARGET-018 double-entry. */
  consumerGhii?: string;
  /** The AI provenance record this call produced (TARGET-058), so a spend can be joined to what it
   *  made. Optional — every existing caller keeps working without it. */
  provenanceId?: string;
  /** Which app spent this, as `owner/filename`. Empty for an agent's own call. */
  appId?: string;
  /** Which door the spend came through: 'app', 'mcp', 'schedule', ''. Matches UsageCall.surface. */
  surface?: string;
  /** Where the call was processed, when the node made it and knows (AgentUsageEvent.region). */
  region?: string;
  /** The highest classification rank of the stored content the call was given (AgentUsageEvent.labelRank). */
  labelRank?: number | null;
  /** Override the record timestamp (defaults to now). */
  ts?: string;
}

/** The events being stored now. Their time is set before the insert, so the rollup waits for them. */
// process-local: each process waits for its own inserts; the rollup leaves other processes time.
const storing = new ErasureHolds();

/** Answers when the events being stored at this moment are stored or have failed. */
export function usageEventsStored(): Promise<void> {
  return storing.currentWritesSettled();
}

function nonNegInt(v: unknown): number {
  return typeof v === 'number' && isFinite(v) && v >= 0 ? Math.floor(v) : 0;
}

/**
 * Record one LLM call. Appends the immutable event first (billing source of truth); if that
 * succeeds, increments the daily rollup (rebuildable from raw, so a rollup failure is logged
 * but non-fatal). Throws if the raw append fails, so the ingest caller can decide how to
 * surface it. Emits `agent-usage` scoped to the owner on success.
 */
export async function recordUsageEvent(storage: Storage, input: UsageEventInput): Promise<AgentUsageEvent> {
  const ts = input.ts ?? new Date().toISOString();
  const provider = input.provider && input.provider.trim() ? input.provider.trim() : 'unknown';
  const promptTokens = nonNegInt(input.promptTokens);
  const completionTokens = nonNegInt(input.completionTokens);

  // Without a reported cost, the catalogue's price comes first, as for a call the node makes itself
  // (ai/catalog/price.ts callCost). With no price anywhere the cost stays null, never a guess.
  const reported = typeof input.providerCostUsd === 'number' && isFinite(input.providerCostUsd) && input.providerCostUsd >= 0;
  const catalogued = reported || provider === 'local' ? null : cataloguedTextPrice(provider, input.model, promptTokens, completionTokens);
  const { costUsd, priceRef } = catalogued ?? priceUsd({
    model: input.model,
    provider,
    promptTokens,
    completionTokens,
    providerCostUsd: input.providerCostUsd,
  });

  const event: AgentUsageEvent = {
    id: randomUUID(),
    ts,
    agentGaii: input.agentGaii,
    ownerGhii: input.ownerGhii,
    runId: input.runId,
    model: input.model,
    provider,
    promptTokens,
    completionTokens,
    costUsd,
    priceRef: input.priceRef && typeof input.providerCostUsd === 'number' ? input.priceRef : priceRef,
    source: input.source,
    apiKeyScope: input.apiKeyScope ?? 'own',
    organismId: input.organismId,
    workspaceId: input.workspaceId,
    capabilityId: input.capabilityId,
    consumerGhii: input.consumerGhii,
    provenanceId: input.provenanceId,
    appId: input.appId ?? '',
    surface: input.surface ?? '',
    region: input.region ?? '',
    labelRank: input.labelRank ?? null,
  };

  // 1. Source of truth — must persist (billing audit, TARGET-019). Let failures propagate.
  await storing.track(storage.appendUsageEvent(event));

  // 2. Derived rollup — rebuildable from raw, so a failure here is logged, not thrown.
  try {
    await storage.incrementUsageDaily({
      date: ts.slice(0, 10), // UTC date (ts is an ISO string)
      agentGaii: event.agentGaii,
      ownerGhii: event.ownerGhii,
      // A reported call is not counted as a call on the node's key (key-scope.ts).
      apiKeyScope: dailyKeyScope(event),
      model: event.model,
      provider: event.provider,
      organismId: event.organismId ?? '',
      workspaceId: event.workspaceId ?? '',
      promptTokens: event.promptTokens,
      completionTokens: event.completionTokens,
      costUsd: costUsd ?? 0,
      calls: 1,
      unpricedCalls: costUsd === null ? 1 : 0,
    });
  } catch (err) {
    logger.warn('usage-metering: daily rollup failed (rebuildable from raw)', {
      id: event.id, error: String(err),
    });
  }

  emitChange('agent-usage', event.ownerGhii);

  // 3. Budget watch (TARGET-017): re-evaluate the owner's day against their budget and fire a
  //    threshold alert if newly crossed. This is the metering choke point, so budget detection
  //    reacts to spend in real time. Best-effort — a failure here never affects the recorded event.
  try {
    await evaluateBudgetAlerts(storage, event.ownerGhii);
  } catch (err) {
    logger.warn('usage-metering: budget alert eval failed', { id: event.id, error: String(err) });
  }

  return event;
}

/**
 * Pull ledger fields out of a telemetry `llm_call` payload. Tolerant of field-name
 * variants agents already send (prompt_tokens/tokens_in, completion_tokens/tokens_out).
 * Returns null when there isn't enough to record a usage event (no model) — the caller
 * then only bumps the legacy activity counters, preserving backward compatibility.
 */
export function extractUsageFields(data: Record<string, unknown>): {
  model: string;
  provider?: string;
  promptTokens: number;
  completionTokens: number;
  providerCostUsd?: number | null;
  runId?: string;
  apiKeyScope?: 'own' | 'node';
  organismId?: string;
  workspaceId?: string;
  capabilityId?: string;
  consumerGhii?: string;
  provenanceId?: string;
  appId?: string;
} | null {
  // The lengths and the ceilings of a claim: reported-use.ts.
  const str = reportedText;
  const model = str(data.model);
  if (!model) return null;

  const promptTokens = reportedTokens(data.prompt_tokens) || reportedTokens(data.tokens_in);
  const completionTokens = reportedTokens(data.completion_tokens) || reportedTokens(data.tokens_out);
  const providerCostUsd = reportedCost(data.cost_usd ?? data.cost);

  const scope = str(data.api_key_scope);
  const apiKeyScope = scope === 'node' || scope === 'own' ? scope : undefined;

  return {
    model,
    provider: str(data.provider),
    promptTokens,
    completionTokens,
    providerCostUsd,
    runId: str(data.run_id),
    apiKeyScope,
    organismId: str(data.organism_id),
    workspaceId: str(data.workspace_id),
    capabilityId: str(data.capability_id),
    consumerGhii: str(data.consumer_ghii),
    // An agent reporting its own call may say which provenance record it produced (TARGET-058).
    // This is a CLAIM by the agent, stored on the agent's own row — it grants nothing: resolving
    // that id still goes through the authorized /v1/provenance/:id, which checks ownership itself.
    provenanceId: str(data.provenance_id),
    // Which app this call was made FOR. Same class of field as organism_id and capability_id above:
    // a CLAIM by the reporting agent, stored on its own row, granting nothing. It is what makes an
    // agent's work on behalf of an app show up in the per-app view instead of vanishing into
    // "unattributed" — the app is what the spend was for, whichever door reported it.
    appId: str(data.app_id),
  };
}

/**
 * Turn one telemetry event into a priced usage event, when it carries what pricing needs.
 *
 * An `llm_call` with a model becomes an append-only ledger row; a bare one only bumps the activity
 * counters its caller already wrote. A ledger failure never fails the telemetry report — the
 * client's own buffer and retry is the durability guarantee, and refusing the report would cost the
 * counters too.
 *
 * REST and MCP did this, written out twice. The ledger is what an owner is billed from, so two copies
 * of "does this count" is two answers to what something cost.
 *
 * WHOSE KEY. `api_key_scope: node` says the node's own key paid for the call, which puts it on the
 * month's bill (services/ledger/billing.ts). The node writes that itself for every call it makes
 * (services/ai/usage-record.ts), so an agent's report of it is a claim about somebody else's money: the
 * use is recorded as the owner's own key, visible in the totals and apart from the bill. An account
 * holder who reports in person decides about their own bill, and their `node` stays.
 */
export async function recordTelemetryUsage(
    storage: Storage,
    ctx: { agentGaii: string; ownerGhii: string; taskId?: string; ownerInPerson: boolean },
    type: string,
    data: Record<string, unknown> | undefined,
): Promise<void> {
    if (type !== 'llm_call') return;
    const fields = extractUsageFields(data ?? {});
    if (!fields) return;
    try {
        await withDayNames(storage, {
            ...fields,
            apiKeyScope: ctx.ownerInPerson ? fields.apiKeyScope : 'own',
            agentGaii: ctx.agentGaii,
            ownerGhii: ctx.ownerGhii,
            runId: fields.runId ?? ctx.taskId,
            source: TELEMETRY_SOURCE,
        }, (use) => recordUsageEvent(storage, use));
    } catch (err) {
        logger.warn('ledger: usage event write failed (telemetry accepted)', {
            agentGaii: ctx.agentGaii, error: String(err),
        });
    }
}
