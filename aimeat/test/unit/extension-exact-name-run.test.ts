/**
 * @file test/unit/extension-exact-name-run.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The extension that was checked, and charged for, is the extension that runs. A capability,
 *   an app tool, ctx.buy, a checkout line, an approved decision and an AI function each find one record and
 *   hand its stored name on; that name is read as the exact record and never again for the caller, whose
 *   own extension can have the same short name.
 *
 *   The extension route runs on express with the node's in-process requests, a real storage and the real
 *   sandbox. The credential check in front of it is this test's own.
 *
 *   FAIL FIRST, 2026-12-28: the five "is the one that runs" tests and the three AI function tests that name
 *   a change were red on the old code; the "use kept" tests were green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-exact-name-run.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portions 85 and 86, F-1 and F-2).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';

vi.mock('../../src/services/metered/access.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  authoriseMeteredCall: async () => ({ kind: 'settled', charged: 0, entitlement: { unit: 'call' }, accrue: async () => {}, refund: async () => {} }),
}));

import type { AimeatConfig } from '../../src/config.js';
import type { CapabilityRecord, ExtensionRecord, Storage } from '../../src/storage/interface.js';
const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { loadConfig } = await import('../../src/config.js');
const { setThisNodeId } = await import('../../src/utils/gaii.js');
const { newAppId } = await import('../../src/utils/app-id.js');
const { registerExtensionActionRoutes } = await import('../../src/routes/extensions/actions.js');
const { registerInProcessApp, noteListeningServer } = await import('../../src/services/request/injector.js');
const { invokeCapability } = await import('../../src/services/capabilities/invoke.js');
const { invokeExtensionAction } = await import('../../src/services/extension/invoke.js');
const { cartAsMeant } = await import('../../src/commerce/cart-extension-names.js');
const { extCallSellableResolver } = await import('../../src/commerce/sellable-resolvers.js');
const { createSession, completeSession } = await import('../../src/commerce/session-service.js');
const { registerSellableResolver, resetSellableResolvers } = await import('../../src/commerce/sellable-resolvers.js');
const { registerPaymentHandler, resetPaymentHandlers } = await import('../../src/commerce/payment-handlers.js');
const { testMoneyPaymentHandler } = await import('../../src/commerce/test-money-handler.js');
const { applyExtensionDecision } = await import('../../src/services/publish-decisions/internal/apply-extension-decision.js');
const { memoryValueDigest } = await import('../../src/services/publish-requests/store.js');
const { runExtensionBody } = await import('../../src/services/ai-functions/body-extension.js');

const NODE = 'exact-name-test';
const day = (n: number): string => new Date(Date.UTC(2026, 5, n)).toISOString();
const ghii = (name: string): string => `${name}@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
/** What a bearer stands for, as the node's own credential check would answer it. */
const sessions: Record<string, Record<string, unknown>> = {};

const says = (who: string, more: Record<string, unknown> = {}) => ({
  id: 'run', method: 'POST', path: '/run', inputSchema: {}, outputSchema: {},
  scriptContent: `export default async () => ({ from: ${JSON.stringify(who)} });`, ...more,
});
const ext = (name: string, installedBy: string, over: Partial<ExtensionRecord> = {}): ExtensionRecord => ({
  name, version: '1.0.0', description: 'exact name', author: installedBy, status: 'active', requiredApis: [], actions: [says(installedBy)],
  config: {}, limits: { memoryMb: 16, timeoutMs: 10_000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] },
  installedBy, installedAt: day(1), ...over,
} as unknown as ExtensionRecord);
const cap = (id: string, owner: string, ref: string, createdAt = day(6)): CapabilityRecord => ({
  id, name: id, summary: '', ownerGhii: ghii(owner), visibility: 'public', scope: 'local', status: 'active',
  rejectionReason: null, deprecationMessage: null, replacedBy: null, source: { type: 'extension', ref, version: '1.0.0' },
  authRequired: 'registered', callable: true, inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
  examples: [], dependencies: [], schemaHash: 'x', webhookUrl: null, cost: null, trustRequired: null,
  trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
  redactedFields: [], operatorOverride: null,
  stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
  tags: [], createdAt, updatedAt: createdAt,
} as CapabilityRecord);

beforeAll(async () => {
  setThisNodeId(null);
  const app = express();
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: base, port } as AimeatConfig;
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = sessions[(req.headers.authorization ?? '').replace('Bearer ', '')];
    if (auth) (req as unknown as { auth: unknown }).auth = auth;
    next();
  });
  const router = express.Router();
  // One node for the file; each test has a storage of its own behind it.
  const current = new Proxy({}, { get: (_t, key) => { const v = (storage as unknown as Record<PropertyKey, unknown>)[key]; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(storage) : v; } }) as Storage;
  registerExtensionActionRoutes(router, config, current);
  app.use(router);
  registerInProcessApp(port, app);
  noteListeningServer(port, server);
  resetPaymentHandlers();
  registerPaymentHandler(testMoneyPaymentHandler());
  resetSellableResolvers();
  registerSellableResolver(extCallSellableResolver());
}, 60_000);

afterAll(async () => {
  resetPaymentHandlers();
  resetSellableResolvers();
  server.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
});

/**
 * The plain `weather` is erin's from day 5. bob took the name under his own on day 3, so a plain name he
 * types means his; mallory took it on day 5 and made an app after that, so a plain name in it means hers.
 */
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['erin', 'bob', 'carol', 'mallory', 'dave']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: day(1) } as never);
    await storage.createGHII({
      username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name,
      totpEnabled: false, morselBalance: 1000, loginCount: 0, createdAt: day(1), updatedAt: day(1),
    } as never);
    sessions[`t-${name}`] = { sub: name, owner: name, roles: ['owner'], scopes: [] };
  }
  await storage.createExtension(ext('weather', 'erin', { nameSince: day(5) } as never));
  await storage.createExtension(ext('bob/weather', 'bob', { nameSince: day(3) } as never));
  await storage.createExtension(ext('mallory/weather', 'mallory', { nameSince: day(5) } as never));
  await storage.ensureAppIdentity({ ownerGhii: ghii('mallory'), ownerName: 'mallory', filename: 'page.html', appId: newAppId(), createdAt: day(9) });
  await storage.createAppGrant({
    grantId: 'g-dave', app: 'mallory/page.html', appName: 'page', appOrigin: 'https://page.apps.n.test', owner: 'dave', gaii: ghii('dave'),
    scopes: ['ext:invoke', 'work:request'], refreshTokenHash: null, createdAt: day(9), lastUsedAt: null, revoked: false,
  } as never);
  sessions['t-page'] = { sub: 'dave', owner: 'dave', roles: ['app'], scopes: ['ext:invoke', 'work:request'], app_grant: 'g-dave' };
});

const post = async (path: string, token: string, headers: Record<string, string> = {}, body: unknown = {}): Promise<Record<string, any>> => {
  const res = await fetch(`${base}${path}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${token}`, ...headers }, body: JSON.stringify(body),
  });
  return await res.json() as Record<string, any>;
};
const through = async (c: CapabilityRecord, who: string, token: string): Promise<unknown> =>
  (await invokeCapability(config, storage, c, {}, ghii(who), token)).result;

describe('the extension a capability was checked for', () => {
  it('is the one that runs, when the caller has an own one of the name', async () => {
    expect(await through(cap('forecast', 'carol', 'ext:weather:run'), 'bob', 't-bob')).toEqual({ from: 'erin' });
  });

  it('is the one that runs, when the app the call comes from has its owner\'s own one of the name', async () => {
    expect(await through(cap('forecast', 'carol', 'ext:weather:run'), 'dave', 't-page')).toEqual({ from: 'erin' });
  });

  it('use kept: a pinned version, a full name and an owner\'s own capability run what they name', async () => {
    const { snapshotExtensionVersion } = await import('../../src/services/component-address/versions.js');
    await snapshotExtensionVersion(storage, ext('weather', 'erin', { actions: [says('erin before')] as never }), 'erin');
    expect(await through(cap('pinned', 'carol', 'ext:weather@1.0.0:run'), 'dave', 't-dave')).toEqual({ from: 'erin before' });
    expect(await through(cap('full', 'carol', 'ext:mallory/weather:run'), 'bob', 't-bob')).toEqual({ from: 'mallory' });
    expect(await through(cap('own', 'bob', 'ext:weather:run'), 'bob', 't-bob')).toEqual({ from: 'bob' });
  });

  it('use kept: a plain name a person or an app types means what it meant', async () => {
    expect((await post('/v1/ext/weather/run', 't-bob')).data).toEqual({ from: 'bob' });
    expect((await post('/v1/ext/weather/run', 't-dave')).data).toEqual({ from: 'erin' });
    expect((await post('/v1/ext/weather/run', 't-page')).data).toEqual({ from: 'mallory' });
  });

  it('nothing a request from outside sends makes its plain name an exact one', async () => {
    const sent = { 'x-aimeat-stored-name': '1', 'x-aimeat-exact-name': 'true', 'x-aimeat-internal-pass': 'x' };
    expect((await post('/v1/ext/weather/run', 't-bob', sent, { exactName: true, storedName: true })).data).toEqual({ from: 'bob' });
  });
});

describe('the extension ctx.buy charged for', () => {
  it('is the one that runs, when the buying account has an own one of the name', async () => {
    await storage.createCapability(cap('cap-forecast', 'carol', 'ext:weather:run'));
    await storage.setMemory({
      key: 'apps.shop.html.tools', ownerGaii: ghii('carol'), visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: day(6), updatedAt: day(6),
      value: { version: 1, tools: [{ name: 'forecast', description: 'the forecast of a place', action_id: 'cap-forecast' }] },
    } as never);
    await storage.createExtension(ext('bob/buyer', 'bob', {
      config: { __capabilities: ['payments'] }, actions: [says('bob', { scriptContent: 'export default async (ctx) => ctx.buy("carol/shop.html", "forecast", {});' })] as never,
    }));
    const out = await invokeExtensionAction({
      config, storage, enforcePaywall: (async () => ({ ok: true })) as never, extRef: 'bob/buyer', actionId: 'run', input: {},
      caller: { gaii: ghii('bob'), metered: ghii('bob'), owner: 'bob', kind: 'owner', roles: ['owner'], scopes: [], appGrantId: null },
      paywall: { res: {} as never },
    });
    expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', result: { ok: true, result: { from: 'erin' } } });
  }, 30_000);
});

describe('the extension a checkout line was read as', () => {
  const priced = (who: string) => ({ actions: [says(who, { commercial: { payMoney: { amount: 1_000_000, currency: 'EUR' } } })] as never });
  const line = { kind: 'ext-call', app: 'weather', tool: 'run' };
  beforeEach(async () => {
    for (const [name, who] of [['weather', 'erin'], ['bob/weather', 'bob']] as const) {
      const rec = (await storage.getExtension(name))!;
      await storage.updateExtension(name, { ...rec, ...priced(who) } as never);
    }
    await storage.ensureAppIdentity({ ownerGhii: ghii('carol'), ownerName: 'carol', filename: 'page.html', appId: newAppId(), createdAt: day(9) });
  });

  it('is the one that is priced and sold, at the opening and at the completion', async () => {
    // carol's page has no extension of the name of its owner's, so a plain name in it is erin's.
    const req = { auth: { owner: 'bob' }, headers: { referer: `${base}/v1/apps/carol/page.html` } };
    const items = await cartAsMeant({ storage, config }, req, [line]);
    expect(items[0]!.app).toBe('weather');
    const session = await createSession(storage, config, { buyerOwner: 'bob', buyerIdentity: ghii('bob'), items, currency: 'EUR' } as never);
    expect(session.sellerOwner).toBe('erin');
    const done = await completeSession(storage, config, session, testMoneyPaymentHandler().id, 'test-card');
    expect(done.status).toBe('completed');
    // The one paid call is of erin's extension: the token opens no other one.
    const token = JSON.stringify(done.fulfillment).match(/"pay_token":"([^"]+)"/)![1]!;
    const { checkExtPayToken } = await import('../../src/services/extension-access/ext-pay-token.js');
    expect((await checkExtPayToken(storage, token, { buyerOwner: 'bob', ext: 'weather', action: 'run' })).ok).toBe(true);
    expect((await checkExtPayToken(storage, token, { buyerOwner: 'bob', ext: 'bob/weather', action: 'run' })).ok).toBe(false);
  });

  it('use kept: a line bob opens himself is read as his own calls read it', async () => {
    const items = await cartAsMeant({ storage, config }, { auth: { owner: 'dave' }, headers: {} }, [line]);
    expect((await extCallSellableResolver().resolve(storage, config, items[0]!, 'dave')).sellerOwner).toBe('erin');
    expect((await extCallSellableResolver().resolve(storage, config, line, 'bob')).sellerOwner).toBe('bob');
  });
});

describe('the action a person allowed', () => {
  it('is the one that runs, when they have an own extension of the name', async () => {
    const action = { ...says('erin'), decision: 'person' };
    await storage.updateExtension('weather', { ...(await storage.getExtension('weather'))!, actions: [action] } as never);
    const out = await applyExtensionDecision({ config, storage } as never, ghii('bob'), {
      target: { extension: 'weather', action: 'run', input: '{}', digest: memoryValueDigest({ script: action.scriptContent, decision: 'person' }) },
    } as never, { kind: 'human', by: ghii('bob') } as never);
    expect(out).toEqual({ ok: true });
  });
});

describe('the extension in the body of an AI function', () => {
  const run = (owner: string, extension: string, caller = owner) => runExtensionBody(
    { storage, config }, { principal: ghii(caller), ownerGhii: ghii(caller) }, `aifn:${owner}/fn`,
    { kind: 'extension', extension, action: 'run' }, {}, {} as never);

  it('is the one of the function\'s owner, as the save checked it, beside a plain one of another account', async () => {
    expect((await run('mallory', 'weather')).output).toEqual({ from: 'mallory' });
  });

  it('is the one of the function\'s owner also when another account runs the function', async () => {
    expect((await run('mallory', 'weather', 'bob')).output).toEqual({ from: 'mallory' });
  });

  it('is never another account\'s: a name its owner no longer has is refused', async () => {
    await expect(run('carol', 'weather')).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('use kept: the owner\'s own plain name and full name run', async () => {
    expect((await run('erin', 'weather')).output).toEqual({ from: 'erin' });
    expect((await run('bob', 'bob/weather')).output).toEqual({ from: 'bob' });
  });
});
