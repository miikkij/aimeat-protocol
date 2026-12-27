/**
 * @file image-prompt-limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a prompt each image model takes, in characters, with the source of the number
 *   and the date it was read. One table for the whole node: generateForOwner (services/ai/image.ts)
 *   refuses a prompt over the chosen model's limit, the model catalogue (catalog/query.ts modelView)
 *   shows it as `limits.prompt`, and the capability answer (services/ai/capabilities.ts) gives it for
 *   the image model a call would use, so an app fits its prompt to that model.
 *
 *   WHY A TABLE AND NOT THE CATALOGUE'S CONTEXT. OpenRouter's context size is in tokens and says how
 *   much the provider accepts, not how much of a prompt an image model uses: MAI-Image is listed at a
 *   4 096-token context where Microsoft documents 32 000 tokens, and Qwen Image at 65 536 where Alibaba
 *   recommends at most 4 500. OpenRouter's endpoint list gives no prompt limit (max_prompt_tokens is
 *   null for every image model, read 2026-12-21). So the number comes from the model maker's own API
 *   documentation, read by hand, and a model with no documented limit gets the node default.
 *
 *   HOW A NUMBER IS MADE. A limit documented in characters is used as it is. A limit in tokens is
 *   turned into characters at CHARS_PER_TOKEN, which is below the 4 characters an English token holds
 *   on average, so a Finnish or punctuated prompt still fits. When a maker's token limit and
 *   OpenRouter's context disagree for a model reached through OpenRouter, the smaller one counts,
 *   because either one can be the place a prompt is cut. The result is rounded down to a round number.
 *   Each entry says which of these it was. The record of the reading, with every source and the
 *   conflicts between them, is the Platform Development Notes document "Image prompt limits per model".
 *
 *   MATCHING. An entry names a provider type and a pattern of model ids, so a dated or a `:batch`
 *   variant of a model gets its family's limit. The first entry that matches wins.
 * @structure CHARS_PER_TOKEN · DEFAULT_IMAGE_PROMPT_CHARS · MAX_IMAGE_PROMPT_CHARS · ImagePromptLimit ·
 *   imagePromptLimitFor() · fitImagePrompt() · promptLimitView()
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial: the limit per image model replaces the one 4 000-character bound
 *     for every model (wish-image-prompt-limit-per-model-not-one-4-000-character-cap-for).
 */
import { AiCompletionError } from '../../../ai-record/errors.js';

/** Characters per token when a maker documents a limit in tokens. English averages about 4. */
export const CHARS_PER_TOKEN = 3;

/** The limit of an image model with no documented one: the bound every model had before 2026-12-21. */
export const DEFAULT_IMAGE_PROMPT_CHARS = 4000;

/** What one documented limit is and where it was read. */
export interface ImagePromptLimit {
  /** The longest prompt, in characters, that reaches the model whole. */
  chars: number;
  /** `documented`: read from the maker's or a host's API documentation. `default`: nothing documented. */
  basis: 'documented' | 'default';
  /** One sentence: what the source says and how the number was made from it. */
  source: string;
  /** The page the number was read from. */
  url?: string;
  /** ISO date the source was read. */
  checkedAt?: string;
}

interface Entry extends ImagePromptLimit {
  type: string;
  ids: RegExp;
}

const CHECKED = '2026-12-21';

const TABLE: readonly Entry[] = [
  {
    type: 'openai', ids: /^(gpt-image|chatgpt-image)/, chars: 32000, basis: 'documented', checkedAt: CHECKED,
    url: 'https://developers.openai.com/api/reference/resources/images/methods/generate',
    source: 'OpenAI: "The maximum length is 32000 characters for the GPT image models."',
  },
  {
    type: 'openrouter', ids: /^openai\/gpt-image/, chars: 32000, basis: 'documented', checkedAt: CHECKED,
    url: 'https://developers.openai.com/api/reference/resources/images/methods/generate',
    source: 'OpenAI: 32 000 characters for the GPT image models; OpenRouter lists a 400 000-token context.',
  },
  {
    type: 'openrouter', ids: /^microsoft\/mai-image-/, chars: 12000, basis: 'documented', checkedAt: CHECKED,
    url: 'https://learn.microsoft.com/azure/foundry/foundry-models/how-to/use-foundry-models-mai',
    source: 'Microsoft: a 32 000-token prompt; OpenRouter lists a 4 096-token context, the smaller one, at 3 characters a token.',
  },
  {
    type: 'openrouter', ids: /^minimax\/minimax-h3-image/, chars: 12000, basis: 'documented', checkedAt: CHECKED,
    url: 'https://platform.minimax.io/docs/api-reference/image-generation-h3-generations',
    source: 'MiniMax: at most 32 000 characters, of which the model reads about the first 4 096 tokens; OpenRouter lists a 4 096-token context. 4 096 tokens at 3 characters a token.',
  },
  {
    type: 'openrouter', ids: /^qwen\/qwen-image-(2\.1|3)/, chars: 13500, basis: 'documented', checkedAt: CHECKED,
    url: 'https://help.aliyun.com/en/model-studio/qwen-image-generation-and-editing-api-reference',
    source: 'Alibaba: a recommended maximum of 4 500 tokens for Qwen Image 3.0 and 2.1, at 3 characters a token.',
  },
  {
    type: 'openrouter', ids: /^sourceful\/riverflow-v2\.5-/, chars: 24000, basis: 'documented', checkedAt: CHECKED,
    url: 'https://runware.ai/docs/models/sourceful-riverflow-2-5-fast.md',
    source: 'Runware, a host of Sourceful\'s Riverflow 2.5: prompt at most 24 000; Sourceful publishes no limit of its own. OpenRouter lists a 32 768-token context.',
  },
];

/** The longest limit any image model has: the bound a prompt meets before the model is known. */
export const MAX_IMAGE_PROMPT_CHARS = Math.max(DEFAULT_IMAGE_PROMPT_CHARS, ...TABLE.map(e => e.chars));

const DEFAULT_LIMIT: ImagePromptLimit = {
  chars: DEFAULT_IMAGE_PROMPT_CHARS, basis: 'default',
  source: 'No documented prompt limit was found for this model; the node default applies.',
};

/**
 * The prompt limit of one image model. `type` is the provider type the call goes through
 * (openrouter, openai, ...), `modelId` the id that provider uses.
 */
export function imagePromptLimitFor(type: string | undefined, modelId: string | undefined): ImagePromptLimit {
  if (!type || !modelId) return DEFAULT_LIMIT;
  const hit = TABLE.find(e => e.type === type && e.ids.test(modelId));
  if (!hit) return DEFAULT_LIMIT;
  return {
    chars: hit.chars, basis: hit.basis, source: hit.source,
    ...(hit.url ? { url: hit.url } : {}), ...(hit.checkedAt ? { checkedAt: hit.checkedAt } : {}),
  };
}

/**
 * The route a prompt of `promptChars` characters can take. `rulesChars` is what the generation rules
 * add after the caller's prompt (services/ai-record/gen-rules.ts directiveText, with its separator): the model
 * receives both, so both count against its limit. The first candidate is the model the call chose and
 * decides: a prompt over its limit is refused 400 PROMPT_TOO_LONG, naming the model and the limit,
 * rather than moved to another model. A fallback whose limit is shorter than the prompt is left out,
 * so a fallback never cuts the prompt either.
 */
export function fitImagePrompt<C extends { provider: { type: string }; model: string }>(
  promptChars: number, rulesChars: number, candidates: C[],
): C[] {
  const first = candidates[0];
  if (!first) return candidates;
  const limit = imagePromptLimitFor(first.provider.type, first.model);
  const total = promptChars + rulesChars;
  if (total > limit.chars) {
    const model = `${first.provider.type}:${first.model}`;
    const room = Math.max(0, limit.chars - rulesChars);
    const rules = rulesChars > 0
      ? ` The generation rules in force add ${rulesChars} characters, so the prompt may be at most ${room}.`
      : '';
    const basis = limit.basis === 'default' ? ' No limit is documented for this model, so the node default applies.' : '';
    throw new AiCompletionError('PROMPT_TOO_LONG', 400,
      `Prompt is ${promptChars} characters; ${model} takes at most ${limit.chars}.${rules}${basis}`,
      {
        model, limit: limit.chars, basis: limit.basis, prompt_chars: promptChars,
        ...(rulesChars > 0 ? { rules_chars: rulesChars, prompt_limit: room } : {}),
        source: limit.source, ...(limit.url ? { url: limit.url } : {}),
      });
  }
  return candidates.filter((c, i) => i === 0 || total <= imagePromptLimitFor(c.provider.type, c.model).chars);
}

/** The limit as the catalogue and the capability answer show it. */
export function promptLimitView(limit: ImagePromptLimit): Record<string, unknown> {
  return {
    chars: limit.chars, basis: limit.basis, source: limit.source,
    ...(limit.url ? { url: limit.url } : {}), ...(limit.checkedAt ? { checked_at: limit.checkedAt } : {}),
  };
}
