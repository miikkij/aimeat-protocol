/**
 * @file test/helpers/stripe-webhook.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Stripe webhook route on a storage of the test, and signed deliveries to it as a
 *   seller's Stripe account makes them. No server of the node runs and Stripe is never called.
 *
 *   `deliver` is Stripe's own report: the stand-in of the test file (fake-stripe.ts) has the same refund or
 *   chargeback in its books, when the seller's key is stored. `sign` is a report that somebody who knows the
 *   webhook secret signed: the stand-in knows nothing of it.
 * @structure stripeWebhook
 * @usage const hook = await stripeWebhook(storage, config, 'alice'); await hook.deliver('charge.refunded', { … }); await hook.close();
 * @version-history
 *   v1.2.0 — 2026-12-29 — `deliver` writes the refund or the chargeback into the stand-in's books, and `sign` does not.
 *   v1.1.1 — 2026-12-23 — A delivery can carry the time of the event (`created`).
 *   v1.1.0 — 2026-12-23 — Keeps the seller's Stripe key; a delivery can carry `livemode`.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 34).
 */
import express from 'express';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { commerceWebhooksRouter } from '../../src/routes/commerce-webhooks.js';
import { stripeSendsReport } from './fake-stripe.js';

const SECRET = 'whsec_unit_webhook';
let n = 0;

export async function stripeWebhook(storage: Storage, config: AimeatConfig, seller: string) {
  const at = new Date().toISOString();
  const had = await storage.getMemory(`${seller}@${config.nodeId}`, 'commerce.psp');
  await storage.setMemory({
    key: 'commerce.psp', ownerGaii: `${seller}@${config.nodeId}`, value: { ...(had?.value as object | undefined), webhookSecret: SECRET }, visibility: 'private', tags: ['commerce'], ttlHours: null,
    version: (had?.version ?? 0) + 1, createdAt: at, updatedAt: at,
  });
  const app = express();
  app.use(express.raw({ type: '*/*' }));
  app.use(commerceWebhooksRouter(config, storage, new Map()));
  const server = await new Promise<Server>(r => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
  const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/commerce/webhooks/stripe/${seller}`;

  /**
   * One signed delivery. Answers the status and the answer's data. `livemode` is left out unless given;
   * `created` is when the event happened, for one that is delivered later (seconds, now by default).
   */
  async function sign(type: string, object: Record<string, unknown>, id = `evt_unit_${++n}`, livemode?: boolean, created?: number): Promise<{ status: number; data: Record<string, any> }> {
    const t = Math.floor(Date.now() / 1000);
    const body = JSON.stringify({ id, type, created: created ?? t, ...(livemode === undefined ? {} : { livemode }), data: { object } });
    const v1 = createHmac('sha256', SECRET).update(`${t}.${body}`).digest('hex');
    const res = await fetch(url, { method: 'POST', body, headers: { 'stripe-signature': `t=${t},v1=${v1}`, 'content-type': 'application/json' } });
    const answer = await res.json() as { data?: Record<string, any>; error?: Record<string, any> };
    return { status: res.status, data: answer.data ?? answer.error ?? {} };
  }
  /** `sign`, for a report Stripe itself sends: what it says is in the books of the seller's own account first. */
  const deliver: typeof sign = async (type, object, id = `evt_unit_${++n}`, livemode, created) => {
    const psp = (await storage.getMemory(`${seller}@${config.nodeId}`, 'commerce.psp'))?.value as { secretKey?: unknown } | undefined;
    if (psp?.secretKey) stripeSendsReport(type, object, id);
    return sign(type, object, id, livemode, created);
  };
  return { deliver, sign, close: () => new Promise<void>(r => { server.close(() => r()); }) };
}
