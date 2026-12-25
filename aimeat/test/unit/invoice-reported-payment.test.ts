/**
 * @file test/unit/invoice-reported-payment.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment Stripe reports for an invoice, on the real webhook route and a real storage: the
 *   invoice is paid on the day of the payment and not of the delivery (security review portion 44, C7), and
 *   a payment of an invoice the seller had marked paid is linked or booked as a second one, with a notice
 *   to the seller (C10). The sum and the currency are in sale-income-once.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/invoice-reported-payment.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-25 — The booked day is asked in Finnish time, as the books of a seller in Finland
 *     are kept: with the UTC day two cases were red every night between 22:00 and 24:00 UTC. A case with
 *     the clock at 22:30 UTC holds the rule at every hour.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { dayInZone } from '../../src/services/display-prefs.js';
import { createCreditNote, createDraft, markPaid, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { noticesOf } from '../helpers/checkout-fixture.js';
import { stripeWebhook } from '../helpers/stripe-webhook.js';

const NODE = 'unit-reported-001';
const ALICE = `alice@${NODE}`;
const DAY = 86_400_000;
let storage: Storage;
let config: AimeatConfig;
let hook: Awaited<ReturnType<typeof stripeWebhook>>;

beforeEach(async () => {
  resetVatSeedCache();
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
  hook = await stripeWebhook(storage, config, 'alice');
});
afterEach(async () => { vi.useRealTimers(); await hook.close(); });

async function invoice(): Promise<InvoiceRecord> {
  const draft = await createDraft(storage, ALICE, {
    seller: { name: 'Alice Oy', country: 'FI', iban: 'FI2112345600000785' }, buyer: { name: 'Bob Oy', country: 'FI' },
    lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10_000, vatCodeId: 'fi-std-2550' }],
  });
  return send(storage, ALICE, draft.id, 'manual');
}
/** Stripe reports a payment of the invoice. `daysAgo`: the payment happened then and is delivered now. */
async function reported(inv: InvoiceRecord, pi: string, o: { minor?: number; daysAgo?: number; event?: string } = {}): Promise<string> {
  const r = await hook.deliver('payment_intent.succeeded', { id: pi, amount_received: o.minor ?? inv.totalGrossMinor, currency: 'eur', metadata: { aimeat_reference: inv.referenceNumber } },
    o.event, undefined, o.daysAgo === undefined ? undefined : Math.floor((Date.now() - o.daysAgo * DAY) / 1000));
  expect(r.status, JSON.stringify(r.data)).toBe(200);
  return r.data.action as string;
}
const income = async () => (await storage.listVouchers({ ownerGhii: ALICE })).filter((v) => v.direction === 'income').map((v) => [v.amountMinor, v.trackingCode, v.date]);
const dayBefore = (n: number): string => new Date(Date.now() - n * DAY).toISOString().slice(0, 10);
/** The day the books give it: the seller is in Finland and has set no time zone (business-day.ts). */
const bookedDay = (n: number): string => dayInZone(new Date(Date.now() - n * DAY), 'Europe/Helsinki');

describe('a payment Stripe reports for an invoice', () => {
  it('ATTACK: a payment delivered three days later is booked on its own day', async () => {
    const inv = await invoice();
    expect(await reported(inv, 'pi_1', { daysAgo: 3 })).toBe('invoice_paid');
    expect((await storage.getInvoice(inv.id))?.paidAt?.slice(0, 10)).toBe(dayBefore(3));
    expect(await income()).toEqual([[inv.totalGrossMinor, 'pi_1', bookedDay(3)]]);
  });

  it('a payment after midnight in Finland is booked on the Finnish day, while UTC is on the day before', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-24T22:30:00.000Z') });
    const inv = await invoice();
    expect(await reported(inv, 'pi_late')).toBe('invoice_paid');
    expect((await storage.getInvoice(inv.id))?.paidAt).toMatch(/^2026-12-24T22:30/);
    expect(await income()).toEqual([[inv.totalGrossMinor, 'pi_late', '2026-12-25']]);
  });

  it('ATTACK: the payment of an invoice the seller marked paid is one income, and the seller is told', async () => {
    const inv = await invoice();
    await markPaid(storage, ALICE, inv.id, {});
    expect(await reported(inv, 'pi_2')).toBe('invoice_payment_linked');
    expect(await income()).toHaveLength(1);
    expect((await storage.getInvoice(inv.id))?.paidTrackingCode).toBe('pi_2');
    expect(await noticesOf(storage, ALICE)).toEqual(['invoice_payment_linked']);
    // The same payment in another delivery changes nothing and tells nothing.
    await reported(inv, 'pi_2');
    expect(await income()).toHaveLength(1);
    expect(await noticesOf(storage, ALICE)).toEqual(['invoice_payment_linked']);
  });

  it('ATTACK: a second payment of a paid invoice is income of its own, and the seller is told', async () => {
    const inv = await invoice();
    expect(await reported(inv, 'pi_3')).toBe('invoice_paid');
    expect(await reported(inv, 'pi_4')).toBe('charge_booked');
    expect((await income()).map((v) => v[1]).sort()).toEqual(['pi_3', 'pi_4']);
    expect(await noticesOf(storage, ALICE)).toEqual(['invoice_paid_twice']);
  });

  it('two deliveries of one payment at the same moment pay the invoice once', async () => {
    const inv = await invoice();
    await Promise.all([reported(inv, 'pi_5', { event: 'evt_a' }), reported(inv, 'pi_5', { event: 'evt_b' })]);
    expect(await income()).toEqual([[inv.totalGrossMinor, 'pi_5', bookedDay(0)]]);
    expect((await storage.getInvoice(inv.id))?.status).toBe('paid');
  });

  it('ATTACK: an invoice credited in part is paid by what is left of it', async () => {
    const inv = await invoice();
    const note = await createCreditNote(storage, ALICE, inv.id);
    await updateDraft(storage, ALICE, note.id, { seller: note.seller, buyer: note.buyer, lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 4_000, vatCodeId: 'fi-std-2550' }] });
    await send(storage, ALICE, note.id, 'manual');
    expect(await reported(inv, 'pi_6', { minor: inv.totalGrossMinor - 5_020 })).toBe('invoice_paid');
    expect((await storage.getInvoice(inv.id))?.status).toBe('paid');
    const all = await storage.listVouchers({ ownerGhii: ALICE });
    expect(all.reduce((s, v) => s + (v.direction === 'income' ? v.amountMinor : -v.amountMinor), 0)).toBe(inv.totalGrossMinor - 5_020);
  });

  it('USE KEPT: the seller marks an invoice paid by hand on the day they name', async () => {
    const inv = await invoice();
    await markPaid(storage, ALICE, inv.id, { paidAt: `${dayBefore(2)}T10:00:00.000Z` });
    expect(await income()).toEqual([[inv.totalGrossMinor, null, dayBefore(2)]]);
    expect(await noticesOf(storage, ALICE)).toEqual([]);
  });
});
