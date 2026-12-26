/**
 * @file test/unit/company-booking-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What bounds a booking request from a person with no account (services/company-public/
 *   booking.ts and booking-store.ts), with the real storage, row service and mail gate and a recording
 *   mailer: a block of the company owner's mail sending holds the booking mails, the owner's companies
 *   share one mail limit that is not the owner's own, a request whose mail failed uses up nothing, one
 *   network address holds only so many unconfirmed requests at a company, the confirmation lock leaves
 *   the next holder's lock alone, and two saves of the public settings both stand.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-booking-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { requestBooking, confirmBooking } from '../../src/services/company-public/booking.js';
import * as store from '../../src/services/company-public/booking-store.js';
import { setCompanyPublic } from '../../src/services/company-public/manage.js';
import { answersOf, readSettings } from '../../src/services/company-public/settings.js';
import { publicFactsKey } from '../../src/services/company-public/facts.js';
import { mailSendLimit, takeMailSendOnNode } from '../../src/services/account/limits.js';
import { windowCounter } from '../../src/services/ephemeral-claims.js';
import type { EmailService } from '../../src/services/email.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { configureEnforce } from '../../src/services/usage-watch/steps-enforce.js';
import { configureSteps, decideStep, takeStep } from '../../src/services/usage-watch/steps.js';
import { stopStepsSync } from '../../src/services/usage-watch/steps-store.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent/stop-rules.js';
import { ORG, WS, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const ALICE = ghii('alice');
const DAY = 86_400_000;
let w: RiskWorld;
let mailWorks = true;
const sent: Array<{ to: string; body: string }> = [];
const note = async (to: string, _subject: string, body: string): Promise<boolean> => { if (mailWorks) sent.push({ to, body }); return mailWorks; };
const mailer = { enabled: true, sendNotification: vi.fn(note), sendRaw: vi.fn(note) } as unknown as EmailService;

const writer = { principal: ALICE, scopes: ['*'], roles: ['owner'], pipeline: 'rest.company_public' };
const allDay = [{ from: '00:00', to: '24:00' }];
const facts = {
  time_zone: 'UTC', opening_hours: { mon: allDay, tue: allDay, wed: allDay, thu: allDay, fri: allDay, sat: allDay, sun: allDay },
  services: [{ id: 'haircut', name: 'Haircut', duration_minutes: 30, bookable: true }],
};

let serial = 0;
async function company(): Promise<CompanyRecord> {
  serial += 1;
  const c = await createCompany(w.storage, ALICE, { name: `Salon ${serial}`, slug: `salon-${serial}` } as Parameters<typeof createCompany>[2]);
  await setCompanyPublic(w.deps as never, writer, c, { facts, booking: { enabled: true, workspace: { organism_id: ORG, ws: WS, space: 'inbound' } } });
  return c;
}
/** The start of a free half hour, a different one for every call. */
const startAt = (n: number): string => new Date(Math.ceil(Date.now() / DAY) * DAY + 5 * DAY + n * 1_800_000).toISOString();
let slot = 0;
const ask = (c: CompanyRecord, email: string, network?: string) =>
  requestBooking(w.deps, c, { service_id: 'haircut', start: startAt(slot++), name: 'Visitor', email }, { locale: 'en', ...(network ? { network } : {}) });
const tokenOf = (body: string): string => /token=([A-Za-z0-9_-]{43})/.exec(body)![1]!;
const codeOf = (p: Promise<unknown>): Promise<string | undefined> => p.then(() => undefined, (e: { code?: string }) => e.code);

beforeAll(() => { bindStopState(NO_STOPS); provideNodeService('email', mailer); });
afterAll(() => { provideNodeService('email', null); stopStepsSync(); });
beforeEach(async () => {
  w = await makeRiskWorld({ companyPublicEnabled: true, companyBookingEnabled: true, contentAccess: 'open', usageWatchMode: 'live', usageWatchParts: '', usageWatchModelAssist: false } as never);
  configureEnforce(w.config);
  configureSteps(w.config, w.storage, setAgentStopped);
  stopStepsSync();
  sent.length = 0;
  mailWorks = true;
});
afterEach(() => {
  vi.useRealTimers();
  for (const kind of ['company-booking-company', 'company-booking-email', 'limit:booking-mail', 'company-booking-unconfirmed', 'limit:mail-send']) windowCounter(kind).here.clearAll();
  w.close();
});

describe('the mail limit and the mail block of the account that has the company', () => {
  async function whileBlocked(fn: () => Promise<void>): Promise<void> {
    const out = await takeStep({ kind: 'block_action', target: { account: ALICE, act: 'aimeat_mail_send' }, reason: 'Too many refused mails.', hours: 24, by: ghii('dave'), via: 'operator', hold: true });
    if (!out.ok) throw new Error(out.message);
    try { await fn(); } finally { await decideStep(out.step.id, 'lift', ghii('dave')); }
  }

  it('a block of the account\'s mail sending refuses the request, and the answer does not name the block', async () => {
    const c = await company();
    await whileBlocked(async () => {
      const e = await ask(c, 'v1@example.test').then(() => null, (x: { code: string; status: number; message: string }) => x);
      expect(sent).toEqual([]);
      expect(e).toMatchObject({ code: 'BOOKING_NOT_AVAILABLE', status: 503 });
      expect(e!.message).not.toMatch(/block|mail sending|usage/i);
    });
    await ask(c, 'v1@example.test');
    expect(sent).toHaveLength(1);
  });

  it('a block that starts after the request holds the answer to the confirmation, and the booking stands', async () => {
    const c = await company();
    await ask(c, 'v2@example.test');
    const token = tokenOf(sent[0]!.body);
    await whileBlocked(async () => {
      const out = await confirmBooking(w.deps, token, (await store.getPending(token))!);
      expect(out).toMatchObject({ status: 'confirmed' });
      expect(sent).toHaveLength(1);
    });
  });

  it('the companies of one account share the limit, and the account\'s own mail keeps its turns', async () => {
    const max = mailSendLimit().max;
    const a = await company(), b = await company();
    for (let i = 0; i < max; i++) await ask(i % 2 ? a : b, `p${i}@example.test`);
    expect(sent).toHaveLength(max);
    expect(await codeOf(ask(a, 'over@example.test'))).toBe('TOO_MANY_REQUESTS');
    expect(await codeOf(ask(b, 'over@example.test'))).toBe('TOO_MANY_REQUESTS');
    expect(sent).toHaveLength(max);
    expect((await takeMailSendOnNode(ALICE)).ok).toBe(true);
  });
});

describe('what a request uses up', () => {
  it('a request whose mail did not leave gives its counts back', async () => {
    const c = await company();
    mailWorks = false;
    for (let i = 0; i < store.EMAIL_REQUESTS_PER_DAY + 1; i++) expect(await codeOf(ask(c, 'same@example.test', '203.0.113.9'))).toBe('MAIL_NOT_SENT');
    expect((await windowCounter('company-booking-company').read(c.id))?.count ?? 0).toBe(0);
    mailWorks = true;
    await ask(c, 'same@example.test', '203.0.113.9');
    expect(sent).toHaveLength(1);
  });

  it('one network address holds a limited number of unconfirmed requests at a company, and another address still books', async () => {
    const c = await company();
    windowCounter('limit:booking-mail').here.clearAll();
    for (let i = 0; i < 20; i++) await ask(c, `n${i}@example.test`, '203.0.113.7');
    const e = await ask(c, 'n20@example.test', '203.0.113.7').then(() => null, (x: { code: string; status: number; message: string }) => x);
    expect(e).toMatchObject({ code: 'TOO_MANY_REQUESTS', status: 429 });
    expect(e!.message).toMatch(/20/);
    // The refused request used nothing of the company's hour, and a customer elsewhere books.
    expect((await windowCounter('company-booking-company').read(c.id))?.count).toBe(20);
    await ask(c, 'customer@example.test', '198.51.100.4');
    // Another company takes requests from the same address.
    await ask(await company(), 'n21@example.test', '203.0.113.7');
    // A confirmed request is not an unconfirmed one: its place is free again.
    const token = tokenOf(sent[0]!.body);
    await confirmBooking(w.deps, token, (await store.getPending(token))!);
    await ask(c, 'n22@example.test', '203.0.113.7');
  });
});

describe('the lock of a company\'s confirmations', () => {
  it('a holder that outlived its lock leaves the next holder\'s lock alone', async () => {
    vi.useFakeTimers();
    const gate = () => { let open!: () => void; const wait = new Promise<void>(r => { open = r; }); return { open, wait }; };
    const first = gate(), second = gate();
    let inside = 0, most = 0;
    const work = (g: { wait: Promise<void> }) => async () => { inside += 1; await g.wait; inside -= 1; };
    const a = store.withCompanyLock('c-lock', work(first));
    await vi.advanceTimersByTimeAsync(31_000);
    const b = store.withCompanyLock('c-lock', work(second));
    await vi.advanceTimersByTimeAsync(300);
    first.open();
    await a;
    expect(inside).toBe(1);
    const c = store.withCompanyLock('c-lock', async () => { most = Math.max(most, inside + 1); });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(most, 'a third request ran beside the second').toBe(0);
    second.open();
    await b;
    await vi.advanceTimersByTimeAsync(1_000);
    await c;
    expect(most).toBe(1);
  });

  it('a caller that waits too long is told to try again', async () => {
    vi.useFakeTimers();
    let open!: () => void;
    const a = store.withCompanyLock('c-busy', () => new Promise<void>(r => { open = r; }));
    const b = codeOf(store.withCompanyLock('c-busy', async () => undefined));
    await vi.advanceTimersByTimeAsync(7_000);
    expect(await b).toBe('BUSY');
    open();
    await a;
  });
});

describe('two saves of the public settings at the same moment', () => {
  it('a switch-off of the answers and a change of a booking rule both stand', async () => {
    const c = await company();
    await Promise.all([
      setCompanyPublic(w.deps as never, writer, c, { booking: { min_notice_minutes: 15 } }),
      setCompanyPublic(w.deps as never, writer, c, { answers: false }),
    ]);
    const settings = await readSettings(w.storage, c);
    expect(answersOf(settings), 'the switch-off was undone').toBe(false);
    expect(settings.booking.min_notice_minutes).toBe(15);
    expect((await w.storage.getMemory(ALICE, publicFactsKey(c.slug)))!.visibility).toBe('owner');
  });
});
