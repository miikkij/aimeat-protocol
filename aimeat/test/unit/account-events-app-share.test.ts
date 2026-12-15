/**
 * @file test/unit/account-events-app-share.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The proof for F-6b7b3042ff, an open question for the owner: an app under a grant that
 *   writes a burst of its own events (POST /v1/account/events) pushes the node's own rows (sign-ins,
 *   approvals, payments) out of the person's window into the archive. The first test states what a
 *   per-app share of the window would give and is marked `fails`, because the code lets the burst
 *   through today. Two suites use that burst on purpose to move rows to the archive
 *   (test/e2e-account-events-readers.ts test 9, test/e2e-account-events-task-keep.ts), so the fix waits
 *   for the owner. The second test is the designed use a fix must keep: every write of the app is
 *   recorded (201) and its newest row is in the window. Nothing is lost either way: hot plus archive
 *   holds every row.
 * @usage cd aimeat && pnpm exec vitest run test/unit/account-events-app-share.test.ts
 * @version-history
 *   2026-12-15 — Initial (F-6b7b3042ff).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AccountEventKind } from '../../src/storage/interface.js';
import { accountEventsRouter } from '../../src/routes/account-events.js';
import { recordAccountEvent, readAccountEvents, readAccountEventArchive } from '../../src/services/account/events.js';

const NODE = 'events-share-node';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const config = { nodeId: NODE, accountEventWindow: 100 } as never;
let storage: Storage;

beforeEach(() => { storage = new SqliteStorage(':memory:') as unknown as Storage; });

/** POST /v1/account/events `n` times as the app `appId` under a grant of alice; answers the statuses. */
async function postAsApp(appId: string, n: number): Promise<number[]> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = {
      sub: GHII, owner: OWNER, node: NODE, roles: ['app'], scopes: ['memory:write'], app: appId, exp: 0,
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

async function nodeRows(n: number): Promise<void> {
  for (let i = 0; i < n; i++) {
    await recordAccountEvent(storage, { ownerGhii: GHII, kind: 'password_changed' as AccountEventKind, subject: `node-${i}`, at: new Date(Date.now() - (n - i) * 1000).toISOString() }, config);
  }
}

describe('an app\'s burst of events and the node\'s own rows (F-6b7b3042ff)', () => {
  // Marked `fails`: the burst pushes the node's rows out today. A per-app share of the window makes
  // this pass, and then the mark comes off.
  it.fails('the node\'s own rows stay in the window', async () => {
    await nodeRows(10);
    await postAsApp('shop.html', 120);
    const window = await readAccountEvents(storage, GHII, { limit: 500 }, config);
    expect(window.filter(r => r.kind === 'password_changed')).toHaveLength(10);
  });

  it('every write of the app is recorded, its newest row is in the window, and nothing is lost (the designed use)', async () => {
    await nodeRows(10);
    const statuses = await postAsApp('shop.html', 120);
    expect(new Set(statuses)).toEqual(new Set([201]));
    const window = await readAccountEvents(storage, GHII, { limit: 500 }, config);
    expect(window.map(r => r.subject)).toContain('order-119');
    const archived = await readAccountEventArchive(storage, GHII, { limit: 500 });
    expect(window.length + archived.length).toBe(130);
  });
});
