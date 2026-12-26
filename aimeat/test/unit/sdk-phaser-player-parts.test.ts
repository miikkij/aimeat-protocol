/**
 * @file test/unit/sdk-phaser-player-parts.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of a game save that a module holds itself (trophies, the player's status,
 *   the level editor's saved levels) follow the player as the saves() store does.
 *
 *   The store starts an empty state when another account signs in, but achievements(), status() and
 *   levelEditor() kept what they had read for the former player and wrote it into the next player's
 *   save with the next change. Each test signs one player out and another in on one open page and
 *   reads what each account holds. A guest who signs in keeps the run.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-phaser-player-parts.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 84).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals, makeScene } from './phaser-stub.mjs';

// The library is plain JavaScript with no declaration files, so its modules are loaded by a path
// the compiler does not resolve (as phaser-stub.test.ts does).
const LIB = '../../src/static/sdk-libs/phaser/';

type Session = { ghii: string; owner: string } | null;
const alice: Session = { ghii: 'alice@node', owner: 'alice' };
const bob: Session = { ghii: 'bob@node', owner: 'bob' };

let restore: () => void;
let session: Session;
let handlers: Record<string, Array<() => void>>;
/** What the node holds: account → key → value. */
let node: Record<string, Record<string, any>>;

const copy = (v: unknown) => (v == null ? null : JSON.parse(JSON.stringify(v)));
const signIn = (who: Session) => { session = who; for (const h of (handlers[who ? 'login' : 'logout'] ?? []).slice()) h(); };
/** Let the 300 ms write window pass and everything it started finish. */
const settle = () => vi.advanceTimersByTimeAsync(1000);

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  restore = installGlobals();
  session = null; handlers = {}; node = {};
  (globalThis as any).AIMEAT = {
    auth: {
      getSession: () => session,
      on: (ev: string, fn: () => void) => { (handlers[ev] ||= []).push(fn); },
      off: (ev: string, fn: () => void) => { handlers[ev] = (handlers[ev] ?? []).filter(f => f !== fn); },
    },
    data: {
      get: async (key: string) => copy(node[session!.owner]?.[key]),
      set: async (key: string, value: unknown) => { (node[session!.owner] ||= {})[key] = copy(value); return { version: 1 }; },
    },
  };
});
afterEach(() => {
  delete (globalThis as any).AIMEAT;
  restore();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

async function store(): Promise<any> {
  const { saves } = await import(LIB + 'save.js');
  return saves({ app: 'ridge', version: 1 });
}

describe('trophies follow the player', () => {
  const list = [
    { id: 'ten', title: 'Ten coins', kind: 'count', stat: 'coins', target: 10, board: true },
    { id: 'safe', title: 'Unhurt', kind: 'flag', stat: 'unhurt' },
  ];
  async function trophies(s: any): Promise<any> {
    const { achievements } = await import(LIB + 'achievements.js');
    return achievements(makeScene(), { store: s, list });
  }

  it('the next account starts without the former account\'s unlocks, counts, flags and best', async () => {
    session = alice;
    const s = await store();
    await s.load();
    const ach = await trophies(s);
    ach.stat('coins', 400);
    ach.flag('unhurt');
    await settle();
    signIn(bob);
    await settle();
    expect(ach.unlocked()).toEqual([]);
    expect(ach.progress('ten')).toEqual({ value: 0, target: 10, done: false });
    ach.stat('coins', 1);
    await settle();
    expect(node.bob['ridge.save'].achievements).toEqual({ unlocked: {}, stats: { coins: 1 }, flags: {} });
    expect(node.bob['ridge.score'].best).toBe(1);
    expect(node.alice['ridge.save'].achievements.stats.coins).toBe(400);
  });

  it('an account with trophies of its own gets those only, and the change of player writes nothing', async () => {
    const own = { unlocked: {}, stats: { jumps: 3 }, flags: {} };
    node.bob = { 'ridge.save': { version: 1, achievements: own } };
    session = alice;
    const s = await store();
    await s.load();
    const ach = await trophies(s);
    ach.stat('coins', 400);
    await settle();
    const before = JSON.stringify(node.bob);
    signIn(bob);
    await settle();
    expect(JSON.stringify(node.bob)).toBe(before);
    ach.stat('jumps', 1);
    await settle();
    expect(node.bob['ridge.save'].achievements).toEqual({ unlocked: {}, stats: { jumps: 4 }, flags: {} });
  });

  it('an account whose section is equal to the one left behind still gets it', async () => {
    const same = { unlocked: {}, stats: { coins: 5 }, flags: {} };
    node.alice = { 'ridge.save': { version: 1, achievements: same } };
    node.bob = { 'ridge.save': { version: 1, achievements: same } };
    session = alice;
    const s = await store();
    await s.load();
    const ach = await trophies(s);
    signIn(bob);
    await settle();
    expect(ach.progress('ten')?.value).toBe(5);
  });

  it('a sign-out leaves nothing for the guest, or for the account that signs in after the guest', async () => {
    session = alice;
    const s = await store();
    await s.load();
    const ach = await trophies(s);
    ach.stat('coins', 400);
    await settle();
    signIn(null);
    await settle();
    ach.stat('coins', 1);
    await settle();
    signIn(bob);
    await settle();
    ach.stat('coins', 1);
    await settle();
    expect(node.bob['ridge.save'].achievements).toEqual({ unlocked: {}, stats: { coins: 2 }, flags: {} });
  });

  it('a guest who signs in keeps the trophies of the run', async () => {
    const s = await store();
    await s.load();
    const ach = await trophies(s);
    ach.stat('coins', 12);
    signIn(alice);
    await settle();
    expect(ach.unlocked()).toEqual(['ten']);
    ach.stat('coins', 1);
    await settle();
    expect(node.alice['ridge.save'].achievements.stats.coins).toBe(13);
    expect(Object.keys(node.alice['ridge.save'].achievements.unlocked)).toEqual(['ten']);
  });
});

describe('the player\'s status follows the player', () => {
  async function panel(s: any): Promise<any> {
    const { status } = await import(LIB + 'status.js');
    return status(makeScene(), { store: s, bars: [{ id: 'hp', max: 100, value: 80 }], inventory: { slots: 3 } });
  }
  function play(st: any) {
    st.bars.max('hp', 200);
    st.bars.set('hp', 150);
    st.inventory.setSlot(0, { icon: 'K', label: 'Key' });
    st.inventory.select(0);
    st.quest.set('gate', { title: 'Open the gate' });
  }

  it('the next account starts from the values the game declared', async () => {
    session = alice;
    const s = await store();
    await s.load();
    const st = await panel(s);
    play(st);
    await settle();
    signIn(bob);
    await settle();
    expect(node.bob).toBeUndefined();
    expect(st.bars.get('hp')).toEqual({ value: 80, max: 100, share: 0.8 });
    expect(st.inventory.get(0)).toBeNull();
    expect(st.inventory.selected()).toBe(-1);
    expect(st.quest.get('gate')).toBeNull();
    st.bars.set('hp', 70);
    await settle();
    expect(node.bob!['ridge.save'].status).toEqual({
      bars: { hp: { value: 70, max: 100 } }, inventory: { slots: [null, null, null], selected: -1 }, quests: [],
    });
    expect(node.alice['ridge.save'].status.quests).toHaveLength(1);
  });

  it('a guest who signs in keeps the status of the run', async () => {
    const s = await store();
    await s.load();
    const st = await panel(s);
    play(st);
    signIn(alice);
    await settle();
    expect(st.bars.get('hp')?.value).toBe(150);
    expect(st.quest.get('gate')?.title).toBe('Open the gate');
    expect(node.alice['ridge.save'].status.inventory.slots[0]).toEqual({ icon: 'K', label: 'Key' });
  });
});

describe('the level editor follows the player', () => {
  const byClass = (root: any, cls: string): any => {
    if (String(root.className).split(' ').includes(cls)) return root;
    for (const c of root.children ?? []) { const hit = c.nodeType === 1 ? byClass(c, cls) : null; if (hit) return hit; }
    return null;
  };
  const press = (ed: any, label: string) => {
    const walk = (n: any): any => {
      if (n.tagName === 'BUTTON' && n.textContent === label) return n;
      for (const c of n.children ?? []) { const hit = c.nodeType === 1 ? walk(c) : null; if (hit) return hit; }
      return null;
    };
    walk(ed.el).click();
  };
  const names = (list: any[]) => list.map(l => l.name).sort();
  const shown = (ed: any) => byClass(ed.el, 'ak-leveled__picker').options.map((o: any) => o.textContent).slice(1);
  const level = (id: string, name: string, row = '#') => ({ id, name, rows: [row], updated: '2026-12-01T00:00:00.000Z' });
  async function editor(s: any, extra: Record<string, unknown> = {}): Promise<any> {
    const { levelEditor } = await import(LIB + 'editor.js');
    return levelEditor({ target: (globalThis as any).document.body, store: s, map: ['....', '####'], ...extra });
  }
  async function save(ed: any, name: string) {
    byClass(ed.el, 'ak-leveled__name').value = name;
    press(ed, 'Save');
    await settle();
  }

  it('the next account keeps its own levels at its first save, and gets none of the former account\'s', async () => {
    node.bob = { 'ridge.save': { version: 1, levelSet: [level('level-1', 'Bob one')] } };
    session = alice;
    const s = await store();
    const ed = await editor(s);
    await settle();
    await save(ed, 'Alice one');
    signIn(bob);
    await settle();
    expect(shown(ed)).toEqual(['Bob one']);
    expect(byClass(ed.el, 'ak-leveled__name').value).toBe('');
    await save(ed, 'Bob two');
    expect(names(node.bob['ridge.save'].levelSet)).toEqual(['Bob one', 'Bob two']);
    expect(names(node.alice['ridge.save'].levelSet)).toEqual(['Alice one']);
  });

  it('the map one account was painting is not on the grid of the next one, and is there when its painter returns', async () => {
    session = alice;
    const changes: string[][] = [];
    const ed = await editor(await store(), { onChange: (rows: string[]) => changes.push(rows) });
    await settle();
    ed.set(['oooo', '####']);
    signIn(bob);
    await settle();
    expect(ed.rows()).toEqual(['....', '####']);
    ed.undo();
    expect(ed.rows()).toEqual(['....', '####']);
    signIn(alice);
    await settle();
    expect(ed.rows()).toEqual(['oooo', '####']);
    expect(changes).toEqual([]);
  });

  it('a guest who signs in keeps the levels of the visit beside the account\'s own', async () => {
    node.alice = { 'ridge.save': { version: 1, levelSet: [level('level-1', 'Alice one')] } };
    const ed = await editor(await store());
    await settle();
    await save(ed, 'Guest one');
    signIn(alice);
    await settle();
    expect(shown(ed).sort()).toEqual(['Alice one', 'Guest one']);
    await save(ed, 'Guest one, again');
    expect(names(node.alice['ridge.save'].levelSet)).toEqual(['Alice one', 'Guest one, again']);
  });

  it('an app\'s own { load, save } pair is read again for the next account', async () => {
    const kept: Record<string, any[]> = { alice: [level('a', 'Alice one')], bob: [level('b', 'Bob one')] };
    session = alice;
    const pair = { load: async () => copy(kept[session!.owner]), save: async (l: any[]) => { kept[session!.owner] = copy(l); } };
    const ed = await editor(pair);
    await settle();
    signIn(bob);
    await settle();
    expect(shown(ed)).toEqual(['Bob one']);
    await save(ed, 'Bob two');
    expect(names(kept.bob)).toEqual(['Bob one', 'Bob two']);
    expect(names(kept.alice)).toEqual(['Alice one']);
    ed.destroy();
    expect((handlers.login ?? []).length + (handlers.logout ?? []).length).toBe(0);
  });

  it('a guest\'s open level does not take the place of an account\'s level with the same old id', async () => {
    node.alice = { 'ridge.save': { version: 1, levelSet: [level('level-1', 'Alice one')] } };
    localStorage.setItem('ak.phaser.ridge.save', JSON.stringify({ version: 1, levelSet: [level('level-1', 'Guest one')] }));
    const ed = await editor(await store());
    await settle();
    const picker = byClass(ed.el, 'ak-leveled__picker');
    picker.value = 'level-1';
    press(ed, 'Load');
    signIn(alice);
    await settle();
    await save(ed, 'Guest two');
    expect(names(node.alice['ridge.save'].levelSet)).toEqual(['Alice one', 'Guest two']);
  });

  it('a save pressed before the next account\'s list has been read waits for it', async () => {
    const kept: Record<string, any[]> = { alice: [level('a', 'Alice one')], bob: [level('b', 'Bob one')] };
    session = alice;
    const pair = {
      load: async () => { const who = session!.owner; await new Promise(r => setTimeout(r, 200)); return copy(kept[who]); },
      save: async (l: any[]) => { kept[session!.owner] = copy(l); },
    };
    const ed = await editor(pair);
    await settle();
    signIn(bob);
    await save(ed, 'Bob two');
    expect(names(kept.bob)).toEqual(['Bob one', 'Bob two']);
  });

  it('two page loads give two saved levels two ids', async () => {
    session = alice;
    for (const name of ['First visit', 'Second visit']) {
      vi.resetModules();
      const s = await store();
      const ed = await editor(s);
      await settle();
      await save(ed, name);
      ed.destroy();
      s.destroy();
    }
    const set = node.alice['ridge.save'].levelSet;
    expect(names(set)).toEqual(['First visit', 'Second visit']);
    expect(new Set(set.map((l: any) => l.id)).size).toBe(2);
  });

  it('two levels saved under one old id both open, and a delete removes one of them', async () => {
    node.alice = { 'ridge.save': { version: 1, levelSet: [level('level-7', 'Old one', '^'), level('level-7', 'Old two', 'o')] } };
    session = alice;
    const ed = await editor(await store());
    await settle();
    const picker = byClass(ed.el, 'ak-leveled__picker');
    expect(picker.options[1].value).toBe('level-7');
    picker.value = picker.options[2].value;
    press(ed, 'Load');
    expect(ed.rows()).toEqual(['o']);
    picker.value = picker.options[1].value;
    press(ed, 'Delete');
    await settle();
    expect(names(node.alice['ridge.save'].levelSet)).toEqual(['Old two']);
  });
});
