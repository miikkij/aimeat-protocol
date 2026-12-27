/**
 * @file route-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Trying a planned call's candidates in order (docs/internal/llmproviderintegrations/
 *   11, sections 7, 8 and 10). The caller hands in one attempt as a function; this decides whether a
 *   failure moves to the next candidate, keeps each capability's health, and reports the route: who
 *   chose, who answered, and every attempt with its cost.
 *
 *   WHAT MOVES ON: a timeout, a rate limit, a server error, an unavailable provider and a refused key,
 *   as far as the owner's `fallbackOn` lists them. WHAT NEVER DOES: a bad request (the next provider
 *   refuses the same request), a content refusal (looking for a provider that accepts refused
 *   content would be a way round the refusal), a cancel by the caller, and a stream that has already
 *   sent its first byte (the proxy and the voice stream decide that themselves: they call this only
 *   before the first byte).
 *   ONE RETRY ON THE SAME PROVIDER: a key with no credit left. OpenRouter answers 402 when the key's
 *   balance is spent. For a key the owner or the agent brought (never the node's, whose allowance
 *   prepareAiCall decides before the call), a text call that named no model is tried once more on
 *   the free router, marked `degradedToFree`, so the answer says which model answered. Ruled by
 *   Jouni on 2026-10-02: an own key uses the node's default model, and a free model only when the
 *   key has no money left.
 * @structure
 *   AttemptRecord · AiRoute · classifyFailure · neverReached · noCreditRetry · runRoute · routeOf
 * @version-history
 *   2026-12-22 — `mayTryNext`: a call whose account was erased meanwhile is not sent to another provider
 *     (security review portion 31).
 *   2026-12-22 — A failure on a provider of the node says whether the account chose the model or the key
 *     (ai/internal/health.ts recordNodeFailure; security review portion 31, F-32b2bf8374).
 *   v1.5.0 — 2026-12-22 — A 402 on the node's key marks it spent only when OpenRouter says nothing is
 *     left, and never for a provider with an environment key (F-8ecd957445); a failed attempt's cost
 *     may be this node's estimate, marked so (F-67763425b8). Security review portion 31.
 *   v1.4.0 — 2026-10-31 — An OpenRouter attempt records its region, and the region it was meant for
 *     when it went elsewhere; answeredBy carries both (ai/openrouter-region.ts).
 *   v1.3.0 — 2026-10-29 — A key at its spending limit (OpenRouter's 403 in key-limit words) is a
 *     spent key like a 402: not an `auth` failure, and retried on the free router like one. A spent
 *     node key is marked (ai/node-key-balance.ts), so the next call is refused before it is made.
 *   v1.2.0 — 2026-10-08 — CONTENT_REFUSAL lives in ./errors.ts, so the failure class and the caller's
 *     answer split a 403 the same way; the class reads the provider's reason when the transport
 *     carried one (aiprov plan, A1).
 *   v1.1.0 — 2026-10-02 — `noCreditModel` on the context: a 402 from a provider on the owner's or the
 *     agent's key is retried once on that model, on the same provider, before any fallback.
 *   v1.0.0 — 2026-09-28 — Initial (V3 of the System 2 plan).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { healthKey, recordFailure, recordNodeFailure, recordNodeSuccess, recordSuccess, type FailureClass } from './health.js';
import { persistHealth } from '../provider-store.js';
import type { AiCandidate, ChosenBy } from './route-plan.js';
import type { RoutingRules } from '../routing.js';
import type { AiCapability } from '../../ai-record/types.js';
import { CONTENT_REFUSAL, isNoCreditFailure } from '../../ai-record/errors.js';
import { markNodeKeySpent, noteNodeKeyRefused } from '../node-key-balance.js';
import type { OpenRouterRegion } from '../openrouter-region.js';

export interface AttemptRecord {
  provider: string;
  model: string;
  /** OpenRouter only: where the attempt was processed, and the region it was meant for when that differs. */
  region?: OpenRouterRegion;
  regionWanted?: OpenRouterRegion;
  ok?: true;
  error?: FailureClass;
  costUsd: number;
}

/** What every answer and usage record says about how it was reached (plan 11, section 10). */
export interface AiRoute {
  capability: AiCapability;
  chosenBy: ChosenBy;
  answeredBy: { provider: string; model: string; region?: OpenRouterRegion; regionWanted?: OpenRouterRegion } | null;
  attempts: AttemptRecord[];
  fellBack: boolean;
}

/**
 * What one failure was, as the rules name it. The same split the caller's answer makes
 * (./errors.ts providerStatusError): a 4xx in moderation words is `content` (422 CONTENT_REFUSED,
 * never moved past), 401 and any other 403 are `auth` (424 INVALID_API_KEY, the capability is
 * skipped until the owner tests the key). The words are read from the provider's reason, which every
 * transport carries in the error's message since 2026-10-08.
 */
export function classifyFailure(e: unknown, callerSignal?: AbortSignal): FailureClass {
  if (callerSignal?.aborted) return 'cancelled';
  const err = e as { status?: unknown; name?: unknown; message?: unknown; empty?: unknown; code?: unknown; cause?: { code?: unknown }; providerMessage?: unknown };
  const message = typeof err?.providerMessage === 'string' && err.providerMessage
    ? err.providerMessage : typeof err?.message === 'string' ? err.message : String(e);
  if (err?.name === 'TimeoutError' || /timed? ?out|aborted due to timeout/i.test(message)) return 'timeout';
  if (err?.empty) return 'empty';
  const status = typeof err?.status === 'number' ? err.status : undefined;
  if (status === 429) return 'rate_limit';
  if (status !== undefined && status >= 400 && status < 500 && CONTENT_REFUSAL.test(message)) return 'content';
  // A key at its spending limit is spent, as a 402 is, not refused: its capability is not skipped.
  if (isNoCreditFailure(e)) return 'bad_request';
  if (status === 401 || status === 403) return 'auth';
  if (status === 503 || status === 529) return 'unavailable';
  if (status !== undefined && status >= 500) return 'server_error';
  if (status !== undefined && status >= 400) return 'bad_request';
  const code = String(err?.code ?? err?.cause?.code ?? '');
  if (/ECONNREFUSED|ENOTFOUND|ECONNRESET|EHOSTUNREACH|ETIMEDOUT/.test(code) || /fetch failed|socket hang up/i.test(message)) return 'unavailable';
  return 'other';
}

/** A failure to connect: the request never reached the provider, so nothing can have been billed, and
 *  neither the model nor the key it carried is why it failed. */
export function neverReached(e: unknown): boolean {
  for (let at = e as { code?: unknown; name?: unknown; cause?: unknown } | undefined, i = 0; at && i < 5; at = at.cause as typeof at, i++) {
    if (/^(ECONN|ENOTFOUND|EHOST|ENETUNREACH|EAI_|ETIMEDOUT|UND_ERR_CONNECT)/.test(String(at.code ?? '')) || at.name === 'ConnectTimeoutError') return true;
  }
  return false;
}

export interface RunContext {
  storage: Storage;
  gaii: string;
  capability: AiCapability;
  candidates: AiCandidate[];
  chosenBy: ChosenBy;
  allowFallback: boolean;
  rules: RoutingRules;
  signal?: AbortSignal;
  /** With it, a refusal of the node's key for money is checked against the key's balance (noteNodeKeyRefused). */
  config?: AimeatConfig;
  /**
   * The model a candidate on the owner's or the agent's key is retried on when the provider answers
   * 402 (the key has no credit left): the node's free router, when the call named no model and the
   * owner's policy allows it (prepareAiCall decides and sets it). Absent means no such retry.
   */
  noCreditModel?: string;
  /** Asked after a failure, before another attempt is made. No (the account was erased meanwhile,
   *  call-run.ts) ends the route with that failure. */
  mayTryNext?: () => Promise<boolean>;
}

/**
 * The candidate that answers a spent key, or null: the same provider on the free router. Only a key
 * the owner or the agent brought (the node's allowance is decided before the call), only OpenRouter
 * (the free router is its), and only when the failed attempt was not already on that model.
 */
export function noCreditRetry(ctx: Pick<RunContext, 'noCreditModel'>, c: AiCandidate, e: unknown): AiCandidate | null {
  if (!isNoCreditFailure(e) || !ctx.noCreditModel) return null;
  if (c.keyScope === 'node' || c.provider.type !== 'openrouter' || c.model === ctx.noCreditModel) return null;
  return { ...c, model: ctx.noCreditModel, degradedToFree: true, policyChoseModel: false };
}

export interface RunOutcome<T> {
  result: T;
  candidate: AiCandidate;
  route: AiRoute;
  /** The attempts that failed before the answer, for the usage record. */
  failed: Array<{ candidate: AiCandidate; error: FailureClass; costUsd: number; estimated?: boolean }>;
}

/** The capability's new health, written to the owner's record only when the status changed. */
function noteHealth(ctx: RunContext, c: AiCandidate, outcome: { ok: true } | { error: FailureClass; message: string; reached: boolean }): void {
  // A provider of the node is shared by every account: what this account chose itself (a model it
  // named, its agent's own key) counts as that (ai/internal/health.ts). An address nobody answered at does not
  // depend on the model or the key, so it counts for everybody.
  if (c.provider.source !== 'owner') {
    if ('ok' in outcome) return recordNodeSuccess(ctx.gaii, c.provider.id, ctx.capability);
    const ownChoice = !outcome.reached ? null : c.keyScope === 'agent' ? 'key' : c.accountModel ? 'model' : null;
    return recordNodeFailure(ctx.gaii, c.provider.id, ctx.capability, outcome.error, ownChoice);
  }
  const key = healthKey(ctx.gaii, c.provider.id, ctx.capability);
  const at = new Date().toISOString();
  const changed = 'ok' in outcome ? recordSuccess(key) : recordFailure(key, outcome.error);
  if (!changed) return;
  void persistHealth(ctx.storage, ctx.gaii, c.provider.id, ctx.capability, 'ok' in outcome
    ? { status: changed, lastOkAt: at }
    : { status: changed, lastError: { code: outcome.error, at, message: outcome.message.slice(0, 300) } });
}

export function routeOf(ctx: Pick<RunContext, 'capability' | 'chosenBy'>, attempts: AttemptRecord[]): AiRoute {
  const ok = attempts.find(a => a.ok);
  return {
    capability: ctx.capability, chosenBy: ctx.chosenBy,
    answeredBy: ok ? { provider: ok.provider, model: ok.model, ...regionFields(ok) } : null,
    attempts, fellBack: attempts.length > 1,
  };
}

/** The region fields of an attempt: where it ran, and what was wanted only when that was elsewhere. */
function regionFields(a: { region?: OpenRouterRegion; regionWanted?: OpenRouterRegion }): Pick<AttemptRecord, 'region' | 'regionWanted'> {
  if (!a.region) return {};
  return { region: a.region, ...(a.regionWanted && a.regionWanted !== a.region ? { regionWanted: a.regionWanted } : {}) };
}

/** One attempt as the route records it. */
function attemptOf(c: AiCandidate, outcome: { ok: true } | { error: FailureClass }, costUsd: number): AttemptRecord {
  return {
    provider: c.provider.id, model: c.model,
    ...(c.region ? regionFields({ region: c.region.used, regionWanted: c.region.wanted }) : {}),
    ...outcome, costUsd,
  };
}

/**
 * Run the attempt against each candidate until one answers or the rules stop. On the final failure
 * the last error is thrown with `route` and `failed` on it, so the caller can record the attempts
 * and say what happened.
 */
export async function runRoute<T>(
  ctx: RunContext,
  attempt: (c: AiCandidate) => Promise<T>,
  /** What a failed attempt cost: the charge the provider reported, or this node's estimate, marked so. */
  failedCost: (e: unknown, c: AiCandidate, cls: FailureClass) => number | { costUsd: number; estimated?: boolean } = () => 0,
): Promise<RunOutcome<T>> {
  const attempts: AttemptRecord[] = [];
  const failed: RunOutcome<T>['failed'] = [];
  const list = ctx.allowFallback ? ctx.candidates.slice(0, ctx.rules.maxAttempts) : ctx.candidates.slice(0, 1);
  for (let i = 0; i < list.length; i++) {
    const c = list[i];
    try {
      const result = await attempt(c);
      noteHealth(ctx, c, { ok: true });
      attempts.push(attemptOf(c, { ok: true }, 0));
      return { result, candidate: c, route: routeOf(ctx, attempts), failed };
    } catch (e) {
      const cls = classifyFailure(e, ctx.signal);
      const cost = failedCost(e, c, cls);
      const { costUsd, estimated } = typeof cost === 'number' ? { costUsd: cost, estimated: false } : cost;
      noteHealth(ctx, c, { error: cls, message: e instanceof Error ? e.message : String(e), reached: !neverReached(e) });
      attempts.push(attemptOf(c, { error: cls }, costUsd));
      failed.push({ candidate: c, error: cls, costUsd, ...(estimated ? { estimated } : {}) });
      // The node's own key at its limit: from now on the planner refuses before calling, with the
      // person's notice, until the limit is raised (ai/node-key-balance.ts). OpenRouter is asked what
      // the key has left first: a request larger than what is left is refused the same way, and says
      // nothing about the next one. A provider the operator pays with a key of its own
      // (`auth.type` env) says nothing about the OpenRouter key.
      if (c.keyScope === 'node' && c.provider.auth.type !== 'env' && isNoCreditFailure(e)) {
        if (ctx.config) await noteNodeKeyRefused(ctx.config, e instanceof Error ? e.message : String(e));
        else markNodeKeySpent();
      }
      // A spent key is tried once more on the free router before anything else moves: the same
      // provider, so the owner's fallback rules are not the question.
      const retry = noCreditRetry(ctx, c, e);
      const next = list[i + 1];
      const another = retry ?? (next && ctx.rules.fallbackOn.includes(cls) ? next : null);
      const stop = !another || (ctx.mayTryNext !== undefined && !(await ctx.mayTryNext()));
      if (retry && !stop) {
        list.splice(i + 1, 0, retry);
        logger.warn(`[ai] ${c.provider.id} answered 402 on the ${c.keyScope} key for ${ctx.capability}; trying ${retry.model}`, { owner: ctx.gaii });
        continue;
      }
      if (stop) {
        throw Object.assign(e instanceof Error ? e : new Error(String(e)), { route: routeOf(ctx, attempts), failed });
      }
      logger.warn(`[ai] ${c.provider.id} failed (${cls}) for ${ctx.capability}; trying ${next.provider.id}`, { owner: ctx.gaii });
    }
  }
  // Unreachable: the loop returns or throws on its last candidate. An empty list is prepareAiCall's refusal.
  throw new Error('No candidate to try.');
}
