/**
 * @file memory-put-hidden-workspaces.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description PUT /v1/memory/:key with owner_scope: an agent that reads a sibling's record as absent may change its
 *   value and tags, and not who may read it (fc23e10c8c, secaudit2026oct26). The workspaces of a record are who may
 *   read it, as its visibility is: naming others is refused to that agent, and allowed to the owner.
 *   Alice's agent `writer` keeps a record for a workspace of an organism that admits only `writer`. Her agent
 *   `helper` holds memory:read and memory:write, without memory:read-as-owner. Bob is in another workspace of hers.
 * @usage cd aimeat && pnpm exec vitest run test/unit/memory-put-hidden-workspaces.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial (change-prover, Core DATA-06).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { MemoryRecord, OrganismMembershipRecord, OrganismRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { memoryRouter } from '../../src/routes/memory.js';

const config: AimeatConfig = { ...loadConfig().config, consentEnabled: true };
const N = config.nodeId;
const ALICE = `alice@${N}`;
const WRITER = `writer#alice@${N}`;
const HELPER = `helper#alice@${N}`;
const KEY = 'plan.notes';
const INSIDE = 'org-in/ws-in';
const OTHER = 'org-out/ws-out';
const at = '2027-01-02T00:00:00.000Z';
const agentAuth = (sub: string) => ({ sub, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write'] });
const auths: Record<string, unknown> = {
  alice: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  bob: { sub: 'bob', owner: 'bob', roles: ['owner'], scopes: [] },
  helper: agentAuth(HELPER),
};

describe('the workspaces of a record an agent reads as absent', () => {
  let storage: SqliteStorage;
  let server: http.Server;
  let base: string;

  const mem = (ownerGaii: string, key: string, value: unknown, more: Partial<MemoryRecord> = {}): MemoryRecord =>
    ({ ownerGaii, key, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, ...more });
  const call = async (as: string, method: string, path: string, body?: unknown) => {
    const res = await fetch(`${base}${path}`, {
      method, headers: { 'x-test-as': as, 'Content-Type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    });
    return { status: res.status, body: await res.json() as { data?: { value?: unknown }; error?: { code: string } } };
  };
  const put = (as: string, body: unknown) => call(as, 'PUT', `/v1/memory/${KEY}?owner_scope=true`, body);
  const read = (as: string) => call(as, 'GET', `/v1/memory/${encodeURIComponent(WRITER)}/${KEY}`);

  beforeEach(async () => {
    storage = new SqliteStorage(':memory:');
    for (const name of ['alice', 'bob']) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
      await storage.createGHII({ username: name, nodeId: N, ghii: `${name}@${N}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at } as never);
    }
    for (const [name, gaii] of [['writer', WRITER], ['helper', HELPER]]) {
      await storage.createAgent({ name, owner: 'alice', gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, createdAt: at, lastSeen: at } as never);
    }
    for (const [ref, more] of [[INSIDE, { agentAccess: 'listed', agentGaiis: [WRITER] }], [OTHER, { agentGaiis: [] }]] as const) {
      const [id, ws] = ref.split('/') as [string, string];
      await storage.createOrganism({
        id, name: id, description: 'x', type: 'project', interests: [], creatorGhii: ALICE, createdBy: ALICE, owners: [ALICE], admins: [ALICE], members: [ALICE],
        boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
        moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at, ...more,
      } as unknown as OrganismRecord);
      await storage.createMembership({ id: `m-alice-${id}`, organismId: id, ghii: 'alice', role: 'creator', status: 'active', joinedAt: at } as OrganismMembershipRecord);
      await storage.setMemory(mem(ALICE, `organism.${id}.w.${ws}.meta.manifest`, { id, name: ws, objectTypes: [] }));
    }
    await storage.createMembership({ id: 'm-bob', organismId: 'org-out', ghii: 'bob', role: 'admin', status: 'active', joinedAt: at } as OrganismMembershipRecord);
    await storage.setMemory(mem(WRITER, KEY, 'hidden words', { visibility: 'workspace', workspaceRef: INSIDE }));

    const app = express();
    app.use(express.json());
    app.use((req, _res, next) => { req.auth = auths[String(req.headers['x-test-as'])] as never; next(); });
    app.use(memoryRouter(config, storage));
    server = http.createServer(app);
    await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterEach(async () => { await new Promise<void>(r => server.close(() => r())); storage.close(); });

  it('the agent reads the record as absent, may change its value, and may not change its visibility', async () => {
    expect((await read('helper')).status).toBe(404);
    expect((await call('helper', 'GET', `/v1/memory/${KEY}?owner_scope=true`)).status).not.toBe(200);
    expect((await put('helper', { visibility: 'members', version: 1 })).status).toBe(403);
    expect((await put('helper', { value: 'new words', version: 1 })).status).toBe(200);
    expect((await storage.getMemory(WRITER, KEY))?.workspaceRef).toBe(INSIDE);
  });

  it.each([{ workspace_refs: [OTHER] }, { visibility: 'workspace', workspace_ref: OTHER }])('the agent may not name other workspaces: %j', async (body) => {
    const r = await put('helper', { ...body, version: 1 });
    const [helper, bob] = [await read('helper'), await read('bob')];
    expect({ put: r.status, stored: (await storage.getMemory(WRITER, KEY))?.workspaceRef, helperReads: helper.body.data?.value, bobReads: bob.body.data?.value })
      .toEqual({ put: 403, stored: INSIDE, helperReads: undefined, bobReads: undefined });
  });

  it('the agent may not name another group for a record it reads as absent', async () => {
    await storage.setMemory(mem(WRITER, KEY, 'hidden words', { visibility: 'group', groupId: 'group-in', version: 2 }));
    expect((await put('helper', { value: 'new words', version: 2 })).status).toBe(200);
    expect((await put('helper', { group_id: 'group-out', version: 3 })).status).toBe(403);
    expect((await storage.getMemory(WRITER, KEY))?.groupId).toBe('group-in');
  });

  it('the owner in person names other workspaces', async () => {
    expect((await put('alice', { workspace_refs: [OTHER], version: 1 })).status).toBe(200);
    expect((await read('bob')).body.data?.value).toBe('hidden words');
  });
});
