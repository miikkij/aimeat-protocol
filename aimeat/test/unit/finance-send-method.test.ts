/**
 * @file test/unit/finance-send-method.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner approves each send, and has approved an invoice to go one way. An agent that wants
 *   to send it another way waits for a new approval; a new try the same way does not (Jouni, 2026-12-24).
 *
 *   SQLite in memory. The e-invoice operator and the mail transport are faked.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/finance-send-method.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { createDraft } from '../../src/services/finance/invoice-service.js';
import { deliverInvoice, listInvoicePage, readInvoice, sendInvoice, type InvoiceSummary } from '../../src/services/finance/invoice-requests.js';
import { mailInvoice, requireInvoiceMailApproved } from '../../src/services/outbound/invoice-mail.js';
import { clearSendRequest } from '../../src/services/finance/send-approval.js';
import { writeFinanceSettings } from '../../src/services/finance/finance-settings.js';
import { refreshDeliveryStatus } from '../../src/services/finance/finvoice-operator.js';

const operator = vi.hoisted(() => ({ submitted: 0, status: 'pending' }));
vi.mock('../../src/utils/url-validator.js', async (original) => ({
  ...await original<typeof import('../../src/utils/url-validator.js')>(),
  safeFetch: async (_url: string, init?: { method?: string }) => {
    if (init?.method === 'POST') { operator.submitted += 1; return new Response(JSON.stringify({ id: `msg-${operator.submitted}` })); }
    return new Response(JSON.stringify({ status: operator.status }));
  },
}));

const NODE = 'unit-method-001';

describe('an approval of an invoice send covers the way that was approved', () => {
  let storage: Storage & { close(): void | Promise<void> };
  let owner: string;
  let config: AimeatConfig;
  let mails: number;
  beforeAll(async () => { storage = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof storage; });
  afterAll(async () => { await storage.close(); });
  beforeEach(async () => {
    const name = `alice${randomUUID().slice(0, 8)}`;
    owner = `${name}@${NODE}`;
    await storage.createOwner({ name, displayName: 'Alice', publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() });
    config = {
      nodeId: NODE, baseUrl: 'http://localhost:40050', connectionsEnabled: false, outboundDailyLimit: 50,
      finvoiceOperator: 'rest', finvoiceOperatorUrl: 'https://operator.example', finvoiceOperatorApiKey: 'unit-key',
    } as unknown as AimeatConfig;
    operator.submitted = 0;
    operator.status = 'pending';
    mails = 0;
    setActiveEmailService({ enabled: true, sendWithAttachments: async () => { mails += 1; return true; } } as unknown as EmailService);
    await writeFinanceSettings(storage, owner, { sendWaitsForOwner: true });
  });

  const deps = () => ({ config, storage });
  const alice = () => ({ inPerson: true, principal: owner });
  const agent = () => ({ inPerson: false, principal: `claude#${owner}` });
  const code = (p: Promise<unknown>) => p.then(() => null, (e: { code?: string }) => e.code);
  const seller = { name: 'Alice Remontti', businessId: '3323553-5', vatId: 'FI33235535', iban: 'FI2112345600000785', bic: 'NDEAFIHH', country: 'FI' };
  const buyer = { name: 'Bob Oy', email: 'bob@example.test', einvoiceAddress: '003712345678', einvoiceOperator: '003721291126' };
  /** An invoice the owner has sent in person, one way. */
  const sentBy = async (method: 'finvoice' | 'email' | 'manual', to: Partial<typeof buyer> = buyer): Promise<InvoiceRecord> => {
    const draft = await createDraft(storage, owner, {
      seller, buyer: { name: 'Bob Oy', ...to }, lines: [{ description: 'Työ', quantityMilli: 1000, unit: 'h', unitPriceMinor: 10000, vatCodeId: 'fi-std-2550' }],
    });
    return (await sendInvoice(deps(), owner, draft.id, { delivery_method: method }, alice())).invoice;
  };
  const listed = async (id: string): Promise<InvoiceSummary> =>
    ((await listInvoicePage(storage, owner, { view: 'summary' })).invoices as InvoiceSummary[]).find((i) => i.id === id)!;
  const notices = async (): Promise<Array<{ title: string; body: string }>> =>
    (await storage.listMemory(owner, { prefix: 'notif.' })).map((r) => r.value as { type: string; title: string; body: string }).filter((n) => n.type === 'finance_send_request');

  it('approved by email: the agent\'s e-invoice waits, the owner is told, and the owner\'s approval sends it', async () => {
    const inv = await sentBy('email');
    const answer = await deliverInvoice(deps(), owner, inv.id, {}, agent());
    expect(operator.submitted).toBe(0);
    expect(answer.waiting_for_owner).toMatchObject({ approve_at: '/v1/profile?tab=pnl#pnl-invoices', request: { deliveryMethod: 'finvoice', requestedBy: `claude#${owner}` } });
    expect((await notices())[0]!.body).toContain(inv.invoiceNumber!);
    expect((await listed(inv.id)).sendRequest).toMatchObject({ deliveryMethod: 'finvoice', changed: [] });
    expect((await readInvoice(deps(), owner, inv.id)).send_request).toMatchObject({ deliveryMethod: 'finvoice' });

    const done = await deliverInvoice(deps(), owner, inv.id, {}, alice());
    expect(done.waiting_for_owner).toBeUndefined();
    expect(operator.submitted).toBe(1);
    expect((await listed(inv.id)).sendRequest).toBeUndefined();
  });

  it('approved as an e-invoice: a new try the same way does not wait, and a mail does', async () => {
    const inv = await sentBy('finvoice');
    operator.status = 'rejected';
    await refreshDeliveryStatus(config, storage, inv);
    expect((await deliverInvoice(deps(), owner, inv.id, {}, agent())).waiting_for_owner).toBeUndefined();
    expect(operator.submitted).toBe(2);

    const mail = await mailInvoice(deps(), owner, inv.id, agent().principal, agent());
    expect(mail.waiting_for_owner?.request).toMatchObject({ deliveryMethod: 'email' });
    expect(mails).toBe(0);
  });

  it('both ways approved: the agent uses either one, also after the invoice went the other way', async () => {
    const inv = await sentBy('finvoice');
    operator.status = 'rejected';
    await refreshDeliveryStatus(config, storage, inv);
    await mailInvoice(deps(), owner, inv.id, owner, alice());
    expect(mails).toBe(1);
    expect((await storage.getInvoice(inv.id))!.deliveryMethod).toBe('email');

    expect((await deliverInvoice(deps(), owner, inv.id, { again: true }, agent())).waiting_for_owner).toBeUndefined();
    expect(operator.submitted).toBe(2);
    expect((await mailInvoice(deps(), owner, inv.id, agent().principal, agent())).waiting_for_owner).toBeUndefined();
    expect(mails).toBe(2);
  });

  it('a mail with the invoice through the mail tool waits the same way, until the owner has mailed it', async () => {
    const inv = await sentBy('manual');
    expect(await code(requireInvoiceMailApproved(deps(), owner, inv.id, agent()))).toBe('INVOICE_APPROVAL_REQUIRED');
    expect((await listed(inv.id)).sendRequest).toMatchObject({ deliveryMethod: 'email' });
    await mailInvoice(deps(), owner, inv.id, owner, alice());
    expect((await listed(inv.id)).sendRequest).toBeUndefined();
    expect(await code(requireInvoiceMailApproved(deps(), owner, inv.id, agent()))).toBeNull();
  });

  it('a send that cannot go is refused and never put up for approval', async () => {
    const inv = await sentBy('manual', {});
    expect(await code(deliverInvoice(deps(), owner, inv.id, {}, agent()))).toBe('MISSING_EINVOICE_ADDRESS');
    expect(await code(mailInvoice(deps(), owner, inv.id, agent().principal, agent()))).toBe('MISSING_EMAIL');
    expect((await listed(inv.id)).sendRequest).toBeUndefined();
    expect(await notices()).toEqual([]);
  });

  it('a declined way still waits at the next try, and the approved way still goes', async () => {
    const inv = await sentBy('email');
    await deliverInvoice(deps(), owner, inv.id, {}, agent());
    expect(await clearSendRequest(storage, owner, 'invoice', inv.id)).toBe(true);
    expect((await deliverInvoice(deps(), owner, inv.id, {}, agent())).waiting_for_owner).toBeDefined();
    expect((await mailInvoice(deps(), owner, inv.id, agent().principal, agent())).waiting_for_owner).toBeUndefined();
    expect(operator.submitted).toBe(0);
    expect(mails).toBe(1);
  });

  it('with no approval of each send, an agent sends it any way at once, as before', async () => {
    await writeFinanceSettings(storage, owner, { sendWaitsForOwner: false });
    const inv = await sentBy('manual');
    expect((await mailInvoice(deps(), owner, inv.id, agent().principal, agent())).waiting_for_owner).toBeUndefined();
    expect((await deliverInvoice(deps(), owner, inv.id, {}, agent())).waiting_for_owner).toBeUndefined();
    expect(await code(requireInvoiceMailApproved(deps(), owner, inv.id, agent()))).toBeNull();
    expect([mails, operator.submitted]).toEqual([1, 1]);
  });
});
