/**
 * @file test/unit/a2a-foreign-work-fence.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work a foreign A2A caller opened is fenced by the pin the caller holds, not by the name
 *   on its card (ForeignA2AHandler.ownWork, refuseOverDailyLimit). Security review portion 21,
 *   F-b14783a1d8: the pin is per gaii and JWKS host, so two key holders may present one gaii, and the
 *   work fence compared the gaii text alone: the second read the first's work and its paid deliverable,
 *   cancelled its quoted work, and used up its daily limit with the seller.
 *
 *   The handler is the real one over a real SQLite storage in memory, as in
 *   a2a-foreign-daily-limit.test.ts: the offering lookup and the price are stubbed, and the x402 rail is
 *   a stub registered under the x402 handler id.
 * @usage cd aimeat && pnpm exec vitest run test/unit/a2a-foreign-work-fence.test.ts
 * @version-history
 *   2026-12-25 — Imports X402_HANDLER_ID from commerce/x402-facilitator.ts, where it moved.
 *   2026-12-16 — Initial (security review portion 21).
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import type { AgentCard } from '@a2a-js/sdk';
import type { ServerCallContext } from '@a2a-js/sdk/server';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, AgentRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { registerPaymentHandler } from '../../src/commerce/payment-handlers.js';
import { X402_HANDLER_ID } from '../../src/commerce/x402-facilitator.js';
import type { ForeignPeer } from '../../src/services/a2a/foreign.js';
import { getWork, putWork } from '../../src/services/exchange/work.js';

const RUN = randomUUID().slice(0, 8);
const NODE_ID = `a2a-fence-${RUN}`;
const SELLER = `alice${RUN}`;
const SELLER_GHII = `${SELLER}@${NODE_ID}`;
const PRICE = 2_500_000;

vi.mock('../../src/services/a2a/offering.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/a2a/offering.js')>();
  const offering = () => ({
    offeringId: 'off-fence', providerGhii: SELLER_GHII, providerOwner: SELLER, ext: `agentwork:${SELLER}/worker`,
    action: 'proofread', unit: 'money', title: 'Proofread', kind: 'agent-work', state: 'listed',
    surface: { kind: 'agent-work', agentName: 'worker', taskType: 'proofread' },
    buyersWithoutAccount: true, perBuyerDailyLimit: 1,
  });
  return {
    ...real,
    findSellableOffering: async () => ({ ok: true, offering: offering() }),
    priceForForeignCaller: async () => ({
      ok: true,
      price: { unit: 'money', amount: PRICE, currency: 'USD', requirements: { resource: 'https://node.test/v1/a2a/x/worker', description: 'Proofread' } },
    }),
  };
});

const { ForeignA2AHandler } = await import('../../src/services/a2a/foreign-handler.js');

type TestStorage = Storage & { close(): void | Promise<void> };

describe('the fence on a foreign caller\'s work', () => {
  let storage: TestStorage;
  let config: AimeatConfig;
  const agent = { owner: SELLER, name: 'worker', gaii: `worker#${SELLER}@${NODE_ID}` } as unknown as AgentRecord;
  const GAII = 'scout#bob@far-node-7';
  // One gaii, two key holders: the agent's own host and another host. Two pins (services/a2a/foreign.ts).
  const bob: ForeignPeer = {
    gaii: GAII, keyX: 'x-bob', kid: 'k-bob', cardUri: 'https://bob.example/card', jwksUri: 'https://bob.example/jwks',
    displayName: 'scout', firstSeenAt: '', lastSeenAt: '', keyHost: 'bob.example', hostIsNode: false,
  };
  const mallory: ForeignPeer = {
    ...bob, keyX: 'x-mallory', kid: 'k-mallory', cardUri: 'https://mallory.example/card', jwksUri: 'https://mallory.example/jwks', keyHost: 'mallory.example',
  };
  const ctx = {} as ServerCallContext;
  const proof = (nonce: string) => Buffer.from(JSON.stringify({
    x402Version: 1, scheme: 'exact', network: 'base-sepolia',
    payload: { signature: '0x00', authorization: { nonce, from: '0x1', to: '0x2', value: String(PRICE) } },
  })).toString('base64');
  const handlerFor = (peer: ForeignPeer, header?: string) => new ForeignA2AHandler(storage, config, agent, peer, {} as AgentCard, { header });
  const userMessage = (taskId?: string) => ({
    message: {
      messageId: randomUUID(), role: 'ROLE_USER', ...(taskId ? { taskId } : {}),
      parts: [{ content: { $case: 'text', value: 'Proofread this.' } }],
    },
  }) as never;
  const refusalOf = (p: Promise<unknown>) => p.then(() => null, (err: { code?: number; message?: string }) => err);

  beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
    setThisNodeId(NODE_ID);
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', x402Enabled: true } as AimeatConfig;
    registerPaymentHandler({
      id: X402_HANDLER_ID, title: 'x402 (test)', currencies: ['USD'],
      async collect(_c: unknown, args: { instrument: unknown }) {
        const nonce = (args.instrument as { payload: { authorization: { nonce: string } } }).payload.authorization.nonce;
        return { trackingCode: `x402_USDC_test_${nonce}` };
      },
      async payout() { /* non-custodial */ },
      async refund() { return { outcome: 'not_possible', detail: 'onchain' }; },
    } as never);
  }, 60_000);

  afterAll(async () => {
    setThisNodeId(null);
    await storage.close();
  });

  it('a second key holder under the same gaii neither reads nor cancels the first one\'s work', async () => {
    const quoted = await handlerFor(bob).sendMessage(userMessage(), ctx) as { id: string };
    const read = await refusalOf(handlerFor(mallory).getTask({ id: quoted.id } as never, ctx));
    expect(read?.message).toMatch(/No such task of yours/);
    const cancel = await refusalOf(handlerFor(mallory).cancelTask({ id: quoted.id } as never, ctx));
    expect(cancel?.message).toMatch(/No such task of yours/);
    // Read back: the work is still open, and its own buyer still reads it.
    expect((await getWork(storage, quoted.id))?.state).toBe('open');
    const own = await handlerFor(bob).getTask({ id: quoted.id } as never, ctx) as { id: string };
    expect(own.id).toBe(quoted.id);
  });

  it('a second key holder\'s purchase does not use up the first one\'s daily limit', async () => {
    const theirs = await handlerFor(mallory).sendMessage(userMessage(), ctx) as { id: string };
    await handlerFor(mallory, proof(`m-${RUN}`)).sendMessage(userMessage(theirs.id), ctx);
    expect((await getWork(storage, theirs.id))?.chargedUnits).toBeGreaterThan(0);
    // bob buys once today: the limit of 1 is his own.
    const mine = await handlerFor(bob).sendMessage(userMessage(), ctx) as { id: string };
    await handlerFor(bob, proof(`b-${RUN}`)).sendMessage(userMessage(mine.id), ctx);
    expect((await getWork(storage, mine.id))?.chargedUnits).toBeGreaterThan(0);
  });

  it('work written before the pin was recorded still answers its gaii (what exists keeps working)', async () => {
    // carol has bought nothing today, so her quote is not refused by the daily limit.
    const carol: ForeignPeer = { ...bob, gaii: 'reader#carol@far-node-7', keyHost: 'carol.example', jwksUri: 'https://carol.example/jwks' };
    const quoted = await handlerFor(carol).sendMessage(userMessage(), ctx) as { id: string };
    const stored = await getWork(storage, quoted.id);
    const legacy = { ...stored! };
    delete (legacy as { consumerPin?: string }).consumerPin;
    await putWork(storage, legacy);
    const own = await handlerFor(carol).getTask({ id: quoted.id } as never, ctx) as { id: string };
    expect(own.id).toBe(quoted.id);
  });
});
