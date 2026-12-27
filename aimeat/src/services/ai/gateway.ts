/**
 * @file gateway.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The System 2 AI gateway: the one module that calls the AI SDK's generation functions.
 *
 *   Every model call runs prepareAiCall → gateway → settleAiCall (services/ai/completion.ts). The
 *   gateway does the middle step only: it takes a target prepareAiCall resolved (adapter type,
 *   address, the key that pays) and a model id, asks the adapter registry for a model INSTANCE, and
 *   calls generateText, generateImage or transcribe with it. It decides nothing about who may call,
 *   who pays or what was spent, and it cannot: it receives no identity.
 *
 *   A MODEL INSTANCE, NEVER A STRING. The AI SDK resolves a string model id through its default
 *   provider, which is Vercel's hosted gateway, so `model: 'openai/gpt-6'` would send the owner's
 *   prompt to a third party the node never chose. assertModelInstance() refuses at run time, and
 *   `pnpm check:ai-disclosure` refuses a string literal at build time.
 *
 *   WHAT IS KEPT FROM THE TRANSPORT IT REPLACES (services/ai/openrouter.ts complete(), removed here):
 *   an empty answer is asked again (`retries`, default 2) and then fails naming the finish reason;
 *   OpenRouter's `reasoning` parameter reaches the provider exactly as given; the provider's own
 *   finish reason and reported cost come back; a caller's cancel signal is combined with a 30-minute
 *   timeout per attempt; errors carry the provider's HTTP status. The AI SDK's own retry is off
 *   (maxRetries 0): the node never retried a provider error, and a retry is a second charge.
 * @structure
 *   - text() — one completion, with the empty-answer retry
 *   - image() — one picture, through the image adapter
 *   - transcribeAudio() — one transcript, through the audio adapter or a provider package's model
 *   - embed() — vectors for a list of texts, through a provider package's embedding model
 *   - openAiChat() / speaksOpenAiChat — an OpenAI chat answer from a provider that does not speak it
 *   - GatewayError — the error shape callers map to their own codes
 * @version-history
 *   v1.7.0 — 2026-12-23 — A picture and a direct provider's transcript carry the token counts of the
 *     answer, which price a model billed per token (security review portion 38, F-aac3d756a9).
 *   v1.6.0 — 2026-12-22 — text() asks `mayAskAgain` before each further attempt, and an attempt that
 *     throws carries the empty ones before it, which were paid for (security review portion 31,
 *     F-2602bbefc0, F-f485771574). A failure says which HTTP status the provider answered with.
 *   v1.5.0 — 2026-11-21 — text() reads the AI SDK's call warnings: logged, and carried on the result as
 *     `warnings` (warningLines), so a call the package capped or changed says so (docs/pitfalls.md §98).
 *   v1.4.1 -- 2026-10-27 -- text() keeps the usage of each attempt that answered nothing (`emptyAttempts`
 *     on the result and on the empty failure), so the caller records and debits them (secaudit2026oct26).
 *   v1.4.0 — 2026-10-18 — image() takes reference pictures and a mask, passed to the AI SDK as the
 *     prompt's `images` and `mask`, and says how the mask reached the model (MaskMode). An extension
 *     provider refuses input pictures rather than dropping them (Comicland v3 A-1, A-2).
 *   v1.3.0 — 2026-10-08 — A provider's error carries its reason by the one policy (./errors.ts
 *     providerReasonFromText: the JSON message, redacted, at most 300 characters, where it carried 500
 *     raw characters) and its Retry-After; a provider that cannot serve the operation is the node's
 *     400 INVALID_PROVIDER, and a string model id the node's 500, never a provider status. A picture
 *     carries its pixel size; a verbose transcription from a provider package its segments (aiprov
 *     plan, A2, A8, A13).
 *   v1.2.0 — 2026-09-28 — Capabilities for apps and agents (System 2 plan, V5): embed(); files (a PDF
 *     among them) as file parts of a text call, and OpenRouter's file-parser plugin when the owner
 *     chose an engine for a model that does not read PDFs itself.
 *   v1.1.0 — 2026-09-28 — The direct providers (System 2 plan, V3): a transcription from a provider's
 *     own package (openai, xai, mistral) is read from the AI SDK's result, an empty one included;
 *     openAiChat() answers the proxy and the voice stream for an Anthropic provider.
 *   v1.0.0 — 2026-09-28 — Initial (V1 of the System 2 plan, docs/internal/llmproviderintegrations/).
 */
import { generateText, generateImage, transcribe, embedMany, APICallError, NoTranscriptGeneratedError } from 'ai';
import type {
  EmbeddingModelV4, ImageModelV4, JSONObject, LanguageModelV4, SharedV4ProviderOptions, TranscriptionModelV4,
} from '@ai-sdk/provider';
import { logger } from '../../utils/logger.js';
import type { AiTarget } from '../ai-record/types.js';
import { AiCompletionError, providerReasonFromText, retryAfterHeader } from '../ai-record/errors.js';
import { adapterFor, openAiChat as adapterOpenAiChat, speaksOpenAiChat } from './internal/adapters/index.js';
import { COMPATIBLE_OPTIONS_KEY } from './internal/adapters/sdk.js';
import type { AimeatImageMetadata } from './internal/adapters/image.js';
import type { AimeatTranscriptionOptions, AimeatTranscriptionModel } from './internal/adapters/audio.js';
import type { OpenAiChatBody } from './internal/adapters/openai-chat.js';
import type {
  CompletionReasoning, ImageGenerationResult, TranscriptionAudio, TranscriptionResult,
} from './openrouter.js';
import { sniffImage, GUIDED_MASK_SENTENCE } from './openrouter.js';

/** How long one attempt may take. The same ceiling the transport had. */
const TIMEOUT_MS = 1_800_000;
/** Transcription is bounded work, and OpenRouter's upstream timeout is 60 s per request. */
const STT_TIMEOUT_MS = 120_000;
/** How many times an empty answer is asked again when nobody said. */
export const DEFAULT_EMPTY_RETRIES = 2;
/** The ceiling, the same one the owner's maxRetries setting has always had. */
const MAX_EMPTY_RETRIES = 10;
/** A failed call, with the provider's HTTP status (502 when it gave none). */
export interface GatewayError extends Error {
  status: number;
  /** Set when every attempt answered with no content. */
  empty?: true;
  finish_reason?: string;
  attempts?: number;
  /** With `empty`: what each of those attempts used, for the caller to record. */
  emptyAttempts?: EmptyAttempt[];
  /** The HTTP status the provider answered with; absent when it gave none (./errors.ts httpStatusField). */
  httpStatus?: number;
  /** The provider's own reason, redacted and capped (./errors.ts providerReasonFromText). */
  providerMessage?: string;
  /** Seconds from the provider's Retry-After, on a 429. */
  retryAfter?: number;
}

function gatewayError(status: number, message: string): GatewayError {
  return Object.assign(new Error(message), { status });
}

/** A provider this node cannot use for the operation: the node's own refusal, never a provider status. */
function cannotServe(message: string): AiCompletionError {
  return new AiCompletionError('INVALID_PROVIDER', 400, message);
}

/**
 * A provider-side failure as the error the callers map (./errors.ts providerFailureOf): the status,
 * the provider's reason read by the one policy (redacted, at most 300 characters), and its Retry-After.
 * A refusal the node already named (AiCompletionError) passes as it is.
 */
function providerError(e: unknown): GatewayError | AiCompletionError {
  if (e instanceof AiCompletionError) return e;
  if (APICallError.isInstance(e)) {
    const status = e.statusCode ?? 502;
    const reason = providerReasonFromText(typeof e.responseBody === 'string' && e.responseBody ? e.responseBody : e.message);
    const retryAfter = retryAfterHeader(e.responseHeaders);
    return Object.assign(gatewayError(status, `Provider ${status}: ${reason}`), {
      providerMessage: reason, ...(retryAfter !== undefined ? { retryAfter } : {}),
      // The provider's own answer, and not the 502 above for a request nobody answered (./errors.ts).
      ...(e.statusCode !== undefined ? { httpStatus: e.statusCode } : {}),
      // Why the connection failed, when it did: a request that never left was not billed (call-run.ts).
      ...(e.cause !== undefined ? { cause: e.cause } : {}),
    });
  }
  const status = (e as { status?: unknown }).status;
  const err = e instanceof Error ? e : new Error(String(e));
  return Object.assign(err, { status: typeof status === 'number' ? status : 502 });
}

/** Refuse a string model id at run time; see the file header for why. */
function assertModelInstance<M extends LanguageModelV4 | ImageModelV4 | TranscriptionModelV4 | EmbeddingModelV4>(model: M | string): M {
  if (typeof model === 'string' || !model || typeof model !== 'object') {
    throw new AiCompletionError('INTERNAL_ERROR', 500, 'A model id reached the AI SDK as a string. Build it through the adapter registry.');
  }
  return model;
}

/** The caller's reason to stop, combined with this attempt's own timeout rather than replacing it. */
function attemptSignal(timeoutMs: number, signal?: AbortSignal): AbortSignal {
  const timeout = AbortSignal.timeout(timeoutMs);
  return signal ? AbortSignal.any([timeout, signal]) : timeout;
}

/**
 * The AI SDK downloads a URL a model cannot take itself, with the global fetch. Returning null for
 * every URL keeps each one as it is, so the provider fetches it as it always has and the node makes
 * no outbound request that safeFetch did not validate.
 */
async function keepUrlsAsTheyAre(requests: Array<{ url: URL }>): Promise<null[]> {
  return requests.map(() => null);
}

// ── text ──────────────────────────────────────────────────────────────────────────────────────────

export interface TextRequest {
  target: AiTarget;
  model: string;
  prompt: string;
  system?: string;
  /** data: or https URLs, sent as image parts of the user turn. */
  images?: string[];
  temperature?: number;
  topP?: number;
  maxTokens?: number;
  frequencyPenalty?: number;
  presencePenalty?: number;
  reasoning?: CompletionReasoning;
  /** Files (a PDF among them) sent as file parts of the user turn, for a model that reads them itself. */
  files?: TextFile[];
  /** OpenRouter only: the engine its file-parser plugin converts a PDF with, for a model that does
   *  not read one (plan 11, section 3b). The node converts nothing itself. */
  pdfEngine?: string;
  /** How many times an empty answer is asked again. Default DEFAULT_EMPTY_RETRIES; 0 asks once. */
  retries?: number;
  /** Asked before each further attempt, with the empty ones so far: false ends the call as an empty
   *  answer. The caller says whether one more attempt fits its money (ai/call-run.ts). */
  mayAskAgain?: (emptyAttempts: readonly EmptyAttempt[]) => Promise<boolean>;
  signal?: AbortSignal;
}

/** One file of a text call: its bytes, or an https URL the provider fetches itself. */
export interface TextFile {
  data: Uint8Array | URL;
  mediaType: string;
  filename?: string;
}

export interface TextResult {
  content: string;
  /** The model the provider says answered, which is not always the one asked for. */
  model: string;
  /** The provider's own finish reason (`stop`, `length`, `content_filter`, ...), when it gave one. */
  finishReason?: string;
  usage: { promptTokens?: number; completionTokens?: number; totalTokens?: number; costUsd?: number };
  /** The attempts before this one that answered nothing and were asked again: each was a provider
   *  call, so the caller records and debits them (ai/internal/failed-attempts.ts). Absent when there were none. */
  emptyAttempts?: EmptyAttempt[];
  /**
   * What the AI SDK's provider package said it changed or left out of this call, one sentence each
   * (warningLines): a setting the model does not support, a default it filled in. The call answered
   * 200 either way; an Anthropic package that does not know the model id caps the answer at 4096
   * tokens and says so only here (docs/pitfalls.md §98). Absent when the package said nothing.
   */
  warnings?: string[];
}

type SdkWarning =
  | { type: 'unsupported' | 'compatibility'; feature: string; details?: string }
  | { type: 'deprecated'; setting: string; message: string }
  | { type: 'other'; message: string };

/** The AI SDK's call warnings as one sentence each, in the order the package gave them. */
export function warningLines(warnings: readonly SdkWarning[] | undefined): string[] {
  return (warnings ?? []).map((w) => {
    if (w.type === 'deprecated') return `deprecated: ${w.setting}. ${w.message}`;
    if (w.type === 'other') return `other: ${w.message}`;
    return `${w.type}: ${w.feature}${w.details ? `. ${w.details}` : ''}`;
  });
}

/** One attempt that answered nothing: the model the provider says answered, and what it used. */
export interface EmptyAttempt { model: string; usage: TextResult['usage'] }

type UserPart =
  | { type: 'text'; text: string }
  | { type: 'image'; image: URL }
  | { type: 'file'; data: Uint8Array | URL; mediaType: string; filename?: string };

/** The user turn: a plain string, or text plus image and file parts when there are any. */
function userContent(prompt: string, images?: string[], files?: TextFile[]) {
  const urls = (images ?? []).filter((u): u is string => typeof u === 'string' && u.length > 0);
  if (urls.length === 0 && !files?.length) return prompt;
  const parts: UserPart[] = [{ type: 'text', text: prompt }];
  for (const u of urls) {
    if (URL.canParse(u)) parts.push({ type: 'image', image: new URL(u) });
    else logger.warn('[ai] an image attachment that is not a URL was left out', { length: u.length });
  }
  for (const f of files ?? []) parts.push({ type: 'file', data: f.data, mediaType: f.mediaType, ...(f.filename ? { filename: f.filename } : {}) });
  return parts;
}

/** What goes to the provider beside the messages: OpenRouter's reasoning and file-parser plugin. */
function textProviderOptions(req: TextRequest): SharedV4ProviderOptions | undefined {
  const key = req.target.type === 'openrouter' ? 'openrouter' : COMPATIBLE_OPTIONS_KEY;
  const opts: JSONObject = {};
  if (req.reasoning) opts.reasoning = { ...req.reasoning } as JSONObject;
  if (req.pdfEngine && req.target.type === 'openrouter' && req.files?.length) {
    opts.plugins = [{ id: 'file-parser', pdf: { engine: req.pdfEngine } }];
  }
  return Object.keys(opts).length ? { [key]: opts } : undefined;
}

/** The charge the provider reported: OpenRouter's package files it in its metadata; an
 *  OpenAI-compatible provider that reports one leaves it in the raw body. */
function reportedCost(providerMetadata: unknown, body: unknown): number | undefined {
  const fromMeta = (providerMetadata as { openrouter?: { usage?: { cost?: unknown } } } | undefined)?.openrouter?.usage?.cost;
  const fromBody = (body as { usage?: { cost?: unknown } } | undefined)?.usage?.cost;
  const cost = typeof fromMeta === 'number' ? fromMeta : fromBody;
  return typeof cost === 'number' && Number.isFinite(cost) && cost >= 0 ? cost : undefined;
}

export async function text(req: TextRequest): Promise<TextResult> {
  const adapter = adapterFor(req.target.type);
  if (!adapter.language) throw cannotServe(`A ${req.target.type} provider does not produce text.`);
  const model = assertModelInstance(adapter.language(req.target, req.model));
  const content = userContent(req.prompt, req.images, req.files);
  const providerOptions = textProviderOptions(req);

  const once = async (): Promise<TextResult> => {
    let r;
    try {
      r = await generateText({
        model,
        ...(req.system ? { instructions: req.system } : {}),
        messages: [{ role: 'user', content }],
        temperature: req.temperature,
        topP: req.topP,
        maxOutputTokens: req.maxTokens,
        frequencyPenalty: req.frequencyPenalty,
        presencePenalty: req.presencePenalty,
        ...(providerOptions ? { providerOptions } : {}),
        maxRetries: 0,
        abortSignal: attemptSignal(TIMEOUT_MS, req.signal),
        experimental_download: keepUrlsAsTheyAre,
        // AI SDK 7 drops the response body unless asked; an OpenAI-compatible provider that reports
        // its charge leaves it only there (usage.cost), and the node bills from it.
        include: { responseBody: true },
      });
    } catch (e) {
      throw providerError(e);
    }
    const out: TextResult = {
      content: r.text ?? '',
      model: r.response.modelId || req.model,
      finishReason: r.rawFinishReason ?? r.finishReason,
      usage: {
        promptTokens: r.usage.inputTokens,
        completionTokens: r.usage.outputTokens,
        totalTokens: r.usage.totalTokens,
        costUsd: reportedCost(r.providerMetadata, r.response.body),
      },
    };
    // The package's own account of what it changed or dropped. It prints it to the console and the
    // call answers 200, so without this the only trace of a capped or altered call was a console
    // line nobody reads (docs/pitfalls.md §98).
    const warnings = warningLines(r.warnings as SdkWarning[] | undefined);
    if (warnings.length) {
      out.warnings = warnings;
      logger.warn('[ai] the provider package changed or left out part of the call', {
        type: req.target.type, model: out.model, finish: out.finishReason, warnings,
      });
    }
    logger.info(`[ai] text: type=${req.target.type} model=${out.model} finish=${out.finishReason} `
      + `promptTokens=${out.usage.promptTokens} completionTokens=${out.usage.completionTokens}`);
    return out;
  };

  // AN EMPTY ANSWER IS A FAILED CALL (2026-09-09). A reasoning model behind a token cap spends the
  // cap on hidden thinking and answers with no content at HTTP 200; the same prompt on the next
  // attempt, often on another provider behind OpenRouter, answers. So: ask again, a bounded number
  // of times, then fail with the reason.
  const retries = Math.max(0, Math.min(MAX_EMPTY_RETRIES, Math.floor(req.retries ?? DEFAULT_EMPTY_RETRIES)));
  // Each empty answer was a provider call the payer is billed for: kept, so the caller records it
  // (secaudit2026oct26, node-key-empty-answer-attempts-not-debited).
  const emptyAttempts: EmptyAttempt[] = [];
  for (let attempt = 1; ; attempt++) {
    // An attempt that throws after empty ones takes them with it: they were paid for (F-f485771574).
    const r = await once().catch((e: unknown) => {
      throw emptyAttempts.length && e instanceof Error ? Object.assign(e, { emptyAttempts }) : e;
    });
    if (r.content.trim()) return emptyAttempts.length ? { ...r, emptyAttempts } : r;
    emptyAttempts.push({ model: r.model, usage: r.usage });
    const finish = r.finishReason ?? 'unknown';
    if (attempt <= retries && !req.signal?.aborted && (!req.mayAskAgain || await req.mayAskAgain(emptyAttempts))) {
      logger.warn(`[ai] empty content: model=${r.model}, finish_reason=${finish}, attempt ${attempt} of ${retries + 1}; asking again`);
      continue;
    }
    const err = gatewayError(502,
      `The model returned no content after ${attempt} attempt(s): model=${r.model}, finish_reason=${finish}`
      + (finish === 'length' ? ' (the token cap ran out before an answer; a reasoning model spends it on hidden thinking — raise the cap or set reasoning.enabled=false)' : ''));
    throw Object.assign(err, { empty: true as const, finish_reason: finish, attempts: attempt, emptyAttempts });
  }
}

// ── image ─────────────────────────────────────────────────────────────────────────────────────────

export interface ImageRequest {
  target: AiTarget;
  model: string;
  prompt: string;
  /** Provider-specific size, e.g. '1024x1024'. Passed through untouched. */
  size?: string;
  signal?: AbortSignal;
  /** Pictures the model works from, read by the caller (./call-files.ts readImageInputs). */
  references?: ReadonlyArray<{ data: Buffer; mime: string }>;
  /** A PNG whose transparent pixels mark the area of the first reference to redraw. */
  mask?: { data: Buffer; mime: string };
}

/**
 * How a mask reached the model. `native`: the provider's own mask parameter, which redraws only the
 * marked area. `guided`: OpenRouter has no mask parameter, so the mask went as one more reference
 * the prompt explains, and the model redraws the picture following it.
 */
export type MaskMode = 'native' | 'guided';

/** The provider types whose image API has no mask parameter: OpenRouter's `/images` and xAI's. */
const GUIDED_MASK_TYPES: ReadonlySet<string> = new Set(['openrouter', 'xai']);

export async function image(req: ImageRequest): Promise<ImageGenerationResult & { maskMode?: MaskMode }> {
  const adapter = adapterFor(req.target.type);
  if (!adapter.image) throw cannotServe(`A ${req.target.type} provider does not make images.`);
  const references = req.references ?? [];
  // An extension's `ai.image` action takes a prompt and a size; input pictures it would drop unseen.
  if (references.length > 0 && req.target.type === 'extension') {
    throw cannotServe('An extension image provider takes no reference images.');
  }
  const model = assertModelInstance(adapter.image(req.target, req.model));
  const mask = references.length > 0 ? req.mask : undefined;
  const maskMode: MaskMode | undefined = mask ? (GUIDED_MASK_TYPES.has(req.target.type) ? 'guided' : 'native') : undefined;
  let r;
  try {
    r = await generateImage({
      model,
      prompt: references.length === 0 ? req.prompt
        // xAI's package drops a mask with a warning, so it goes as a last reference, like OpenRouter's
        // (whose transport does the same in services/ai/openrouter.ts).
        : maskMode === 'guided' && req.target.type === 'xai' && mask
          ? { text: `${req.prompt}\n\n${GUIDED_MASK_SENTENCE}`, images: [...references, mask].map(p => new Uint8Array(p.data)) }
          : { text: req.prompt, images: references.map(p => new Uint8Array(p.data)), ...(mask ? { mask: new Uint8Array(mask.data) } : {}) },
      n: 1,
      // The AI SDK types a size as WIDTHxHEIGHT; the node has always passed the caller's string on.
      ...(req.size ? { size: req.size as `${number}x${number}` } : {}),
      maxRetries: 0,
      abortSignal: attemptSignal(TIMEOUT_MS, req.signal),
    });
  } catch (e) {
    throw providerError(e);
  }
  const meta = (r.providerMetadata?.aimeat?.images as unknown as AimeatImageMetadata[] | undefined)?.[0];
  const data = Buffer.from(r.image.uint8Array);
  // The pixel size from the file's header, whichever adapter made it (services/ai/openrouter.ts sniffImage).
  const sniffed = sniffImage(data);
  return {
    data,
    mime: meta?.mime ?? sniffed.mime ?? r.image.mediaType,
    ...(sniffed.width && sniffed.height ? { width: sniffed.width, height: sniffed.height } : {}),
    model: meta?.model ?? req.model,
    costUsd: typeof meta?.costUsd === 'number' ? meta.costUsd : undefined,
    ...(typeof r.usage?.inputTokens === 'number' ? { inputTokens: r.usage.inputTokens } : {}),
    ...(typeof r.usage?.outputTokens === 'number' ? { outputTokens: r.usage.outputTokens } : {}),
    ...(maskMode ? { maskMode } : {}),
  };
}

// ── transcription ─────────────────────────────────────────────────────────────────────────────────

export interface TranscribeRequest {
  target: AiTarget;
  model: string;
  audio: TranscriptionAudio;
  language?: string;
  verbose?: boolean;
  temperature?: number;
  signal?: AbortSignal;
}

export async function transcribeAudio(req: TranscribeRequest): Promise<TranscriptionResult> {
  const adapter = adapterFor(req.target.type);
  if (!adapter.transcription) throw cannotServe(`A ${req.target.type} provider does not transcribe.`);
  const model = adapter.transcription(req.target, req.model);
  assertModelInstance(model);
  const options: AimeatTranscriptionOptions = {
    mime: req.audio.mime,
    filename: req.audio.filename,
    ...(req.language ? { language: req.language } : {}),
    ...(req.verbose ? { verbose: true } : {}),
    ...(req.temperature !== undefined ? { temperature: req.temperature } : {}),
  };
  // The node's own adapter keeps the transport's whole answer; a provider package's model does not.
  const own = model.provider.startsWith('aimeat.');
  let r;
  try {
    r = await transcribe({
      model,
      audio: new Uint8Array(req.audio.data),
      providerOptions: {
        aimeat: { ...options },
        // A direct provider's package reads the language from its own options key.
        ...(req.language ? { [req.target.type]: { language: req.language } } : {}),
      },
      maxRetries: 0,
      abortSignal: attemptSignal(STT_TIMEOUT_MS, req.signal),
    });
  } catch (e) {
    // The AI SDK throws on an empty transcript. A silent recording has one, the provider was paid
    // for it, and the node has always answered it: when the adapter holds the answer, it stands.
    if (own && (model as AimeatTranscriptionModel).last) return (model as AimeatTranscriptionModel).last!;
    if (!own && NoTranscriptGeneratedError.isInstance(e)) return { text: '', model: req.model };
    throw providerError(e);
  }
  if (own) {
    const last = (model as AimeatTranscriptionModel).last;
    if (!last) throw gatewayError(502, 'The transcription returned no result.');
    return last;
  }
  // A direct provider reports no charge for audio: the seconds are what the record keeps, and the
  // tokens, from the answer's body, price a model that is billed by them.
  const counted = (r.responses[0] as { body?: { usage?: Record<string, unknown> | null } } | undefined)?.body?.usage;
  const tokens = (v: unknown): number | undefined => (typeof v === 'number' && Number.isFinite(v) && v >= 0 ? v : undefined);
  const usage: NonNullable<TranscriptionResult['usage']> = {
    ...(typeof r.durationInSeconds === 'number' ? { seconds: r.durationInSeconds } : {}),
    ...(tokens(counted?.input_tokens) !== undefined ? { input_tokens: tokens(counted?.input_tokens) } : {}),
    ...(tokens(counted?.output_tokens) !== undefined ? { output_tokens: tokens(counted?.output_tokens) } : {}),
  };
  const segments = req.verbose && Array.isArray(r.segments)
    ? r.segments.map(s => ({ start: s.startSecond, end: s.endSecond, text: s.text.trim() })) : [];
  return {
    text: r.text, model: r.responses[0]?.modelId ?? req.model,
    ...(r.language ? { language: r.language } : {}),
    ...(segments.length ? { segments } : {}),
    ...(Object.keys(usage).length ? { usage } : {}),
  };
}

// ── embeddings ────────────────────────────────────────────────────────────────────────────────────

export interface EmbedRequest {
  target: AiTarget;
  model: string;
  /** The texts, one vector each, in this order. */
  input: string[];
  signal?: AbortSignal;
}

export interface EmbedResult {
  embeddings: number[][];
  model: string;
  usage: { promptTokens?: number; costUsd?: number };
}

/** How long one embedding call may take: bounded work, like a transcription. */
const EMBED_TIMEOUT_MS = 120_000;

export async function embed(req: EmbedRequest): Promise<EmbedResult> {
  const adapter = adapterFor(req.target.type);
  if (!adapter.embedding) throw cannotServe(`A ${req.target.type} provider does not make embeddings.`);
  const model = assertModelInstance(adapter.embedding(req.target, req.model));
  let r;
  try {
    r = await embedMany({
      model,
      values: req.input,
      maxRetries: 0,
      abortSignal: attemptSignal(EMBED_TIMEOUT_MS, req.signal),
    });
  } catch (e) {
    throw providerError(e);
  }
  const body = r.responses?.[0]?.body;
  const out: EmbedResult = {
    embeddings: r.embeddings,
    model: req.model,
    usage: { promptTokens: r.usage?.tokens, costUsd: reportedCost(r.providerMetadata, body) },
  };
  logger.info(`[ai] embed: type=${req.target.type} model=${out.model} values=${req.input.length} tokens=${out.usage.promptTokens}`);
  return out;
}

// ── OpenAI chat for the proxy and the voice stream ────────────────────────────────────────────────

/**
 * An OpenAI chat-completions Response from a provider that does not speak that dialect (Anthropic).
 * The proxy and the voice stream pass an OpenAI-dialect provider's own bytes on (services/
 * openrouter.ts chatCompletionRaw); for the others this is their answer in the same shape, JSON or
 * SSE, so neither caller needs a second code path.
 */
export function openAiChat(target: AiTarget, model: string, body: OpenAiChatBody, signal?: AbortSignal): Promise<Response> {
  return adapterOpenAiChat(target, model, body, signal);
}

export { speaksOpenAiChat };
export type { OpenAiChatBody };
