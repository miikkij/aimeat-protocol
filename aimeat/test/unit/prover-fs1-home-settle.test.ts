/**
 * @file test/unit/prover-fs1-home-settle.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the home counts of forwarded calls (security review portion 46, change-prover run):
 *     1. a hold taken yesterday that comes back today adds nothing to today's limit;
 *     2. a read of a data package the person bought on the other server is counted at home, as its receipt
 *        signs it (a sold package's rows are charged there, services/datapackage/contract-read.ts).
 * @usage cd aimeat && pnpm exec vitest run test/unit/prover-fs1-home-settle.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { PeerInfo } from '../../src/services/federation.js';
import { generateKeyPair } from '../../src/auth/keypair.js';

interface Sent { url: string; body: Record<string, unknown> }
const HOME = 'aimeat-unit-home-fs1';
const PEER = 'aimeat-unit-visit-fs1';
const PERSON = `alice@${HOME}`;
const DAY = 86_400_000;

let answer: (s: Sent) => unknown = () => ({ ok: false, reason: 'timeout', message: '' });
const usage: Array<Record<string, unknown>> = [];
vi.mock('../../src/utils/peer-fetch.js', async (orig) => ({
  ...(await orig<object>()),
  peerFetch: async (url: string, init: { body: string }) => answer({ url, body: JSON.parse(init.body) as Record<string, unknown> }),
}));
vi.mock('../../src/services/federation/member-act/internal/consent.js', async (orig) => ({ ...(await orig<object>()), hasActConsent: async () => true }));
vi.mock('../../src/services/identity/person-store.js', async (orig) => ({ ...(await orig<object>()), homeLogOf: async () => ({ id: undefined }) }));
vi.mock('../../src/services/usage/usage-buffer.js', async (orig) => ({ ...(await orig<object>()), recordUsageCall: (r: Record<string, unknown>) => { usage.push(r); } }));

const { forwardToolCall } = await import('../../src/services/federation/member-act/forward.js');
const { signReceipt, inputHash } = await import('../../src/services/federation/member-act/wire.js');
const { USE_BUDGET_KEY } = await import('../../src/services/federation/member-act/internal/pacing.js');
const { withMemberMoney } = await import('../../src/services/federation/member-act/money.js');
const { peerRegistry } = await import('../../src/services/peer/registry.js');
const { updateRecord } = await import('../../src/services/record-cas.js');
const { createEntitlement } = await import('../../src/services/metered/entitlements.js');
const { meterPackageRead } = await import('../../src/services/datapackage/contract-read.js');
const { registerPaymentHandler, resetPaymentHandlers } = await import('../../src/commerce/payment-handlers.js');
const { invoicePaymentHandler } = await import('../../src/commerce/invoice-handler.js');
const { datapackageCoordinate } = await import('../../src/services/exchange/datapackage.js');

let key: { publicKey: string; privateKey: string };
let storage: Storage;
let config: AimeatConfig;
let peers: Map<string, PeerInfo>;

const at = () => new Date().toISOString();
async function person(s: Storage, ghii: string, balance: number): Promise<void> {
  const [name, node] = ghii.split('@') as [string, string];
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at() } as never);
  await s.createGHII({ username: name, nodeId: node, ghii, displayName: name, verificationLevel: 0, ownerName: name, createdAt: at(), updatedAt: at(), morselBalance: balance } as never);
}
const call = (tool: string, input: Record<string, unknown> = { owner: 'bob', app: 'a.html', tool: 't' }) =>
  forwardToolCall({ storage, config, peers }, { principal: `claude#${PERSON}`, ownerGhii: PERSON, scopes: ['*'] }, { node: PEER, tool, input });
const receipt = (b: Record<string, unknown>, extra: object) => signReceipt(key.privateKey, {
  request_id: String(b.request_id), node: PEER, home: HOME, ghii: String(b.ghii), agent: String(b.agent), tool: String(b.tool),
  status: 200, result_hash: inputHash({ done: true }), at: at(), ...extra,
});
const ran = async (b: Record<string, unknown>, extra: object) => ({
  ok: true, status: 200, json: { data: { ok: true, status: 200, result: { done: true }, memberships: [], receipt: await receipt(b, extra) } },
});

beforeEach(async () => {
  usage.length = 0;
  key = await generateKeyPair();
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { nodeId: HOME, baseUrl: 'http://home.test', federationTimeoutMs: 1000 } as AimeatConfig;
  const home = await generateKeyPair();
  await storage.setNodeKey(home.publicKey, home.privateKey);
  peers = peerRegistry<PeerInfo>(HOME);
  peers.set(PEER, { nodeId: PEER, url: 'http://visit.test', status: 'active', publicKey: key.publicKey, tier: 'member' } as unknown as PeerInfo);
  await person(storage, PERSON, 1000);
});
afterEach(() => { vi.useRealTimers(); resetPaymentHandlers(); });

describe('the day limit in morsels', () => {
  it('is not raised by a hold of yesterday that comes back today', async () => {
    const { askOpenCalls } = await import('../../src/services/federation/member-act/open-calls.js');
    await updateRecord(storage, PERSON, USE_BUDGET_KEY, v => v as object, () => ({ morsels_per_day: 100 }), { tag: 'test' });
    vi.useFakeTimers({ toFake: ['Date'] });
    const yesterday = Date.parse('2026-12-20T20:00:00.000Z');
    vi.setSystemTime(yesterday);
    // The other server is away: the call's hold stays taken.
    answer = () => ({ ok: false, reason: 'timeout', message: '' });
    await call('aimeat_app_tool_invoke');

    // The next day the person uses their whole limit of 100 there.
    vi.setSystemTime(yesterday + DAY);
    let used = 0;
    const useAll = async (s: Sent) => {
      const paced = Number(s.body.pacing_hold ?? 0);
      used += paced;
      return ran(s.body, { paced });
    };
    answer = useAll;
    await call('aimeat_app_tool_invoke');
    expect(used).toBe(100);
    await call('aimeat_app_tool_invoke');
    expect(used, 'the limit of the day is used').toBe(100);

    // Yesterday's call never ran there: its hold comes back.
    answer = () => ({ ok: true, status: 200, json: { data: { state: 'unknown' } } });
    expect((await askOpenCalls({ storage, config })).settled).toBe(1);

    answer = useAll;
    await call('aimeat_app_tool_invoke');
    expect(used, 'used today against a limit of 100 a day').toBe(100);
  });
});

describe('a data package bought on the other server', () => {
  it('its paid read is counted at home', async () => {
    // The other server's own code charges the read of the rows, and its receipt signs the charge.
    const visit = new SqliteStorage(':memory:') as unknown as Storage;
    const visitConfig = { nodeId: PEER, baseUrl: 'http://visit.test', commerceFeePercent: 0, pacingTollDefault: 0 } as unknown as AimeatConfig;
    const account = `fx-alice@${PEER}`;
    await person(visit, `bob@${PEER}`, 0);
    await person(visit, account, 0);
    registerPaymentHandler(invoicePaymentHandler());
    const coord = datapackageCoordinate('bob', 'prices');
    await createEntitlement(visit, {
      consumerGaii: account, providerGhii: `bob@${PEER}`, ext: coord.ext, action: coord.action, unit: 'money', pricePerCall: 20_000, currency: 'EUR',
      contractRef: 'offering:c-1', rakePercent: 0, tollMorsels: 0, createdBy: account, surface: { kind: 'datapackage', model: 'per_read', ifaceVersion: 1 } as never,
    });
    const relay = `alice-claude#${account}`;
    const { result, charges } = await withMemberMoney({ relayGaii: relay, home: HOME, requestId: 'fa-x', room: null },
      () => meterPackageRead({ storage: visit, config: visitConfig } as never, { caller: relay, owner: 'bob', name: 'prices' }));
    expect(result.kind).toBe('settled');
    expect(charges).toHaveLength(1);

    usage.length = 0; // The rows above are the other server's own.
    answer = s => ran(s.body, { money: charges });
    const out = await call('aimeat_datapackage_export', { ref: 'pkg:bob/prices', resource: 'rows', format: 'json' });
    expect(out.ok).toBe(true);
    const told = (await storage.listMemory(PERSON, { prefix: 'notif.', limit: 10 })).map(r => JSON.stringify(r.value));
    expect.soft(told.filter(x => x.includes('federation_charge_refused')), 'the person is not told that an honest charge was refused').toEqual([]);
    expect(usage.filter(u => u.unit === 'money').map(u => u.chargedUnits), 'the money row this server\'s statement lists').toEqual([20_000]);
  });
});
