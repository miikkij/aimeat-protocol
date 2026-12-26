/**
 * @file test/unit/vocab-finto-cache-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The vocab-finto extension the node ships keeps one cache record of what Finto answered
 *   (src/data/builtin-extensions/vocab-finto.ts). Two defects, run here in the real sandbox over real
 *   SQLite storage, with Finto a stand-in (safeFetch, mocked).
 *
 *   THE CACHE WAS BOUNDED BY COUNT, NOT BYTES (F-07c4835a28). 200 searches of up to 100 rows each fit
 *   the count, and not the 1024 kB a value may hold: about ten broad searches with long labels pushed
 *   the record past it, the write threw QUOTA_EXCEEDED, and from then on every search or concept that
 *   was not cached failed for everybody on the node. Now the record is trimmed, oldest first, to a byte
 *   budget well under the value ceiling, and a failed cache write leaves the answer standing.
 *
 *   THE ANSWER TOLD WHAT OTHERS LOOKED UP (F-9811fe47db). The cache is one record for the whole node,
 *   and an answer carried `cached: true` when somebody had searched the same term in the last day or
 *   read the same concept. Now the answer carries no `cached` field.
 *
 *   KEPT: a repeated search is still answered from the cache, with no second call to Finto.
 * @usage cd aimeat && pnpm exec vitest run test/unit/vocab-finto-cache-bounds.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-07c4835a28 and F-9811fe47db).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { VOCAB_FINTO } from '../../src/data/builtin-extensions/vocab-finto.js';

/** What Finto answers next, and how many times it was asked. */
let calls = 0;
let answer: (url: string) => Response = () => new Response('{}');

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
  return { ...actual, safeFetch: vi.fn(async (url: string) => { calls++; return answer(String(url)); }) };
});

const { buildExtensionCtx } = await import('../../src/services/extension/internal/ctx.js');
const { executeExtensionAction } = await import('../../src/services/extension/runtime.js');

const config = loadConfig().config;
const limits = { memoryMb: 64, timeoutMs: 10_000, maxApiCalls: 30 };
const OWNER = 'ext:vocab-finto';
let storage: Storage;

/** A Finto search answer of `rows` concepts with labels of about `labelBytes` bytes (Finnish letters are two). */
const searchAnswer = (query: string, rows: number, labelBytes: number) => new Response(JSON.stringify({
  results: Array.from({ length: rows }, (_, i) => ({
    uri: `http://www.yso.fi/onto/yso/p${query}${i}`, prefLabel: `${query}-${i}-` + 'ä'.repeat(labelBytes / 2), lang: 'fi', vocab: 'yso',
  })),
}), { status: 200, headers: { 'content-type': 'application/json' } });

const run = (action: 'search' | 'concept', input: Record<string, unknown>, who = 'alice') => executeExtensionAction(
  VOCAB_FINTO.scripts[`${action}.js`],
  buildExtensionCtx({
    capabilities: { network: true, ai: false, email: false, payments: false, declared: true },
    config, storage: storage as never, extMemoryOwner: OWNER,
    caller: { gaii: `${who}@node-1`, owner: who, roles: ['owner'] }, extConfig: {}, logPrefix: '[ext:vocab-finto]',
  }),
  input, limits,
) as Promise<Record<string, unknown>>;

const storedBytes = async () => {
  const rec = await storage.getMemory(OWNER, 'cache');
  return rec ? Buffer.byteLength(JSON.stringify(rec.value), 'utf8') : 0;
};

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  calls = 0;
});

describe('vocab-finto: the cache stays under the value ceiling', () => {
  it('broad searches with long labels keep answering, and the cache record stays well under 1024 kB', async () => {
    const ceiling = config.memoryMaxValueSizeKb * 1024;
    answer = (url) => searchAnswer(new URL(url).searchParams.get('query')!.replace('*', ''), 100, 1200);
    for (let i = 0; i < 16; i++) {
      const out = await run('search', { query: `q${String.fromCharCode(97 + i)}`, limit: 100 });
      expect(out.error, `search ${i} answered ${JSON.stringify(out.error)}`).toBeUndefined();
      expect((out.results as unknown[]).length).toBe(100);
    }
    const bytes = await storedBytes();
    expect(bytes).toBeGreaterThan(0);
    expect(bytes).toBeLessThan(ceiling / 2);
    // The newest search is the one kept: asked again, it needs no call to Finto.
    const before = calls;
    const again = await run('search', { query: 'qp', limit: 100 });
    expect((again.results as unknown[]).length).toBe(100);
    expect(calls).toBe(before);
  });
});

describe('vocab-finto: an answer does not say what others looked up', () => {
  it('a search bob makes after alice made it carries no cached flag, and KEPT: it is answered from the cache', async () => {
    answer = (url) => searchAnswer(new URL(url).searchParams.get('query')!.replace('*', ''), 3, 20);
    const first = await run('search', { query: 'lintu' }, 'alice');
    expect((first.results as unknown[]).length).toBe(3);
    const asked = calls;
    const second = await run('search', { query: 'lintu' }, 'bob');
    expect(second.results).toEqual(first.results);
    expect(calls).toBe(asked);
    expect(second).not.toHaveProperty('cached');
    expect(first).not.toHaveProperty('cached');
  });

  it('a concept bob reads after alice read it carries no cached flag, and KEPT: it is answered from the cache', async () => {
    answer = (url) => {
      const u = new URL(url);
      if (u.pathname.endsWith('/label')) return new Response(JSON.stringify({ prefLabel: 'lintu' }), { status: 200 });
      return new Response(JSON.stringify({ broader: [], narrower: [] }), { status: 200 });
    };
    const uri = 'http://www.yso.fi/onto/yso/p4630';
    const first = await run('concept', { uri, langs: ['fi'] }, 'alice');
    expect((first.concept as { prefLabel: Record<string, string> }).prefLabel.fi).toBe('lintu');
    const asked = calls;
    const second = await run('concept', { uri, langs: ['fi'] }, 'bob');
    expect(second.concept).toEqual(first.concept);
    expect(calls).toBe(asked);
    expect(second).not.toHaveProperty('cached');
  });
});
