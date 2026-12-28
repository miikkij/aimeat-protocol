/**
 * @file src/services/ai/transcription.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Speech-to-text for a single owner. It runs the node's one gate: prepareAiCall
 *   (provider allowlist, app allowlist, model, key, daily budget), the gateway
 *   (services/ai/gateway.ts), settleAiCall (usage, allowance, provenance). One call is one
 *   transcription; the caller supplies bytes and gets text plus what it actually cost.
 * @structure
 *   - transcribeForOwner(storage, config, gaii, opts) — runs one transcription
 *   - STT_UNSET_MESSAGE — the one place the "no model chosen" wording lives
 * @usage
 *   import { transcribeForOwner } from './transcription.js';
 *   const r = await transcribeForOwner(storage, config, gaii, { audio, appId: 'inbox' });
 * @version-history
 *   2026-12-28 — `models`: the models the recording may go to (security review portion 89).
 *   2026-12-25 — Imports assertAudioSize from ai/audio-size.ts, where it moved; call-files.ts closed an
 *     import cycle.
 *   2026-12-23 — A transcription on a paid key whose length nobody measured, or whose model has no price
 *     by the second, is priced by its tokens or at what the call held (security review portion 38,
 *     F-aac3d756a9).
 *   2026-12-22 — The size limit is assertAudioSize (ai-inputs/call-files.ts), which a caller also asks before it
 *     loads a stored recording (security review portion 31, F-6e0370d5a2).
 *   2026-12-22 — The call's money is held while it runs, priced by the recording's length (ai/call-run.ts;
 *     security review portion 31, F-6857f5f329).
 *   2026-11-05 — Moved unchanged from src/services/ai-transcription.ts to src/services/ai/transcription.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-11-04 — The AI call limit is counted in the node's storage (requireAiCallTurnOnNode; codebase analysis 2026-11-03, HA stage 2).
 *   v2.8.0 -- 2026-10-08 -- The record states text with method `transcribed`, so its label says a model transcribed it.
 *   v2.7.0 -- 2026-10-08 -- A provider failure goes through providerFailureOf (services/ai-record/errors.ts):
 *     a permanent 4xx is 422 PROVIDER_REJECTED with the provider's reason (aiprov plan, A1). The
 *     result's `seconds` is null when the provider did not measure the audio, and a verbose call
 *     returns the provider's timed `segments` (A13).
 *   v2.6.0 -- 2026-10-07 -- A provider's key refusal is 424 INVALID_API_KEY, not 401 (PROVIDER_KEY_REFUSED_STATUS).
 *   v2.5.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *   v2.4.0 — 2026-10-05 — `caller` is required: every call says who asks (secaudit 2026-10, AI-3).
 *   v2.3.0 — 2026-10-02 — Takes `lang`, so a refusal's sentence is in the person's language.
 *   v2.2.0 — 2026-09-28 — Takes `role`, the AI role the call runs as (services/ai/roles.ts).
 *   v2.1.0 — 2026-09-28 — Takes caller and verifiedApp for the owner's model policy (V2).
 *   v2.1.0 — 2026-09-28 — Providers (System 2 plan, V3): the owner's candidates are tried by their
 *     rules, a call may name a `provider`, the provider's own transcription language comes after the
 *     call's, the attempts that failed before a fallback are usage rows, and the result has `route`.
 *   v2.0.0 — 2026-09-28 — Through the shared gate (System 2 plan, V1): prepareAiCall with op
 *     'transcribe', the gateway's transcribeAudio(), settleAiCall. An agent's own key and the
 *     node's key can pay (the node's only when the operator named a node default transcription
 *     model), the node's allowance is drawn down, and a transcript gets a provenance record whose
 *     content hash is the SHA-256 of its text. Refusals, their order and their wording are unchanged.
 *   v1.x — 2026-09-19 — The allowlist and cap checks take the owner, so they match an app under any
 *     of its names (services/ai-app-id.ts).
 *   v1.x — 2026-08-16 — The speech model and the language hint fall back to the node's defaults
 *     before refusing. NO_STT_MODEL stays as the last answer rather than becoming a chat model:
 *     handing audio to a text model turns a clear local refusal into an opaque provider error.
 *     What changes is that a brand-new account on a configured node can use the microphone at all,
 *     where before it had to find a settings page first.
 *   v1.0.0 — 2026-08-01 — Initial version. Multipart transport (services/ai/openrouter.ts transcribe),
 *     shared gate from ai/completion.ts, cost taken from the provider's reported usage.cost because
 *     for audio models it is the only trustworthy price signal.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AiProvenanceRecordRow } from '../../storage/interface.js';
import type { TranscriptionAudio } from './openrouter.js';
import { AiCompletionError, prepareAiCall } from './completion.js';
import { runHeldCall } from './call-run.js';
import { audioSecondsOf } from './internal/call-estimate.js';
import { assertAudioSize } from './audio-size.js';
import { transcribeAudio } from './gateway.js';
import type { AiRoute } from './internal/route-run.js';
import { providerFailureOf } from '../ai-record/errors.js';
import type { ModelsOfCall } from '../ai-record/models-of-call.js';
import { logger } from '../../utils/logger.js';
import { resolveSttLanguage } from './model-defaults.js';
import type { CallerClass } from './policy.js';
import type { RequestLanguage } from './ai-fix-words.js';
import { requireAiCallTurnOnNode, type AiCallLimitMark } from '../account/limits.js';

/** Shown when the owner has no `sttModel`. Lives in services/ai/internal/unset-model.ts since the gate refuses
 *  it; re-exported so the route, the message route and the UI copy point at the same instruction. */
export { STT_UNSET_MESSAGE } from './internal/unset-model.js';

export interface TranscribeForOwnerOptions {
  audio: TranscriptionAudio;
  /** Model override. Without it the owner's configured `sttModel` is used. */
  model?: string;
  /** ISO-639-1 hint. Without it the owner's `sttLanguage`, and without that, auto-detect. */
  language?: string;
  /** Ask for segment timestamps (verbose_json). */
  verbose?: boolean;
  /** App/source attribution — enables the per-app allowlist and quota, and labels the spend. */
  appId?: string;
  temperature?: number;
  signal?: AbortSignal;
  /** The owner's agent that asked, by bare name: its own key pays first and its cap applies. The
   *  caller derives it from the principal (aiPayerOf), never from a request body. */
  agent?: string;
  /** Whose call this is and the app its grant names, for the owner's model policy. */
  caller: CallerClass;
  verifiedApp?: string;
  /** The request's word on the person's language, for a refusal's sentence. */
  lang?: RequestLanguage;
  /** A provider the call names (an id or a type), and the call's word on fallback. */
  provider?: string;
  fallback?: boolean;
  /** The AI role the call runs as (services/ai/roles.ts). A named model or provider wins over it. */
  role?: string;
  /** 'exempt' for node-internal work; absent, the call counts against the account's AI call limit
   *  (services/account/limits.ts). */
  limit?: AiCallLimitMark;
  /** The models the stored recording may go to (PrepareAiCallOptions.models). */
  models?: ModelsOfCall;
}

export interface TranscribeForOwnerResult {
  text: string;
  model: string;
  language?: string;
  /** Audio duration as the provider measured it; null when it did not report one (it was 0 until
   *  2026-10-08, which read as an empty recording). */
  seconds: number | null;
  /** Timed segments, when the call asked for verbose and the provider gave them. */
  segments?: Array<{ start: number; end: number; text: string }>;
  usage: { totalTokens: number; costUsd: number; costExact: boolean };
  budget: { dailyBudgetUsd: number; spentTodayUsd: number; remainingUsd: number };
  /** The provenance record minted for this transcript (content hash = SHA-256 of the text). Absent
   *  when provenance is off, minting failed, or the transcript is empty. */
  provenance?: AiProvenanceRecordRow;
  /** Which pocket paid: the agent's key, the owner's own, or the node's allowance. */
  keySource: 'agent' | 'own' | 'node';
  /** Who chose the provider, who answered, and every attempt (services/ai/internal/route-run.ts). */
  route: AiRoute;
}

/**
 * Transcribe audio on behalf of an owner.
 *
 * Two deliberate differences from completeForOwner:
 *
 * 1. **No model fallback.** An unset `sttModel` is an error, not a reason to reach for the default
 *    model — that default is a text model, and sending it audio produces an opaque provider error
 *    instead of an instruction the owner can act on.
 * 2. **No price from an audio number of unknown unit.** Audio pricing in OpenRouter's catalogue is
 *    per-minute on one provider and per-hour on another with nothing distinguishing them, so it is
 *    never read as a rate. When neither the provider nor the catalogue has a price, a call on a key
 *    somebody pays for is recorded at the amount it held, with costExact:false; on a provider that
 *    needs no key it is 0. Recorded at 0 on a paid key, recordings passed every limit.
 */
export async function transcribeForOwner(
  storage: Storage,
  config: AimeatConfig,
  gaii: string,
  opts: TranscribeForOwnerOptions,
): Promise<TranscribeForOwnerResult> {
  const bytes = opts.audio?.data;
  if (!bytes || bytes.length === 0) {
    throw new AiCompletionError('INVALID_BODY', 400, 'audio is required.');
  }
  assertAudioSize(config, bytes.length);
  // POST /v1/ai/transcribe, the message attachment transcribe route and aimeat_ai_transcribe all
  // arrive here: one count per account, before any spend. A caller that read a stored recording has
  // counted already, before the read (countCallBeforeFiles), and says 'exempt'.
  await requireAiCallTurnOnNode(config, gaii, opts.limit);

  // The recording's length, read from the file or guessed from its size, prices the call before it runs.
  const length = audioSecondsOf(bytes);
  // Owner setting, then the node's default, then a refusal by name (the gate words it). The
  // refusal stays: handing audio to a chat model turns a clear local error into an opaque provider one.
  const plan = await prepareAiCall(storage, config, gaii, {
    op: 'transcribe', model: opts.model, appId: opts.appId, ...(opts.agent ? { agent: opts.agent } : {}),
    caller: opts.caller, ...(opts.verifiedApp ? { verifiedApp: opts.verifiedApp } : {}),
    ...(opts.lang ? { lang: opts.lang } : {}),
    ...(opts.provider ? { provider: opts.provider } : {}), ...(opts.fallback !== undefined ? { fallback: opts.fallback } : {}),
    ...(opts.role ? { role: opts.role } : {}), ...(opts.models ? { models: opts.models } : {}),
    estimate: length,
  });
  // The call's money is held until it is settled or failed (services/ai/call-run.ts).
  const call = await runHeldCall({
    storage, config, gaii, plan, appId: opts.appId, source: 'ai-transcribe', ...(opts.signal ? { signal: opts.signal } : {}),
  }, (c) => {
    // The call's language, then the provider's own for transcription, then the owner's, then the node's.
    const language = opts.language || c.provider.capabilities.transcription?.language || resolveSttLanguage(config, plan.prefs);
    return transcribeAudio({
      target: c.target, model: c.model, audio: opts.audio,
      ...(language ? { language } : {}),
      ...(opts.verbose ? { verbose: true } : {}),
      ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}),
      ...(opts.signal ? { signal: opts.signal } : {}),
    });
    // The one status table every AI path uses (services/ai-record/errors.ts).
  }).catch((e: unknown) => { throw providerFailureOf(e); });
  const { result, answered, route } = call;

  // A provider that measures nothing: the length the file's own header states, never the guess.
  const measured = result.usage?.seconds ?? (length.secondsGuessed ? null : length.seconds);
  const seconds = measured ?? 0;
  const totalTok = result.usage?.total_tokens
    ?? ((result.usage?.input_tokens ?? 0) + (result.usage?.output_tokens ?? 0));
  // The provider's own charge, then the catalogue's price per second (LiteLLM's, measured in its own
  // unit), never a per-minute guess from OpenRouter's number (services/ai-catalog/types.ts); then the
  // answer's tokens, and what the call held (services/ai-catalog/price.ts settledCost).
  const price = call.priceOf({
    model: result.model, seconds: measured, promptTokens: result.usage?.input_tokens, completionTokens: result.usage?.output_tokens, reported: result.usage?.cost_usd,
  });
  const costExact = price.costSource === 'provider';
  const costUsd = price.costUsd;

  // The duration ceiling can only be checked here: nothing before the response knows how long the
  // audio was. The charge already happened, so this warns rather than throws — refusing to return
  // text the owner has paid for would waste the money twice.
  if (config.sttMaxSeconds > 0 && seconds > config.sttMaxSeconds) {
    logger.warn(`[stt] gaii=${gaii} transcribed ${seconds}s, over the ${config.sttMaxSeconds}s guideline (model=${answered.model})`);
  }

  const settled = await call.settle({
    // Speech-to-text is priced per second rather than per token, so the token split is whatever the
    // provider reported and the authoritative number is the cost. Named here anyway so a
    // transcription is not a hole in the per-model report.
    model: result.model, promptTokens: 0, completionTokens: totalTok, totalTokens: totalTok,
    costUsd, content: result.text,
    // Text a model heard rather than wrote: its label says it was transcribed.
    media: { mediaKind: 'text', mediaType: 'text/plain', method: 'transcribed' },
    units: { seconds }, costSource: price.costSource, priceRef: price.priceRef,
  });
  const updated = settled.usage;
  const dailyBudget = plan.dailyBudgetUsd;

  logger.info(`[stt] gaii=${gaii} app=${opts.appId || '_unknown'} model=${result.model} seconds=${seconds} chars=${result.text.length} cost=$${costUsd.toFixed(6)} day_total=$${updated.total_cost_usd.toFixed(4)}`);

  return {
    text: result.text,
    model: result.model,
    language: result.language,
    seconds: typeof result.usage?.seconds === 'number' ? result.usage.seconds : null,
    ...(result.segments?.length ? { segments: result.segments } : {}),
    usage: { totalTokens: totalTok, costUsd, costExact },
    budget: {
      dailyBudgetUsd: dailyBudget,
      spentTodayUsd: updated.total_cost_usd,
      remainingUsd: Math.max(0, dailyBudget - updated.total_cost_usd),
    },
    ...(settled.provenance ? { provenance: settled.provenance } : {}),
    keySource: answered.keyScope,
    route,
  };
}
