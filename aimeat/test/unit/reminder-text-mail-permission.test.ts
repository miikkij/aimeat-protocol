/**
 * @file test/unit/reminder-text-mail-permission.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A payment reminder the node mails by itself, when an agent writes its text (security
 *   review portion 73, F-786340f20c), over PUT /v1/finance/reminders/{invoiceId} and the MCP tool:
 *   the text of an agent without outbound:send waits for the owner, who is told once; the text of the
 *   owner and of an agent that holds outbound:send goes out by itself, as the owner's setting says.
 *
 *   SQLite in memory. Only the mail transport is faked.
 * @usage cd aimeat && pnpm exec vitest run test/unit/reminder-text-mail-permission.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 73).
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
import { ensureReminders, listReminders, sendReminder, writeReminderSettings } from '../../src/services/payment-reminders/reminders.js';
import { financeQuotesRouter } from '../../src/routes/finance/finance-quotes.js';
import { registerFinanceTools } from '../../src/mcp/finance.js';
import { callerFromAuth } from '../../src/services/caller-context.js';

const NODE = 'unit-remind-004';
const TEXT = 'Hello Bob, invoice 2026-9004 is still open. Please pay it this week.';
const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
type Auth = { sub: string; owner: string; roles: string[]; scopes: string[] };
type Tool = (args: Record<string, unknown>) => Promise<{ isError?: boolean; content: Array<{ text: string }> }>;

let storage: Storage & { close(): void | Promise<void> };
let config: AimeatConfig;
let server: http.Server;
let base = '';
let name = '';
let owner = '';
let mails: string[] = [];
let accepts = true;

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
  accepts = true;
  setActiveEmailService({
    enabled: true,
    sendWithAttachments: async (_to: string, _subject: string, _html: string, text: string) => { if (accepts) mails.push(text); return accepts; },
  } as unknown as EmailService);
});

const person = (): Auth => ({ sub: name, owner: name, roles: ['owner'], scopes: [] });
const agent = (...scopes: string[]): Auth => ({ sub: `claude#${owner}`, owner: name, roles: ['agent'], scopes });
const deps = () => ({ config, storage });

const rest = async (as: Auth, id: string): Promise<boolean> => (await fetch(`${base}/v1/finance/reminders/${id}`, {
  method: 'PUT', headers: { 'x-auth': JSON.stringify(as), 'content-type': 'application/json' }, body: JSON.stringify({ message: TEXT }),
})).status === 200;
const mcp = async (as: Auth, id: string): Promise<boolean> => {
  const tools = new Map<string, Tool>();
  registerFinanceTools({ registerTool: (n: string, _d: unknown, h: Tool) => { tools.set(n, h); } } as never, storage, config, () => callerFromAuth(as as never, NODE, storage));
  return !(await tools.get('aimeat_finance_invoice')!({ action: 'remind', id, message: TEXT })).isError;
};

/** An overdue invoice whose reminder the node mails by itself, and whose first mail did not go out. */
async function waitingToGoOut(): Promise<string> {
  const now = new Date().toISOString();
  const row: InvoiceRecord = {
    id: randomUUID(), ownerGhii: owner, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent',
    numberSeq: 9004, invoiceNumber: '2026-9004',
    seller: { name: 'Alice Repairs', iban: 'FI2112345600000785', country: 'FI' }, buyer: { name: 'Bob', email: 'bob@example.test' },
    lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550, grossMinor: 12550 }],
    currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550,
    vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550 }],
    referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: dayAgo(24), dueDate: dayAgo(10),
    deliveryMethod: 'manual', sentAt: now, deliveryStatus: 'pending', operatorMessageId: null, finvoiceXmlKey: null,
    paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: now, updatedAt: now,
  };
  await storage.createInvoice(row);
  await writeReminderSettings(storage, owner, { autoSend: true });
  accepts = false;
  await ensureReminders(deps(), owner);
  accepts = true;
  return row.id;
}
const waits = async (): Promise<number> =>
  (await storage.listMemory(owner, { prefix: 'notif.' })).filter(r => (r.value as { type: string }).type === 'finance_reminder_proposed').length;

for (const [surface, write] of [['REST', rest], ['MCP', mcp]] as const) {
  describe(`a reminder that goes out by itself, its text written over ${surface}`, () => {
    it('by an agent without outbound:send: nothing is mailed, the owner is told once and can send it', async () => {
      const id = await waitingToGoOut();
      const before = await waits();
      expect(await write(agent('finance:read', 'finance:write'), id)).toBe(true);
      await ensureReminders(deps(), owner);
      await ensureReminders(deps(), owner);
      expect(mails).toEqual([]);
      expect(await waits()).toBe(before + 1);
      const shown = (await listReminders(deps(), owner)).reminders[0]!.reminder!;
      expect(shown).toMatchObject({ state: 'proposed', message: TEXT, writtenBy: `claude#${owner}` });
      expect((await sendReminder(deps(), owner, id, { inPerson: true, principal: owner, textHash: shown.textHash })).sent).toBe(true);
      expect(mails).toHaveLength(1);
      expect(mails[0]).toContain(TEXT);
    });

    it('USE KEPT: by an agent that holds outbound:send, or by the owner, it goes out by itself', async () => {
      for (const as of [() => agent('finance:read', 'finance:write', 'outbound:send'), person]) {
        const id = await waitingToGoOut();
        mails = [];
        expect(await write(as(), id)).toBe(true);
        expect((await ensureReminders(deps(), owner)).sent).toContain(id);
        expect(mails).toHaveLength(1);
        expect(mails[0]).toContain(TEXT);
        name = `bob${randomUUID().slice(0, 8)}`;
        owner = `${name}@${NODE}`;
        await storage.createOwner({ name, displayName: 'Bob', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
      }
    });
  });
}
