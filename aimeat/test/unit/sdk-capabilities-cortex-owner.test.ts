/**
 * @file test/unit/sdk-capabilities-cortex-owner.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.capabilities.invoke() on a cortex capability, by the account that owns it. The
 *   signed-in person's own cortex, the app owner's and one that came with the node load as before. A
 *   cortex of another account loads and runs only when the app names that account, or when the page
 *   already loaded the library itself.
 * @version-history
 *   v1.0.0 - 2026-12-25 - Initial (security review portion 56).
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';

const appended: string[] = [];
let scripts: Array<{ src: string }> = [];
let block: string | null = null;
let record: Record<string, unknown> = {};
let ran: unknown[] = [];
let invoke: (id: string, input?: unknown, opts?: Record<string, unknown>) => Promise<unknown>;

const ID = 'cortex:widgets:drawWidget';

beforeAll(async () => {
  const g = globalThis as Record<string, any>;
  g.location = { origin: 'https://notes.apps.node.test', protocol: 'https:', href: 'https://notes.apps.node.test/' };
  g.self = g;
  g.__AIMEAT_SDK_CFG__ = { nodeId: 'node.test', baseUrl: 'https://node.test' };
  g.document = {
    get scripts() { return scripts; },
    querySelector: () => null,
    getElementById: (id: string) => (id === 'aimeat-app-ref' && block ? { textContent: block } : null),
    createElement: () => ({}),
    head: {
      appendChild(s: { src: string; onload?: () => void }) {
        appended.push(s.src);
        g.drawWidget = async (input: unknown) => { ran.push(input); return 'drawn'; };
        queueMicrotask(() => s.onload?.());
      },
    },
  };
  g.window = g;
  g.window.AIMEAT = {
    auth: { getSession: () => ({ ghii: 'alice@node.test', fetch: async () => ({ ok: true, data: record }) }) },
  };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/capabilities/index.js');
  invoke = g.window.AIMEAT.capabilities.invoke;
});

beforeEach(() => {
  appended.length = 0;
  scripts = [];
  block = null;
  ran = [];
  delete (globalThis as Record<string, any>).drawWidget;
});

let file = 0;
/** A record of `ownerGhii`; each has its own file, because a loaded library is loaded once per page. */
function cortexOf(ownerGhii: string) {
  file += 1;
  record = {
    id: ID, ownerGhii, source: { type: 'cortex', ref: 'cortex:widgets' },
    usage: `await loadScript('/v1/cortex/widgets/libs/w${file}.js')`, exports: [{ name: 'drawWidget' }],
  };
  return `https://notes.apps.node.test/v1/cortex/widgets/libs/w${file}.js`;
}

describe('capabilities.invoke by the owner of the cortex', () => {
  it('a cortex of another account is neither loaded nor called, and the error names the account', async () => {
    cortexOf('mallory@node.test');
    await expect(invoke(ID, { n: 1 })).rejects.toMatchObject({
      code: 'CORTEX_OF_ANOTHER_ACCOUNT', owner: 'mallory@node.test', message: expect.stringContaining('mallory'),
    });
    expect(appended).toEqual([]);
    expect(ran).toEqual([]);
  });

  it('it runs when the app names the account, bare or with its node', async () => {
    const first = cortexOf('mallory@node.test');
    expect(await invoke(ID, { n: 1 }, { owner: 'mallory' })).toBe('drawn');
    const second = cortexOf('mallory@node.test');
    expect(await invoke(ID, { n: 2 }, { owner: 'mallory@node.test' })).toBe('drawn');
    expect(appended).toEqual([first, second]);
    expect(ran).toEqual([{ n: 1 }, { n: 2 }]);
  });

  it('naming one account does not open another', async () => {
    cortexOf('mallory@node.test');
    await expect(invoke(ID, {}, { owner: 'bob' })).rejects.toMatchObject({ code: 'CORTEX_OF_ANOTHER_ACCOUNT' });
    cortexOf('bob@other.test');
    await expect(invoke(ID, {}, { owner: 'bob' })).rejects.toMatchObject({ code: 'CORTEX_OF_ANOTHER_ACCOUNT' });
    expect(appended).toEqual([]);
  });

  it('it runs when the page loaded the library itself', async () => {
    const url = cortexOf('mallory@node.test');
    scripts = [{ src: url + '?v=2' }];
    (globalThis as Record<string, any>).drawWidget = async (input: unknown) => { ran.push(input); return 'mine'; };
    await invoke(ID, { n: 3 });
    expect(ran).toEqual([{ n: 3 }]);
  });

  it.each([
    ['the signed-in person', 'alice@node.test'],
    ['an agent of the signed-in person', 'helper#alice@node.test'],
    ['the node, for a bundled cortex', 'system@node.test'],
    ['the operator, for a record with no installer', 'operator@node.test'],
  ])('a cortex of %s runs with nothing named', async (_who, owner) => {
    const url = cortexOf(owner);
    expect(await invoke(ID, { n: 4 })).toBe('drawn');
    expect(appended).toEqual([url]);
  });

  it('a cortex of the account that owns the app runs with nothing named', async () => {
    block = JSON.stringify({ owner: 'carol', app_id: 'board.html' });
    const url = cortexOf('carol@node.test');
    expect(await invoke(ID, { n: 5 })).toBe('drawn');
    expect(appended).toEqual([url]);
  });
});
