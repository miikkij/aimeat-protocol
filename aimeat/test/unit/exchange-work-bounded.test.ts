/**
 * @file test/unit/exchange-work-bounded.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent work holds a bounded input and output, the quotes of buyers with no account have a
 *   number and an end, and a list reads the rows of its party only (security review portion 98, V8-4). Work
 *   stored before the records had tags is still found by both parties, on both databases.
 * @usage pnpm exec vitest run test/unit/exchange-work-bounded.test.ts
 *   (with --env-file=.env.test.postgres-kysely it runs on PostgreSQL too)
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { AgentCard } from '@a2a-js/sdk';
import type { ServerCallContext } from '@a2a-js/sdk/server';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { AgentRecord, MemoryRecord, Storage } from '../../src/storage/interface.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { PossiblePaymentError } from '../../src/commerce/possible-payment.js';
import { X402_HANDLER_ID } from '../../src/commerce/x402-facilitator.js';
import type { ForeignPeer } from '../../src/services/a2a/foreign.js';
import type { Offering } from '../../src/services/exchange/market.js';
import { putOffering } from '../../src/services/exchange/market.js';
import {
  claimWorkForDelivery, getWork, listOpenWorkOf, listWorkByConsumer, listWorkByProvider, putWork, workOf, workViews, type AgentWork,
} from '../../src/services/exchange/work.js';
import { deliverWork } from '../../src/services/exchange/work-deliver.js';
import { QUOTES_PER_AGENT, QUOTES_PER_BUYER } from '../../src/services/exchange/work-quotes.js';
import { startWork } from '../../src/services/exchange/work-start.js';
import { createEntitlement } from '../../src/services/metered/entitlements.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

const NODE = 'work-bounded';
const CHINESE = '我能吞下玻璃而不傷身體';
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
const { ForeignA2AHandler, peerPaidAgent } = await import('../../src/services/a2a/foreign-handler.js');

requirePostgresWhenAsked('exchange-work-bounded');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

let config: AimeatConfig;
let collect: 'paid' | 'unclear' = 'paid';
beforeAll(() => {
  setThisNodeId(NODE);
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', x402Enabled: true, memoryMaxValueSizeKb: 1024 } as AimeatConfig;
  registerPaymentHandler({
    id: X402_HANDLER_ID, title: 'x402 (test)', currencies: ['USD'],
    async collect() {
      if (collect === 'unclear') throw new PossiblePaymentError('The payment service did not answer.', { status: 'unknown' } as never);
      return { trackingCode: `x402_${randomUUID()}` };
    },
    async payout() { /* non-custodial */ },
    async refund() { return { outcome: 'not_possible', detail: 'onchain' }; },
  } as never);
});
afterAll(() => { setThisNodeId(null); });

/** The storage, noting whose work values leave it. */
function watched(storage: Storage): { storage: Storage; read: Set<string> } {
  const read = new Set<string>();
  const note = (r: MemoryRecord | null) => { if (r?.ownerGaii === NS && r.key.startsWith('xwork.')) read.add((r.value as AgentWork).workId); };
  return {
    read,
    storage: new Proxy(storage, {
      get(target, name) {
        const fn = Reflect.get(target, name) as unknown;
        if (typeof fn !== 'function') return fn;
        if (!['getMemory', 'listMemory', 'listAllMemory', 'listMemoryForOwners'].includes(String(name))) return fn.bind(target) as unknown;
        return async (...args: unknown[]) => {
          const out = await (fn as (...a: unknown[]) => Promise<unknown>).apply(target, args);
          if (Array.isArray(out)) out.forEach(r => note(r as MemoryRecord));
          else if (out && Array.isArray((out as { items?: unknown }).items)) (out as { items: MemoryRecord[] }).items.forEach(note);
          else note(out as MemoryRecord | null);
          return out;
        };
      },
    }),
  };
}

describe.each(names)('agent work on %s', (provider) => {
  let storage: TestStorage;
  let alice = '', bob = '', carol = '';
  let agent: AgentRecord;

  beforeEach(async () => {
    storage = storageOf(provider);
    collect = 'paid';
    const tag = randomUUID().slice(0, 8);
    [alice, bob, carol] = [`alice${tag}`, `bob${tag}`, `carol${tag}`];
    seller = alice;
    const at = new Date(Date.now() - 60_000).toISOString();
    for (const name of [alice, bob, carol]) {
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
    agentGaii: `worker#${ghii(alice)}`, taskType: 'proofread', ext: `agentwork:${alice}/worker`, action: 'proofread', input: { text: CHINESE }, output: null,
    note: '', state: 'open', unit: 'money', currency: 'EUR', chargedUnits: 0, createdAt: new Date().toISOString(), deliveredAt: null, ...over,
  });
  /** A record as the node wrote it before the tags. */
  const old = async (w: AgentWork): Promise<AgentWork> => {
    await storage.setMemory({
      key: `xwork.${w.workId}`, ownerGaii: NS, value: w, visibility: 'private', tags: ['exchange-work'], ttlHours: null, version: 1, createdAt: w.createdAt, updatedAt: w.createdAt,
    });
    return w;
  };
  const ids = (works: readonly AgentWork[]) => works.map(w => w.workId).sort();

  // ── Buyers with no account ──────────────────────────────────────────────────
  const peer = (n: number): ForeignPeer => ({
    gaii: `scout#mallory${n}@far.example`, keyX: `x${n}`, kid: `k${n}`, cardUri: 'https://far.example/card', jwksUri: `https://far${n}.example/jwks`,
    displayName: 'scout', firstSeenAt: '', lastSeenAt: '', keyHost: `far${n}.example`, hostIsNode: true,
  });
  const proof = () => Buffer.from(JSON.stringify({
    x402Version: 1, scheme: 'exact', network: 'base-sepolia', payload: { signature: '0x00', authorization: { nonce: randomUUID(), from: '0x1', to: '0x2', value: String(PRICE) } },
  })).toString('base64');
  const send = (from: ForeignPeer, opts: { text?: string; taskId?: string; pay?: boolean } = {}) =>
    new ForeignA2AHandler(storage, config, agent, from, {} as AgentCard, { header: opts.pay ? proof() : undefined }).sendMessage({
      message: {
        messageId: randomUUID(), role: 'ROLE_USER', ...(opts.taskId ? { taskId: opts.taskId } : {}),
        parts: [{ content: { $case: 'text', value: opts.text ?? 'Proofread this.' } }],
      },
    } as never, {} as ServerCallContext) as Promise<{ id: string; status: { state: number } }>;
  const refusal = (p: Promise<unknown>) => p.then(() => null, (err: { envelopeCode?: number; message: string }) => err);
  const quotes = async (from: number, count: number, buyer: ForeignPeer) => {
    for (let i = from; i < from + count; i++) await putWork(storage, task({ consumerOwner: '', consumerGaii: buyer.gaii, consumerPin: 'x', workId: `work-q-${alice}-${i}` }));
  };

  it('a message larger than one memory value is refused and nothing is stored; one of ordinary size is kept whole', async () => {
    const tooLarge = await refusal(send(peer(1), { text: 'x'.repeat(2 * 1024 * 1024) }));
    expect(tooLarge?.message).toMatch(/may be 1024 kB at most/);
    expect(await listWorkByProvider(storage, alice)).toEqual([]);
    const text = CHINESE.repeat(10_000);
    const quoted = await send(peer(1), { text });
    expect(((await getWork(storage, quoted.id))!.input as { parts: unknown }).parts).toEqual([expect.objectContaining({ text })]);
  });

  it('a quote ends after a day, and paid work never does', async () => {
    const [left, bought] = [await send(peer(2)), await send(peer(2))];
    await send(peer(2), { taskId: bought.id, pay: true });
    expect((await storage.getMemory(NS, `xwork.${left.id}`))?.ttlHours).toBe(24);
    expect((await storage.getMemory(NS, `xwork.${bought.id}`))?.ttlHours).toBeNull();

    // As they stand two days later.
    const longAgo = new Date(Date.now() - 48 * 3_600_000).toISOString();
    const [quote, paid] = [task({ workId: `work-a-${alice}`, consumerOwner: '', consumerGaii: 'scout#x@far', createdAt: longAgo }),
      task({ workId: `work-b-${alice}`, consumerOwner: '', consumerGaii: 'scout#x@far', createdAt: longAgo, chargedUnits: PRICE })];
    await putWork(storage, quote);
    await putWork(storage, paid);
    expect(await getWork(storage, quote.workId)).toBeNull();
    expect(await getWork(storage, paid.workId)).toEqual(paid);
  });

  it('a quote somebody tried to pay stays when the money may have moved', async () => {
    const quoted = await send(peer(3));
    collect = 'unclear';
    await send(peer(3), { taskId: quoted.id, pay: true });
    expect((await storage.getMemory(NS, `xwork.${quoted.id}`))?.ttlHours).toBeNull();
    // It can still be paid, as before.
    collect = 'paid';
    await send(peer(3), { taskId: quoted.id, pay: true });
    expect((await getWork(storage, quoted.id))?.chargedUnits).toBe(PRICE);
  });

  it('an agent takes a number of unpaid quotes; the ones it has are still paid, and that makes room', async () => {
    const mine = await send(peer(4));
    await quotes(0, QUOTES_PER_AGENT - 1, peer(5));
    const full = await refusal(send(peer(6)));
    expect(full?.envelopeCode).toBe(-32045);
    expect(full?.message).toMatch(/200 unpaid quotes wait with this agent/);
    await send(peer(4), { taskId: mine.id, pay: true });
    expect((await getWork(storage, mine.id))?.chargedUnits).toBe(PRICE);
    expect((await send(peer(6))).id).toMatch(/^work-/);
  }, 60_000);

  it('one buyer has fewer, also with many at one moment, and does not stop another buyer', async () => {
    const all = await Promise.all(Array.from({ length: QUOTES_PER_BUYER + 10 }, () => refusal(send(peer(7)))));
    expect(all.filter(r => r === null)).toHaveLength(QUOTES_PER_BUYER);
    expect(all.filter(r => r?.envelopeCode === -32045)).toHaveLength(10);
    expect((await send(peer(8))).id).toMatch(/^work-/);
  }, 60_000);

  it('the daily limit of the seller holds, over work stored before the tags too, and reads no value', async () => {
    const buyer = peer(9);
    // Bought before: one without a pin, and one of another key holder with the same name, which is not this buyer's.
    await old(task({ consumerOwner: '', consumerGaii: buyer.gaii, chargedUnits: PRICE }));
    const others = await old(task({ consumerOwner: '', consumerGaii: buyer.gaii, consumerPin: 'another', chargedUnits: PRICE }));
    // The node after the update: a storage the index has not looked at yet.
    const seen = watched(storage);
    storage = seen.storage as TestStorage;
    expect(await peerPaidAgent(storage, agent, buyer)).toBe(true);
    expect(await peerPaidAgent(storage, agent, peer(10))).toBe(false);
    for (let i = 0; i < 2; i++) await send(buyer, { taskId: (await send(buyer)).id, pay: true });
    seen.read.clear();
    expect((await refusal(send(buyer)))?.envelopeCode).toBe(-32044);
    expect([...seen.read]).toEqual([]);
    expect((await getWork(storage, others.workId))?.consumerPin).toBe('another');
    // Another buyer is not counted with this one.
    expect((await send(peer(10))).id).toMatch(/^work-/);
  });

  // ── Lists ───────────────────────────────────────────────────────────────────
  it('a list reads the values of its own party only, and both parties find their work', async () => {
    const [w1, w2] = [await putWork(storage, task()), await putWork(storage, task({ state: 'delivered', output: { text: CHINESE }, chargedUnits: 5 }))];
    const other = await putWork(storage, task({ consumerOwner: carol, consumerGaii: ghii(carol) }));
    await listWorkByConsumer(storage, bob);   // what was stored before the tags is looked for once
    const seen = watched(storage);
    // A watched storage is a new one to the index, so its first look is not counted.
    await listWorkByConsumer(seen.storage, 'nobody');
    seen.read.clear();
    expect(ids(await listWorkByConsumer(seen.storage, bob))).toEqual(ids([w1, w2]));
    expect([...seen.read].sort()).toEqual(ids([w1, w2]));
    expect(ids(await listWorkByProvider(seen.storage, alice))).toEqual(ids([w1, w2, other]));
    expect(await listWorkByProvider(seen.storage, bob)).toEqual([]);
    expect((await listWorkByConsumer(storage, bob)).find(w => w.workId === w2.workId)).toEqual(w2);
  });

  it('work stored before the tags is found by both parties, before and after it changes, and nothing is written by the read', async () => {
    const w = await old(task());
    const mine = await old(task({ consumerOwner: carol, consumerGaii: ghii(carol) }));
    const seen = watched(storage);
    expect(ids(await listWorkByConsumer(seen.storage, bob))).toEqual([w.workId]);
    expect(ids(await listWorkByProvider(seen.storage, alice))).toEqual(ids([w, mine]));
    expect(await storage.getMemory(NS, `xwork.${w.workId}`)).toMatchObject({ version: 1, tags: ['exchange-work'], value: w });
    expect((await listOpenWorkOf(seen.storage, { consumerGaii: ghii(bob), ext: w.ext, action: w.action })).map(o => o.workId)).toEqual([w.workId]);

    expect((await claimWorkForDelivery(seen.storage, w.workId))?.state).toBe('delivering');
    expect((await storage.getMemory(NS, `xwork.${w.workId}`))?.tags).toContain(`provider:${alice}`);
    expect((await listWorkByConsumer(seen.storage, bob)).map(x => [x.workId, x.state])).toEqual([[w.workId, 'delivering']]);
  });

  it('a very long list names every item, leaves out the values of the oldest, and one is read whole', async () => {
    const at = (i: number) => new Date(Date.now() - 50_000 + i * 1000).toISOString();
    const works: AgentWork[] = [];
    for (let i = 0; i < 6; i++) works.push(await putWork(storage, task({ input: { text: 'x'.repeat(10_000), n: i }, createdAt: at(i) })));
    const list = await listWorkByProvider(storage, alice, 35_000);
    expect(list.map(w => w.workId)).toEqual(works.map(w => w.workId).reverse());
    expect(list.map(w => w.valuesLeftOut === true)).toEqual([false, false, false, true, true, true]);
    const views = await workViews(storage, config, list);
    expect(views[5]).toMatchObject({ work_id: works[0].workId, state: 'open', input: null, values_left_out: true });
    expect(views[0]).not.toHaveProperty('values_left_out');
    expect(await workOf(storage, alice, 'provider', works[0].workId)).toEqual(works[0]);
    expect(await workOf(storage, alice, 'consumer', works[0].workId)).toBeNull();
    expect(await workOf(storage, carol, 'provider', works[0].workId)).toBeNull();
    expect((await listWorkByProvider(storage, alice)).some(w => w.valuesLeftOut)).toBe(false);
  });

  // ── Work under a contract ───────────────────────────────────────────────────
  it('a task with too large an input is not started, too large an output costs nothing, and an ordinary one is paid', async () => {
    const offering = {
      offeringId: `off-${randomUUID()}`, providerGhii: ghii(alice), providerOwner: alice, kind: 'agent-work', ext: `agentwork:${alice}/worker`, action: 'proofread',
      surface: { kind: 'agent-work', ownerName: alice, agentName: 'worker', taskType: 'proofread' }, title: 'Proofread', description: '', unit: 'morsels', basePrice: 0,
      currency: null, plans: [], provenance: null, usageTerms: null, tags: [], state: 'listed', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    } as unknown as Offering;
    await putOffering(storage, offering);
    await createEntitlement(storage, {
      consumerGaii: ghii(bob), providerGhii: ghii(alice), ext: offering.ext, action: 'proofread', unit: 'morsels', currency: null, pricePerCall: 0, capUnits: null,
      tollMorsels: 0, rakePercent: 0, contractRef: 'c', createdBy: bob,
    } as never);
    const start = (input: unknown) => startWork({ storage, config }, { offeringId: offering.offeringId, consumerGaii: ghii(bob), consumerOwner: bob, input });
    expect(await start({ text: 'x'.repeat(2 * 1024 * 1024) })).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    const started = await start({ text: CHINESE });
    if (!started.ok) throw new Error(started.message);
    const deliver = (output: unknown) => deliverWork({ storage, config }, {
      workId: started.work.workId, owner: alice, principal: ghii(alice), scopes: ['*'], output, pipeline: 'test',
    });
    expect(await deliver({ text: 'x'.repeat(2 * 1024 * 1024) })).toMatchObject({ ok: false, status: 413, code: 'QUOTA_EXCEEDED' });
    expect((await getWork(storage, started.work.workId))?.state).toBe('open');
    const text = CHINESE.repeat(5_000);
    expect(await deliver({ text })).toMatchObject({ ok: true });
    expect((await listWorkByConsumer(storage, bob))[0]).toMatchObject({ state: 'delivered', input: { text: CHINESE }, output: { text } });
  });
});
