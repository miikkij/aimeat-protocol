/**
 * @file test/unit/reminder-text-after-credit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment reminder with a text the owner or their AI wrote, when a part of the invoice was
 *   credited after the text was written: the text can name the old sum, so it is shown again with both sums
 *   and does not leave before it is approved with the new one (Jouni, 2026-12-24). The node's own template
 *   follows the sum by itself and asks nothing (prover-fm-reminder-after-credit.test.ts).
 *
 *   SQLite in memory. Only the mail transport is faked.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/reminder-text-after-credit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { createCreditNote, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import {
  ensureReminders, listReminders, sendReminder, writeReminderSettings, writeReminderText, type ReminderView,
} from '../../src/services/payment-reminders/reminders.js';

const NODE = 'unit-remind-003';
const OWN_TEXT = 'Hei Bob, laskustamme 2026-9001 on maksamatta 125,50 €. Maksathan sen tällä viikolla.';
const NEW_TEXT = 'Hei Bob, laskustamme 2026-9001 on maksamatta 75,30 €. Maksathan sen tällä viikolla.';
const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('a reminder text somebody wrote before a part of the invoice was credited', () => {
  let storage: Storage & { close(): void | Promise<void> };
  let owner: string;
  let config: AimeatConfig;
  let mails: string[];
  let accepts: boolean;
  beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; });
  afterAll(async () => { await storage.close(); });
  beforeEach(async () => {
    const name = `alice${randomUUID().slice(0, 8)}`;
    owner = `${name}@${NODE}`;
    await storage.createOwner({ name, displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    config = { nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: 50, connectionsEnabled: false } as unknown as AimeatConfig;
    mails = [];
    accepts = true;
    setActiveEmailService({
      enabled: true,
      sendWithAttachments: async (_to: string, _subject: string, _html: string, text: string) => {
        if (accepts) mails.push(text);
        return accepts;
      },
    } as unknown as EmailService);
  });

  const line = (unitPriceMinor: number) => ({ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor, vatCodeId: 'fi-std-2550' });
  /** An overdue invoice of 125,50 € to Bob. */
  const invoice = async (): Promise<InvoiceRecord> => {
    const now = new Date().toISOString();
    const row: InvoiceRecord = {
      id: randomUUID(), ownerGhii: owner, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent',
      numberSeq: 9001, invoiceNumber: '2026-9001',
      seller: { name: 'Alice Remontti', iban: 'FI2112345600000785', country: 'FI' },
      buyer: { name: 'Bob', email: 'bob@example.test' },
      lines: [{ ...line(10000), vatRateBp: 2550, netMinor: 10000, vatMinor: 2550, grossMinor: 12550 }],
      currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550,
      vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550 }],
      referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: dayAgo(24), dueDate: dayAgo(10),
      deliveryMethod: 'manual', sentAt: now, deliveryStatus: 'pending', operatorMessageId: null, finvoiceXmlKey: null,
      paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: now, updatedAt: now,
    };
    await storage.createInvoice(row);
    return row;
  };
  /** The owner credits 50,20 € of it, so 75,30 € is left. */
  const creditPart = async (inv: InvoiceRecord): Promise<void> => {
    const note = await createCreditNote(storage, owner, inv.id);
    await updateDraft(storage, owner, note.id, { seller: note.seller, buyer: note.buyer, lines: [line(4000)] });
    await send(storage, owner, note.id, 'manual');
  };
  const deps = () => ({ config, storage });
  const shown = async (): Promise<ReminderView> => (await listReminders(deps(), owner)).reminders[0]!.reminder!;
  const inPerson = (textHash?: string) => ({ inPerson: true, principal: owner, ...(textHash ? { textHash } : {}) });
  const agent = (textHash?: string) => ({ inPerson: false, principal: `claude#${owner}`, ...(textHash ? { textHash } : {}) });
  const refusal = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string; statusCode?: number }) => ({ code: e.code, status: e.statusCode }));
  const CHANGED = { code: 'REMINDER_CHANGED', status: 409 };
  const told = async (): Promise<string[]> =>
    (await storage.listMemory(owner, { prefix: 'notif.' })).map((r) => r.value as { type: string; title: string })
      .filter((n) => n.type === 'finance_reminder_proposed').map((n) => n.title);

  it('is not mailed on the approval of before: it is shown again with both sums, and the new approval mails it', async () => {
    const inv = await invoice();
    const read = await writeReminderText(deps(), owner, inv.id, { message: OWN_TEXT }, 'owner');
    expect(read.creditedAfterText).toBeNull();
    await creditPart(inv);

    expect(await refusal(sendReminder(deps(), owner, inv.id, inPerson(read.textHash)))).toEqual(CHANGED);
    expect(mails).toEqual([]);
    const again = await shown();
    expect(again).toMatchObject({ state: 'proposed', message: OWN_TEXT, creditedAfterText: { beforeMinor: 12550, nowMinor: 7530 } });
    expect(again.textHash).not.toBe(read.textHash);

    await sendReminder(deps(), owner, inv.id, inPerson(again.textHash));
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain(OWN_TEXT);
  });

  it('is not mailed on an approval that names no text, and the refusal says both sums', async () => {
    const inv = await invoice();
    await writeReminderText(deps(), owner, inv.id, { message: OWN_TEXT }, 'owner');
    await creditPart(inv);
    const message = await sendReminder(deps(), owner, inv.id, inPerson()).then(() => '', (e: Error) => e.message);
    expect(message).toContain('125,50');
    expect(message).toContain('75,30');
    expect(mails).toEqual([]);
  });

  it('is not mailed by the node itself: the owner is told once, and a text written again goes out', async () => {
    const inv = await invoice();
    await writeReminderSettings(storage, owner, { autoSend: true });
    accepts = false;
    await ensureReminders(deps(), owner);
    await writeReminderText(deps(), owner, inv.id, { message: OWN_TEXT }, `claude#${owner}`);
    await creditPart(inv);
    accepts = true;
    await ensureReminders(deps(), owner);
    await ensureReminders(deps(), owner);
    expect(mails).toEqual([]);
    const titles = await told();
    expect(titles).toHaveLength(1);
    expect(titles[0]).toContain('2026-9001');

    await writeReminderText(deps(), owner, inv.id, { message: NEW_TEXT }, `claude#${owner}`);
    expect((await ensureReminders(deps(), owner)).sent).toEqual([inv.id]);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain('75,30');
  });

  it('an agent whose owner lets reminders go out sends it when it names the text shown with the new sum', async () => {
    const inv = await invoice();
    await writeReminderText(deps(), owner, inv.id, { message: OWN_TEXT }, `claude#${owner}`);
    await creditPart(inv);
    await writeReminderSettings(storage, owner, { autoSend: true });
    expect(await refusal(sendReminder(deps(), owner, inv.id, agent()))).toEqual(CHANGED);
    expect((await sendReminder(deps(), owner, inv.id, agent((await shown()).textHash))).sent).toBe(true);
    expect(mails).toHaveLength(1);
  });

  it('an agent whose owner approves each reminder is told of the sums, and nothing leaves', async () => {
    const inv = await invoice();
    await writeReminderText(deps(), owner, inv.id, { message: OWN_TEXT }, `claude#${owner}`);
    await creditPart(inv);
    const answer = await sendReminder(deps(), owner, inv.id, agent((await shown()).textHash));
    expect(answer).toMatchObject({ sent: false, reminder: { creditedAfterText: { beforeMinor: 12550, nowMinor: 7530 } } });
    expect(answer.waiting_for_owner?.reason).toContain('75,30');
    expect(mails).toEqual([]);
  });

  it('an entry written before the sum was kept with it asks too', async () => {
    const inv = await invoice();
    await writeReminderText(deps(), owner, inv.id, { message: OWN_TEXT }, 'owner');
    const rec = (await storage.getMemory(owner, 'finance.reminders'))!;
    const value = structuredClone(rec.value) as { byInvoice: Record<string, Record<string, unknown>> };
    delete value.byInvoice[inv.id]!.owedMinor;
    await storage.setMemory({ ...rec, value: value as never, version: rec.version + 1 });
    await creditPart(inv);
    expect(await refusal(sendReminder(deps(), owner, inv.id, inPerson()))).toEqual(CHANGED);
  });

  it('asks once: approved with the new sum, a mail that failed goes on the next press', async () => {
    const inv = await invoice();
    await writeReminderText(deps(), owner, inv.id, { message: OWN_TEXT }, 'owner');
    await creditPart(inv);
    const { textHash } = await shown();
    accepts = false;
    expect(await refusal(sendReminder(deps(), owner, inv.id, inPerson(textHash)))).toMatchObject({ code: 'SEND_FAILED' });
    accepts = true;
    expect(await shown()).toMatchObject({ creditedAfterText: null, textHash });
    expect((await sendReminder(deps(), owner, inv.id, inPerson())).sent).toBe(true);
  });

  it('asks nothing extra when the text was written after the credit note, or when nothing was credited', async () => {
    const inv = await invoice();
    await creditPart(inv);
    const after = await writeReminderText(deps(), owner, inv.id, { message: NEW_TEXT }, 'owner');
    expect(after.creditedAfterText).toBeNull();
    expect((await sendReminder(deps(), owner, inv.id, inPerson())).sent).toBe(true);

    owner = owner.replace('alice', 'bob');
    await storage.createOwner({ name: owner.split('@')[0]!, displayName: 'Bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    const whole = await invoice();
    await writeReminderText(deps(), owner, whole.id, { message: OWN_TEXT }, 'owner');
    expect((await sendReminder(deps(), owner, whole.id, inPerson())).sent).toBe(true);
    expect(mails).toHaveLength(2);
  });
});
