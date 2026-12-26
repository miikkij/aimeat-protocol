/**
 * @file test/unit/portfolio-page-switch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The welcome page's settings and its builder, with the real routes on a real SQLite store
 *   (security review portion 64):
 *   - a page made before the first agent keeps its settings under the person, so switching it off or
 *     limiting who may open it after an agent is connected changes the page that is served
 *     (F-0b03867589), and a switch-off made before this rule takes effect at the next start;
 *   - GET /v1/portfolio/catalog gives an outside app nothing of the owner's (F-ab70dda376);
 *   - PUT /v1/portfolio/upload holds no more of a body than the page limit (F-0ab553a7a0).
 * @usage cd aimeat && pnpm exec vitest run test/unit/portfolio-page-switch.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { Router } from 'express';
import { portfolioRouter } from '../../src/routes/portfolio.js';
import { issueJWT } from '../../src/auth/jwt.js';
import { settleWelcomePagesOnce } from '../../src/services/portfolio/settle-pages-once.js';
import { provenanceUnitNode, ghiiOf, gaiiOf, NODE_ID, type ProvenanceUnitNode } from '../helpers/provenance-unit-node.js';

const PAGE = '<!doctype html><html><body><h1>Welcome</h1></body></html>';
const KEY = 'portfolio.config';
const ALL = ['memory:read', 'memory:write', 'storage:read', 'storage:write'];
let node: ProvenanceUnitNode;
let base = '';

beforeAll(async () => {
  node = await provenanceUnitNode((config, storage) => [
    // Where this node listens, for the request that is written by hand below.
    Router().use((req, _res, next) => { base = `http://127.0.0.1:${req.socket.localPort}`; next(); }), portfolioRouter(config, storage),
  ], { publishGate: 'off' });
  expect((await node.call('/v1/portfolio/data/nobody')).status).toBe(404);
}, 60_000);
afterAll(async () => { await node.close(); });

const put = (token: string, body: Record<string, unknown>) => node.call('/v1/portfolio/config', { method: 'PUT', token, body });
/** What a visitor with no account gets at the page's address. */
const visit = async (name: string) => (await node.call(`/v1/portfolio/data/${name}`)).status;
const stored = async (gaii: string) => (await node.storage.getMemory(gaii, KEY))?.value as Record<string, unknown> | undefined;
const shown = async (token: string) => (await node.call('/v1/portfolio/config', { token })).body.data;

/** A person whose page went on the web before they had an agent, and who has one now. */
async function pageThenAgent(name: string, settings: Record<string, unknown> = {}): Promise<{ person: string; agent: string }> {
  const person = await node.owner(name);
  expect((await node.call('/v1/portfolio/upload', { method: 'PUT', token: person, body: { html: PAGE, enable: true } })).status).toBe(200);
  if (Object.keys(settings).length) expect((await put(person, settings)).status).toBe(200);
  return { person, agent: await node.agent('helper', name, ALL) };
}

describe('a page made before the first agent', () => {
  it('goes off the web when its owner switches it off, and comes back when it is switched on', async () => {
    const { person } = await pageThenAgent('alice');
    expect(await visit('alice')).toBe(200);
    expect((await put(person, { enabled: false })).status).toBe(200);
    expect(await visit('alice')).toBe(404);
    expect((await shown(person)).config.enabled).toBe(false);
    expect((await put(person, { enabled: true })).status).toBe(200);
    expect(await visit('alice')).toBe(200);
  });

  it('opens for signed-in people only when its owner says so', async () => {
    const { person } = await pageThenAgent('bob');
    expect((await put(person, { access: 'signed-in' })).status).toBe(200);
    expect(await visit('bob')).toBe(401);
    expect((await shown(person)).access).toBe('signed-in');
  });

  it('keeps who may open it through a later save of other settings and through a new publish', async () => {
    const { person, agent } = await pageThenAgent('carol', { access: 'signed-in' });
    expect((await put(person, { title: 'Carol', enabled: true })).status).toBe(200);
    expect(await visit('carol')).toBe(401);
    expect((await node.call('/v1/portfolio/upload', { method: 'PUT', token: agent, body: { html: PAGE, enable: true } })).body.data.served).toBe(true);
    expect(await visit('carol')).toBe(401);
    expect(await stored(ghiiOf('carol'))).toMatchObject({ enabled: true, access: 'signed-in', title: 'Carol' });
  });

  it('switched off and on again keeps who may open it, also beside a record that says nothing about it', async () => {
    const { person } = await pageThenAgent('mia', { access: 'signed-in' });
    const at = '2026-11-02T10:00:00.000Z';
    await node.storage.setMemory({ key: KEY, ownerGaii: gaiiOf('helper', 'mia'), value: { title: 'Mia' }, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    await put(person, { enabled: false });
    expect(await visit('mia')).toBe(404);
    await put(person, { enabled: true });
    expect(await visit('mia')).toBe(401);
  });

  it('switched on by two records at once goes off with one switch', async () => {
    const { person } = await pageThenAgent('dave');
    const at = new Date().toISOString();
    await node.storage.setMemory({ key: KEY, ownerGaii: gaiiOf('helper', 'dave'), value: { enabled: true }, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
    expect((await put(person, { enabled: false })).status).toBe(200);
    expect(await visit('dave')).toBe(404);
  });

  it('switched off and on again keeps who may open it when two records were on', async () => {
    // Several people: the two records can be written in the same millisecond, and each order must hold.
    for (const name of ['nina', 'olga', 'pete', 'quin', 'rosa']) {
      const { person } = await pageThenAgent(name);
      const at = new Date().toISOString();
      await node.storage.setMemory({ key: KEY, ownerGaii: gaiiOf('helper', name), value: { access: 'signed-in', enabled: true }, visibility: 'owner', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
      const seen = [await visit(name)];
      expect((await put(person, { enabled: false })).status).toBe(200);
      seen.push(await visit(name));
      expect((await put(person, { enabled: true })).status).toBe(200);
      seen.push(await visit(name));
      expect([name, ...seen]).toEqual([name, 401, 404, 401]);
    }
  });
});

it('the first settings of a person with an agent are stored under that agent, as before', async () => {
  const person = await node.owner('erin');
  await node.agent('helper', 'erin', ALL);
  expect((await put(person, { enabled: true, title: 'Erin' })).status).toBe(200);
  expect(await stored(gaiiOf('helper', 'erin'))).toMatchObject({ enabled: true, title: 'Erin' });
  expect(await stored(ghiiOf('erin'))).toBeUndefined();
});

describe('settleWelcomePagesOnce', () => {
  const record = (ownerGaii: string, value: Record<string, unknown>, updatedAt: string) => node.storage.setMemory({
    key: KEY, ownerGaii, value, visibility: 'owner', tags: ['portfolio'], ttlHours: null, version: 1, createdAt: updatedAt, updatedAt,
  } as never);
  const EARLY = '2026-11-01T10:00:00.000Z';
  const LATE = '2026-11-02T10:00:00.000Z';

  it('applies a switch-off and a limit that were saved beside the served settings, and touches no other page', async () => {
    const pages: Array<[string, Record<string, unknown>, Record<string, unknown>, string, number]> = [
      ['frank', { enabled: true, title: 'F' }, { enabled: false }, LATE, 404],
      ['grace', { enabled: true }, { access: 'signed-in' }, LATE, 401],
      ['heidi', { enabled: true }, { title: 'only a title' }, LATE, 200],
      ['ivan', { enabled: true }, { enabled: false }, '2026-10-31T10:00:00.000Z', 200],
      ['judy', { enabled: true, access: 'signed-in' }, { access: null }, LATE, 401],
    ];
    for (const [name, own, agents] of pages.map(p => [p[0], p[1], p[2]] as const)) {
      await node.owner(name);
      await node.agent('helper', name, ALL);
      await record(ghiiOf(name), own, EARLY);
      await record(gaiiOf('helper', name), agents, pages.find(p => p[0] === name)![3]);
    }
    expect(await settleWelcomePagesOnce(node.storage, node.config)).toEqual({ pages: 3 });
    for (const [name, , , , status] of pages) expect([name, await visit(name)]).toEqual([name, status]);
    expect(await stored(ghiiOf('frank'))).toMatchObject({ enabled: false, title: 'F' });
    expect(await stored(ghiiOf('heidi'))).toMatchObject({ enabled: true, title: 'only a title' });
    expect(await settleWelcomePagesOnce(node.storage, node.config)).toBeNull();
  });
});

describe('GET /v1/portfolio/catalog', () => {
  const memory = (ownerGaii: string, key: string, visibility: string) => node.storage.setMemory({
    key, ownerGaii, value: { text: `text of ${key}` }, visibility, tags: [], ttlHours: null, version: 1, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
  } as never);
  const image = (ownerGaii: string, key: string, visibility: string) => node.storage.createStorageFile({
    key, ownerGaii, visibility, mimeType: 'image/png', size: 3, data: Buffer.from('png'), createdAt: new Date().toISOString(),
  } as never);
  const catalog = async (token: string) => {
    const r = await node.call('/v1/portfolio/catalog', { token });
    return { status: r.status, keys: (r.body.data?.memories ?? []).map((m: { key: string }) => m.key).sort(), images: (r.body.data?.images ?? []).map((i: { key: string }) => i.key).sort(), all: r.body.data };
  };

  it('gives the owner, their agent and their app what it gave, and an outside app nothing', async () => {
    const person = await node.owner('kate');
    const agent = await node.agent('helper', 'kate', ALL);
    const app = await node.app('kate', 'builder.html', ['memory:read', 'storage:read']);
    const helper = gaiiOf('helper', 'kate');
    await memory(helper, 'notes.plan', 'owner');
    await memory(helper, 'notes.open', 'public');
    await image(helper, 'face.png', 'public');
    await image(helper, 'passport.png', 'private');

    const everything = { status: 200, keys: ['notes.open', 'notes.plan'], images: ['face.png', 'passport.png'] };
    for (const token of [person, agent, app]) expect(await catalog(token)).toMatchObject(everything);

    const geai = `eco:drum-news#${ghiiOf('kate')}`;
    await node.storage.createEcosystemApp({
      app: 'drum-news', owner: 'kate', geai, publicKey: 'k', scopes: ['memory:read'], dataAreas: [], status: 'active', morselBalance: 0,
      createdAt: new Date().toISOString(), lastSeen: new Date().toISOString(),
    } as never);
    await node.storage.createSession({ sessionId: 's-eco', gaii: geai, owner: 'kate', issuedAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
    const outside = await issueJWT({ sub: geai, owner: 'kate', node: NODE_ID, roles: ['ecosystem'], scopes: ['memory:read'], eco_app: 'drum-news' } as never, 3600, 's-eco');
    expect((await catalog(outside)).all).toEqual({ images: [], apps: [], boards: [], cortex: [], memories: [] });
  });
});

describe('PUT /v1/portfolio/upload with a raw page', () => {
  const upload = async (token: string, body: string) => (await fetch(`${base}/v1/portfolio/upload`, {
    method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'text/html' }, body,
  })).status;

  it('stores a page up to the limit, and refuses a longer body without holding it', async () => {
    const person = await node.owner('leo');
    const limit = (node.config.portfolioMaxSizeKb ?? 512) * 1024;
    expect(await upload(person, 'x'.repeat(limit))).toBe(200);
    // The node runs in this process, so the buffers its handlers join are seen here.
    const joined = vi.spyOn(Buffer, 'concat');
    try {
      expect(await upload(person, 'y'.repeat(limit * 8))).toBe(413);
      const largest = Math.max(0, ...joined.mock.calls.map(([parts]) => parts.reduce((n, p) => n + p.length, 0)));
      expect(largest).toBeLessThanOrEqual(limit);
    } finally { joined.mockRestore(); }
    expect((await node.storage.getStorageFile(ghiiOf('leo'), 'portfolio/index.html'))?.size).toBe(limit);
  });
});
