/**
 * @file test/unit/exchange-old-quotes-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Unpaid quotes stored before quotes had an end hold no place in the limits of an agent and of a
 *   buyer: a new buyer with no account gets a quote, and so does one with fifty old ones (security review
 *   portion 98, V8-4; found by the change-prover run of the round).
 * @usage pnpm exec vitest run test/unit/exchange-old-quotes-end.test.ts
 *   (with --env-file=.env.test.postgres-kysely it runs on PostgreSQL too)
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { AgentCard } from '@a2a-js/sdk';
import type { ServerCallContext } from '@a2a-js/sdk/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { AgentRecord } from '../../src/storage/interface.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { X402_HANDLER_ID } from '../../src/commerce/x402-facilitator.js';
import { foreignPeerPin } from '../../src/services/a2a/foreign.js';
import type { ForeignPeer } from '../../src/services/a2a/foreign.js';
import type { AgentWork } from '../../src/services/exchange/work.js';
import { QUOTES_PER_AGENT, QUOTES_PER_BUYER } from '../../src/services/exchange/work-quotes.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const NODE = 'old-quotes';
const PRICE = 2_500_000;
const NS = 'exchange-work';
const ghii = (name: string) => `${name}@${NODE}`;

/** The seller of the A2A offer; the mocked offering names whoever this is at the time. */
let seller = '';
vi.mock('../../src/services/a2a/offering.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/a2a/offering.js')>();
  return {
    ...real,
    findSellableOffering: async () => ({
      ok: true,
      offering: {
        offeringId: 'off-1', providerGhii: ghii(seller), providerOwner: seller, ext: `agentwork:${seller}/worker`, action: 'proofread',
        unit: 'money', title: 'Proofread', kind: 'agent-work', state: 'listed',
        surface: { kind: 'agent-work', agentName: 'worker', taskType: 'proofread' }, buyersWithoutAccount: true, perBuyerDailyLimit: 3,
      },
    }),
    priceForForeignCaller: async () => ({
      ok: true,
      price: { unit: 'money', amount: PRICE, currency: 'USD', requirements: { resource: 'https://node.test/v1/a2a/x/worker', description: 'Proofread' } },
    }),
  };
});
const { ForeignA2AHandler } = await import('../../src/services/a2a/foreign-handler.js');

requirePostgresWhenAsked('exchange-old-quotes-end');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

let config: AimeatConfig;
beforeAll(() => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', x402Enabled: true, memoryMaxValueSizeKb: 1024 } as AimeatConfig;
  registerPaymentHandler({
    id: X402_HANDLER_ID, title: 'x402 (test)', currencies: ['USD'],
    async collect() { return { trackingCode: `x402_${randomUUID()}` }; },
    async payout() { /* non-custodial */ },
    async refund() { return { outcome: 'not_possible', detail: 'onchain' }; },
  } as never);
});
afterAll(() => { setThisNodeId(null); });

/** The same storage as another object: the index of the work remembers what it read of a storage. */
const fresh = (storage: TestStorage): TestStorage => new Proxy(storage, {
  get(target, name) { const fn = Reflect.get(target, name) as unknown; return typeof fn === 'function' ? fn.bind(target) as unknown : fn; },
});

describe.each(names)('quotes stored before the ceiling on %s', (provider) => {
  let storage: TestStorage;
  let alice = '', bob = '';
  let agent: AgentRecord;

  beforeEach(async () => {
    storage = storageOf(provider);
    const tag = randomUUID().slice(0, 8);
    [alice, bob] = [`alice${tag}`, `bob${tag}`];
    seller = alice;
    const at = new Date(Date.now() - 60_000).toISOString();
    for (const name of [alice, bob]) {
      await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
      await storage.createGHII({ username: name, nodeId: NODE, ghii: ghii(name), displayName: name, verificationLevel: 0, ownerName: name, createdAt: at, updatedAt: at } as never);
    }
    agent = { owner: alice, name: 'worker', gaii: `worker#${ghii(alice)}` } as AgentRecord;
    await storage.createAgent({
      name: 'worker', owner: alice, gaii: agent.gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: [], createdAt: at, lastSeen: at,
    } as never);
  });

  const task = (over: Partial<AgentWork> = {}): AgentWork => ({
    workId: `work-${randomUUID()}`, offeringId: 'off-1', consumerGaii: ghii(bob), consumerOwner: bob, providerGhii: ghii(alice), providerOwner: alice,
    agentGaii: `worker#${ghii(alice)}`, taskType: 'proofread', ext: `agentwork:${alice}/worker`, action: 'proofread', input: { text: '我能吞下玻璃而不傷身體' }, output: null,
    note: '', state: 'open', unit: 'money', currency: 'EUR', chargedUnits: 0, createdAt: new Date().toISOString(), deliveredAt: null, ...over,
  });
  /** A record as the node wrote it before the tags. */
  const old = async (w: AgentWork): Promise<AgentWork> => {
    await storage.setMemory({
      key: `xwork.${w.workId}`, ownerGaii: NS, value: w, visibility: 'private', tags: ['exchange-work'], ttlHours: null, version: 1, createdAt: w.createdAt, updatedAt: w.createdAt,
    });
    return w;
  };

  // ── Buyers with no account ──────────────────────────────────────────────────
  const peer = (n: number): ForeignPeer => ({
    gaii: `scout#mallory${n}@far.example`, keyX: `x${n}`, kid: `k${n}`, cardUri: 'https://far.example/card', jwksUri: `https://far${n}.example/jwks`,
    displayName: 'scout', firstSeenAt: '', lastSeenAt: '', keyHost: `far${n}.example`, hostIsNode: true,
  });
  const send = (from: ForeignPeer) => new ForeignA2AHandler(storage, config, agent, from, {} as AgentCard, { header: undefined }).sendMessage({
    message: { messageId: randomUUID(), role: 'ROLE_USER', parts: [{ content: { $case: 'text', value: 'Proofread this.' } }] },
  } as never, {} as ServerCallContext);
  const refusal = (p: Promise<unknown>) => p.then(() => null, (err: { envelopeCode?: number; message: string }) => err);
  const monthAgo = () => new Date(Date.now() - 30 * 24 * 3_600_000).toISOString();

  it('unpaid quotes a month old, stored before quotes had an end, do not keep a new buyer out', async () => {
    for (let i = 0; i < QUOTES_PER_AGENT; i++) {
      await old(task({ consumerOwner: '', consumerGaii: `scout${i}#mallory@far.example`, consumerPin: `p${i}`, createdAt: monthAgo() }));
    }
    storage = fresh(storage);   // the node after the update: a storage the index has not looked at
    expect((await refusal(send(peer(1))))?.message ?? 'a quote was given').toBe('a quote was given');
  }, 60_000);

  it('a buyer with fifty quotes a month old gets a new one', async () => {
    const buyer = peer(2);
    for (let i = 0; i < QUOTES_PER_BUYER; i++) {
      await old(task({ consumerOwner: '', consumerGaii: buyer.gaii, consumerPin: foreignPeerPin(buyer), createdAt: monthAgo() }));
    }
    storage = fresh(storage);   // the node after the update: a storage the index has not looked at
    expect((await refusal(send(buyer)))?.message ?? 'a quote was given').toBe('a quote was given');
  }, 60_000);
});
