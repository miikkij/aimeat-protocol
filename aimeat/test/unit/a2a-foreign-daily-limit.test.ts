/**
 * @file test/unit/a2a-foreign-daily-limit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The per-buyer daily limit of an offer sold over A2A to a caller with no account
 *   (ForeignA2AHandler, perBuyerDailyLimit): one buyer's PAID purchases of one offer in 24 hours stop
 *   at the limit. A buyer that asks for two quotes before paying either must not be able to pay both
 *   when the limit is 1.
 *
 *   The handler is the real one over a real SQLite storage in memory, as in
 *   a2a-foreign-paid-turn.test.ts: the offering lookup and the price are stubbed, and the x402 rail is
 *   a stub registered under the x402 handler id.
 * @usage cd aimeat && pnpm exec vitest run test/unit/a2a-foreign-daily-limit.test.ts
 * @version-history
 *   2026-12-25 — Imports X402_HANDLER_ID from commerce/x402-facilitator.ts, where it moved.
 *   2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   2026-12-12 — Initial (change-prover run on the agents-page change).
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

const RUN = randomUUID().slice(0, 8);
const NODE_ID = `a2a-limit-${RUN}`;
const SELLER = `alice${RUN}`;
const SELLER_GHII = `${SELLER}@${NODE_ID}`;
const PRICE = 2_500_000;

vi.mock('../../src/services/a2a/offering.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/a2a/offering.js')>();
  const offering = () => ({
    offeringId: 'off-limit', providerGhii: SELLER_GHII, providerOwner: SELLER, ext: `agentwork:${SELLER}/worker`,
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

describe('the per-buyer daily limit of an A2A offer', () => {
  let storage: TestStorage;
  let config: AimeatConfig;
  const collects: string[] = [];
  const agent = { owner: SELLER, name: 'worker', gaii: `worker#${SELLER}@${NODE_ID}` } as unknown as AgentRecord;
  const peer: ForeignPeer = {
    gaii: 'scout#bob@far.example', keyX: 'x', kid: 'k', cardUri: 'https://far.example/card', jwksUri: 'https://far.example/jwks',
    displayName: 'scout', firstSeenAt: '', lastSeenAt: '', keyHost: 'far.example', hostIsNode: true,
  };
  const ctx = {} as ServerCallContext;
  const proof = (nonce: string) => Buffer.from(JSON.stringify({
    x402Version: 1, scheme: 'exact', network: 'base-sepolia',
    payload: { signature: '0x00', authorization: { nonce, from: '0x1', to: '0x2', value: String(PRICE) } },
  })).toString('base64');
  const handlerFor = (header?: string) => new ForeignA2AHandler(storage, config, agent, peer, {} as AgentCard, { header });
  const userMessage = (taskId?: string) => ({
    message: {
      messageId: randomUUID(), role: 'ROLE_USER', ...(taskId ? { taskId } : {}),
      parts: [{ content: { $case: 'text', value: 'Proofread this.' } }],
    },
  }) as never;

  beforeAll(async () => {
    storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
    setThisNodeId(NODE_ID);
    config = { ...loadConfig().config, nodeId: NODE_ID, baseUrl: 'https://node.test', x402Enabled: true } as AimeatConfig;
    registerPaymentHandler({
      id: X402_HANDLER_ID, title: 'x402 (test)', currencies: ['USD'],
      async collect(_c: unknown, args: { instrument: unknown }) {
        const nonce = (args.instrument as { payload: { authorization: { nonce: string } } }).payload.authorization.nonce;
        collects.push(nonce);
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

  it('with a limit of 1, two quotes taken before paying are not both paid', async () => {
    // Two quotes first: neither is paid yet, so the count at quote time is 0 for both.
    const q1 = await handlerFor().sendMessage(userMessage(), ctx) as { id: string };
    const q2 = await handlerFor().sendMessage(userMessage(), ctx) as { id: string };
    // Then pay both.
    await handlerFor(proof('n-1')).sendMessage(userMessage(q1.id), ctx);
    // The second payment is refused with the daily limit's code, and nothing is collected for it.
    const refused = await handlerFor(proof('n-2')).sendMessage(userMessage(q2.id), ctx).then(() => null, (err: { envelopeCode?: number }) => err);
    expect(refused?.envelopeCode).toBe(-32044);
    // One paid purchase of this offer by this buyer in 24 hours is the seller's limit.
    expect(collects).toEqual(['n-1']);
  });
});
