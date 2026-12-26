/**
 * @file person-copies.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node's own pages keep in the browser belongs to one person (security review
 *   portion 55): the unsent message of a conversation, the last opened things and the sent broadcasts.
 *   Runs the page modules themselves (public/js/recents.js, public/components/MessageComposer.js) on
 *   a browser store, with the signed-in person the test names. What was kept before the keys named a
 *   person goes to the person whose session the browser holds, or is removed.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/person-copies.test.ts
 * @version-history
 *   2026-12-26 — Comment only: the late save here follows a session that ended. What a log out takes is in
 *     unsent-drafts-leave.test.ts (Jouni, 2026-12-26).
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const now = vi.hoisted(() => ({ who: null as string | null }));
vi.mock('/js/services/auth.js', () => ({ getGhii: () => now.who, getSession: () => (now.who ? { ghii: now.who } : null) }));

const g = globalThis as any;
const store = new Map<string, string>();
beforeEach(() => {
  vi.resetModules();
  store.clear();
  now.who = null;
  g.localStorage = {
    get length() { return store.size; }, key: (i: number) => [...store.keys()][i] ?? null,
    getItem: (k: string) => store.get(k) ?? null, setItem: (k: string, v: string) => { store.set(k, String(v)); }, removeItem: (k: string) => { store.delete(k); },
  };
});
const seen = () => [...store.values()].join('\n');
// @ts-expect-error a browser module the node serves as it is, with no declaration file
const recents = () => import('../../public/js/recents.js');
// @ts-expect-error a browser module the node serves as it is, with no declaration file
const copies = () => import('../../public/js/person-copies.js');
const session = (owner: string) => JSON.stringify({ owner, ghii: `${owner}@n1`, jwt: 'x.y.z' });

describe('last opened', () => {
  it('is not shown to the next person, and is there again for the first', async () => {
    const r = await recents();
    now.who = 'alice@n1';
    r.recordRecent({ type: 'workspace', id: 'o/w', label: 'Salary talks' });
    now.who = 'bob@n1';
    expect(r.listRecents()).toEqual([]);
    r.recordRecent({ type: 'app', id: 'a', label: 'Bob\'s app' });
    expect(r.listRecents().map((x: any) => x.label)).toEqual(['Bob\'s app']);
    now.who = 'alice@n1';
    expect(r.listRecents().map((x: any) => x.label)).toEqual(['Salary talks']);
  });

  it('keeps nothing for nobody', async () => {
    const r = await recents();
    r.recordRecent({ type: 'workspace', id: 'o/w', label: 'A public page' });
    expect(store.size).toBe(0);
    expect(r.listRecents()).toEqual([]);
  });
});

describe('what was kept before the keys named a person', () => {
  const old = () => {
    store.set('aimeat.recents', JSON.stringify([{ type: 'app', id: 'a', label: 'Alice\'s app' }]));
    store.set('aimeat.inbox.broadcasts', '[{"id":"b1","title":"Alice\'s broadcast"}]');
    store.set('aimeat.inbox.draft.c1', 'Alice\'s unsent words');
    store.set('aimeat.agents-hub.draft.claude', 'Alice\'s task');
    store.set('aimeat-lang', 'fi');
  };

  it('goes to the person whose session the browser holds', async () => {
    old();
    store.set('aimeat_session', session('alice'));
    store.set('aimeat.home.initialized.alice', '1');
    now.who = 'alice@n1';
    const c = await copies();
    expect(c.readOwn('aimeat.inbox.draft.c1')).toBe('Alice\'s unsent words');
    expect(c.readOwn('aimeat.agents-hub.draft.claude')).toBe('Alice\'s task');
    expect(c.readOwn('aimeat.inbox.broadcasts')).toContain('Alice\'s broadcast');
    expect((await recents()).listRecents().map((x: any) => x.label)).toEqual(['Alice\'s app']);
    expect(store.has('aimeat.inbox.draft.c1')).toBe(false);
    expect(store.get('aimeat-lang'), 'another setting of the browser stays').toBe('fi');
    now.who = 'bob@n1';
    expect(c.readOwn('aimeat.inbox.draft.c1')).toBe(null);
  });

  it.each([
    ['nobody is signed in', () => {}],
    ['another person has used the home page here', () => { store.set('aimeat_session', session('bob')); store.set('aimeat.home.initialized.alice', '1'); }],
    ['the last sign-in was another person\'s', () => { store.set('aimeat_session', session('bob')); store.set('aimeat_last_identity', JSON.stringify({ owner: 'alice' })); }],
  ])('is removed when %s', async (_name, given) => {
    old();
    given();
    const c = await copies();
    now.who = 'bob@n1';
    expect(c.readOwn('aimeat.inbox.draft.c1')).toBe(null);
    expect((await recents()).listRecents()).toEqual([]);
    expect(seen()).not.toContain('Alice\'s');
  });
});

describe('an unsent message', () => {
  /** The composer drawn once, with hooks that keep the first state and run no effect. */
  async function composerField(): Promise<{ value: string; type: (text: string) => void }> {
    vi.doMock('preact/hooks', () => ({
      useState: (v: any) => [typeof v === 'function' ? v() : v, () => {}], useRef: (v: any) => ({ current: v }), useEffect: () => {}, useMemo: (f: any) => f(),
    }));
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { MessageComposer } = await import('../../public/components/MessageComposer.js');
    const tree: any = (MessageComposer as any)({ recipient: 'carol@n1', sendLabel: 'Send', onSend: () => {}, draftKey: 'aimeat.inbox.draft.c1' });
    const find = (n: any): any => {
      if (!n || typeof n !== 'object') return null;
      if (Array.isArray(n)) { for (const c of n) { const hit = find(c); if (hit) return hit; } return null; }
      return n.type === 'textarea' ? n : find(n.props?.children);
    };
    const field = find(tree);
    return { value: field.props.value, type: (text) => (field.props.onInput ?? field.props.onChange)({ target: { value: text, style: {}, scrollHeight: 20 }, currentTarget: { value: text, style: {}, scrollHeight: 20 } }) };
  }

  it('is not in the next person\'s field, and is there again for the one who wrote it', async () => {
    vi.useFakeTimers();
    try {
      g.window = { addEventListener() {}, innerHeight: 800 };
      g.getComputedStyle = () => ({ paddingTop: '0', paddingBottom: '0' });
      now.who = 'alice@n1';
      (await composerField()).type('Alice\'s unsent words');
      now.who = null;   // The save comes 400 ms later, after her session ended (no log out): it is still hers.
      vi.advanceTimersByTime(500);
      now.who = 'bob@n1';
      expect((await composerField()).value).toBe('');
      now.who = 'alice@n1';
      expect((await composerField()).value).toBe('Alice\'s unsent words');
    } finally { vi.useRealTimers(); }
  });
});
