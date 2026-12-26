/**
 * @file test/unit/composite-member-list.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The organisms that the Memory, Notebook and Living Docs pages and the automation card of an
 *   ecosystem app read in one call follow the organism's own setting for who sees its member list
 *   (member_visibility), as the Organisms page does. Routes on real storage.
 * @structure the four answers · a member of an organism that hides its list · who still sees the list
 * @usage cd aimeat && pnpm exec vitest run test/unit/composite-member-list.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 73, F-924d222497).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import express from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { livingRouter } from '../../src/routes/living.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import { organismsRouter } from '../../src/routes/organisms.js';

const NODE = 'test-node';
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE };
const at = '2026-12-01T10:00:00.000Z';
let storage: Storage & { close(): void | Promise<void> };
let server: Server;
let base = '';

type Row = OrganismRecord & { member_count?: number; members_hidden?: boolean };

/** Alice owns every organism; bob is a member of each, carol of each too. */
async function organism(id: string, memberVisibility: OrganismRecord['memberVisibility']): Promise<void> {
  await storage.createOrganism({
    id, name: `Org ${id}`, description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'],
    admins: ['alice'], members: ['alice', 'bob', 'carol'], agentGaiis: [`scout#carol@${NODE}`], boardId: `b-${id}`, joinPolicy: 'invite_only',
    maxMembers: 10, visibility: 'private', memberVisibility,
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: at, updatedAt: at,
  } as OrganismRecord);
  for (const ghii of ['alice', 'bob', 'carol']) {
    await storage.createMembership({ id: `${id}-${ghii}`, organismId: id, ghii, role: ghii === 'alice' ? 'creator' : 'member', status: 'active', joinedAt: at });
  }
}

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  for (const name of ['alice', 'bob', 'carol']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await storage.createEcosystemApp({
      geai: `eco:radio#${name}@${NODE}`, app: 'radio', owner: name, displayName: 'Radio', publicKey: 'pk', scopes: [], dataAreas: [],
      status: 'approved', morselBalance: 0, createdAt: at, lastSeen: at,
    } as never);
  }
  await organism('hidden', 'admins');
  await organism('members', 'members');
  await organism('unset', undefined);
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const name = String(req.headers['x-as']);
    (req as unknown as { auth: unknown }).auth = { sub: name, owner: name, node: NODE, roles: ['owner'], scopes: [] };
    next();
  });
  app.use(memoryRouter(config, storage));
  app.use(livingRouter(config, storage));
  app.use(ecosystemAppsRouter(config, storage, {} as never));
  app.use(organismsRouter(config, storage));
  await new Promise<void>(r => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise(r => { server.close(r); }); await storage.close(); });

async function data(path: string, as: string): Promise<Record<string, unknown>> {
  const res = await fetch(`${base}${path}`, { headers: { 'x-as': as } });
  expect(res.status, path).toBe(200);
  return ((await res.json()) as { data: Record<string, unknown> }).data;
}
const nested = (d: Record<string, unknown>): Row[] => (d.organisms as { organisms: Row[] }).organisms;
const flat = (d: Record<string, unknown>): Row[] => d.organisms as Row[];

const PAGES: Array<[name: string, path: string, rows: (d: Record<string, unknown>) => Row[]]> = [
  ['the Memory page', '/v1/memory/tab', nested],
  ['the Notebook', '/v1/notebook', nested],
  ['Living Docs', '/v1/living-docs', flat],
  ['the automation card of an ecosystem app', '/v1/ecosystem-apps/radio/automation', flat],
];

describe.each(PAGES)('%s', (_name, path, rows) => {
  const get = async (as: string): Promise<Map<string, Row>> => new Map(rows(await data(path, as)).map(o => [o.id, o]));

  it('a member does not get the member list and the agents of an organism that shows them to its admins only', async () => {
    const o = (await get('bob')).get('hidden')!;
    expect(o.members).toEqual([]);
    expect(o.agentGaiis).toEqual([]);
    expect(JSON.stringify(o)).not.toContain('carol');
    expect(o).toMatchObject({ member_count: 3, members_hidden: true });
  });

  it('use kept: every organism is listed with its name and settings, and who holds it', async () => {
    const seen = await get('bob');
    expect([...seen.keys()].sort()).toEqual(['hidden', 'members', 'unset']);
    expect(seen.get('hidden')).toMatchObject({ name: 'Org hidden', visibility: 'private', owners: ['alice'], admins: ['alice'] });
  });

  it('use kept: a member sees the list where the setting shows it to them, and the owner always', async () => {
    const bob = await get('bob');
    for (const id of ['members', 'unset']) {
      expect(bob.get(id)).toMatchObject({ members: ['alice', 'bob', 'carol'], agentGaiis: [`scout#carol@${NODE}`] });
    }
    expect((await get('alice')).get('hidden')).toMatchObject({ members: ['alice', 'bob', 'carol'], agentGaiis: [`scout#carol@${NODE}`] });
  });

  it('gives the same rows as the Organisms page', async () => {
    const mine = (await data('/v1/organisms/tab', 'bob')).mine as Array<Row & { workspace_count?: number }>;
    const plain = mine.map(({ workspace_count: _count, ...o }) => { void _count; return o; });
    expect([...(await get('bob')).values()]).toEqual(plain);
  });
});
