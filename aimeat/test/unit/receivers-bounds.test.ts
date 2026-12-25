/**
 * @file test/unit/receivers-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an incoming webhook gives and takes. A test merge by a program that may not read
 *   answers what the program sent and whether it fits. An agent that manages webhooks gets no API key that
 *   reads or deletes the owner's records beyond what the agent itself may do. Two changes at once keep
 *   each other's settings, and the limits on keys and on webhooks hold under parallel calls. The size
 *   limit counts the unpacked message, and a record id stays in the webhook's own space. The real
 *   routes on real SQLite storage; no request leaves the machine.
 * @usage cd aimeat && pnpm exec vitest run test/unit/receivers-bounds.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-aa58cb5287, F-f88532fa4e, F-6cbab91f3a,
 *     F-4891b9c607, F-d457b3b845, F-008bba2da2).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { gzipSync } from 'node:zlib';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { startAdminNode, type AdminNode, type Answer } from './admin-node-harness.js';
import { receiversRouter } from '../../src/routes/receivers.js';
import { receiveRouter } from '../../src/routes/receivers-receive.js';
import { updateSettings } from '../../src/services/receivers/manage.js';
import { MAX_RECEIVERS } from '../../src/services/receivers/contract.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { issueJWT } from '../../src/auth/jwt.js';
import type { Storage } from '../../src/storage/interface.js';

let node: AdminNode;
let receive: http.Server;
beforeAll(async () => {
  node = await startAdminNode('receivers-bounds', (config, storage) => [receiversRouter(config, storage), receiveRouter(config, storage)]);
  const app = express();
  app.use(express.json());
  app.use(receiveRouter(node.config, node.storage));
  receive = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
}, 60_000);
afterAll(async () => {
  receive.closeAllConnections();
  await new Promise(resolve => receive.close(() => resolve(null)));
  await node.stop();
});

const alice = (): string => `alice@${node.nodeId}`;
async function stored(key: string, value: unknown, ownerGaii = alice()): Promise<void> {
  const now = new Date().toISOString();
  await node.storage.setMemory({ ownerGaii, key, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
}
const valueAt = async (key: string, ownerGaii = alice()): Promise<unknown> => (await node.storage.getMemory(ownerGaii, key))?.value;
async function make(body: Record<string, unknown>, token = node.aliceToken): Promise<string> {
  const r = await node.call('POST', '/v1/receivers', token, body);
  expect(r.status, r.text).toBe(201);
  return r.body.data.key as string;
}
const send = (method: string, name: string, key: string, body?: unknown, tail = ''): Promise<Answer> =>
  node.call(method, `/v1/receive/alice/${name}${tail}`, key, body);

/** One of alice's agents with these words, and its token. */
async function agentWith(name: string, scopes: string[]): Promise<string> {
  const gaii = await node.addAgent(name, 'alice', { defaultScopes: scopes } as never);
  const id = `s-${gaii}`;
  const at = new Date().toISOString();
  await node.storage.createSession({ sessionId: id, gaii, owner: 'alice', issuedAt: at, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  return issueJWT({ sub: gaii, owner: 'alice', node: node.nodeId, roles: ['agent'], scopes } as never, 3600, id);
}

describe('a test merge (PATCH with dry_run)', () => {
  it('without the verb read answers the key, the fields sent and that they fit, and no stored field', async () => {
    await stored('crm.customer', { name: 'carol', phone: '555-0100' });
    const key = await make({ name: 'merger', target: { key: 'crm.customer' }, verbs: ['merge'] });
    for (const [body, fields] of [[{}, []], [{ city: 'Turku' }, ['city']]] as const) {
      const r = await send('PATCH', 'merger', key, body, '?dry_run=true');
      expect(r.status).toBe(200);
      expect(r.body.data).toEqual({ dry_run: true, key: 'crm.customer', fits: true, would_merge: body, fields });
      expect(r.text).not.toContain('555-0100');
    }
    // The use it is for: the merge itself still works and leaves the other fields.
    expect((await send('PATCH', 'merger', key, { city: 'Turku' })).status).toBe(200);
    expect(await valueAt('crm.customer')).toEqual({ name: 'carol', phone: '555-0100', city: 'Turku' });
    // The program may not read, by the verb's own rule.
    const read = await send('GET', 'merger', key);
    expect([read.status, read.body.error?.code]).toEqual([403, 'VERB_NOT_ALLOWED']);
  });

  it('with the verb read answers the whole merged value', async () => {
    await stored('crm.supplier', { name: 'dave' });
    const key = await make({ name: 'reader', target: { key: 'crm.supplier' }, verbs: ['merge', 'read'] });
    const r = await send('PATCH', 'reader', key, { city: 'Oulu' }, '?dry_run=true');
    expect(r.body.data.would_write).toEqual({ name: 'dave', city: 'Oulu' });
    expect(await valueAt('crm.supplier')).toEqual({ name: 'dave' });
  });
});

describe('an agent that manages incoming webhooks', () => {
  it('gets no key that reads or deletes more than the agent itself may, and is told what to do instead', async () => {
    await stored('diary.monday', { text: 'private words' });
    const manager = await agentWith('manager', ['receivers:manage', 'receivers:read', 'memory:read', 'memory:write']);
    for (const [name, verbs, word] of [['peek', ['read'], 'memory:read-as-owner'], ['wipe', ['delete'], 'memory:write-as-owner']] as const) {
      for (const target of [{ prefix: 'diary' }, { key: 'diary.monday' }]) {
        const r = await node.call('POST', '/v1/receivers', manager, { name, target, verbs });
        expect([r.status, r.body.error?.code]).toEqual([403, 'SCOPE_DENIED']);
        expect(r.body.error?.message).toContain(word);
        expect(r.body.error?.message).toContain('propose');
        expect((await node.call('GET', `/v1/receivers/${name}`, node.aliceToken)).status).toBe(404);
      }
    }
    // Writing is what the permission is for, and the agent gets that key.
    await make({ name: 'writer', target: { prefix: 'diary' } }, manager);
    // The verb cannot be added afterwards, nor the key of a webhook that reads be taken over.
    const wider = await node.call('PATCH', '/v1/receivers/writer', manager, { verbs: ['read'] });
    expect([wider.status, wider.body.error?.code]).toEqual([403, 'SCOPE_DENIED']);
    const ownKey = await make({ name: 'mine', target: { prefix: 'diary' }, verbs: ['read'] });
    const taken = await node.call('POST', '/v1/receivers/mine/rotate', manager, {});
    expect([taken.status, taken.body.error?.code]).toEqual([403, 'SCOPE_DENIED']);
    expect((await send('GET', 'mine', ownKey, undefined, '/monday')).body.data.value).toEqual({ text: 'private words' });
    // What does not give it a record stays the agent's: the settings and the pause of that webhook.
    expect((await node.call('PATCH', '/v1/receivers/mine', manager, { display_name: 'Diary' })).status).toBe(200);
    expect((await node.call('POST', '/v1/receivers/mine/pause', manager, {})).status).toBe(200);
    // It proposes one that reads; the owner decides.
    const asked = await node.call('POST', '/v1/receivers/proposals', manager, { name: 'asked', target: { prefix: 'diary' }, verbs: ['read'] });
    expect(asked.status).toBe(201);
    expect(asked.body.data.key).toBeUndefined();
  });

  it('that may read or write as the owner makes such a webhook itself, and rotates its key', async () => {
    await stored('ledger.may', { sum: 3 });
    const trusted = await agentWith('trusted', ['receivers:manage', 'memory:read-as-owner', 'memory:write-as-owner']);
    const key = await make({ name: 'ledger', target: { prefix: 'ledger' }, verbs: ['read', 'delete'] }, trusted);
    expect((await send('GET', 'ledger', key, undefined, '/may')).body.data.value).toEqual({ sum: 3 });
    expect((await node.call('POST', '/v1/receivers/ledger/rotate', trusted, {})).status).toBe(200);
  });
});

/** Run `work` while every list of records answers a moment late, so parallel calls all have their count before one writes. */
async function withSlowLists<T>(work: () => Promise<T>): Promise<T> {
  const storage = node.storage as unknown as { listMemory: (...args: unknown[]) => Promise<unknown> };
  const real = storage.listMemory;
  storage.listMemory = async (...args) => {
    const rows = await real.apply(node.storage, args);
    await new Promise(resolve => setTimeout(resolve, 25));
    return rows;
  };
  try { return await work(); } finally { storage.listMemory = real; }
}

describe('changes and limits at the same time', () => {
  it('a change of the name does not bring back a verb the owner takes away in between', async () => {
    await make({ name: 'raced', target: { key: 'race.one' }, verbs: ['read'] });
    const owner = callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, node.nodeId, node.storage);
    let crossed = false;
    // The other change lands right after this one has read the webhook.
    const storage = new Proxy(node.storage, {
      get(target, prop) {
        const real = (target as unknown as Record<PropertyKey, unknown>)[prop];
        if (typeof real !== 'function') return real;
        if (prop !== 'getMemory') return real.bind(target);
        return async (ns: string, k: string) => {
          const rec = await target.getMemory(ns, k);
          if (!crossed && k.endsWith('raced')) {
            crossed = true;
            await updateSettings({ storage: target, config: node.config }, owner, 'raced', { verbs: ['write'], limits: { per_day: 7 } });
          }
          return rec;
        };
      },
    }) as Storage;
    await updateSettings({ storage, config: node.config }, owner, 'raced', { display_name: 'Renamed' });
    expect(crossed).toBe(true);
    const r = (await node.call('GET', '/v1/receivers/raced', node.aliceToken)).body.data.receiver;
    expect({ verbs: r.verbs, per_day: r.limits.per_day, display_name: r.display_name }).toEqual({ verbs: ['write'], per_day: 7, display_name: 'Renamed' });
  });

  it('parallel calls make at most the keys the owner allowed', async () => {
    const key = await make({ name: 'few', target: { prefix: 'few', max_keys: 3 } });
    const answers = await withSlowLists(() => Promise.all(Array.from({ length: 12 }, (_, i) => send('POST', 'few', key, { i }, `/k${i}`))));
    expect(answers.filter(a => a.status === 201)).toHaveLength(3);
    expect(new Set(answers.filter(a => a.status !== 201).map(a => a.body.error?.code))).toEqual(new Set(['PREFIX_FULL']));
    expect(await node.storage.listMemory(alice(), { prefix: 'few.' })).toHaveLength(3);
    // A key that is there takes the next message.
    const [there] = await node.storage.listMemory(alice(), { prefix: 'few.' });
    expect((await send('POST', 'few', key, { again: true }, `/${there!.key.slice(4)}`)).status).toBe(200);
  });

  it('parallel calls make at most the webhooks an account may hold', async () => {
    const have = (await node.call('GET', '/v1/receivers', node.aliceToken)).body.data.receivers.length as number;
    for (let i = have; i < MAX_RECEIVERS - 1; i++) await make({ name: `fill${i}`, target: { key: `fill.k${i}` } });
    const answers = await withSlowLists(() => Promise.all(Array.from({ length: 6 }, (_, i) =>
      node.call('POST', '/v1/receivers', node.aliceToken, { name: `last${i}`, target: { key: `last.k${i}` } }))));
    expect(answers.filter(a => a.status === 201)).toHaveLength(1);
    expect(new Set(answers.filter(a => a.status !== 201).map(a => a.body.error?.code))).toEqual(new Set(['TOO_MANY']));
    expect((await node.call('GET', '/v1/receivers', node.aliceToken)).body.data.receivers).toHaveLength(MAX_RECEIVERS);
    for (let i = have; i < MAX_RECEIVERS - 1; i++) await node.call('DELETE', `/v1/receivers/fill${i}`, node.aliceToken);
  });
});

describe('what a message may be', () => {
  it('the size limit counts the unpacked message, and a packed one inside the limit is stored', async () => {
    const key = await make({ name: 'packed', target: { key: 'packed.one' }, limits: { max_bytes: 2048 } });
    const url = `http://127.0.0.1:${(receive.address() as AddressInfo).port}/v1/receive/alice/packed`;
    const post = async (value: unknown): Promise<[number, string | undefined]> => {
      const packed = gzipSync(JSON.stringify(value));
      expect(packed.byteLength).toBeLessThan(1024);
      const r = await fetch(url, {
        method: 'POST', body: packed,
        headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'Content-Encoding': 'gzip' },
      });
      return [r.status, ((await r.json()) as { error?: { code: string } }).error?.code];
    };
    expect(await post({ text: 'a'.repeat(20_000) })).toEqual([413, 'TOO_LARGE']);
    expect(await valueAt('packed.one')).toBeUndefined();
    expect(await post({ text: 'a'.repeat(1000) })).toEqual([201, undefined]);
    expect(await valueAt('packed.one')).toEqual({ text: 'a'.repeat(1000) });
  });

  it('a record id with a dot stays in the space, and one that names another space is refused', async () => {
    const now = new Date().toISOString();
    const org = 'org-receivers-1';
    await node.storage.createOrganism({
      id: org, name: 'Board', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
      admins: [], members: ['alice'], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${org}`, createdAt: now, updatedAt: now,
    } as never);
    await node.storage.createMembership({ id: 'm1', organismId: org, ghii: 'alice', role: 'creator', status: 'active', joinedAt: now } as never);
    const root = `organism.${org}.w.ws1`;
    await stored(`${root}.meta.manifest`, {
      manifestVersion: '1', name: 'Work', kind: 'project',
      objectTypes: [
        { name: 'tasks', namespace: 'tasks', mode: 'records', backing: 'memory', writeRole: 'member' },
        { name: 'private tasks', namespace: 'tasks.private', mode: 'records', backing: 'memory', writeRole: 'member' },
      ],
    });
    const key = await make({ name: 'tasks', target: { organism_id: org, ws: 'ws1', space: 'tasks' } });
    const keysNow = async () => (await node.storage.listMemory(alice(), { prefix: `${root}.tasks.` })).map(r => r.key);
    for (const id of ['private.x', 'private']) {
      const r = await send('POST', 'tasks', key, { title: 'x' }, `/${id}`);
      expect([r.status, r.body.error?.code]).toEqual([400, 'INVALID_SUB']);
      expect(await keysNow()).toEqual([]);
    }
    const ok = await send('POST', 'tasks', key, { title: 'ok' }, '/2026.week1');
    expect(ok.status, ok.text).toBe(201);
    expect(await keysNow()).toContain(`${root}.tasks.2026.week1.latest`);
  });
});
