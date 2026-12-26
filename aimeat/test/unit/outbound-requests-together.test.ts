/**
 * @file test/unit/outbound-requests-together.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Customer mail and contact invitations when two requests meet: invitations to one address
 *   sent together stay inside the day's limit, a contact removed while its mail is on the way keeps a
 *   working unsubscribe link, and the daily allowance holds when the window of the sends under way ends.
 *   On SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/outbound-requests-together.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — A send the daily allowance has room for is not refused because another one is
 *     being logged or being refused at that moment.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import type { AimeatConfig } from '../../src/config.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { ensureContact, removeOutboundContact, sendOutbound, setOptOut } from '../../src/services/outbound/outbound-service.js';
import { CONTACT_INVITE_MAX_PER_ADDRESS_DAY, createContactInvitation } from '../../src/services/contact/invitations.js';

requirePostgresWhenAsked('outbound-requests-together');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE = 'prover-node';
const cfg = (limit = 100) => ({ nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: limit, connectionsEnabled: false, companySmtpPrivateHosts: [] }) as unknown as AimeatConfig;
const fresh = () => { const name = `alice${randomUUID().slice(0, 8)}`; return { name, ghii: `${name}@${NODE}`, email: `bob-${name}@example.com` }; };

afterEach(() => { vi.restoreAllMocks(); setActiveEmailService({ enabled: false } as unknown as EmailService); });

/** A shared sender whose mails wait until the test lets them go. */
function heldMail() {
  const sent: string[] = [];
  let hold = false;
  let waiting: Array<() => void> = [];
  return {
    sent,
    holdNext: () => { hold = true; },
    release: () => { hold = false; for (const go of waiting) go(); waiting = []; },
    onTheWay: async (n: number) => {
      for (let i = 0; i < 200 && waiting.length < n; i++) await new Promise((r) => setTimeout(r, 10));
      expect(waiting.length).toBe(n);
    },
    service: { enabled: true, sendWithAttachments: async (to: string) => {
      if (hold) await new Promise<void>((r) => { waiting.push(r); });
      sent.push(to);
      return true;
    } } as unknown as EmailService,
  };
}

describe.each(names)('two requests that meet: %s', (which) => {
  it('invitations to one address sent together stay inside the limit of the day', async () => {
    const s = storageOf(which);
    // PostgreSQL opens its connections one by one, and requests that wait for one do not meet: open them first.
    await Promise.all(Array.from({ length: 20 }, () => s.getInvitation(randomUUID())));
    const { name, email } = fresh();
    const mailed: string[] = [];
    setActiveEmailService({ enabled: true, sendRaw: async (to: string) => { mailed.push(to); return true; } } as unknown as EmailService);
    const all = await Promise.allSettled(Array.from({ length: 12 }, () => createContactInvitation(s, cfg(), { inviterName: name, email })));
    const refused = new Set(all.flatMap((a) => (a.status === 'rejected' ? [(a.reason as { code?: string }).code ?? String(a.reason)] : [])));
    // Whatever else is refused, it is refused by one of the two rules for this address.
    expect([...refused].filter((c) => c !== 'ALREADY_INVITED' && c !== 'ADDRESS_INVITE_LIMIT')).toEqual([]);
    expect(mailed.length, 'mails to one address').toBeLessThanOrEqual(CONTACT_INVITE_MAX_PER_ADDRESS_DAY);
  });

  it('the unsubscribe link works in a mail that was on its way when the contact was removed', async () => {
    const s = storageOf(which);
    const { ghii, email } = fresh();
    const mail = heldMail();
    setActiveEmailService(mail.service);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email });
    mail.holdNext();
    const sending = sendOutbound(cfg(), s, ghii, { contactId: contact.id, kind: 'marketing', subject: 'News', body: 'Hi.' });
    await mail.onTheWay(1);
    await removeOutboundContact(s, contact);
    mail.release();
    await sending;
    expect(mail.sent).toEqual([email]);
    // Bob presses the link in the mail he got, and Alice saves the address again.
    const behind = await s.findOutboundContactByToken(contact.optOutToken);
    if (behind) await setOptOut(s, behind, true, 'recipient');
    expect((await ensureContact(s, ghii, { name: 'Bob', email })).optedOut, 'the unsubscribe is kept').toBe(true);
  });

  it('a contact removed before its mail leaves gets no mail, and one never mailed leaves no row', async () => {
    const s = storageOf(which);
    const { ghii, email } = fresh();
    const mail = heldMail();
    setActiveEmailService(mail.service);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email });
    const mark = s.markOutboundContactMailed.bind(s);
    // The removal lands between the choice of the recipient and the mark.
    const spy = vi.spyOn(s, 'markOutboundContactMailed').mockImplementationOnce(async (id, at) => {
      await removeOutboundContact(s, contact);
      return mark(id, at);
    });
    await expect(sendOutbound(cfg(), s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' }))
      .rejects.toMatchObject({ code: 'NOT_FOUND' });
    expect(spy).toHaveBeenCalledOnce();
    expect(mail.sent).toEqual([]);
    expect(await s.findOutboundContactByToken(contact.optOutToken)).toBeUndefined();
  });

  it('the daily allowance holds for sends on both sides of the end of a ten-minute window', async () => {
    const s = storageOf(which);
    const { ghii, email } = fresh();
    const mail = heldMail();
    setActiveEmailService(mail.service);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email });
    const send = () => sendOutbound(cfg(2), s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' });
    const start = Date.now();
    await send();
    mail.holdNext();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(start + 9 * 60_000 + 59_000);
    const second = send();
    await mail.onTheWay(1);
    // Two seconds later, while the second is still on its way: one of two places used, one taken.
    clock.mockReturnValue(start + 10 * 60_000 + 1_000);
    const third = send();
    const answer = await Promise.race([
      third.then(() => 'sent', (e: { code?: string }) => e.code),
      new Promise((r) => { setTimeout(() => r('on its way'), 500); }),
    ]);
    mail.release();
    await Promise.allSettled([second, third]);
    expect({ answer, sent: mail.sent.length }).toEqual({ answer: 'DAILY_LIMIT', sent: 2 });
  });

  /** The `nth` count of the sent mails answers `ms` late, as it does on a busy database. */
  const slowCount = (s: ReturnType<typeof storageOf>, nth: number, ms = 300) => {
    const count = s.countOutboundMessagesSince.bind(s);
    let calls = 0;
    vi.spyOn(s, 'countOutboundMessagesSince').mockImplementation(async (...a) => {
      if (++calls === nth) await new Promise((r) => setTimeout(r, ms));
      return count(...a);
    });
  };
  const outcome = (p: Promise<unknown>) => p.then(() => 'sent', (e: { code?: string }) => e.code ?? String(e));

  it('a send the allowance has room for goes out while the others beside it are logged', async () => {
    const s = storageOf(which);
    const { ghii, email } = fresh();
    const mail = heldMail();
    setActiveEmailService(mail.service);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email });
    const send = () => outcome(sendOutbound(cfg(3), s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' }));
    // The two others are logged between the place the third one takes and its count.
    slowCount(s, 3);
    expect(await Promise.all([send(), send(), send()])).toEqual(['sent', 'sent', 'sent']);
    expect(await send()).toBe('DAILY_LIMIT');
    expect(mail.sent).toHaveLength(3);
  });

  it('a send that is being refused keeps no place from one the allowance has room for', async () => {
    const s = storageOf(which);
    const { ghii, email } = fresh();
    const contact = await ensureContact(s, ghii, { name: 'Bob', email });
    let answer: (went: boolean) => void = () => {};
    setActiveEmailService({ enabled: true, sendWithAttachments: () => new Promise<boolean>((r) => { answer = r; }) } as unknown as EmailService);
    const send = () => outcome(sendOutbound(cfg(1), s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' }));
    const asked = async (from: typeof answer) => { for (let i = 0; i < 300 && answer === from; i++) await new Promise((r) => setTimeout(r, 10)); };
    slowCount(s, 2, 600);
    const none = answer;
    const failing = send();
    await asked(none);
    const refused = send();
    await vi.waitFor(() => expect(s.countOutboundMessagesSince).toHaveBeenCalledTimes(2));
    // The only mail under way fails, so its place is free; the refused one still waits for its count.
    const first = answer;
    first(false);
    expect(await failing).toBe('SEND_FAILED');
    const permitted = send();
    await asked(first);
    answer(true);
    expect(await refused).toBe('DAILY_LIMIT');
    expect(await permitted).toBe('sent');
  });
});
