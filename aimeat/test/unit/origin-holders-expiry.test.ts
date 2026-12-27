/**
 * @file test/unit/origin-holders-expiry.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's record of who held an app address (services/subdomain/origin-holders.ts) ends
 *   400 days after the last visit, and an address somebody still opens keeps its record, also when its
 *   only visitors carry a valid cookie. Through the daily job and the function every served page calls
 *   (routes/origin-owner-cookie.ts), on an in-memory SQLite storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/origin-holders-expiry.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review, decisions of portions 53 and 54).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { Scheduler } from '../../src/services/scheduler.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { registerCoreHandlers } from '../../src/services/core-jobs/core-jobs.js';
import { markOriginOwner, ownerMark, ORIGIN_OWNER_COOKIE } from '../../src/routes/origin-owner-cookie.js';
import { ORIGIN_HOLDERS_GAII } from '../../src/services/subdomain/origin-holders.js';

const NODE = 'holders-node';
const START = Date.parse('2026-01-01T08:00:00.000Z');
let storage: Storage;
let config: AimeatConfig;
let daily: () => Promise<void>;

const day = (n: number) => vi.setSystemTime(START + n * 86_400_000);
const record = (label: string) => storage.getMemory(ORIGIN_HOLDERS_GAII, `holder.app:${label}`);

/** One page of `owner`'s app at `label`; answers whether the visitor's browser storage was cleared. */
async function visit(label: string, owner: string, cookie?: string): Promise<boolean> {
  const headers: Record<string, string> = {};
  const req = { subdomain: label, appOrigin: true, headers: { cookie: cookie ? `__Host-${ORIGIN_OWNER_COOKIE}=${cookie}` : undefined } } as unknown as Request;
  const res = { setHeader: (n: string, v: string) => { headers[n.toLowerCase()] = v; }, cookie: () => res } as unknown as Response;
  await markOriginOwner(req, res, storage, config, { ownerName: owner });
  return headers['clear-site-data'] === '"storage"';
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['Date'] });
  day(0);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.holders.test' } as AimeatConfig;
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: new Date(START).toISOString() } as never);
  }
  const handlers = new Map<string, () => Promise<void>>();
  registerCoreHandlers({ registerCoreHandler: (n: string, f: () => Promise<void>) => { handlers.set(n, f); } } as unknown as Scheduler, config, storage);
  daily = handlers.get('held-label-release')!;
});
afterEach(() => { vi.useRealTimers(); });

describe('the record of who held an app address', () => {
  it('ends 400 days after the last visit, and the next visit starts a new one', async () => {
    await visit('notes', 'alice');
    day(399);
    await daily();
    expect(await record('notes'), 'one day before').not.toBeNull();
    day(401);
    await daily();
    expect(await record('notes')).toBeNull();
    expect(await visit('notes', 'bob'), 'no browser keeps a cookie from alice\'s time').toBe(false);
    expect(await record('notes')).not.toBeNull();
  });

  it('stays while somebody opens the address with a valid cookie, and a new holder is still seen', async () => {
    const mark = await ownerMark(storage, { ownerName: 'alice' });
    await visit('shop', 'alice');
    for (const n of [300, 600, 900]) {
      day(n);
      expect(await visit('shop', 'alice', mark), 'the holder\'s own visitor keeps what they have').toBe(false);
      await daily();
    }
    day(950);
    await daily();
    expect(await visit('shop', 'bob'), 'a visitor with no cookie after the address passed on').toBe(true);
    // The change of holder counts for 400 days, also when the visits since then renewed the record.
    day(1300);
    await visit('shop', 'bob', await ownerMark(storage, { ownerName: 'bob' }));
    await daily();
    expect(await visit('shop', 'bob')).toBe(true);
    day(1351);
    expect(await visit('shop', 'bob')).toBe(false);
  });

  it('is written once a day, however many visits come', async () => {
    const mark = await ownerMark(storage, { ownerName: 'alice' });
    await visit('calm', 'alice');
    const first = (await record('calm'))!.version;
    for (let i = 0; i < 5; i++) await visit('calm', 'alice', i % 2 ? mark : undefined);
    expect((await record('calm'))!.version).toBe(first);
    day(1);
    await Promise.all(Array.from({ length: 5 }, () => visit('calm', 'alice', mark)));
    expect((await record('calm'))!.version).toBe(first + 1);
  });

  it('from before this change names no visit: the time it was written counts, and a visit keeps it', async () => {
    for (const label of ['old', 'opened']) {
      await storage.setMemory({ key: `holder.app:${label}`, ownerGaii: ORIGIN_HOLDERS_GAII, value: { mark: 'x', changedAt: null }, visibility: 'private', tags: ['origin-holder'], ttlHours: null, version: 1, createdAt: new Date(START).toISOString(), updatedAt: new Date(START).toISOString() });
    }
    day(200);
    expect(await visit('opened', 'alice'), 'the record names another holder').toBe(true);
    day(401);
    await daily();
    expect(await record('old')).toBeNull();
    expect(await record('opened')).not.toBeNull();
  });

  it('that cannot be written does not stop the page for a visitor with a valid cookie', async () => {
    const mark = await ownerMark(storage, { ownerName: 'alice' });
    vi.spyOn(storage, 'getMemory').mockRejectedValue(new Error('the database is busy'));
    expect(await visit('notes', 'alice', mark)).toBe(false);
  });
});
