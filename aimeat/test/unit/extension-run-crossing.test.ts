/**
 * @file test/unit/extension-run-crossing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What crosses between an extension's sandbox thread and the node is bounded in both
 *   directions, in a real run (security review portion 86, reader G):
 *     - an argument that is an object is turned into text inside the sandbox, so the byte gate weighs
 *       what crosses (F-54b5ef2397 weighed it as nothing);
 *     - G-2: an answer counts until the thread has taken it, so the calls of a run whose script is busy
 *       wait instead of piling their answers up in the message queue.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-run-crossing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 86).
 */
import { describe, it, expect, vi } from 'vitest';
import { executeExtensionAction } from '../../src/services/extension/runtime.js';
import type { ExtensionCtx, ExtensionLimits } from '../../src/services/extension/runtime.js';
import { EXT_HOST_INFLIGHT_CHARS } from '../../src/services/extension/internal/host-byte-gate.js';
import { createAnswerGate } from '../../src/services/extension/internal/answer-gate.js';
import { createFetchGate, withFetchGate } from '../../src/services/extension/internal/host-bounds.js';

function makeCtx(memory: Partial<ExtensionCtx['memory']> = {}, overrides: Partial<ExtensionCtx> = {}): ExtensionCtx {
  return {
    memory: {
      get: async () => null, getVersioned: async () => null, set: async () => ({ ok: true, version: 1 }),
      search: async () => [], delete: async () => true, getPublic: async () => null, ...memory,
    },
    fetch: async () => ({ status: 200, ok: true, text: '', headers: {} }),
    wallet: {}, consent: {}, trust: {},
    caller: { gaii: 'alice@test-node', owner: 'alice', roles: ['owner'] }, config: {},
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    ...overrides,
  } as unknown as ExtensionCtx;
}
const limits = (o: Partial<ExtensionLimits> = {}): ExtensionLimits => ({ memoryMb: 64, timeoutMs: 20_000, maxApiCalls: 500, ...o });
const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

/** getPublic that holds its call for a moment and says how many characters it held at most. */
function holding() {
  let now = 0, most = 0, calls = 0;
  const getPublic = async (namespace: string): Promise<unknown> => {
    calls++; now += namespace.length; most = Math.max(most, now);
    try { await pause(300); return { chars: namespace.length }; } finally { now -= namespace.length; }
  };
  return { getPublic, most: () => most, calls: () => calls };
}

describe('an argument that is an object', () => {
  // One 4 M-character text behind toString(): the guest holds it once, each call that crosses copies it.
  const START_FORTY = `
      const all = [];
      for (let i = 0; i < 40; i++) all.push(ctx.memory.getPublic(big, 'k'));
      return { answers: (await Promise.all(all)).map(a => a.chars) };`;

  it('is weighed by the text it becomes, and every call answers', async () => {
    const h = holding();
    const out = await executeExtensionAction(`export default async (ctx) => {
      const S = 'QUFB'.repeat(1024 * 1024); const big = { toString: () => S };${START_FORTY}
    }`, makeCtx({ getPublic: h.getPublic }), {}, limits());
    expect(out).toEqual({ answers: Array.from({ length: 40 }, () => 4 * 1024 * 1024) });
    expect(h.most()).toBeLessThanOrEqual(EXT_HOST_INFLIGHT_CHARS);
  }, 60_000);

  it('does not cross when the script changes what the conversion uses', async () => {
    const h = holding();
    const out = await executeExtensionAction(`export default async (ctx) => {
      const S = 'QUFB'.repeat(1024 * 1024); const big = { toString: () => S };
      globalThis.String = () => big;
      Array.prototype[Symbol.iterator] = function* () { yield big; yield big; };
      Array.prototype.map = function () { return [big, big]; };
      const refused = [];
      for (let i = 0; i < 40; i++) refused.push(ctx.memory.getPublic('a', 'k').then(() => 'answered', e => '' + (e && e.message || e)));
      let last = '';
      for (let i = 0; i < 40; i++) last = await refused[i];
      return { last };
    }`, makeCtx({ getPublic: h.getPublic }), {}, limits());
    expect(h.most()).toBeLessThanOrEqual(EXT_HOST_INFLIGHT_CHARS);
    expect(out.last).toBe('ctx.memory.getPublic: argument 1 is of type object. Give it as text.');
  }, 60_000);

  it('runs its toString() as guest code: under the time limit, and a throw reaches the script', async () => {
    await expect(executeExtensionAction(
      `export default async (ctx) => { await ctx.memory.get({ toString() { for (;;) {} } }); return {}; }`,
      makeCtx(), {}, limits({ timeoutMs: 400 }))).rejects.toThrow(/interrupted|timed out/);
    const out = await executeExtensionAction(`export default async (ctx) => {
      try { await ctx.memory.get({ toString() { throw new Error('own error'); } }); return { said: null }; } catch (e) { return { said: e.message }; }
    }`, makeCtx(), {}, limits());
    expect(out).toEqual({ said: 'own error' });
  }, 30_000);

  it('USE KEPT: a number, a boolean, a list and an object with toString() arrive as the text they were; undefined is refused', async () => {
    const seen: unknown[] = [];
    const ctx = makeCtx({ get: async (key: string) => { seen.push(key); return null; } });
    const out = await executeExtensionAction(`export default async (ctx) => {
      for (const key of [42, 1.5, true, ['a', 'b'], { toString: () => 'named' }, 'plain']) await ctx.memory.get(key);
      try { await ctx.memory.get(undefined); return { said: null }; } catch (e) { return { said: String(e && e.message || e) }; }
    }`, ctx, {}, limits());
    expect(seen).toEqual(['42', '1.5', 'true', 'a,b', 'named', 'plain']);
    expect(out.said).toMatch(/^ctx\.memory\.get: argument 1 is undefined/);
  }, 30_000);
});

describe('the places of one run\'s host calls', () => {
  /** What a promise has settled to after the pending jobs ran, or 'waits'. */
  const now = async <T>(p: Promise<T>): Promise<T | 'waits'> => { await pause(0); return Promise.race([p, Promise.resolve('waits' as const)]); };

  it('no call starts while the posted answers hold the budget, and the end of the run lets every wait go', async () => {
    const gate = createAnswerGate(100);
    const first = (await gate.start('__notify'))!;
    const second = (await gate.start('__notify'))!;
    first.posted(150);
    const third = gate.start('__trust_getScore');
    expect(await now(third)).toBe('waits');
    first.took();
    expect(await now(third)).toMatchObject({ taken: expect.any(Promise) });
    second.posted(100);
    const fourth = gate.start('__memory_get');
    expect(await now(fourth)).toBe('waits');
    expect(await now(second.taken)).toBe('waits');
    gate.end();
    expect(await now(fourth)).toBeNull();
    expect(await now(second.taken)).toBeUndefined();
    expect(await now(gate.start('__fetch'))).toBeNull();
  });

  it('a fetch frees its slot at once when it fails, and when no sandbox waits for its answer', async () => {
    let n = 0;
    const fetch = withFetchGate(createFetchGate(1024 * 1024, 1), (async () => { if (++n === 1) throw new Error('refused'); return n; }) as unknown as ExtensionCtx['fetch']);
    let took: () => void = () => undefined;
    const taken = new Promise<void>(r => { took = r; });
    await expect(fetch('https://feed.example/', undefined, { taken })).rejects.toThrow('refused');
    expect(await fetch('https://feed.example/')).toBe(2);
    expect(await fetch('https://feed.example/', undefined, { taken })).toBe(3);
    const held = fetch('https://feed.example/');
    expect(await now(held)).toBe('waits');
    took();
    expect(await held).toBe(4);
  });
});

describe('answers a busy script has not taken', () => {
  /** Starts `n` calls together, stays busy for two seconds after the first answer, then waits for all. */
  const busy = (call: string, n: number): string => `export default async (ctx) => {
    let answered = 0; let spun = false;
    const all = [];
    for (let i = 0; i < ${n}; i++) all.push(${call}.then(() => {
      answered++;
      if (!spun) { spun = true; const until = Date.now() + 2000; while (Date.now() < until) {} }
    }));
    await Promise.all(all);
    return { answered };
  }`;
  /** A host function that counts how often it was called up to 1.5 s after the first call. */
  function counted<T>(answer: () => T) {
    let calls = 0; let whileBusy = -1;
    return {
      fn: async (): Promise<T> => {
        if (++calls === 1) setTimeout(() => { whileBusy = calls; }, 1500);
        await pause(1);
        return answer();
      },
      whileBusy: () => whileBusy, calls: () => calls,
    };
  }

  it('hold the slots of ctx.fetch: at most the slots start while the script is busy, and all 200 answer', async () => {
    const text = 'x'.repeat(100_000);
    const c = counted(() => ({ status: 200, ok: true, text, headers: {} }));
    const gate = createFetchGate(4 * 1024 * 1024);
    expect(gate.slots).toBe(32);
    const ctx = makeCtx({}, { fetch: withFetchGate(gate, c.fn as unknown as ExtensionCtx['fetch']) });
    expect(await executeExtensionAction(busy(`ctx.fetch('https://feed.example/' + i)`, 200), ctx, {}, limits())).toEqual({ answered: 200 });
    // The slots, and a few answers that were taken before the script turned busy.
    expect(c.whileBusy()).toBeGreaterThanOrEqual(32);
    expect(c.whileBusy()).toBeLessThanOrEqual(40);
    expect(c.calls()).toBe(200);
  }, 60_000);

  it('hold the turn of ctx.memory.search: the next one starts when the script has the answer', async () => {
    const c = counted(() => [{ key: 'a', value: 'x'.repeat(100_000) }]);
    expect(await executeExtensionAction(busy(`ctx.memory.search('a')`, 50), makeCtx({ search: c.fn as never }), {}, limits())).toEqual({ answered: 50 });
    expect(c.whileBusy()).toBeLessThanOrEqual(3);
    expect(c.calls()).toBe(50);
  }, 60_000);

  it('hold a place among the calls that read stored content, and all 300 answer', async () => {
    const c = counted(() => 'x'.repeat(100_000));
    expect(await executeExtensionAction(busy(`ctx.memory.get('k' + i)`, 300), makeCtx({ get: c.fn }), {}, limits())).toEqual({ answered: 300 });
    expect(c.whileBusy()).toBeLessThanOrEqual(24);
    expect(c.calls()).toBe(300);
  }, 60_000);

  it('USE KEPT: calls that wait long run together, whatever the reads wait for', async () => {
    let now = 0, most = 0;
    const ctx = makeCtx({}, { trust: { getScore: async () => { now++; most = Math.max(most, now); await pause(50); now--; return 1; } } } as never);
    const out = await executeExtensionAction(`export default async (ctx) => {
      const all = []; for (let i = 0; i < 60; i++) all.push(ctx.trust.getScore('a'));
      return { n: (await Promise.all(all)).length };
    }`, ctx, {}, limits());
    expect(out).toEqual({ n: 60 });
    expect(most).toBe(60);
  }, 30_000);

  it('USE KEPT: calls the script did not wait for are still made when it has ended', async () => {
    let calls = 0;
    const ctx = makeCtx({ get: async () => { calls++; await pause(2); return null; } });
    expect(await executeExtensionAction(
      `export default async (ctx) => { for (let i = 0; i < 60; i++) ctx.memory.get('k' + i); return { ended: true }; }`, ctx, {}, limits())).toEqual({ ended: true });
    expect(calls).toBe(60);
  }, 30_000);

  it('a stopped run starts no call that still waited, and the next run is untouched', async () => {
    let calls = 0;
    const ctx = makeCtx({ get: async () => { calls++; await pause(5); return null; } });
    const caller = new AbortController();
    setTimeout(() => caller.abort(), 700);
    await expect(executeExtensionAction(
      `export default async (ctx) => { for (let i = 0; i < 400; i++) ctx.memory.get('k' + i); for (;;) {} }`,
      ctx, {}, limits(), { signal: caller.signal })).rejects.toThrow('Extension run aborted');
    await pause(100);
    expect(calls).toBeLessThanOrEqual(24);
    expect(await executeExtensionAction(`export default async (ctx) => ({ v: await ctx.memory.get('k') })`, makeCtx({ get: async () => 'here' }), {}, limits())).toEqual({ v: 'here' });
  }, 30_000);
});
