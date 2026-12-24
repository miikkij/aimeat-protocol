/**
 * @file test/unit/prover-fm2-reminder-unreadable-password.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 43, prover of fix FM, round 2: a reminder of a company whose stored
 *   mail password the node's key does not open (AIMEAT_ENCRYPTION_KEY was changed) is refused before any
 *   mail server is asked, so it waits and is not held as being on its way.
 *
 *   SQLite in memory; no mail server is reached.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/prover-fm2-reminder-unreadable-password.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { openCompanyEinvoiceAccount } from '../../src/services/company/company-einvoice-account.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { encrypt } from '../../src/services/encryption.js';
import { ensureReminders, listReminders, sendReminder } from '../../src/services/payment-reminders/reminders.js';

const NODE = 'unit-remind-004';
const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

it('waits, and a second press answers the same failure, when the company\'s mail password does not open', async () => {
  const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage & { close(): void | Promise<void> };
  const owner = `alice@${NODE}`;
  const config = {
    nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: 50, connectionsEnabled: false,
    encryptionKey: 'b'.repeat(64), totpSecretEncryptionKey: null,
  } as unknown as AimeatConfig;
  const now = new Date().toISOString();
  await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
  const company = await createCompany(storage, owner, { name: 'Alice Remontti', slug: 'alice-remontti' } as never);
  await storage.setCompanySmtp({
    companyId: company.id, ownerGhii: owner, host: 'mail.example.test', port: 587, secure: false, username: 'alice',
    // Sealed under the key the node had before.
    passwordEnc: encrypt('salasana', Buffer.from('a'.repeat(64), 'hex')), authMethod: 'password', entraTenantId: null, entraClientId: null,
    fromAddress: 'alice@example.test', fromName: null, replyTo: null, createdAt: now, updatedAt: now,
  });
  const row: InvoiceRecord = {
    id: randomUUID(), ownerGhii: owner, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent',
    numberSeq: 1, invoiceNumber: '2026-1',
    seller: { name: 'Alice Remontti', iban: 'FI2112345600000785', country: 'FI' }, buyer: { name: 'Bob', email: 'bob@example.test' },
    lines: [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550, grossMinor: 12550 }],
    currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550,
    vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550 }],
    referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: dayAgo(24), dueDate: dayAgo(10),
    deliveryMethod: 'manual', sentAt: now, deliveryStatus: 'pending', operatorMessageId: null, finvoiceXmlKey: null,
    paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: now, updatedAt: now,
  };
  await storage.createInvoice(row);
  const deps = { config, storage };
  await ensureReminders(deps, owner);
  const press = () => sendReminder(deps, owner, row.id, { inPerson: true, principal: owner })
    .then(() => 'sent', (e: { code?: string; message?: string }) => `${e.code ?? ''} ${e.message}`);
  const first = await press();
  expect(first).toMatch(/^SMTP_SECRET_UNREADABLE /);
  expect(first).not.toContain('REMINDER_BEING_SENT');
  expect.soft((await listReminders(deps, owner)).reminders[0]!.reminder).toMatchObject({ state: 'proposed', sending: false });
  expect.soft(await press()).toBe(first);
  // Nothing was logged as sent or failed: no mail server was asked.
  expect(await storage.listOutboundMessages({ ownerGhii: owner, invoiceId: row.id, limit: 20 })).toEqual([]);

  // The key of the company's own e-invoice account says the same, and opens under the key that sealed it.
  await storage.setCompanyEinvoiceAccount(company.id, { accountId: 'acc-1', keyEnc: encrypt('avain', Buffer.from('a'.repeat(64), 'hex')) });
  await expect(openCompanyEinvoiceAccount(config, storage, company.id)).rejects.toMatchObject({ code: 'EINVOICE_KEY_UNREADABLE', statusCode: 409 });
  const before = { ...config, encryptionKey: 'a'.repeat(64) } as AimeatConfig;
  expect(await openCompanyEinvoiceAccount(before, storage, company.id)).toEqual({ accountId: 'acc-1', key: 'avain' });
  await storage.close();
});
