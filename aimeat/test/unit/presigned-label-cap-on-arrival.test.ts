/**
 * @file test/unit/presigned-label-cap-on-arrival.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A presigned upload is held to its label's widest audience when the bytes arrive, as an
 *   inline write is: a label set after the address was made refuses the file (409 LABEL_CAPS_AUDIENCE)
 *   and nothing is stored. A person's upload is asked as an agent's is. A file within the cap, a file
 *   already as open as it asks for, and a write the node makes public by design are stored as before.
 *
 *   Real SQLite storage, the real memory files routes and upload router on express, real upload tokens.
 * @usage cd aimeat && pnpm exec vitest run test/unit/presigned-label-cap-on-arrival.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { generateKeyPair } from 'jose';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, StorageFileRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId, resolveIdentity } from '../../src/utils/gaii.js';
import { initUploadTokenKeys } from '../../src/services/upload/token.js';
import { uploadRouter } from '../../src/routes/upload.js';
import { registerFilesRoutes } from '../../src/routes/memory/files.js';
import type { MemoryRouteCtx } from '../../src/routes/memory/shared.js';
import { writeStorageFile } from '../../src/services/stored-files/write.js';
import { DEFAULT_LABELS } from '../../src/services/classification/defaults.js';
import { NODE_POLICY_KEY } from '../../src/services/classification/policy.js';
import { fileTarget } from '../../src/services/classification/labels.js';

const NODE = 'label-cap-arrival';
const alice = `alice@${NODE}`;
const helper = `helper#${alice}`;
const KEY = 'plans/roadmap.txt';
const CAPPED = 'luottamuksellinen';
const AUTH: Record<string, Record<string, unknown>> = {
  person: { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] },
  agent: { sub: helper, owner: 'alice', roles: ['agent'], scopes: ['storage:write', 'publish:public'] },
};
const HOLDER: Record<string, string> = { person: alice, agent: helper };

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';

async function mint(who: string, visibility: string): Promise<string> {
  const res = await fetch(`${base}/v1/memory/files`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'x-test-who': who },
    body: JSON.stringify({ key: KEY, mode: 'presigned', mime_type: 'text/plain', visibility }),
  });
  const body = await res.json() as { data: { upload_url: string } };
  expect(res.status, JSON.stringify(body)).toBe(200);
  return body.data.upload_url.slice(body.data.upload_url.lastIndexOf('/') + 1);
}
async function put(token: string): Promise<{ status: number; body: { error?: { code: string }; visibility?: string } }> {
  const res = await fetch(`${base}/v1/upload/${token}`, { method: 'PUT', headers: { 'Content-Type': 'text/plain' }, body: 'the plan' });
  return { status: res.status, body: await res.json() as { error?: { code: string } } };
}
/** A person labels the file while its bytes are on the way. */
const label = (holder: string) => storage.putContentLabel({
  ...fileTarget(holder, KEY, undefined), id: `row-${holder}`, ownerGaii: holder, label: CAPPED, source: 'human', locked: true,
  suggestion: null, justification: null, humanSaid: null, history: [], setBy: alice, updatedAt: new Date().toISOString(),
} as never);

beforeEach(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', classificationMode: 'all' } as AimeatConfig;
  const kp = await generateKeyPair('EdDSA', { extractable: true });
  initUploadTokenKeys(kp.privateKey as CryptoKey, kp.publicKey as CryptoKey);
  const made = new Date(Date.now() - 60_000).toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: made } as never);
  await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: alice, displayName: 'alice', ownerName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: made, updatedAt: made } as never);
  await storage.createAgent({ name: 'helper', owner: 'alice', gaii: helper, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['storage:write', 'publish:public'], createdAt: made, lastSeen: made } as never);
  // The operator's policy: content with this label opens no wider than the signed-in people of the node.
  const labels = DEFAULT_LABELS.map(l => ({ ...l, name: { ...l.name }, ...(l.id === CAPPED ? { maxAudience: 'signed-in' } : {}) }));
  await storage.setMemory({
    key: NODE_POLICY_KEY, ownerGaii: `system@${NODE}`, value: { policy: { labels }, history: [], proposal: null },
    visibility: 'private', tags: ['classification-policy'], ttlHours: null, version: 1, createdAt: made, updatedAt: made,
  });

  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const who = req.headers['x-test-who'];
    if (typeof who === 'string') (req as unknown as { auth: unknown }).auth = { ...AUTH[who] };
    next();
  });
  const router = express.Router();
  registerFilesRoutes(router, {
    config, storage, memoryDb: {} as never,
    resolve: (req: Express.Request) => resolveIdentity(req.auth!, NODE),
    workspaceAccess: (_req: unknown, _res: unknown, next: () => void) => next(),
  } as unknown as MemoryRouteCtx);
  app.use(router);
  app.use(uploadRouter(config, storage));
  server = await new Promise<http.Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterEach(async () => { await new Promise<void>(r => server.close(() => r())); });

describe('the label of a presigned upload, asked when the bytes arrive', () => {
  it.each(['person', 'agent'])('FAILURE: a label set after the address was made refuses a public file of the %s', async who => {
    const token = await mint(who, 'public');
    await label(HOLDER[who]);
    const landed = await put(token);
    expect([landed.status, landed.body.error?.code]).toEqual([409, 'LABEL_CAPS_AUDIENCE']);
    expect(await storage.getStorageFileMeta(HOLDER[who], KEY)).toBeNull();
  });

  it('USE KEPT: a file within the cap, and a public file with no such label, are stored', async () => {
    const within = await mint('person', 'members');
    const open = await mint('agent', 'public');
    await label(alice);
    expect((await put(within)).body.visibility).toBe('members');
    expect((await put(open)).body.visibility).toBe('public');
  });

  it('USE KEPT: new bytes for a file that is public already are stored, whatever its label', async () => {
    await storage.createStorageFile({ key: KEY, ownerGaii: alice, visibility: 'public', mimeType: 'text/plain', size: 3, data: Buffer.from('old'), createdAt: new Date().toISOString() } as StorageFileRecord);
    const token = await mint('person', 'public');
    await label(alice);
    expect((await put(token)).status).toBe(200);
    expect((await storage.getStorageFile(alice, KEY))?.data.toString()).toBe('the plan');
  });

  it('USE KEPT: a write the node makes public by design asks no cap', async () => {
    await label(alice);
    const out = await writeStorageFile({ storage, config }, alice, { key: KEY, data: Buffer.from('package'), visibility: 'public', mimeType: 'text/plain' });
    expect(out.ok && out.file.visibility).toBe('public');
  });
});
