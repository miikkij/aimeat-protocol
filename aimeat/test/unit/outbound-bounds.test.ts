/**
 * @file test/unit/outbound-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a customer mail counts against, and the writes beside it (security review portion
 *   37): the daily allowance holds when sends run together, a company keeps its count when its
 *   organism changes, the node's shared address has a ceiling per account, a delivery mark leaves a
 *   payment alone, a block made while a first contact is settled stays, a company is shared only by an
 *   owner who is in the organism, invitations to organisms take no place of a contact invitation, and
 *   the sender cancels an open contact invitation.
 *   On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/outbound-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { afterEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import type { InvoiceRecord } from '../../src/models/finance-schemas.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { ensureContact, sendOutbound } from '../../src/services/outbound/outbound-service.js';
import { SHARED_SENDER_ALLOWANCES } from '../../src/services/outbound/internal/daily-limit.js';
import { listSendableCompanies, resolveSendingCompany } from '../../src/services/outbound/company-sender-access.js';
import { cancelContactInvitation, CONTACT_INVITE_MAX_PENDING_PER_INVITER, CONTACT_INVITE_MAX_PER_ADDRESS_DAY, createContactInvitation } from '../../src/services/contact/invitations.js';
import { InvitationUse } from '../../src/services/invitation/use.js';
import { settleFirstContact } from '../../src/services/contact/acceptance.js';
import { addContact } from '../../src/services/contact/contacts.js';
import { applyOverdue } from '../../src/services/finance/invoice-service.js';
import { inviteEmailHash } from '../../src/services/invitations.js';

requirePostgresWhenAsked('outbound-bounds');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'bounds-node';
const LIMIT = 4;
const cfg = (limit = LIMIT) => ({ nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: limit, connectionsEnabled: false, companySmtpPrivateHosts: [] }) as unknown as AimeatConfig;
const now = () => new Date().toISOString();
const fresh = (who = 'alice') => { const name = `${who}${randomUUID().slice(0, 8)}`; return { name, ghii: `${name}@${NODE}` }; };

/** A shared sender that takes a moment, so sends that start together are all on their way at once. */
const slowMail = (): { service: EmailService; sent: string[] } => {
  const sent: string[] = [];
  return { sent, service: { enabled: true, sendWithAttachments: async (to: string) => { await new Promise((r) => setTimeout(r, 20)); sent.push(to); return true; } } as unknown as EmailService };
};
afterEach(() => setActiveEmailService({ enabled: false } as unknown as EmailService));

const company = async (s: TestStorage, ownerGhii: string, organismId: string | null): Promise<CompanyRecord> => {
  const id = randomUUID();
  const row = {
    id, slug: `co-${id.slice(0, 12)}`, ownerGhii, name: 'Bakery', description: null, descriptionProvenanceId: null, organismId,
    frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId: null, vatId: null, streetAddress: null, postalCode: null, city: null,
    country: null, email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null, vatStatus: null,
    status: 'active', createdAt: now(), updatedAt: now(),
  } as unknown as CompanyRecord;
  await s.createCompany(row);
  return row;
};
const organism = async (s: TestStorage, creator: string): Promise<string> => {
  const id = randomUUID();
  await s.createOrganism({
    id, name: 'Guild', description: 'x', type: 'project', interests: [], creatorGhii: creator, createdBy: creator, owners: [creator],
    admins: [creator], members: [creator], agentGaiis: [], boardId: randomUUID(), joinPolicy: 'invite_only', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as never);
  return id;
};
const member = async (s: TestStorage, organismId: string, name: string) => s.createMembership({ id: randomUUID(), organismId, ghii: name, role: 'member', status: 'active', joinedAt: now() } as never);

const codes = (answers: PromiseSettledResult<unknown>[]) => answers.map((a) => (a.status === 'fulfilled' ? 'sent' : (a.reason as { code?: string }).code ?? String(a.reason))).sort();

describe.each(names)('what a customer mail counts against: %s', which => {
  it('sends that start together stop at the daily allowance, and the places left are still usable', async () => {
    const s = storageOf(which);
    const { ghii } = fresh();
    const mail = slowMail();
    setActiveEmailService(mail.service);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email: 'bob@example.com' });
    const send = () => sendOutbound(cfg(), s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' });

    // One goes first, so three places are left for the ten that start together.
    await send();
    const answers = codes(await Promise.allSettled(Array.from({ length: 10 }, send)));
    expect(mail.sent.length).toBeLessThanOrEqual(LIMIT);
    expect(answers.filter((a) => a === 'DAILY_LIMIT').length).toBe(10 - (mail.sent.length - 1));
    // One after another reaches the allowance exactly, and no place was lost to the refused ones.
    while (mail.sent.length < LIMIT) await send();
    await expect(send()).rejects.toMatchObject({ code: 'DAILY_LIMIT', statusCode: 429 });
    expect(mail.sent).toHaveLength(LIMIT);
  });

  it('a company keeps its count when its organism changes, and another company has its own', async () => {
    const s = storageOf(which);
    const { ghii } = fresh();
    const mail = slowMail();
    setActiveEmailService(mail.service);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email: 'bob@example.com' });
    const bakery = await company(s, ghii, null);
    const send = (companyId?: string) => sendOutbound(cfg(), s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.', ...(companyId ? { companyId } : {}) });
    for (let i = 0; i < LIMIT; i++) await send(bakery.id);
    await s.updateCompany({ ...bakery, organismId: randomUUID() });
    await expect(send(bakery.id)).rejects.toMatchObject({ code: 'DAILY_LIMIT' });
    expect(mail.sent).toHaveLength(LIMIT);
    // The other company's allowance is its own, as before.
    const cafe = await company(s, ghii, null);
    expect((await send(cafe.id)).status).toBe('sent');
  });

  it('the shared address stops one account over all its companies, and the refusal says what to do', async () => {
    const s = storageOf(which);
    const { ghii } = fresh();
    const other = fresh('carol');
    const mail = slowMail();
    setActiveEmailService(mail.service);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email: 'bob@example.com' });
    for (let i = 0; i < SHARED_SENDER_ALLOWANCES; i++) {
      const c = await company(s, ghii, null);
      expect((await sendOutbound(cfg(1), s, ghii, { companyId: c.id, contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' })).status).toBe('sent');
    }
    const eleventh = await company(s, ghii, null);
    const refused = await sendOutbound(cfg(1), s, ghii, { companyId: eleventh.id, contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' }).then(() => null, (e: { code: string; message: string }) => e);
    expect(refused).toMatchObject({ code: 'DAILY_LIMIT' });
    expect(refused!.message).toContain('mail server');
    expect(mail.sent).toHaveLength(SHARED_SENDER_ALLOWANCES);
    const theirs = await ensureContact(s, other.ghii, { name: 'Bob', email: 'bob@example.com' });
    expect((await sendOutbound(cfg(1), s, other.ghii, { contactId: theirs.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' })).status).toBe('sent');
  }, 60_000);

  it('a company is shared with an organism only while its owner is a member there', async () => {
    const s = storageOf(which);
    const alice = fresh(); const bob = fresh('bob'); const mallory = fresh('mallory');
    const guild = await organism(s, alice.name);
    await member(s, guild, alice.name);
    await member(s, guild, bob.name);
    const hers = await company(s, alice.ghii, guild);
    const planted = await company(s, mallory.ghii, guild);
    expect((await listSendableCompanies(s, bob.ghii)).map((c) => c.company.id)).toEqual([hers.id]);
    expect(await resolveSendingCompany(s, bob.ghii, planted.id)).toBeNull();
    expect(await resolveSendingCompany(s, bob.ghii, hers.id)).toMatchObject({ bookOwner: alice.ghii, via: 'organism' });
    // Mallory's own company stays usable to Mallory, and is shared from the day Mallory is a member.
    expect(await resolveSendingCompany(s, mallory.ghii, planted.id)).toMatchObject({ via: 'owner' });
    await member(s, guild, mallory.name);
    expect(await resolveSendingCompany(s, bob.ghii, planted.id)).toMatchObject({ bookOwner: mallory.ghii });
  });
});

describe.each(names)('writes that meet another write: %s', which => {
  it('a delivery mark and an overdue mark leave a payment made meanwhile alone', async () => {
    const s = storageOf(which);
    const { ghii } = fresh();
    const id = randomUUID();
    const row = {
      id, ownerGhii: ghii, organismId: null, type: 'invoice', creditsInvoiceId: null, status: 'sent', numberSeq: 1, invoiceNumber: '2026-1',
      seller: { name: 'Bakery', businessId: '1234567-1', iban: 'FI2112345600000785', bic: 'NDEAFIHH' }, buyer: { name: 'Bob' }, lines: [], currency: 'EUR', totalNetMinor: 100, totalVatMinor: 0, totalGrossMinor: 100,
      vatBreakdown: [], referenceNumber: '1232', paymentTermsDays: 14, invoiceDate: '2026-12-01', dueDate: '2026-12-15', deliveryMethod: 'email',
      sentAt: now(), deliveryStatus: null, operatorMessageId: null, finvoiceXmlKey: null, paidAt: null, paidTrackingCode: null, externalRef: null,
      fiscalYearId: null, notes: null, createdAt: now(), updatedAt: now(),
    } as unknown as InvoiceRecord;
    await s.createInvoice(row);
    // The buyer pays while the mail with the invoice is on its way.
    setActiveEmailService({ enabled: true, sendWithAttachments: async () => {
      await s.setInvoiceStatus(id, 'paid', { paidAt: '2026-12-10T00:00:00.000Z' });
      return true;
    } } as unknown as EmailService);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email: 'bob@example.com' });
    expect((await sendOutbound(cfg(), s, ghii, { contactId: contact.id, kind: 'transactional', invoiceId: id })).status).toBe('sent');
    expect(await s.getInvoice(id)).toMatchObject({ status: 'paid', paidAt: expect.stringContaining('2026-12-10'), deliveryStatus: 'delivered' });

    // The list marks an unpaid invoice overdue; one paid after the list was read stays paid.
    const second = randomUUID();
    await s.createInvoice({ ...row, id: second, numberSeq: 2, invoiceNumber: '2026-2', dueDate: '2020-01-01' });
    const readBeforePayment = (await s.getInvoice(second))!;
    await s.setInvoiceStatus(second, 'paid', { paidAt: '2026-12-10T00:00:00.000Z' });
    await applyOverdue(s, readBeforePayment);
    expect((await s.getInvoice(second))?.status).toBe('paid');
    await s.setInvoiceStatus(second, 'sent', {});
    expect((await applyOverdue(s, (await s.getInvoice(second))!)).status).toBe('overdue');
    expect((await s.getInvoice(second))?.status).toBe('overdue');
  });

  it('settling a first contact and a save in the address book do not write over a block', async () => {
    const s = storageOf(which);
    const alice = fresh(); const bob = fresh('bob'); const carol = fresh('carol');
    /** The owner blocks the sender right after the contact row was read. */
    const blockedAfterRead = new Proxy(s, { get: (t, p) => {
      if (p === 'getContact') return async (o: string, c: string) => {
        const read = await t.getContact(o, c);
        if (read?.state !== 'blocked') await t.setContactState(o, c, 'blocked');
        return read;
      };
      const v = Reflect.get(t, p) as unknown;
      return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(t) : v;
    } });
    const state = await settleFirstContact({ storage: blockedAfterRead, config: { membersSeeEachOther: false, nodeId: NODE } },
      { mailboxGhii: alice.ghii, senderGhii: carol.ghii, messageId: 'm-0', callerAccepts: () => true });
    expect((await s.getContact(alice.ghii, carol.ghii))?.state).toBe('blocked');
    expect(state).toBe('blocked');
    await s.createOwner({ name: bob.name, displayName: bob.name, publicKey: 'pk', roles: ['owner'], createdAt: now() } as never);
    await s.createGHII({ ghii: bob.ghii, username: bob.name, nodeId: NODE, ownerName: bob.name, displayName: bob.name, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() } as never);
    await expect(addContact(blockedAfterRead, cfg(), alice.ghii, { contact_id: bob.ghii })).rejects.toMatchObject({ code: 'BLOCKED' });
    expect((await s.getContact(alice.ghii, bob.ghii))?.state).toBe('blocked');
    await s.setContactState(alice.ghii, bob.ghii, 'pending');
    expect((await s.settleContactState(alice.ghii, bob.ghii, 'pending', 'm-1')).state).toBe('pending');
    expect((await s.settleContactState(alice.ghii, bob.ghii, 'accepted')).state).toBe('accepted');
    await s.setContactState(alice.ghii, bob.ghii, 'blocked');
    expect((await s.settleContactState(alice.ghii, bob.ghii, 'accepted', undefined, 'saved')).state).toBe('blocked');
    expect((await s.getContact(alice.ghii, bob.ghii))?.state).toBe('blocked');
    // The person who blocked lifts it themselves.
    await s.setContactState(alice.ghii, bob.ghii, 'accepted');
    expect((await s.getContact(alice.ghii, bob.ghii))?.state).toBe('accepted');
  });

  it('open invitations to organisms take no place of a contact invitation', async () => {
    const s = storageOf(which);
    const alice = fresh();
    const invite = async (organismId: string | null, i: number) => s.createInvitation({
      id: randomUUID(), tokenHash: randomUUID(), organismId, orgRole: 'member', type: 'link', workspaces: [], email: `p${i}-${alice.name}@example.com`,
      emailHash: inviteEmailHash(`p${i}-${alice.name}@example.com`), invitedBy: alice.name, provisionedOwner: null, message: null, status: 'pending',
      createdAt: now(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(), acceptedAt: null, acceptedBy: null, returnUrl: null, meta: null,
    } as never);
    const guild = await organism(s, alice.name);
    for (let i = 0; i < CONTACT_INVITE_MAX_PENDING_PER_INVITER; i++) await invite(guild, i);
    const input = { inviterName: alice.name, inviterDisplay: 'Alice', email: `first-${alice.name}@example.com` } as Parameters<typeof createContactInvitation>[2];
    expect((await createContactInvitation(s, cfg(), input)).invitation.organismId).toBeNull();
    for (let i = 0; i < CONTACT_INVITE_MAX_PENDING_PER_INVITER; i++) await invite(null, 1000 + i);
    await expect(createContactInvitation(s, cfg(), { ...input, email: `last-${alice.name}@example.com` }))
      .rejects.toMatchObject({ code: 'TOO_MANY_INVITES', message: expect.stringContaining('A place opens when') });
  }, 60_000);

  it('a cancelled contact invitation gives its place and its address back, five times a day for one address', async () => {
    const s = storageOf(which);
    const alice = fresh();
    const email = `carol-${alice.name}@example.com`;
    const send = (to = email) => createContactInvitation(s, cfg(), { inviterName: alice.name, email: to });
    const first = (await send()).invitation;
    // Fill the other places, so the refusal and the place that opens are about this one cancel.
    for (let i = 1; i < CONTACT_INVITE_MAX_PENDING_PER_INVITER; i++) {
      await s.createInvitation({ ...first, id: randomUUID(), tokenHash: randomUUID(), email: `p${i}-${alice.name}@example.com`, emailHash: inviteEmailHash(`p${i}-${alice.name}@example.com`) });
    }
    await expect(send(`dave-${alice.name}@example.com`)).rejects.toMatchObject({ status: 429, code: 'TOO_MANY_INVITES', message: expect.stringContaining('aimeat_contact_invite_cancel') });
    await expect(send()).rejects.toMatchObject({ status: 409, code: 'ALREADY_INVITED', message: expect.stringContaining('aimeat_contact_invite_cancel') });
    expect((await cancelContactInvitation(s, alice.name, { invitationId: first.id })).status).toBe('cancelled');
    expect((await s.getInvitation(first.id))?.status).toBe('cancelled');
    // By the address from here on: the open one is found among the cancelled ones.
    for (let sent = 2; sent <= CONTACT_INVITE_MAX_PER_ADDRESS_DAY; sent++) {
      const next = (await send()).invitation;
      expect((await cancelContactInvitation(s, alice.name, { email: ` ${email.toUpperCase()} ` })).id).toBe(next.id);
    }
    await expect(send()).rejects.toMatchObject({ status: 429, code: 'ADDRESS_INVITE_LIMIT' });
    // The limit is the pair's: another address, and another sender to this one, are not held by it.
    expect((await send(`dave-${alice.name}@example.com`)).invitation.status).toBe('pending');
    expect((await createContactInvitation(s, cfg(), { inviterName: fresh('bob').name, email })).invitation.status).toBe('pending');
  }, 60_000);

  it('only the sender cancels, only a contact invitation, and an accept at the same moment excludes the cancel', async () => {
    const s = storageOf(which);
    const alice = fresh();
    const bob = fresh('bob');
    const made = (await createContactInvitation(s, cfg(), { inviterName: alice.name, email: `erin-${alice.name}@example.com` })).invitation;
    const cancel = (who: string, which: { invitationId?: string; email?: string }) => cancelContactInvitation(s, who, which);
    await expect(cancel(bob.name, { invitationId: made.id })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(cancel(bob.name, { email: made.email! })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    await expect(cancel(alice.name, {})).rejects.toMatchObject({ status: 400, code: 'INVALID_INPUT' });
    const guild = await organism(s, alice.name);
    const orgs = { ...made, id: randomUUID(), tokenHash: randomUUID(), organismId: guild, meta: null };
    await s.createInvitation(orgs);
    await expect(cancel(alice.name, { invitationId: orgs.id })).rejects.toMatchObject({ status: 404, code: 'NOT_FOUND' });
    expect([(await s.getInvitation(made.id))?.status, (await s.getInvitation(orgs.id))?.status]).toEqual(['pending', 'pending']);

    for (let i = 0; i < 10; i++) {
      const id = randomUUID();
      await s.createInvitation({ ...made, id, tokenHash: randomUUID() });
      const use = new InvitationUse(s, id);
      const withdraw = () => cancel(alice.name, { invitationId: id }).then(() => 'cancelled', (e: { code?: string }) => e.code);
      const [taken, answer] = i % 2
        ? await Promise.all([use.take(), withdraw()])
        : await Promise.all([withdraw(), use.take()]).then(([a, t]) => [t, a] as const);
      expect(answer).toBe(taken ? 'INVALID_STATE' : 'cancelled');
      await use.finish(bob.name);
      expect((await s.getInvitation(id))?.status).toBe(taken ? 'accepted' : 'cancelled');
    }
  }, 60_000);
});
