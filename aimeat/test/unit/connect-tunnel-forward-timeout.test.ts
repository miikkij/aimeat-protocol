/**
 * @file connect-tunnel-forward-timeout.test.ts
 * @description How long the node waits for one forwarded tunnel call (forwardTimeoutMs in
 *   src/services/connect-tunnel/forward.ts). The setting holds for every path and for a client that
 *   asks nothing; only a forward of the LLM route that asks for longer gets it, capped at that
 *   route's own turn limit and never shorter than the setting.
 * @version-history
 *   v1.0.0 — 2026-12-01 — Written with the LLM-route ask (`timeout_ms`).
 */
import { describe, it, expect } from 'vitest';
import { forwardTimeoutMs } from '../../src/services/connect-tunnel/forward.js';
import { LLM_TURN_TIMEOUT_MS } from '../../src/services/ai/turn-timeout.js';

const SETTING = 30_000;

describe('forwardTimeoutMs', () => {
  it('keeps the setting for a client that asks nothing, on the LLM route too', () => {
    expect(forwardTimeoutMs(SETTING, '/v1/llm/chat/completions', undefined)).toBe(SETTING);
  });

  it('gives a forward of the LLM route what it asks, up to the route\'s turn limit', () => {
    expect(forwardTimeoutMs(SETTING, '/v1/llm/chat/completions', 120_000)).toBe(120_000);
    expect(forwardTimeoutMs(SETTING, '/v1/llm/chat/completions', LLM_TURN_TIMEOUT_MS * 10)).toBe(LLM_TURN_TIMEOUT_MS);
  });

  it('refuses the ask on every other path, including one that only starts with the same letters', () => {
    expect(forwardTimeoutMs(SETTING, '/v1/memory', 120_000)).toBe(SETTING);
    expect(forwardTimeoutMs(SETTING, '/v1/llmx/anything', 120_000)).toBe(SETTING);
    expect(forwardTimeoutMs(SETTING, '/v1/llm', 120_000)).toBe(SETTING);
  });

  it('never shortens the setting, and ignores an ask that is not a number', () => {
    expect(forwardTimeoutMs(SETTING, '/v1/llm/chat/completions', 1_000)).toBe(SETTING);
    expect(forwardTimeoutMs(SETTING, '/v1/llm/chat/completions', '600000')).toBe(SETTING);
    expect(forwardTimeoutMs(SETTING, '/v1/llm/chat/completions', Number.POSITIVE_INFINITY)).toBe(SETTING);
    expect(forwardTimeoutMs(SETTING, '/v1/llm/chat/completions', Number.NaN)).toBe(SETTING);
  });

  it('an operator setting above the turn limit stays as the operator set it', () => {
    expect(forwardTimeoutMs(900_000, '/v1/llm/chat/completions', 120_000)).toBe(900_000);
  });
});
