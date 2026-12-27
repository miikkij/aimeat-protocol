/**
 * @file test/unit/list-reads-own-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two lists that read other people's records to answer (security review portion 63), through
 *   the real routers on the real SQLite store:
 *   - F-a60aa96aaa: GET /v1/app-dev-grants?include_apps=true read every member of every app on the node.
 *     It reads the caller's own apps' members, and answers the same.
 *   - F-f460fe92db: GET /v1/library-packs read the first 500 public `libpack.proofs.*` records, whoever
 *     wrote them, so a pack's own proofs could fall outside. It reads the records of the listed packs.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/list-reads-own-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { CortexExtensionRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { appMembersRouter } from '../../src/routes/app-members.js';
import { libraryPacksRouter } from '../../src/routes/library-packs.js';
import { appKeySegment } from '../../src/services/app-record/record-keys.js';

const NODE = 'list-reads-test';
const NOW = '2026-12-26T00:00:00.000Z';

let storage: Storage;
let server: http.Server;
let base = '';
let token = '';
/** How many app member rows the reads answered with. */
let memberRows = 0;

async function put(ownerGaii: string, key: string, value: unknown, visibility: 'public' | 'private' | 'owner' = 'public'): Promise<void> {
  await storage.setMemory({ key, ownerGaii, value, visibility: visibility as 'public', tags: [], ttlHours: null, version: 1, createdAt: NOW, updatedAt: NOW });
}

const member = (appId: string, owner: string, dev?: number) => put('app-member', `appmember.${appKeySegment(appId)}.${owner}`, {
  appId, owner, role: 'member', level: null, since: NOW, updatedAt: NOW, note: '', approvedBy: appId.split('/')[0], offerings: [], expiresAt: null, renewal: null,
  ...(dev === undefined ? {} : { dev, devSince: NOW, devBy: appId.split('/')[0] }),
}, 'private');

const pack = (name: string, installedBy: string): CortexExtensionRecord => ({
  name, namespace: installedBy, version: '1.0.0', description: 'A library', apiVersion: 'aimeat/v1', labels: {}, manifest: '', activationArtifacts: {}, author: installedBy, installedBy, status: 'active', visibility: 'public', installedAt: NOW, tags: [], shortName: name,
  components: [{ type: 'lib', filename: 'main.js', api_surface: 'A', exports: ['A'] }],
}) as unknown as CortexExtensionRecord;

const proofs = (packId: string, model: string) => ({ packId, proofs: [{ model, verdict: 'pass' }] });

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
  const keys = await generateKeyPair();
  await initNodeKeys(keys.publicKey, keys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE);
  await storage.createOwner({ name: 'alice', publicKey: 'dGVzdA==', roles: ['owner'], createdAt: NOW });
  await storage.createSession({ sessionId: 'sess-alice', gaii: 'alice', owner: 'alice', issuedAt: NOW, expiresAt: new Date(Date.now() + 3_600_000).toISOString() });
  token = await issueJWT({ sub: 'alice', owner: 'alice', node: NODE, roles: ['owner'] }, 3600, 'sess-alice');

  await member('alice/board.html', 'bob', 2);
  await member('alice/board.html', 'carol');
  for (let i = 0; i < 60; i++) await member(`dave/app${i}.html`, 'erin', 2);

  for (const [name, owner] of [['alice-lib', 'alice'], ['agent-lib', 'alice'], ['quiet-lib', 'alice'], ['bob-lib', 'bob']]) await storage.createCortexExtension(pack(name, owner));
  for (let i = 0; i < 520; i++) await put(`erin@${NODE}`, `libpack.proofs.a${String(i).padStart(4, '0')}`, proofs('alice-lib', 'claimed'));
  await put(`erin@${NODE}`, 'libpack.proofs.alice-lib', proofs('alice-lib', 'claimed'));
  await put(`alice@${NODE}`, 'libpack.proofs.alice-lib', proofs('alice-lib', 'model-one'));
  await put(`helper#alice@${NODE}`, 'libpack.proofs.alice-lib', proofs('alice-lib', 'older-copy'));
  await put(`helper#alice@${NODE}`, 'libpack.proofs.agent-lib', proofs('agent-lib', 'model-two'));
  await put(`alice@${NODE}`, 'libpack.proofs.quiet-lib', proofs('quiet-lib', 'not-public'), 'private');

  const list = storage.listAllMemory.bind(storage);
  storage.listAllMemory = (async (opts?: Parameters<Storage['listAllMemory']>[0]) => {
    const r = await list(opts);
    memberRows += r.items.filter(i => i.key.startsWith('appmember.')).length;
    return r;
  }) as Storage['listAllMemory'];

  const app = express();
  app.use(requestIdMiddleware(), express.json(), appMembersRouter(config, storage), libraryPacksRouter(config, storage));
  server = await new Promise<http.Server>(resolve => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server?.closeAllConnections(); server?.close(); });

describe('who may build my apps', () => {
  it('reads the members of my apps only and lists the same rights', async () => {
    memberRows = 0;
    const r = await fetch(`${base}/v1/app-dev-grants?include_apps=true`, { headers: { authorization: `Bearer ${token}` } });
    expect(r.status).toBe(200);
    const body = await r.json() as { data: { per_app: Record<string, unknown[]> } };
    expect(body.data.per_app).toEqual({ 'alice/board.html': [expect.objectContaining({ account: 'bob', level: 2, since: NOW, grantedBy: 'alice' })] });
    expect(memberRows).toBeGreaterThan(0);
    expect(memberRows).toBeLessThan(10);
  });
});

describe('the proofs of a community library', () => {
  type Row = { id: string; proven_models?: string[] };
  const provenIn = (rows: Row[], id: string) => rows.find(p => p.id === id)?.proven_models;

  it('are in the list however many other records have the same key prefix, and only as its owner wrote them', async () => {
    const r = await fetch(`${base}/v1/library-packs`);
    const { data } = await r.json() as { data: { packs: Row[] } };
    expect(provenIn(data.packs, 'alice-lib')).toEqual(['model-one']);
    expect(provenIn(data.packs, 'agent-lib')).toEqual(['model-two']);
    expect(data.packs.some(p => p.id === 'bob-lib')).toBe(true);
    expect(provenIn(data.packs, 'bob-lib')).toBeUndefined();
    expect(provenIn(data.packs, 'quiet-lib')).toBeUndefined();
  });

  it('are on the page of the one library too', async () => {
    const r = await fetch(`${base}/v1/library-packs/alice-lib`);
    expect(JSON.stringify(await r.json())).toContain('model-one');
  });
});
