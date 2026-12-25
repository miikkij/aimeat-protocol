/**
 * @file test/unit/ecosystem-app-removal.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the removal of an ecosystem app takes and what stays. Taken: its connected
 *   accounts and app registrations, its event subscriptions, the grants others made to it, its
 *   advisories. Kept: what it stored, and then an approval under the same name says so and can delete
 *   it. An account deletion takes what a removed app left, and the account's subscription record. The
 *   real routes on real SQLite storage; no request leaves the machine.
 * @usage cd aimeat && pnpm exec vitest run test/unit/ecosystem-app-removal.test.ts
 * @version-history
 *   2026-12-25 — Initial (security review portion 54, F-e3312b3adf, F-bc7674505e, F-0b2ad24e0f, C5).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';
import { ecosystemAppsRouter } from '../../src/routes/ecosystem-apps.js';
import { addSubscription, listSubscriptions, ownerSubscriptionsKey } from '../../src/services/ecosystem/events.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import type { Scheduler } from '../../src/services/scheduler.js';

let node: AdminNode;
beforeAll(async () => {
  node = await startAdminNode('eco-removal', (config, storage) => [
    ecosystemAppsRouter(config, storage, { removeJob: () => undefined } as unknown as Scheduler),
  ]);
}, 60_000);
afterAll(async () => { await node.stop(); });

const key = async (): Promise<string> => (await generateKeyPair()).publicKey;
const geaiOf = (app: string, owner = 'alice'): string => `eco:${app}#${owner}@${node.nodeId}`;

async function hello(app: string, publicKey: string): Promise<string> {
  const r = await node.call('POST', '/v1/ecosystem-apps/hello', '', { owner: 'alice', app, public_key: publicKey, scopes: ['memory:read', 'memory:write'] });
  expect(r.status).toBe(200);
  return r.body.data.user_code as string;
}
const approve = (userCode: string, extra: Record<string, unknown> = {}) =>
  node.call('POST', `/v1/ecosystem-apps/${userCode}/approve`, node.aliceToken, { action: 'approve', ...extra });
const pendingOf = async (userCode: string): Promise<Record<string, any>> =>
  ((await node.call('GET', '/v1/ecosystem-apps/pending', node.aliceToken)).body.data.requests as Array<Record<string, any>>).find(r => r.user_code === userCode)!;
const remove = (app: string) => node.call('DELETE', `/v1/ecosystem-apps/${app}`, node.aliceToken);

async function stored(ownerGaii: string, k: string, value: unknown): Promise<void> {
  const now = new Date().toISOString();
  await node.storage.setMemory({ ownerGaii, key: k, value, visibility: 'private', tags: [], version: 1, createdAt: now, updatedAt: now } as never);
}
async function connectedAccount(principal: string): Promise<void> {
  const now = new Date().toISOString();
  // `fake` is no provider of the node, so ending it makes no call to anyone.
  await node.storage.createConnection({
    id: randomUUID(), principal, mode: 'personal', provider: 'fake', instance: null, accountLabel: principal, externalId: principal,
    credential: 'iv:tag:ct', credentialShape: 'oauth2', scopes: [], expiresAt: null, status: 'active', lastOkAt: null, lastError: null,
    providerClientId: null, createdAt: now, updatedAt: now,
  });
  await node.storage.upsertPrincipalProviderClient({ id: randomUUID(), provider: 'fake', instance: null, principal, clientId: 'c', clientSecret: 'iv:tag:ct', tenant: null, registeredAt: now });
}

describe('the removal of an ecosystem app', () => {
  it('takes its connected accounts, app registrations, subscriptions, grants and advisories, and keeps what it stored', async () => {
    const publicKey = await key();
    const ownerGhii = `alice@${node.nodeId}`;
    for (const app of ['desk', 'other']) {
      expect((await approve(await hello(app, publicKey))).status).toBe(200);
      await connectedAccount(geaiOf(app));
      await addSubscription(node.storage, node.nodeId, { geai: geaiOf(app), ownerGhii, event: 'memory.write', transport: ['tunnel'] });
      await stored(ownerGhii, `eco.${app}.advisory.outbox.a1`, { id: 'a1' });
      await stored(ownerGhii, `eco.${app}.advisory.pending.a2`, { id: 'a2' });
      const now = new Date().toISOString();
      await node.storage.createConsent({
        id: randomUUID(), ownerGaii: `bob@${node.nodeId}`, dataPattern: 'shared.*', recipient: geaiOf(app), purpose: 'p', scope: 'read',
        status: 'active', visibility: 'private', createdAt: now, updatedAt: now, grantedAt: now,
      } as never);
    }
    await connectedAccount(ownerGhii);
    await stored(geaiOf('desk'), 'crm.customers', { n: 1 });

    const out = await remove('desk');
    expect(out.status).toBe(200);
    expect(out.body.data.data_kept).toEqual({ records: 1, files: 0 });

    const left = async (app: string) => ({
      connections: (await node.storage.listConnections({ principal: geaiOf(app) })).length,
      clients: (await node.storage.listPrincipalProviderClients(geaiOf(app))).length,
      subscriptions: (await listSubscriptions(node.storage, node.nodeId, ownerGhii, geaiOf(app))).length,
      grants: (await node.storage.listConsents(`bob@${node.nodeId}`, {})).filter(c => c.recipient === geaiOf(app) && c.status === 'active').length,
      outbox: (await node.storage.listMemory(ownerGhii, { prefix: `eco.${app}.advisory.` })).length,
    });
    expect(await left('desk')).toEqual({ connections: 0, clients: 0, subscriptions: 0, grants: 0, outbox: 0 });
    expect(await left('other')).toEqual({ connections: 1, clients: 1, subscriptions: 1, grants: 1, outbox: 2 });
    expect((await node.storage.listConnections({ principal: ownerGhii })).length).toBe(1);
    expect((await node.storage.getMemory(geaiOf('desk'), 'crm.customers'))?.value).toEqual({ n: 1 });
  });
});

describe('an approval under a removed app\'s name', () => {
  async function removedWithData(app: string, publicKey: string): Promise<void> {
    expect((await approve(await hello(app, publicKey))).status).toBe(200);
    await stored(geaiOf(app), 'crm.customers', { n: 1 });
    await stored(geaiOf(app), 'crm.orders', { n: 2 });
    expect((await remove(app)).status).toBe(200);
  }

  it('says that the earlier app left data and whether the key is another one, and keeps the data unless told', async () => {
    const first = await key();
    await removedWithData('helpdesk', first);

    const same = await pendingOf(await hello('helpdesk', first));
    expect(same).toMatchObject({ reconnect: false, earlier_data: { records: 2, files: 0, same_key: true } });
    expect(Date.parse(same.earlier_data.removed_at)).toBeGreaterThan(0);

    const code = await hello('helpdesk', await key());
    expect((await pendingOf(code)).earlier_data).toMatchObject({ records: 2, files: 0, same_key: false });

    // The owner reads what the removed app left before the choice.
    const shown = await node.call('GET', '/v1/ecosystem-apps/helpdesk/data', node.aliceToken);
    expect(shown.status).toBe(200);
    expect((shown.body.data.items as Array<{ key: string }>).map(i => i.key).sort()).toEqual(['crm.customers', 'crm.orders']);

    const ok = await approve(code);
    expect(ok.status).toBe(200);
    expect(ok.body.data.earlier_data).toMatchObject({ records: 2, files: 0, same_key: false, deleted: false });
    expect((await node.storage.getMemory(geaiOf('helpdesk'), 'crm.customers'))?.value).toEqual({ n: 1 });
  });

  it('deletes the earlier data when the owner says so, before the app has a record', async () => {
    await removedWithData('stock', await key());
    const code = await hello('stock', await key());
    const ok = await approve(code, { earlier_data: 'delete' });
    expect(ok.status).toBe(200);
    expect(ok.body.data.earlier_data).toMatchObject({ records: 2, deleted: true });
    expect(await node.storage.listMemory(geaiOf('stock'))).toEqual([]);
    expect((await node.storage.getEcosystemApp(geaiOf('stock')))?.status).toBe('active');
  });

  it('says nothing for a name with no earlier data, and refuses an answer it does not know', async () => {
    const code = await hello('brand-new', await key());
    expect((await pendingOf(code)).earlier_data).toBeUndefined();
    const bad = await approve(code, { earlier_data: 'archive' });
    expect(bad.status).toBe(400);
    expect(bad.body.error?.code).toBe('INVALID_INPUT');
    expect(await node.storage.getEcosystemApp(geaiOf('brand-new'))).toBeNull();
    const ok = await approve(code);
    expect(ok.status).toBe(200);
    expect(ok.body.data.earlier_data).toBeUndefined();
  });

  it('never deletes the data of an app that is connected now', async () => {
    const publicKey = await key();
    expect((await approve(await hello('live', publicKey))).status).toBe(200);
    await stored(geaiOf('live'), 'crm.customers', { n: 1 });
    const refused = await approve(await hello('live', publicKey), { earlier_data: 'delete' });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code).toBe('APP_CONNECTED');
    expect(await node.storage.deleteRemovedEcosystemAppData(geaiOf('live'))).toBe(false);
    expect((await node.storage.getMemory(geaiOf('live'), 'crm.customers'))?.value).toEqual({ n: 1 });
  });

  it('does not show one account what another account\'s app of the name left', async () => {
    const now = new Date().toISOString();
    await stored(geaiOf('elsewhere', 'bob'), 'crm.customers', { n: 9, at: now });
    expect((await pendingOf(await hello('elsewhere', await key()))).earlier_data).toBeUndefined();
    expect((await node.call('GET', '/v1/ecosystem-apps/elsewhere/data', node.aliceToken)).status).toBe(404);
  });
});

describe('the deletion of an account', () => {
  it('takes what its removed apps left and its subscription record, and nothing of a person beside it', async () => {
    // `xcarol` ends with the same letters as `carol`.
    const now = new Date().toISOString();
    for (const name of ['carol', 'xcarol']) {
      await node.storage.createOwner({ name, displayName: name, publicKey: 'k', createdAt: now, roles: ['owner'] } as never);
      await node.storage.createGHII({ ghii: `${name}@${node.nodeId}`, username: name, nodeId: node.nodeId, ownerName: name, displayName: name, verificationLevel: 0, morselBalance: 0, createdAt: now, updatedAt: now } as never);
      await stored(geaiOf('gone', name), 'crm.customers', { n: 1 });
      await connectedAccount(geaiOf('linked', name));
      await addSubscription(node.storage, node.nodeId, { geai: geaiOf('gone', name), ownerGhii: `${name}@${node.nodeId}`, event: '*', transport: ['tunnel'] });
    }
    await eraseOwner(node.storage, node.nodeId, 'carol', node.config);
    const left = async (name: string) => ({
      memory: (await node.storage.listMemory(geaiOf('gone', name))).length,
      connections: (await node.storage.listConnections({ principal: geaiOf('linked', name) })).length,
      subscriptions: !!await node.storage.getMemory(`system@${node.nodeId}`, ownerSubscriptionsKey(name)),
    });
    expect(await left('carol')).toEqual({ memory: 0, connections: 0, subscriptions: false });
    expect(await left('xcarol')).toEqual({ memory: 1, connections: 1, subscriptions: true });
  });
});
