/**
 * @file test/unit/page-start-next-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Explain this page to me" (public/components/PageStart.js) puts the person's role from
 *   their profile.explain record into the prompt. A log out and another person's sign-in need no page
 *   load, so the record is kept for the person it was read for and is read again for the next one.
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 82).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const now = vi.hoisted(() => ({ who: null as string | null, reads: 0, fail: false, late: null as null | Promise<void> }));
vi.mock('/js/services/auth.js', () => ({ getGhii: () => now.who, hasSession: () => !!now.who, getSession: () => (now.who ? { ghii: now.who } : null) }));
vi.mock('/js/services/memory.js', () => ({
  getMemory: async () => {
    const who = now.who;
    now.reads++;
    if (now.late) await now.late;
    if (now.fail) throw new Error('offline');
    return { data: { value: { role: `role of ${who}` } } };
  },
}));
vi.mock('/js/i18n.js', () => ({ t: (k: string) => k, getLocale: () => 'en' }));
vi.mock('/js/swallowed.js', () => ({ swallowed: () => {} }));
vi.mock('/components/ExplainDialog.js', () => ({ explainOf: () => '' }));
vi.mock('/components/PromptCard.js', () => ({ PromptCard: () => null }));
vi.mock('/components/Action.js', () => ({ Action: () => null, Actions: () => null, Chevron: () => null }));
vi.mock('/components/Mark.js', () => ({ Label: () => null }));
vi.mock('/components/Note.js', () => ({ Note: () => null }));

// @ts-expect-error a browser module the node serves as it is, with no declaration file
const load = async () => (await import('../../public/components/PageStart.js')).readAbout as () => Promise<{ role: string } | null>;

beforeEach(() => { vi.resetModules(); Object.assign(now, { who: null, reads: 0, fail: false, late: null }); });

describe('the role in the page explanation', () => {
  it('is read once for one person', async () => {
    const readAbout = await load();
    now.who = 'alice@n1';
    expect(await readAbout()).toEqual({ role: 'role of alice@n1' });
    expect(await readAbout()).toEqual({ role: 'role of alice@n1' });
    expect(now.reads).toBe(1);
  });

  it('is the next person\'s own after a sign-in with no page load', async () => {
    const readAbout = await load();
    now.who = 'alice@n1';
    await readAbout();
    now.who = null;
    expect(await readAbout()).toBeNull();
    now.who = 'bob@n1';
    expect(await readAbout()).toEqual({ role: 'role of bob@n1' });
  });

  it('a read of the first person that fails late does not drop the next person\'s', async () => {
    const readAbout = await load();
    let release = () => {};
    now.late = new Promise((r) => { release = r as () => void; });
    now.who = 'alice@n1';
    const first = readAbout();
    now.who = 'bob@n1';
    now.late = null;
    expect(await readAbout()).toEqual({ role: 'role of bob@n1' });
    now.fail = true;
    release();
    expect(await first).toBeNull();
    now.fail = false;
    await readAbout();
    expect(now.reads).toBe(2);
  });
});
