/**
 * @file test/unit/offline-notes-writer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A note written with no connection, and what came from the share sheet, wait in the browser
 *   for the chat of the person who made them, and nobody else is given them (Jouni, 2026-12-26). Runs the
 *   queue's reader (public/js/intake.js), its keeper (leave-browser.js) and the offline page's own script
 *   (public/offline.js) on one stand-in for the browser's database.
 *
 *   FIRST FAIL: with the queue before 2026-12-26 the next person's chat reads every item and empties it.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/offline-notes-writer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 82).
 */
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { beforeEach, afterEach, describe, expect, it, vi } from 'vitest';

const g = globalThis as any;
const kept = new Map<string, string>();
/** The queue: key → item, as the browser keeps it. */
let queue: Map<number, any>;
let next = 1;
const later = (fn: () => void) => { setTimeout(fn, 0); };

/** The part of IndexedDB the queue uses. A transaction is over when no request of it waits. */
const database = {
  open() {
    const req: any = {};
    later(() => {
      req.result = {
        objectStoreNames: { contains: () => true }, close() {},
        transaction: () => {
          const tx: any = {};
          let waits = 0;
          const answered = (r: any, result: any) => {
            waits++;
            later(() => { r.result = result; r.onsuccess?.(); if (--waits === 0) later(() => { if (waits === 0) tx.oncomplete?.(); }); });
            return r;
          };
          tx.objectStore = () => ({
            add: (item: any) => { queue.set(next++, structuredClone(item)); return answered({}, null); },
            getAll: () => answered({}, [...queue.values()].map((v) => structuredClone(v))),
            openCursor: () => {
              const keys = [...queue.keys()];
              const r: any = {};
              const step = (i: number): any => {
                if (i >= keys.length) return null;
                const key = keys[i]!;
                return {
                  key, value: structuredClone(queue.get(key)),
                  update: (v: any) => { queue.set(key, structuredClone(v)); return answered({}, null); },
                  delete: () => { queue.delete(key); return answered({}, null); },
                  continue: () => { answered(r, step(i + 1)); },
                };
              };
              return answered(r, step(0));
            },
          });
          return tx;
        },
      };
      req.onsuccess?.();
    });
    return req;
  },
};

const session = (owner: string) => JSON.stringify({ owner, ghii: `${owner}@n1`, jwt: 'x.y.z' });
const share = (text: string) => { queue.set(next++, { at: 'now', source: 'share', text, files: [] }); };
const settle = () => new Promise((r) => { setTimeout(r, 30); });
const texts = (items: any[]) => items.map((i) => i.text);

const OFFLINE = readFileSync(fileURLToPath(new URL('../../public/offline.js', import.meta.url)), 'utf8');
/** The offline page: write a note and save it. Answers what the status line says after it. */
async function writeOffline(text: string): Promise<string> {
  const elements: Record<string, any> = {};
  const el = (id: string) => (elements[id] ??= { textContent: '', value: '', on: {} as Record<string, () => void>, addEventListener(n: string, fn: () => void) { this.on[n] = fn; } });
  vm.runInNewContext(OFFLINE, {
    document: { getElementById: el, documentElement: {} }, navigator: { language: 'en' }, localStorage: g.localStorage, indexedDB: database,
    window: { addEventListener() {} }, location: {}, console, setTimeout: (fn: () => void) => { setTimeout(fn, 0); }, Promise, JSON, Date,
  });
  el('note').value = text;
  el('save').on.click!();
  // The count comes after the note is in the queue, some timers later.
  for (let i = 0; i < 50 && !el('status').textContent.startsWith('Queued'); i++) await settle();
  return el('status').textContent;
}

// @ts-expect-error a browser module the node serves as it is, with no declaration file
const intake = () => import('../../public/js/intake.js');
// @ts-expect-error a browser module the node serves as it is, with no declaration file
const browser = () => import('../../public/js/leave-browser.js');

beforeEach(() => {
  vi.resetModules();
  kept.clear(); queue = new Map(); next = 1;
  g.indexedDB = database;
  g.localStorage = {
    get length() { return kept.size; }, key: (i: number) => [...kept.keys()][i] ?? null,
    getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => { kept.set(k, String(v)); }, removeItem: (k: string) => { kept.delete(k); },
  };
});
afterEach(() => { delete g.indexedDB; });

describe('a note that waits for the chat', () => {
  it('is its writer\'s: the next person is not given it and does not remove it', async () => {
    kept.set('aimeat_last_identity', session('alice'));
    await writeOffline('Alice\'s note');
    kept.clear();
    kept.set('aimeat_session', session('bob'));
    const { readIntake, clearIntake } = await intake();
    const his = await readIntake('bob@n1');
    expect(his).toEqual([]);
    await clearIntake(his);
    const hers = await readIntake('alice@n1');
    expect(texts(hers)).toEqual(['Alice\'s note']);
    await clearIntake(hers);
    expect(queue.size).toBe(0);
  });

  it('that was written before the writer was kept goes to the account of the first load, once', async () => {
    share('An old note');
    kept.set('aimeat_session', session('alice'));
    const { readIntake } = await intake();
    expect(texts(await readIntake('alice@n1'))).toEqual(['An old note']);
    expect(await readIntake('bob@n1')).toEqual([]);
  });

  it('is given to nobody while nobody is signed in, and to the visitor who signs in', async () => {
    await writeOffline('A visitor\'s note');
    expect([...queue.values()][0].by).toBeUndefined();
    const { readIntake } = await intake();
    expect(await readIntake(null)).toEqual([]);
    expect(texts(await readIntake('carol@n1'))).toEqual(['A visitor\'s note']);
  });

  it('is taken alone: what arrives while the chat takes the items stays', async () => {
    const { readIntake, clearIntake } = await intake();
    share('first');
    const items = await readIntake('alice@n1');
    share('second');
    await clearIntake(items);
    expect(texts(await readIntake('alice@n1'))).toEqual(['second']);
  });
});

describe('the end of a session', () => {
  it('a Log out names what the share sheet left, and keeps it for its writer', async () => {
    kept.set('aimeat_session', session('alice'));
    share('Alice\'s shared page');
    kept.delete('aimeat_session');
    (await browser()).leaveBrowser('alice@n1');
    await settle();
    kept.set('aimeat_session', session('bob'));
    const { readIntake } = await intake();
    expect(await readIntake('bob@n1')).toEqual([]);
    expect(texts(await readIntake('alice@n1'))).toEqual(['Alice\'s shared page']);
  });

  it('a deleted account takes its own items, and those of another person stay', async () => {
    queue.set(next++, { source: 'offline', text: 'Bob\'s', by: 'bob@n1' });
    queue.set(next++, { source: 'offline', text: 'Alice\'s', by: 'alice@n1' });
    share('not named yet');
    (await browser()).leaveBrowser('alice@n1', { account: true });
    await settle();
    expect([...queue.values()].map((i) => i.text)).toEqual(['Bob\'s']);
  });
});

describe('the offline page', () => {
  it('counts the notes of this person, not another\'s', async () => {
    queue.set(next++, { source: 'offline', text: 'Bob\'s', by: 'bob@n1' });
    kept.set('aimeat_session', session('alice'));
    expect(await writeOffline('Alice\'s note')).toBe('Queued: 1');
  });
});
