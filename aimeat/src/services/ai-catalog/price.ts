/**
 * @file price.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one AI call cost, and what one model can do, from the model catalogue (System 2
 *   plan, V4; docs/internal/llmproviderintegrations/06, section 7). The order, strongest first:
 *   1. a local provider costs nothing;
 *   2. the charge the provider reported (OpenRouter's usage.cost) — `costSource: 'provider'`;
 *   3. the catalogue's price times the use (tokens, pictures, seconds, characters) — `'catalog'`,
 *      cited by the catalogue's snapshot id;
 *   4. the node's old price table (services/ai-catalog/llm-pricing.ts) — `'table'`, until the catalogue has been
 *      in production for a month;
 *   5. the fallback rate — `'estimate'` for text, and `'none'` for audio and images, whose units no
 *      guess can be trusted with;
 *   6. for an answered call (settledCost): what the call held while it ran, `'estimate'`, when somebody
 *      pays for the key. Recorded at $0, a paid picture or recording passed every limit there is.
 *   Anthropic, OpenAI, xAI and Mistral report no cost in their answers, so step 3 is the only exact
 *   price a direct provider's call has.
 * @structure CallUse · CallPrice · callCost · settledCost · cataloguedTextPrice · ledgerTextPrice ·
 *   uncataloguedTextCost · filledTokens · fallbackTextCostUsd · servesCapability · textPricePerMtok
 * @version-history
 *   2026-12-24 -- ledgerTextPrice: one price rule for a ledger row, also for a call counted under `other`.
 *   2026-12-23 -- cataloguedTextPrice: the catalogue step alone, for a call an agent reports (security
 *     review portion 38, coherence C4).
 *   2026-12-23 -- settledCost, the last step of an answered call; a picture is priced by the image tokens
 *     its answer reports, and a recording nobody measured by its tokens (security review portion 38,
 *     F-aac3d756a9).
 *   2026-12-22 -- filledTokens: token counts a provider left out are counted from the text, so such a
 *     call is not recorded at $0; the fallback rates are written once, here (security review portion
 *     31, C5 and remark 9).
 *   v1.2.0 -- 2026-10-27 -- uncataloguedTextCost: callCost's table-then-fallback steps for text, also
 *     read by the planner for a model the catalogue does not price (secaudit2026oct26).
 *   v1.1.0 — 2026-10-04 — `cachedPromptTokens`: the catalogue prices cached prompt tokens at its
 *     cache-read rate, not the input rate.
 *   v1.0.0 — 2026-09-28 — Initial (V4 of the System 2 plan).
 */
import { roundToMoneyScale } from '../../commerce/money.js';
import { priceUsd } from './llm-pricing.js';
import type { AiCapability, CostSource } from '../ai-record/types.js';
import { catalogModel, catalogSnapshot } from './store.js';
import type { CatalogModel } from './types.js';

/** What a text token costs when no provider, catalogue or table says: the node's one guess. */
const FALLBACK_IN_PER_TOKEN = 0.000005;
const FALLBACK_OUT_PER_TOKEN = 0.000015;

/** Text tokens at the fallback rates (services/ai/call-guards.ts estimateCostUsd). */
export function fallbackTextCostUsd(promptTokens: number, completionTokens: number): number {
  return promptTokens * FALLBACK_IN_PER_TOKEN + completionTokens * FALLBACK_OUT_PER_TOKEN;
}

/**
 * A call's token counts with the ones the provider left out filled in from the text itself, at about
 * four characters to a token. An OpenAI-compatible server may answer with no usage at all, or with 0
 * for a call that plainly read and wrote text; recorded as 0 tokens, such a call cost nothing in the
 * daily budget, the caps and the allowance, however large it was.
 */
export function filledTokens(
  reported: { promptTokens?: number; completionTokens?: number; totalTokens?: number },
  sent: { inputTokens: number; answerChars: number },
): { promptTokens: number; completionTokens: number; totalTokens: number } {
  const counted = (n: number | undefined): number => (fin(n) ? n : 0);
  const promptTokens = counted(reported.promptTokens) || sent.inputTokens;
  const completionTokens = counted(reported.completionTokens) || Math.ceil(sent.answerChars / 4);
  return { promptTokens, completionTokens, totalTokens: counted(reported.totalTokens) || promptTokens + completionTokens };
}

export interface CallUse {
  /** The provider type, and the model the provider says answered (or the one asked for). */
  type: string;
  model: string;
  /** The model asked for, tried when the answered id is not in the catalogue. */
  requestedModel?: string;
  /** The tokens the answer reports. For a picture the output ones are image tokens, and for a
   *  recording the input ones are audio tokens. */
  promptTokens?: number;
  /** How many of promptTokens the provider read from its prompt cache (prompt_tokens_details.cached_tokens). */
  cachedPromptTokens?: number;
  completionTokens?: number;
  images?: number;
  /** A recording's length; null when nobody measured it, which is no price per second of 0. */
  seconds?: number | null;
  characters?: number;
  /** The provider's own reported charge, when it gave one. */
  reported?: number;
}

export interface CallPrice { costUsd: number; costSource: CostSource; priceRef: string; exact: boolean }

const fin = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;

/** What the catalogue says this use cost, or undefined when it has no price for it. */
function fromCatalog(m: CatalogModel, u: CallUse): number | undefined {
  const p = m.price;
  /** What the answer's own token counts cost, or undefined when it has none or a rate is missing. */
  const byTokens = (inRate: number | undefined, outRate: number | undefined, counted: number | undefined): number | undefined =>
    (fin(counted) && counted > 0 && fin(inRate) && fin(outRate) ? ((u.promptTokens ?? 0) * inRate + (u.completionTokens ?? 0) * outRate) / 1e6 : undefined);
  if (u.images) return byTokens(p.inPerMtok, p.imageOutPerMtok, u.completionTokens) ?? (fin(p.perImage) ? p.perImage * u.images : undefined);
  if (u.seconds !== undefined) {
    if (u.seconds !== null && fin(p.transcriptionPerSecond)) return p.transcriptionPerSecond * u.seconds;
    return byTokens(p.audioInPerMtok ?? p.inPerMtok, p.outPerMtok, u.promptTokens);
  }
  if (u.characters !== undefined) return fin(p.speechPerChar) ? p.speechPerChar * u.characters : undefined;
  // A price for one direction only is no price for a call that used the other.
  if (!fin(p.inPerMtok) && (!fin(p.outPerMtok) || u.promptTokens)) return undefined;
  if (!fin(p.outPerMtok) && u.completionTokens) return undefined;
  // Cached prompt tokens at the cache-read rate (a tenth of the input rate on DeepSeek), when the
  // catalogue has one; priced as input they doubled the chat's recorded spend once caching hit
  // (hosted place, 2026-10-04: 0.0464 recorded against 0.0254 charged).
  const prompt = u.promptTokens ?? 0;
  const cached = Math.min(prompt, u.cachedPromptTokens ?? 0);
  const cacheRate = fin(p.cacheReadPerMtok) ? p.cacheReadPerMtok : (p.inPerMtok ?? 0);
  return ((prompt - cached) * (p.inPerMtok ?? 0) + cached * cacheRate + (u.completionTokens ?? 0) * (p.outPerMtok ?? 0)) / 1e6;
}

export function callCost(u: CallUse): CallPrice {
  if (u.type === 'local') return { costUsd: 0, costSource: 'none', priceRef: 'local', exact: true };
  if (fin(u.reported)) return { costUsd: u.reported, costSource: 'provider', priceRef: `provider:${u.type}`, exact: true };
  const m = catalogModel(u.type, u.model) ?? (u.requestedModel ? catalogModel(u.type, u.requestedModel) : undefined);
  const snapshot = catalogSnapshot();
  if (m && snapshot) {
    const c = fromCatalog(m, u);
    if (c !== undefined) return { costUsd: c, costSource: 'catalog', priceRef: snapshot, exact: false };
  }
  const textUse = !u.images && u.seconds === undefined && u.characters === undefined;
  if (textUse) return uncataloguedTextCost(u.type, u.model, u.promptTokens ?? 0, u.completionTokens ?? 0);
  return { costUsd: 0, costSource: 'none', priceRef: 'none', exact: false };
}

/**
 * What an answered call is recorded at: callCost, and when that knows no price, the amount the call
 * held while it ran, as an estimate. One rule for a picture, a recording and speech; call-run.ts
 * HeldCall.priceOf asks it with the call's own hold. A call on a key nobody pays for (a provider on
 * this machine, a server that needs no key) stays at 0.
 */
export function settledCost(u: CallUse, held: { usd: number; keyIsPaid: boolean }): CallPrice {
  const price = callCost(u);
  if (price.costSource !== 'none' || u.type === 'local' || !held.keyIsPaid) return price;
  return { costUsd: held.usd, costSource: 'estimate', priceRef: 'estimate', exact: false };
}

/**
 * What a text call an agent reports without a cost comes to at the catalogue's price, or null when the
 * catalogue has none: an unknown provider or model, a missing rate, or no token counts. The provider
 * is the report's own word; a model id may carry it as a prefix (`anthropic/claude-opus-5-5` reported
 * for anthropic), as LiteLLM names models. services/usage-metering/metering.ts asks this before the old table.
 */
export function cataloguedTextPrice(
  provider: string, model: string, promptTokens: number, completionTokens: number,
): { costUsd: number; priceRef: string } | null {
  const type = provider.trim().toLowerCase();
  const id = model.trim();
  const snapshot = catalogSnapshot();
  if (!snapshot || promptTokens + completionTokens <= 0) return null;
  const m = catalogModel(type, id) ?? (id.toLowerCase().startsWith(`${type}/`) ? catalogModel(type, id.slice(type.length + 1)) : undefined);
  if (!m || !servesCapability(m, 'text')) return null;
  const cost = fromCatalog(m, { type, model: m.id, promptTokens, completionTokens });
  return cost === undefined ? null : { costUsd: roundToMoneyScale(cost), priceRef: snapshot };
}

/**
 * The price of one text call in the usage ledger: the reported cost, then the catalogue's price as for
 * a call the node makes itself, then the old table. With no price anywhere the cost is null, never a
 * guess. services/usage-metering/metering.ts records with it, and services/usage-metering/reported-use.ts prices a call
 * under its own model's name before it counts the call under the common one.
 */
export function ledgerTextPrice(input: Parameters<typeof priceUsd>[0]): ReturnType<typeof priceUsd> {
  const catalogued = fin(input.providerCostUsd) || input.provider === 'local'
    ? null : cataloguedTextPrice(input.provider, input.model, input.promptTokens, input.completionTokens);
  return catalogued ?? priceUsd(input);
}

/**
 * What text tokens cost on a model the catalogue has no price for: the node's old table, then the
 * fallback rates. The last steps of callCost, and what the planner holds for such a model before the
 * call (route-plan.ts; secaudit2026oct26).
 */
export function uncataloguedTextCost(type: string, model: string, promptTokens: number, completionTokens: number): CallPrice {
  const table = priceUsd({ model, provider: type, promptTokens, completionTokens });
  if (fin(table.costUsd) && table.priceRef) return { costUsd: table.costUsd, costSource: 'table', priceRef: table.priceRef, exact: false };
  return { costUsd: fallbackTextCostUsd(promptTokens, completionTokens), costSource: 'estimate', priceRef: 'estimate', exact: false };
}

/** Whether a catalogued model serves a capability. */
export function servesCapability(m: CatalogModel, cap: AiCapability): boolean {
  const c = m.caps;
  switch (cap) {
    case 'text': return c.textIn && c.textOut;
    case 'vision': return c.imageIn && c.textOut;
    case 'files': return c.fileIn && c.textOut;
    case 'image': return c.imageOut;
    case 'speech': return c.speech;
    case 'transcription': return c.transcription;
    case 'embed': return c.embeddings;
  }
}

/** A text model's price per million tokens, input and output together, for ordering by price. */
export function textPricePerMtok(type: string, model: string): number | undefined {
  const m = catalogModel(type, model);
  if (!m || (!fin(m.price.inPerMtok) && !fin(m.price.outPerMtok))) return undefined;
  return (m.price.inPerMtok ?? 0) + (m.price.outPerMtok ?? 0);
}
