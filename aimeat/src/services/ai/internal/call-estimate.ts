/**
 * @file src/services/ai/internal/call-estimate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one planned AI call may cost, for every operation, before it runs: what the holds
 *   take while it runs (services/ai/node-key-hold.ts, services/ai/budget-hold.ts).
 *
 *   The catalogue's price comes first. An operation the catalogue has no price for used to be held at
 *   nothing, so speech, transcription, embeddings and many picture models ran side by side on the
 *   node's key with no limit between them. Now each has a rate of its own below, marked `priced:
 *   false`: such a rate holds money while the call runs and never refuses a call on its own, because
 *   it is a guess (security review portion 31, F-6857f5f329).
 * @structure CallEstimate · EstimatedPrice · UNNAMED_OUTPUT_TOKENS · audioSecondsOf · estimatedCallPrice ·
 *   inputPriceUsd
 * @usage
 *   const { usd, priced } = estimatedCallPrice(provider.type, model, 'speech', { characters: 420 });
 * @version-history
 *   v1.2.0 — 2026-12-23 — A WAV header counts only for an uncompressed format with values a recording can
 *     have (security review portion 38, F-0532fb638c).
 *   v1.1.0 — 2026-12-22 — A WAV header cannot make a recording longer than its bytes hold at the lowest
 *     speech rate (security review portion 31).
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31, F-6857f5f329, F-16d70d9927).
 */
import type { AiCapability } from '../../ai-record/types.js';
import { callCost, uncataloguedTextCost, type CallPrice } from '../../ai-catalog/price.js';

/** A call's size, as its caller knows it before the call. */
export interface CallEstimate {
  /** The prompt's own tokens: what the owner's price ceiling per call reads. */
  promptTokens?: number;
  /** The answer's length, when the call names one. */
  maxTokens?: number;
  /** Everything the call sends, in tokens (services/ai/call-size.ts). */
  inputTokens?: number;
  /** A transcription's length. `secondsGuessed` when it comes from the file's size and not its header. */
  seconds?: number;
  secondsGuessed?: boolean;
  /** The characters a speech call reads aloud. */
  characters?: number;
}

/** `priced: false` is a rate of this file and not a price anybody named: hold it, never refuse by it. */
export interface EstimatedPrice { usd: number; priced: boolean }

/** The answer's length held against the owner's limits when a call names none: a long normal answer.
 *  On the node's key the operator's limit is the length instead (nodeKeyOutputCap). */
export const UNNAMED_OUTPUT_TOKENS = 4_096;

/** The answer's length when only the input is priced. It is never sent to a provider. */
const NO_ANSWER_TOKENS = 0;

/** Input tokens of a call that says nothing about its size, as the planner always assumed. */
const UNKNOWN_INPUT_TOKENS = 1_024;
/** One picture: what the common models charge, and on the node's key the dearest of them. */
const PICTURE_USD = 0.04;
const PICTURE_ON_NODE_KEY_USD = 0.25;
/** One second of audio transcribed: three times the common rate of 0.006 USD a minute. */
const TRANSCRIPTION_USD_PER_SECOND = 0.0003;
/** One character read aloud: above the 15 to 30 USD a million characters most speech models charge. */
const SPEECH_USD_PER_CHARACTER = 0.0001;
/** A compressed voice recording's bytes a second, 32 kbit/s: a lower rate counts too few seconds,
 *  a music file's higher rate counts too many, which only holds more. */
const COMPRESSED_AUDIO_BYTES_PER_SECOND = 4_000;
/** The fewest bytes a second a WAV of speech has: 8 000 samples of 4 bits (telephone ADPCM). */
const LOWEST_WAV_BYTES_PER_SECOND = 4_000;
/** The WAV formats whose size is channels times rate times bits: PCM, float, A-law, mu-law, extensible. */
const SIZED_WAV_FORMATS: ReadonlySet<number> = new Set([1, 3, 6, 7, 0xfffe]);
/** The most a real recording's header says. */
const MOST_WAV_CHANNELS = 8;
const MOST_WAV_SAMPLE_RATE = 192_000;
const MOST_WAV_BITS = 32;

/**
 * A recording's length: read from a WAV header, guessed from the size for a compressed file. The
 * header is written by whoever sent the file (a voice message), and the length is what the call is
 * priced by, so a header that claims a lower rate than speech has counts at the lowest one: the
 * file's own bytes are the most seconds it can hold. A header that claims more than any recording has,
 * or a compressed format, says nothing about the length: it is guessed from the size.
 */
export function audioSecondsOf(data: Uint8Array): { seconds: number; secondsGuessed: boolean } {
  const tag = (from: number) => String.fromCharCode(...data.subarray(from, from + 4));
  if (data.length > 44 && tag(0) === 'RIFF' && tag(8) === 'WAVE' && tag(12) === 'fmt ') {
    const view = new DataView(data.buffer, data.byteOffset, data.byteLength);
    const [channels, rate, bits] = [view.getUint16(22, true), view.getUint32(24, true), view.getUint16(34, true)];
    const bytesPerSecond = channels * rate * (bits / 8);
    const plausible = SIZED_WAV_FORMATS.has(view.getUint16(20, true)) && channels <= MOST_WAV_CHANNELS
      && rate <= MOST_WAV_SAMPLE_RATE && bits <= MOST_WAV_BITS;
    if (plausible && bytesPerSecond > 0) return { seconds: (data.length - 44) / Math.max(bytesPerSecond, LOWEST_WAV_BYTES_PER_SECOND), secondsGuessed: false };
  }
  return { seconds: data.length / COMPRESSED_AUDIO_BYTES_PER_SECOND, secondsGuessed: true };
}

/** What one call of this size costs on this model, at most. A provider on this machine costs nothing. */
export function estimatedCallPrice(
  type: string, model: string, capability: AiCapability, est: CallEstimate = {}, opts: { onNodeKey?: boolean } = {},
): EstimatedPrice {
  if (type === 'local') return { usd: 0, priced: true };
  const orRate = (price: CallPrice, rateUsd: number, sure = true): EstimatedPrice =>
    price.costSource === 'none' ? { usd: rateUsd, priced: false } : { usd: price.costUsd, priced: sure };
  const input = est.inputTokens ?? est.promptTokens ?? UNKNOWN_INPUT_TOKENS;
  switch (capability) {
    case 'image':
      return orRate(callCost({ type, model, images: 1 }), opts.onNodeKey ? PICTURE_ON_NODE_KEY_USD : PICTURE_USD);
    case 'transcription': {
      const seconds = est.seconds ?? 0;
      return orRate(callCost({ type, model, seconds }), seconds * TRANSCRIPTION_USD_PER_SECOND, !est.secondsGuessed);
    }
    case 'speech': {
      const characters = est.characters ?? 0;
      return orRate(callCost({ type, model, characters }), characters * SPEECH_USD_PER_CHARACTER);
    }
    default: {
      const output = capability === 'embed' ? 0 : est.maxTokens ?? UNNAMED_OUTPUT_TOKENS;
      const price = callCost({ type, model, promptTokens: input, completionTokens: output });
      return price.costSource === 'catalog' ? { usd: price.costUsd, priced: true }
        : { usd: uncataloguedTextCost(type, model, input, output).costUsd, priced: false };
    }
  }
}

/** The part of a call's price its input alone costs: what a provider bills for a request it received
 *  and never finished answering. For a picture, a recording and speech the input is the whole price. */
export function inputPriceUsd(type: string, model: string, capability: AiCapability, est: CallEstimate = {}, opts: { onNodeKey?: boolean } = {}): number {
  return estimatedCallPrice(type, model, capability, { ...est, maxTokens: NO_ANSWER_TOKENS }, opts).usd;
}
