/**
 * @file test/unit/finance-invoice-once.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 44, one invoice through its life: a paid invoice stays paid
 *   whatever answers late, a number, an income and an e-invoice go once (F-5d6cd05e3c, F-226c341a0b,
 *   F-b652131d98), an approval sends what was shown (F-4a7cf9aab4), a credit note takes no more off its
 *   invoice than is left (F-2d347a3473), a voucher is reversed once and its VAT parts are its amount
 *   (F-cee4e6a716, F-ebcc76c4c1).
 *
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set (owners carry a run tag). Only
 *   the e-invoice operator is faked: its answer is the thing under test.
 * @usage cd aimeat && pnpm exec vitest run test/unit/finance-invoice-once.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { applyOverdue, createCreditNote, createDraft, deleteDraft, markPaid, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { deliverInvoice, listInvoicePage, sendInvoice } from '../../src/services/finance/invoice-requests.js';
import { renderInvoicePdf } from '../../src/services/finance/invoice-pdf.js';
import { extractFileText } from '../../src/services/file-text/index.js';
import { refreshDeliveryStatus } from '../../src/services/finance/finvoice-operator.js';
import { attachEvidence, bookVoucher, reverseVoucher } from '../../src/services/finance/vouchers.js';
import { writeFinanceSettings } from '../../src/services/finance/finance-settings.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';

/** What the e-invoice operator answers a request. A test changes it. */
const operator = vi.hoisted(() => ({
  submitted: [] as string[],
  answer: async (_url: string): Promise<Response> => new Response('{}'),
}));
vi.mock('../../src/utils/url-validator.js', async (original) => ({
  ...await original<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: async (url: string, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') operator.submitted.push(String(init.body));
    return operator.answer(url);
  },
}));

requirePostgresWhenAsked('finance-invoice-once');

const NODE = 'unit-invoice-001';
type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; statusCode?: number }) => ({ code: e.code, status: e.statusCode }));
const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status });
const today = (): string => new Date().toISOString().slice(0, 10);

describe.each(names)('%s: one invoice', provider => {
  let storage: TestStorage;
  let owner: string;
  let config: AimeatConfig;
  beforeEach(() => {
    resetVatSeedCache();
    storage = providers.get(provider)!;
    owner = `alice${randomUUID().slice(0, 8)}@${NODE}`;
    config = {
      nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false,
      finvoiceOperator: 'rest', finvoiceOperatorUrl: 'https://operator.example', finvoiceOperatorApiKey: 'unit-key',
    } as unknown as AimeatConfig;
    operator.submitted.length = 0;
    let n = 0;
    operator.answer = async (url) => (url.endsWith('/invoices') ? json({ id: `msg-${++n}` }) : json({ status: 'pending' }));
  });

  const seller = { name: 'Alice Remontti', businessId: '3323553-5', vatId: 'FI33235535', iban: 'FI2112345600000785', bic: 'NDEAFIHH', country: 'FI' };
  const buyer = { name: 'Bob Oy', businessId: '1234567-8', einvoiceAddress: '003712345678', einvoiceOperator: 'E204503', country: 'FI' };
  const line = (minor: number, quantityMilli = 1000) => ({ description: 'Asennustyö', quantityMilli, unit: 'h', unitPriceMinor: minor, vatCodeId: 'fi-std-2550' });
  const draft = (minor = 10_000) => createDraft(storage, owner, { seller, buyer, lines: [line(minor)] });
  const sent = async (minor = 10_000, how: 'manual' | 'finvoice' = 'manual') => send(storage, owner, (await draft(minor)).id, how);
  const now = async (id: string): Promise<InvoiceRecord> => (await storage.getInvoice(id))!;
  const income = async (): Promise<number[]> => (await storage.listVouchers({ ownerGhii: owner, direction: 'income' })).map((v) => v.amountMinor);
  const deps = () => ({ config, storage });
  const inPerson = () => ({ inPerson: true, principal: owner });
  const agent = () => ({ inPerson: false, principal: `claude#${owner}` });

  describe('the state is changed from the state that was read', () => {
    it('ATTACK: a payment recorded while the operator answers a status question stays', async () => {
      const inv = await sent(10_000, 'finvoice');
      await deliverInvoice(deps(), owner, inv.id);
      operator.answer = async () => { await markPaid(storage, owner, inv.id); return json({ status: 'delivered' }); };
      await refreshDeliveryStatus(config, storage, await now(inv.id));
      expect(await now(inv.id)).toMatchObject({ status: 'paid', deliveryStatus: 'delivered' });
      expect(await income()).toEqual([12_550]);
    });

    it('ATTACK: a payment recorded while the operator takes the invoice stays', async () => {
      const inv = await sent(10_000, 'finvoice');
      operator.answer = async () => { await markPaid(storage, owner, inv.id); return json({ id: 'msg-late' }); };
      await deliverInvoice(deps(), owner, inv.id);
      expect(await now(inv.id)).toMatchObject({ status: 'paid', operatorMessageId: 'msg-late' });
    });

    it('ATTACK: a page that read the invoice before its payment does not make it overdue', async () => {
      const inv = await sent();
      const read = { ...(await now(inv.id)), dueDate: '2026-01-01' };
      await markPaid(storage, owner, inv.id);
      expect((await applyOverdue(storage, read)).status).toBe('paid');
      expect((await now(inv.id)).status).toBe('paid');
    });

    it('ATTACK: an edit that read the draft before its send does not change the sent invoice', async () => {
      const inv = await draft();
      const results = await Promise.all([
        refusal(send(storage, owner, inv.id, 'manual')),
        refusal(updateDraft(storage, owner, inv.id, { seller, buyer, lines: [line(99_000)] })),
      ]);
      const after = await now(inv.id);
      expect(after.status).toBe('sent');
      // Either the edit came first and the send computed it, or it was refused. Never a sent invoice with a sum of its own.
      expect(after.totalGrossMinor).toBe(results[1] ? 12_550 : 124_245);
      expect(after.vatBreakdown.reduce((s, v) => s + v.netMinor + v.vatMinor, 0)).toBe(after.totalGrossMinor);
      expect(await refusal(updateDraft(storage, owner, inv.id, { seller, buyer, lines: [line(1)] }))).toEqual({ code: 'NOT_DRAFT', status: 409 });
      expect(await refusal(deleteDraft(storage, owner, inv.id))).toEqual({ code: 'NOT_DRAFT', status: 409 });
    });
  });

  describe('a number, an income and an e-invoice go once', () => {
    it('ATTACK: two sends of one draft give one number, and the next invoice has the next one', async () => {
      const inv = await draft();
      const both = await Promise.all([refusal(send(storage, owner, inv.id, 'manual')), refusal(send(storage, owner, inv.id, 'manual'))]);
      expect(both.filter((r) => r === null)).toHaveLength(1);
      expect(both.find((r) => r !== null)).toEqual({ code: 'NOT_DRAFT', status: 409 });
      const year = today().slice(0, 4);
      expect((await now(inv.id)).invoiceNumber).toBe(`${year}-1`);
      expect((await sent()).invoiceNumber).toBe(`${year}-2`);
    });

    it('ATTACK: two payments of one invoice at the same moment are one income', async () => {
      const inv = await sent();
      await Promise.all([markPaid(storage, owner, inv.id), markPaid(storage, owner, inv.id, { externalRef: 'evt_1' })]);
      expect(await income()).toEqual([12_550]);
    });

    it('ATTACK: two deliveries of one e-invoice reach the operator once', async () => {
      const inv = await sent(10_000, 'finvoice');
      const both = await Promise.all([refusal(deliverInvoice(deps(), owner, inv.id)), refusal(deliverInvoice(deps(), owner, inv.id))]);
      expect(operator.submitted).toHaveLength(1);
      expect(both.filter((r) => r === null)).toHaveLength(1);
      expect(await refusal(deliverInvoice(deps(), owner, inv.id))).toEqual({ code: 'ALREADY_SUBMITTED', status: 409 });
      expect(operator.submitted).toHaveLength(1);
    });

    it('ATTACK: an operator that did not answer may have the invoice, so it goes again only when asked for by name', async () => {
      const inv = await draft();
      operator.answer = async () => { throw new Error('socket hang up'); };
      expect(await refusal(sendInvoice(deps(), owner, inv.id, { delivery_method: 'finvoice' }, inPerson()))).toMatchObject({ status: 502 });
      operator.answer = async () => json({ id: 'msg-2' });
      expect(await refusal(deliverInvoice(deps(), owner, inv.id))).toEqual({ code: 'DELIVERY_UNKNOWN', status: 409 });
      expect(operator.submitted).toHaveLength(1);
      await deliverInvoice(deps(), owner, inv.id, { again: true });
      expect(operator.submitted).toHaveLength(2);
      expect((await now(inv.id)).operatorMessageId).toBe('msg-2');
    });

    it('USE KEPT: an invoice the operator refused goes again without a word more', async () => {
      const inv = await sent(10_000, 'finvoice');
      operator.answer = async () => json({ error: 'no such address' }, 422);
      expect(await refusal(deliverInvoice(deps(), owner, inv.id))).toEqual({ code: 'OPERATOR_REJECTED', status: 422 });
      operator.answer = async () => json({ id: 'msg-ok' });
      expect((await deliverInvoice(deps(), owner, inv.id)).invoice.operatorMessageId).toBe('msg-ok');
    });

    it('USE KEPT: draft, change, send, pay, and a second "paid" changes nothing', async () => {
      const inv = await draft();
      await updateDraft(storage, owner, inv.id, { seller, buyer, lines: [line(20_000)] });
      await send(storage, owner, inv.id, 'manual');
      const paid = await markPaid(storage, owner, inv.id);
      expect(paid).toMatchObject({ status: 'paid', totalGrossMinor: 25_100 });
      expect((await markPaid(storage, owner, inv.id)).paidAt).toBe(paid.paidAt);
      expect(await income()).toEqual([25_100]);
    });
  });

  describe('an approval sends what the owner saw', () => {
    const waitingFor = async (id: string) => {
      const page = await listInvoicePage(storage, owner, { view: 'summary' });
      return (page.invoices as Array<{ id: string; contentHash?: string; sendRequest?: { changed?: string[] } }>).find((i) => i.id === id)!;
    };

    it('ATTACK: the agent changes the bank account and the sum after it asked, and the approval does not send it', async () => {
      await writeFinanceSettings(storage, owner, { sendWaitsForOwner: true });
      const inv = await draft();
      const asked = await sendInvoice(deps(), owner, inv.id, { delivery_method: 'manual' }, agent());
      expect(asked.waiting_for_owner).toBeTruthy();
      const seen = (await waitingFor(inv.id)).contentHash;
      await updateDraft(storage, owner, inv.id, { seller: { ...seller, iban: 'FI5542345670000081' }, buyer, lines: [line(90_000)] });

      // With the hash of what was on the screen, and without one: neither sends the changed draft.
      expect(await refusal(sendInvoice(deps(), owner, inv.id, { delivery_method: 'manual', content_hash: seen }, inPerson()))).toEqual({ code: 'INVOICE_CHANGED', status: 409 });
      const plain = await sendInvoice(deps(), owner, inv.id, { delivery_method: 'manual' }, inPerson()).catch((e: Error) => e);
      expect(plain).toMatchObject({ code: 'INVOICE_CHANGED', statusCode: 409 });
      expect((plain as Error).message).toMatch(/the bank account, the lines/);
      expect((plain as Error).message).toMatch(/The sum was 125,50 € and is now 1129,50 €/);
      expect(await now(inv.id)).toMatchObject({ status: 'draft', invoiceNumber: null });

      const changed = await waitingFor(inv.id);
      expect(changed.sendRequest?.changed).toEqual(['bank', 'lines']);
      // Looked at as it is now, it goes out.
      await sendInvoice(deps(), owner, inv.id, { delivery_method: 'manual', content_hash: changed.contentHash }, inPerson());
      expect(await now(inv.id)).toMatchObject({ status: 'sent', totalGrossMinor: 112_950 });
      expect((await waitingFor(inv.id)).sendRequest).toBeUndefined();
    });

    it('USE KEPT: an unchanged draft is approved without a hash, and an agent of an owner who does not wait sends at once', async () => {
      await writeFinanceSettings(storage, owner, { sendWaitsForOwner: true });
      const inv = await draft();
      await sendInvoice(deps(), owner, inv.id, { delivery_method: 'manual' }, agent());
      expect((await waitingFor(inv.id)).sendRequest?.changed).toEqual([]);
      expect((await sendInvoice(deps(), owner, inv.id, { delivery_method: 'manual' }, inPerson())).invoice.status).toBe('sent');
      await writeFinanceSettings(storage, owner, { sendWaitsForOwner: false });
      expect((await sendInvoice(deps(), owner, (await draft()).id, { delivery_method: 'manual' }, agent())).invoice.status).toBe('sent');
    });
  });

  describe('a credit note takes no more off its invoice than is left', () => {
    const part = async (originalId: string, minor: number): Promise<InvoiceRecord> => {
      const note = await createCreditNote(storage, owner, originalId);
      return updateDraft(storage, owner, note.id, { seller, buyer, lines: [line(minor)] });
    };

    it('ATTACK: a note changed to more than the invoice is refused, and so are two whole notes', async () => {
      const inv = await sent();
      const big = await part(inv.id, 50_000);
      expect(await refusal(send(storage, owner, big.id, 'manual'))).toEqual({ code: 'CREDIT_TOO_LARGE', status: 409 });
      expect((await now(big.id)).status).toBe('draft');

      const [a, b] = [await createCreditNote(storage, owner, inv.id), await createCreditNote(storage, owner, inv.id)];
      const both = await Promise.all([refusal(send(storage, owner, a.id, 'manual')), refusal(send(storage, owner, b.id, 'manual'))]);
      expect(both.filter((r) => r === null)).toHaveLength(1);
      expect(both.find((r) => r !== null)).toEqual({ code: 'CREDIT_TOO_LARGE', status: 409 });
      expect((await now(inv.id)).status).toBe('credited');
    });

    it('ATTACK: after a note of a part the buyer owes the rest, and the rest is what is booked', async () => {
      const inv = await sent();
      await send(storage, owner, (await part(inv.id, 4_000)).id, 'manual');
      expect((await now(inv.id)).status).toBe('sent');
      await markPaid(storage, owner, inv.id);
      const [voucher] = await storage.listVouchers({ ownerGhii: owner, direction: 'income' });
      expect(voucher).toMatchObject({ amountMinor: 7_530 });
      expect(voucher.vatBreakdown).toEqual([{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 6_000, vatMinor: 1_530 }]);
    });

    it('ATTACK: a credit note never turns overdue, and the note of an unpaid invoice books no expense', async () => {
      const inv = await sent();
      const note = await send(storage, owner, (await createCreditNote(storage, owner, inv.id)).id, 'manual');
      expect((await applyOverdue(storage, { ...note, dueDate: '2026-01-01' })).status).toBe('sent');
      expect(await refusal(markPaid(storage, owner, note.id))).toEqual({ code: 'NOT_PAYABLE', status: 409 });
      expect(await storage.listVouchers({ ownerGhii: owner })).toHaveLength(0);
    });

    it('USE KEPT: a paid invoice is credited in full, and the money that went back is an expense', async () => {
      const inv = await sent();
      await markPaid(storage, owner, inv.id);
      const note = await send(storage, owner, (await createCreditNote(storage, owner, inv.id)).id, 'manual');
      expect((await now(inv.id)).status).toBe('credited');
      await markPaid(storage, owner, note.id);
      expect((await storage.listVouchers({ ownerGhii: owner, direction: 'expense' })).map((v) => v.amountMinor)).toEqual([12_550]);
    });
  });

  describe('the PDF', () => {
    const textOf = async (pdf: Promise<Buffer>) => (await extractFileText(await pdf, 'application/pdf', 'lasku.pdf'))!.text;

    it('USE KEPT: a draft and a credit note\'s draft are looked at before the send, marked as drafts', async () => {
      const text = await textOf(renderInvoicePdf(await draft(), { draft: true }));
      expect(text).toContain('LUONNOS');
      expect(text).toContain('Asennustyö');
      expect(text).not.toMatch(/IBAN|Maksettava|NaN|undefined|null/);
      const inv = await sent();
      const note = await textOf(renderInvoicePdf(await createCreditNote(storage, owner, inv.id), { draft: true, originalInvoiceNumber: inv.invoiceNumber }));
      expect(note).toContain('LUONNOS');
      expect(note).toContain(inv.invoiceNumber!);
    });

    it('a draft is not rendered for a caller that does not ask for a draft, and a sent invoice is never marked as one', async () => {
      const d = await draft();
      expect(() => renderInvoicePdf(d)).toThrow(/sent invoice/);
      const text = await textOf(renderInvoicePdf(await send(storage, owner, d.id, 'manual'), { draft: true }));
      expect(text).toContain('Viitenumero');
      expect(text).not.toContain('LUONNOS');
    });
  });

  describe('vouchers', () => {
    const receipt = (of: Record<string, unknown> = {}) => bookVoucher(storage, owner, {
      date: today(), description: 'Toimistotarvikkeet', direction: 'expense', source: 'receipt', amountMinor: 12_550,
      vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10_000, vatMinor: 2_550 }], ...of,
    });

    it('ATTACK: a voucher is reversed once, also when two ask at the same moment', async () => {
      const v = await receipt();
      const both = await Promise.all([refusal(reverseVoucher(storage, owner, v.id, 'twice')), refusal(reverseVoucher(storage, owner, v.id, 'twice'))]);
      expect(both.filter((r) => r === null)).toHaveLength(1);
      expect(both.find((r) => r !== null)).toEqual({ code: 'ALREADY_REVERSED', status: 409 });
      expect(await storage.listVouchers({ ownerGhii: owner })).toHaveLength(2);
    });

    it.each([
      ['a VAT part larger than the amount', { vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10_000, vatMinor: 990_000 }] }, 'INVALID_VAT_BREAKDOWN'],
      ['parts that are not the amount', { vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 5_000, vatMinor: 1_275 }] }, 'INVALID_VAT_BREAKDOWN'],
      ['a rate that is not the code\'s', { vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 1000, netMinor: 11_409, vatMinor: 1_141 }] }, 'INVALID_VAT_BREAKDOWN'],
      ['a code of nobody', { vatBreakdown: [{ vatCodeId: 'fi-own-9900', vatRateBp: 9900, netMinor: 6_307, vatMinor: 6_243 }] }, 'VAT_CODE_UNKNOWN'],
      ['a day that does not exist', { date: '2026-02-30' }, 'INVALID_DATE'],
    ])('ATTACK: %s is refused', async (_what, of, code) => {
      expect((await refusal(receipt(of)))?.code).toBe(code);
      expect(await storage.listVouchers({ ownerGhii: owner })).toHaveLength(0);
    });

    it('USE KEPT: a receipt, VAT deducted in part, two rates, no VAT at all, and evidence added by two at once', async () => {
      const v = await receipt();
      await receipt({ vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 11_275, vatMinor: 1_275 }] });
      await receipt({ vatBreakdown: undefined });
      await Promise.all([attachEvidence(storage, owner, v.id, ['receipt-1.jpg']), attachEvidence(storage, owner, v.id, ['receipt-2.jpg'])]);
      expect([...(await storage.getVoucher(v.id))!.attachments].sort()).toEqual(['receipt-1.jpg', 'receipt-2.jpg']);
      const back = await reverseVoucher(storage, owner, v.id, 'wrong month');
      expect(back).toMatchObject({ direction: 'income', amountMinor: 12_550, reversesVoucherId: v.id });
    });
  });
});
