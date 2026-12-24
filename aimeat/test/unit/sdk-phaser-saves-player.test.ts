/**
 * @file test/unit/sdk-phaser-saves-player.test.ts
 * @description A game save belongs to the player who made it (AIMEAT.phaser.saves()).
 *
 *   The store decided whose save it wrote at the moment of the write, 300 ms after the play, so a
 *   change of account in between wrote one player's progress to the next player's account. It also
 *   filled the browser's guest copy while somebody was signed in, and the next person to sign in
 *   had that copy folded into their own save. Each test here signs one player out and another in,
 *   on one browser, and reads what each account holds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-phaser-saves-player.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (incident-phaser-saves-can-flush-a-prior-player-state-under-a-new-sign-muvxrl3m).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Session = { ghii: string; owner: string } | null;
const alice: Session = { ghii: 'alice@node', owner: 'alice' };
const bob: Session = { ghii: 'bob@node', owner: 'bob' };

let session: Session;
let handlers: Record<string, Array<() => void>>;
let browser: Record<string, string>;
/** What the node holds: account → key → value. */
let node: Record<string, Record<string, any>>;
let readFails: boolean;
let writeFails: boolean;
/** When set, a read waits for it, so a test can change the account while the read is under way. */
let readGate: Promise<void> | null;

const copy = (v: unknown) => (v == null ? null : JSON.parse(JSON.stringify(v)));
const signIn = (who: Session) => { session = who; for (const h of (handlers[who ? 'login' : 'logout'] ?? []).slice()) h(); };

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  session = null; handlers = {}; browser = {}; node = {}; readFails = false; writeFails = false; readGate = null;
  const g = globalThis as any;
  g.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://node.test/' };
  g.document = { querySelector: () => null, getElementById: () => null, readyState: 'complete' };
  g.localStorage = {
    getItem: (k: string) => browser[k] ?? null,
    setItem: (k: string, v: string) => { browser[k] = v; },
    removeItem: (k: string) => { delete browser[k]; },
  };
  g.window = { location: g.location, localStorage: g.localStorage };
  g.window.AIMEAT = {
    auth: {
      getSession: () => session,
      on: (ev: string, fn: () => void) => { (handlers[ev] ||= []).push(fn); },
      off: (ev: string, fn: () => void) => { handlers[ev] = (handlers[ev] ?? []).filter(f => f !== fn); },
    },
    data: {
      get: async (key: string) => {
        const who = session!.owner;
        if (readGate) await readGate;
        if (readFails) throw new Error('INTERNAL_ERROR');
        return copy(node[who]?.[key]);
      },
      set: async (key: string, value: unknown) => {
        const who = session!.owner;
        if (writeFails) throw new Error('INTERNAL_ERROR');
        (node[who] ||= {})[key] = copy(value);
        return { version: 1 };
      },
    },
  };
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

async function store(): Promise<any> {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const { saves } = await import('../../src/static/sdk-libs/phaser/save.js');
  return saves({ app: 'ridge', version: 1 } as never);
}
/** Let the 300 ms write window pass and everything it started finish. */
const settle = () => vi.advanceTimersByTimeAsync(1000);

describe('a save stays with the player who made it', () => {
  it('a change of account inside the write window writes nothing to the next account', async () => {
    session = alice;
    const s = await store();
    await s.load();
    s.levels.best('1', 900);
    s.score(900);
    signIn(bob);
    await settle();
    expect(node.bob?.['ridge.save']?.levels?.['1']).toBeUndefined();
    expect(node.bob?.['ridge.score']?.best ?? 0).toBe(0);
    expect(s.get().levels['1']).toBeUndefined();
  });

  it('what the first player had not saved yet reaches their own account when they return', async () => {
    session = alice;
    const s = await store();
    await s.load();
    s.levels.best('1', 900);
    signIn(bob);
    await settle();
    signIn(alice);
    await settle();
    expect(node.alice['ridge.save'].levels['1'].best).toBe(900);
    expect(s.levels.get('1')?.best).toBe(900);
  });

  it('the next player gets nothing of the first one\'s, by a direct switch or through a sign-out', async () => {
    session = alice;
    const s = await store();
    await s.load();
    s.levels.best('1', 900);
    await settle();
    signIn(null);
    await settle();
    expect(s.levels.get('1')).toBeNull();
    signIn(bob);
    await settle();
    await s.load();
    s.levels.best('2', 5);
    await settle();
    expect(node.bob['ridge.save'].levels).toEqual({ 2: { unlocked: false, stars: 0, best: 5 } });
    expect(node.alice['ridge.save'].levels['1'].best).toBe(900);
    expect(JSON.stringify(browser)).not.toContain('900');
  });

  it('a change of account no event told about is still seen at the write', async () => {
    session = alice;
    const s = await store();
    await s.load();
    s.levels.best('1', 900);
    session = bob;
    await settle();
    expect(node.bob?.['ridge.save']?.levels?.['1']).toBeUndefined();
  });

  it('a read that ends after the account changed is not given to the next player', async () => {
    node.alice = { 'ridge.save': { version: 1, levels: { 1: { unlocked: true, stars: 3, best: 900 } } } };
    node.bob = { 'ridge.save': { version: 1, levels: { 2: { unlocked: true, stars: 1, best: 5 } } } };
    session = alice;
    let open = () => {};
    readGate = new Promise<void>(r => { open = r; });
    const s = await store();
    const reading = s.load();
    signIn(bob);
    open();
    const got = await reading;
    await settle();
    expect(Object.keys(got.levels)).toEqual(['2']);
    expect(Object.keys(s.get().levels)).toEqual(['2']);
    expect(Object.keys(node.bob['ridge.save'].levels)).toEqual(['2']);
  });

  it('a run\'s score does not go on under the next player', async () => {
    session = alice;
    const s = await store();
    await s.load();
    s.score(900);
    signIn(bob);
    await settle();
    expect(s.score()).toBe(0);
    s.score(10);
    await settle();
    expect(node.bob['ridge.save'].best).toBe(10);
  });
});

describe('what the store did before still holds', () => {
  it('a guest\'s play is folded into the account they sign in with, once, and the run goes on', async () => {
    node.alice = { 'ridge.save': { version: 1, best: 40, levels: { 1: { unlocked: true, stars: 1, best: 40 } } } };
    const s = await store();
    await s.load();
    s.levels.best('2', 70);
    s.score(70);
    signIn(alice);
    await settle();
    expect(node.alice['ridge.save'].levels['1'].best).toBe(40);
    expect(node.alice['ridge.save'].levels['2'].best).toBe(70);
    expect(node.alice['ridge.save'].best).toBe(70);
    expect(s.score()).toBe(70);
    signIn(bob);
    await settle();
    expect(s.levels.get('2')).toBeNull();
    expect(node.bob?.['ridge.save']?.levels?.['2']).toBeUndefined();
  });

  it('two loads in a row at the sign-in keep the guest\'s play', async () => {
    const s = await store();
    await s.load();
    s.levels.best('2', 70);
    await settle();
    signIn(alice);
    await s.load();
    await s.load();
    expect(s.levels.get('2')?.best).toBe(70);
    await settle();
    expect(node.alice['ridge.save'].levels['2'].best).toBe(70);
  });

  it('a write the node refused is kept in the browser for that player and sent at their next load', async () => {
    session = alice;
    const s = await store();
    await s.load();
    writeFails = true;
    s.levels.best('1', 900);
    await settle();
    expect(node.alice?.['ridge.save']).toBeUndefined();
    s.destroy();
    writeFails = false;
    const later = await store();
    await later.load();
    await settle();
    expect(node.alice!['ridge.save'].levels['1'].best).toBe(900);
    expect(Object.keys(browser)).toEqual([]);
  });

  it('a save the node could not read is not replaced by an empty one', async () => {
    node.alice = { 'ridge.save': { version: 1, best: 900, levels: { 1: { unlocked: true, stars: 3, best: 900 } } } };
    session = alice;
    readFails = true;
    const s = await store();
    await s.load();
    s.levels.best('2', 5);
    await settle();
    expect(node.alice!['ridge.save'].levels['1'].best).toBe(900);
    readFails = false;
    s.levels.best('2', 6);
    await settle();
    expect(node.alice!['ridge.save'].levels['1'].best).toBe(900);
    expect(node.alice!['ridge.save'].levels['2'].best).toBe(6);
  });

  it('a stopped store no longer hears the account events', async () => {
    session = alice;
    const s = await store();
    await s.load();
    s.destroy();
    expect((handlers.login ?? []).length + (handlers.logout ?? []).length).toBe(0);
  });
});
