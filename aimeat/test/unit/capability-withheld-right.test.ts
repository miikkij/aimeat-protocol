/**
 * @file test/unit/capability-withheld-right.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A buyer whose right is running goes on using a capability of an account that closed, or of
 *   one whose extension a moderator decided against, by the capability's id as by the extension's own
 *   route: on POST /v1/capabilities/:id/invoke, GET /v1/capabilities/:id and the MCP tool
 *   aimeat_capabilities_invoke. Everyone without a right gets the answer of a missing id.
 *
 *   The capability and extension routes run on express with the node's in-process requests, a real
 *   storage and the real sandbox. The credential check in front of them is this test's own.
 *
 *   FAIL FIRST, 2026-12-28: every "goes on" test was red on the old code (404); the others were green.
 * @usage cd aimeat && pnpm exec vitest run test/unit/capability-withheld-right.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portions 85 and 86, C-2).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { CapabilityRecord, ExtensionRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setWithheldState } from '../../src/storage/withheld-state.js';
import { registerExtensionActionRoutes } from '../../src/routes/extensions/actions.js';
import { capabilitiesRouter } from '../../src/routes/capabilities.js';
import { registerCapabilitiesTools } from '../../src/mcp/capabilities.js';
import { registerInProcessApp, noteListeningServer } from '../../src/services/request/injector.js';
import { registerExtensionBodyRunner } from '../../src/services/ai-functions/body-extension-hook.js';
import { runExtensionBody } from '../../src/services/ai-functions/body-extension.js';
import { checkDefinition } from '../../src/services/ai-functions-record/definition.js';
import { functionRecords, rowFor, upsertRow } from '../../src/services/ai-functions-record/store.js';
import { persistEntitlement } from '../../src/services/metered/entitlements.js';
import { SUBSCRIPTION_PREFIX } from '../../src/commerce/subscriptions.js';

const NODE = 'withheld-right-test';
const AT = '2026-12-01T00:00:00.000Z';
const ghii = (name: string): string => `${name}@${NODE}`;

let storage: Storage;
let config: AimeatConfig;
let server: http.Server;
let base = '';
const sessions: Record<string, Record<string, unknown>> = {};

const cap = (over: Partial<CapabilityRecord>): CapabilityRecord => ({
  id: 'x', name: 'forecast', summary: '', ownerGhii: ghii('alice'), visibility: 'public', scope: 'local', status: 'active',
  rejectionReason: null, deprecationMessage: null, replacedBy: null, source: { type: 'extension', ref: 'ext:weather:run', version: '1.0.0' },
  authRequired: 'registered', callable: true, inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
  examples: [], dependencies: [], schemaHash: 'x', webhookUrl: null, cost: null, trustRequired: null,
  trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
  redactedFields: [], operatorOverride: null,
  stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
  tags: [], createdAt: AT, updatedAt: AT, ...over,
} as CapabilityRecord);

const right = (consumer: string, ext: string, action: string, state = 'active') => persistEntitlement(storage, {
  entitlementId: randomUUID(), consumerGaii: ghii(consumer), appId: null, providerGhii: ghii('alice'), ext, action,
  capabilityLabel: `${ext}/${action}`, unit: 'money', pricePerCall: 0, currency: 'EUR', pricing: { model: 'per_call' },
  budget: { capUnits: null, spentUnits: 0, calls: 0 }, rakePercent: 0, tollMorsels: 0, contractRef: 'test', escrowParty: null, state,
  createdAt: AT, createdBy: ghii(consumer), updatedAt: AT,
} as never);

beforeAll(async () => {
  setThisNodeId(NODE);
  registerExtensionBodyRunner(runExtensionBody);
  const app = express();
  server = await new Promise<http.Server>((resolve) => { const s = app.listen(0, '127.0.0.1', () => resolve(s)); });
  const port = (server.address() as AddressInfo).port;
  base = `http://127.0.0.1:${port}`;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: base, port, pacingTollDefault: 0 } as AimeatConfig;
  const current = new Proxy({}, { get: (_t, key) => { const v = (storage as unknown as Record<PropertyKey, unknown>)[key]; return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(storage) : v; } }) as Storage;
  app.use(express.json());
  app.use((req, _res, next) => {
    const auth = sessions[(req.headers.authorization ?? '').replace('Bearer ', '')];
    if (auth) (req as unknown as { auth: unknown }).auth = auth;
    next();
  });
  const router = express.Router();
  registerExtensionActionRoutes(router, config, current);
  app.use(router);
  app.use(capabilitiesRouter(config, current));
  registerInProcessApp(port, app);
  noteListeningServer(port, server);
}, 60_000);

afterAll(async () => {
  setThisNodeId(null);
  server.closeAllConnections();
  await new Promise((r) => server.close(() => r(null)));
});

/** alice sells the action `run` of `weather` and the AI function `summary`; bob, carol and dave are buyers or strangers. */
beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of ['alice', 'bob', 'carol', 'dave']) {
    await storage.createOwner({ name, displayName: name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: AT } as never);
    await storage.createGHII({
      username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name,
      totpEnabled: false, morselBalance: 1000, loginCount: 0, createdAt: AT, updatedAt: AT,
    } as never);
    sessions[`t-${name}`] = { sub: name, owner: name, roles: ['owner'], scopes: [] };
  }
  const says = (id: string) => ({ id, method: 'POST', path: `/${id}`, inputSchema: {}, outputSchema: {}, scriptContent: 'export default async () => ({ upper: "SUN" });' });
  await storage.createExtension({
    name: 'weather', version: '1.0.0', description: 'w', author: 'alice', status: 'active', requiredApis: [], actions: [says('run'), says('other')],
    config: {}, limits: { memoryMb: 16, timeoutMs: 10_000, maxApiCalls: 10 }, federation: { advertise: false, capabilities: [] }, installedBy: 'alice', installedAt: AT,
  } as unknown as ExtensionRecord);
  await storage.createCapability(cap({ id: 'forecast' }));
  await storage.createCapability(cap({ id: 'other', source: { type: 'extension', ref: 'ext:weather:other', version: '1.0.0' } as never }));
  await storage.createCapability(cap({ id: 'kept-private', visibility: 'private' }));

  const made = checkDefinition({
    name: 'summary', title: 'T', summary: 'S', version: '1.0.0',
    input: { type: 'object', properties: { text: { type: 'string' } } }, output: { type: 'object', properties: { upper: { type: 'string' } } },
    body: { kind: 'extension', extension: 'weather', action: 'run' }, runAs: { allowed: ['owner'], default: 'owner', ownerScopes: ['ext:invoke'] },
    payers: { allowed: ['buyer'] }, sale: { price: 0.01, currency: 'EUR' }, openness: { level: 'adjustable' },
  });
  if (!made.ok) throw new Error(made.message);
  await functionRecords(storage).put(ghii('alice'), 'summary', {
    spec: 'aimeat.ai-function/v1', name: 'summary', ownerGhii: ghii('alice'), current: '1.0.0', createdAt: AT, updatedAt: AT,
    versions: [{ version: '1.0.0', def: made.value, publishedAt: AT, publishedBy: ghii('alice') }],
  });
  await upsertRow(storage, rowFor('alice', ghii('alice'), made.value, { visibility: 'public', status: 'active', now: AT }));
});
afterEach(() => { setWithheldState([], [], [], false); });

const accountClosed = (): void => setWithheldState(['alice'], [], ['ext:weather']);
const extensionDecided = (): void => setWithheldState([], [{ targetType: 'extension', targetId: 'weather' }], ['ext:weather']);

async function invoke(id: string, who: string): Promise<[number, unknown]> {
  const res = await fetch(`${base}/v1/capabilities/${encodeURIComponent(id)}/invoke`, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer t-${who}` }, body: JSON.stringify({ input: { text: 'x' } }),
  });
  const body = await res.json() as { data?: { result?: unknown }; error?: { code: string } };
  return [res.status, body.data?.result ?? body.error?.code];
}
const read = async (id: string, who?: string): Promise<number> =>
  (await fetch(`${base}/v1/capabilities/${encodeURIComponent(id)}`, who ? { headers: { Authorization: `Bearer t-${who}` } } : {})).status;
const direct = async (who: string): Promise<number> =>
  (await fetch(`${base}/v1/ext/weather/run`, { method: 'POST', headers: { 'Content-Type': 'application/json', Authorization: `Bearer t-${who}` }, body: '{}' })).status;

const subscribed = (who: string, until: string) => storage.setMemory({
  key: `${SUBSCRIPTION_PREFIX}weather.monthly`, ownerGaii: ghii(who), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT,
  value: { ext: 'weather', plan: 'monthly', title: 'Monthly', seller_ghii: ghii('alice'), buyer_ghii: ghii(who), amount: 1, currency: 'EUR', period_days: 30, started_at: AT, active_until: until, auto_renew: false, updated_at: AT },
} as never);
const later = new Date(Date.now() + 86_400_000).toISOString();

for (const [what, withhold] of [['whose seller\'s account closed', accountClosed], ['whose extension a moderator decided against', extensionDecided]] as const) {
  describe(`a capability ${what}`, () => {
    it('goes on for a contract holder and a subscriber, as the extension\'s own route does', async () => {
      await right('bob', 'weather', 'run');
      await subscribed('carol', later);
      withhold();
      for (const who of ['bob', 'carol']) {
        expect(await direct(who), who).toBe(200);
        expect(await invoke('forecast', who), who).toEqual([200, { upper: 'SUN' }]);
        expect(await read('forecast', who), who).toBe(200);
      }
    }, 30_000);

    it('is a missing one to everybody else, and to a holder outside the right', async () => {
      await right('bob', 'weather', 'run');
      await subscribed('carol', AT);
      withhold();
      for (const who of ['carol', 'dave']) {
        expect(await direct(who), who).toBe(404);
        expect(await invoke('forecast', who), who).toEqual([404, 'NOT_FOUND']);
        expect(await read('forecast', who), who).toBe(404);
      }
      expect(await read('forecast')).toBe(404);
      // The contract is for `run` alone, and a private capability never was for others.
      expect(await invoke('other', 'bob')).toEqual([404, 'NOT_FOUND']);
      expect(await invoke('kept-private', 'bob')).toEqual([404, 'NOT_FOUND']);
    }, 30_000);

    it('does not run on a contract that ended, and says so as the extension\'s own route does', async () => {
      await right('dave', 'weather', 'run', 'revoked');
      withhold();
      expect(await direct('dave')).toBe(402);
      expect(await invoke('forecast', 'dave')).toEqual([402, 'ENTITLEMENT_INACTIVE']);
    }, 30_000);
  });
}

describe('a sold AI function of a closed account', () => {
  const FN = 'aifn:alice/summary';

  it('goes on for the holder of its contract', async () => {
    await right('bob', FN, 'run');
    accountClosed();
    expect(await invoke(FN, 'bob')).toEqual([200, { upper: 'SUN' }]);
    expect(await read(FN, 'bob')).toBe(200);
  }, 30_000);

  it('is a missing one to everybody else', async () => {
    await right('dave', FN, 'run', 'revoked');
    accountClosed();
    for (const who of ['carol', 'dave']) {
      expect(await invoke(FN, who), who).toEqual([404, 'NOT_FOUND']);
      expect(await read(FN, who), who).toBe(404);
    }
  }, 30_000);
});

describe('aimeat_capabilities_invoke', () => {
  it('goes on for the holder\'s agent and answers a stranger as for a missing id', async () => {
    type Answer = { content: Array<{ text: string }>; isError?: boolean };
    const handlers = new Map<string, (args: Record<string, unknown>) => Promise<Answer>>();
    const mcp = { registerTool: (name: string, _def: unknown, run: never) => { handlers.set(name, run); } };
    let agent = '';
    registerCapabilitiesTools(mcp as never, storage, config, () => agent, () => {}, () => {}, () => `t-${agent}`, ['work:request', 'ext:invoke']);
    const call = (who: string): Promise<Answer> => {
      agent = `helper#${ghii(who)}`;
      sessions[`t-${agent}`] = { sub: agent, owner: who, roles: ['agent'], scopes: ['work:request', 'ext:invoke'] };
      return handlers.get('aimeat_capabilities_invoke')!({ id: 'forecast', input: {} });
    };
    await right('bob', 'weather', 'run');
    await subscribed('bob', later);
    accountClosed();
    const served = await call('bob');
    expect(served.isError ?? false, served.content[0]!.text).toBe(false);
    expect(served.content[0]!.text).toContain('SUN');
    expect(await call('carol')).toMatchObject({ isError: true, content: [{ text: 'Capability not found: forecast' }] });
  }, 30_000);
});
