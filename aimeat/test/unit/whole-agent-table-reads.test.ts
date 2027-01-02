/**
 * @file test/unit/whole-agent-table-reads.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two reads that loaded every agent of the node, on a real SQLite store. The answers are
 *   the ones the routes gave before; what changed is how much is read for them.
 *   - GET /v1/prompts/:tier gives two counts, and every caller read both tables for them.
 *   - GET /v1/knowledge/organism/:id asks whose shares count, which only an active member's do.
 * @structure the prompt counts · the packages of one organism
 * @usage pnpm exec vitest run test/unit/whole-agent-table-reads.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OrganismRecord, OrganismMembershipRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { knowledgeRouter } from '../../src/routes/knowledge.js';
import { promptsRouter } from '../../src/routes/prompts.js';
import { clearCache, invalidateTag } from '../../src/services/cache.js';
import { ANCHOR_TAG } from '../../src/utils/anchor-tag.js';

const N = 'n';
const ORG = 'org-r1';

let storage: SqliteStorage;
let config: AimeatConfig;
let server: http.Server;
let base: string;

/** The time of the nth thing made, so an order by creation time is known. */
const at = (n: number): string => new Date(Date.UTC(2026, 0, 1, 0, n)).toISOString();

async function agent(name: string, owner: string, n: number, tags: string[] = []): Promise<string> {
  const gaii = `${name}#${owner}@${N}`;
  await storage.createAgent({
    name, owner, gaii, capabilities: [], publicKey: 'pk', trustScore: 50, morselBalance: 0, tags, createdAt: at(n), lastSeen: at(n),
  } as never);
  return gaii;
}

const get = async (path: string, as?: string): Promise<{ status: number; body: any }> => {
  const res = await fetch(`${base}${path}`, { headers: as ? { 'x-test-as': as } : {} });
  return { status: res.status, body: await res.json() };
};

beforeEach(async () => {
  clearCache();
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: N, publishGate: 'off' };
  for (const name of ['alice', 'bob', 'carol', 'dave']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at(0) });
  }
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-as'] as string | undefined;
    if (who) req.auth = { sub: who, owner: who, roles: ['owner'] } as never;
    next();
  });
  app.use(promptsRouter(config, storage));
  app.use(knowledgeRouter(config, storage));
  server = http.createServer(app);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>(r => server.close(() => r()));
  storage.close();
});

describe('GET /v1/prompts/:tier', () => {
  beforeEach(async () => {
    for (const id of ['tier-0', 'tier-2']) {
      await storage.upsertSystemPrompt({
        id, group: 'tiers', name: id, description: 'x', content: 'agents={{agent_count}} actions={{action_count}}', active: true,
        variables: ['agent_count', 'action_count'], usedIn: [], version: 1, updatedAt: at(0), updatedBy: 'system',
      });
    }
    await agent('claude', 'alice', 1);
    await agent('helper', 'bob', 2);
    // A computer's connection is nobody's agent, and the count has always left it out.
    await agent('anchor', 'bob', 3, [ANCHOR_TAG]);
  });

  it('gives the same counts in the text and in the numbers, on both tiers', async () => {
    const zero = await get('/v1/prompts/0');
    expect(zero.body.data.stats).toEqual({ agents: 2, actions: 0 });
    expect(zero.body.data.system_prompt).toBe('agents=2 actions=0');
    const two = await get('/v1/prompts/2');
    expect(two.body.data.node_stats).toEqual({ agent_count: 2, action_count: 0 });
    expect(two.body.data.system_prompt).toBe('agents=2 actions=0');
  });

  it('counts a new agent as soon as the change event has cleared the cached count', async () => {
    await get('/v1/prompts/0');
    await agent('second', 'carol', 4);
    invalidateTag('domain:agents');
    expect((await get('/v1/prompts/0')).body.data.stats.agents).toBe(3);
  });

  // Red on the code before 2027-01-02: twenty callers read both tables twenty times.
  it('reads the two tables once for many callers', async () => {
    const agents = vi.spyOn(storage, 'listAgents');
    const actions = vi.spyOn(storage, 'listActions');
    const answers = await Promise.all(Array.from({ length: 20 }, () => get('/v1/prompts/0')));
    expect(answers.every(a => a.status === 200 && a.body.data.stats.agents === 2)).toBe(true);
    expect(agents).toHaveBeenCalledTimes(1);
    expect(actions).toHaveBeenCalledTimes(1);
  });

  it('reads neither table for a tier that shows no count', async () => {
    const agents = vi.spyOn(storage, 'listAgents');
    expect((await get('/v1/prompts/tier-nine')).status).toBe(400);
    expect((await get('/v1/prompts/anonymous')).status).toBe(200);
    expect(agents).not.toHaveBeenCalled();
  });
});

describe('GET /v1/knowledge/organism/:id', () => {
  const share = async (holder: string, id: string, n: number): Promise<void> => {
    await storage.setMemory({
      key: `packages/${id}/manifest`, ownerGaii: holder, visibility: 'public', tags: ['knowledge-package'], ttlHours: null, version: 1,
      createdAt: at(n), updatedAt: at(n),
      value: {
        type: 'knowledge-package', name: id, version: '1.0.0', author: 'x', content_type: 'research', tags: [], language: 'en',
        synthesis: { level: 'original', description: 'x' }, entries: [], sharing: { catalog_listed: true, allow_clone: true, toll_morsels: 0 },
      },
    });
    await storage.createConsent({
      id: `c-${id}`, ownerGaii: holder, dataPattern: `packages/${id}/*`, recipient: `organism.${ORG}`, purpose: 'x',
      scope: 'local', expires: null, status: 'active', grantedAt: at(n), revokedAt: null,
    } as never);
  };

  beforeEach(async () => {
    const bob = `bob@${N}`;
    await storage.createOrganism({
      id: ORG, name: 'Org', description: 'x', type: 'project', interests: [], creatorGhii: bob, createdBy: bob, owners: [bob],
      admins: [bob], members: [bob], agentGaiis: [], boardId: 'b1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${ORG}`, createdAt: at(0), updatedAt: at(0),
    } as OrganismRecord);
    // alice was never a member; carol was invited and has not joined.
    for (const [name, status] of [['bob', 'active'], ['dave', 'active'], ['carol', 'invited']]) {
      await storage.createMembership({ id: `m-${name}`, organismId: ORG, ghii: name, role: 'member', status, joinedAt: at(0) } as OrganismMembershipRecord);
    }
    // The agents of two members are made in turns, so a list grouped by member has another order.
    await share(await agent('bob-one', 'bob', 1), 'p1', 11);
    await share(await agent('dave-one', 'dave', 2), 'p2', 12);
    await share(await agent('bob-two', 'bob', 3), 'p3', 13);
    await share(await agent('claude', 'alice', 4), 'outsider', 14);
    await share(await agent('helper', 'carol', 5), 'invited', 15);
    await share(`dave@${N}`, 'in-person', 16);
  });

  it('lists the members\' shares, their agents\' in the order the agents were made, and nobody else\'s', async () => {
    const list = await get(`/v1/knowledge/organism/${ORG}`, 'dave');
    expect(list.status).toBe(200);
    expect(list.body.data.packages.map((p: { key: string }) => p.key)).toEqual(
      ['p1', 'p2', 'p3', 'in-person'].map(id => `packages/${id}/manifest`),
    );
    expect(list.body.data.count).toBe(4);
  });

  it('reads the agents of the members, not every agent of the node', async () => {
    const all = vi.spyOn(storage, 'listAgents');
    expect((await get(`/v1/knowledge/organism/${ORG}`, 'dave')).body.data.count).toBe(4);
    expect(all).not.toHaveBeenCalled();
  });

  it('still refuses an account that is not an active member', async () => {
    expect((await get(`/v1/knowledge/organism/${ORG}`, 'alice')).status).toBe(403);
    expect((await get(`/v1/knowledge/organism/${ORG}`, 'carol')).status).toBe(403);
  });
});
