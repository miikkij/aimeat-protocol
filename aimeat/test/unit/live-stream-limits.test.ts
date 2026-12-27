/**
 * @file test/unit/live-stream-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's event streams under load (security review portion 32), over a real HTTP
 *   server: GET /v1/events (routes/sse.ts) and GET /v1/public/events (routes/public-events.ts).
 *   - a client that left before its stream began holds no place (F-fb8b2f78f7, F-b96fa86125);
 *   - one address holds a share of the public streams, one account a number of its own (F-62dce4d9f0,
 *     F-f10c5f5ebc), and everybody else still gets one;
 *   - the activity feed is read once for every length a caller asks (F-6ac320e51a);
 *   - the position a stream sends tells nothing about how much is written on the node, and a reopened
 *     stream still catches up from it (F-f6156a53ce);
 *   - a catch-up tells equal changes once and has a limit (F-739c1ec2f9);
 *   - a followed public workspace is read once for all streams (F-0d4cbbc33f).
 * @usage cd aimeat && pnpm exec vitest run test/unit/live-stream-limits.test.ts
 * @version-history
 *   2026-12-22 — Initial (security review portion 32).
 */
import { describe, it, expect, beforeAll, afterAll, afterEach } from 'vitest';
import express from 'express';
import { get, type ClientRequest, type IncomingMessage, type Server } from 'node:http';
import { once } from 'node:events';
import type { AddressInfo } from 'node:net';
import { sseRouter } from '../../src/routes/sse.js';
import { publicEventsRouter } from '../../src/routes/public-events.js';
import { createChangeJournal } from '../../src/services/live/change-journal.js';
import { hearsPublicWorkspaceChange } from '../../src/services/live/public-workspace-hearing.js';
import { recordPublicActivity } from '../../src/services/activity/public-activity.js';
import { emitChange } from '../../src/services/event-bus.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import type { Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-test-streams';
let storage: Storage & { close(): void | Promise<void> };
let config: AimeatConfig;
let http: Server;
let port: number;
let feedReads = 0;
let open: ClientRequest[] = [];
/** The requests made to leave: how many the server has, and how many had their handler run after they left. */
let left = 0;
let arrived = 0;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE } as AimeatConfig;
  const counted = new Proxy(storage, {
    get(target, prop) {
      if (prop === 'listAllMemory') return (...args: unknown[]) => { feedReads++; return (target.listAllMemory as (...a: unknown[]) => unknown).apply(target, args); };
      const value = Reflect.get(target, prop, target) as unknown;
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  const app = express();
  app.set('trust proxy', true);
  app.use(express.json());
  app.use((req, res, next) => {
    const as = req.headers['x-as'];
    if (typeof as === 'string') req.auth = { sub: as, owner: as, node: NODE, roles: ['owner'], scopes: ['*'] } as unknown as NonNullable<typeof req.auth>;
    // A request that is still being read when its client leaves.
    if (req.headers['x-leaves']) { arrived++; res.once('close', () => { next(); left++; }); return; }
    next();
  });
  app.use(sseRouter(config, counted));
  app.use(publicEventsRouter(config, counted));
  http = app.listen(0, '127.0.0.1');
  await once(http, 'listening');
  port = (http.address() as AddressInfo).port;
});
afterEach(async () => {
  for (const r of open) r.destroy();
  open = [];
  await new Promise(r => setTimeout(r, 50));
});
afterAll(async () => {
  http.closeAllConnections();
  await new Promise(resolve => http.close(resolve));
  await storage.close();
});

async function ticket(who: { as?: string; ip?: string }): Promise<string> {
  const res = await fetch(`http://127.0.0.1:${port}/v1/events/${who.as ? 'ticket' : 'visitor-ticket'}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', ...(who.as ? { 'x-as': who.as } : { 'x-forwarded-for': who.ip ?? '192.0.2.9' }) }, body: '{}',
  });
  return ((await res.json()) as { data: { ticket: string } }).data.ticket;
}

interface Stream { status: number; text: () => string; code: () => string | undefined }
/** Open a stream and leave it open until the test ends. */
async function stream(path: string, headers: Record<string, string> = {}): Promise<Stream> {
  const request = get({ host: '127.0.0.1', port, path, headers, agent: false });
  request.on('error', () => { /* ended by the test */ });
  open.push(request);
  const [res] = await once(request, 'response') as [IncomingMessage];
  let text = '';
  res.on('data', d => { text += String(d); });
  res.on('error', () => { /* ended by the test */ });
  if (res.statusCode !== 200) await once(res, 'end');
  return { status: res.statusCode ?? 0, text: () => text, code: () => (JSON.parse(text) as { error?: { code?: string } }).error?.code };
}

/** Ask for a stream with each of these headers together, and leave before a handler runs. */
async function leave(path: string, asks: Array<Record<string, string>>): Promise<void> {
  const before = left;
  const there = arrived;
  const requests = asks.map(headers => get({ host: '127.0.0.1', port, path, headers: { ...headers, 'x-leaves': '1' }, agent: false }));
  for (const r of requests) r.on('error', () => { /* the client's own leaving */ });
  await expect.poll(() => arrived - there, { timeout: 10_000 }).toBe(asks.length);
  for (const r of requests) r.destroy();
  await expect.poll(() => left - before, { timeout: 10_000 }).toBe(asks.length);
}

/** What the stream's frames of one kind carry. */
function frames(text: string, event: string): Array<Record<string, unknown>> {
  return text.split('\n\n').filter(f => (event ? f.startsWith(`event: ${event}\n`) : f.startsWith('data: ')))
    .map(f => JSON.parse(f.slice(f.indexOf('data: ') + 6)) as Record<string, unknown>);
}

describe('a client that left before its stream began', () => {
  it('holds none of a visitor address\'s places on /v1/events', async () => {
    const ip = '192.0.2.10';
    for (let i = 0; i < 24; i++) await leave(`/v1/events?ticket=${await ticket({ ip })}`, [{ 'x-forwarded-for': ip }]);
    // The 24 places of the address are free.
    const s = await stream(`/v1/events?ticket=${await ticket({ ip })}`, { 'x-forwarded-for': ip });
    expect(s.status).toBe(200);
  }, 20_000);

  it('holds none of the public activity stream\'s places', async () => {
    // More than the 200 places of the whole stream, from more than one address (the route takes 60 requests a minute from one).
    await leave('/v1/public/events', Array.from({ length: 205 }, (_, i) => ({ 'x-forwarded-for': `198.51.100.${1 + (i % 4)}` })));
    const ip = '198.51.100.1';
    const s = await stream('/v1/public/events', { 'x-forwarded-for': ip });
    expect(s.status).toBe(200);
  }, 20_000);
});

describe('how many streams one holder has', () => {
  it('is 50 of the public activity streams for one address, and another address still opens one', async () => {
    const statuses: number[] = [];
    for (let i = 0; i < 50; i++) statuses.push((await stream('/v1/public/events', { 'x-forwarded-for': '192.0.2.20' })).status);
    expect(statuses.every(s => s === 200)).toBe(true);
    const over = await stream('/v1/public/events', { 'x-forwarded-for': '192.0.2.20' });
    expect([over.status, over.code()]).toEqual([503, 'TOO_MANY_STREAMS']);
    expect((await stream('/v1/public/events', { 'x-forwarded-for': '192.0.2.21' })).status).toBe(200);
    // A page that closes gives its place back.
    open[0].destroy();
    await new Promise(r => setTimeout(r, 100));
    expect((await stream('/v1/public/events', { 'x-forwarded-for': '192.0.2.20' })).status).toBe(200);
  }, 30_000);

  it('is 24 visitor streams for one IPv6 network, whichever of its addresses asks', async () => {
    const statuses: number[] = [];
    for (let i = 1; i <= 25; i++) statuses.push((await stream(`/v1/events?ticket=${await ticket({ ip: `2001:db8:1:1::${i.toString(16)}` })}`)).status);
    expect(statuses.filter(s => s === 200)).toHaveLength(24);
    expect(statuses[24]).toBe(503);
    expect((await stream(`/v1/events?ticket=${await ticket({ ip: '2001:db8:1:2::1' })}`)).status).toBe(200);
  });

  it('is 500 live streams for one account, and another account still opens one', async () => {
    for (let batch = 0; batch < 10; batch++) {
      const got = await Promise.all(Array.from({ length: 50 }, async () => (await stream(`/v1/events?ticket=${await ticket({ as: 'alice' })}`)).status));
      expect(got.every(s => s === 200)).toBe(true);
    }
    const over = await stream(`/v1/events?ticket=${await ticket({ as: 'alice' })}`);
    expect([over.status, over.code()]).toEqual([503, 'TOO_MANY_STREAMS']);
    expect((await stream(`/v1/events?ticket=${await ticket({ as: 'bob' })}`)).status).toBe(200);
  }, 60_000);
});

describe('GET /v1/public/activity-feed', () => {
  it('reads the store once for every length asked, and answers the length asked', async () => {
    for (let i = 0; i < 9; i++) await recordPublicActivity(storage, config, { category: 'agents', actor: 'alice', summary: `agent ${i}`, detail: '', link: '/' });
    const items = async (limit: string): Promise<number> => {
      const res = await fetch(`http://127.0.0.1:${port}/v1/public/activity-feed?category=agents&limit=${limit}`, { headers: { 'x-forwarded-for': '192.0.2.30' } });
      return ((await res.json()) as { data: { items: unknown[] } }).data.items.length;
    };
    feedReads = 0;
    expect(await items('3')).toBe(3);
    const one = feedReads;
    expect(one).toBeGreaterThan(0);
    for (const [asked, got] of [['1', 1], ['8', 8], ['2.5', 2], ['200', 9], ['50', 9]] as const) expect(await items(asked)).toBe(got);
    expect(feedReads).toBe(one);
    // A new event is in the next answer, also at a length that was just asked.
    await recordPublicActivity(storage, config, { category: 'agents', actor: 'bob', summary: 'agent 9', detail: '', link: '/' });
    expect(await items('200')).toBe(10);
  });
});

describe('the position a stream sends', () => {
  it('says nothing of the changes on the node, and catches a reopened stream up', async () => {
    const alice = await stream(`/v1/events?ticket=${await ticket({ as: 'alice' })}`);
    const other = await stream(`/v1/events?ticket=${await ticket({ as: 'alice' })}`);
    await expect.poll(() => frames(alice.text(), 'hello').length + frames(other.text(), 'hello').length).toBe(2);
    const at = String(frames(alice.text(), 'hello')[0].at);
    expect(at).toMatch(/^[^.]+\.\d+$/);
    // Nothing changed between the two, and the two positions do not say so.
    expect(frames(other.text(), 'hello')[0].at).not.toBe(at);

    emitChange('memory', `bob@${NODE}`);
    emitChange('files', `alice@${NODE}`);
    emitChange('files', `alice@${NODE}`);
    const back = await stream(`/v1/events?since=${encodeURIComponent(at)}&ticket=${await ticket({ as: 'alice' })}`);
    await expect.poll(() => frames(back.text(), 'catchup')).toEqual([{ domains: ['files'] }]);

    // A position nobody gave, the same number a little further, and a plain count: reload everything.
    const [boot, digits] = at.split('.');
    for (const bad of [`${boot}.${BigInt(digits) + 1n}`, `${boot}.0`, `other.${digits}`]) {
      const s = await stream(`/v1/events?since=${encodeURIComponent(bad)}&ticket=${await ticket({ as: 'alice' })}`);
      await expect.poll(() => frames(s.text(), 'catchup')).toEqual([{ domains: null }]);
    }
  });
});

describe('what a catch-up tells', () => {
  it('is each different change once, oldest first', () => {
    const journal = createChangeJournal({ boot: 'b1' });
    for (let i = 0; i < 500; i++) { journal.record({ domain: 'memory', ownerGaii: `alice@${NODE}` }); journal.record({ domain: 'files' }); }
    expect(journal.since('b1.0')?.map(e => e.domain)).toEqual(['memory', 'files']);
    expect(journal.since('b1.999')?.map(e => e.domain)).toEqual(['files']);
    expect(journal.since('b1.1000')).toEqual([]);
  });

  it('is everything, said as null, past 1000 different changes', () => {
    const journal = createChangeJournal({ boot: 'b1' });
    for (let i = 0; i < 1001; i++) journal.record({ domain: `workspace:o${i}/ws`, organismId: `o${i}` });
    expect(journal.since('b1.0')).toBeNull();
    expect(journal.since('b1.1')).toHaveLength(1000);
  });
});

describe('a public workspace that many streams follow', () => {
  it('is read once for all of them', async () => {
    let reads = 0;
    const counting = new Proxy(storage, {
      get(target, prop) {
        const value = Reflect.get(target, prop, target) as unknown;
        if (typeof value !== 'function') return value;
        return (...args: unknown[]) => { if (/memory/i.test(String(prop))) reads++; return (value as (...a: unknown[]) => unknown).apply(target, args); };
      },
    });
    const ask = (org: string): Promise<boolean> => hearsPublicWorkspaceChange(counting, config, org, 'ws-1', `organism.${org}.w.ws-1.notes.r1.latest`);
    expect(await ask('org-one')).toBe(false);
    const one = reads;
    expect(one).toBeGreaterThan(0);
    reads = 0;
    await Promise.all(Array.from({ length: 40 }, () => ask('org-many')));
    expect(reads).toBe(one);
  });
});
