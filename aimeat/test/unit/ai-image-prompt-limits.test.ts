/**
 * @file test/unit/ai-image-prompt-limits.test.ts
 * @description The prompt limit per image model (services/ai/catalog/internal/image-prompt-limits.ts): a model's
 *   documented limit refuses a prompt above it and takes one at it, a model with no documented limit
 *   gets the default, the generation rules' directive counts against the model's limit, and a fallback
 *   model whose limit is shorter than the prompt is left out of the route.
 * @usage pnpm test -- ai-image-prompt-limits
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-image-prompt-limit-per-model-not-one-4-000-character-cap-for).
 */
import { describe, it, expect } from 'vitest';
import {
  DEFAULT_IMAGE_PROMPT_CHARS, MAX_IMAGE_PROMPT_CHARS, imagePromptLimitFor, fitImagePrompt,
} from '../../src/services/ai/catalog/internal/image-prompt-limits.js';
import { AiCompletionError } from '../../src/services/ai-record/errors.js';

const cand = (type: string, model: string) => ({ provider: { type }, model });

function refusal(fn: () => unknown): AiCompletionError {
  try { fn(); } catch (e) { if (e instanceof AiCompletionError) return e; throw e; }
  throw new Error('expected a refusal');
}

describe('the prompt limit of one image model', () => {
  it('MAI-Image 2.6 on OpenRouter takes 12 000 characters, documented, with its source and date', () => {
    const l = imagePromptLimitFor('openrouter', 'microsoft/mai-image-2.6');
    expect(l.chars).toBe(12000);
    expect(l.basis).toBe('documented');
    expect(l.url).toMatch(/^https:\/\/learn\.microsoft\.com\//);
    expect(l.checkedAt).toBe('2026-12-21');
  });

  it('a dated or a :batch variant gets its family\'s limit', () => {
    expect(imagePromptLimitFor('openrouter', 'microsoft/mai-image-2.7-flash').chars).toBe(12000);
    expect(imagePromptLimitFor('openrouter', 'openai/gpt-image-2.6-flare:batch').chars).toBe(32000);
    expect(imagePromptLimitFor('openai', 'gpt-image-1.5-2025-12-16').chars).toBe(32000);
  });

  it('a model with no documented limit, an unknown provider type and a missing model get the default 4 000', () => {
    for (const [type, id] of [['openrouter', 'bytedance-seed/seedream-4.5'], ['openai-compatible', 'microsoft/mai-image-2.6'], ['openrouter', undefined]] as const) {
      const l = imagePromptLimitFor(type, id);
      expect(l.chars).toBe(DEFAULT_IMAGE_PROMPT_CHARS);
      expect(l.basis).toBe('default');
    }
    expect(DEFAULT_IMAGE_PROMPT_CHARS).toBe(4000);
  });

  it('the bound before the model is known is the longest limit any model has', () => {
    expect(MAX_IMAGE_PROMPT_CHARS).toBe(32000);
  });
});

describe('fitting a prompt to the route', () => {
  const mai = cand('openrouter', 'microsoft/mai-image-2.6');
  const seedream = cand('openrouter', 'bytedance-seed/seedream-4.5');

  it('refuses a prompt one character over the model\'s limit, naming the model and the limit', () => {
    const e = refusal(() => fitImagePrompt(12001, 0, [mai]));
    expect(e.code).toBe('PROMPT_TOO_LONG');
    expect(e.status).toBe(400);
    expect(e.message).toContain('openrouter:microsoft/mai-image-2.6');
    expect(e.message).toContain('12000');
    expect(e.details).toMatchObject({ limit: 12000, basis: 'documented', model: 'openrouter:microsoft/mai-image-2.6', prompt_chars: 12001 });
  });

  it('takes a prompt at the model\'s limit', () => {
    expect(fitImagePrompt(12000, 0, [mai])).toEqual([mai]);
  });

  it('an unknown model falls back to the default: 4 001 refused, 4 000 taken', () => {
    const e = refusal(() => fitImagePrompt(4001, 0, [seedream]));
    expect(e.details).toMatchObject({ limit: 4000, basis: 'default' });
    expect(fitImagePrompt(4000, 0, [seedream])).toEqual([seedream]);
  });

  it('the generation rules\' directive counts against the limit, and the refusal says how much room is left', () => {
    const e = refusal(() => fitImagePrompt(11900, 102, [mai]));
    expect(e.details).toMatchObject({ limit: 12000, rules_chars: 102, prompt_limit: 11898 });
    expect(e.message).toContain('11898');
    expect(fitImagePrompt(11898, 102, [mai])).toEqual([mai]);
  });

  it('a fallback whose limit is shorter than the prompt is left out; the first model decides', () => {
    expect(fitImagePrompt(5000, 0, [mai, seedream])).toEqual([mai]);
    expect(fitImagePrompt(3000, 0, [mai, seedream])).toEqual([mai, seedream]);
    expect(refusal(() => fitImagePrompt(5000, 0, [seedream, mai])).details).toMatchObject({ limit: 4000 });
  });
});
