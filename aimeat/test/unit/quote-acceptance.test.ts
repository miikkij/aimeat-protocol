/**
 * @file test/unit/quote-acceptance.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 44, quotes: an acceptance the customer gave is never lost
 *   (F-7ad71dea87), a sent quote is never deleted as a draft (F-f7c595603f), a quote whose link was not
 *   made can be mailed (F-dbc27c2243), the link the customer holds works until the next mail has left
 *   (F-7417ed2473), what is sent is what was shown (F-4a7cf9aab4), and the mailed documents of a credit
 *   note name its invoice (outbound-service.ts).
 *
 *   The real routes of the seller and of the link's holder, with a mail service of the test. A write that
 *   lands between two others is put there by hand, so the order is the same in every run. Runs on SQLite
 *   in memory, and on PostgreSQL too when DATABASE_URL is set (owners carry a run tag).
 * @usage cd aimeat && pnpm exec vitest run test/unit/quote-acceptance.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import type { Server } from 'node:http';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { writeFinanceSettings } from '../../src/services/finance/finance-settings.js';
import { resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { financeRouter } from '../../src/routes/finance.js';
import { financeQuotesRouter } from '../../src/routes/finance/finance-quotes.js';
import { docsignLinkRouter } from '../../src/routes/docsign/docsign-link.js';

requirePostgresWhenAsked('quote-acceptance');

const NODE = 'unit-quotes-001';
type TestStorage = Storage & { close(): void | Promise<void> };
type Body = Record<string, any>;
interface Mail { to: string; subject: string; text: string; files: Array<{ filename: string; content: Buffer | string }> }
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
beforeAll(async () => {
  for (const name of names) providers.set(name, await createStorage({
    provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
  }) as TestStorage);
}, 60_000);
afterAll(async () => { for (const s of providers.values()) await s.close(); });

describe.each(names)('%s: a quote from its draft to the acceptance', provider => {
  let storage: TestStorage;
  let owner: string;
  let config: AimeatConfig;
  let server: Server;
  let base: string;
  let session: Record<string, unknown>;
  /** What the test's mail service took, newest last, and whether it takes the next one. */
  let mails: Mail[];
  let mailWorks: boolean;

  beforeAll(async () => {
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' };
    storage = providers.get(provider)!;
    // An acceptance is sealed with the node's key.
    if (!(await storage.getNodeKey())) {
      const key = await generateKeyPair();
      await storage.setNodeKey(key.publicKey, key.privateKey);
    }
    const app = express();
    app.use(express.json());
    app.use(docsignLinkRouter(config, storage));
    app.use((req, _res, next) => { req.auth = session as unknown as typeof req.auth; next(); });
    app.use(financeRouter(config, storage));
    app.use(financeQuotesRouter(config, storage));
    // A write that failed is a 500 here as on the node, without its stack in the test output.
    app.use((_err: Error, _req: express.Request, res: express.Response, _next: express.NextFunction) => { res.status(500).json({ error: { code: 'INTERNAL' } }); });
    server = await new Promise<Server>((r) => { const s = app.listen(0, '127.0.0.1', () => r(s)); });
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(() => new Promise<void>((r) => { server.close(() => r()); }));

  beforeEach(async () => {
    resetVatSeedCache();
    const name = `alice${randomUUID().slice(0, 8)}`;
    owner = `${name}@${NODE}`;
    // A mail is sent for an account that exists (services/outbound/sender-account.ts).
    await storage.createOwner({ name, displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    session = { sub: name, owner: name, roles: ['owner'], scopes: ['*'], type: 'owner', exp: Math.floor(Date.now() / 1000) + 3600 };
    mails = [];
    mailWorks = true;
    setActiveEmailService({
      enabled: true,
      sendWithAttachments: async (to: string, subject: string, _html: string, text: string, files: Mail['files']) => {
        if (mailWorks) mails.push({ to, subject, text, files });
        return mailWorks;
      },
    } as unknown as EmailService);
  });
  afterEach(() => { vi.restoreAllMocks(); });

  const call = async (method: string, path: string, body?: unknown): Promise<{ status: number; data: Body }> => {
    const res = await fetch(base + path, { method, headers: { 'content-type': 'application/json' }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });
    const text = await res.text();
    const j = text ? JSON.parse(text) : {};
    return { status: res.status, data: j.data ?? j.error ?? {} };
  };
  const refused = async (method: string, path: string, body?: unknown) => { const r = await call(method, path, body); return { status: r.status, code: r.data.code }; };

  const SELLER = { name: 'Alice Remontti', country: 'FI', iban: 'FI2112345600000785' };
  const LINES = [{ description: 'Keittiö', quantityMilli: 1000, unit: 'kpl', unitPriceMinor: 100_000, vatCodeId: 'fi-std-2550' }];
  const draft = async (): Promise<Body> => {
    const r = await call('POST', '/v1/finance/quotes', { seller: SELLER, buyer: { name: 'Bob Oy', country: 'FI', email: 'bob@example.com' }, title: 'Keittiöremontti', lines: LINES });
    expect(r.status, JSON.stringify(r.data)).toBe(201);
    return r.data;
  };
  const read = async (id: string): Promise<Body> => (await call('GET', `/v1/finance/quotes/${id}`)).data;
  /** The link in a mail: the request it opens and its token. */
  const linkIn = (mail: Mail | undefined): { id: string; token: string } => {
    const m = /sign-link\?request=([^#\s]+)#t=([\w-]+)/.exec(mail?.text ?? '');
    expect(m, 'the mail has no link').not.toBeNull();
    return { id: decodeURIComponent(m![1]), token: m![2] };
  };
  const opens = async (l: { id: string; token: string }) => (await call('POST', `/v1/docsign/link/${l.id}/card`, { token: l.token })).status;
  const accept = (l: { id: string; token: string }) => call('POST', `/v1/docsign/link/${l.id}/sign`, { token: l.token });
  const sent = async (): Promise<{ id: string; link: { id: string; token: string } }> => {
    const id = (await draft()).quote.id as string;
    const r = await call('POST', `/v1/finance/quotes/${id}/send`, {});
    expect(r, JSON.stringify(r.data)).toMatchObject({ status: 200, data: { sent: true, mail: { sent: true, to: 'bob@example.com' } } });
    return { id, link: linkIn(mails.at(-1)) };
  };

  describe('the acceptance', () => {
    it('USE KEPT: the customer reads the offer and accepts it once, and the seller has an invoice draft and a notice', async () => {
      const { id, link } = await sent();
      const card = await call('POST', `/v1/docsign/link/${link.id}/card`, { token: link.token });
      expect(card).toMatchObject({ status: 200, data: { quote: { number: 'T-0001', totalGrossMinor: 125_500 } } });
      expect((await accept(link)).data.quote.status).toBe('accepted');
      expect(await refused('POST', `/v1/docsign/link/${link.id}/sign`, { token: link.token })).toEqual({ status: 404, code: 'LINK_NOT_VALID' });
      const q = await read(id);
      expect(q.quote).toMatchObject({ status: 'accepted', acceptance: { method: 'link', email: 'bob@example.com' } });
      expect(q.invoice.status).toBe('draft');
      const invoices = (await call('GET', '/v1/finance/invoices')).data;
      expect(invoices.invoices).toHaveLength(1);
      const told = (await storage.listMemory(owner, { prefix: 'notif.' })).filter((r) => (r.value as { type: string }).type === 'finance_quote_accepted');
      expect(told).toHaveLength(1);
    });

    it('ATTACK: an acceptance the node stopped after is finished when the seller reads the quote', async () => {
      const { id, link } = await sent();
      const real = storage.updateQuote.bind(storage);
      const spy = vi.spyOn(storage, 'updateQuote').mockRejectedValue(new Error('the node stopped'));
      expect((await accept(link)).status).toBe(500);
      spy.mockImplementation(real);
      const list = (await call('GET', '/v1/finance/quotes')).data.quotes as Body[];
      expect(list.find((q) => q.id === id)).toMatchObject({ status: 'accepted', acceptedEmail: 'bob@example.com', invoice: { status: 'draft' } });
      expect((await read(id)).quote.status).toBe('accepted');
      const told = (await storage.listMemory(owner, { prefix: 'notif.' })).filter((r) => (r.value as { type: string }).type === 'finance_quote_accepted');
      expect(told).toHaveLength(1);
      expect((await call('GET', '/v1/finance/invoices')).data.invoices).toHaveLength(1);
    });

    it('ATTACK: a write of the quote at the same moment does not take the acceptance away', async () => {
      const { id, link } = await sent();
      const real = storage.updateQuote.bind(storage);
      vi.spyOn(storage, 'updateQuote').mockImplementationOnce(async (next, version) => {
        const now = (await storage.getQuote(id))!;
        expect(await real({ ...now, mailed: true }, now.version)).toBe(true);
        return real(next, version);
      });
      expect(await accept(link)).toMatchObject({ status: 200, data: { quote: { status: 'accepted' } } });
      expect((await read(id)).quote).toMatchObject({ status: 'accepted', mailed: true });
    });
  });

  describe('a sent quote stays', () => {
    it('ATTACK: a delete that read the draft does not delete the quote a send has mailed meanwhile', async () => {
      const id = (await draft()).quote.id as string;
      const real = storage.deleteQuote.bind(storage) as (...a: unknown[]) => Promise<boolean>;
      vi.spyOn(storage, 'deleteQuote').mockImplementationOnce(async (...a: unknown[]) => {
        expect((await call('POST', `/v1/finance/quotes/${id}/send`, {})).status).toBe(200);
        return real(...a);
      });
      expect(await refused('DELETE', `/v1/finance/quotes/${id}`)).toEqual({ status: 409, code: 'QUOTE_CHANGED' });
      expect((await read(id)).quote.status).toBe('sent');
      expect(await opens(linkIn(mails.at(-1)))).toBe(200);
    });

    it('USE KEPT: a draft is deleted, and a sent quote is refused', async () => {
      const id = (await draft()).quote.id as string;
      expect((await call('DELETE', `/v1/finance/quotes/${id}`)).status).toBe(200);
      expect(await refused('GET', `/v1/finance/quotes/${id}`)).toEqual({ status: 404, code: 'NOT_FOUND' });
      expect(await refused('DELETE', `/v1/finance/quotes/${(await sent()).id}`)).toEqual({ status: 409, code: 'NOT_DRAFT' });
    });
  });

  describe('the link', () => {
    it('ATTACK: a quote whose link was not made gets one when it is mailed again', async () => {
      const id = (await draft()).quote.id as string;
      // The method the signing request is written with (docsign/internal/request-store.ts), on both backends.
      const real = storage.createMemoryIfAbsent.bind(storage);
      const spy = vi.spyOn(storage, 'createMemoryIfAbsent').mockImplementation(async (rec) => {
        if (rec.key.startsWith('docsign.')) throw new Error('no room');
        return real(rec);
      });
      const first = await call('POST', `/v1/finance/quotes/${id}/send`, {});
      expect([200, 500]).toContain(first.status);
      expect(mails).toHaveLength(0);
      spy.mockImplementation(real);
      expect((await read(id)).quote).toMatchObject({ status: 'sent', quoteNumber: 'T-0001', signRequestId: null });
      const again = await call('POST', `/v1/finance/quotes/${id}/mail`, {});
      expect(again).toMatchObject({ status: 200, data: { mail: { sent: true } } });
      expect((await accept(linkIn(mails.at(-1)))).data.quote.status).toBe('accepted');
    });

    it('ATTACK: the link the customer has works until the next mail has left', async () => {
      const { id, link } = await sent();
      mailWorks = false;
      expect((await call('POST', `/v1/finance/quotes/${id}/mail`, {})).data.mail).toMatchObject({ sent: false, code: 'SEND_FAILED' });
      expect((await call('POST', `/v1/finance/quotes/${id}/mail`, {})).data.mail.sent).toBe(false);
      expect(await opens(link)).toBe(200);
      mailWorks = true;
      expect((await call('POST', `/v1/finance/quotes/${id}/mail`, {})).data.mail.sent).toBe(true);
      const next = linkIn(mails.at(-1));
      expect(next.token).not.toBe(link.token);
      expect([await opens(link), await opens(next)]).toEqual([404, 200]);
      expect((await accept(next)).data.quote.status).toBe('accepted');
    });

    it('ATTACK: the acceptance through the earlier link counts when the next mail did not leave', async () => {
      const { id, link } = await sent();
      mailWorks = false;
      await call('POST', `/v1/finance/quotes/${id}/mail`, {});
      expect((await accept(link)).data.quote?.status).toBe('accepted');
      expect((await read(id)).quote.status).toBe('accepted');
    });
  });

  describe('what is sent is what was shown', () => {
    it('ATTACK: a draft that changed since it was read is not sent, and says what changed', async () => {
      const d = await draft();
      expect(d.content_hash).toMatch(/^[0-9a-f]{64}$/);
      await call('PATCH', `/v1/finance/quotes/${d.quote.id}`, { lines: [{ ...LINES[0], unitPriceMinor: 900_000 }] });
      expect(await refused('POST', `/v1/finance/quotes/${d.quote.id}/send`, { content_hash: d.content_hash })).toEqual({ status: 409, code: 'QUOTE_CHANGED' });
      expect(mails).toHaveLength(0);
      const now = await read(d.quote.id);
      expect(now.quote.status).toBe('draft');
      expect((await call('POST', `/v1/finance/quotes/${d.quote.id}/send`, { content_hash: now.content_hash })).status).toBe(200);
    });

    it('ATTACK: the owner\'s approval does not send what the agent changed after it asked', async () => {
      await writeFinanceSettings(storage, owner, { sendWaitsForOwner: true });
      const id = (await draft()).quote.id as string;
      const inPerson = session;
      const agent = { ...session, sub: `claude#${owner}`, roles: ['agent'], type: 'agent', scopes: ['finance:write', 'finance:read', 'outbound:send'] };
      session = agent;
      expect((await call('POST', `/v1/finance/quotes/${id}/send`, {})).status).toBe(202);
      await call('PATCH', `/v1/finance/quotes/${id}`, { buyer: { name: 'Bob Oy', country: 'FI', email: 'mallory@example.com' } });
      session = inPerson;
      expect(await refused('POST', `/v1/finance/quotes/${id}/send`, {})).toEqual({ status: 409, code: 'QUOTE_CHANGED' });
      const [row] = (await call('GET', '/v1/finance/quotes')).data.quotes;
      expect(row.sendRequest.changed).toEqual(['buyer']);
      expect(mails).toHaveLength(0);
      const r = await call('POST', `/v1/finance/quotes/${id}/send`, { content_hash: row.contentHash });
      expect(r).toMatchObject({ status: 200, data: { sent: true, mail: { to: 'mallory@example.com' } } });
    });

    it('USE KEPT: a send with no hash works, for the owner and for an agent when no approval is asked', async () => {
      session = { ...session, sub: `claude#${owner}`, roles: ['agent'], type: 'agent', scopes: ['finance:write', 'finance:read', 'outbound:send'] };
      expect((await sent()).link.token).toBeTruthy();
    });
  });

  it('ATTACK: the documents and the words of a mailed credit note name the invoice, and ask for no money', async () => {
    const buyer = { name: 'Bob Oy', country: 'FI', email: 'bob@example.com' };
    const inv = (await call('POST', '/v1/finance/invoices', { seller: SELLER, buyer, lines: LINES })).data.invoice;
    const open = (await call('POST', `/v1/finance/invoices/${inv.id}/send`, { delivery_method: 'email' })).data.invoice;
    await call('POST', `/v1/finance/invoices/${inv.id}/mail`, {});
    expect(mails.at(-1)!.text).toMatch(/Eräpäivä|viitenumero/);
    const note = (await call('POST', `/v1/finance/invoices/${inv.id}/credit-note`, {})).data.invoice;
    await call('POST', `/v1/finance/invoices/${note.id}/send`, { delivery_method: 'email' });
    const r = await call('POST', `/v1/finance/invoices/${note.id}/mail`, {});
    expect(r.status, JSON.stringify(r.data)).toBe(200);
    const mail = mails.at(-1)!;
    const xml = mail.files.find((f) => f.filename.endsWith('.xml'))!.content.toString();
    expect(xml).toContain(`<OriginalInvoiceNumber>${open.invoiceNumber}</OriginalInvoiceNumber>`);
    expect(mail.text).toContain(`hyvittää laskua ${open.invoiceNumber}`);
    expect(mail.text).not.toMatch(/Eräpäivä|viitenumero/);
  });
});
