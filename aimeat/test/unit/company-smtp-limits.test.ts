/**
 * @file test/unit/company-smtp-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a company's own mail server can hold the node, and what the node signs in with over
 *   an open connection (services/company/company-smtp.ts sendAsCompany; services/payment-reminders/internal/send.ts).
 *   Real TCP servers on loopback: one is silent, one sends a byte now and then, one takes the mail.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-smtp-limits.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A mailbox password is held as the token is (F-2a53943bdb).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79).
 */
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo, type Server, type Socket } from 'node:net';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import type { Storage } from '../../src/storage/interface.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { mustUseTls, resolveCompanySender, sendAsCompany, type CompanySender } from '../../src/services/company/company-smtp.js';
import { ensureReminders } from '../../src/services/payment-reminders/reminders.js';
import { readReminderBook } from '../../src/services/payment-reminders/internal/book.js';

const servers: Server[] = [];
const open = new Set<Socket>();
const timers = new Set<NodeJS.Timeout>();
let egress: string | undefined;

async function serve(onConnection: (sock: Socket) => void): Promise<number> {
  const server = createServer(sock => { open.add(sock); sock.on('close', () => open.delete(sock)); sock.on('error', () => undefined); onConnection(sock); });
  servers.push(server);
  await new Promise<void>(r => server.listen(0, '127.0.0.1', () => r()));
  return (server.address() as AddressInfo).port;
}
/** A greeting, then one more byte of an answer every 20 ms, for as long as the connection stands. */
const trickle = (sock: Socket): void => {
  sock.write('220 test ESMTP\r\n');
  sock.once('data', () => {
    const t = setInterval(() => { if (sock.writable) sock.write('2'); }, 20);
    timers.add(t);
    sock.on('close', () => clearInterval(t));
  });
};
/** Takes every mail; without STARTTLS. */
const taking = (got: string[]) => (sock: Socket): void => {
  sock.write('220 test ESMTP\r\n');
  let data = false, rest = '';
  sock.on('data', chunk => {
    rest += chunk.toString();
    for (let i = rest.indexOf('\r\n'); i >= 0; i = rest.indexOf('\r\n')) {
      const line = rest.slice(0, i);
      rest = rest.slice(i + 2);
      if (data) { if (line === '.') { data = false; sock.write('250 queued\r\n'); } continue; }
      got.push(line);
      if (line.startsWith('EHLO')) sock.write('250-test\r\n250 AUTH PLAIN LOGIN\r\n');
      else if (line.startsWith('AUTH')) sock.write('235 ok\r\n');
      else if (line === 'DATA') { data = true; sock.write('354 go\r\n'); }
      else if (line === 'QUIT') { sock.end('221 bye\r\n'); }
      else sock.write('250 ok\r\n');
    }
  });
};

const at = '2026-12-26T00:00:00.000Z';
const sender = (port: number, limits?: CompanySender['limits'], over: Partial<CompanySender['smtp']> = {}): CompanySender => ({
  smtp: {
    companyId: 'co-1', ownerGhii: 'alice@node', host: '127.0.0.1', port, secure: false, username: 'alice', passwordEnc: 'sealed', authMethod: 'password',
    entraTenantId: null, entraClientId: null, fromAddress: 'sales@example.test', fromName: null, replyTo: null, createdAt: at, updatedAt: at, ...over,
  },
  password: 'pw', privateHosts: [], ...(limits ? { limits } : {}),
});
const send = (s: CompanySender) => sendAsCompany(s, 'bob@example.test', 's', '<p>x</p>', 'x');
const within = <T>(p: Promise<T>, ms: number) => Promise.race([p, new Promise<'still open'>(r => { timers.add(setTimeout(() => r('still open'), ms)); })]);
const closed = () => vi.waitFor(() => expect(open.size).toBe(0), { timeout: 2000 });

beforeEach(() => { egress = process.env.AIMEAT_ALLOW_PRIVATE_EGRESS; process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = 'true'; });
afterEach(async () => {
  vi.useRealTimers();
  if (egress === undefined) delete process.env.AIMEAT_ALLOW_PRIVATE_EGRESS; else process.env.AIMEAT_ALLOW_PRIVATE_EGRESS = egress;
  for (const t of timers) clearInterval(t);
  timers.clear();
  for (const s of open) s.destroy();
  for (const s of servers.splice(0)) await new Promise<void>(r => s.close(() => r()));
});

describe('a mail through a company\'s own server ends', () => {
  it('when the server says nothing', async () => {
    const out = await within(send(sender(await serve(() => undefined), { connectMs: 200, socketMs: 200, totalMs: 5000 })), 3000);
    expect(out).toMatchObject({ ok: false, error: expect.stringContaining('ETIMEDOUT') });
    await closed();
  });

  it('when the server keeps the connection busy and never finishes, and the connection is closed', async () => {
    const out = await within(send(sender(await serve(trickle), { connectMs: 1000, socketMs: 1000, totalMs: 500 })), 3000);
    expect(out).toMatchObject({ ok: false, error: expect.stringMatching(/did not finish/) });
    await closed();
  });

  it('and a server that takes the mail gets it, with and without limits given', async () => {
    const got: string[] = [];
    const port = await serve(taking(got));
    expect(await send(sender(port))).toEqual({ ok: true });
    expect(await send(sender(port, { connectMs: 1000, socketMs: 1000, totalMs: 5000 }))).toEqual({ ok: true });
    expect(got.filter(l => l === 'DATA')).toHaveLength(2);
  });

  it('by the limits the node\'s own mail has', async () => {
    const smtp = sender(25).smtp;
    const storage = { getCompanySmtp: async () => ({ ...smtp, passwordEnc: null }) } as unknown as Storage;
    const limitsOf = async (connect: number, socket: number) =>
      (await resolveCompanySender({ companySmtpPrivateHosts: [], smtpConnectTimeoutMs: connect, smtpSocketTimeoutMs: socket } as unknown as AimeatConfig, storage, { id: 'co-1' } as never))!.limits;
    expect(await limitsOf(1234, 5678)).toMatchObject({ connectMs: 1234, socketMs: 5678 });
    // 0 leaves the library's own limit, and the limit of the whole send stands.
    expect((await limitsOf(0, 0))!.totalMs).toBeGreaterThan(60_000);
  });
});

describe('the secret of a company\'s mail goes only over a protected connection', () => {
  it.each([
    ['a public mail server without TLS from the start', 'entra', false, 'smtp.office365.com', '203.0.113.5', [], true],
    ['one with TLS from the start', 'entra', true, 'smtp.office365.com', '203.0.113.5', [], false],
    ['a server the operator lists as private', 'entra', false, 'relay.internal', '10.0.0.5', ['relay.internal'], false],
    ['loopback', 'entra', false, '127.0.0.1', '127.0.0.1', [], false],
    ['a server that takes mail with no sign-in', 'password', false, 'smtp.example.test', '203.0.113.5', [], false],
  ] as const)('%s', (_what, authMethod, secure, host, address, privateHosts, expected) => {
    expect(mustUseTls({ authMethod, secure, host }, address, privateHosts)).toBe(expected);
  });

  it('a mailbox password is held as the token is, until the owner allows otherwise', () => {
    const box = { authMethod: 'password', secure: false, host: 'smtp.example.test', username: 'alice' } as const;
    expect(mustUseTls(box, '203.0.113.5', [])).toBe(true);
    expect(mustUseTls({ ...box, allowUnprotected: false }, '203.0.113.5', [])).toBe(true);
    // USE KEPT: the owner's choice, TLS from the start, loopback and a server the operator listed.
    expect(mustUseTls({ ...box, allowUnprotected: true }, '203.0.113.5', [])).toBe(false);
    expect(mustUseTls({ ...box, secure: true }, '203.0.113.5', [])).toBe(false);
    expect(mustUseTls(box, '127.0.0.1', [])).toBe(false);
    expect(mustUseTls({ ...box, host: 'relay.internal' }, '10.0.0.5', ['relay.internal'])).toBe(false);
    // The choice is about a password: the token stays held.
    expect(mustUseTls({ ...box, authMethod: 'entra', allowUnprotected: true }, '203.0.113.5', [])).toBe(true);
  });
});

describe('the reminders of one owner', () => {
  it('stop for this round when they have taken too long, and go on in the next one', async () => {
    const NODE = 'unit-remind-slow';
    const storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as Storage & { close(): void | Promise<void> };
    const owner = `alice@${NODE}`;
    const config = { nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: 50, connectionsEnabled: false, companySmtpPrivateHosts: [], encryptionKey: 'b'.repeat(64) } as unknown as AimeatConfig;
    const now = new Date().toISOString();
    const dayAgo = (n: number): string => new Date(Date.now() - n * 86_400_000).toISOString().slice(0, 10);
    await storage.createOwner({ name: 'alice', displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: now });
    const company = await createCompany(storage, owner, { name: 'Alice Oy', slug: 'alice-oy' } as never);
    let mails = 0;
    // Each mail takes eleven minutes on the clock.
    const port = await serve(sock => { mails += 1; vi.setSystemTime(Date.now() + 11 * 60_000); sock.end('554 no\r\n'); });
    await storage.setCompanySmtp({ ...sender(port).smtp, companyId: company.id, ownerGhii: owner, passwordEnc: null, username: null });
    await storage.setMemory({ key: 'finance.settings', ownerGaii: owner, value: { reminders: { propose: true, autoSend: true } }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);
    for (const n of [1, 2, 3]) {
      await storage.createInvoice({
        id: randomUUID(), ownerGhii: owner, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent', numberSeq: n, invoiceNumber: `2026-${n}`,
        seller: { name: 'Alice Oy', iban: 'FI2112345600000785', country: 'FI' }, buyer: { name: 'Bob', email: 'bob@example.test' },
        lines: [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550, grossMinor: 12550 }],
        currency: 'EUR', totalNetMinor: 10000, totalVatMinor: 2550, totalGrossMinor: 12550, vatBreakdown: [{ vatCodeId: 'fi-std-2550', vatRateBp: 2550, netMinor: 10000, vatMinor: 2550 }],
        referenceNumber: '10000141', paymentTermsDays: 14, invoiceDate: dayAgo(24), dueDate: dayAgo(10), deliveryMethod: 'manual', sentAt: now, deliveryStatus: 'pending',
        operatorMessageId: null, finvoiceXmlKey: null, paidAt: null, paidTrackingCode: null, externalRef: null, fiscalYearId: null, notes: null, createdAt: now, updatedAt: now,
      } as InvoiceRecord);
    }
    vi.useFakeTimers({ toFake: ['Date'] });
    await ensureReminders({ config, storage }, owner);
    expect(mails).toBe(1);
    const book = Object.values((await readReminderBook(storage, owner)).byInvoice);
    expect(book.map(r => r.state)).toEqual(['proposed', 'proposed', 'proposed']);
    expect(book.filter(r => r.failed)).toHaveLength(1);
    await ensureReminders({ config, storage }, owner);
    expect(mails).toBe(2);
    await storage.close();
  }, 30_000);
});
