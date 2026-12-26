/**
 * @file test/unit/composite-single-read-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two answers that gather several reads give what the single reads give: the consents of the
 *   Memory page are those of GET /v1/consent, the ones the person's agents gave included, and the record
 *   names of an agent's Data Access view follow the content label and `memory:read`, as the agent's own
 *   memory list does. Routes on real storage.
 * @structure the Memory page's consents · an agent's Data Access view
 * @usage cd aimeat && pnpm exec vitest run test/unit/composite-single-read-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 73, coherence C3 and C4).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Server } from 'node:http';
import express from 'express';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { memoryRouter } from '../../src/routes/memory.js';
import { consentRouter } from '../../src/routes/consent.js';
import { agentDirectivesRouter } from '../../src/routes/agent-directives.js';
import { setLabel, memoryTarget } from '../../src/services/classification/labels.js';
import { hideFromAiOnNode } from './classification-fixtures.js';

const NODE = 'test-node';
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, classificationMode: 'all' };
const at = '2026-12-01T10:00:00.000Z';
const ALICE = `alice@${NODE}`, SCOUT = `scout#${ALICE}`;
const HIDDEN = 'erittain-luottamuksellinen';
let storage: Storage & { close(): void | Promise<void> };
let server: Server;
let base = '';

const CALLERS: Record<string, { sub: string; roles: string[]; scopes: string[] }> = {
  person: { sub: 'alice', roles: ['owner'], scopes: [] },
  'agent with memory:read': { sub: SCOUT, roles: ['agent'], scopes: ['memory:read'] },
  'agent with every permission': { sub: SCOUT, roles: ['agent'], scopes: ['*'] },
  'agent without memory:read': { sub: SCOUT, roles: ['agent'], scopes: ['agent:read'] },
};

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii: ALICE, username: 'alice', nodeId: NODE, ownerName: 'alice', displayName: 'Alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await storage.createAgent({ name: 'scout', owner: 'alice', gaii: SCOUT, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
  const record = (ownerGaii: string, key: string, value: unknown) => storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await record(SCOUT, 'notes.plain', { text: 'plain' });
  await record(SCOUT, 'notes.sealed', { text: 'sealed' });
  await record(ALICE, 'agents.scout.skills', [{ ref: 'node/writing', name: 'writing', description: 'x', linkedAt: at, linkedBy: ALICE }]);
  await hideFromAiOnNode(storage, NODE, [HIDDEN]);
  await setLabel({ storage, config }, { principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human' }, memoryTarget(SCOUT, 'notes.sealed'), { label: HIDDEN });
  for (const [id, ownerGaii, pattern] of [['c-person', ALICE, 'mine.**'], ['c-agent', SCOUT, 'notes.plain']]) {
    await storage.createConsent({
      id, ownerGaii, dataPattern: pattern, recipient: `ghii:bob@${NODE}`, purpose: 'p', scope: 'federation',
      expires: null, status: 'active', grantedAt: at, revokedAt: null, metadata: {},
    } as never);
  }
  const app = express();
  app.use((req, _res, next) => {
    (req as unknown as { auth: unknown }).auth = { owner: 'alice', node: NODE, ...CALLERS[String(req.headers['x-as'])] };
    next();
  });
  app.use(consentRouter(config, storage));
  app.use(memoryRouter(config, storage));
  app.use(agentDirectivesRouter(config, storage));
  await new Promise<void>(r => { server = app.listen(0, '127.0.0.1', () => r()); });
  base = `http://127.0.0.1:${(server.address() as { port: number }).port}`;
});
afterAll(async () => { await new Promise(r => { server.close(r); }); await storage.close(); });

async function data<T>(path: string, as: string): Promise<T> {
  const res = await fetch(`${base}${path}`, { headers: { 'x-as': as } });
  expect(res.status, path).toBe(200);
  return ((await res.json()) as { data: T }).data;
}

describe('the consents of the Memory page', () => {
  interface Consents { consents: Array<{ id: string; data_pattern: string }>; total: number }

  it('are those of GET /v1/consent: the ones the person gave and the ones their agent gave', async () => {
    const tab = (await data<{ consents: Consents }>('/v1/memory/tab?summary=true', 'person')).consents;
    expect(tab.consents.map(c => c.id).sort()).toEqual(['c-agent', 'c-person']);
    expect(tab).toEqual(await data<Consents>('/v1/consent', 'person'));
  });
});

describe('the Data Access view of an agent', () => {
  interface View { directives: unknown; memory_keys: Array<{ key: string }>; skill_links: Array<{ name: string }> }
  const view = (as: string) => data<View>('/v1/agents/scout/data-access/overview', as);
  const keys = (v: View): string[] => v.memory_keys.map(k => k.key).sort();

  for (const as of ['agent with memory:read', 'agent with every permission']) {
    it(`${as}: a record whose label hides it from AI is not named, as in its memory list`, async () => {
      const seen = await view(as);
      expect(keys(seen)).toEqual(['notes.plain']);
      const list = await data<{ items: Array<{ key: string }> }>('/v1/memory?include=meta', as);
      expect(keys(seen)).toEqual(list.items.map(i => i.key).sort());
      expect(seen.skill_links.map(l => l.name)).toEqual(['writing']);
    });
  }

  it('agent without memory:read: both lists are empty, and the rest of the answer is the same', async () => {
    const [seen, own] = [await view('agent without memory:read'), await view('person')];
    expect(seen).toEqual({ ...own, memory_keys: [], skill_links: [] });
  });

  it('use kept: the person sees every record name and skill of their agent', async () => {
    const own = await view('person');
    expect(keys(own)).toEqual(['notes.plain', 'notes.sealed']);
    expect(own.skill_links.map(l => l.name)).toEqual(['writing']);
  });
});
