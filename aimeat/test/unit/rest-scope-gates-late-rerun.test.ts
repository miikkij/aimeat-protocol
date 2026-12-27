/**
 * @file test/unit/rest-scope-gates-late-rerun.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The two steps that give packages:read and agent:read to the agents and ecosystem apps
 *   that existed before the 4.0.0 gates (services/scope/rest-scope-gates-migration.ts), when the first try
 *   failed and the step runs at a later start: a principal that was made in between, whose owner chose
 *   its words from a list that names these two, does not get them. A principal from before gets them at
 *   the later run, and a first run gives them to all.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/rest-scope-gates-late-rerun.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 66).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import {
  AGENT_READ_GRANT_KEY, REST_SCOPE_GATES_KEY, migrateAgentReadGrantOnce, migrateRestScopeGatesOnce,
} from '../../src/services/scope/rest-scope-gates-migration.js';

const NODE = 'late-gates';
const OWNER = 'alice';
const HOUR = 3_600_000;
let storage: Storage;
const iso = (offsetMs: number): string => new Date(Date.now() + offsetMs).toISOString();
const gaii = (name: string): string => `${name}#${OWNER}@${NODE}`;
const geai = (app: string): string => `eco:${app}#${OWNER}@${NODE}`;

const agent = (name: string, createdAt: string) => storage.createAgent({
  name, owner: OWNER, gaii: gaii(name), publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [],
  defaultScopes: ['memory:read'], createdAt, lastSeen: iso(0),
} as never);
const eco = (app: string, createdAt: string) => storage.createEcosystemApp({
  app, owner: OWNER, geai: geai(app), publicKey: 'pk', scopes: ['memory:read'], status: 'active', morselBalance: 0,
  createdAt, updatedAt: createdAt, lastSeen: createdAt,
} as never);
const wordsOf = async (name: string) => (await storage.getAgent(gaii(name)))!.defaultScopes;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: iso(-HOUR) } as never);
});

/** The first start whose step failed on the read of the agents, as a database that did not answer leaves it. */
async function failedFirstTry(step: (s: Storage, nodeId: string) => Promise<unknown>): Promise<void> {
  const failing = new Proxy(storage, { get: (t, k) => (k === 'listAgents' ? async () => { throw new Error('no answer'); } : (Reflect.get(t, k) as { bind?: (t: unknown) => unknown })?.bind?.(t) ?? Reflect.get(t, k)) });
  await expect(step(failing, NODE)).rejects.toThrow('no answer');
  await new Promise(r => setTimeout(r, 5));
}

describe.each([
  { word: 'packages:read', key: REST_SCOPE_GATES_KEY, step: migrateRestScopeGatesOnce },
  { word: 'agent:read', key: AGENT_READ_GRANT_KEY, step: migrateAgentReadGrantOnce },
])('the step that gives $word', ({ word, key, step }) => {
  it('gives it at a later run to what existed at the first try, and to nothing made since', async () => {
    await agent('before', iso(-HOUR));
    await eco('news', iso(-HOUR));
    await failedFirstTry(step);
    expect(await storage.getMemory(`system@${NODE}`, key)).toBeNull();
    await agent('after', iso(0));
    await eco('radio', iso(0));

    const r = await step(storage, NODE);
    expect(r).toMatchObject({ ran: true, agents: [gaii('before')], ecosystemApps: [geai('news')] });
    expect(await wordsOf('before')).toEqual(['memory:read', word]);
    expect(await wordsOf('after')).toEqual(['memory:read']);
    expect((await storage.getEcosystemApp(geai('radio')))!.scopes).toEqual(['memory:read']);
  });

  it('gives it on the first run to everything that is there, a moment old or older', async () => {
    await agent('before', iso(-HOUR));
    await eco('news', iso(-HOUR));
    await agent('now', iso(0));
    const r = await step(storage, NODE);
    expect(r.agents.sort()).toEqual([gaii('before'), gaii('now')].sort());
    expect(r.ecosystemApps).toEqual([geai('news')]);
  });

  it('leaves out one made after the start of the node when the start says so', async () => {
    await agent('before', iso(-HOUR));
    await agent('now', iso(0));
    const r = await step(storage, NODE, { existedBefore: iso(-HOUR / 2) });
    expect(r.agents).toEqual([gaii('before')]);
  });
});
