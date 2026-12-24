/**
 * @file test/unit/capability-reader-view.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the capability registry answers somebody who does not own an entry, over the real
 *   router (routes/capabilities.ts) and SQLite: the public form of a record on the list and the read,
 *   the statuses and the page size of a list without an account, "not found" for a
 *   telemetry ping on a hidden entry, the ids and the sources the node keeps for itself, and the
 *   owner's side, which manages an entry one of the owner's agents made.
 * @usage cd aimeat && pnpm exec vitest run test/unit/capability-reader-view.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 33: F-c49030dd0d, F-317f51c6c5, F-24202330e9,
 *     F-d08238956e, F-b2105d9a8d, F-939afa12ce, F-e022fccfaf).
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, CapabilityRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { capabilitiesRouter } from '../../src/routes/capabilities.js';

const NODE = 'aimeat-unit-capview-001';
const ALICE = `alice@${NODE}`;
const config = {
  ...loadConfig().config, nodeId: NODE, capabilityPublishing: 'open', capabilityWebhooks: 'allowlist_only', capabilityWebhookDomainAllowlist: ['hooks.example.test'],
} as AimeatConfig;
const AS: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] },
  bot: { sub: `bot#${ALICE}`, owner: 'alice', roles: ['agent'], scopes: ['capability:write', 'work:request'] },
  operator: { sub: 'carol', owner: 'carol', roles: ['owner', 'operator'], scopes: [] },
};
const HOOK = 'https://hooks.example.test/in?key=hook-secret';

let storage: Storage;
let server: Server;
let base = '';

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const [name, roles] of [['alice', ['owner']], ['bob', ['owner']], ['carol', ['owner', 'operator']]] as const) {
    await storage.createOwner({ name, publicKey: `pk-${name}`, roles, createdAt: new Date().toISOString() } as never);
  }
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { const as = req.headers['x-as']; if (typeof as === 'string') req.auth = AS[as] as never; next(); });
  app.use(capabilitiesRouter(config, storage));
  server = await new Promise<Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise(resolve => server.close(resolve)); });

async function ask(as: string | null, method: string, path: string, body?: unknown) {
  const res = await fetch(`${base}${path}`, {
    method, headers: { 'content-type': 'application/json', ...(as ? { 'x-as': as } : {}) }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  const parsed = text ? JSON.parse(text) as { data?: Record<string, unknown>; error?: { code: string } } : {};
  return { status: res.status, data: parsed.data as never as CapabilityRecord & { has_webhook?: boolean; capabilities?: Array<CapabilityRecord & { has_webhook?: boolean }>; total?: number }, code: parsed.error?.code };
}
const create = async (as: string, over: Record<string, unknown>) => {
  const out = await ask(as, 'POST', '/v1/capabilities', { name: String(over.id), summary: 's', visibility: 'public', status: 'active', ...over });
  expect(out, JSON.stringify(out)).toMatchObject({ status: 201 });
  return out.data;
};

describe('the record as somebody outside the owner\'s side reads it', () => {
  it('names no webhook address, operator note or error text, on the list and the read, and says there is a webhook', async () => {
    await create('alice', { id: 'hooked', callable: true, webhookUrl: HOOK });
    await storage.updateCapability('hooked', { operatorOverride: { disabled: false, notes: 'operator-note' } as never, rejectionReason: 'was-refused' });
    await storage.incrementCapabilityStats('hooked', { success: 0, error: 1, totalMs: 5, lastError: 'caller-text' });
    for (const as of [null, 'bob']) {
      const read = await ask(as, 'GET', '/v1/capabilities/hooked');
      expect(read).toMatchObject({ status: 200, data: { id: 'hooked', name: 'hooked', callable: true, webhookUrl: null, has_webhook: true, stats: { errorCount: 1, lastError: null } } });
      const list = await ask(as, 'GET', '/v1/capabilities');
      expect(list.data.capabilities).toMatchObject([{ id: 'hooked', has_webhook: true }]);
      expect(JSON.stringify([read, list])).not.toMatch(/hook-secret|operator-note|was-refused|caller-text/);
    }
    // A text the owner's side reports itself is the owner's to publish, until a caller's call fails again.
    expect((await ask('alice', 'POST', '/v1/capabilities/hooked/telemetry', { status: 'error', error: 'down until noon' })).status).toBe(204);
    expect((await ask(null, 'GET', '/v1/capabilities/hooked')).data.stats).toMatchObject({ errorCount: 2, lastError: 'down until noon' });
    await storage.incrementCapabilityStats('hooked', { success: 1, error: 0, totalMs: 5 });
    expect((await ask(null, 'GET', '/v1/capabilities/hooked')).data.stats.lastError).toBe('down until noon');
    await storage.incrementCapabilityStats('hooked', { success: 0, error: 1, totalMs: 5, lastError: 'caller-text' });
    expect((await ask(null, 'GET', '/v1/capabilities/hooked')).data.stats.lastError).toBe(null);
    // The owner, the owner's agent and the operator read the stored record.
    for (const as of ['alice', 'bot', 'operator']) {
      for (const path of ['/v1/capabilities/hooked', '/v1/capabilities']) {
        const text = JSON.stringify(await ask(as, 'GET', path));
        for (const kept of ['hook-secret', 'operator-note', 'caller-text']) expect(text, `${as} ${path}`).toContain(kept);
      }
    }
  });

  it('is on a list without an account only when it was published', async () => {
    for (const [id, status] of [['live', 'active'], ['old', 'deprecated'], ['drafted', 'draft'], ['waiting', 'pending_review'], ['refused', 'rejected']]) {
      await create('alice', { id });
      await storage.updateCapability(id!, { status: status as never });
    }
    const listed = async (as: string | null, status?: string) => (await ask(as, 'GET', `/v1/capabilities${status ? `?status=${status}` : ''}`)).data.capabilities!.map(c => c.id).sort();
    expect(await listed(null)).toEqual(['live']);
    expect(await listed(null, 'deprecated')).toEqual(['old']);
    for (const status of ['draft', 'pending_review', 'rejected']) expect(await listed(null, status), status).toEqual([]);
    expect(await listed('alice', 'draft')).toEqual(['drafted']);
    expect(await listed('operator', 'pending_review')).toEqual(['waiting']);
  });

  it('comes at most 100 to a page without an account and 500 with one, whatever is asked for', async () => {
    const one = await create('alice', { id: 'page-0' });
    for (let i = 1; i < 130; i++) await storage.createCapability({ ...one, id: `page-${i}`, source: { ...one.source, ref: `page-${i}` } });
    const count = async (as: string | null, query: string) => (await ask(as, 'GET', `/v1/capabilities?${query}`)).data.capabilities!.length;
    expect(await count(null, 'per_page=1000000')).toBe(100);
    expect(await count(null, 'per_page=100&page=2')).toBe(30);
    expect(await count(null, 'per_page=-1&page=-5')).toBe(20);
    expect(await count(null, '')).toBe(20);
    expect(await count('bob', 'per_page=500')).toBe(130);
  });
});

describe('an entry the caller may not read', () => {
  it('keeps its counters when somebody else sends a telemetry ping', async () => {
    await create('alice', { id: 'hidden', visibility: 'private' });
    for (const status of ['error', 'success']) {
      expect(await ask('bob', 'POST', '/v1/capabilities/hidden/telemetry', { status, error: 'x' })).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    }
    expect(await ask('bob', 'POST', '/v1/capabilities/no-such-entry/telemetry', { status: 'error' })).toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect((await ask('alice', 'GET', '/v1/capabilities/hidden')).data).toMatchObject({ stats: { totalInvocations: 0, errorCount: 0, successCount: 0, lastError: null } });
  });

  it('a published one takes both, and a vouch comes back after the entry was hidden', async () => {
    await create('alice', { id: 'shown' });
    expect((await ask('bob', 'POST', '/v1/capabilities/shown/vouch', {})).status).toBe(200);
    expect((await ask('bob', 'POST', '/v1/capabilities/shown/telemetry', { status: 'success', duration_ms: 5 })).status).toBe(204);
    expect((await ask('alice', 'GET', '/v1/capabilities/shown')).data).toMatchObject({ stats: { successCount: 1 }, trust: { vouchCount: 1 } });
    expect((await ask('alice', 'PUT', '/v1/capabilities/shown', { visibility: 'private' })).status).toBe(200);
    expect((await ask('bob', 'DELETE', '/v1/capabilities/shown/vouch')).status).toBe(200);
    expect((await ask('alice', 'GET', '/v1/capabilities/shown')).data).toMatchObject({ trust: { vouchCount: 0 } });
  });
});

describe('a write on an entry the caller may not read', () => {
  const WRITES = [['PUT', '', { summary: 'mine' }], ['DELETE', '', undefined], ['POST', '/vouch', {}], ['DELETE', '/vouch', undefined],
    ['POST', '/telemetry', { status: 'success' }], ['POST', '/test', { input: {} }]] as const;

  it('ATTACK: the answer is the one of an id that does not exist, so it tells nobody that the id is in use', async () => {
    await create('alice', { id: 'secret-plan', visibility: 'private', callable: true });
    await create('alice', { id: 'unfinished', status: 'draft' });
    for (const [method, tail, body] of WRITES) {
      for (const id of ['secret-plan', 'unfinished', 'no-such-entry']) {
        expect(await ask('bob', method, `/v1/capabilities/${id}${tail}`, body), `${method} ${id}${tail}`).toEqual({ status: 404, data: undefined, code: 'NOT_FOUND' });
      }
    }
    for (const id of ['secret-plan', 'unfinished']) {
      expect((await ask('alice', 'GET', `/v1/capabilities/${id}`)).data).toMatchObject({ summary: 's', trust: { vouchCount: 0 }, stats: { totalInvocations: 0 } });
    }
  });

  it('KEPT: a published one says 403 to another person\'s change, the owner\'s side writes a private one, and the operator passes', async () => {
    await create('alice', { id: 'known' });
    for (const [method, tail, body] of [WRITES[0], WRITES[1], WRITES[5]]) {
      expect(await ask('bob', method, `/v1/capabilities/known${tail}`, body), method + tail).toMatchObject({ status: 403, code: 'FORBIDDEN' });
    }
    await create('alice', { id: 'mine', visibility: 'private' });
    expect((await ask('alice', 'POST', '/v1/capabilities/mine/telemetry', { status: 'success' })).status).toBe(204);
    expect((await ask('operator', 'PUT', '/v1/capabilities/mine', { summary: 'looked at' })).status).toBe(200);
    expect((await ask('alice', 'DELETE', '/v1/capabilities/mine')).status).toBe(200);
  });
});

describe('what the node keeps for itself', () => {
  it('the ids of the entries its scan makes, and the source of such an entry', async () => {
    for (const id of ['ext:weather:go', 'action:bot#alice@n:go', 'cortex:alice/charts', 'app-tool:alice/a.html:t', 'offering:x']) {
      expect(await ask('bob', 'POST', '/v1/capabilities', { id, name: 'planted', summary: 's', visibility: 'public' }), id).toMatchObject({ status: 400, code: 'INVALID_INPUT' });
      expect((await ask('operator', 'GET', `/v1/capabilities/${encodeURIComponent(id)}`)).status, id).toBe(404);
    }
    const made = await create('alice', { id: 'own' });
    const scanned = { ...made, id: 'ext:weather:go', source: { type: 'extension', ref: 'ext:weather:go', version: '1' } } as CapabilityRecord;
    await storage.createCapability(scanned);
    const path = '/v1/capabilities/ext%3Aweather%3Ago';
    expect(await ask('alice', 'PUT', path, { source: { type: 'manual', ref: 'manual', version: '1.0.0' }, webhookUrl: HOOK })).toMatchObject({ status: 400, code: 'SOURCE_FIXED' });
    expect((await ask('alice', 'GET', path)).data).toMatchObject({ source: { type: 'extension', ref: 'ext:weather:go' }, webhookUrl: null });
    // The owner's words on it, and the whole record sent back, are taken as before.
    expect(await ask('alice', 'PUT', path, { ...scanned, summary: 'in my words' })).toMatchObject({ status: 200, data: { summary: 'in my words' } });
  });

  it('the person\'s own ids and sources stay free', async () => {
    expect(await create('bob', { id: 'extended-weather' })).toMatchObject({ id: 'extended-weather' });
    expect((await ask('bob', 'PUT', '/v1/capabilities/extended-weather', { summary: 'new' })).data).toMatchObject({ summary: 'new' });
  });
});

describe('an entry an agent made', () => {
  it('is managed by its owner\'s side, and by nobody else; the agent with the permission manages the owner\'s too', async () => {
    const made = await create('bot', { id: 'by-bot', visibility: 'private' });
    expect(made.ownerGhii).toBe(`bot#${ALICE}`);
    expect((await ask('bob', 'PUT', '/v1/capabilities/by-bot', { summary: 'mine now' })).status).toBe(404);
    expect((await ask('bob', 'DELETE', '/v1/capabilities/by-bot')).status).toBe(404);
    expect((await ask('alice', 'GET', '/v1/capabilities/by-bot')).status).toBe(200);
    expect(await ask('alice', 'PUT', '/v1/capabilities/by-bot', { summary: 'the owner says' })).toMatchObject({ status: 200, data: { summary: 'the owner says' } });
    expect((await ask('alice', 'DELETE', '/v1/capabilities/by-bot')).status).toBe(200);
    expect((await ask('alice', 'GET', '/v1/capabilities/by-bot')).status).toBe(404);
    await create('alice', { id: 'by-alice', visibility: 'private' });
    expect((await ask('bot', 'PUT', '/v1/capabilities/by-alice', { summary: 'the agent says' })).status).toBe(200);
    expect((await ask('alice', 'GET', '/v1/capabilities/by-alice')).data).toMatchObject({ summary: 'the agent says', ownerGhii: ALICE });
    expect((await ask('bot', 'DELETE', '/v1/capabilities/by-alice')).status).toBe(200);
    expect((await ask('alice', 'GET', '/v1/capabilities/by-alice')).status).toBe(404);
    // One another agent of the same person registered.
    await create('bot', { id: 'by-sibling', visibility: 'private' });
    await storage.updateCapability('by-sibling', { ownerGhii: `helper#${ALICE}` } as never);
    expect((await ask('bot', 'PUT', '/v1/capabilities/by-sibling', { summary: 'and here' })).status).toBe(200);
  });
});
