/**
 * @file test/unit/company-booking-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What bounds a booking request from a person with no account (services/company-public/
 *   booking.ts and booking-store.ts), with the real storage, row service and mail gate and a recording
 *   mailer: a block of the company owner's mail sending holds the booking mails, the owner's companies
 *   share one mail limit that is not the owner's own, a request whose mail failed uses up nothing, one
 *   network address holds only so many unconfirmed requests at a company, the confirmation lock leaves
 *   the next holder's lock alone, a decision and the retention job take turns on one booking, and two
 *   saves of the public settings both stand.
 * @usage cd aimeat && pnpm exec vitest run test/unit/company-booking-limits.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-26 — A confirmed request whose time was taken gives its place back.
 *   v1.1.0 — 2026-12-26 — The mail turn of a request that was not mailed, and a decision beside the
 *     retention job (change prover).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CompanyRecord } from '../../src/models/company-schemas.js';
import { createCompany } from '../../src/services/company/company-service.js';
import { bookingCaller, confirmBooking, decideBooking, requestBooking } from '../../src/services/company-public/booking.js';
import * as store from '../../src/services/company-public/booking-store.js';
import { runCompanyBookingRetention } from '../../src/services/company-public/retention.js';
import { appendRows } from '../../src/services/workspace-rows/row-service.js';
import { setCompanyPublic } from '../../src/services/company-public/manage.js';
import { answersOf, readSettings } from '../../src/services/company-public/settings.js';
import { publicFactsKey } from '../../src/services/company-public/facts.js';
import { mailSendLimit, takeMailSendOnNode } from '../../src/services/account/limits.js';
import { windowCounter } from '../../src/services/ephemeral-claims.js';
import type { EmailService } from '../../src/services/email.js';
import { provideNodeService } from '../../src/services/node/context.js';
import { configureEnforce } from '../../src/services/usage-watch-record/steps-enforce.js';
import { configureSteps, decideStep, takeStep } from '../../src/services/usage-watch/steps.js';
import { stopStepsSync } from '../../src/services/usage-watch-record/steps-store.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';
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

  it('and its turn of the account\'s confirmation mails, as a refused request does', async () => {
    const c = await company();
    const max = mailSendLimit().max;
    mailWorks = false;
    for (let i = 0; i < max; i++) expect(await codeOf(ask(c, `bad${i}@example.test`))).toBe('MAIL_NOT_SENT');
    mailWorks = true;
    for (let i = 0; i < max - 1; i++) await ask(c, `good${i}@example.test`);
    // The last turn is taken by a mail that fails while another request is refused: the turn is free again.
    let refused: string | undefined;
    mailer.sendNotification = vi.fn(async () => { refused = await codeOf(ask(c, 'beside@example.test')); return false; }) as never;
    expect(await codeOf(ask(c, 'fails@example.test'))).toBe('MAIL_NOT_SENT');
    mailer.sendNotification = vi.fn(note) as never;
    expect(refused).toBe('TOO_MANY_REQUESTS');
    await ask(c, 'last@example.test');
    expect(sent).toHaveLength(max);
    expect(await codeOf(ask(c, 'over@example.test'))).toBe('TOO_MANY_REQUESTS');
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

  it('a confirmed request whose time somebody else got first gives its place back, once', async () => {
    const c = await company();
    const start = startAt(slot++);
    const same = (email: string, network: string) => requestBooking(w.deps, c, { service_id: 'haircut', start, name: 'Visitor', email }, { locale: 'en', network });
    const open = async (i: number) => { const token = tokenOf(sent[i]!.body); return confirmBooking(w.deps, token, (await store.getPending(token))!); };
    await same('late@example.test', '203.0.113.7');
    await same('first@example.test', '198.51.100.4');
    await ask(c, 'other@example.test', '203.0.113.7');
    const held = async () => (await windowCounter('company-booking-unconfirmed').read(store.unconfirmedKey(c.id, '203.0.113.7')))?.count ?? 0;
    expect(await held()).toBe(2);
    await open(1);
    expect(await codeOf(open(0))).toBe('SLOT_TAKEN');
    // The one that was never opened still counts.
    expect(await held()).toBe(1);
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

describe('a decision on a booking while the retention job runs', () => {
  const START = startAt(900);
  /** A booking that waits for its owner's answer, and whose contact's time has passed. */
  async function due(): Promise<{ c: CompanyRecord; id: string }> {
    const c = await company();
    const id = 'bk_due';
    const body = { id, title: 'Haircut: Vera Visitor', status: 'requested', service_id: 'haircut', service_name: 'Haircut', booker_name: 'Vera Visitor', description: 'Ring twice.', start_at: START, end_at: START };
    await appendRows(w.deps, bookingCaller(c, w.config.nodeId, 'visitor'), { organismId: ORG, wsId: WS, space: 'inbound', rows: [{ rowId: id, occurredAt: START, body }] });
    await store.putContact(w.storage, ALICE, c.id, id, {
      name: 'Vera Visitor', email: 'vera@example.test', note: 'Ring twice.', locale: 'en', start: START, confirmed_at: START, remove_after: new Date(Date.now() - DAY).toISOString(), row: { organism_id: ORG, ws: WS, space: 'inbound' },
    });
    return { c, id };
  }
  /** The decision, with a retention round started right after the decision has read the row. */
  async function beside(c: CompanyRecord, id: string, decision: 'accept' | 'decline'): Promise<unknown> {
    const read = w.storage.getWorkspaceRow.bind(w.storage);
    let round: Promise<unknown> | undefined;
    w.storage.getWorkspaceRow = async (...args) => {
      const row = await read(...args);
      if (!round) {
        round = runCompanyBookingRetention(w.deps);
        await Promise.race([round, new Promise(r => { setTimeout(r, 300); })]);
      }
      return row;
    };
    const out = await decideBooking(w.deps, c, id, decision, null, { inPerson: true });
    await round;
    w.storage.getWorkspaceRow = read;
    return out;
  }
  const row = async () => (await w.storage.getWorkspaceRow(ORG, WS, 'shared.inbound', 'bk_due'))!.body;

  it('an accepted one whose time has passed keeps nothing of the booker', async () => {
    const { c, id } = await due();
    expect(await beside(c, id, 'accept')).toMatchObject({ status: 'confirmed' });
    expect(await row()).toMatchObject({ status: 'archived', service_name: 'Haircut' });
    expect(JSON.stringify(await row())).not.toMatch(/Vera|Ring twice/);
    expect(await store.contactMonths(w.storage, ALICE, c.id)).toEqual([]);
  });

  it('KEPT: a declined one keeps its contact the week after the decision', async () => {
    const { c, id } = await due();
    expect(await beside(c, id, 'decline')).toMatchObject({ status: 'declined' });
    expect(await row()).toMatchObject({ status: 'declined' });
    const contact = (await store.contactsOf(w.storage, ALICE, c.id, START, START)).get(id)!;
    expect(contact.email).toBe('vera@example.test');
    expect(Date.parse(contact.remove_after)).toBeGreaterThan(Date.now() + 6 * DAY);
  });

  it('a change of a contact brings none back that the retention took', async () => {
    const { c, id } = await due();
    const month = START.slice(0, 7);
    const later = () => store.changeContact(w.storage, ALICE, c.id, id, START, cur => ({ ...cur, untold: 'accept' }));
    await later();
    expect((await store.contactsOf(w.storage, ALICE, c.id, START, START)).get(id)).toMatchObject({ untold: 'accept', email: 'vera@example.test' });
    await store.clearContact(w.storage, ALICE, c.id, month, id, { settled: false, at: START });
    await later();
    expect(JSON.stringify(await store.monthContacts(w.storage, ALICE, c.id, month))).not.toMatch(/Vera|untold/);
    await store.clearContact(w.storage, ALICE, c.id, month, id, { settled: true });
    await later();
    expect(await store.contactMonths(w.storage, ALICE, c.id)).toEqual([]);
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
