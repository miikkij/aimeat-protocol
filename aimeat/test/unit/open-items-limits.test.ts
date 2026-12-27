/**
 * @file test/unit/open-items-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The size of the open-items list and the cost of reading it (security review portion 64),
 *   on a real storage and through the REST router:
 *   - what an item carries beside its words has a limit, asked of what a call adds or changes (F-2fbd847afc);
 *   - the closed items the list keeps have a size, and the oldest leave first (F-2fbd847afc);
 *   - a list stored before the limits is read, counted, changed and emptied as before;
 *   - one read of the list asks each of the four conditions at most once (F-b7d073e19c).
 * @usage cd aimeat && pnpm exec vitest run test/unit/open-items-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 64).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import express from 'express';
import { once } from 'node:events';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { openItemsRouter } from '../../src/routes/open-items.js';
import { errorHandler } from '../../src/middleware/fallback-handlers.js';
import {
  OPEN_ITEMS_KEY, MAX_ITEMS, addItem, addItemOnce, closeItem, itemStats, listItems, openCount, patchItem, readList,
} from '../../src/services/open-items/open-items.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-open-items';
const ALICE = `alice@${NODE}`;
let storage: Storage & { close(): void | Promise<void> };
let config: AimeatConfig;
let http: Server;
let base: string;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE } as AimeatConfig;
  const app = express();
  app.use(express.json({ limit: '5mb' }));
  app.use((req, _res, next) => {
    req.auth = { sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'], scopes: ['*'] } as unknown as NonNullable<typeof req.auth>;
    next();
  });
  app.use(openItemsRouter(config, storage));
  app.use(errorHandler(NODE));
  http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  base = `http://127.0.0.1:${(http.address() as AddressInfo).port}`;
});
afterAll(async () => {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
  await storage.close();
  setThisNodeId(null);
});
beforeEach(async () => { await storage.deleteMemory(ALICE, OPEN_ITEMS_KEY); });

const call = async (method: string, path: string, body?: unknown) => {
  const res = await fetch(`${base}${path}`, { method, headers: { 'Content-Type': 'application/json' }, ...(body ? { body: JSON.stringify(body) } : {}) });
  return { status: res.status, body: await res.json() as { data?: { item?: { id: string }; count?: number }; error?: { code: string; message: string } } };
};
const at = '2026-12-01T10:00:00.000Z';
const row = (id: string, more: object = {}) => ({ id, title: `Item ${id}`, status: 'open', by: 'person', createdAt: at, updatedAt: at, ...more });
const store = async (value: object) => {
  await storage.setMemory({ key: OPEN_ITEMS_KEY, ownerGaii: ALICE, value: value as Record<string, unknown>, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
};
const storedBytes = async () => JSON.stringify((await storage.getMemory(ALICE, OPEN_ITEMS_KEY))!.value).length;

describe('what an item may carry', () => {
  it('refuses a new item over the limit, says the limit, and stores nothing', async () => {
    for (const more of [
      { prompt_args: { text: 'x'.repeat(200_000) } }, { object: { type: 'app', id: 'x'.repeat(200_000) } },
      { origin: 'x'.repeat(200_000) }, { prompt_ref: 'x'.repeat(200_000) },
    ]) {
      const r = await call('POST', '/v1/open-items', { title: 'Big', ...more });
      expect([r.status, r.body.error?.code], Object.keys(more)[0]).toEqual([400, 'INVALID_INPUT']);
      expect(r.body.error?.message).toMatch(/4096 bytes/);
    }
    expect((await readList(storage, ALICE)).list.items).toEqual([]);
  });

  it('refuses a change that takes an item over the limit, and leaves the item', async () => {
    const made = await call('POST', '/v1/open-items', { title: 'Small', object: { type: 'app', id: 'a' } });
    const id = made.body.data!.item!.id;
    for (const patch of [{ object: { type: 'app', id: 'x'.repeat(200_000) } }, { agent: 'x'.repeat(200_000) }]) {
      const r = await call('PATCH', `/v1/open-items/${id}`, patch);
      expect([r.status, r.body.error?.code]).toEqual([400, 'INVALID_INPUT']);
    }
    expect((await readList(storage, ALICE)).list.items[0]).toMatchObject({ object: { type: 'app', id: 'a' }, agent: null });
  });

  it('takes an item with three kilobytes of arguments, and changes it', async () => {
    const args = { text: 'x'.repeat(3000), person: 'bob' };
    const made = await call('POST', '/v1/open-items', { title: 'Write to bob', prompt_ref: 'letter', prompt_args: args, origin: 'home', object: { type: 'document', id: 'd1' } });
    expect(made.status).toBe(201);
    const changed = await call('PATCH', `/v1/open-items/${made.body.data!.item!.id}`, { status: 'working', agent: `claude#${ALICE}` });
    expect(changed.status).toBe(200);
    expect((await readList(storage, ALICE)).list.items[0]).toMatchObject({ prompt_args: args, status: 'working', agent: `claude#${ALICE}` });
  });

  it('counts an item the node adds once per object the same way', async () => {
    const input = { title: 'Held', origin: 'fn', object: { type: 'ai-function', id: 'fn' }, prompt_args: { held_runs: 1 } };
    await addItemOnce(storage, ALICE, input, () => ({}));
    const again = await addItemOnce(storage, ALICE, input, () => ({ prompt_args: { held_runs: 2 } }));
    expect(again?.item.prompt_args).toEqual({ held_runs: 2 });
    await expect(addItemOnce(storage, ALICE, input, () => ({ prompt_args: { text: 'x'.repeat(200_000) } }))).rejects.toMatchObject({ status: 400 });
    expect((await readList(storage, ALICE)).list.items).toHaveLength(1);
  });
});

describe('a list stored before the limits', () => {
  it('is read, counted, changed and emptied', async () => {
    const big = { text: 'x'.repeat(50_000) };
    await store({ version: 1, items: Array.from({ length: MAX_ITEMS + 50 }, (_, i) => row(`i${i}`, i === 0 ? { prompt_args: big } : {})), closed: [] });
    expect(await openCount(storage, config, ALICE, 'alice')).toBe(MAX_ITEMS + 50);
    const changed = await call('PATCH', '/v1/open-items/i0', { status: 'working', title: 'Renamed' });
    expect(changed.status).toBe(200);
    expect((await readList(storage, ALICE)).list.items[0]).toMatchObject({ title: 'Renamed', status: 'working', prompt_args: big });
    expect(await closeItem(storage, ALICE, 'i0')).toBe(true);
    expect((await readList(storage, ALICE)).list.items).toHaveLength(MAX_ITEMS + 49);
    // Over the number of items, as before: nothing is added and nothing is lost.
    expect(await addItem(storage, ALICE, { title: 'One more' })).toBeNull();
    expect((await readList(storage, ALICE)).list.items).toHaveLength(MAX_ITEMS + 49);
  });
});

describe('the closed items', () => {
  it('keep their size: the oldest leave first, and the one just closed stays', async () => {
    const closed = Array.from({ length: 12_000 }, (_, i) => ({ id: `c${i}`, title: `Done thing number ${i}`, origin: 'home', by: 'person', closedBy: 'person', taskId: null, createdAt: at, closedAt: at }));
    await store({ version: 1, items: [row('last')], closed });
    expect(await storedBytes()).toBeGreaterThan(1_500_000);
    expect(await closeItem(storage, ALICE, 'last')).toBe(true);
    expect(await storedBytes()).toBeLessThan(600_000);
    const kept = (await readList(storage, ALICE)).list.closed;
    expect(kept.at(-1)?.id).toBe('last');
    expect(kept.at(-2)?.id).toBe('c11999');
    expect(kept[0].id).not.toBe('c0');
  });

  it('of an honest list all stay, and the statistics count them', async () => {
    for (let i = 0; i < 30; i++) {
      const item = await addItem(storage, ALICE, { title: `Thing ${i}`, origin: 'home' });
      await closeItem(storage, ALICE, item!.id, i % 2 ? 'ai' : 'person');
    }
    expect(await itemStats(storage, ALICE)).toMatchObject({ open: 0, everOpened: 30, closed: 30, closedByAgent: 15, byOrigin: { home: 30 } });
  });
});

describe('one read of the list', () => {
  it('asks each condition once, however many items name it', async () => {
    const checks = ['hello_mcp', 'welcome_mat', 'first_agent', 'basic_agents'];
    await store({ version: 1, items: Array.from({ length: 4000 }, (_, i) => row(`i${i}`, { closes_when: { check: checks[i % 4] } })), closed: [] });
    let reads = 0;
    const counted = new Proxy(storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => { reads++; return (value as (...a: unknown[]) => unknown).apply(target, args); };
      },
    });
    const all = await listItems(counted, config, ALICE, 'alice');
    expect(all).toHaveLength(4000);
    expect(all.every(i => !i.satisfied)).toBe(true);
    expect(reads).toBeLessThan(30);
  });

  it('still answers each item by its own condition', async () => {
    const now = new Date().toISOString();
    await storage.createAgent({ name: 'claude', owner: 'alice', gaii: `claude#${ALICE}`, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now } as never);
    await store({ version: 1, items: [row('a', { closes_when: { check: 'first_agent' } }), row('b', { closes_when: { check: 'basic_agents' } }), row('c'), row('d', { closes_when: { check: 'first_agent' } })], closed: [] });
    const satisfied = Object.fromEntries((await listItems(storage, config, ALICE, 'alice')).map(i => [i.id, i.satisfied]));
    expect(satisfied).toEqual({ a: true, b: false, c: false, d: true });
    const patched = await patchItem(storage, ALICE, 'c', { title: 'Mine' });
    expect(patched?.title).toBe('Mine');
  });
});
