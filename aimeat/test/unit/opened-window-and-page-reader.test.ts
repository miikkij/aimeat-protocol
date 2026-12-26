/**
 * @file test/unit/opened-window-and-page-reader.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two decisions of the node's pages about somebody else's page (security review portion 82).
 *   The window a connect round opens at an outside service gets no handle on the page that opened it, and
 *   the page still sees a blocked window. A portfolio page reads with its owner's session only when the
 *   node said to the owner that it may, also when the owner signs in on the page itself.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/opened-window-and-page-reader.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 82).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('/js/services/auth.js', () => ({ getSession: () => null }));
vi.mock('/js/i18n.js', () => ({ t: (k: string) => k }));

const g = globalThis as any;
afterEach(() => { delete g.window; vi.resetModules(); });
// @ts-expect-error a browser module the node serves as it is, with no declaration file
const opener = async () => (await import('../../public/js/connect-window.js')).openConnectWindow as (url: string) => any;

describe('the window of a connect round', () => {
  it('is given back to the page and gets no handle on it, each round in a window of its own', async () => {
    const opened: any[] = [];
    g.window = { open: (...args: string[]) => { const win = { args, opener: 'the page', closed: false, close() { this.closed = true; } }; opened.push(win); return win; } };
    const open = await opener();
    expect(open('https://service.example/authorize')).toBe(opened[0]);
    open('https://service.example/again');
    expect(opened.map((w) => w.opener)).toEqual([null, null]);
    expect(opened.map((w) => w.closed)).toEqual([true, false]);
    expect(opened.map((w) => w.args[1])).toEqual(['_blank', '_blank']);
  });

  it('that the browser blocked is said so, and the next press tries again', async () => {
    let blocked = true;
    g.window = { open: () => (blocked ? null : { opener: 'the page', close() {} }) };
    const open = await opener();
    expect(open('https://service.example/authorize')).toBeNull();
    blocked = false;
    expect(open('https://service.example/authorize')).not.toBeNull();
  });

  it('is opened by the helper in every place that starts a round', () => {
    for (const file of ['public/views/profile/access-tab/connections.js', 'public/views/profile/email-tab.js', 'src/static/sdk-libs/connect/index.js']) {
      const source = readFileSync(fileURLToPath(new URL(`../../${file}`, import.meta.url)), 'utf8');
      expect(source, file).toContain('openConnectWindow(url)');
      expect(source, file).not.toContain('window.open(');
    }
  });
});

describe('with whose session a portfolio page reads', () => {
  // @ts-expect-error a browser module the node serves as it is, with no declaration file
  const reader = async () => (await import('../../public/views/portfolio/shared.js')).readerFor as (data: object, session: object | null) => object | null;
  const alice = { ghii: 'alice@n1', owner: 'alice', jwt: 'a' };
  const bob = { ghii: 'bob@n1', owner: 'bob', jwt: 'b' };
  const page = { owner_gaiis: ['alice@n1', 'claude#alice@n1'] };

  it('the owner\'s, only when the node told the owner that it may', async () => {
    const readerFor = await reader();
    expect(readerFor({ ...page, viewer_reads_memory: true }, alice)).toBe(alice);
    expect(readerFor({ ...page, viewer_reads_memory: false }, alice)).toBeNull();
    // Read before the owner signed in on the page: the node said nothing about the owner.
    expect(readerFor(page, alice)).toBeNull();
    expect(readerFor(page, { ...alice, ghii: null })).toBeNull();
  });

  it('a visitor\'s own, as before, and nobody\'s when signed out', async () => {
    const readerFor = await reader();
    expect(readerFor(page, bob)).toBe(bob);
    expect(readerFor(page, { ...bob, ghii: 'alice@n2' })).toEqual({ ...bob, ghii: 'alice@n2' });
    expect(readerFor(page, null)).toBeNull();
  });
});
