/**
 * @file test/unit/prover-fm-reminder-not-handed-over.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43, prover of fix FM: a reminder whose mail was refused before any
 *   mail server was asked (here: the invoice names no account number, so its e-invoice file cannot be
 *   made) waits with that reason. It is not held as being on its way, and the owner is not told that the
 *   mail may have reached the customer.
 *
 *   SQLite in memory. Only the mail transport is faked.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fm-reminder-not-handed-over.test.ts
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
import { ensureReminders, listReminders, sendReminder, writeReminderSettings } from '../../src/services/payment-reminders/reminders.js';

const NODE = 'unit-remind-003';
const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

describe('a reminder of an invoice without an account number', () => {
  let storage: Storage & { close(): void | Promise<void> };
  let owner: string;
  let config: AimeatConfig;
  let mails: number;
  let id: string;
  beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; });
  afterAll(async () => { await storage.close(); });
  beforeEach(async () => {
    const name = `alice${randomUUID().slice(0, 8)}`;
    owner = `${name}@${NODE}`;
    await storage.createOwner({ name, displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    config = { nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: 50, connectionsEnabled: false } as unknown as AimeatConfig;
    mails = 0;
    setActiveEmailService({ enabled: true, sendWithAttachments: async () => { mails++; return true; } } as unknown as EmailService);
    const now = new Date().toISOString();
    const row: InvoiceRecord = {
      id: randomUUID(), ownerGhii: owner, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent',
      numberSeq: 1, invoiceNumber: '2026-1',
      seller: { name: 'Alice Remontti', country: 'FI' }, buyer: { name: 'Bob', email: 'bob@example.test' },
      lines: [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550, grossMinor: 12550 }],
      currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550,
      vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550 }],
      referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: dayAgo(24), dueDate: dayAgo(10),
      deliveryMethod: 'manual', sentAt: now, deliveryStatus: 'pending', operatorMessageId: null, finvoiceXmlKey: null,
      paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: now, updatedAt: now,
    };
    await storage.createInvoice(row);
    id = row.id;
  });
  const deps = () => ({ config, storage });
  const approve = () => sendReminder(deps(), owner, id, { inPerson: true, principal: owner }).then(() => 'sent', (e: { code?: string }) => e.code);

  it('answers the same reason on a second press, and waits with it', async () => {
    await ensureReminders(deps(), owner);
    expect(await approve()).toBe('MISSING_IBAN');
    const line = (await listReminders(deps(), owner)).reminders[0]!.reminder!;
    expect.soft(line).toMatchObject({ state: 'proposed', sending: false, failed: { code: 'MISSING_IBAN' } });
    expect.soft(await approve()).toBe('MISSING_IBAN');
    expect(mails).toBe(0);
  });

  it('sent by the node itself: the owner is not told that the mail may have left', async () => {
    await writeReminderSettings(storage, owner, { autoSend: true });
    await ensureReminders(deps(), owner);
    // Twenty minutes later.
    const rec = (await storage.getMemory(owner, 'finance.reminders'))!;
    const value = structuredClone(rec.value) as { byInvoice: Record<string, { sending?: { at: string } | null }> };
    const entry = value.byInvoice[id]!;
    if (entry.sending) entry.sending.at = new Date(Date.now() - 20 * 60_000).toISOString();
    await storage.setMemory({ ...rec, value: value as never, version: rec.version + 1 });
    await ensureReminders(deps(), owner);
    expect(mails).toBe(0);
    const told = (await storage.listMemory(owner, { prefix: 'notif.' })).map(r => (r.value as { type: string }).type);
    expect(told).toContain('finance_reminder_failed');
    expect(told).not.toContain('finance_reminder_unknown');
  });
});
