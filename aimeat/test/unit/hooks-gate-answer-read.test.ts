/**
 * @file hooks-gate-answer-read.test.ts
 * @description What a gate hook does with the BODY of a 2xx answer (src/services/hooks/hooks.ts,
 *   executeHooks). A body that breaks off, that is larger than the node reads, or that is a JSON
 *   object the node cannot parse is an answer the node did not get, and a gate without an answer
 *   refuses (security review portion 66, F-a165048d1e). A `reason` that is not text, or a very long
 *   one, never reaches the caller as it came (F-18251ee03e). An empty body and a plain text body keep
 *   meaning yes, and a hook that only tells never blocks.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hooks-gate-answer-read.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

let answer: () => Response = () => new Response('{}');

vi.mock('../../src/utils/url-validator.js', () => ({
  validateOutboundUrl: vi.fn(async () => ({ valid: true })),
  safeFetch: vi.fn(async () => answer()),
}));
vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { executeHooks, HOOK_NAMES } from '../../src/services/hooks/hooks.js';
import { readHookRuns } from '../../src/services/hooks/internal/hook-log.js';
import type { AimeatConfig, HookName } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const REF = 'check#bot#alice@node';
const cfg = (hook: HookName): AimeatConfig => ({
  nodeId: 'aimeat-local-001-dev',
  extensionHooks: Object.fromEntries(HOOK_NAMES.map((n) => [n, n === hook ? [REF] : []])),
} as unknown as AimeatConfig);

function fakeStorage(): Storage {
  const memory = new Map<string, { value: unknown }>();
  return {
    listActions: async () => [{ id: 'check', providerGaii: 'bot#alice@node', displayName: 'Allowlist check', webhookUrl: 'https://hooks.example/check' }],
    getMemory: async (_o: string, key: string) => memory.get(key) ?? null,
    setMemory: async (rec: { key: string; value: unknown }) => { memory.set(rec.key, { value: rec.value }); },
  } as unknown as Storage;
}

/** Run one hook against the current `answer`, and give the outcome with its log row. */
async function run(hook: HookName = 'pre_owner_registration') {
  const storage = fakeStorage();
  const result = await executeHooks(cfg(hook), storage, hook, { name: 'dave' });
  const [row] = await readHookRuns(storage);
  return { result, row };
}

/** A body that sends its first part and then fails, as a connection that breaks off does. */
const brokenOff = (first: string) => () => new Response(new ReadableStream({
  start(controller) { controller.enqueue(new TextEncoder().encode(first)); },
  pull(controller) { controller.error(new Error('terminated')); },
}), { status: 200 });

beforeEach(() => { answer = () => new Response('{}'); });

describe('a gate whose 2xx answer the node could not read', () => {
  it('refuses when the body breaks off before it is complete', async () => {
    answer = brokenOff('{"allowed": fal');
    const { result, row } = await run();
    expect(result.allowed).toBe(false);
    expect(result.reason).toContain('failed to execute');
    expect(row).toMatchObject({ answer: 'no_answer', allowed: false });
  });

  it('refuses when the body is larger than the node reads', async () => {
    answer = () => new Response(JSON.stringify({ pad: 'x'.repeat(300 * 1024), allowed: false }));
    const { result, row } = await run();
    expect(result.allowed).toBe(false);
    expect(row).toMatchObject({ answer: 'no_answer', allowed: false });
  });

  it('refuses when the body is a JSON object that does not parse', async () => {
    answer = () => new Response('{"allowed": false, "reason": "not on the "list""}');
    const { result, row } = await run();
    expect(result.allowed).toBe(false);
    expect(row).toMatchObject({ answer: 'no_answer', allowed: false });
  });

  it('refuses a JSON null, as it always has', async () => {
    answer = () => new Response('null');
    expect((await run()).result.allowed).toBe(false);
  });
});

describe('the reason a gate gives', () => {
  for (const reason of [{ html: 'x' }, ['a'], 42, '', '   ']) {
    it(`is the node's own sentence when it is ${JSON.stringify(reason)}`, async () => {
      answer = () => new Response(JSON.stringify({ allowed: false, reason }));
      const { result, row } = await run();
      expect(result).toMatchObject({ allowed: false, reason: `Hook action "${REF}" denied` });
      expect(row.reason).toBe(`Hook action "${REF}" denied`);
    });
  }

  it('is cut to 200 characters in the answer and in the log', async () => {
    answer = () => new Response(JSON.stringify({ allowed: false, reason: 'r'.repeat(5000) }));
    const { result, row } = await run();
    expect(result.reason).toBe('r'.repeat(200));
    expect(row.reason).toBe('r'.repeat(200));
  });

  it('is passed on as written when it is a sentence', async () => {
    answer = () => new Response(JSON.stringify({ allowed: false, reason: 'Ask Alice for an invitation first' }));
    expect((await run()).result.reason).toBe('Ask Alice for an invitation first');
  });
});

describe('what keeps meaning yes', () => {
  const yes: Array<[string, () => Response]> = [
    ['a 204 with no body', () => new Response(null, { status: 204 })],
    ['a 200 with an empty body', () => new Response('')],
    ['a plain text body', () => new Response('OK')],
    ['a JSON object without allowed', () => new Response('{"ok":true}')],
    ['a JSON object that says allowed', () => new Response('\uFEFF{"allowed":true}')],
  ];
  for (const [name, make] of yes) {
    it(name, async () => {
      answer = make;
      const { result, row } = await run();
      expect(result.allowed).toBe(true);
      expect(row).toMatchObject({ answer: 'ok', allowed: true });
    });
  }

  it('a hook that only tells is not stopped, nor logged as failed, by a body that breaks off', async () => {
    answer = brokenOff('{"al');
    const { result, row } = await run('post_owner_registration');
    expect(result.allowed).toBe(true);
    expect(row).toMatchObject({ answer: 'ok', allowed: true });
  });
});
