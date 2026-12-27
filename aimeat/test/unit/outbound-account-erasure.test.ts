/**
 * @file test/unit/outbound-account-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an outbound mail stores while the account it is made for is erased (security review
 *   portion 51, change-prover; services/outbound/sender-account.ts), on both storage providers:
 *   - a contact saved for a quote, an invoice, a reminder, a signing link or the address book is not
 *     kept after the erasure, whoever holds the name by then;
 *   - a log row of a mail that was on its way goes, sent or not, and nothing leaves for an account that
 *     is gone before the mail;
 *   - the owner of the book and the sender are two accounts: each erasure leaves its own result;
 *   - rows written beside the erasure's transaction go in the sweep after it.
 *   And that ordinary sends, refused sends, the daily limit and the two storage methods work as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/outbound-account-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial. With an account whose profile alone was deleted, and a visitor.
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, NODE, now, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { ensureContact, sendOutbound, recordBounce } from '../../src/services/outbound/outbound-service.js';
import { requireSenderAccount } from '../../src/services/outbound/sender-account.js';
import { addContact } from '../../src/services/contact/contacts.js';
import { inviteEmailHash } from '../../src/services/invitations.js';
import { sha256Hex } from '../../src/services/docsign/statement.js';
import { createRequestAndMail } from '../../src/services/docsign/email-link-mail.js';
import { listRequests } from '../../src/services/docsign/records.js';
import { createQuoteDraft } from '../../src/services/quotes/quote-service.js';
import { sendQuote, mailQuote } from '../../src/services/quotes/quote-requests.js';
import { createDraft, send as sendInvoice } from '../../src/services/finance/invoice-service.js';
import { ensureVatCodesSeeded, resetVatSeedCache } from '../../src/services/finance/vat-codes.js';
import { mailInvoice } from '../../src/services/outbound/invoice-mail.js';
import { sendReminder, writeReminderText } from '../../src/services/payment-reminders/reminders.js';
import type { AiProvenanceRecordRow } from '../../src/storage/interface.js';

requirePostgresWhenAsked('outbound-account-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, docsignEnabled: true, aiProvenance: true };
beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) {
    const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey);
    // The process stores the VAT codes once, in the first database that asks; here there are two.
    resetVatSeedCache(); await ensureVatCodesSeeded(storageOf(n));
  }
});

/** The node's mail service: `sent` lists the addresses, and `during` runs while a mail is on its way. */
function mailer(during: () => Promise<void> = async () => undefined, delivered = true): string[] {
  const sent: string[] = [];
  setActiveEmailService({ enabled: true, sendWithAttachments: async (to: string) => { await during(); sent.push(to); return delivered; } } as unknown as EmailService);
  return sent;
}
afterEach(() => { setActiveEmailService({ enabled: false } as unknown as EmailService); });

const as = (s: TestStorage, name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: ['*'] }, NODE, s);
const erase = async (s: TestStorage, name: string) => { await eraseOwner(s, NODE, name, config); };
const register = async (s: TestStorage, name: string): Promise<void> => {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};
/** Run `act` once, just before the first call of `method` that `match` accepts. `undo` puts the method back. */
const onceBefore = (s: TestStorage, method: string, act: () => Promise<void>, match: (a: unknown[]) => boolean = () => true) => {
  const o = s as unknown as Record<string, unknown>;
  const real = (o[method] as (...a: unknown[]) => Promise<unknown>).bind(s);
  const state = { ran: false, undo: () => { delete o[method]; } };
  o[method] = async (...a: unknown[]) => { if (!state.ran && match(a)) { state.ran = true; await act(); } return real(...a); };
  return state;
};
/** What stands under a name in the address book and the send log. */
const left = async (s: TestStorage, ghii: string) => ({
  contacts: (await s.listOutboundContacts({ ownerGhii: ghii })).map((c) => `${c.name} ${c.email}`),
  log: (await s.listOutboundMessages({ ownerGhii: ghii })).map((m) => m.subject),
});
const NOTHING = { contacts: [], log: [] };

const party = { address: 'Street 1', postalCode: '00100', city: 'Helsinki', country: 'FI' };
const carol = { name: 'Carol Customer', email: 'carol@example.com', ...party };
const seller = { name: 'Alice Oy', ...party };
const lines = [{ description: 'Work', quantityMilli: 1000, unit: 'h', unitPriceMinor: 1000, vatCodeId: 'fi-std-2550' }];
const quote = (s: TestStorage, p: People) => createQuoteDraft(s, p.aliceGhii, { title: 'Roof', seller, buyer: carol, lines } as never);

/** An overdue invoice with a reminder that waits to be sent, and its number. */
async function overdueInvoice(s: TestStorage, p: People): Promise<string> {
  const draft = await createDraft(s, p.aliceGhii, { seller: { ...seller, iban: 'FI2112345600000785' }, buyer: carol, lines } as never);
  const row = await sendInvoice(s, p.aliceGhii, draft.id, 'email');
  const id = randomUUID();
  await s.createInvoice({ ...row, id, numberSeq: 2, invoiceNumber: '2026-2', dueDate: '2020-01-01' });
  await writeReminderText({ config, storage: s }, p.aliceGhii, id, { message: 'Please pay the invoice.' }, 'owner');
  return id;
}

/** Each way the code saves a contact for somebody: what it needs first, and the call. */
const makers: Record<string, (s: TestStorage, p: People) => Promise<() => Promise<unknown>>> = {
  'a quote sent': async (s, p) => {
    const q = await quote(s, p);
    return () => sendQuote({ config, storage: s }, p.aliceGhii, q.id, { principal: p.aliceGhii, inPerson: true });
  },
  'a quote mailed again': async (s, p) => {
    const q = await quote(s, p);
    mailer(async () => undefined, false);
    await sendQuote({ config, storage: s }, p.aliceGhii, q.id, { principal: p.aliceGhii, inPerson: true });
    await s.deleteOutboundRecordsOf(p.aliceGhii, now());
    return () => mailQuote({ config, storage: s }, p.aliceGhii, q.id, p.aliceGhii);
  },
  'an invoice mailed': async (s, p) => {
    const id = await overdueInvoice(s, p);
    return () => mailInvoice({ config, storage: s }, p.aliceGhii, id, p.aliceGhii);
  },
  'a payment reminder': async (s, p) => {
    const id = await overdueInvoice(s, p);
    return () => sendReminder({ config, storage: s }, p.aliceGhii, id, { principal: p.aliceGhii, inPerson: true });
  },
  'a signing link': async (s, p) => () => createRequestAndMail({ config, storage: s }, as(s, p.alice), {
    title: 'Agreement', document: { sha256: sha256Hex(p.alice), name: 'contract.pdf', size: 10 }, parties: [p.aliceGhii], emailParties: [{ email: carol.email, name: carol.name }],
  }),
};
const book = { 'a person added to the address book': async (s: TestStorage, p: People) => () => addContact(s, config, p.aliceGhii, { name: carol.name, email: carol.email }) };
const savers: typeof makers = { ...makers, ...book };

describe.each(names)('%s', (which) => {
  describe.each(Object.keys(savers))('%s', (what) => {
    const ready = async () => {
      const s = storageOf(which);
      const p = await people(s);
      const run = await savers[what as keyof typeof savers](s, p);
      return { s, p, run, sent: mailer() };
    };

    it('the account erased right before the contact is stored: no contact, no log row, no mail', async () => {
      const { s, p, run, sent } = await ready();
      const beside = onceBefore(s, 'createOutboundContact', () => erase(s, p.alice));
      try { await run().catch((e: { code?: string }) => { if (!e.code) throw e; }); } finally { beside.undo(); }
      expect(beside.ran).toBe(true);
      expect(sent).toEqual([]);
      await register(s, p.alice);
      expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
    });

    it('the name registered again before the contact is stored: nothing is saved for the next holder', async () => {
      const { s, p, run, sent } = await ready();
      const beside = onceBefore(s, 'createOutboundContact', async () => { await erase(s, p.alice); await register(s, p.alice); });
      try { await run().catch((e: { code?: string }) => { if (!e.code) throw e; }); } finally { beside.undo(); }
      expect(beside.ran).toBe(true);
      expect(sent).toEqual([]);
      expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
      expect(await listRequests({ config, storage: s }, as(s, p.alice))).toEqual([]);
    });

    it('the account erased before anything is read for it: refused, and nothing is stored', async () => {
      const { s, p, run, sent } = await ready();
      await erase(s, p.alice);
      await expect(run()).rejects.toMatchObject({ code: 'ACCOUNT_GONE' });
      expect(sent).toEqual([]);
      expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
    });
  });

  describe.each(Object.keys(makers))('%s, the mail', (what) => {
    it.each(['sent', 'refused by the mail server'] as const)('the account erased while it is on its way, and it is %s: no log row and no contact', async (outcome) => {
      const s = storageOf(which);
      const p = await people(s);
      const run = await makers[what]!(s, p);
      const sent = mailer(() => erase(s, p.alice), outcome === 'sent');
      await run().catch((e: { code?: string }) => { if (!e.code) throw e; });
      expect(sent).toEqual([carol.email]);
      await register(s, p.alice);
      expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
    });

    it('use kept: it leaves, with one contact and one log row in the seller\'s own name', async () => {
      const s = storageOf(which);
      const p = await people(s);
      const run = await makers[what]!(s, p);
      const sent = mailer();
      await run();
      expect(sent).toEqual([carol.email]);
      expect((await left(s, p.aliceGhii)).contacts).toEqual([`${carol.name} ${carol.email}`]);
      expect(await s.listOutboundMessages({ ownerGhii: p.aliceGhii })).toMatchObject([{ status: 'sent', sentBy: p.aliceGhii }]);
    });
  });

  // A signing link is not here: its sender is a party, and a party needs a profile.
  it.each(Object.keys(savers).filter((k) => k !== 'a signing link'))('use kept, the profile alone deleted and the account not: %s', async (what) => {
    const s = storageOf(which);
    const p = await people(s);
    const act = await savers[what]!(s, p);
    await s.deleteGHII(p.aliceGhii);
    const sent = mailer();
    await act();
    expect((await left(s, p.aliceGhii)).contacts).toEqual([`${carol.name} ${carol.email}`]);
    if (what in makers) expect(sent).toEqual([carol.email]);
  });

  it('use kept: a person of another node, signed in here, saves a contact', async () => {
    const s = storageOf(which);
    const visitor = `erin${randomUUID().slice(0, 8)}@node-two@${NODE}`;
    const account = await requireSenderAccount(s, visitor);
    await ensureContact(s, visitor, { name: carol.name, email: carol.email }, account);
    expect((await left(s, visitor)).contacts).toEqual([`${carol.name} ${carol.email}`]);
  });

  it('the account erased while the message is composed: ACCOUNT_GONE, and nothing leaves', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const sent = mailer();
    const c = await ensureContact(s, p.aliceGhii, carol);
    const beside = onceBefore(s, 'getMemory', () => erase(s, p.alice), (a) => a[1] === 'outbound.sender');
    try {
      await expect(sendOutbound(config, s, p.aliceGhii, { contactId: c.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' }))
        .rejects.toMatchObject({ code: 'ACCOUNT_GONE', statusCode: 410 });
    } finally { beside.undo(); }
    expect(beside.ran).toBe(true);
    expect(sent).toEqual([]);
    expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
  });

  it('a send refused for a stopped address keeps its log row, and keeps none for an account that is gone', async () => {
    const s = storageOf(which);
    const p = await people(s);
    let c = await ensureContact(s, p.aliceGhii, carol);
    for (let i = 0; i < 3; i++) c = await recordBounce(s, c);
    const send = () => sendOutbound(config, s, p.aliceGhii, { contactId: c.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' });
    const refused = await send().then(() => null, (e: { code: string; details?: { message_id: string } }) => e);
    expect(refused?.code).toBe('SUPPRESSED');
    expect((await s.listOutboundMessages({ ownerGhii: p.aliceGhii })).map((m) => m.id)).toEqual([refused!.details!.message_id]);
    const beside = onceBefore(s, 'createOutboundMessage', () => erase(s, p.alice));
    try { await expect(send()).rejects.toMatchObject({ code: 'ACCOUNT_GONE', details: undefined }); } finally { beside.undo(); }
    expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
  });

  describe('a mail sent as another person\'s company', () => {
    /** Alice's company in an organism bob belongs to; bob sends through it, to a contact in alice's book. */
    const shared = async () => {
      const s = storageOf(which);
      const p = await people(s);
      const org = `org-${randomUUID().slice(0, 8)}`;
      for (const [ghii, role] of [[p.alice, 'member'], [p.bob, 'creator']] as const) {
        await s.createMembership({ id: randomUUID(), organismId: org, ghii, role, status: 'active', joinedAt: now() } as never);
      }
      const company = randomUUID();
      await s.createCompany({
        id: company, slug: `co-${company.slice(0, 12)}`, ownerGhii: p.aliceGhii, name: 'Bakery', description: null, descriptionProvenanceId: null, organismId: org,
        frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId: null, vatId: null, streetAddress: null, postalCode: null, city: null,
        country: null, email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
        status: 'active', createdAt: now(), updatedAt: now(),
      } as never);
      const agent = `writer#${p.bobGhii}`;
      await s.createAgent({ name: 'writer', owner: p.bob, gaii: agent, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: ['*'], createdAt: now(), lastSeen: now() } as never);
      const c = await ensureContact(s, p.aliceGhii, carol);
      const send = () => sendOutbound(config, s, p.bobGhii, { principal: agent, companyId: company, contactId: c.id, kind: 'transactional', subject: 'Buns', body: 'Fresh.' });
      return { s, p, agent, send };
    };

    it('use kept: the row is in the company owner\'s book with bob as the sender, and the record of the AI text is bob\'s', async () => {
      const { s, p, agent, send } = await shared();
      mailer();
      const out = await send();
      expect(await s.listOutboundMessages({ ownerGhii: p.aliceGhii })).toMatchObject([{ id: out.log.id, status: 'sent', sentBy: p.bobGhii }]);
      expect(await s.getAiProvenance(out.aiProvenanceId!)).toMatchObject({ ownerGhii: p.bobGhii, principal: agent });
    });

    it('the owner of the book erased while it is on its way: the message is answered as sent, and its row goes', async () => {
      const { s, p, agent, send } = await shared();
      const sent = mailer(() => erase(s, p.alice));
      const out = await send();
      expect(sent).toEqual([carol.email]);
      await register(s, p.alice);
      expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
      expect(await s.getAiProvenance(out.aiProvenanceId!), 'bob is still here').toMatchObject({ ownerGhii: p.bobGhii, principal: agent });
    });

    it('the sender erased while it is on its way: the row stays in the owner\'s book, and the record of the AI text loses the name', async () => {
      const { s, p, send } = await shared();
      mailer(() => erase(s, p.bob));
      const out = await send();
      expect((await s.listOutboundMessages({ ownerGhii: p.aliceGhii })).map((m) => m.id)).toEqual([out.log.id]);
      const row = (await s.getAiProvenance(out.aiProvenanceId!))!;
      expect(row.ownerGhii).toMatch(/^erased:/);
      expect(row.principal).toBe(row.ownerGhii);
      expect((await s.listAiProvenance({ ownerGhii: p.bobGhii })).items).toEqual([]);
    });

    it('the sender erased before it leaves: refused, and nothing leaves in their name', async () => {
      const { s, p, send } = await shared();
      const sent = mailer();
      const beside = onceBefore(s, 'markOutboundContactMailed', async () => undefined);
      const composing = onceBefore(s, 'countOutboundMessagesSince', () => erase(s, p.bob));
      try { await expect(send()).rejects.toMatchObject({ code: 'ACCOUNT_GONE' }); } finally { composing.undo(); beside.undo(); }
      expect(composing.ran).toBe(true);
      expect(beside.ran, 'the contact is not marked as mailed').toBe(false);
      expect(sent).toEqual([]);
    });
  });

  it('a message to a recipient\'s inbox, the sender erased meanwhile: their copy and the acceptances go, the recipient keeps the message', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const email = `bob-${randomUUID().slice(0, 8)}@example.com`;
    const at = now();
    await s.updateGHII(p.bobGhii, { notificationEmail: email, emailHash: inviteEmailHash(email), emailVerifiedAt: at } as never);
    const c = await ensureContact(s, p.aliceGhii, { name: 'Bob', email });
    expect(c.ghii, 'the contact is linked to bob').toBe(p.bobGhii);
    const send = () => sendOutbound(config, s, p.aliceGhii, { contactId: c.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' });
    const texts = async (owner: string) => (await s.listInbox(owner, {})).messages.map((m) => m.body);

    const first = await send();
    expect(first.channel).toBe('inbox');
    expect((await s.getContact(p.aliceGhii, p.bobGhii))?.state, 'use kept').toBe('accepted');
    await s.settleContactState(p.bobGhii, p.aliceGhii, 'accepted');

    // The recipient's copy is the last thing the message stores; the erasure lands before the log row.
    const beside = onceBefore(s, 'createDirectMessage', () => erase(s, p.alice), (a) => (a[0] as { ownerGhii: string }).ownerGhii === p.aliceGhii);
    let out: Awaited<ReturnType<typeof send>>;
    try { out = await send(); } finally { beside.undo(); }
    expect(beside.ran).toBe(true);
    expect(out!.status).toBe('sent');
    expect(await s.getContact(p.aliceGhii, p.bobGhii)).toBeFalsy();
    // The message waits in bob's requests, as one sent before the erasure does; the name is not accepted.
    expect((await s.getContact(p.bobGhii, p.aliceGhii))?.state).not.toBe('accepted');
    expect((await texts(p.bobGhii)).some((t) => t.includes('Hi.'))).toBe(true);
    expect(await texts(p.aliceGhii)).toEqual([]);
    expect((await s.listConversations(p.aliceGhii))).toEqual([]);
    expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
  });

  it('rows written beside the erasure\'s transaction go in the sweep after it, and the next holder\'s stay', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const stated = (id: string, at = now()): AiProvenanceRecordRow => ({ id, ownerGhii: p.aliceGhii, principal: p.star, contentHash: `sha256:${id}`, generatedAt: at, createdAt: at, record: { spec: 'x' } } as never);
    const late = randomUUID();
    const cascade = s.deleteOwner.bind(s);
    s.deleteOwner = async (name: string) => {
      const done = await cascade(name);
      const at = now();
      await s.createOutboundContact({ id: randomUUID(), ownerGhii: p.aliceGhii, name: carol.name, email: carol.email, emailHash: inviteEmailHash(carol.email), ghii: null, tags: [], links: [], relation: null, optedOut: false, optOutAt: null, optOutBy: null, optOutToken: randomUUID(), bounceCount: 0, suppressedAt: null, notes: null, createdAt: at, updatedAt: at });
      await s.createOutboundMessage({ id: randomUUID(), ownerGhii: p.aliceGhii, organismId: null, companyId: null, sentBy: p.aliceGhii, contactId: 'c', channel: 'email', kind: 'transactional', subject: 'Late', templateId: null, status: 'sent', error: null, invoiceId: null, createdAt: at });
      await s.createAiProvenance(stated(late));
      return done;
    };
    try {
      const out = await eraseOwner(s, NODE, p.alice, config);
      expect(out.nameReservedFor).toBeUndefined();
      expect(out.deletionLog).toEqual(expect.arrayContaining(['outbound_after_commit:2', 'provenance_after_commit:1']));
    } finally { delete (s as { deleteOwner?: unknown }).deleteOwner; }
    expect(await left(s, p.aliceGhii)).toEqual(NOTHING);
    expect((await s.getAiProvenance(late))!.ownerGhii).toMatch(/^erased:/);
    await register(s, p.alice);
    const mine = await ensureContact(s, p.aliceGhii, carol, await requireSenderAccount(s, p.aliceGhii));
    expect((await s.getOutboundContact(mine.id))?.ownerGhii).toBe(p.aliceGhii);
  });

  it('use kept: the daily limit counts the same, and a mail that did not leave names its log row', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const small = { ...config, outboundDailyLimit: 2 };
    const c = await ensureContact(s, p.aliceGhii, carol);
    const send = () => sendOutbound(small, s, p.aliceGhii, { contactId: c.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' });
    mailer(async () => undefined, false);
    const failed = await send().then(() => null, (e: { code: string; details?: { message_id: string } }) => e);
    expect(failed?.code).toBe('SEND_FAILED');
    expect((await s.listOutboundMessages({ ownerGhii: p.aliceGhii })).map((m) => m.id)).toEqual([failed!.details!.message_id]);
    mailer();
    await send(); await send();
    await expect(send()).rejects.toMatchObject({ code: 'DAILY_LIMIT' });
  });
});
