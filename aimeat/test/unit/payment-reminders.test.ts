/**
 * @file test/unit/payment-reminders.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43, the payment reminders: every owner is served whatever the
 *   others have (F-d0a81bc7a9); three reminders stay three with more invoices than one read takes
 *   (F-b8e099781f); one approval mails one reminder (F-b5094a8d4d) and can name the text it approves
 *   (F-43cc347b92); a mail that did not go out is tried again on another day and told (F-eb6f0abc04); the
 *   day's mail limit holds under many sends at once, and a delivery status never writes over a payment.
 *
 *   Runs on SQLite in memory, and on PostgreSQL too when DATABASE_URL is set (owners carry a run tag). Only
 *   the mail transport is faked: its answer is the thing under test.
 * @usage cd aimeat && pnpm exec vitest run test/unit/payment-reminders.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-26 — The ten sends at once are compared as one list, so a red run names each refusal.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { runPaymentReminderJob } from '../../src/services/payment-reminders/job.js';
import {
  dismissReminder, ensureReminders, listReminders, sendReminder, writeReminderSettings, writeReminderText, type Reminder,
} from '../../src/services/payment-reminders/reminders.js';
import { ensureContact, sendOutbound } from '../../src/services/outbound/outbound-service.js';

requirePostgresWhenAsked('payment-reminders');

const NODE = 'unit-remind-001';
type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe.each(names)('%s: payment reminders', provider => {
  let storage: TestStorage;
  let owner: string;
  let config: AimeatConfig;
  let mails: Array<{ to: string; subject: string; text: string }>;
  /** What the mail server answers; a test changes it. */
  let accepts: (to: string) => boolean | Promise<boolean>;

  beforeEach(async () => {
    storage = providers.get(provider)!;
    const name = `alice${randomUUID().slice(0, 8)}`;
    owner = `${name}@${NODE}`;
    // A mail is sent for an account that exists (services/outbound/sender-account.ts).
    await storage.createOwner({ name, displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    config = { nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: 50, connectionsEnabled: false } as unknown as AimeatConfig;
    mails = [];
    accepts = () => true;
    setActiveEmailService({
      enabled: true,
      sendWithAttachments: async (to: string, subject: string, _html: string, text: string) => {
        await new Promise(r => setTimeout(r, 20));
        if (!await accepts(to)) return false;
        mails.push({ to, subject, text });
        return true;
      },
    } as unknown as EmailService);
  });

  let seq = 0;
  /** An unpaid invoice whose due date passed `late` days ago. */
  const invoice = async (late: number, of: Partial<InvoiceRecord> = {}): Promise<string> => {
    const now = new Date().toISOString();
    const n = ++seq;
    const row: InvoiceRecord = {
      id: randomUUID(), ownerGhii: owner, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent',
      numberSeq: n, invoiceNumber: `2026-${n}`,
      seller: { name: 'Alice Remontti', iban: 'FI2112345600000785', country: 'FI' },
      buyer: { name: 'Bob', email: `bob${n}@example.test` },
      lines: [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550, grossMinor: 12550 }],
      currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550,
      vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550 }],
      referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: dayAgo(late + 14), dueDate: dayAgo(late),
      deliveryMethod: 'manual', sentAt: now, deliveryStatus: 'pending', operatorMessageId: null, finvoiceXmlKey: null,
      paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: now, updatedAt: now,
      ...of,
    };
    await storage.createInvoice(row);
    return row.id;
  };
  const deps = () => ({ config, storage });
  const book = async (of = owner): Promise<Record<string, Reminder>> =>
    ((await storage.getMemory(of, 'finance.reminders'))?.value as { byInvoice: Record<string, Reminder> } | undefined)?.byInvoice ?? {};
  /** Put one entry into the record as it stood earlier. */
  const plant = async (id: string, change: Record<string, unknown>): Promise<void> => {
    const now = new Date().toISOString();
    const rec = await storage.getMemory(owner, 'finance.reminders');
    const byInvoice = await book();
    const base = byInvoice[id] ?? { invoiceId: id, state: 'proposed', round: 1, subject: 'Maksumuistutus', message: 'Laskusi on maksamatta.', writtenBy: 'template', proposedAt: now, closedAt: null, sentBy: null };
    await storage.setMemory({
      key: 'finance.reminders', ownerGaii: owner, value: { byInvoice: { ...byInvoice, [id]: { ...base, ...change } } },
      visibility: 'private', tags: ['finance'], ttlHours: null, version: (rec?.version ?? 0) + 1, createdAt: rec?.createdAt ?? now, updatedAt: now,
    });
  };
  const told = async (type: string): Promise<Array<{ title: string; body: string }>> =>
    (await storage.listMemory(owner, { prefix: 'notif.' })).map(r => r.value as { type: string; title: string; body: string }).filter(n => n.type === type);
  const inPerson = (extra: { textHash?: string } = {}) => ({ inPerson: true, principal: owner, ...extra });
  const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; statusCode?: number }) => ({ code: e.code, status: e.statusCode }));

  // At the size the old read stopped at; one backend is enough, the paged read is measured on both below.
  it.runIf(provider === 'sqlite')('one owner with 5001 old invoices does not take the turn of the others', async () => {
    const heavy = owner;
    for (let i = 0; i < 5001; i++) await invoice(400);
    owner = `bob${randomUUID().slice(0, 8)}@${NODE}`;
    const small = await invoice(10);
    await runPaymentReminderJob(storage, config);
    expect((await book())[small]).toMatchObject({ state: 'proposed', round: 1 });
    expect(await told('finance_reminder_proposed')).toHaveLength(1);
    expect(Object.keys(await book(heavy))).toHaveLength(5001);
  }, 120_000);

  it('three reminders stay three when the owner has more unpaid invoices than one read takes', async () => {
    const oldest = await invoice(300);
    for (let i = 0; i < 1050; i++) await invoice(60);
    await plant(oldest, { state: 'sent', round: 3, closedAt: `${dayAgo(100)}T08:00:00.000Z`, sentBy: 'owner' });
    await ensureReminders(deps(), owner);
    const all = await book();
    expect(all[oldest]).toMatchObject({ state: 'sent', round: 3 });
    expect(Object.keys(all)).toHaveLength(1051);
    const list = await listReminders(deps(), owner);
    expect(list.total).toBe(1051);
    expect(list.reminders).toHaveLength(1000);
    expect(list.reminders[0]!.invoice.id).toBe(oldest);

    // The entry goes when its own invoice is read as paid.
    await storage.setInvoiceStatus(oldest, 'paid', { paidAt: new Date().toISOString() });
    await ensureReminders(deps(), owner);
    expect((await book())[oldest]).toBeUndefined();
  }, 120_000);

  it('two approvals at once mail one reminder, and nobody changes a text whose mail is on its way', async () => {
    const id = await invoice(10);
    await ensureReminders(deps(), owner);
    // The buyer is in the address book already, so only the send itself is under test.
    await ensureContact(storage, owner, { name: 'Bob', email: (await storage.getInvoice(id))!.buyer.email! });
    let during: unknown[] = [];
    accepts = async () => {
      during = [
        await refusal(writeReminderText(deps(), owner, id, { message: 'Another text for the customer.' }, 'owner')),
        await refusal(dismissReminder(deps(), owner, id)),
      ];
      return true;
    };
    const two = await Promise.allSettled([sendReminder(deps(), owner, id, inPerson()), sendReminder(deps(), owner, id, inPerson())]);
    expect(two.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((two.find(r => r.status === 'rejected') as PromiseRejectedResult).reason).toMatchObject({ code: 'REMINDER_BEING_SENT', statusCode: 409 });
    expect(during).toEqual([{ code: 'REMINDER_BEING_SENT', status: 409 }, { code: 'REMINDER_BEING_SENT', status: 409 }]);
    expect(mails).toHaveLength(1);
    expect((await book())[id]).toMatchObject({ state: 'sent', round: 1, sentBy: 'owner', message: expect.stringContaining('eräpäivä') });
    expect(await refusal(sendReminder(deps(), owner, id, inPerson()))).toEqual({ code: 'NO_REMINDER', status: 409 });
    expect(mails).toHaveLength(1);
  });

  it('an approval that names the text is refused when the text changed, and sends the text it names', async () => {
    const id = await invoice(10);
    const shown = (await listReminders(deps(), owner)).reminders[0]!.reminder!;
    expect(shown.textHash).toMatch(/^[0-9a-f]{64}$/);
    const rewritten = await writeReminderText(deps(), owner, id, { message: 'Pay to account FI00 9999 instead.' }, `helper#${owner}`);
    expect(await refusal(sendReminder(deps(), owner, id, inPerson({ textHash: shown.textHash })))).toEqual({ code: 'REMINDER_CHANGED', status: 409 });
    expect(mails).toHaveLength(0);
    expect((await book())[id]).toMatchObject({ state: 'proposed' });
    const sent = await sendReminder(deps(), owner, id, inPerson({ textHash: rewritten.textHash }));
    expect(sent.sent).toBe(true);
    expect(mails.map(m => m.text.includes('FI00 9999'))).toEqual([true]);
  });

  it('a mail of the node\'s own that did not go out is told once and tried again on another day', async () => {
    const id = await invoice(10);
    await writeReminderSettings(storage, owner, { autoSend: true });
    let tries = 0;
    accepts = () => { tries++; return false; };
    expect(await ensureReminders(deps(), owner)).toMatchObject({ sent: [], proposed: [id] });
    expect(tries).toBe(1);
    const notices = await told('finance_reminder_failed');
    expect(notices).toHaveLength(1);
    expect(notices[0]!.title).toContain((await storage.getInvoice(id))!.invoiceNumber!);
    expect((await listReminders(deps(), owner)).reminders[0]!.reminder).toMatchObject({ state: 'proposed', sending: false, failed: { code: 'SEND_FAILED' } });
    expect(tries).toBe(1);

    // The next day: the mail server answers again.
    accepts = () => true;
    const entry = (await book())[id]!;
    await plant(id, { failed: { ...(entry as unknown as { failed: object }).failed, at: `${dayAgo(1)}T08:00:00.000Z` } });
    expect((await runPaymentReminderJob(storage, config)).sent).toBeGreaterThanOrEqual(1);
    expect(mails).toHaveLength(1);
    expect((await book())[id]).toMatchObject({ state: 'sent', sentBy: 'auto' });
    expect(await told('finance_reminder_failed')).toHaveLength(1);
    await ensureReminders(deps(), owner);
    expect(mails).toHaveLength(1);
  });

  it('a proposal that never left before this version is told, and the day\'s limit is no failure', async () => {
    const waiting = await invoice(20);
    await plant(waiting, {});
    await writeReminderSettings(storage, owner, { autoSend: true });
    config.outboundDailyLimit = 1;
    const first = await invoice(12);
    const second = await invoice(10);
    expect((await ensureReminders(deps(), owner)).sent).toHaveLength(1);
    expect(await told('finance_reminder_proposed')).toHaveLength(1);
    expect(await told('finance_reminder_failed')).toHaveLength(0);
    const now = await book();
    expect([now[first]!.state, now[second]!.state].sort()).toEqual(['proposed', 'sent']);
    config.outboundDailyLimit = 50;
    expect((await ensureReminders(deps(), owner)).sent).toHaveLength(1);
    const after = await book();
    expect([after[first]!.state, after[second]!.state, after[waiting]!.state]).toEqual(['sent', 'sent', 'proposed']);
    expect(await told('finance_reminder_proposed')).toHaveLength(1);
  });

  it('an interrupted send is read from the send log, and without a log row it waits for the owner', async () => {
    const lost = await invoice(20);
    const left = await invoice(10);
    await writeReminderSettings(storage, owner, { autoSend: true });
    const at = new Date(Date.now() - 20 * 60_000).toISOString();
    await plant(lost, { auto: true, told: true, sending: { id: 'a', at, by: 'auto' } });
    await plant(left, { auto: true, told: true, subject: 'Muistutus B', sending: { id: 'b', at, by: 'auto' } });
    const contact = await ensureContact(storage, owner, { name: 'Bob', email: 'bob@example.test' });
    await storage.createOutboundMessage({
      id: randomUUID(), ownerGhii: owner, organismId: null, companyId: null, sentBy: owner, contactId: contact.id, channel: 'email', kind: 'invoice',
      subject: 'Muistutus B', templateId: null, status: 'sent', error: null, invoiceId: left, createdAt: new Date(Date.now() - 19 * 60_000).toISOString(),
    });
    await ensureReminders(deps(), owner);
    const after = await book();
    expect(after[left]).toMatchObject({ state: 'sent', sentBy: 'auto' });
    expect(after[lost]).toMatchObject({ state: 'proposed', auto: false, sending: null, failed: { code: 'SEND_UNKNOWN' } });
    expect(mails).toHaveLength(0);
    expect(await told('finance_reminder_unknown')).toHaveLength(1);
    // The owner decides, and may send it.
    expect((await sendReminder(deps(), owner, lost, inPerson())).sent).toBe(true);
    expect(mails).toHaveLength(1);
  });

  it('ten sends at once stay under a day\'s limit of three, and the places come back', async () => {
    config.outboundDailyLimit = 3;
    const contact = await ensureContact(storage, owner, { name: 'Bob', email: 'bob@example.test' });
    const send = () => sendOutbound(config, storage, owner, { contactId: contact.id, kind: 'transactional', subject: 'Hei', body: 'Viesti.' });
    const all = await Promise.allSettled(Array.from({ length: 10 }, send));
    // The whole list, so a red run names what each refused send was refused for.
    expect(all.map(r => (r.status === 'fulfilled' ? 'sent' : r.reason?.code ?? String(r.reason))).sort())
      .toEqual([...Array<string>(7).fill('DAILY_LIMIT'), ...Array<string>(3).fill('sent')]);
    expect(mails).toHaveLength(3);
    // A send that failed gives its place back.
    config.outboundDailyLimit = 4;
    accepts = () => false;
    expect(await refusal(send())).toEqual({ code: 'SEND_FAILED', status: 502 });
    accepts = () => true;
    expect((await send()).status).toBe('sent');
    expect(mails).toHaveLength(4);
  });

  it('two first mails to one new address at once share one contact', async () => {
    const both = await Promise.all([1, 2].map(() => ensureContact(storage, owner, { name: 'Carol', email: 'carol@example.test' })));
    expect(both[0]!.id).toBe(both[1]!.id);
    expect((await storage.findOutboundContactByEmail(owner, 'carol@example.test'))!.id).toBe(both[0]!.id);
  });

  it('a payment that arrives while the invoice is mailed stays', async () => {
    const id = await invoice(10);
    await ensureReminders(deps(), owner);
    let mailed = false;
    let paid = false;
    accepts = () => { mailed = true; return true; };
    const pay = async () => {
      if (!mailed || paid) return;
      paid = true;
      await setStatus(id, 'paid', { paidAt: new Date().toISOString() });
    };
    // The payment is booked right after the send read the invoice, or right before it writes the delivery.
    const setStatus = storage.setInvoiceStatus.bind(storage);
    const getInvoice = storage.getInvoice.bind(storage);
    const setDelivery = storage.setInvoiceDelivery?.bind(storage);
    try {
      storage.getInvoice = async (x) => { const row = await getInvoice(x); await pay(); return row; };
      if (setDelivery) storage.setInvoiceDelivery = async (...a) => { await pay(); return setDelivery(...a); };
      await sendReminder(deps(), owner, id, inPerson());
    } finally {
      storage.getInvoice = getInvoice;
      if (setDelivery) storage.setInvoiceDelivery = setDelivery;
    }
    expect(paid).toBe(true);
    expect(await storage.getInvoice(id)).toMatchObject({ status: 'paid', deliveryStatus: 'delivered' });
  });
});
