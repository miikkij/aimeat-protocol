/**
 * @file test/unit/statistics-written-events-reader.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reads the owner's written event lines in GET /v1/apps/visitors without an app, through
 *   the real route over in-memory SQLite. The lines are one memory record of the owner, and the route asks
 *   signals:read only: an app grant reads a record that is not public when it also holds memory:read
 *   (Jouni, 2026-12-29). The owner in person, the owner's agents and an app with both permissions read what
 *   they read before, a public record is read with signals:read alone, and the counts are the same for all.
 * @usage cd aimeat && pnpm exec vitest run test/unit/statistics-written-events-reader.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 90, D-3).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, UsageRollupDelta } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { dayNDaysAgo } from '../../src/services/usage/usage-read.js';
import { appsVisitorsRouter } from '../../src/routes/apps-visitors.js';
import { STATISTICS_EVENTS_KEY } from '../../src/services/app/internal/statistics-events.js';

const NODE = 'written-events-node';
const ALICE = `alice@${NODE}`;
const LINE = 'Planned advertisement in the local paper';

type Auth = { sub: string; owner: string; roles: string[]; scopes: string[]; app?: string };
const app = (...scopes: string[]): Auth => ({ sub: ALICE, owner: 'alice', roles: ['app'], scopes, app: 'mallory/charts.html' });
const agent = (...scopes: string[]): Auth => ({ sub: `helper#${ALICE}`, owner: 'alice', roles: ['agent'], scopes });
const person: Auth = { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };

let storage: Storage;
let server: Server;
let base = '';
let auth: Auth = person;

const at = (days: number): string => `${dayNDaysAgo(days)}T00:00:01.000Z`;

async function keep(visibility: string): Promise<void> {
  await storage.setMemory({
    key: STATISTICS_EVENTS_KEY, ownerGaii: ALICE, visibility, tags: [], ttlHours: null, version: 1, createdAt: at(1), updatedAt: at(1),
    value: { events: [{ id: 'ad-1', day: dayNDaysAgo(1), where: 'Local paper', message: LINE, app: 'shop.html' }] },
  } as never);
}

async function read(as: Auth): Promise<{ status: number; text: string; data: any }> {
  auth = as;
  const res = await fetch(`${base}/v1/apps/visitors?days=7`);
  const text = await res.text();
  return { status: res.status, text, data: JSON.parse(text).data };
}

beforeAll(async () => {
  setThisNodeId(NODE);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk-alice', roles: ['owner'], createdAt: at(90) } as never);
  await storage.createGHII({
    ghii: ALICE, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at(90), updatedAt: at(90),
  } as never);
  await storage.createApp({
    ownerGaii: ALICE, ownerName: 'alice', filename: 'shop.html', versionNumber: 1, mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: at(80),
    manifest: { name: 'Shop', description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
  } as never);
  const opens: UsageRollupDelta = {
    cut: 'call.app.visitor', grain: 'day', bucket: dayNDaysAgo(2), ownerGhii: '', actorGaii: '', appId: 'alice/shop.html', model: '', provider: '',
    surface: 'app', outcome: '', coordinate: '', counterpartyGhii: '', calls: 12, errors: 0, refusals: 0, tokensIn: 0, tokensOut: 0, costUsd: 0,
    unpricedCalls: 0, chargedUnits: 0, durationMsSum: 0, durationMsMax: 0, answerCharsSum: 0, answerCharsMax: 0, answersOverBudget: 0, actorsSeen: 0,
  };
  await storage.advanceUsageRollup({ stream: 'call', deltas: [opens], lastTs: at(0), lastId: 'fixture' });

  const web = express();
  web.use((req, _res, next) => { (req as unknown as { auth: unknown }).auth = { ...auth, node: NODE, exp: 0 }; next(); });
  web.use(appsVisitorsRouter(config, storage));
  server = await new Promise<Server>((done) => { const s = web.listen(0, '127.0.0.1', () => done(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((done) => server.close(() => done(null)));
  setThisNodeId(null);
});

beforeEach(async () => { await storage.deleteMemory(ALICE, STATISTICS_EVENTS_KEY); });

describe('the written events of the statistics', () => {
  it.each(['private', 'owner', 'members'])('ATTACK: an app with signals:read alone gets no line of a record kept %s, and is told that a permission is missing', async (visibility) => {
    await keep(visibility);
    const got = await read(app('signals:read'));
    expect(got.status).toBe(200);
    expect(got.data.events.list).toEqual([]);
    expect(got.text).not.toContain(LINE);
    expect(got.data.events.written).toEqual({ read: false, reason: 'permission' });
  });

  it('an app without memory:read gets the same answer whether or not there is a record', async () => {
    const without = (await read(app('signals:read'))).data.events;
    await keep('private');
    expect((await read(app('signals:read'))).data.events).toEqual(without);
  });

  it.each([['memory:read'], ['memory:*'], ['*']])('KEPT: an app that also holds %s gets the lines of a private record', async (word) => {
    await keep('private');
    const { events } = (await read(app('signals:read', word))).data;
    expect(events.list.map((e: { message: string }) => e.message)).toEqual([LINE]);
    expect(events.written).toEqual({ read: true, reason: null });
  });

  it('KEPT: an app with signals:read alone gets the lines of a public record', async () => {
    await keep('public');
    const { events } = (await read(app('signals:read'))).data;
    expect(events.list.map((e: { message: string }) => e.message)).toEqual([LINE]);
    expect(events.written).toEqual({ read: true, reason: null });
  });

  it('KEPT: the owner and the owner\'s agents read what they read before', async () => {
    const lines = async (as: Auth) => (await read(as)).data.events.list.length;
    await keep('private');
    expect(await lines(person)).toBe(1);
    expect(await lines(agent('signals:read', 'memory:read-as-owner'))).toBe(1);
    expect(await lines(agent('signals:read'))).toBe(0);
    expect((await read(agent('signals:read'))).data.events.written).toEqual({ read: false, reason: 'permission' });
    await keep('owner');
    expect(await lines(agent('signals:read'))).toBe(1);
    expect((await read(agent('signals:read'))).data.events.written).toEqual({ read: true, reason: null });
  });

  it('KEPT: an owner with no written event is told that there is none to see, not that a permission is missing', async () => {
    const { events } = (await read(person)).data;
    expect(events.list).toEqual([]);
    expect(events.written).toEqual({ read: true, reason: null });
  });

  it('KEPT: the counts are the same for the app with one permission, the app with both and the owner', async () => {
    await keep('private');
    const counts = async (as: Auth) => {
      const { data } = await read(as);
      delete data.events;
      return data;
    };
    const mine = await counts(person);
    expect(mine.totals.opens).toBe(12);
    expect(await counts(app('signals:read'))).toEqual(mine);
    expect(await counts(app('signals:read', 'memory:read'))).toEqual(mine);
  });
});
