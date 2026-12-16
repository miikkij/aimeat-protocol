/**
 * @file test/unit/wish-rail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a wish typed on the front page goes after sign-in (public/js/wish-rail.js): the
 *   chat while the chat answers, the home while it does not, and nothing at all for an empty wish.
 *   On a node with the chat off the person landed on "the chat is off on this server" and the wish
 *   was gone (decided 2026-11-28, Jouni).
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-11-28 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
// @ts-expect-error a browser module under public/ with no declaration file
import { WISH_KEY, readWish, clearWish, chatAnswers, wishLanding } from '../../public/js/wish-rail.js';

/** A sessionStorage stand-in. */
function store(initial: Record<string, string> = {}) {
  const m = new Map(Object.entries(initial));
  return {
    getItem: (k: string) => (m.has(k) ? m.get(k)! : null),
    setItem: (k: string, v: string) => { m.set(k, v); },
    removeItem: (k: string) => { m.delete(k); },
    has: (k: string) => m.has(k),
  };
}
const page = (name: string) => readFileSync(join(__dirname, '..', '..', 'public', name), 'utf-8');

describe('where the wish lands', () => {
  it('goes to the chat while the chat answers, as before', async () => {
    expect(await wishLanding(async () => ({ state: 'ready', enabled: true }))).toBe('/v1/chat');
    // A node older than `state` says only `enabled`.
    expect(await wishLanding(async () => ({ enabled: true }))).toBe('/v1/chat');
  });

  it('goes to the home while the chat cannot answer', async () => {
    for (const state of ['no_agent', 'agent_down', 'no_ai']) {
      expect(await wishLanding(async () => ({ state, enabled: state !== 'no_agent' }))).toBe('/v1/home');
    }
    expect(await wishLanding(async () => ({ enabled: false }))).toBe('/v1/home');
  });

  it('keeps the old path when the status cannot be read', async () => {
    expect(await wishLanding(async () => { throw new Error('offline'); })).toBe('/v1/chat');
    expect(await wishLanding(async () => null)).toBe('/v1/chat');
  });

  it('reads chatAnswers the way the chat page does', () => {
    expect(chatAnswers({ state: 'ready' })).toBe(true);
    expect(chatAnswers({ state: 'no_ai', enabled: true })).toBe(false);
    expect(chatAnswers(null)).toBe(false);
  });
});

describe('the wish in the tab', () => {
  it('is the sentence the front page stored, trimmed', () => {
    expect(readWish(store({ [WISH_KEY]: '  Haluan sovelluksen, jolla asiakkaat varaavat ajan ' })))
      .toBe('Haluan sovelluksen, jolla asiakkaat varaavat ajan');
  });

  it('an empty or blank wish carries nothing', () => {
    expect(readWish(store())).toBe('');
    expect(readWish(store({ [WISH_KEY]: '   ' }))).toBe('');
    expect(readWish(null as any)).toBe('');
  });

  it('a storage that refuses reads as no wish', () => {
    expect(readWish({ getItem: () => { throw new Error('denied'); } })).toBe('');
  });

  it('is gone once the person removes it', () => {
    const s = store({ [WISH_KEY]: 'x' });
    clearWish(s);
    expect(s.has(WISH_KEY)).toBe(false);
  });
});

describe('the pages that use it', () => {
  it('the front page forwards a waiting wish through wishPath, never straight to the chat', () => {
    const landing = page('views/landing.js');
    expect(landing).toContain('if (hasStoredWish()) { wishPath().then((path) => navigate(path)); return true; }');
    expect(page('views/landing-doors.js')).toContain("wishLanding(() => apiGet('/v1/chat/status')");
    expect(page('views/landing-v2.js')).toContain('if (hasJwt()) { wishPath().then((path) => navigate(path)); return; }');
  });

  it('the home draws the wish first, and the importmap names the module', () => {
    expect(page('views/home/index.js')).toContain('<${WishTask} connected=${connected} journey=${journey} />');
    expect(page('spa.html')).toContain('"/js/wish-rail.js": "/js/wish-rail.js"');
  });
});
