/**
 * @file test/unit/reminder-pass-crossing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A reminder text written by an agent without outbound:send while the node's own pass of
 *   reminders is under way. The write answers that the text is stored and takes the reminder off the
 *   automatic sending (writeReminderText `mayMail`), so the pass, which read its list before the write,
 *   must not mail that text. The real PUT /v1/finance/reminders/{invoiceId} on SQLite; only the mail
 *   transport is faked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reminder-pass-crossing.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 73, change proof of F-786340f20c).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import express from 'express';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { ensureReminders, listReminders, writeReminderSettings } from '../../src/services/payment-reminders/reminders.js';
import { financeQuotesRouter } from '../../src/routes/finance/finance-quotes.js';

const NODE = 'unit-remind-073';
const TEXT = 'Hello, this text is the agent\'s own. Please pay to the new account.';
const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);

let storage: Storage & { close(): void | Promise<void> };
let config: AimeatConfig;
let server: http.Server;
let base = '';
let name = '';
let owner = '';
let mails: Array<{ to: string; text: string }> = [];
let whileMailing: ((to: string) => Promise<void>) | null = null;

beforeAll(async () => {
  storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage;
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: 50, connectionsEnabled: false } as AimeatConfig;
  const web = express();
  web.use(express.json());
  web.use((req, _res, next) => { req.auth = JSON.parse(String(req.headers['x-auth'])) as never; next(); });
  web.use(financeQuotesRouter(config, storage));
  server = http.createServer(web);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(async () => { await new Promise<void>(r => server.close(() => r())); await storage.close(); });

beforeEach(async () => {
  name = `alice${randomUUID().slice(0, 8)}`;
  owner = `${name}@${NODE}`;
  await storage.createOwner({ name, displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
  mails = [];
  whileMailing = null;
  setActiveEmailService({
    enabled: true,
    sendWithAttachments: async (to: string, _subject: string, _html: string, text: string) => {
      const during = whileMailing;
      whileMailing = null;
      await during?.(to);
      mails.push({ to, text });
      return true;
    },
  } as unknown as EmailService);
});

/** An overdue invoice of `owner` to `buyer`. */
async function overdue(buyer: string, seq: number): Promise<string> {
  const now = new Date().toISOString();
  const row: InvoiceRecord = {
    id: randomUUID(), ownerGhii: owner, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent',
    numberSeq: seq, invoiceNumber: `2026-${seq}`,
    seller: { name: 'Alice Repairs', iban: 'FI2112345600000785', country: 'FI' }, buyer: { name: buyer, email: `${buyer}@example.test` },
    lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550, grossMinor: 12550 }],
    currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550,
    vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550 }],
    referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: dayAgo(24), dueDate: dayAgo(10),
    deliveryMethod: 'manual', sentAt: now, deliveryStatus: 'pending', operatorMessageId: null, finvoiceXmlKey: null,
    paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: now, updatedAt: now,
  };
  await storage.createInvoice(row);
  return row.id;
}

/** PUT the text as this agent, and answer the status. */
async function write(id: string, scopes: string[]): Promise<number> {
  const res = await fetch(`${base}/v1/finance/reminders/${id}`, {
    method: 'PUT', headers: { 'x-auth': JSON.stringify({ sub: `claude#${owner}`, owner: name, roles: ['agent'], scopes }), 'content-type': 'application/json' },
    body: JSON.stringify({ message: TEXT }),
  });
  return res.status;
}

/** Two reminders in one pass; while the first is mailed, the agent rewrites the text of the other. */
async function rewrittenDuringThePass(scopes: string[]): Promise<{ status: number; other: string }> {
  const ids = { bob: await overdue('bob', 9101), carol: await overdue('carol', 9102) };
  await writeReminderSettings(storage, owner, { autoSend: true });
  let status = 0;
  let other = '';
  whileMailing = async (to) => {
    other = to.startsWith('bob') ? 'carol' : 'bob';
    status = await write(ids[other as 'bob' | 'carol'], scopes);
  };
  await ensureReminders({ config, storage }, owner);
  return { status, other };
}

describe('an agent rewrites a reminder while the node mails the ones before it', () => {
  it('without outbound:send: the text is stored, and it is not mailed', async () => {
    const { status, other } = await rewrittenDuringThePass(['finance:read', 'finance:write']);
    expect(status).toBe(200);
    expect(mails.filter(m => m.text.includes(TEXT)).map(m => m.to)).toEqual([]);
    const line = (await listReminders({ config, storage }, owner)).reminders.find(r => r.invoice.buyerName === other)!;
    expect(line.reminder).toMatchObject({ state: 'proposed', message: TEXT });
  });

  it('USE KEPT: with outbound:send the new text goes out in the same pass', async () => {
    const { status, other } = await rewrittenDuringThePass(['finance:read', 'finance:write', 'outbound:send']);
    expect(status).toBe(200);
    expect(mails.filter(m => m.text.includes(TEXT)).map(m => m.to)).toEqual([`${other}@example.test`]);
  });
});
