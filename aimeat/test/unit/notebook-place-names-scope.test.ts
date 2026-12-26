/**
 * @file test/unit/notebook-place-names-scope.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who gets the names of the person's organisms from the notebook AI calls
 *   (POST /v1/librarian/classify, /plan, /distribute): the person, a caller holding organism:read, and a
 *   credential made before the calls began to ask it. A credential made later without the word gets the
 *   call on its note alone, with a note that names the permission, and the names are not in the prompt
 *   either (security review U4-4). The routes run for real; the AI's answer is a stub.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/notebook-place-names-scope.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

const completeSpy = vi.fn();
vi.mock('../../src/services/ai/completion.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/ai/completion.js')>();
  return {
    ...real,
    completeForOwner: (...args: unknown[]) => {
      completeSpy(...args.slice(2));
      return Promise.resolve({ content: '{"suggestion":{"organismId":"choir","title":"Budget","markdown":"Text"},"steps":[],"chunks":[]}', model: 'openrouter/free', usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 }, provenance: null, cost: 0 });
    },
  };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { GHIIRecord, OrganismRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { loadCatalog } from '../../src/services/ai/catalog/store.js';
import { librarianRouter } from '../../src/routes/librarian.js';
import { keepPlaceNameReadersOnce, placeNamesView, PLACE_NAMES_KEEP_KEY } from '../../src/services/notebook/place-names-scope.js';

const NODE_ID = 'aimeat-notebook-places-test';
const OWNER = 'alice';
const OWNER_GHII = `${OWNER}@${NODE_ID}`;
const PLACE = 'Harbour Choir';
const PATHS = ['/v1/librarian/classify', '/v1/librarian/plan', '/v1/librarian/distribute'] as const;
const RULE_SINCE = Date.now() - 3_600_000;
const BEFORE = new Date(RULE_SINCE - 86_400_000).toISOString();
const AFTER = new Date(RULE_SINCE + 1000).toISOString();

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};

/** An agent of alice's made at `createdAt` holding `scopes`, and its token under `label`. */
async function agent(label: string, createdAt: string, scopes: string[]): Promise<void> {
  const gaii = `${label}#${OWNER_GHII}`;
  await storage.createAgent({
    name: label, owner: OWNER, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes, createdAt, lastSeen: createdAt,
  } as never);
  tokens[label] = await token(label, gaii, 'agent', scopes, {});
}

/** An app grant alice gave at `createdAt`, and its token under `label`. */
async function appGrant(label: string, createdAt: string, scopes: string[]): Promise<void> {
  const app = `${OWNER}/${label}.html`;
  await storage.createAppGrant({
    grantId: `grant-${label}`, app, appName: label, appOrigin: 'https://notes.apps.node.test', owner: OWNER, gaii: OWNER_GHII, scopes, revoked: false, createdAt,
  } as never);
  tokens[label] = await issueJWT({ sub: OWNER_GHII, owner: OWNER, node: NODE_ID, roles: ['app'], scopes, app_grant: `grant-${label}`, app }, 3600);
}

async function token(label: string, sub: string, role: string, scopes: string[] | undefined, extra: Record<string, unknown>): Promise<string> {
  const now = new Date();
  await storage.createSession({ sessionId: `s-${label}`, gaii: sub, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  return issueJWT({ sub, owner: OWNER, node: NODE_ID, roles: [role], ...(scopes ? { scopes } : {}), ...extra } as never, 3600, `s-${label}`);
}

async function ecosystemApp(label: string, createdAt: string): Promise<void> {
  const geai = `eco:${label}#${OWNER_GHII}`;
  await storage.createEcosystemApp({ app: label, owner: OWNER, geai, publicKey: 'pk', scopes: ['ai:use'], status: 'active', morselBalance: 0, createdAt, lastSeen: createdAt } as never);
  tokens[label] = await token(label, geai, 'ecosystem', ['ai:use'], { eco_app: label });
}

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = {
    ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test',
    openrouterInstanceKey: 'sk-node-never-sent', chatFreeAllowanceUsd: 1, aiNodeKeyWhenSpent: 'refuse',
    modelFreeFallback: 'openrouter/free', aiRegionMode: '',
  } as AimeatConfig;
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  await loadCatalog(storage, config);

  await storage.createOwner({ name: OWNER, displayName: OWNER, publicKey: nodeKeys.publicKey, roles: ['owner'], createdAt: BEFORE } as never);
  await storage.createGHII({ username: OWNER, nodeId: NODE_ID, ghii: OWNER_GHII, displayName: OWNER, verificationLevel: 0, ownerName: OWNER, createdAt: BEFORE, updatedAt: BEFORE, totpEnabled: false } as GHIIRecord);
  await storage.createOrganism({
    id: 'choir', name: PLACE, description: '', type: 'community', interests: [], creatorGhii: OWNER, createdBy: OWNER, owners: [OWNER], admins: [], members: [OWNER],
    agentGaiis: [], boardId: '', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 3, appealsEnabled: false }, memoryNamespace: 'organism.choir', createdAt: BEFORE, updatedAt: BEFORE,
  } as OrganismRecord);
  await keepPlaceNameReadersOnce(storage, config, { existedBefore: new Date(RULE_SINCE).toISOString() });

  tokens.person = await token('person', OWNER, 'owner', undefined, {});
  await agent('old-agent', BEFORE, ['ai:use']);
  await agent('new-agent', AFTER, ['ai:use']);
  await agent('new-reader', AFTER, ['ai:use', 'organism:read']);
  await agent('new-star', AFTER, ['ai:*', 'organism:*']);
  await appGrant('old-app', BEFORE, ['ai:use']);
  await appGrant('new-app', AFTER, ['ai:use']);
  await ecosystemApp('old-eco', BEFORE);
  await ecosystemApp('new-eco', AFTER);

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  app.use(librarianRouter(config, storage));
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

beforeEach(() => { completeSpy.mockClear(); });

interface Answer { context: { organisms: Array<{ id: string; name: string }> }; suggestion?: { organismId: string | null; title: string }; note?: string; required_scope?: string }

async function post(path: string, who: string): Promise<{ status: number; data: Answer; prompt: string }> {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
    body: JSON.stringify({ text: 'Meeting with Bob on Friday about the budget.' }),
  });
  const body = await res.json() as { data: Answer };
  expect(completeSpy).toHaveBeenCalledTimes(1);
  return { status: res.status, data: body.data, prompt: JSON.stringify(completeSpy.mock.calls[0]) };
}

describe.each(PATHS)('%s', (path) => {
  it.each(['person', 'old-agent', 'new-reader', 'new-star', 'old-app', 'old-eco'])('answers %s with the names of the organisms, as before', async (who) => {
    const { status, data, prompt } = await post(path, who);
    expect(status).toBe(200);
    expect(data.context.organisms.map(o => o.name)).toEqual([PLACE]);
    expect(prompt).toContain(PLACE);
    expect(data.note).toBeUndefined();
    expect(data.required_scope).toBeUndefined();
  });

  it.each(['new-agent', 'new-app', 'new-eco'])('runs for %s on the note alone and names the permission', async (who) => {
    const { status, data, prompt } = await post(path, who);
    expect(status).toBe(200);
    expect(data.context.organisms).toEqual([]);
    expect(JSON.stringify(data)).not.toContain(PLACE);
    expect(prompt).not.toContain(PLACE);
    expect(prompt).toContain('about the budget');
    expect(data.required_scope).toBe('organism:read');
    expect(data.note).toContain('organism:read');
  });
});

describe('the rest of the answer without the names', () => {
  it('still holds the draft, and no organism the model named by its id', async () => {
    const { data } = await post('/v1/librarian/classify', 'new-agent');
    expect(data.suggestion).toMatchObject({ organismId: null, title: 'Budget' });
  });
});

describe('the recorded time', () => {
  const view = (auth: Record<string, unknown>) => placeNamesView({ storage, config }, { owner: OWNER, scopes: ['ai:use'], ...auth } as never);

  it('is written once', async () => {
    const before = (await storage.getMemory(`system@${NODE_ID}`, PLACE_NAMES_KEEP_KEY))?.value;
    expect((await keepPlaceNameReadersOnce(storage, config)).ran).toBe(false);
    expect((await storage.getMemory(`system@${NODE_ID}`, PLACE_NAMES_KEEP_KEY))?.value).toEqual(before);
  });

  it('judges a personal access token by the token itself, not by the agent identity it uses', async () => {
    const pat = { tokenHash: '', label: 'cli', owner: OWNER, scopes: ['ai:use'], grantOwner: false, grantOperator: false, readOwnerData: false, gaii: `old-agent#${OWNER_GHII}`, expiresAt: null, lastUsedAt: null, revoked: false };
    await storage.createPat({ ...pat, id: 'pat-old', tokenHash: 'h1', createdAt: BEFORE });
    await storage.createPat({ ...pat, id: 'pat-new', tokenHash: 'h2', createdAt: AFTER });
    expect((await view({ sub: pat.gaii, roles: ['agent'], via: 'pat', pat: 'pat-old' })).withoutPlaces).toBe(false);
    expect((await view({ sub: pat.gaii, roles: ['agent'], via: 'pat', pat: 'pat-new' })).withoutPlaces).toBe(true);
  });

  it('keeps no caller whose record is gone or whose grant has ended', async () => {
    expect((await view({ sub: `gone#${OWNER_GHII}`, roles: ['agent'] })).withoutPlaces).toBe(true);
    await storage.createAppGrant({ grantId: 'grant-ended', app: `${OWNER}/ended.html`, appName: 'ended', appOrigin: '', owner: OWNER, gaii: OWNER_GHII, scopes: ['ai:use'], revoked: true, createdAt: BEFORE } as never);
    expect((await view({ sub: OWNER_GHII, roles: ['app'], app_grant: 'grant-ended' })).withoutPlaces).toBe(true);
  });

  it('is asked of every scoped caller when there is no record of it', async () => {
    const other = { ...config, nodeId: 'a-node-with-no-record' } as AimeatConfig;
    expect((await placeNamesView({ storage, config: other }, { sub: `old-agent#${OWNER_GHII}`, roles: ['agent'], scopes: ['ai:use'] })).withoutPlaces).toBe(true);
    expect((await placeNamesView({ storage, config: other }, { sub: OWNER, roles: ['owner'] })).withoutPlaces).toBe(false);
  });
});
