/**
 * @file src/services/ai/voice.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Metered text and speech streams sharing the existing AI preflight and settlement.
 * @structure streamReply, streamSpeech; bounded SSE parsing; speech price cache
 * @usage await streamReply(storage, config, principal, options, signal, emit)
 * @version-history
 *   v1.16.2 - 2027-01-02 - The key goes in the header the provider takes it in (keyOfTarget).
 *   v1.16.1 - 2026-12-30 - A reply goes past a stream frame that is no object, and takes the provider's token
 *     counts only as numbers (security review portion 98, V3-10).
 *   v1.16.0 - 2026-12-26 - The reply and the speech pass the call's own word on `fallback` to the plan, as
 *     completeForOwner does. A named provider still answers alone, and the owner's rules still hold.
 *   v1.15.0 - 2026-12-23 - Speech on a paid key with neither a charge nor a price is recorded at what the
 *     call held, and cost_usd says it; cost_known stays false (security review portion 38, F-aac3d756a9).
 *   v1.14.0 - 2026-12-22 - Security review portion 31: the reply's and the speech's money is held while
 *     they run (services/ai/call-run.ts, F-6857f5f329), the reply on the node's key is at most the
 *     operator's length, the stream is read by the shared line reader (services/ai/sse.ts, C6), and
 *     speech on a direct provider is priced from the catalogue instead of at $0 (C7). A provider's
 *     refusal carries the HTTP status it answered with (errors.ts httpStatusField).
 *   v1.13.0 - 2026-12-02 - A speech model the catalogue lists without voices is asked with no voice
 *     (speechTakesNoVoice) instead of NO_TTS_VOICE; an unknown model still needs one.
 *   2026-11-05 — Moved unchanged from src/services/ai-voice.ts to src/services/ai/voice.ts (codebase analysis 2026-11-03, item D-h).
 *   2026-11-04 — The AI call limit is counted in the node's storage (requireAiCallTurnOnNode; codebase analysis 2026-11-03, HA stage 2).
 *   v1.12.1 - 2026-10-31 - The speech price is read from OpenRouter's in-region hosts too (isOpenRouterApiUrl).
 *   v1.12.0 - 2026-10-08 - The reply and the speech take `agent`, passed to prepareAiCall: a voice call an
 *     agent makes is attributed to the agent, as a completion is.
 *   v1.11.0 - 2026-10-08 - The speech record states `mediaKind: audio` and the provider's content type, so its label reads as audio.
 *   v1.10.0 - 2026-10-08 - aiprov plan, workstream A. A provider's refusal goes through the one status
 *     table (services/ai-record/errors.ts): a permanent 4xx is 422 PROVIDER_REJECTED with the provider's
 *     reason (read, redacted, logged; the body was cancelled unread), a 429 is RATE_LIMITED with its
 *     Retry-After, and a refused mp3 says to ask for pcm (A1-A3). The speech runs its candidates
 *     through runRoute, so the owner's speech fallback works and failed attempts are recorded (A5);
 *     a voice the catalogue says the model lacks is 400 INVALID_VOICE before the paid call (A6); the
 *     start and done frames carry `audio` { mime, sample_rate, channels, sample_format } and the done
 *     frame the route (A4). The reply retries a spent own key on the free router (A7), records failed
 *     attempts on failure too, and both done frames carry key_source (A12). A failure after the first
 *     byte is a typed refusal: TOO_LARGE 413 at a size cap, PROVIDER_ERROR 502 for a broken stream (A8).
 *   v1.9.0 - 2026-10-07 - A speech provider's key refusal is 424 INVALID_API_KEY, not PROVIDER_ERROR at 401.
 *   v1.8.0 - 2026-10-05 - The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *   v1.7.0 - 2026-10-05 - `caller` is required: every call says who asks (secaudit 2026-10, AI-3).
 *   v1.6.0 - 2026-09-28 - The reply and the speech take `role`, the AI role the call runs as (services/ai/roles.ts).
 *   v1.4.0 - 2026-09-28 - Speech takes no model and no voice when a role gives them (System 2 plan,
 *     V5): the model is the speech role's (NO_TTS_MODEL without one), the voice the provider's, the
 *     owner's or the node's (NO_TTS_VOICE without one). The speech `done` event carries cost_usd, and
 *     the reply and the speech take `provider` (an id or a type, no fallback then).
 *   v1.5.0 - 2026-09-28 - Speech on an extension provider runs its ai.speak action (System 2 plan, V6).
 *   v1.3.0 - 2026-09-28 - A reply the provider did not price is priced from the model catalogue
 *     (services/ai-catalog/price.ts), as every other text call is (System 2 plan, V4).
 *   v1.2.0 - 2026-09-28 - Providers (System 2 plan, V3): the reply tries the owner's candidates before
 *     the first byte and an Anthropic provider answers through the gateway's converter; the spoken
 *     audio uses the first candidate, whose type speaks OpenAI's /audio/speech (providers.ts).
 *   v1.1.0 - 2026-09-28 - The owner's model policy covers voice: the reply runs under the text list,
 *     the spoken audio under the speech list, and the caller (owner, agent, verified app) is passed on.
 *   v1.0.2 - 2026-09-28 - The fallback price of a streamed reply is estimateCostUsd() from
 *     ai/completion.ts, not a copy of its two numbers.
 *   v1.0.1 - 2026-09-19 - The speech pre-check reads the app's spend and cap under any of its names
 *     (services/ai-app-id.ts).
 *   v1.0.0 - 2026-09-19 - Configurable voice transport with cancellation and final accounting.
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { prepareAiCall, getTodayUsage, AiCompletionError, planFor, type AiCallPlan, type AiCallOutcome } from './completion.js';
import {
  httpStatusField, providerFailureOf, providerReason, providerReasonFromText, providerStatusError, retryAfterHeader,
} from '../ai-record/errors.js';
import { chatCompletionRaw, speechRaw, generationCost, listModels } from './openrouter.js';
import { openAiChat, speaksOpenAiChat } from './gateway.js';
import { runHeldCall, type AttemptMoney, type HeldCall } from './call-run.js';
import { outputCapOf } from './node-key-hold.js';
import { SseLineReader, SseTooLargeError } from './sse.js';
import type { AiCandidate } from './internal/route-plan.js';
import { checkSpeechVoice, speechAudioOf, speechFormatHint, speechTakesNoVoice } from './internal/voice-audio.js';
import { callCost, filledTokens, type CallPrice } from '../ai-catalog/price.js';
import { isOpenRouterApiUrl, keyOfTarget } from '../ai-record/types.js';
import { servedProvenanceOf } from './provenance-marks.js';
import { logger } from '../../utils/logger.js';
import { cutText, numberValue, objectValue } from '../../utils/stored-value.js';
import { emitChange } from '../event-bus.js';
import { appSpentToday, appQuotaFor } from './app-id.js';
import type { CallerClass } from './policy.js';
import { resolveTtsVoice } from './model-defaults.js';
import { requireAiCallTurnOnNode, type AiCallLimitMark } from '../account/limits.js';

function policyCallerOf(o: VoicePolicyCaller): VoicePolicyCaller {
  return {
    caller: o.caller, ...(o.verifiedApp ? { verifiedApp: o.verifiedApp } : {}),
    ...(o.role ? { role: o.role } : {}), ...(o.agent ? { agent: o.agent } : {}),
  };
}

export type VoiceEmit = (event: Record<string, unknown>) => Promise<void>;
/** Whose call this is and the app its grant names, for the owner's model policy (routes/ai-policy.ts). */
export interface VoicePolicyCaller {
  caller: CallerClass; verifiedApp?: string;
  /** The AI role the call runs as (services/ai/roles.ts). A named model or provider wins over it. */
  role?: string;
  /** The owner's agent that asked, by bare name (aiPayerOf): its own key pays first, its daily cap
   *  applies, and the provenance record names it. Derived from the principal, never from a body. */
  agent?: string;
}
export interface ReplyOptions extends VoicePolicyCaller {
  messages: Array<{ role: 'system' | 'user' | 'assistant'; content: string }>;
  model?: string; app_id: string; temperature?: number; top_p?: number; max_tokens?: number;
  /** A provider id or type the call names: no fallback then. */
  provider?: string;
  /** false keeps the call on its first provider; omitted, the owner's rules decide. */
  fallback?: boolean;
  reasoning?: { enabled?: boolean; effort?: 'low' | 'medium' | 'high'; max_tokens?: number; exclude?: boolean } | null;
  /** 'exempt' for node-internal work; absent, the call counts against the account's AI call limit
   *  (services/account/limits.ts). */
  limit?: AiCallLimitMark;
}
export interface SpeakOptions extends VoicePolicyCaller {
  /** Without a model the speech role decides (the provider's, the owner's, the node's); without a
   *  voice the provider's speech voice, then the owner's, then the node's default. */
  input: string; model?: string; app_id: string; voice?: string; response_format: 'pcm' | 'mp3'; speed: number; instructions?: string;
  /** A provider id or type the call names (and the provider test uses): no fallback then. */
  provider?: string;
  /** false keeps the call on its first provider; omitted, the owner's rules decide. */
  fallback?: boolean;
  /** 'exempt' for node-internal work (the provider test, which counts itself); absent, the call
   *  counts against the account's AI call limit (services/account/limits.ts). */
  limit?: AiCallLimitMark;
}

/**
 * A provider's non-OK answer as the error runRoute classifies and providerFailureOf maps
 * (services/ai-record/errors.ts): the status, the reason read by the one policy (at most 4 KB, the JSON
 * message, redacted, 300 characters), and the Retry-After. Until 2026-10-08 the body was cancelled
 * unread and every speech refusal said only "HTTP 400" (aiprov plan, A2).
 */
async function statusFailure(response: Response, what: string): Promise<Error> {
  const reason = await providerReason(response);
  const retryAfter = retryAfterHeader(response.headers);
  return Object.assign(new Error(`${what} provider answered HTTP ${response.status}: ${reason}`), {
    status: response.status, ...httpStatusField(response), providerMessage: reason, ...(retryAfter !== undefined ? { retryAfter } : {}),
  });
}

/** A failure of the provider after the first byte: the provider's fault, said as one (502). */
function streamFailure(message: string): AiCompletionError {
  return new AiCompletionError('PROVIDER_ERROR', 502, message);
}

/** The provider uses SSE; emit only text and terminal metadata, never hidden reasoning. */
async function* sse(response: Response) {
  const reader = response.body!.getReader();
  // The line reader the chat proxy uses too (services/ai/sse.ts), with a shorter line.
  const lines = new SseLineReader({ lineChars: 2_000_000 });
  const parsed = (data: string, broken: string) => { try { return JSON.parse(data); } catch { throw streamFailure(broken); } };
  try {
    while (true) {
      const chunk = await reader.read();
      if (chunk.done) {
        const last = lines.end();
        if (last && last !== '[DONE]') yield parsed(last, 'The provider stream ended inside a frame.');
        return;
      }
      for (const data of lines.push(chunk.value)) {
        if (data === '[DONE]') return;
        yield parsed(data, 'The provider sent a stream frame that is not JSON.');
      }
    }
  } catch (e) {
    if (e instanceof SseTooLargeError) throw streamFailure(e.what === 'line' ? 'A provider stream frame exceeds 2 MB.' : e.message);
    throw e;
  } finally { await reader.cancel(); reader.releaseLock(); }
}

/** Settle a voice call (HeldCall.settle ends its hold too) and give the usage block of its done frame. */
async function settled(config: AimeatConfig, gaii: string, call: HeldCall<unknown>, content: string,
  price: Pick<CallPrice, 'costUsd' | 'costSource' | 'priceRef'>, tokens: { prompt: number; completion: number }, contentHash?: string,
  media?: AiCallOutcome['media']) {
  const plan = call.answered;
  // STT, LLM and TTS can complete concurrently. recordAiUsage serializes the shared counter update.
  const result = await call.settle({
    model: plan.model, promptTokens: tokens.prompt, completionTokens: tokens.completion,
    totalTokens: tokens.prompt + tokens.completion, costUsd: price.costUsd, content, contentHash,
    costSource: price.costSource, priceRef: price.priceRef,
    ...(media ? { media } : {}),
  });
  // The owner's usage memory changed, including when a disconnected call settles.
  emitChange('memory', gaii);
  return { usage: result.usage, budget: { daily_budget_usd: plan.dailyBudgetUsd,
    spent_today_usd: result.usage.total_cost_usd, remaining_usd: Math.max(0, plan.dailyBudgetUsd - result.usage.total_cost_usd) },
    provenance: result.provenance ? servedProvenanceOf(config, result.provenance, { full: true }) : undefined };
}

export async function streamReply(storage: Storage, config: AimeatConfig, gaii: string, options: ReplyOptions, signal: AbortSignal, emit: VoiceEmit): Promise<void> {
  // POST /v1/ai/stream and aimeat_voice_reply both arrive here: one count per account, before any spend.
  await requireAiCallTurnOnNode(config, gaii, options.limit);
  // About four characters to a token.
  const inputTokens = Math.ceil(options.messages.reduce((n, m) => n + m.content.length, 0) / 4);
  const first = await prepareAiCall(storage, config, gaii, {
    model: options.model, appId: options.app_id, ...policyCallerOf(options),
    ...(options.fallback !== undefined ? { fallback: options.fallback } : {}),
    ...(options.provider ? { provider: options.provider, fallback: false } : {}),
    estimate: { promptTokens: inputTokens, inputTokens, ...(options.max_tokens ? { maxTokens: options.max_tokens } : {}) },
  });
  // The owner's candidates in order, moving on only before the first byte (services/ai/internal/route-run.ts);
  // an Anthropic provider answers through the gateway's converter, in the same SSE shape. A spent own
  // key is tried once on the free router, as /v1/ai/complete does (aiprov plan, A7). The call's money
  // is held until it is settled or failed (services/ai/call-run.ts).
  const call = await runHeldCall({
    storage, config, gaii, plan: first, appId: options.app_id, source: 'voice-complete', signal,
  }, async (c) => {
    // On the node's key the answer is at most the operator's limit long (node-key-hold.ts).
    const length = outputCapOf(config, c, options.max_tokens);
    const body = { model: c.model, messages: options.messages,
      temperature: options.temperature, top_p: options.top_p, max_tokens: length,
      ...(options.reasoning ? { reasoning: options.reasoning } : {}), stream: true, stream_options: { include_usage: true } };
    const r = speaksOpenAiChat(c.provider.type)
      ? await chatCompletionRaw(keyOfTarget(c.target), c.target.baseUrl, body, signal)
      : await openAiChat(c.target, c.model, body, signal);
    if (!r.ok) throw await statusFailure(r, 'The conversation');
    if (!r.body) throw Object.assign(new Error('The conversation provider sent no body.'), { status: 502 });
    return r;
    // The one status table every AI path uses (services/ai-record/errors.ts).
  }).catch((e: unknown) => { throw providerFailureOf(e); });
  const { answered: plan, result: response } = call;
  let content = '', hidden = 0, prompt = 0, completion = 0, cost: number | undefined, finish: string | null = null;
  let result;
  try {
    // `keySource` stays for the clients that read it; `key_source` is the spelling every done frame uses.
    await emit({ type: 'start', model: plan.model, keySource: plan.keyScope, key_source: plan.keyScope });
    for await (const event of sse(response)) {
      // A frame that is no object carries nothing; a stream of only those ends without a finish reason.
      if (!objectValue(event)) continue;
      if (event.error) {
        const status = typeof event.error?.code === 'number' ? event.error.code : 502;
        throw providerStatusError(status >= 400 && status <= 599 ? status : 502, providerReasonFromText(JSON.stringify({ error: event.error })));
      }
      const choice = event.choices?.[0];
      if (typeof choice?.delta?.content === 'string') {
        content += choice.delta.content;
        if (content.length > 200000) throw new AiCompletionError('TOO_LARGE', 413, 'The answer passed 200 000 characters. Set a lower max_tokens.');
        await emit({ type: 'text', text: choice.delta.content });
      }
      // Never sent on, and paid for as the text is: counted for a stream that ends without its usage.
      for (const thought of [choice?.delta?.reasoning, choice?.delta?.reasoning_content]) if (typeof thought === 'string') hidden += thought.length;
      if (choice?.finish_reason) finish = cutText(choice.finish_reason, 100) ?? 'unknown';
      if (event.usage) {
        prompt = numberValue(event.usage.prompt_tokens, 0) ?? prompt; completion = numberValue(event.usage.completion_tokens, 0) ?? completion;
        if (typeof event.usage.cost === 'number' && event.usage.cost >= 0) cost = event.usage.cost;
      }
    }
    if (!finish) throw streamFailure('The conversation stream ended without a finish reason.');
    if (!content.trim()) throw new AiCompletionError('EMPTY_COMPLETION', 502, `The model returned no text (finish_reason=${finish}).`);
  } finally {
    // A disconnected client does not erase what was already generated or paid for.
    const used = filledTokens({ promptTokens: prompt, completionTokens: completion }, { inputTokens, answerChars: content.length + hidden });
    // The same pricing every other text call uses (services/ai-catalog/price.ts): the provider's
    // charge, then the catalogue, then the table and the estimate.
    result = await settled(config, gaii, call, content,
      callCost({ type: plan.providerType, model: plan.model, promptTokens: used.promptTokens, completionTokens: used.completionTokens, reported: cost }),
      { prompt: used.promptTokens, completion: used.completionTokens });
  }
  await emit({ type: 'done', model: plan.model, finish_reason: finish, truncated: finish === 'length', cost_exact: cost !== undefined, key_source: plan.keyScope, ...result });
}

const speechPrices = new Map<string, { at: number; price: number }>();
async function speechPrice(plan: AiCallPlan): Promise<number | undefined> {
  if (!isOpenRouterApiUrl(plan.baseUrl)) return undefined;
  const key = plan.baseUrl + '/' + plan.model; const cached = speechPrices.get(key);
  if (cached && Date.now() - cached.at < 300000) return cached.price;
  const models = await listModels(keyOfTarget(plan.target), plan.baseUrl, 'speech');
  const model = models.find(row => row.id === plan.model);
  const price = Number(model?.pricing?.prompt);
  if (!Number.isFinite(price) || price < 0) throw new AiCompletionError('NO_SPEECH_PRICE', 400, 'Select a speech model listed by the provider.');
  if (speechPrices.size > 200) speechPrices.clear();
  speechPrices.set(key, { at: Date.now(), price }); return price;
}

export async function streamSpeech(storage: Storage, config: AimeatConfig, gaii: string, options: SpeakOptions, signal: AbortSignal, emit: VoiceEmit): Promise<void> {
  // POST /v1/ai/speak and aimeat_voice_speak both arrive here: one count per account, before any spend.
  await requireAiCallTurnOnNode(config, gaii, options.limit);
  const characters = Array.from(options.input).length;
  // A spoken reply asks for the speech capability: the owner's policy list for speech applies to it.
  const first = await prepareAiCall(storage, config, gaii, {
    op: 'speak', model: options.model, appId: options.app_id, capability: 'speech', ...policyCallerOf(options),
    ...(options.fallback !== undefined ? { fallback: options.fallback } : {}),
    ...(options.provider ? { provider: options.provider, fallback: false } : {}),
    estimate: { characters },
  });
  // One candidate's whole preflight and request, before the first byte: its voice, the voice check
  // against the catalogue (A6), its price and the budget, then the provider. A failure here moves to
  // the next candidate when the owner's rules allow it; for speech that needs speechVoiceMayChange,
  // which prepareAiCall already folded into allowFallback (route-plan.ts). Until 2026-10-08 the
  // speech used the first candidate only, although the contract promised the fallback (A5).
  const preflight = async (c: AiCandidate, money: AttemptMoney) => {
    const plan = planFor(first, c);
    const voice = options.voice || c.provider.capabilities.speech?.voice || resolveTtsVoice(config, first.prefs);
    if (!voice && !speechTakesNoVoice(c)) {
      throw new AiCompletionError('NO_TTS_VOICE', 400,
        'No voice is set for speech. Name one in the call (`voice`), set one for speech on your AI provider, or ask the operator for a node default.');
    }
    if (voice) checkSpeechVoice(c, voice);
    // OpenRouter's own price list, then the catalogue's price per character: a direct provider reports
    // no charge and has no list here, and its speech was recorded at $0.
    const unitPrice = await speechPrice(plan);
    const listed: CallPrice = unitPrice !== undefined
      ? { costUsd: unitPrice * characters, costSource: 'catalog', priceRef: 'openrouter:speech-list', exact: false }
      : callCost({ type: c.provider.type, model: c.model, characters });
    const estimate = listed.costUsd;
    const usage = await getTodayUsage(storage, gaii);
    const appSpent = appSpentToday(usage.per_app, options.app_id, gaii);
    const appLimit = appQuotaFor(first.prefs.app_quotas as Record<string, { daily_usd?: number }> | undefined, options.app_id, gaii, first.dailyBudgetUsd);
    if (usage.total_cost_usd + estimate > first.dailyBudgetUsd || appSpent + estimate > appLimit) {
      throw new AiCompletionError('QUOTA_EXHAUSTED', 402, 'This speech segment would exceed your AI budget.');
    }
    if (listed.costSource !== 'none') await money.holdPrice(estimate);
    signal.throwIfAborted();
    return { plan, voice, listed };
  };
  const attempt = async (c: AiCandidate, money: AttemptMoney) => {
    // Nothing is sent before the preflight passes, so a cancel during it costs nothing.
    const { plan, voice, listed } = await preflight(c, money)
      .catch((e: unknown) => { throw e instanceof Error ? Object.assign(e, { notSent: true }) : e; });
    // An extension provider (V6) answers its ai.speak action with the whole audio; it becomes a
    // Response here, so the streaming, the size cap, the hash and the settlement below apply unchanged.
    let extCost: number | undefined;
    let extAnswer: Record<string, unknown> | undefined;
    const response = c.provider.type === 'extension' && c.target.runExtension
      ? await (async () => {
        const r = await c.target.runExtension!('speak', { model: c.model, text: options.input, ...(voice ? { voice } : {}),
          format: options.response_format, speed: options.speed, ...(options.instructions ? { instructions: options.instructions } : {}) }, signal);
        if (typeof r.audio !== 'string' || !r.audio) throw Object.assign(new Error('The extension answered ai.speak without `audio`.'), { status: 502 });
        extCost = typeof r.costUsd === 'number' && r.costUsd >= 0 ? r.costUsd : undefined;
        extAnswer = r;
        const mime = typeof r.mimeType === 'string' && r.mimeType.startsWith('audio/') ? r.mimeType : options.response_format === 'mp3' ? 'audio/mpeg' : 'audio/pcm';
        return new Response(new Uint8Array(Buffer.from(r.audio, 'base64')), { headers: { 'content-type': mime } });
      })()
      : await speechRaw(keyOfTarget(plan.target), plan.baseUrl, { model: c.model, input: options.input,
        ...(voice ? { voice } : {}), response_format: options.response_format, speed: options.speed,
        ...(options.instructions ? { provider: { options: { openai: { instructions: options.instructions } } } } : {}) }, signal);
    if (!response.ok) throw await statusFailure(response, 'The speech');
    const contentType = response.headers.get('content-type') || '';
    if (!response.body || (!contentType.startsWith('audio/') && !contentType.startsWith('application/octet-stream'))) {
      await response.body?.cancel();
      throw Object.assign(new Error(`The speech provider did not answer with audio (content type '${contentType.slice(0, 80)}').`), { status: 502 });
    }
    return { response, plan, listed, extCost, audio: speechAudioOf(c, options.response_format, contentType, extAnswer) };
  };

  const call = await runHeldCall({
    storage, config, gaii, plan: first, appId: options.app_id, source: 'voice-speech', signal,
    // The one status table every AI path uses (services/ai-record/errors.ts). A model that does not make
    // mp3 refuses it every time: the refusal says to ask for pcm (A1).
  }, attempt).catch((e: unknown) => { throw providerFailureOf(e, { hint: speechFormatHint(options.response_format) }); });
  const { route } = call;
  const { response, plan, listed, extCost, audio } = call.result;
  const generation = response.headers.get('x-generation-id');
  const reader = response.body!.getReader(); let size = 0, cost: number | undefined = extCost, result, charge = listed;
  const audioHash = createHash('sha256');
  try {
    await emit({ type: 'start', model: plan.model, format: options.response_format, audio, key_source: plan.keyScope, syntheticAudio: true });
    while (true) {
      const chunk = await reader.read(); if (chunk.done) break;
      size += chunk.value.byteLength;
      if (size > 16_000_000) throw new AiCompletionError('TOO_LARGE', 413, 'The speech passed 16 MB. Send a shorter input.');
      audioHash.update(chunk.value);
      for (let offset = 0; offset < chunk.value.length; offset += 32768) {
        await emit({ type: 'audio', data: Buffer.from(chunk.value.subarray(offset, offset + 32768)).toString('base64') });
      }
    }
    if (!size) throw streamFailure('The speech provider answered with no audio.');
  } finally {
    await reader.cancel().catch(error => logger.debug('[voice] cancelled audio reader', { error: String(error) })); reader.releaseLock();
    if (generation) {
      try { cost = await generationCost(keyOfTarget(plan.target), plan.baseUrl, generation); }
      catch (error) { logger.warn('[voice] exact speech cost unavailable; catalogue estimate retained', { error: String(error) }); }
    }
    // The provider's charge, the listed price, and else what the call held (catalog/price.ts settledCost).
    if (cost !== undefined || listed.costSource === 'none') charge = call.priceOf({ model: plan.model, characters, reported: cost });
    result = await settled(config, gaii, call, '', charge, { prompt: 0, completion: 0 },
      size ? 'sha256:' + audioHash.digest('hex') : undefined,
      // The record says it is audio, of the type the provider actually sent, so its label reads as
      // audio and the deep-fake rule applies when the clip is published.
      { mediaKind: 'audio', mediaType: audio.mime });
  }
  await emit({ type: 'done', model: plan.model, bytes: size, audio, cost_usd: charge.costUsd, key_source: plan.keyScope, cost_exact: cost !== undefined, cost_known: cost !== undefined || listed.costSource !== 'none', syntheticAudio: true, route, ...result });
}
