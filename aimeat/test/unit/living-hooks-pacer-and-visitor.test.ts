/**
 * @file test/unit/living-hooks-pacer-and-visitor.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pacing record of the living-hooks extension the node ships
 *   (src/data/builtin-extensions/living-hooks*.ts), run here in the real sandbox over real SQLite
 *   storage, with the far side a stand-in (safeFetch, mocked).
 *
 *   THE PACER WAS A READ THEN A WRITE WITH NO VERSION (F-1f25e3fa13). Calls at the same moment all read
 *   the same count and each wrote its own, so the 60 sends a minute that keep a document from
 *   hammering somebody's server were passed by as many calls as arrived together. Now the count is
 *   written on the version it was read at, and a call that loses reads again.
 *
 *   A VISITOR SHARED A LOCAL ACCOUNT'S RECORD (F-101037c414). The record's key flattened the caller's
 *   account, so a visitor from another node, `alice@corp-node`, and a local account named
 *   `alice-corp-node` had one record: one pace, and one ten-second read cache, so one got the body the
 *   other fetched with its own headers. Now a visitor's record has a key no local name can produce.
 *
 *   KEPT: a local account's record keeps its key (state.<name>), its sends count one by one, and a
 *   second read of one address inside ten seconds is answered from its cache.
 * @usage cd aimeat && pnpm exec vitest run test/unit/living-hooks-pacer-and-visitor.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-1f25e3fa13 and F-101037c414).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { loadConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { LIVING_HOOKS } from '../../src/data/builtin-extensions/living-hooks.js';

let fetches = 0;
let answer: () => Response = () => new Response('{"ok":true}', { status: 200 });

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
  return { ...actual, safeFetch: vi.fn(async () => { fetches++; return answer(); }) };
});

const { buildExtensionCtx } = await import('../../src/services/extension/internal/ctx.js');
const { executeExtensionAction } = await import('../../src/services/extension/runtime.js');

const config = loadConfig().config;
const limits = { memoryMb: 64, timeoutMs: 20_000, maxApiCalls: 30 };
const OWNER = 'ext:living-hooks';
let storage: Storage;

type Caller = { gaii: string; owner: string; roles: string[]; scopes?: string[] };
const alice: Caller = { gaii: 'alice@node-1', owner: 'alice', roles: ['owner'] };
const localNamesake: Caller = { gaii: 'alice-corp-node@node-1', owner: 'alice-corp-node', roles: ['owner'] };
const visitor: Caller = { gaii: 'alice@corp-node', owner: 'alice@corp-node', roles: ['federated'], scopes: ['memory:read', 'memory:write'] };

const run = (action: 'read' | 'send', input: Record<string, unknown>, caller: Caller) => executeExtensionAction(
  LIVING_HOOKS.scripts[`${action}.js`],
  buildExtensionCtx({
    capabilities: { network: true, ai: false, email: false, payments: false, declared: true },
    config, storage: storage as never, extMemoryOwner: OWNER, caller: caller as never,
    extConfig: { allow_hosts: ['feed.example'] }, logPrefix: '[ext:living-hooks]',
  }),
  input, limits,
) as Promise<Record<string, any>>;

const stateOf = async (key: string) => (await storage.getMemory(OWNER, key))?.value as Record<string, any> | undefined;

beforeEach(() => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  fetches = 0;
  answer = () => new Response('{"ok":true}', { status: 200 });
});

describe('living-hooks: the pacer holds when calls arrive together', () => {
  it('80 sends at once make at most 60 calls out, and the stored count is the calls made', async () => {
    const outs = await Promise.all(Array.from({ length: 80 }, (_, i) =>
      run('send', { url: 'https://feed.example/hook', body: { n: i } }, alice)));
    const sent = outs.filter(o => o.ok === true).length;
    expect(fetches).toBeLessThanOrEqual(60);
    expect(sent).toBe(fetches);
    for (const o of outs) if (o.ok !== true) expect(o.error?.code).toBe('RATE_LIMITED');
    expect((await stateOf('state.alice'))?.sends).toBe(fetches);
  }, 60_000);

  it('KEPT: sends one after another count one by one under the key state.<account>', async () => {
    for (let i = 0; i < 3; i++) {
      const out = await run('send', { url: 'https://feed.example/hook', body: { n: i } }, alice);
      expect(out).toMatchObject({ ok: true, status: 200 });
    }
    expect(fetches).toBe(3);
    expect((await stateOf('state.alice'))?.sends).toBe(3);
  });
});

describe('living-hooks: a visitor and a local account of a similar name have their own records', () => {
  it('the visitor does not get the body the local account fetched, and does not spend its pace', async () => {
    answer = () => new Response('{"for":"the local account"}', { status: 200 });
    const local = await run('read', { url: 'https://feed.example/value', path: 'for' }, localNamesake);
    expect(local.value).toBe('the local account');
    answer = () => new Response('{"for":"the visitor"}', { status: 200 });
    const far = await run('read', { url: 'https://feed.example/value', path: 'for' }, visitor);
    expect(far.value).toBe('the visitor');
    expect(fetches).toBe(2);
    await run('send', { url: 'https://feed.example/hook', body: { a: 1 } }, visitor);
    const localState = await stateOf('state.alice-corp-node');
    expect(localState?.reads).toBe(1);
    expect(localState?.sends ?? 0).toBe(0);
  });

  it('KEPT: a second read of one address inside ten seconds is answered from the account\'s own cache', async () => {
    answer = () => new Response('{"v":1}', { status: 200 });
    const first = await run('read', { url: 'https://feed.example/value', path: 'v' }, alice);
    answer = () => new Response('{"v":2}', { status: 200 });
    const second = await run('read', { url: 'https://feed.example/value', path: 'v' }, alice);
    expect(first.value).toBe(1);
    expect(second.value).toBe(1);
    expect(second.cached).toBe(true);
    expect(fetches).toBe(1);
  });
});
