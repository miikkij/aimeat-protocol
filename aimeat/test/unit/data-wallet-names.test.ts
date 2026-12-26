/**
 * @file test/unit/data-wallet-names.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which organism and workspace names GET /v1/data-wallet gives beside the consents: the
 *   organism's name where GET /v1/organisms/:id shows the organism to the caller, the names of its
 *   workspaces to its members, as GET /v1/organisms/:id/workspaces. Route on real storage.
 * @structure outsiders · members · an agent on the organism's agent list · what is read for 50 organisms
 * @usage cd aimeat && pnpm exec vitest run test/unit/data-wallet-names.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 73, F-296ccce43f).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Server } from 'node:http';
import { randomUUID } from 'node:crypto';
import express from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { consentRouter } from '../../src/routes/consent.js';

const NODE = 'test-node';
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const at = '2026-12-01T10:00:00.000Z';
const SCOUT = `scout#dave@${NODE}`;
let storage: Storage & { close(): void | Promise<void> };
let server: Server;
let base = '';
const PRIVATE = randomUUID(), PUBLIC = randomUUID(), GONE = randomUUID();

const CALLERS: Record<string, { sub: string; owner: string; roles: string[]; scopes: string[] }> = {
  ...Object.fromEntries(['alice', 'bob', 'carol', 'dave', 'erin'].map(n => [n, { sub: n, owner: n, roles: ['owner'], scopes: [] }])),
  scout: { sub: SCOUT, owner: 'dave', roles: ['agent'], scopes: ['consent:manage'] },
};

async function organism(id: string, name: string, visibility: OrganismRecord['visibility'], agentGaiis: string[] = []): Promise<void> {
  await storage.createOrganism({
    id, name, description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: ['alice'], members: ['alice', 'bob'], agentGaiis, boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 10, visibility,
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  await storage.setMemory({
    key: `organism.${id}.meta.workspaces`, ownerGaii: `alice@${NODE}`, value: { workspaces: [{ id: 'ws1', name: `Plans of ${name}`, createdBy: 'alice' }] },
    visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  });
}
const member = (organismId: string, ghii: string, status: OrganismMembershipRecord['status'] = 'active') =>
  storage.createMembership({ id: randomUUID(), organismId, ghii, role: ghii === 'alice' ? 'creator' : 'member', status, joinedAt: at });

/** One stored consent of `owner` for each organism, as POST /v1/consent files it. */
async function consentsOn(owner: string, ids: string[]): Promise<void> {
  for (const id of ids) {
    await storage.createConsent({
      id: randomUUID(), ownerGaii: owner, dataPattern: `organism.${id}.x`, recipient: `ghii:alice@${NODE}`, purpose: 'p', scope: 'private',
      expires: null, status: 'active', grantedAt: at, revokedAt: null, metadata: {},
    } as never);
  }
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
  await storage.createAgent({ name: 'scout', owner: 'dave', gaii: SCOUT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
  await organism(PRIVATE, 'Quiet', 'private', [SCOUT]);
  await organism(PUBLIC, 'Open', 'public');
  for (const id of [PRIVATE, PUBLIC]) { await member(id, 'alice'); await member(id, 'bob'); }
  await member(PRIVATE, 'erin', 'banned');
  for (const who of ['bob', 'carol', 'dave', 'erin']) await consentsOn(`${who}@${NODE}`, [PRIVATE, PUBLIC, GONE]);
  await consentsOn(SCOUT, [PRIVATE]);
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = { node: NODE, ...CALLERS[String(req.headers['x-as'])] };
    next();
  });
  app.use(consentRouter(config, storage));
  await new Promise<void>(r => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise(r => { server.close(r); }); await storage.close(); });

interface Wallet { consents: { total: number }; names: { organisms: Record<string, string>; workspaces: Record<string, Record<string, string>> } }
async function wallet(as: string): Promise<Wallet> {
  const res = await fetch(`${base}/v1/data-wallet`, { headers: { 'x-as': as } });
  expect(res.status).toBe(200);
  return ((await res.json()) as { data: Wallet }).data;
}

describe('the names in the Data Wallet', () => {
  for (const [as, who] of [['carol', 'a person who never was a member'], ['erin', 'a former member']] as const) {
    it(`${who} gets neither the name of a private organism nor its workspaces`, async () => {
      const w = await wallet(as);
      expect(w.consents.total).toBe(3);
      expect(JSON.stringify(w.names)).not.toContain('Quiet');
      expect(w.names.organisms).toEqual({ [PUBLIC]: 'Open' });
      expect(w.names.workspaces).toEqual({});
    });
  }

  it('use kept: a member gets the names of the organism and of its workspaces', async () => {
    expect((await wallet('bob')).names).toEqual({
      organisms: { [PRIVATE]: 'Quiet', [PUBLIC]: 'Open' },
      workspaces: { [PRIVATE]: { ws1: 'Plans of Quiet' }, [PUBLIC]: { ws1: 'Plans of Open' } },
    });
  });

  it('use kept: an agent on the agent list of the organism gets them too, and its owner outside it does not', async () => {
    expect((await wallet('scout')).names).toEqual({ organisms: { [PRIVATE]: 'Quiet' }, workspaces: { [PRIVATE]: { ws1: 'Plans of Quiet' } } });
    expect((await wallet('dave')).names.organisms).toEqual({ [PUBLIC]: 'Open' });
  });

  it('a member of 50 organisms: the memberships are one read and no organism is read by itself', async () => {
    const ids = Array.from({ length: 50 }, () => randomUUID());
    for (const [i, id] of ids.entries()) { await organism(id, `Org ${i}`, 'private'); await member(id, 'alice'); }
    await consentsOn(`alice@${NODE}`, ids);
    const one = vi.spyOn(storage, 'getOrganism');
    try {
      const { names } = await wallet('alice');
      expect(Object.keys(names.organisms)).toHaveLength(50);
      expect(Object.keys(names.workspaces)).toHaveLength(50);
      expect(one).not.toHaveBeenCalled();
    } finally { one.mockRestore(); }
  });
});
