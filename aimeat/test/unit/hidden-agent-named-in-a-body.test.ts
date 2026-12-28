/**
 * @file test/unit/hidden-agent-named-in-a-body.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description On a node that hides unlisted agents, an unlisted agent answers a caller with no relation
 *   to it exactly as an address no agent has, also where the address is not in the URL of a route behind
 *   agentKnownGate: a checkout line (an account's and a guest's), the offers an MCP tool changes, and the
 *   subject of an app role in a Central service. What works stays: an unlisted agent's public priced offer is
 *   sold to anybody, its owner changes its offers, and an agent of a member of the app's organism gets a role.
 *
 *   Real SQLite store and services; only Central's catalogue is answered here.
 * @usage cd aimeat && pnpm exec vitest run test/unit/hidden-agent-named-in-a-body.test.ts
 * @version-history
 *   2026-12-28 — Initial (security review portion 87).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/app/msc-roles/internal/catalogue.js', () => ({
  readCatalogue: vi.fn(async () => ({ ok: true, central: 'http://localhost:1', catalogue: { version: 1, roles: { viewer: {} }, permissions: {} } })),
}));

const { createStorage } = await import('../../src/storage/storage-factory.js');
const { loadConfig } = await import('../../src/config.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { offerSellableResolver, registerSellableResolver, resetSellableResolvers } = await import('../../src/commerce/sellable-resolvers.js');
const { registerPaymentHandler, resetPaymentHandlers } = await import('../../src/commerce/payment-handlers.js');
const { createGuestCheckout } = await import('../../src/commerce/ucp-guest-checkout.js');
const { loadAgentOffers, publishAgentOffers } = await import('../../src/services/agent/offers-write.js');
const { grantMscRole } = await import('../../src/services/app/msc-roles/service.js');
const { MSC_ROLES_NS } = await import('../../src/services/app-record/msc-roles-records.js');
const { callerFromAuth } = await import('../../src/services/caller-context.js');

const NODE = 'test-node';
const at = '2026-11-01T10:00:00.000Z';
const HIDDEN = `bot#alice@${NODE}`;
const LISTED = `helper#alice@${NODE}`;
const MISSING = `nobody#alice@${NODE}`;
/** An unlisted agent of bob, who is a member of dave's organism. */
const MEMBERS = `bot#bob@${NODE}`;
const APPS = { own: 'app_0193f0c2-7d1e-7a00-8000-000000000001', shared: 'app_0193f0c2-7d1e-7a00-8000-000000000002' };

let config: ReturnType<typeof loadConfig>['config'];
let storage: Awaited<ReturnType<typeof createStorage>> & { close(): void | Promise<void> };
const deps = () => ({ storage, config });
const offer = (id: string, more: object) => ({ id, title: id, summary: 'x', ...more });

beforeEach(async () => {
  setThisNodeId(NODE);
  config = { ...loadConfig({}).config, nodeId: NODE, baseUrl: 'http://localhost', hideUnlistedAgents: true };
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  for (const name of ['alice', 'bob', 'dave', 'mallory']) {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await storage.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  }
  for (const [gaii, tags] of [[HIDDEN, ['unlisted']], [LISTED, []], [MEMBERS, ['unlisted']]] as const) {
    const [name, owner] = gaii.split(/[#@]/);
    await storage.createAgent({ name, owner, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], tags: [...tags], createdAt: at, lastSeen: at } as never);
  }
  for (const [gaii, name] of [[HIDDEN, 'bot'], [LISTED, 'helper']] as const) {
    await storage.setMemory({
      key: `agents.${name}.offers`, ownerGaii: gaii, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
      value: { version: 1, offers: [
        offer('closed', { visibility: 'private', priceMoney: { amount: 1_000_000, currency: 'USD' } }),
        offer('free', { visibility: 'public' }),
        offer('sold', { visibility: 'public', priceMoney: { amount: 1_000_000, currency: 'USD' } }),
      ] },
    } as never);
  }
  resetSellableResolvers();
  registerSellableResolver(offerSellableResolver());
  resetPaymentHandlers();
  registerPaymentHandler({ id: 'test.card', currencies: ['USD'] } as never);
});
afterEach(async () => { resetSellableResolvers(); resetPaymentHandlers(); await storage.close(); });

/** An answer with the address it was asked for taken out. */
const without = (text: string, gaii: string) => text.replaceAll(gaii, '<agent>');

describe('a checkout line that names an agent', () => {
  const buy = (buyer: string, agent: string, id: string) => offerSellableResolver().resolve(storage, config, { kind: 'offer', agent, offer_id: id, currency: 'USD' }, buyer)
    .then(s => `sold ${s.offerId} ${s.unitPrice}`, (e: { statusCode?: number; code?: string; message: string }) => `${e.statusCode} ${e.code} ${without(e.message, agent)}`);

  it.each(['none', 'closed', 'free'])('an account reads the same answer for a hidden and a missing agent (offer %s)', async id => {
    expect(await buy('mallory', HIDDEN, id)).toBe(await buy('mallory', MISSING, id));
  });

  it('a guest reads the same answer for a hidden and a missing agent', async () => {
    const guest = (agent: string, id: string) => createGuestCheckout(storage, config, { profileUrl: 'https://platform.example/ucp', lineItems: [{ item: { id: `offer:${agent}:${id}` } }] })
      .then(s => `open ${s.lines[0]?.unitPrice}`, (e: Error) => without(e.message, agent));
    const missing = await guest(MISSING, 'none');
    expect(missing).toMatch(/AGENT_NOT_FOUND/);
    expect([await guest(HIDDEN, 'none'), await guest(HIDDEN, 'closed')]).toEqual([missing, missing].map((m, i) => (i ? m.replace(':none', ':closed') : m)));
    // Use kept: what the owner sells to everybody is sold, whether the agent is on the directory or not.
    expect(await guest(HIDDEN, 'sold')).toBe('open 1000000');
  });

  it('use kept: a hidden agent\'s public offer is sold, its owner buys free, and a listed agent says what is wrong', async () => {
    expect(await buy('mallory', HIDDEN, 'sold')).toBe('sold sold 1000000');
    expect(await buy('alice', HIDDEN, 'closed')).toBe('sold closed 0');
    expect(await buy('alice', HIDDEN, 'none')).toMatch(/^404 OFFER_NOT_FOUND/);
    expect(await buy('mallory', LISTED, 'none')).toMatch(/^404 OFFER_NOT_FOUND/);
    expect(await buy('mallory', LISTED, 'free')).toMatch(/^422 OFFER_NOT_FOR_SALE/);
    config = { ...config, hideUnlistedAgents: false };
    expect(await buy('mallory', HIDDEN, 'none')).toMatch(/^404 OFFER_NOT_FOUND/);
  });
});

describe('the offers of an agent, read and written by address', () => {
  const caller = { principal: `scout#mallory@${NODE}`, owner: 'mallory', scopes: ['commerce:sell'], roles: ['agent'], pipeline: 'mcp.offer_price_set', authorisingScope: 'commerce:sell' };
  const said = (out: { ok: boolean; code?: string; status?: number; message?: string }, gaii: string) => `${out.ok} ${out.status} ${out.code} ${without(out.message ?? '', gaii)}`;

  it('somebody else\'s hidden agent answers as an address no agent has', async () => {
    expect(said(await loadAgentOffers(deps(), 'mallory', HIDDEN) as never, HIDDEN)).toBe(said(await loadAgentOffers(deps(), 'mallory', MISSING) as never, MISSING));
    expect(said(await publishAgentOffers(deps(), caller, HIDDEN, []) as never, HIDDEN)).toBe(said(await publishAgentOffers(deps(), caller, MISSING, []) as never, MISSING));
  });

  it('use kept: the owner reads and writes their unlisted agent\'s offers, and a listed agent of another owner says whose it is', async () => {
    const mine = await loadAgentOffers(deps(), 'alice', 'bot');
    expect(mine).toMatchObject({ ok: true, agentGaii: HIDDEN });
    const out = await publishAgentOffers(deps(), { ...caller, principal: `alice@${NODE}`, owner: 'alice', roles: ['owner'] }, 'bot', []);
    expect(out).toMatchObject({ ok: true, docVersion: 2 });
    expect(await loadAgentOffers(deps(), 'mallory', LISTED)).toMatchObject({ ok: false, status: 403, code: 'ACCESS_DENIED' });
  });
});

describe('an app role given to an agent by address', () => {
  beforeEach(async () => {
    await storage.createOrganism({
      id: 'org-1', name: 'Team', description: '', type: 'project', interests: [], creatorGhii: 'dave', createdBy: 'dave', owners: ['dave'], admins: ['dave'],
      members: ['dave', 'bob'], agentGaiis: [], boardId: 'b-1', joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.org-1', createdAt: at, updatedAt: at,
    } as never);
    for (const [ghii, role] of [['dave', 'creator'], ['bob', 'member']]) {
      await storage.createMembership({ id: `m-${ghii}`, organismId: 'org-1', ghii, role, status: 'active', joinedAt: at } as never);
    }
    for (const [appId, filename] of [[APPS.own, 'own.html'], [APPS.shared, 'shared.html']]) {
      await storage.ensureAppIdentity({ ownerGhii: `dave@${NODE}`, ownerName: 'dave', filename: filename!, appId: appId!, createdAt: at });
      await storage.setMemory({
        key: `roles.${appId}`, ownerGaii: MSC_ROLES_NS, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
        value: { spec: 'aimeat.app-msc-roles/v1', appId, updatedAt: at, services: [{ service: 'prices', extension: 'ledger', linkedBy: `dave@${NODE}`, linkedAt: at }], grants: [] },
      } as never);
    }
    await storage.setAppOrganism(APPS.shared, 'org-1');
  });
  const give = async (appId: string, agent: string) => {
    const caller = callerFromAuth({ sub: 'dave', owner: 'dave', roles: ['owner'], scopes: [] } as never, NODE, storage);
    const out = await grantMscRole(deps(), { caller, appId, service: 'prices', role: 'viewer', agent }) as { ok: boolean; status?: number; code?: string; message?: string };
    return out.ok ? 'given' : `${out.status} ${out.code} ${without(out.message ?? '', agent)}`;
  };

  it.each(Object.entries(APPS))('a stranger\'s hidden agent answers as an address no agent has (%s app)', async (_name, appId) => {
    expect(await give(appId, HIDDEN)).toBe(await give(appId, MISSING));
  });

  it('use kept: a member\'s unlisted agent gets the role, and a listed agent of somebody outside says why not', async () => {
    expect(await give(APPS.shared, MEMBERS)).toBe('given');
    expect(await give(APPS.shared, LISTED)).toMatch(/^400 NOT_A_MEMBER alice is not an active member/);
    expect(await give(APPS.own, LISTED)).toMatch(/^400 NOT_THE_OWNER/);
  });
});
