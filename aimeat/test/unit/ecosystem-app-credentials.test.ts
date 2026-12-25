/**
 * @file test/unit/ecosystem-app-credentials.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an ecosystem app may do follows its record on each request, and one function ends
 *   its credentials (services/agent/credential-cut.ts endEcosystemAppCredentials): a new key, a revoked
 *   access token and a removal each end its sessions, the push devices and the push targets it
 *   registered. A reconnect with the same key keeps them. Real SQLite storage and real session checks.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-app-credentials.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-af09345751, coherence C4).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { Router } from 'express';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import { requireAuth, requireScope } from '../../src/auth/middleware.js';
import { endEcosystemAppApproval } from '../../src/services/owner/pat-approvals.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { Scheduler } from '../../src/services/scheduler.js';

const GRANT = 'urn:ietf:params:oauth:grant-type:device_code';
let node: AdminNode;

/** Two routes that ask one word each, so the answer is the scope check's own. */
function probes(): Router {
  const r = Router();
  r.get('/probe/read', requireAuth(), requireScope('memory:read'), (req, res) => { res.json({ data: { scopes: req.auth!.scopes } }); });
  r.get('/probe/write', requireAuth(), requireScope('memory:write'), (_req, res) => { res.json({ data: {} }); });
  return r;
}

beforeAll(async () => {
  node = await startAdminNode('eco-credentials', (config, storage) => [
    ecosystemAppsRouter(config, storage, { removeJob: () => undefined } as unknown as Scheduler), probes(),
  ]);
}, 60_000);
afterAll(async () => { await node.stop(); });

/** hello, approve with `scopes`, token: the app's credential. */
async function connect(app: string, publicKey: string, scopes: string[]): Promise<{ geai: string; token: string }> {
  const hello = await node.call('POST', '/v1/ecosystem-apps/hello', '', { owner: 'alice', app, public_key: publicKey, scopes: ['memory:read', 'memory:write'] });
  expect(hello.status).toBe(200);
  const approved = await node.call('POST', `/v1/ecosystem-apps/${hello.body.data.user_code}/approve`, node.aliceToken, { action: 'approve', scopes });
  expect(approved.status).toBe(200);
  const got = await node.call('POST', '/v1/ecosystem-apps/token', '', { grant_type: GRANT, device_code: hello.body.data.device_code });
  return { geai: approved.body.data.geai, token: (JSON.parse(got.text) as { token: string }).token };
}

/** A push target for the app, one the app registered for the owner's agent, one the owner made, and a device of the app. */
async function register(geai: string): Promise<void> {
  const now = new Date().toISOString();
  const target = (principal: string, registeredBy: string) => ({
    id: randomUUID(), principal, taskId: null, owner: 'alice', url: 'https://hooks.example/turns', token: null, authSchemes: [],
    authCredentials: null, createdAt: now, updatedAt: now, lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null,
    registeredBy, registeredCredentialIssuedAt: new Date(Date.now() - 1000).toISOString(),
  });
  await node.storage.upsertAgentV2PushConfig(target(geai, geai));
  await node.storage.upsertAgentV2PushConfig(target(`helper#alice@${node.nodeId}`, geai));
  await node.storage.upsertAgentV2PushConfig(target(`helper#alice@${node.nodeId}`, `alice@${node.nodeId}`));
  await node.storage.createPushSubscription({
    ownerName: 'alice', endpoint: `https://push.example/${randomUUID()}`, keys: { p256dh: 'p', auth: 'a' }, createdAt: now,
    lastUsedAt: null, registeredBy: geai, registeredCredentialIssuedAt: new Date(Date.now() - 1000).toISOString(),
  } as never);
}

/** The app's targets, the ones it registered for others, the owner's own ones, and its devices. */
async function registered(geai: string): Promise<{ own: number; forOthers: number; owners: number; devices: number }> {
  const targets = await node.storage.listAgentV2PushConfigs('alice');
  return {
    own: targets.filter(t => t.principal === geai).length,
    forOthers: targets.filter(t => t.principal !== geai && t.registeredBy === geai).length,
    owners: targets.filter(t => t.registeredBy === `alice@${node.nodeId}`).length,
    devices: (await node.storage.listPushSubscriptionsByOwner('alice')).filter(d => d.registeredBy === geai).length,
  };
}

describe('the permissions of an ecosystem app', () => {
  it('are the record\'s on each request: a word the owner takes away ends at once, and the rest goes on', async () => {
    const keys = await generateKeyPair();
    const { token } = await connect('ledger', keys.publicKey, ['memory:read', 'memory:write']);
    expect((await node.call('GET', '/probe/write', token)).status).toBe(200);

    await connect('ledger', keys.publicKey, ['memory:read']);
    const refused = await node.call('GET', '/probe/write', token);
    expect(refused.status).toBe(403);
    expect(refused.body.error?.code).toBe('SCOPE_DENIED');
    expect((await node.call('GET', '/probe/read', token)).status).toBe(200);
  });

  it('are never more than the token carries, when the record later holds more', async () => {
    const keys = await generateKeyPair();
    const { token } = await connect('narrow', keys.publicKey, ['memory:read']);
    await connect('narrow', keys.publicKey, ['memory:read', 'memory:write']);
    expect((await node.call('GET', '/probe/write', token)).status).toBe(403);
  });
});

describe('the credentials of an ecosystem app end in one place', () => {
  it('a new key ends its sessions, its push targets and its devices, and leaves the owner\'s own target', async () => {
    const { geai, token } = await connect('desk', (await generateKeyPair()).publicKey, ['memory:read']);
    await register(geai);
    const next = await connect('desk', (await generateKeyPair()).publicKey, ['memory:read']);
    expect((await node.call('GET', '/probe/read', token)).status).toBe(401);
    expect((await node.call('GET', '/probe/read', next.token)).status).toBe(200);
    expect(await registered(geai)).toEqual({ own: 0, forOthers: 0, owners: 1, devices: 0 });
  });

  it('a revoked access token that approved it ends the same', async () => {
    const { geai, token } = await connect('board', (await generateKeyPair()).publicKey, ['memory:read']);
    await register(geai);
    await endEcosystemAppApproval(node.storage, geai);
    expect((await node.call('GET', '/probe/read', token)).status).toBe(401);
    const left = await registered(geai);
    expect(left).toMatchObject({ own: 0, forOthers: 0, devices: 0 });
    expect((await node.storage.getEcosystemApp(geai))?.status).toBe('revoked');
  });

  it('a removal ends the same', async () => {
    const { geai, token } = await connect('news', (await generateKeyPair()).publicKey, ['memory:read']);
    await register(geai);
    expect((await node.call('DELETE', '/v1/ecosystem-apps/news', node.aliceToken)).status).toBe(200);
    expect((await node.call('GET', '/probe/read', token)).status).toBe(401);
    expect(await registered(geai)).toMatchObject({ own: 0, forOthers: 0, devices: 0 });
  });

  it('a reconnect with the same key keeps the session, the targets and the devices', async () => {
    const keys = await generateKeyPair();
    const { geai, token } = await connect('steady', keys.publicKey, ['memory:read']);
    await register(geai);
    await connect('steady', keys.publicKey, ['memory:read']);
    expect((await node.call('GET', '/probe/read', token)).status).toBe(200);
    expect(await registered(geai)).toMatchObject({ own: 1, forOthers: 1, devices: 1 });
  });
});
