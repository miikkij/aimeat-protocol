/**
 * @file test/unit/late-writes-after-erasure.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writes that land while an account is erased, or after it, on both storage providers
 *   (security review, items 51.3 and 51.4):
 *   - the send log of another person's company names a pseudonym for a member who erased their account,
 *     in the rows written before the erasure, beside it and after it;
 *   - a direct or group message whose sender or recipient is erased meanwhile leaves no mailbox copy and
 *     no contact under the freed name, and the recipient has not accepted the next holder of the name;
 *   - an old contact save that ends late leaves the contact the next holder of the name saved;
 *   - a copy that waits for the home of an erased member account goes, and the next holder's stays;
 *   - and the ordinary send, message, save and copy are stored as before.
 *   The two writes really overlap: one of them is held open by a promise while the other runs. The steps
 *   of the erasure after its commit are in erasure-late-steps.test.ts.
 * @usage cd aimeat && pnpm exec vitest run test/unit/late-writes-after-erasure.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review, items 51.3 and 51.4).
 */
import { describe, it, expect, beforeAll, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, settledOrWaiting, NODE, now, type People, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { ensureContact, sendOutbound } from '../../src/services/outbound/outbound-service.js';
import { requireSenderAccount } from '../../src/services/outbound/sender-account.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { sendGroupMessage } from '../../src/services/message-group/group.js';
import { addContact } from '../../src/services/contact/contacts.js';
import { forwardToHome } from '../../src/services/federation/member-account/forward-home.js';
import { OUTBOX_NS } from '../../src/services/federation/work/outbox.js';
import type { OutboundMessageRecord } from '../../src/models/outbound-schemas.js';
import type { DirectMessageRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('late-writes-after-erasure');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config: AimeatConfig = { ...loadConfig({}).config, nodeId: NODE, aiProvenance: true };
const PSEUDONYM = /^erased:[0-9a-f]{24}(\.\d+)?$/;
const carol = { name: 'Carol Customer', email: 'carol@example.com' };

beforeAll(async () => {
  setThisNodeId(NODE);
  for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); }
});
afterEach(() => { setActiveEmailService({ enabled: false } as unknown as EmailService); });

const mailer = (delivered = true) => setActiveEmailService({ enabled: true, sendWithAttachments: async () => delivered } as unknown as EmailService);
const erase = (s: TestStorage, name: string) => eraseOwner(s, NODE, name, config);
const register = async (s: TestStorage, name: string): Promise<void> => {
  const at = now();
  await s.createOwner({ name, displayName: 'Dave', publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'Dave', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
};

/** Alice's company in an organism bob belongs to, a customer in alice's book, and bob's send through it. */
async function company(s: TestStorage, p: People) {
  const org = `org-${randomUUID().slice(0, 8)}`;
  for (const [ghii, role] of [[p.alice, 'member'], [p.bob, 'creator']] as const) {
    await s.createMembership({ id: randomUUID(), organismId: org, ghii, role, status: 'active', joinedAt: now() } as never);
  }
  const id = randomUUID();
  await s.createCompany({
    id, slug: `co-${id.slice(0, 12)}`, ownerGhii: p.aliceGhii, name: 'Bakery', description: null, descriptionProvenanceId: null, organismId: org,
    frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId: null, vatId: null, streetAddress: null, postalCode: null, city: null,
    country: null, email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null,
    status: 'active', createdAt: now(), updatedAt: now(),
  } as never);
  const c = await ensureContact(s, p.aliceGhii, carol);
  const as = (ghii: string, subject: string) => sendOutbound(config, s, ghii, { companyId: id, contactId: c.id, kind: 'transactional', subject, body: 'Fresh.' });
  return { as, log: async () => (await s.listOutboundMessages({ ownerGhii: p.aliceGhii })).sort((a, b) => a.subject.localeCompare(b.subject)) };
}

/** Everything that stands under a name in Messages: the copies, the threads and the contacts. */
const mailbox = async (s: TestStorage, ghii: string) => ({
  threads: (await s.listConversations(ghii)).length, inbox: (await s.listInbox(ghii, {})).messages.length, contacts: (await s.listContacts(ghii)).length,
});
const EMPTY = { threads: 0, inbox: 0, contacts: 0 };
const isCopyOf = (ghii: string) => (a: unknown[]) => (a[0] as DirectMessageRecord).ownerGhii === ghii;
const ctx = (s: TestStorage) => ({ config, storage: s, peers: new Map() });

describe.each(names)('%s', (which) => {
  const start = async () => { const s = storageOf(which); return { s, p: await people(s) }; };

  describe('the send log of another person\'s company', () => {
    it('the rows of a member who erased their account name a pseudonym, and nothing else of them changes', async () => {
      const { s, p } = await start();
      mailer();
      const { as, log } = await company(s, p);
      await as(p.bobGhii, 'by bob'); await as(p.aliceGhii, 'by alice');
      const before = await log();
      expect(before.map((m) => m.sentBy), 'use kept: the log names who sent it').toEqual([p.aliceGhii, p.bobGhii]);
      await erase(s, p.bob);
      const [byAlice, byBob] = await log();
      expect(byAlice).toEqual(before[0]);
      expect(byBob!.sentBy).toMatch(PSEUDONYM);
      expect({ ...byBob, sentBy: null }).toEqual({ ...before[1], sentBy: null });
      await register(s, p.bob);
      expect(await s.countOutboundMessages({ ownerGhii: p.aliceGhii, sentBy: p.bobGhii }), 'the next holder sent none of them').toBe(0);
    });

    it.each(['sent', 'refused by the mail server'] as const)('the member erased right before the row of a mail that was %s is stored: the row names a pseudonym', async (outcome) => {
      const { s, p } = await start();
      mailer(outcome === 'sent');
      const { as, log } = await company(s, p);
      const held = holdFirst(s, 'createOutboundMessage', 'before', (a) => (a[0] as OutboundMessageRecord).sentBy === p.bobGhii);
      const sending = as(p.bobGhii, 'late').then((r) => r.status, (e: { code: string }) => e.code);
      await held.began;
      await erase(s, p.bob);
      held.release();
      expect(await sending).toBe(outcome === 'sent' ? 'sent' : 'SEND_FAILED');
      held.restore();
      const rows = await log();
      expect(rows.map((m) => [m.subject, m.status])).toEqual([['late', outcome === 'sent' ? 'sent' : 'failed']]);
      expect(rows[0]!.sentBy).toMatch(PSEUDONYM);
    });

    it('the row stored between the erasure\'s deletes and its commit names a pseudonym', async () => {
      const { s, p } = await start();
      mailer();
      const { as, log } = await company(s, p);
      const row = holdFirst(s, 'createOutboundMessage', 'before', (a) => (a[0] as OutboundMessageRecord).sentBy === p.bobGhii);
      const sending = as(p.bobGhii, 'beside');
      await row.began;
      const cascade = holdFirst(s, 'deleteOwner', 'after');
      const erased = erase(s, p.bob);
      await cascade.began;
      row.release();
      await settledOrWaiting(sending);
      cascade.release();
      expect((await sending).status).toBe('sent');
      expect((await erased).nameReservedFor).toBeUndefined();
      row.restore(); cascade.restore();
      expect((await log()).map((m) => m.sentBy)).toEqual([expect.stringMatching(PSEUDONYM)]);
    });
  });

  describe('a direct message', () => {
    const send = (s: TestStorage, from: string, to: string, body = 'Hi.') => sendDirectMessage(ctx(s), { senderGhii: from, recipientGhii: to, body, sendLimit: 'exempt' });

    it('use kept: both sides have their copy, the sender has accepted the recipient, and the recipient is asked', async () => {
      const { s, p } = await start();
      const sent = await send(s, p.aliceGhii, p.bobGhii);
      expect(sent).toMatchObject({ ok: true, awaitingApproval: true });
      expect(await mailbox(s, p.aliceGhii)).toEqual({ threads: 1, inbox: 0, contacts: 1 });
      expect(await mailbox(s, p.bobGhii)).toEqual({ threads: 1, inbox: 1, contacts: 1 });
      expect((await s.getContact(p.aliceGhii, p.bobGhii))?.state).toBe('accepted');
      expect((await s.getContact(p.bobGhii, p.aliceGhii))?.state).toBe('pending');
    });

    it('the sender erased before their copy is stored: nothing stands under the name, and the recipient has the message', async () => {
      const { s, p } = await start();
      const held = holdFirst(s, 'createDirectMessage', 'before', isCopyOf(p.aliceGhii));
      const sending = send(s, p.aliceGhii, p.bobGhii);
      await held.began;
      await erase(s, p.alice);
      held.release();
      expect((await sending).ok).toBe(true);
      held.restore();
      expect(await mailbox(s, p.aliceGhii)).toEqual(EMPTY);
      expect((await s.listInbox(p.bobGhii, {})).messages.map((m) => m.body)).toEqual(['Hi.']);
    });

    it('the copy stored between the erasure\'s deletes and its commit does not stay', async () => {
      const { s, p } = await start();
      const copy = holdFirst(s, 'createDirectMessage', 'before', isCopyOf(p.aliceGhii));
      const sending = send(s, p.aliceGhii, p.bobGhii);
      await copy.began;
      const cascade = holdFirst(s, 'deleteOwner', 'after');
      const erased = erase(s, p.alice);
      await cascade.began;
      copy.release();
      await settledOrWaiting(sending);
      cascade.release();
      await Promise.all([sending, erased]);
      copy.restore(); cascade.restore();
      expect(await mailbox(s, p.aliceGhii)).toEqual(EMPTY);
    });

    it('the name registered again before the copy is stored: the next holder\'s mailbox is empty and nobody has accepted them', async () => {
      const { s, p } = await start();
      await s.settleContactState(p.bobGhii, p.star, 'accepted');   // bob accepted an agent of alice's, so alice counts as accepted
      const held = holdFirst(s, 'settleContactState', 'before', (a) => a[0] === p.bobGhii && a[1] === p.aliceGhii);
      const sending = send(s, p.aliceGhii, p.bobGhii);
      await held.began;
      await erase(s, p.alice); await register(s, p.alice);
      held.release();
      await sending;
      held.restore();
      expect(await mailbox(s, p.aliceGhii)).toEqual(EMPTY);
      expect((await s.getContact(p.bobGhii, p.aliceGhii))?.state).not.toBe('accepted');
    });

    it('the recipient erased before their copy is stored: nothing stands under their name, and the sender sees it did not arrive', async () => {
      const { s, p } = await start();
      const held = holdFirst(s, 'createDirectMessage', 'before', isCopyOf(p.bobGhii));
      const sending = send(s, p.aliceGhii, p.bobGhii);
      await held.began;
      await erase(s, p.bob); await register(s, p.bob);
      held.release();
      expect(await sending).toMatchObject({ ok: false, code: 'RECIPIENT_NOT_FOUND' });
      held.restore();
      expect(await mailbox(s, p.bobGhii)).toEqual(EMPTY);
      const own = (await s.listConversations(p.aliceGhii))[0]!;
      expect((await s.listConversation(p.aliceGhii, own.conversationId)).messages.map((m) => m.status)).toEqual(['undeliverable']);
    });

    it('a message to oneself, the account erased before it is stored: nothing stands under the name', async () => {
      const { s, p } = await start();
      const held = holdFirst(s, 'createDirectMessage', 'before', isCopyOf(p.aliceGhii));
      const sending = send(s, p.aliceGhii, p.aliceGhii);
      await held.began;
      await erase(s, p.alice);
      held.release();
      await sending;
      held.restore();
      expect(await mailbox(s, p.aliceGhii)).toEqual(EMPTY);
    });

    it('a group message, the sender erased before their copy is stored: the others have it, and nothing stands under the name', async () => {
      const { s, p } = await start();
      const id = randomUUID();
      const group = (participants: string[]) => ({ id, kind: 'group' as const, subject: 'Plans', participants, createdBy: p.aliceGhii, createdAt: now(), updatedAt: now() });
      await s.createConversation(group([p.aliceGhii, p.bobGhii]));
      expect(await sendGroupMessage(ctx(s), { conversationId: id, senderGhii: p.aliceGhii, body: 'One', sendLimit: 'exempt' })).toMatchObject({ ok: true, delivered: 1 });
      expect((await mailbox(s, p.aliceGhii)).threads, 'use kept').toBe(1);
      const held = holdFirst(s, 'createDirectMessage', 'before', isCopyOf(p.aliceGhii));
      const sending = sendGroupMessage(ctx(s), { conversationId: id, senderGhii: p.aliceGhii, body: 'Two', sendLimit: 'exempt' });
      await held.began;
      await erase(s, p.alice); await register(s, p.alice);
      held.release();
      expect((await sending).ok).toBe(true);
      held.restore();
      expect(await mailbox(s, p.aliceGhii)).toEqual(EMPTY);
      expect((await s.listInbox(p.bobGhii, {})).messages.map((m) => m.body).sort()).toEqual(['One', 'Two']);
    });
  });

  describe('a contact save that ends late', () => {
    it('the name registered again, and the next holder saves the same address: their contact stays', async () => {
      const { s, p } = await start();
      const account = await requireSenderAccount(s, p.aliceGhii);
      const o = s as unknown as Record<string, unknown>;
      const real = s.createOutboundContact.bind(s);
      let stored!: () => void; let go!: () => void;
      const landed = new Promise<void>((r) => { stored = r; });
      const released = new Promise<void>((r) => { go = r; });
      o.createOutboundContact = async (...a: Parameters<typeof real>) => {
        delete o.createOutboundContact;
        await erase(s, p.alice); await register(s, p.alice);
        const out = await real(...a);
        stored(); await released;
        return out;
      };
      const old = ensureContact(s, p.aliceGhii, { ...carol, name: 'Old card' }, account).then(() => 'saved', (e: { code: string }) => e.code);
      await landed;
      const mine = await ensureContact(s, p.aliceGhii, carol, await requireSenderAccount(s, p.aliceGhii));
      go();
      expect(await old).toBe('ACCOUNT_GONE');
      expect((await s.listOutboundContacts({ ownerGhii: p.aliceGhii })).map((c) => [c.id, c.name])).toEqual([[mine.id, carol.name]]);
    });

    it('an identity saved to the address book, the account erased before it is stored: refused, and nothing is stored', async () => {
      const { s, p } = await start();
      await addContact(s, config, p.bobGhii, { contact_id: p.aliceGhii });
      expect((await s.getContact(p.bobGhii, p.aliceGhii))?.state, 'use kept').toBe('accepted');
      const held = holdFirst(s, 'settleContactState', 'before', (a) => a[0] === p.aliceGhii);
      const saving = addContact(s, config, p.aliceGhii, { contact_id: p.bobGhii }).then(() => 'saved', (e: { code: string }) => e.code);
      await held.began;
      await erase(s, p.alice); await register(s, p.alice);
      held.release();
      expect(await saving).toBe('ACCOUNT_GONE');
      held.restore();
      expect(await s.listContacts(p.aliceGhii)).toEqual([]);
    });
  });

  describe('a copy for the person\'s home that waits for another try', () => {
    /** No link leads to the other node, so every copy waits in the outbox. */
    const forward = (s: TestStorage, p: People, id: string) => forwardToHome({ config, storage: s }, p.aliceGhii, 'someone@other-node',
      { id, senderGhii: p.bobGhii, body: 'hello', createdAt: now() });
    const waits = async (s: TestStorage, id: string): Promise<boolean> =>
      (await s.listMemory(OUTBOX_NS, { limit: 1000 })).some((r) => (r.value as { copy?: { message: { id: string } } }).copy?.message.id === id);

    it('use kept: the copy of an account that stands waits', async () => {
      const { s, p } = await start(); const id = randomUUID();
      await forward(s, p, id);
      expect(await waits(s, id)).toBe(true);
    });

    it('the account erased before the copy is kept: nothing waits', async () => {
      const { s, p } = await start(); const id = randomUUID();
      const held = holdFirst(s, 'countMemory');
      const old = forward(s, p, id);
      await held.began;
      await erase(s, p.alice);
      held.release(); await old; held.restore();
      expect(await waits(s, id)).toBe(false);
    });

    it('the name registered again before the copy is kept: the erased account\'s copy does not wait for the next holder', async () => {
      const { s, p } = await start(); const id = randomUUID();
      const held = holdFirst(s, 'countMemory');
      const old = forward(s, p, id);
      await held.began;
      await erase(s, p.alice); await register(s, p.alice);
      held.release(); await old; held.restore();
      expect(await waits(s, id)).toBe(false);
    });

    it('the name registered again after the account was read as gone: the next holder\'s waiting copy stays', async () => {
      const { s, p } = await start(); const id = randomUUID(); const mine = randomUUID();
      const held = holdFirst(s, 'countMemory');
      const old = forward(s, p, id);
      await held.began;
      await erase(s, p.alice);
      // The late copy is kept now, and the account is read after it: that read answers that nobody is there.
      const read = holdFirst(s, 'getGHII', 'after', (a) => a[0] === p.aliceGhii);
      held.release(); await read.began;
      await register(s, p.alice);
      await forward(s, p, mine);
      read.release(); await old; read.restore(); held.restore();
      expect(await waits(s, mine), 'the next holder\'s').toBe(true);
      expect(await waits(s, id), 'the erased account\'s').toBe(false);
    });
  });
});
