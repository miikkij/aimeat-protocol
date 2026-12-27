/**
 * @file test/unit/outbound-contact-marks.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unsubscribe and the bounce stop of a mail recipient (security review portion 37):
 *   both belong to the address in one owner's book, outlive the contact row and survive a write of the
 *   card made from an earlier read. On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/outbound-contact-marks.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-24 — The recipient takes the unsubscribe back (security review, item 37.1).
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { ensureContact, recordBounce, setOptOut, updateContactCard } from '../../src/services/outbound/outbound-service.js';
import { mailContactId, removeContact } from '../../src/services/contact/contacts.js';
import { promoteContactsForVerifiedEmail } from '../../src/services/contact-record/verified-email.js';
import { inviteEmailHash } from '../../src/services/invitations.js';
import { ERASED_ACCOUNT_RECORDS } from '../../src/storage/erased-account-records.js';

requirePostgresWhenAsked('outbound-contact-marks');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

/** An owner and an address nobody else in this file uses; the PostgreSQL database is shared. */
const fresh = () => { const id = randomUUID().slice(0, 8); return { owner: `alice${id}@n.test`, email: `bob-${id}@example.com` }; };
const sentTo = (s: TestStorage, ownerGhii: string, contactId: string) => s.createOutboundMessage({
  id: randomUUID(), ownerGhii, organismId: null, sentBy: ownerGhii, contactId, channel: 'email', kind: 'marketing',
  subject: 'News', templateId: null, status: 'sent', error: null, invoiceId: null, createdAt: new Date().toISOString(),
} as Parameters<TestStorage['createOutboundMessage']>[0]);
const book = async (s: TestStorage, ownerGhii: string) => s.listOutboundContacts({ ownerGhii, limit: 50 });

describe.each(names)('the unsubscribe and the bounce stop: %s', which => {
  it('an unsubscribe outlives the contact: removed from the address book and saved again, it is still there', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const first = await ensureContact(s, owner, { name: 'Bob', email, notes: 'met in Tampere' });
    await setOptOut(s, (await s.findOutboundContactByToken(first.optOutToken))!, true);
    await removeContact(s, owner, mailContactId(first.id));
    expect(await book(s, owner)).toEqual([]);
    expect(await s.getOutboundContact(first.id)).toBeUndefined();
    const again = await ensureContact(s, owner, { name: 'Bob B', email: email.toUpperCase() });
    expect(again).toMatchObject({ optedOut: true, name: 'Bob B', email, notes: null });
    expect(await book(s, owner)).toMatchObject([{ optedOut: true, name: 'Bob B' }]);
    // Another owner's book is another decision.
    expect((await ensureContact(s, `x${owner}`, { name: 'Bob', email })).optedOut).toBe(false);
  });

  it('three bounces outlive the contact too, and the owner still clears them', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    for (let i = 0; i < 3; i++) await recordBounce(s, c);
    await removeContact(s, owner, mailContactId(c.id));
    const again = await ensureContact(s, owner, { name: 'Bob', email });
    expect(again.bounceCount).toBe(3);
    expect(again.suppressedAt).toBeTruthy();
    await s.clearOutboundBounce(again.id, new Date().toISOString());
    expect(await s.getOutboundContact(again.id)).toMatchObject({ bounceCount: 0, suppressedAt: null });
  });

  it('the link in a mail sent before the contact was removed still unsubscribes the address', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    await sentTo(s, owner, c.id);
    await removeContact(s, owner, mailContactId(c.id));
    const behindTheLink = await s.findOutboundContactByToken(c.optOutToken);
    expect(behindTheLink, 'the link of a mail that went out').toBeDefined();
    expect(JSON.stringify(behindTheLink), 'nothing of the card is kept').not.toMatch(/bob|Bob/);
    await setOptOut(s, behindTheLink!, true);
    expect((await ensureContact(s, owner, { name: 'Bob', email })).optedOut).toBe(true);
  });

  it('a contact with no mail, no unsubscribe and no bounce leaves nothing behind', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    await removeContact(s, owner, mailContactId(c.id));
    expect(await s.findOutboundContactByToken(c.optOutToken)).toBeUndefined();
    expect((await ensureContact(s, owner, { name: 'Bob', email })).optedOut).toBe(false);
  });

  it('the sender clears the mark they set, and not the one the recipient set', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    expect((await setOptOut(s, c, true, 'sender')).optedOut).toBe(true);
    expect((await setOptOut(s, c, false, 'sender')).optedOut).toBe(false);
    await setOptOut(s, c, true, 'sender');
    // The recipient presses the link on a contact the sender had already marked: it is theirs now.
    await setOptOut(s, c, true, 'recipient');
    await expect(setOptOut(s, c, false, 'sender')).rejects.toMatchObject({ code: 'OPTED_OUT_BY_RECIPIENT', statusCode: 409 });
    // The sender marking it once more does not take the decision over.
    await setOptOut(s, c, true, 'sender');
    await expect(setOptOut(s, c, false, 'sender')).rejects.toMatchObject({ code: 'OPTED_OUT_BY_RECIPIENT' });
    expect((await s.getOutboundContact(c.id))?.optedOut).toBe(true);
  });

  it('the recipient takes their own unsubscribe back, and the record keeps the time of both', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    await setOptOut(s, c, true, 'recipient');
    const off = (await s.getOutboundContact(c.id))!;
    expect(off).toMatchObject({ optedOut: true, optOutBy: 'recipient' });
    const on = await setOptOut(s, c, false, 'recipient');
    expect(on).toMatchObject({ optedOut: false, optOutAt: null, optOutBy: null, unsubscribedAt: off.optOutAt });
    expect(on.resubscribedAt).toBeTruthy();
    // And once more off: the later act is the one in force.
    await setOptOut(s, c, true, 'recipient');
    expect(await s.getOutboundContact(c.id)).toMatchObject({ optedOut: true, optOutBy: 'recipient', resubscribedAt: on.resubscribedAt });
  });

  it('taking an unsubscribe back lifts neither the stop after bounces nor the mark the sender set', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    for (let i = 0; i < 3; i++) await recordBounce(s, c);
    await setOptOut(s, c, true, 'recipient');
    await setOptOut(s, c, false, 'recipient');
    const stopped = (await s.getOutboundContact(c.id))!;
    expect(stopped).toMatchObject({ optedOut: false, bounceCount: 3 });
    expect(stopped.suppressedAt).toBeTruthy();
    await setOptOut(s, c, true, 'sender');
    await setOptOut(s, c, false, 'recipient');
    expect(await s.getOutboundContact(c.id)).toMatchObject({ optedOut: true, optOutBy: 'sender' });
  });

  it('the sender\'s own mark is in force again after the recipient takes theirs back, whichever came first', async () => {
    const s = storageOf(which);
    for (const order of [['sender', 'recipient'], ['recipient', 'sender']] as const) {
      const { owner, email } = fresh();
      const c = await ensureContact(s, owner, { name: 'Bob', email });
      for (const by of order) await setOptOut(s, c, true, by).catch(() => undefined);
      const both = (await s.getOutboundContact(c.id))!;
      expect(both).toMatchObject({ optedOut: true, optOutBy: 'recipient' });
      expect(both.senderOptOutAt).toBeTruthy();
      const back = await setOptOut(s, c, false, 'recipient');
      expect(back).toMatchObject({ optedOut: true, optOutBy: 'sender', optOutAt: both.senderOptOutAt, senderOptOutAt: null, unsubscribedAt: both.unsubscribedAt });
      expect(back.resubscribedAt).toBeTruthy();
      expect(await setOptOut(s, c, false, 'sender')).toMatchObject({ optedOut: false, optOutBy: null });
    }
  });

  it('a sender who takes their own mark back under the recipient\'s leaves the recipient\'s alone', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    await setOptOut(s, c, true, 'sender');
    await setOptOut(s, c, true, 'recipient');
    await setOptOut(s, c, false, 'sender').catch(() => undefined);
    expect(await s.getOutboundContact(c.id)).toMatchObject({ optedOut: true, optOutBy: 'recipient', senderOptOutAt: null });
    expect(await setOptOut(s, c, false, 'recipient')).toMatchObject({ optedOut: false, optOutBy: null });
  });

  it('a card edit, a bounce and a new account of the address keep an unsubscribe made after they read the contact', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const read = await ensureContact(s, owner, { name: 'Bob', email });
    await setOptOut(s, read, true, 'recipient');
    await updateContactCard(s, read, { name: 'Robert' });
    expect(await s.getOutboundContact(read.id)).toMatchObject({ name: 'Robert', optedOut: true });
    await recordBounce(s, read);
    await recordBounce(s, read);
    expect(await s.getOutboundContact(read.id)).toMatchObject({ bounceCount: 2, optedOut: true });
    await s.clearOutboundBounce(read.id, new Date().toISOString());
    expect(await s.getOutboundContact(read.id)).toMatchObject({ bounceCount: 0, optedOut: true });
    // The link step reads every contact of the address first; one of them unsubscribes meanwhile.
    const late = await ensureContact(s, `z${owner}`, { name: 'Bob', email });
    const slow = new Proxy(s, { get: (t, k) => (k === 'findUnresolvedOutboundContactsByEmailHash'
      ? async (h: string) => { const rows = await t.findUnresolvedOutboundContactsByEmailHash(h); await setOptOut(t, late, true, 'recipient'); return rows; }
      : typeof (t as never as Record<PropertyKey, unknown>)[k] === 'function' ? ((t as never as Record<PropertyKey, (...a: unknown[]) => unknown>)[k]!).bind(t) : (t as never as Record<PropertyKey, unknown>)[k]) }) as TestStorage;
    expect(await promoteContactsForVerifiedEmail(slow, inviteEmailHash(email), `bob-${email.slice(4, 12)}@n.test`)).toBe(2);
    expect(await s.getOutboundContact(late.id)).toMatchObject({ optedOut: true, ghii: `bob-${email.slice(4, 12)}@n.test` });
  });

  it('the card of a removed contact is not linked to an account that proves the address later', async () => {
    const s = storageOf(which);
    const { owner, email } = fresh();
    const c = await ensureContact(s, owner, { name: 'Bob', email });
    await setOptOut(s, c, true, 'recipient');
    await removeContact(s, owner, mailContactId(c.id));
    expect(await promoteContactsForVerifiedEmail(s, inviteEmailHash(email), 'bob@n.test')).toBe(0);
    expect(await s.countOutboundContacts({ ownerGhii: owner })).toBe(0);
  });

  it('the kept mark is in the table the account erasure deletes by owner', () => {
    expect(ERASED_ACCOUNT_RECORDS).toContainEqual(expect.objectContaining({ sqlite: 'outbound_contacts', column: 'ownerGhii', action: 'delete' }));
  });
});
