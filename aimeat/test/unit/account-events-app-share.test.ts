/**
 * @file test/unit/account-events-app-share.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The proof for F-6b7b3042ff: an app under a grant that writes a burst of its own events
 *   (POST /v1/account/events) pushed the node's own rows (sign-ins, approvals, payments) out of the
 *   person's window into the archive. The developer's decision of 2026-12-15: one app holds at most a
 *   fifth of the window, and its own oldest rows go to the archive first (services/account/events.ts
 *   appShare). The first test was red on the code before it. The others are the designed use the
 *   decision keeps: every write of the app is recorded (201) and readable, its newest row is in the
 *   window, and nothing is lost: hot plus archive holds every row. On each provider.
 * @usage cd aimeat && pnpm exec vitest run test/unit/account-events-app-share.test.ts
 * @version-history
 *   2026-12-27 — Each owner has an account: an event is recorded only for one that is there.
 *   2026-12-15 — The `fails` mark is off: one app's share of the window is a fifth (the developer's
 *     decision). Runs on SQLite and, with DATABASE_URL, on PostgreSQL, because the trim is a storage
 *     method of each; each test has an owner of its own.
 *   2026-12-15 — Initial (F-6b7b3042ff).
 */
import { describe, it, expect } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Storage, AccountEventKind } from '../../src/storage/interface.js';
import { accountEventsRouter } from '../../src/routes/account-events.js';
import { recordAccountEvent, readAccountEvents, readAccountEventArchive, appShare } from '../../src/services/account/events.js';
import { standingAccount } from '../helpers/standing-account.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';

requirePostgresWhenAsked('account-events-app-share');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'events-share-node';
const config = { nodeId: NODE, accountEventWindow: 100 } as never;

/** A fresh owner on the shared storage. */
const owner = async (storage: Storage): Promise<{ name: string; ghii: string }> => {
  const name = `alice${randomUUID().slice(0, 8)}`;
  await standingAccount(storage, name);
  return { name, ghii: `${name}@${NODE}` };
};

/** POST /v1/account/events `n` times as the app `appId` under a grant of the owner; answers the statuses. */
async function postAsApp(storage: Storage, who: { name: string; ghii: string }, appId: string, n: number): Promise<number[]> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = {
      sub: who.ghii, owner: who.name, node: NODE, roles: ['app'], scopes: ['memory:write'], app: appId, exp: 0,
    };
    next();
  });
  app.use(accountEventsRouter(config, storage));
  const server = app.listen(0, '127.0.0.1');
  await new Promise<void>(r => server.once('listening', () => r()));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const out: number[] = [];
  try {
    for (let i = 0; i < n; i++) {
      const res = await fetch(`${base}/v1/account/events`, {
        method: 'POST', headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ kind: 'order_placed', subject: `order-${i}` }),
      });
      out.push(res.status);
    }
  } finally {
    await new Promise<void>(r => server.close(() => r()));
  }
  return out;
}

async function nodeRows(storage: Storage, ghii: string, n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await recordAccountEvent(storage, { ownerGhii: ghii, kind: 'password_changed' as AccountEventKind, subject: `node-${i}`, at: new Date(Date.now() - (n - i) * 1000).toISOString() }, config);
  }
}

describe.each(names)('an app\'s burst of events and the node\'s own rows (F-6b7b3042ff), %s', (backend) => {
  it('the node\'s own rows stay in the window', async () => {
    const storage = storageOf(backend);
    const who = await owner(storage);
    await nodeRows(storage, who.ghii, 10);
    await postAsApp(storage, who, 'shop.html', 120);
    const window = await readAccountEvents(storage, who.ghii, { limit: 500 }, config);
    expect(window.filter(r => r.kind === 'password_changed')).toHaveLength(10);
  });

  it('every write of the app is recorded, its newest row is in the window, and nothing is lost (the designed use)', async () => {
    const storage = storageOf(backend);
    const who = await owner(storage);
    await nodeRows(storage, who.ghii, 10);
    const statuses = await postAsApp(storage, who, 'shop.html', 120);
    expect(new Set(statuses)).toEqual(new Set([201]));
    const window = await readAccountEvents(storage, who.ghii, { limit: 500 }, config);
    expect(window.map(r => r.subject)).toContain('order-119');
    const archived = await readAccountEventArchive(storage, who.ghii, { limit: 500 });
    expect(window.length + archived.length).toBe(130);
  });

  it('one app holds a fifth of the window, its newest rows; its older rows are read from the archive', async () => {
    const storage = storageOf(backend);
    const who = await owner(storage);
    await postAsApp(storage, who, 'shop.html', 30);
    const window = await readAccountEvents(storage, who.ghii, { limit: 500 }, config);
    const share = appShare(config);
    expect(share).toBe(20);
    // Rows written in one millisecond tie on `at`, so the test names the newest and the oldest only.
    expect(window).toHaveLength(20);
    expect(window.map(r => r.subject)).toContain('order-29');
    expect(window.map(r => r.subject)).not.toContain('order-0');
    const archived = await readAccountEventArchive(storage, who.ghii, { limit: 500 });
    expect(archived).toHaveLength(10);
    expect(archived.map(r => r.subject)).toContain('order-0');
  });

  it('two apps each keep their own share; an app\'s burst does not move the other app\'s rows', async () => {
    const storage = storageOf(backend);
    const who = await owner(storage);
    await postAsApp(storage, who, 'notes.html', 5);
    await postAsApp(storage, who, 'shop.html', 60);
    const window = await readAccountEvents(storage, who.ghii, { limit: 500 }, config);
    expect(window.filter(r => r.kind.includes(':notes.html:'))).toHaveLength(5);
    expect(window.filter(r => r.kind.includes(':shop.html:'))).toHaveLength(20);
  });
});
