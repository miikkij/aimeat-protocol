/**
 * @file test/unit/access-tab-agent-consents.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Access page and its AI tool list the consents the person's agents gave, as the Memory
 *   page and GET /v1/consent do, each with the identity it is filed under (`holder`), and the person
 *   withdraws one of them. aimeat_consent_list says the holder too. The page keeps the servers that may
 *   sign the person in apart from what an agent opened.
 * @structure the overview · the tool · the page's two lists
 * @usage cd aimeat && pnpm exec vitest run test/unit/access-tab-agent-consents.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (security review portion 73, decision 73-5).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { AccessTabService } from '../../src/services/db/access-tab-db-service.js';
import { listAccountConsents, revokeConsent } from '../../src/services/consent/write.js';
import { registerConsentTools } from '../../src/mcp/consent.js';
// @ts-expect-error a browser module under public/ with no declaration file
import * as frame from '../../public/views/profile/access/frame.js';
// @ts-expect-error a browser module under public/ with no declaration file
import { roleOf } from '../../public/views/profile/data-wallet/frame.js';

const N = 'access-consents-test';
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: N };
const at = '2026-12-01T10:00:00.000Z';
const ALICE = `alice@${N}`, SCOUT = `scout#${ALICE}`, BOB = `bob@${N}`, ROVER = `rover#${BOB}`;
let storage: SqliteStorage;

async function person(name: string, agent: string): Promise<void> {
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createGHII({ ghii: `${name}@${N}`, username: name, nodeId: N, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
  await storage.createAgent({ name: agent, owner: name, gaii: `${agent}#${name}@${N}`, publicKey: 'pk', trustScore: 50, morselBalance: 0,
    capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at } as never);
}

async function consent(id: string, ownerGaii: string, over: Record<string, unknown> = {}): Promise<void> {
  await storage.createConsent({ id, ownerGaii, dataPattern: 'notes.garden.*', recipient: `ghii:carol@${N}`, purpose: 'p',
    scope: 'local', expires: null, status: 'active', grantedAt: at, revokedAt: null, metadata: {}, ...over } as never);
}

const page = async () => (await new AccessTabService(storage, config).overview('alice', ALICE)).consent;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  await person('alice', 'scout');
  await person('bob', 'rover');
});
afterEach(() => { storage.close(); });

describe('the consents of the Access page', () => {
  it('hold the ones the person\'s agents gave, each with who gave it, and none of another person\'s', async () => {
    await consent('c-person', ALICE);
    await consent('c-agent', SCOUT);
    await consent('c-other', ROVER);
    const got = await page();
    expect(got.consents.map(c => [c.id, c.holder]).sort()).toEqual([['c-agent', SCOUT], ['c-person', ALICE]]);
    expect(got.total).toBe(2);
    expect((await listAccountConsents(storage, ALICE)).map(c => c.id).sort()).toEqual(['c-agent', 'c-person']);
  });

  it('are the person\'s own rows as before, a withdrawn one included (use kept)', async () => {
    await consent('c-open', ALICE);
    await consent('c-ended', ALICE, { status: 'revoked', revokedAt: at });
    const got = await page();
    expect(got.consents.map(c => [c.id, c.status]).sort()).toEqual([['c-ended', 'revoked'], ['c-open', 'active']]);
    expect(got.consents.find(c => c.id === 'c-open')).toMatchObject({
      data_pattern: 'notes.garden.*', recipient: `ghii:carol@${N}`, purpose: 'p', scope: 'local', expires: null, granted_at: at, revoked_at: null,
    });
  });

  it('leave out an agent\'s consent that no longer opens anything: withdrawn, or past its end', async () => {
    await consent('c-live', SCOUT, { expires: '2999-01-01T00:00:00.000Z' });
    await consent('c-revoked', SCOUT, { status: 'revoked', revokedAt: at });
    await consent('c-past', SCOUT, { expires: '2026-12-02T00:00:00.000Z' });
    expect((await page()).consents.map(c => c.id)).toEqual(['c-live']);
  });

  it('the person withdraws the one an agent gave, and it leaves the page', async () => {
    await consent('c-agent', SCOUT);
    const done = await revokeConsent({ storage, config }, { ownerGaii: ALICE, scopes: [], roles: ['owner'] } as never, 'c-agent');
    expect(done.ok).toBe(true);
    expect((await storage.getConsent('c-agent'))?.status).toBe('revoked');
    expect((await page()).consents).toEqual([]);
  });
});

describe('aimeat_consent_list', () => {
  it('says under whose identity each consent is filed', async () => {
    await consent('c-person', ALICE);
    await consent('c-agent', SCOUT);
    const tools: Record<string, (a: Record<string, unknown>) => Promise<{ content: Array<{ text: string }> }>> = {};
    const mcp = { registerTool: (name: string, _d: unknown, fn: never) => { tools[name] = fn; }, registerResource: () => undefined };
    const caller = () => ({ principal: ALICE, ownerGhii: ALICE, ownerName: 'alice', kind: 'human', scopes: [], roles: ['owner'], has: () => true });
    registerConsentTools(mcp as never, storage, config, (() => ALICE) as never, (() => undefined) as never, (() => undefined) as never, [] as never, caller as never);
    const rows = JSON.parse((await tools['aimeat_consent_list']!({})).content[0]!.text) as Array<{ id: string; holder?: string }>;
    expect(rows.map(r => [r.id, r.holder]).sort()).toEqual([['c-agent', SCOUT], ['c-person', ALICE]]);
  });
});

describe('the two lists the page draws', () => {
  const row = (id: string, holder: string | undefined, over: Record<string, unknown> = {}) =>
    ({ id, holder, data_pattern: 'reports.*', recipient: '*', scope: 'auth', status: 'active', ...over });

  it('an agent\'s open consent is no permission for every server to sign the person in', () => {
    const consents = [row('c-agent', SCOUT), row('c-person', ALICE, { data_pattern: '_identity', recipient: 'node:other' }), row('c-place', 'organism:o1')];
    expect(frame.ownConsents(consents).map((c: { id: string }) => c.id)).toEqual(['c-person']);
    const given = frame.agentConsents(consents);
    expect(given.map((c: { id: string }) => c.id)).toEqual(['c-agent']);
    expect(roleOf(given[0])).toBe('read');
    expect(roleOf(frame.ownConsents(consents)[0])).toBe('login');
  });

  it('a server that says no holder is read as before, and a withdrawn row is not listed', () => {
    expect(frame.ownConsents([row('c-old', undefined)]).map((c: { id: string }) => c.id)).toEqual(['c-old']);
    expect(frame.agentConsents([row('c-old', undefined), row('c-gone', SCOUT, { status: 'revoked' })])).toEqual([]);
    expect(frame.agentConsents(undefined)).toEqual([]);
  });

  it('the giver is named by the agent\'s name, and by the token\'s label for a token', () => {
    const tokens = [{ gaii: `apptester-1a2b#${ALICE}`, label: 'Garden script' }];
    expect(frame.giverName(SCOUT, tokens)).toBe('scout');
    expect(frame.giverName(`eco:weather#${ALICE}`, tokens)).toBe('weather');
    expect(frame.giverName(`apptester-1a2b#${ALICE}`, tokens)).toBe('Garden script');
  });
});
