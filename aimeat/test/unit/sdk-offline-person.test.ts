/**
 * @file sdk-offline-person.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The waiting changes of the served library aimeat-offline go out as the person who made
 *   them, and two tabs share one list (security review portion 55). Runs src/static/sdk-libs/offline/
 *   index.js as the browser ESM it is, with a small IndexedDB, a lock and a sign-in the test answers
 *   for. Each openPage() is one tab: its own module state, the same device store.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sdk-offline-person.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const g = globalThis as any;
/** The device: one database shared by every tab. */
const stores: Record<string, Map<string, any>> = { copy: new Map(), queue: new Map() };
const session: { now: any; last: any } = { now: null, last: null };
let listeners: Array<{ name: string; fn: () => void }> = [];
/** What went out: who was signed in at that moment, and the batch. */
let sent: Array<{ as: string | null; ids: number[] }> = [];
let answer: () => boolean | Promise<boolean> = () => true;

const person = (owner: string) => ({ owner, ghii: `${owner}@n1` });
const settle = async () => { for (let i = 0; i < 6; i++) await new Promise((r) => setTimeout(r, 0)); };
async function emit(name: string) { for (const l of [...listeners]) if (l.name === name) l.fn(); await settle(); }
async function signIn(owner: string) { session.now = person(owner); await emit('login'); }
async function signOut() { session.now = null; await emit('logout'); }

/** An IndexedDB with what the library uses: transactions of one store run one after the other. */
function fakeIndexedDb() {
  let turn = Promise.resolve();
  const db = {
    objectStoreNames: { contains: () => true }, createObjectStore() {},
    transaction(name: string) {
      const tx: any = { error: null };
      const asked: Array<() => void> = [];
      const ask = (run: () => any) => {
        const req: any = {};
        asked.push(() => { req.result = run(); req.onsuccess?.(); });
        return req;
      };
      const map = stores[name]!;
      tx.objectStore = () => ({
        get: (k: string) => ask(() => structuredClone(map.get(k))),
        put: (v: any, k: string) => { const kept = structuredClone(v); return ask(() => { map.set(k, kept); return k; }); },
        delete: (k: string) => ask(() => { map.delete(k); }),
        getAllKeys: () => ask(() => [...map.keys()]),
      });
      turn = turn.then(async () => {
        await new Promise((r) => setTimeout(r, 0));
        while (asked.length) asked.shift()!();
        tx.oncomplete?.();
      });
      return tx;
    },
  };
  return { open: () => { const req: any = { result: db }; setTimeout(() => req.onsuccess?.(), 0); return req; } };
}
/** navigator.locks: one holder of a name at a time. */
function fakeLocks() {
  const held = new Map<string, Promise<any>>();
  return { request: (name: string, run: () => Promise<any>) => {
    const mine = (held.get(name) ?? Promise.resolve()).then(run, run);
    held.set(name, mine.catch(() => undefined));
    return mine;
  } };
}

async function openPage(): Promise<any> {
  vi.resetModules();
  g.window.AIMEAT = { auth: {
    getSession: () => session.now, offlineIdentity: () => (session.now ? null : session.last),
    on: (name: string, fn: () => void) => { listeners.push({ name, fn }); },
    off: (name: string, fn: () => void) => { listeners = listeners.filter((l) => l.name !== name || l.fn !== fn); },
  } };
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  await import('../../src/static/sdk-libs/offline/index.js');
  return g.window.AIMEAT.offline;
}
const queueOf = (offline: any, account: string) => offline.queue({
  name: 'tasks', account, retryMs: 0,
  send: async (batch: any[]) => { sent.push({ as: session.now?.owner ?? null, ids: batch.map((c) => c.id) }); return answer(); },
});
const keptIds = () => [...stores.queue!.values()].flatMap((row) => row.value.items.map((e: any) => e.value.id));

beforeEach(() => {
  stores.copy!.clear(); stores.queue!.clear();
  listeners = []; sent = []; answer = () => true;
  session.now = null; session.last = null;
  g.window = { addEventListener() {}, removeEventListener() {}, AIMEAT: {} };
  g.indexedDB = fakeIndexedDb();
  Object.defineProperty(g, 'navigator', { configurable: true, value: { onLine: true, locks: fakeLocks() } });
});

describe('a waiting change goes out as the person who made it', () => {
  it('is not sent while another person is signed in, and goes out when its own person returns', async () => {
    session.now = person('alice');
    answer = () => false;
    const q = queueOf(await openPage(), 'alice');
    await q.push({ id: 1 });
    await settle();
    expect(sent).toEqual([{ as: 'alice', ids: [1] }]);
    answer = () => true;
    sent = [];

    await signOut();
    await signIn('bob');
    expect(await q.flush()).toBe(false);
    expect(sent, 'nothing of the person before goes out as the next one').toEqual([]);
    expect(q.state()).toMatchObject({ waiting: 1, held: 1 });
    expect(keptIds()).toEqual([1]);

    await signOut();
    await signIn('alice');
    expect(sent).toEqual([{ as: 'alice', ids: [1] }]);
    expect(q.state()).toMatchObject({ waiting: 0, held: 0, reachable: true });
    expect(keptIds()).toEqual([]);
  });

  it('a change made with no connection belongs to the person the copy was opened for', async () => {
    session.last = person('alice');
    answer = () => false;
    const q = queueOf(await openPage(), 'alice');
    await q.push({ id: 1 });
    await settle();
    session.last = null;
    answer = () => true;
    sent = [];
    await signIn('bob');
    expect(sent).toEqual([]);
    await signIn('alice');
    expect(sent).toEqual([{ as: 'alice', ids: [1] }]);
  });

  it('a change made after the person\'s session ended is still that person\'s', async () => {
    session.now = person('alice');
    const q = queueOf(await openPage(), 'alice');
    await signOut();
    await q.push({ id: 1 });
    await signIn('bob');
    expect(sent).toEqual([]);
    await signIn('alice');
    expect(sent).toEqual([{ as: 'alice', ids: [1] }]);
  });

  it('a queue with a name of its own sends each person\'s change as that person, past the other\'s', async () => {
    session.now = person('alice');
    answer = () => false;
    const q = queueOf(await openPage(), 'shared-tablet');
    await q.push({ id: 1 });
    await settle();
    answer = () => true;
    sent = [];
    await signIn('bob');
    await q.push({ id: 2 });
    await settle();
    expect(sent).toEqual([{ as: 'bob', ids: [2] }]);
    expect(q.state()).toMatchObject({ waiting: 1, held: 1 });
    await signIn('alice');
    expect(sent[1]).toEqual({ as: 'alice', ids: [1] });
  });

  it('a change kept before the person was written down goes only to the account the queue names', async () => {
    stores.queue!.set('alice\ntasks\nqueue', { value: { items: [{ n: 1, value: { id: 1 } }], seq: 1 }, at: '2026-12-01T00:00:00.000Z' });
    session.now = person('bob');
    const q = queueOf(await openPage(), 'alice');
    expect(await q.flush()).toBe(false);
    expect(sent).toEqual([]);
    await signIn('alice');
    expect(sent).toEqual([{ as: 'alice', ids: [1] }]);
  });

  it('a visitor\'s change goes out with nobody signed in, as before', async () => {
    const q = queueOf(await openPage(), 'visitor');
    await q.push({ id: 1 });
    await settle();
    expect(sent).toEqual([{ as: null, ids: [1] }]);
    expect(q.size()).toBe(0);
  });
});

describe('two tabs of one app', () => {
  it('keep each other\'s waiting changes', async () => {
    session.now = person('alice');
    (g.navigator as any).onLine = false;
    const a = queueOf(await openPage(), 'alice');
    const b = queueOf(await openPage(), 'alice');
    await a.ready; await b.ready;
    await a.push({ id: 1 });
    await b.push({ id: 2 });
    await a.push({ id: 3 });
    expect(keptIds()).toEqual([1, 2, 3]);
    expect(a.items().map((c: any) => c.id)).toEqual([1, 2, 3]);
    expect(b.drop((c: any) => c.id === 2)).toBe(1);
    await settle();
    expect(keptIds()).toEqual([1, 3]);
  });

  it('send one change once, also when both start at the same moment', async () => {
    session.now = person('alice');
    (g.navigator as any).onLine = false;
    const a = queueOf(await openPage(), 'alice');
    await a.push({ id: 1 });
    const b = queueOf(await openPage(), 'alice');
    await b.ready;
    answer = async () => { await settle(); return true; };
    (g.navigator as any).onLine = true;
    expect(await Promise.all([a.flush(), b.flush()])).toEqual([true, true]);
    expect(sent).toEqual([{ as: 'alice', ids: [1] }]);
    expect([a.size(), b.size(), keptIds().length]).toEqual([0, 0, 0]);
  });
});
