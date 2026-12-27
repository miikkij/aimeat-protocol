/**
 * @file test/unit/extension-priced-binding-capability.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One answer to "what does a call to this action cost" on every path that runs it
 *   (security review portion 27, coherence Q1):
 *     - F-d7e220726f: an app tool that binds the action through a capability id (a capability
 *       registered under an id of the owner's choice whose source is `ext:<name>:<action>`) sells
 *       that action, so the raw route answers 402 for the money price as it does for a tool bound by
 *       the literal id; it charged only the pacing amount.
 *     - C3: a visitor (no sign-in) and a person registered to an app (a party) are refused an action
 *       an app tool sells, as the app-tool route refuses them, instead of running it free; they hold
 *       no wallet to pay the tool's price or pacing.
 *   Uses kept: the owner calls her own action free; an action no tool sells stays as its own manifest
 *   prices it, for a signed-in caller (paced) and for a visitor and a party (free, public).
 *   Real in-memory SQLite; the members-only roster read is stubbed for the party.
 *
 *   FAIL FIRST, 2026-12-17: "402 through a capability id" was red on the old code (ok: true, only the
 *   pacing charged); the visitor and party refusals were red (the action ran, kind 'ok'). Every
 *   use-kept test was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/extension-priced-binding-capability.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 27, F-d7e220726f and C3).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/services/extension-access/members-only.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  // The extension gates alice's shop app: the party below is registered to it.
  resolveGatedAppRef: async () => 'alice/shop.html',
}));

const { SqliteStorage } = await import('../../src/storage/providers/sqlite/index.js');
const { enforcePaywall } = await import('../../src/services/extension-access/paywall.js');
const { createRefusalRecorder } = await import('../../src/services/extension-access/metered-response.js');
const { invokeExtensionAction } = await import('../../src/services/extension/invoke.js');
const { clearCache } = await import('../../src/services/cache.js');
const { loadConfig } = await import('../../src/config.js');
import type { Storage, ExtensionRecord, CapabilityRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';

const NODE = 'priced-cap-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
let storage: Storage;
let config: AimeatConfig;

function cap(id: string, ref: string): CapabilityRecord {
  const now = new Date().toISOString();
  return {
    id, name: id, summary: '', ownerGhii: ALICE, visibility: 'public', scope: 'local', status: 'active',
    rejectionReason: null, deprecationMessage: null, replacedBy: null,
    source: { type: 'extension', ref, version: '1.0.0' }, authRequired: 'registered', callable: true,
    inputSchema: null, outputSchema: null, exports: null, usage: '', whenToUse: '', whenNotToUse: '',
    examples: [], dependencies: [], schemaHash: 'x', webhookUrl: null, cost: null, trustRequired: null,
    trust: { operatorReviewed: false, reviewedAt: null, vouchCount: 0, publisherTrustScore: 0, codeAudited: false, auditNotes: null },
    redactedFields: [], operatorOverride: null,
    stats: { totalInvocations: 0, successCount: 0, errorCount: 0, lastInvokedAt: null, avgResponseMs: 0, lastError: null },
    tags: [], createdAt: now, updatedAt: now,
  } as CapabilityRecord;
}

/** alice's signals extension: `search` (sold below), `free` (sold by nothing); both public, unpriced in the manifest. */
function signals(): ExtensionRecord {
  const action = (id: string) => ({ id, method: 'POST', path: `/${id}`, public: true, inputSchema: {}, outputSchema: {},
    scriptContent: `export default async function() { return { answered: '${id}' }; }` });
  return {
    name: 'alice-signals', version: '1.0.0', description: 'signals', author: 'alice', status: 'active', requiredApis: [],
    actions: [action('search'), action('free')], config: { app: 'alice/shop.html' },
    limits: { memoryMb: 16, timeoutMs: 5000, maxApiCalls: 20 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: new Date().toISOString(),
  } as unknown as ExtensionRecord;
}

async function person(ghii: string, balance: number): Promise<void> {
  const name = ghii.split('@')[0]!;
  await storage.createGHII({
    username: name, nodeId: NODE, ghii, displayName: name,
    verificationLevel: 0, ownerName: name, createdAt: '2026-12-17T00:00:00Z', updatedAt: '2026-12-17T00:00:00Z',
  } as never);
  if (balance > 0) await storage.creditBalance(ghii, balance);
}
const balanceOf = async (ghii: string): Promise<number> => Number((await storage.getGHII(ghii))?.morselBalance ?? 0);

beforeEach(async () => {
  clearCache();
  config = { ...loadConfig().config, nodeId: NODE, burnRate: 0, pacingTollDefault: 0, extensionMaxDebitPerCall: 1000 } as AimeatConfig;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  await person(ALICE, 0);
  await person(BOB, 100);
  await storage.createExtension(signals());
  // alice sells `search` through a capability registered under an id of her choice.
  await storage.createCapability(cap('alice-search', 'ext:alice-signals:search'));
  const now = new Date().toISOString();
  await storage.setMemory({
    key: 'apps.shop.html.tools', ownerGaii: ALICE, visibility: 'public', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    value: { version: 1, tools: [{ name: 'search', action_id: 'alice-search', priceMoney: { amount: 10_000, currency: 'EUR' }, tollMorsels: 2 }] },
  } as never);
});

const raw = (callerGaii: string, actionId: string) => {
  const ext = signals();
  const res = createRefusalRecorder();
  return enforcePaywall({ config, storage, ext, action: ext.actions.find(a => a.id === actionId)!, callerGaii, res })
    .then(out => ({ out, refusal: res.refusal }));
};
const codeOf = (refusal: { body?: unknown } | null | undefined) => (refusal?.body as { error?: { code?: string } })?.error?.code;

describe('F-d7e220726f: the raw route on an action a priced app tool sells through a capability id', () => {
  it('answers 402 PAYMENT_REQUIRED naming the tool, and charges nothing', async () => {
    const { out, refusal } = await raw(BOB, 'search');
    expect(out.ok).toBe(false);
    expect(refusal?.status).toBe(402);
    expect(codeOf(refusal)).toBe('PAYMENT_REQUIRED');
    expect((refusal?.body as { app_tool?: { tool?: string } }).app_tool?.tool).toBe('search');
    expect(await balanceOf(BOB)).toBe(100);
  });

  it('USE KEPT: the owner calls her own action free', async () => {
    const { out } = await raw(ALICE, 'search');
    expect(out.ok).toBe(true);
  });

  it('USE KEPT: an action no tool sells is answered at its own terms', async () => {
    const { out } = await raw(BOB, 'free');
    expect(out.ok).toBe(true);
  });
});

const run = (actionId: string, who: 'visitor' | 'party') => invokeExtensionAction({
  config, storage, enforcePaywall, extRef: 'alice-signals', actionId, method: 'POST', input: {},
  caller: who === 'visitor'
    ? { gaii: `anonymous@${NODE}`, metered: `anonymous@${NODE}`, owner: '', kind: 'anonymous', roles: [], scopes: [], appGrantId: null }
    : { gaii: `party:alice/ap-carol@${NODE}`, metered: `party:alice/ap-carol@${NODE}`, owner: `party:alice/ap-carol@${NODE}`, kind: 'party', roles: [], scopes: [], appGrantId: null },
  ...(who === 'party' ? { party: { appId: 'alice/shop.html', appOwner: 'alice', ref: `party:alice/ap-carol@${NODE}`, name: 'carol', displayName: 'Carol' } } : {}),
  paywall: { res: createRefusalRecorder() },
  admission: { account: who === 'visitor' ? 'visitor:127.0.0.1' : `party:alice/ap-carol@${NODE}` },
});

describe('C3: a visitor and a party on an action an app tool sells', () => {
  it('a visitor is asked to sign in, and nothing runs', async () => {
    const out = await run('search', 'visitor');
    expect(out).toMatchObject({ kind: 'refused', status: 401, code: 'UNAUTHORIZED' });
  });

  it('a party is refused PARTY_CANNOT_PAY, and nothing runs', async () => {
    const out = await run('search', 'party');
    expect(out).toMatchObject({ kind: 'refused', status: 403, code: 'PARTY_CANNOT_PAY' });
  });

  it('USE KEPT: a visitor runs a public action no tool sells', async () => {
    const out = await run('free', 'visitor');
    expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', result: { answered: 'free' } });
  }, 30_000);

  it('USE KEPT: a party runs an action no tool sells of the extension that gates its app', async () => {
    const out = await run('free', 'party');
    expect(out, JSON.stringify(out)).toMatchObject({ kind: 'ok', result: { answered: 'free' } });
  }, 30_000);
});
