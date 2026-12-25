/**
 * @file test/unit/connections-end-at-provider.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description When an agent or an outside app is removed, or an account is erased, the providers of the
 *   accounts they had connected are asked to end the access, as at a disconnect. A provider that does not
 *   answer neither stops the removal nor delays it past the limit, and the answer names its account. A
 *   delete that failed asks nothing, and an account the person still uses through another connection keeps
 *   working (security review, decisions of portions 53 and 54; Jouni, 2026-12-25).
 *
 *   Real SQLite storage and the real services; only the network and the name lookup are stand-ins.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/connections-end-at-provider.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { connectionNode, installUpstream, jsonAnswer, KEY, NODE, type ConnectionNode, type Upstream } from '../helpers/connection-fixture.js';
import { runOwnPublish } from '../../src/services/connections/publish-run.js';
import { removeAgent } from '../../src/services/agents/remove-agent.js';
import { revokeOwnerEcosystemApp } from '../../src/services/ecosystem/owner-apps.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { eraseOwnerByOperator } from '../../src/services/owner/operator-erase.js';

vi.mock('node:dns/promises', async () => (await import('../helpers/connection-fixture.js')).fakeDns);

const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const SCOUT = `scout#${ALICE}`;
const DESK = `eco:desk#${ALICE}`;
const X_REVOKE = 'https://api.x.com/2/oauth2/revoke';
const LINKEDIN_REVOKE = 'https://www.linkedin.com/oauth/v2/revoke';
const GOOGLE_REVOKE = 'https://oauth2.googleapis.com/revoke';

let node: ConnectionNode;
let up: Upstream;

beforeEach(async () => {
  node = connectionNode({ encryptionKey: KEY.toString('hex') });
  up = installUpstream(() => new Response(null, { status: 200 }));
  const at = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await node.storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await node.storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
  await node.storage.createAgent({
    name: 'scout', owner: 'alice', gaii: SCOUT, publicKey: 'pk-scout', trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: ['memory:read'], createdAt: at, lastSeen: at, registeredBy: 'alice',
  } as never);
  await node.storage.createEcosystemApp({
    geai: DESK, app: 'desk', owner: 'alice', displayName: 'Desk', description: '', scopes: ['memory:read'], dataAreas: [],
    status: 'active', publicKey: 'pk-desk', createdAt: at, lastSeen: at,
  } as never);
});
afterEach(() => { up.restore(); });

const removeScout = () => removeAgent({ storage: node.storage, config: node.config, closeMcpSessions: () => 0 }, { owner: 'alice', principal: 'alice', ownerInPerson: true }, 'scout');
const asked = () => up.calls.map(c => c.url.href).sort();
const tokenIn = (body: string) => new URLSearchParams(body).get('token');
const notices = async () => (await node.storage.listMemory(ALICE, { prefix: NOTIF_PREFIX }))
  .map(r => r.value as { type?: string; body?: string }).filter(v => v?.type === 'provider_access_left');

describe('the removal of an agent', () => {
  it('asks the provider to end the access, as a disconnect does, and names nothing when it did', async () => {
    const conn = await node.connect({ provider: 'x', principal: SCOUT, accountLabel: '@scout' });
    const out = await removeScout();
    expect(out).toMatchObject({ ok: true, data: { deleted: true, provider_access_left: [] } });
    expect(asked()).toEqual([X_REVOKE]);
    expect(tokenIn(up.calls[0]!.body)).toBe(`rt-${conn.id}`);
    expect(await node.storage.getConnection(conn.id)).toBeFalsy();
    expect(await notices()).toEqual([]);
  });

  it('goes through when a provider does not answer or has no way to be told, and names those accounts', async () => {
    await node.connect({ provider: 'x', principal: SCOUT, accountLabel: '@scout' });
    await node.connect({ provider: 'linkedin', principal: SCOUT, accountLabel: 'Scout Ltd' });
    await node.connect({ provider: 'bluesky', principal: SCOUT, accountLabel: '@scout.example' });
    up.answer = c => { if (c.url.href === X_REVOKE) throw new Error('offline'); return new Response(null, { status: 200 }); };
    const out = await removeScout();
    expect(out.ok).toBe(true);
    const left = (out as unknown as { data: { provider_access_left: Array<Record<string, string>> } }).data.provider_access_left;
    expect(left.map(({ provider, account, reason }) => ({ provider, account, reason })).sort((a, b) => a.provider.localeCompare(b.provider))).toEqual([
      { provider: 'bluesky', account: '@scout.example', reason: 'not_possible' },
      { provider: 'x', account: '@scout', reason: 'no_answer' },
    ]);
    expect(await node.storage.getAgent(SCOUT)).toBeFalsy();
    expect(await node.storage.listConnections({ principal: SCOUT })).toEqual([]);
    const told = await notices();
    expect(told).toHaveLength(1);
    expect(told[0]!.body).toContain('@scout (');
    expect(told[0]!.body).not.toContain('Scout Ltd');
  });

  it('asks nothing when the delete failed, and the agent keeps its account', async () => {
    const conn = await node.connect({ provider: 'x', principal: SCOUT });
    const real = node.storage.deleteAgent.bind(node.storage);
    node.storage.deleteAgent = async () => { throw new Error('disk full'); };
    await expect(removeScout()).rejects.toThrow('disk full');
    node.storage.deleteAgent = real;
    expect(up.calls).toEqual([]);
    expect((await node.storage.getConnection(conn.id))?.status).toBe('active');
  });

  it('leaves the same account alone while another connection of the person uses it, and that one still publishes', async () => {
    await node.connect({ provider: 'x', principal: SCOUT, externalId: 'x-1', accountLabel: '@alice' });
    const own = await node.connect({ provider: 'x', principal: ALICE, externalId: 'x-1', accountLabel: '@alice' });
    // Google ends every permission of an account at one address, whichever of its services was connected.
    await node.connect({ provider: 'google-mail', principal: SCOUT, externalId: 'alice@mail.example' });
    await node.connect({ provider: 'youtube', principal: ALICE, externalId: 'UC-alice' });
    // Another person's connection of the same account is no reason to keep this one.
    await node.connect({ provider: 'linkedin', principal: SCOUT, externalId: 'li-1' });
    await node.connect({ provider: 'linkedin', principal: BOB, externalId: 'li-1' });

    const out = await removeScout();
    expect(asked()).toEqual([LINKEDIN_REVOKE]);
    expect((out as unknown as { data: { provider_access_left: Array<{ provider: string; reason: string }> } }).data.provider_access_left
      .map(a => `${a.provider}:${a.reason}`).sort()).toEqual(['google-mail:still_used', 'x:still_used']);
    // There is nothing for the person to remove at the provider.
    expect(await notices()).toEqual([]);

    up.answer = () => jsonAnswer({ data: { id: '190000000000000011', text: 'x' } }, 201);
    expect(await runOwnPublish(node.ctx, { publisher: ALICE, connectionId: own.id, storageKey: '', caption: 'hello', params: {} }))
      .toMatchObject({ ok: true, attempt: { status: 'done' } });
  });
});

describe('the removal of an outside app', () => {
  it('asks the providers after the removal and names the account that was not ended', async () => {
    await node.connect({ provider: 'x', principal: DESK, accountLabel: '@desk' });
    up.answer = () => new Response(null, { status: 503 });
    const out = await revokeOwnerEcosystemApp({ storage: node.storage, config: node.config }, 'alice', 'desk');
    expect(out).toMatchObject({ ok: true, data: { removed: { connections: 1 }, provider_access_left: [{ provider: 'x', account: '@desk', reason: 'no_answer' }] } });
    expect(await node.storage.listConnections({ principal: DESK })).toEqual([]);
    expect(await notices()).toHaveLength(1);
  });
});

describe('the erasure of an account', () => {
  it('asks for the accounts of the person, their agents and their outside apps, and leaves another person\'s', async () => {
    await node.connect({ provider: 'x', principal: ALICE, accountLabel: '@alice' });
    await node.connect({ provider: 'linkedin', principal: SCOUT, accountLabel: 'Scout Ltd' });
    await node.connect({ provider: 'google-mail', principal: DESK, accountLabel: 'desk@mail.example' });
    const bobs = await node.connect({ provider: 'x', principal: BOB });
    up.answer = c => new Response(null, { status: c.url.href === LINKEDIN_REVOKE ? 500 : 200 });
    const out = await eraseOwner(node.storage, NODE, 'alice', node.config);
    expect(asked()).toEqual([X_REVOKE, GOOGLE_REVOKE, LINKEDIN_REVOKE].sort());
    expect(out.accessLeft).toMatchObject([{ provider: 'linkedin', account: 'Scout Ltd', reason: 'no_answer' }]);
    expect(await node.storage.getOwner('alice')).toBeFalsy();
    expect((await node.storage.listConnections()).map(c => c.id)).toEqual([bobs.id]);
  });

  it('names the service to an operator, and not the account', async () => {
    await node.connect({ provider: 'x', principal: ALICE, accountLabel: '@alice' });
    up.answer = () => { throw new Error('offline'); };
    const out = await eraseOwnerByOperator(node.storage, node.config, 'alice', 'bob', BOB, { activeToo: true });
    expect(out).toMatchObject({ ok: true, accessLeft: [{ provider: 'x', reason: 'no_answer' }] });
    expect(JSON.stringify(out)).not.toContain('@alice"');
  });
});

describe('the limits', () => {
  it('has at most five requests on their way and ends the wait when the time for all is up', async () => {
    const { accountsToEnd, endAtProviders } = await import('../../src/services/connections/end-at-provider.js');
    for (let i = 0; i < 12; i++) await node.connect({ provider: 'x', principal: SCOUT, accountLabel: `@scout${i}` });
    const accounts = await accountsToEnd({ storage: node.storage, config: node.config }, [SCOUT]);
    up.answer = () => new Promise<Response>(() => { /* a provider that never answers */ });
    const left = await endAtProviders(accounts, { one: 60_000, all: 200 });
    expect(up.calls).toHaveLength(5);
    expect(left).toHaveLength(12);
    expect(new Set(left.map(a => a.reason))).toEqual(new Set(['no_answer']));
  });
});
