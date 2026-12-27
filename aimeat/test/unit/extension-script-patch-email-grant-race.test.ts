/**
 * @file test/unit/extension-script-patch-email-grant-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description change-prover: an operator's "email any address" grant that lands while a
 *   non-operator's PATCH of an action script runs must not reach the new code. The grant is given to
 *   the reviewed code (apply-extension-email-policy.ts, F-a25c412b6e), and the PATCH route holds the
 *   grant back for code a non-operator wrote (crud.ts). The approval is run, by the real applier, just
 *   before the PATCH's first storage write: after the route read the record, before it wrote.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-script-patch-email-grant-race.test.ts
 * @version-history
 *   2026-12-18 — Initial (change-prover run on security review portion 26).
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
import { registerExtensionCrudRoutes } from '../../src/routes/extensions/crud.js';
import { applyExtensionEmailPolicy } from '../../src/services/publish-decisions/internal/apply-extension-email-policy.js';
import { actionCodeDigest, EMAIL_POLICY_KEY } from '../../src/services/extension/email-policy-ask.js';
import type { PublishRequest } from '../../src/services/publish-requests/store.js';

const NODE_ID = 'aimeat-email-grant-race-test';
const OWNER = 'alice';
let real: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
let token = '';
/** Set: the approval runs before the next write of the extension. */
let approveBeforeWrite: (() => Promise<unknown>) | null = null;
let applied: unknown = null;

function ext(name: string): ExtensionRecord {
  return {
    name, version: '1.0.0', description: 'mailer', author: OWNER, status: 'active', requiredApis: [],
    actions: [{ id: 'send', method: 'POST', path: '/send', inputSchema: {}, outputSchema: {}, scriptContent: "export default async () => 'reviewed';" }],
    config: {}, limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
    installedBy: OWNER, installedAt: new Date().toISOString(),
  } as ExtensionRecord;
}

beforeAll(async () => {
  setThisNodeId(null);
  real = new SqliteStorage(':memory:') as unknown as Storage;
  // The route's storage: the approval lands just before the route's first write of the record.
  const fire = async () => { const go = approveBeforeWrite; approveBeforeWrite = null; if (go) applied = await go(); };
  const storage = new Proxy(real, {
    get(target, prop, receiver) {
      const v = Reflect.get(target, prop, receiver);
      if (prop === 'updateExtension' || prop === 'updateExtensionIf') {
        return async (...args: unknown[]) => { await fire(); return (v as (...a: unknown[]) => unknown).apply(target, args); };
      }
      return typeof v === 'function' ? v.bind(target) : v;
    },
  }) as Storage;
  config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test' };
  const nodeKeys = await generateKeyPair();
  await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
  initSessionAuth(real, config);
  initRevocationStorage(real, NODE_ID);
  await initStats();
  const keys = await generateKeyPair();
  await real.createOwner({ name: OWNER, displayName: OWNER, publicKey: keys.publicKey, roles: ['owner'], createdAt: new Date().toISOString() } as never);
  const now = new Date();
  await real.createSession({ sessionId: 'sess-owner', gaii: OWNER, owner: OWNER, issuedAt: now.toISOString(), expiresAt: new Date(now.getTime() + 3_600_000).toISOString() });
  token = await issueJWT({ sub: OWNER, owner: OWNER, node: NODE_ID, roles: ['owner'] }, 3600, 'sess-owner');
  await real.createExtension(ext('mailer'));

  const app = express();
  app.use(express.json());
  app.use(requestIdMiddleware());
  const router = express.Router();
  registerExtensionCrudRoutes(router, config, storage);
  app.use(router);
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}, 60_000);

afterAll(async () => {
  server?.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
  setThisNodeId(null);
});

describe('an email grant approved while a non-operator PATCHes the script', () => {
  it('stays with the reviewed code: the new script is stored without it', async () => {
    const reviewed = (await real.getExtension('mailer'))!;
    // The operator's request was filed for the reviewed code (its version and its scripts).
    const request = {
      id: 'req-email-1', kind: 'extension-email-policy',
      target: { extension: 'mailer', installer: OWNER, version: reviewed.version, digest: actionCodeDigest(reviewed.actions) },
    } as unknown as PublishRequest;
    approveBeforeWrite = () => applyExtensionEmailPolicy({ storage: real, config }, `${OWNER}@${NODE_ID}`, request);

    const r = await fetch(`${base}/v1/extensions/mailer/actions/send`, {
      method: 'PATCH', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ scriptContent: "export default async () => 'new, never reviewed';" }),
    });
    expect(r.status).toBe(200);
    // The approval ran on the reviewed code and was written.
    expect(applied).toEqual({ ok: true });

    const after = (await real.getExtension('mailer'))!;
    expect(after.actions[0].scriptContent).toBe("export default async () => 'new, never reviewed';");
    // The grant was given to the reviewed code; code a non-operator wrote does not carry it.
    expect(after.config?.[EMAIL_POLICY_KEY]).toBeUndefined();
  });
});
