/**
 * @file test/unit/extension-instances-manage.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The installer's instance routes (/v1/extensions/:name/instances) (security review
 *   portion 27):
 *     - F-bde5fb14b1: PATCH carries the stored secrets forward from its read and wrote the merged
 *       config whatever the row held by then, so a secret rotated between the read and the write was
 *       overwritten by the old ciphertext. Now the write lands only on the row it read, and a moved
 *       row is read again and merged onto.
 *     - C2: a bare name in these routes is read the manager's way (the caller's own `<owner>/<name>`
 *       first), as every other manage route reads it. alice holds `alice/weather` and bob the bare
 *       `weather`: alice's create on `weather` resolved bob's and answered 403 INSUFFICIENT_ROLE.
 *     - C4 (NOT REAL): an instance is created only by its extension's installer or the operator, so
 *       the installer's write rule never reaches another account's instance: carol, holding ext:write,
 *       is refused a create on alice's extension, and reads nothing of it.
 *   Uses kept: a PATCH with no concurrent write changes the config and keeps the stored secret; bob
 *   manages his bare `weather` by its bare name; the full name `alice/weather` works as before.
 *   The routes run on a real storage behind express with owner sessions.
 *
 *   FAIL FIRST, 2026-12-17: "the rotated secret survives" was red on the old code (the old secret came
 *   back); "alice creates on her own by the bare name" was red (403 INSUFFICIENT_ROLE). The use-kept
 *   and the C4 tests were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-instances-manage.test.ts
 * @version-history
 *   2026-12-26 — The creator of an instance is stored as the full identity (red on the old code: `bob`).
 *   2026-12-17 — Initial (security review portion 27, F-bde5fb14b1, C2 and C4).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, ExtensionRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys, initRevocationStorage, issueJWT } from '../../src/auth/jwt.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { initStats } from '../../src/services/stats.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { requestIdMiddleware } from '../../src/middleware/request-id.js';
import { registerExtensionInstanceRoutes } from '../../src/routes/extensions/instances.js';
import { getEncryptionKey } from '../../src/services/encryption.js';
import { encryptSecretFields, decryptSecretFields, SECRET_MASK } from '../../src/services/extension-record/secrets.js';

const NODE_ID = 'aimeat-instances-manage-test';
let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const tokens: Record<string, string> = {};

function ext(name: string, owner: string): ExtensionRecord {
  return {
    name, version: '1.0.0', description: 'instances', author: owner, status: 'active', requiredApis: [],
    actions: [{ id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => ({})' }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    instances: { supported: true, configSchema: { properties: { API_KEY: { type: 'secret' }, region: { type: 'string' } } } },
    installedBy: owner, installedAt: new Date().toISOString(),
  } as unknown as ExtensionRecord;
}

async function owner(name: string, scopes?: string[]): Promise<void> {
  const keys = await generateKeyPair();
  await storage.createOwner({ name, displayName: name, publicKey: keys.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
  const now = new Date();
  await storage.createSession({ sessionId: `sess-${name}`, gaii: name, owner: name, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  tokens[name] = await issueJWT({ sub: name, owner: name, node: NODE_ID, roles: ['owner'], ...(scopes ? { scopes } : {}) }, 3600, `sess-${name}`);
}

const call = (who: string, method: string, path: string, body?: unknown) => fetch(`${base}${path}`, {
  method, headers: { Authorization: `Bearer ${tokens[who]}`, 'Content-Type': 'application/json' },
  ...(body === undefined ? {} : { body: JSON.stringify(body) }),
}).then(async r => ({ status: r.status, body: await r.json() as { data?: any; error?: { code?: string } } }));

const secretOf = async (extName: string, id: string): Promise<unknown> => {
  const inst = await storage.getExtensionInstance(extName, id);
  return decryptSecretFields(inst?.config, ['API_KEY'], getEncryptionKey(config), { extension: extName, instance: id }).API_KEY;
};

beforeAll(async () => {
  setThisNodeId(null);
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32) } as AimeatConfig;
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(storage, config);
  initRevocationStorage(storage, NODE_ID);
  await initStats();
  await owner('alice');
  await owner('bob');
  await owner('carol');
  await storage.createExtension(ext('alice/weather', 'alice'));
  await storage.createExtension(ext('weather', 'bob'));

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  const router = express.Router();
  registerExtensionInstanceRoutes(router, config, storage);
  app.use(router);
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('F-bde5fb14b1: PATCH an instance while its secret is rotated', () => {
  it('USE KEPT: a PATCH changes the config and keeps the stored secret', async () => {
    const made = await call('alice', 'POST', '/v1/extensions/alice%2Fweather/instances', { id: 'north', config: { API_KEY: 'k-one', region: 'eu' } });
    expect(made.status).toBe(201);
    const r = await call('alice', 'PATCH', '/v1/extensions/alice%2Fweather/instances/north', { config: { API_KEY: SECRET_MASK, region: 'us' } });
    expect(r.status).toBe(200);
    expect(r.body.data.instance.config.region).toBe('us');
    expect(await secretOf('alice/weather', 'north')).toBe('k-one');
  });

  it('the rotated secret survives: the PATCH merges onto the row as it is now', async () => {
    await call('alice', 'POST', '/v1/extensions/alice%2Fweather/instances', { id: 'south', config: { API_KEY: 'k-old', region: 'eu' } });
    // Between the route's read and its write, another session of alice rotates the secret.
    const real = storage.getExtensionInstance.bind(storage);
    let rotated = false;
    (storage as unknown as { getExtensionInstance: unknown }).getExtensionInstance = async (n: string, id: string) => {
      const read = await real(n, id);
      if (!rotated && n === 'alice/weather' && id === 'south') {
        rotated = true;
        const fresh = encryptSecretFields({ ...read!.config, API_KEY: 'k-new' }, ['API_KEY'], getEncryptionKey(config), { extension: n, instance: id });
        await storage.updateExtensionInstance(n, id, { config: fresh!, updatedAt: new Date().toISOString() });
      }
      return read;
    };
    try {
      const r = await call('alice', 'PATCH', '/v1/extensions/alice%2Fweather/instances/south', { config: { API_KEY: SECRET_MASK, region: 'us' } });
      expect(r.status).toBe(200);
    } finally {
      (storage as unknown as { getExtensionInstance: unknown }).getExtensionInstance = real;
    }
    expect(rotated).toBe(true);
    expect(await secretOf('alice/weather', 'south')).toBe('k-new');
    expect((await storage.getExtensionInstance('alice/weather', 'south'))?.config.region).toBe('us');
  });
});

describe('C2: a bare name is read the manager\'s way', () => {
  it('alice creates, lists, reads, changes and deletes on her own extension by the bare name', async () => {
    const made = await call('alice', 'POST', '/v1/extensions/weather/instances', { id: 'east', config: { region: 'eu' } });
    expect(made.status).toBe(201);
    expect(made.body.data.instance.extensionName).toBe('alice/weather');
    const listed = await call('alice', 'GET', '/v1/extensions/weather/instances');
    expect(listed.status).toBe(200);
    expect(listed.body.data.instances.map((i: { id: string }) => i.id)).toContain('east');
    expect((await call('alice', 'GET', '/v1/extensions/weather/instances/east')).status).toBe(200);
    expect((await call('alice', 'PATCH', '/v1/extensions/weather/instances/east', { status: 'paused' })).status).toBe(200);
    expect((await storage.getExtensionInstance('alice/weather', 'east'))?.status).toBe('paused');
    expect((await call('alice', 'DELETE', '/v1/extensions/weather/instances/east')).status).toBe(200);
    expect(await storage.getExtensionInstance('alice/weather', 'east')).toBeNull();
    // bob's bare extension has none of these.
    expect(await storage.listExtensionInstances('weather')).toEqual([]);
  });

  it('USE KEPT: bob manages his bare `weather` by its bare name', async () => {
    const made = await call('bob', 'POST', '/v1/extensions/weather/instances', { id: 'west', config: { region: 'eu' } });
    expect(made.status).toBe(201);
    expect(made.body.data.instance.extensionName).toBe('weather');
    expect((await call('bob', 'GET', '/v1/extensions/weather/instances/west')).status).toBe(200);
  });

  it('the creator is stored as the full identity, and an instance stored under the bare name is still bob\'s', async () => {
    await call('bob', 'POST', '/v1/extensions/weather/instances', { id: 'full', config: { region: 'eu' } });
    expect((await storage.getExtensionInstance('weather', 'full'))?.createdBy).toBe(`bob@${NODE_ID}`);
    const at = new Date().toISOString();
    await storage.createExtensionInstance({ id: 'older', extensionName: 'weather', config: {}, status: 'active', createdBy: 'bob', createdAt: at, updatedAt: at });
    const ids = async (who: string) => (await call(who, 'GET', '/v1/extensions/weather/instances')).body.data.instances.map((i: { id: string }) => i.id);
    expect(await ids('bob')).toEqual(expect.arrayContaining(['full', 'older']));
    expect((await call('carol', 'GET', '/v1/extensions/weather/instances/full')).status).toBe(404);
    expect((await call('carol', 'GET', '/v1/extensions/weather/instances/older')).status).toBe(404);
    // The export and the erasure of both forms: extension-instances-of-account.test.ts.
  });
});

describe('C4 (NOT REAL): only the installer or the operator creates an instance', () => {
  it('carol is refused a create on alice\'s extension, and nothing is written', async () => {
    const before = (await storage.listExtensionInstances('alice/weather')).length;
    const r = await call('carol', 'POST', '/v1/extensions/alice%2Fweather/instances', { id: 'carols', config: { region: 'eu' } });
    expect(r.status).toBe(403);
    expect(r.body.error?.code).toBe('INSUFFICIENT_ROLE');
    expect((await storage.listExtensionInstances('alice/weather')).length).toBe(before);
  });

  it('carol reads none of alice\'s instances, and cannot change one', async () => {
    const listed = await call('carol', 'GET', '/v1/extensions/alice%2Fweather/instances');
    expect(listed.status).toBe(200);
    expect(listed.body.data.instances).toEqual([]);
    const changed = await call('carol', 'PATCH', '/v1/extensions/alice%2Fweather/instances/north', { config: { region: 'x' } });
    expect(changed.status).toBe(403);
    expect((await storage.getExtensionInstance('alice/weather', 'north'))?.config.region).toBe('us');
  });
});
