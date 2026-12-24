/**
 * @file test/unit/prover-fm-reminder-after-credit.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43, prover of fix FM: a payment reminder that was proposed before a
 *   credit note of a part of the invoice asks the buyer for the sum that is left when it is mailed, both
 *   when the owner approves it and when the node mails it itself (`autoSend`).
 *
 *   SQLite in memory. Only the mail transport is faked.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fm-reminder-after-credit.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { createCreditNote, send, updateDraft } from '../../src/services/finance/invoice-service.js';
import { ensureReminders, listReminders, sendReminder, writeReminderSettings } from '../../src/services/payment-reminders/reminders.js';

const NODE = 'unit-remind-002';
const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('a reminder proposed before a part of its invoice was credited', () => {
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
  /** The owner credits 50,20 € of it, through the services the page and the tool call. */
  const creditPart = async (inv: InvoiceRecord): Promise<void> => {
    const note = await createCreditNote(storage, owner, inv.id);
    await updateDraft(storage, owner, note.id, { seller: note.seller, buyer: note.buyer, lines: [line(4000)] });
    await send(storage, owner, note.id, 'manual');
  };
  const deps = () => ({ config, storage });

  it('is approved by the owner: the mail asks for the 75,30 € that are left', async () => {
    const inv = await invoice();
    await ensureReminders(deps(), owner);
    await creditPart(inv);
    const shown = (await listReminders(deps(), owner)).reminders[0]!;
    expect(shown.invoice.totalGrossMinor).toBe(7530);
    await sendReminder(deps(), owner, inv.id, { inPerson: true, principal: owner, textHash: shown.reminder!.textHash });
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain('75,30');
    expect(mails[0]).not.toContain('125,50');
  });

  it('is mailed by the node itself on a later day: the mail asks for the 75,30 € that are left', async () => {
    const inv = await invoice();
    await writeReminderSettings(storage, owner, { autoSend: true });
    accepts = false;
    await ensureReminders(deps(), owner);
    await creditPart(inv);
    // The next day the mail server answers.
    accepts = true;
    const rec = (await storage.getMemory(owner, 'finance.reminders'))!;
    const value = structuredClone(rec.value) as { byInvoice: Record<string, { failed: { at: string } }> };
    value.byInvoice[inv.id]!.failed.at = `${dayAgo(1)}T08:00:00.000Z`;
    await storage.setMemory({ ...rec, value: value as never, version: rec.version + 1 });
    await ensureReminders(deps(), owner);
    expect(mails).toHaveLength(1);
    expect(mails[0]).toContain('75,30');
    expect(mails[0]).not.toContain('125,50');
  });
});
