/**
 * @file test/unit/stripe-webhook-one-answer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Stripe webhook address gives a stranger one answer, whether the account in it uses Stripe,
 *   does not, or does not exist (Jouni, 2026-12-24). Stripe's own signed delivery is taken as before, and one
 *   signed with another secret, for a seller who uses Stripe, still writes the operator's log line.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/stripe-webhook-one-answer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import express from 'express';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { commerceWebhooksRouter } from '../../src/routes/commerce-webhooks.js';
import { logger } from '../../src/utils/logger.js';

const NODE = 'unit-stripe-answer-001';
const SECRET = 'whsec_unit_alice';
let storage: Storage;
let server: Server;
let base: string;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config: AimeatConfig = { ...loadConfig().config, nodeId: NODE };
  const at = new Date().toISOString();
  const psp = (ghii: string, value: Record<string, unknown>) => storage.setMemory({ key: 'commerce.psp', ownerGaii: ghii, value, visibility: 'private', tags: ['commerce'], ttlHours: null, version: 1, createdAt: at, updatedAt: at });
  await psp(`alice@${NODE}`, { webhookSecret: SECRET });
  // Bob takes cards and has set no webhook.
  await psp(`bob@${NODE}`, { secretKey: 'sk_test_unit' });
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use(commerceWebhooksRouter(config, storage, new Map()));
  server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/commerce/webhooks/stripe/`;
});
afterEach(async () => { vi.restoreAllMocks(); await new Promise<void>(r => { server.close(() => r()); }); });

const EVENT = { id: 'evt_one', type: 'payment_intent.succeeded', data: { object: { id: 'pi_one', amount_received: 500, currency: 'eur' } } };
async function send(owner: string, secret: string | null, event: Record<string, unknown> = EVENT): Promise<{ status: number; body: Record<string, any> }> {
  const body = JSON.stringify(event);
  const t = Math.floor(Date.now() / 1000);
  const signature = secret === null ? {} : { 'stripe-signature': `t=${t},v1=${createHmac('sha256', secret).update(`${t}.${body}`).digest('hex')}` };
  const res = await fetch(base + owner, { method: 'POST', body, headers: { 'content-type': 'application/json', ...signature } });
  return { status: res.status, body: await res.json() as Record<string, any> };
}

describe('the Stripe webhook address', () => {
  it('answers a stranger the same for every account', async () => {
    const strangers: Array<[string, string | null]> = [
      ['alice', 'whsec_guess'], ['alice', null], ['bob', 'whsec_guess'], ['bob', null], ['nobody', 'whsec_guess'], ['nobody', null], ['not%20a%20name', 'whsec_guess'],
    ];
    const answers = [];
    for (const [owner, secret] of strangers) { const r = await send(owner, secret); answers.push({ status: r.status, ok: r.body.ok, error: r.body.error }); }
    expect(answers[0]).toMatchObject({ status: 401, error: { code: 'INVALID_SIGNATURE' } });
    for (const [i, a] of answers.entries()) expect(a, String(strangers[i])).toEqual(answers[0]);
    for (const who of ['alice', 'bob', 'nobody']) expect(await storage.listVouchers({ ownerGhii: `${who}@${NODE}` })).toEqual([]);
  });

  it('takes what Stripe signed for the seller', async () => {
    const r = await send('alice', SECRET);
    expect(r).toMatchObject({ status: 200, body: { data: { received: 'evt_one', action: 'charge_booked' } } });
    expect((await storage.listVouchers({ ownerGhii: `alice@${NODE}` })).map(v => v.amountMinor)).toEqual([500]);
  });

  it('writes the operator\'s line for a seller whose secret does not match, and for nobody else', async () => {
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined as never);
    await send('alice', 'whsec_old');
    await send('bob', 'whsec_old');
    await send('nobody', 'whsec_old');
    expect(warn.mock.calls.map(c => ((c as unknown[])[1] as { seller?: string } | undefined)?.seller)).toEqual([`alice@${NODE}`]);
  });
});
