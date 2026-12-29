/**
 * @file src/services/compliance-report/report-mail.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The compliance report by e-mail: which addresses get it, how often, and the sending.
 *   The operator keeps the list on the admin Compliance page or through an AI
 *   (aimeat_compliance_snapshot), and each reader can stop the mails from the mail itself.
 *
 *   WEEKLY IS MONDAY, MONTHLY IS THE FIRST DAY. The core job runs every morning and asks, for each
 *   address, whether anything was sent since this week's Monday or this month's first day (UTC). A
 *   node that was down that morning therefore sends the report on the next one, once, and a node that
 *   was down for three weeks sends one report and not three. An address added in the middle of a
 *   period waits for the next one.
 *
 *   AN ADDRESS IS CLAIMED BEFORE ITS MAIL IS SENT. The claim is a version-checked write of
 *   `lastSentAt`, so two processes that run the job at once send one mail. When the mail does not go
 *   out, the claim is given back and the next morning tries again; `lastError` says so on the page.
 *
 *   ONE REPORT PER RUN. Every address of a run gets the same report, over the window the page opens
 *   with (30 days), so the number in the mail is the number on the page.
 *
 *   THE CHANGE IS PER ADDRESS. "Three fewer than in the previous report" compares with the last
 *   report that address got (`lastOpen`), so a weekly and a monthly reader each read their own change.
 *   A test mail changes neither `lastSentAt` nor `lastOpen`.
 *
 *   THE STOP LINK carries a random token of its own per address. Opening it shows a page with a
 *   button; only the button (or a mail program's own unsubscribe button) stops the mails, because
 *   mail scanners open every link. The operators get a bell notification when a reader stops.
 *
 *   SENDING IS READING. A mail gives an address what the report says, so adding an address and sending
 *   a test ask an agent for the permission to read the report beside the one to write
 *   (REPORT_MAIL_WORDS, which the routes and the MCP tool ask). Taking an address off gives nothing
 *   away and asks write alone; the answer then holds the list only for a caller that may read it.
 *
 *   AN OPERATOR WHO STOPS BEING ONE stops getting the report: compliance-record/report-mail-list.ts takes
 *   the account's own address off when the role is taken or the account is closed or erased.
 * @structure
 *   - ReportMailRecipient · REPORT_MAIL_KEY · MAX_RECIPIENTS · REPORT_MAIL_WORDS
 *   - periodStart(every, now) · nextPeriod(every, from) · isDue(recipient, now)
 *   - reportMailView(ctx) — the list, without the tokens
 *   - setReportMailRecipient(ctx, by, input) · removeReportMailRecipient(ctx, by, who)
 *   - takeOffReportMail(ctx, by, who, readsList) — the removal as a caller is answered
 *   - testReportMail(ctx, by, who) — send one now
 *   - recipientOfStopToken(ctx, token) · stopReportMail(ctx, id) — the reader's own decision
 *   - runReportMail(ctx, now) — the core job `compliance-report-mail`
 * @usage registered as the core handler `compliance-report-mail` in services/core-jobs/core-jobs.ts
 * @version-history
 *   v1.1.1 — 2026-12-29 — The key of the list moved to compliance-record/report-mail-list.ts (C-3).
 *   v1.1.0 — 2026-12-29 — REPORT_MAIL_WORDS: adding an address and sending a test ask compliance:read
 *     too, and a removal answers the list only to a caller that may read it (security review portion 90, C-1).
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { LOCALES, toLocale, type Locale } from '../../i18n.js';
import { logger } from '../../utils/logger.js';
import { COMPLIANCE_READ_SCOPE, COMPLIANCE_WRITE_SCOPE } from '../../utils/scope-coverage.js';
import { REPORT_MAIL_KEY } from '../compliance-record/report-mail-list.js';
import { emitChange } from '../event-bus.js';
import { sendMail, type MailOutcome } from '../mail-gate.js';
import { nodeContext } from '../node/context.js';
import { notify } from '../notify.js';
import { recordOperatorNodeAct } from '../operator-record/access-audit.js';
import { listOperatorGhiis } from '../operators.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { securityOwner } from '../security-incident.js';
import { buildComplianceReport, type ComplianceReport } from './report.js';
import { composeReportMail, composeReportWorkbook, type ReportMailEvery } from './report-mail-text.js';

// The key is in compliance-record/, because an operator's address also leaves the list when their account does.
export { REPORT_MAIL_KEY };
export const MAX_RECIPIENTS = 20;
/** The permissions each act on the list asks of something acting for the operator: all of them, in this order. */
export const REPORT_MAIL_WORDS = {
  list: [COMPLIANCE_READ_SCOPE],
  set: [COMPLIANCE_WRITE_SCOPE, COMPLIANCE_READ_SCOPE],
  test: [COMPLIANCE_WRITE_SCOPE, COMPLIANCE_READ_SCOPE],
  remove: [COMPLIANCE_WRITE_SCOPE],
} as const;
/** The page opens with thirty days, so the mail reports on the same window. */
const WINDOW_DAYS = 30;
/** One test mail to an address in this time, whoever asks. */
export const TEST_EVERY_MS = 60_000;
const SPEC = 'aimeat.compliance-report-mail/v1';
const MAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;
const TOKEN = /^[A-Za-z0-9_-]{43}$/;
/** The morning run of the core job (services/core-jobs/job-seeding.ts), for the "next" date the page shows. */
const RUN_AT_MS = (5 * 60 + 45) * 60_000;
const DAY_MS = 86_400_000;
const XLSX_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

/** Who added the address is in the operator's access log and not here: the list outlives an erased account. */
export interface ReportMailRecipient {
  id: string;
  email: string;
  every: ReportMailEvery;
  /** The whole report goes along as an Excel file. */
  full: boolean;
  lang: Locale;
  addedAt: string;
  lastSentAt: string | null;
  /** The open items the last report to this address said. */
  lastOpen: number | null;
  /** The last sending that failed, until one succeeds. */
  lastError: { at: string; why: MailOutcome } | null;
  lastTestAt: string | null;
  stopToken: string;
}
interface ReportMailState { spec: typeof SPEC; recipients: ReportMailRecipient[] }

type Ctx = { storage: Storage; config: AimeatConfig };
export interface Actor { operatorGhii: string; principal: string }
export type ReportMailResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string };

const isEvery = (v: unknown): v is ReportMailEvery => v === 'week' || v === 'month';
const str = (v: unknown): string | null => (typeof v === 'string' ? v : null);

function parse(v: unknown): ReportMailState {
  const list = (v as { recipients?: unknown } | null)?.recipients;
  const recipients = (Array.isArray(list) ? list : []).filter((r): r is ReportMailRecipient =>
    !!r && typeof r === 'object' && typeof r.id === 'string' && typeof r.email === 'string' && MAIL.test(r.email)
    && isEvery(r.every) && typeof r.addedAt === 'string' && typeof r.stopToken === 'string' && TOKEN.test(r.stopToken));
  return {
    spec: SPEC,
    recipients: recipients.map(r => ({
      ...r, full: r.full === true, lang: toLocale(r.lang), lastSentAt: str(r.lastSentAt),
      lastOpen: typeof r.lastOpen === 'number' ? r.lastOpen : null, lastError: r.lastError ?? null, lastTestAt: str(r.lastTestAt),
    })),
  };
}

const read = async (ctx: Ctx): Promise<ReportMailState> =>
  parse((await ctx.storage.getMemory(securityOwner(ctx.config.nodeId), REPORT_MAIL_KEY))?.value);

const write = (ctx: Ctx, mutate: (cur: ReportMailState) => ReportMailState | typeof UNCHANGED): Promise<ReportMailState> =>
  updateRecord<ReportMailState>(ctx.storage, securityOwner(ctx.config.nodeId), REPORT_MAIL_KEY, parse, mutate, { tag: 'compliance-report-mail' });

/** Change one address in the record; an address removed meanwhile stays removed. */
const patch = (ctx: Ctx, id: string, change: Partial<ReportMailRecipient>): Promise<ReportMailState> =>
  write(ctx, cur => (cur.recipients.some(r => r.id === id)
    ? { ...cur, recipients: cur.recipients.map(r => (r.id === id ? { ...r, ...change } : r)) } : UNCHANGED));

// ── When ──────────────────────────────────────────────────────────────────────────────────────

/** The start of the period `now` is in: this week's Monday or this month's first day, 00:00 UTC. */
export function periodStart(every: ReportMailEvery, now: Date): Date {
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate();
  if (every === 'month') return new Date(Date.UTC(y, m, 1));
  return new Date(Date.UTC(y, m, d - ((now.getUTCDay() + 6) % 7)));
}

/** The start of the period after the one `from` is in. */
export function nextPeriod(every: ReportMailEvery, from: Date): Date {
  const start = periodStart(every, from);
  return every === 'month'
    ? new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + 1, 1))
    : new Date(start.getTime() + 7 * DAY_MS);
}

/** Whether this address has had no report since the period began. A new address waits for the next period. */
export function isDue(r: Pick<ReportMailRecipient, 'every' | 'addedAt' | 'lastSentAt'>, now: Date): boolean {
  return Date.parse(r.lastSentAt ?? r.addedAt) < periodStart(r.every, now).getTime();
}

/** When the next report leaves: the run of the next period, or tomorrow's run for one that is late. */
function nextAt(r: ReportMailRecipient, now: Date): string {
  if (!isDue(r, now)) return new Date(nextPeriod(r.every, now).getTime() + RUN_AT_MS).toISOString();
  const today = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()) + RUN_AT_MS;
  return new Date(today > now.getTime() ? today : today + DAY_MS).toISOString();
}

// ── The list ──────────────────────────────────────────────────────────────────────────────────

export interface ReportMailView {
  recipients: Array<{
    id: string; email: string; every: ReportMailEvery; full: boolean; lang: Locale; added_at: string;
    last_sent_at: string | null; last_open: number | null; last_error: { at: string; why: MailOutcome } | null; next_at: string;
  }>;
  max: number;
  /** False when this node has no mail transport: nothing is sent until it has one. */
  mail_on: boolean;
}

/** The addresses with what was sent and what comes next. The stop tokens are never in it. */
export async function reportMailView(ctx: Ctx, now: Date = new Date()): Promise<ReportMailView> {
  const rec = await read(ctx);
  return {
    recipients: rec.recipients.map(r => ({
      id: r.id, email: r.email, every: r.every, full: r.full, lang: r.lang, added_at: r.addedAt,
      last_sent_at: r.lastSentAt, last_open: r.lastOpen, last_error: r.lastError, next_at: nextAt(r, now),
    })),
    max: MAX_RECIPIENTS,
    mail_on: !!nodeContext().email?.enabled,
  };
}

const refused = (status: number, code: string, message: string) => ({ ok: false as const, status, code, message });
const notFound = () => refused(404, 'NOT_FOUND', 'No such address gets the compliance report. The list names the ones that do.');

/** The address `who` names: its id or the address itself. */
const find = (rec: ReportMailState, who: string): ReportMailRecipient | undefined => {
  const w = who.trim().toLowerCase();
  return rec.recipients.find(r => r.id === who || r.email === w);
};

function told(by: Actor, action: string, meta: Record<string, string | number>): void {
  recordOperatorNodeAct({ operatorGhii: by.operatorGhii, actorGaii: by.principal, area: 'compliance_report_mail', action, meta });
  emitChange('compliance');
}

/**
 * Add an address, or change how often and what an address already on the list gets. What a change
 * leaves out stays; a new address gets the summary once a month in the node's language unless told.
 */
export async function setReportMailRecipient(
  ctx: Ctx, by: Actor, input: { email: string; every?: ReportMailEvery; full?: boolean; lang?: Locale }, now: Date = new Date(),
): Promise<ReportMailResult<ReportMailView>> {
  const email = input.email.trim().toLowerCase();
  if (!MAIL.test(email) || email.length > 254) return refused(400, 'INVALID_INPUT', `"${input.email.slice(0, 80)}" is not an email address.`);
  if (input.every !== undefined && !isEvery(input.every)) return refused(400, 'INVALID_INPUT', '`every` is "week" or "month".');
  if (input.lang !== undefined && !LOCALES.includes(input.lang)) return refused(400, 'INVALID_INPUT', `\`lang\` is one of ${LOCALES.join(', ')}.`);
  let full = false;
  let added = false;
  await write(ctx, (cur) => {
    full = false; added = false;
    const have = cur.recipients.find(r => r.email === email);
    if (have) {
      const next = { ...have, every: input.every ?? have.every, full: input.full ?? have.full, lang: input.lang ?? have.lang };
      return { ...cur, recipients: cur.recipients.map(r => (r.id === have.id ? next : r)) };
    }
    if (cur.recipients.length >= MAX_RECIPIENTS) { full = true; return UNCHANGED; }
    added = true;
    return {
      ...cur,
      recipients: [...cur.recipients, {
        id: randomBytes(8).toString('hex'), email, every: input.every ?? 'month', full: input.full ?? false,
        lang: input.lang ?? toLocale(ctx.config.siteLinks?.defaultLocale), addedAt: now.toISOString(),
        lastSentAt: null, lastOpen: null, lastError: null, lastTestAt: null, stopToken: randomBytes(32).toString('base64url'),
      }],
    };
  });
  if (full) return refused(409, 'LIMIT_REACHED', `At most ${MAX_RECIPIENTS} addresses get the report. Remove one first.`);
  told(by, added ? 'add' : 'set', { ...(input.every ? { every: input.every } : {}), ...(input.full !== undefined ? { full: String(input.full) } : {}) });
  return { ok: true, data: await reportMailView(ctx, now) };
}

/** Take an address off the list, by its id or the address itself. */
export async function removeReportMailRecipient(ctx: Ctx, by: Actor, who: string): Promise<ReportMailResult<ReportMailView>> {
  let gone = false;
  await write(ctx, (cur) => {
    const hit = find(cur, who);
    gone = !!hit;
    return hit ? { ...cur, recipients: cur.recipients.filter(r => r.id !== hit.id) } : UNCHANGED;
  });
  if (!gone) return notFound();
  told(by, 'remove', {});
  return { ok: true, data: await reportMailView(ctx) };
}

/** The same removal, answered with the list only when the caller may read it (`readsList`). */
export async function takeOffReportMail(ctx: Ctx, by: Actor, who: string, readsList: boolean): Promise<ReportMailResult<ReportMailView | { removed: true }>> {
  const r = await removeReportMailRecipient(ctx, by, who);
  return r.ok && !readsList ? { ok: true, data: { removed: true } } : r;
}

// ── Sending ───────────────────────────────────────────────────────────────────────────────────

/** The page the stop link opens (public/views/report-mail-stop.js). */
const stopPage = (ctx: Ctx, token: string): string => `${ctx.config.baseUrl}/v1/report-mail-stop?token=${encodeURIComponent(token)}`;
/** The address a mail program's own unsubscribe button posts to (RFC 8058). */
const stopPost = (ctx: Ctx, token: string): string => `${ctx.config.baseUrl}/v1/public/compliance-report-mail/stop?token=${encodeURIComponent(token)}`;

/** Send `report` to one address. */
async function send(ctx: Ctx, r: ReportMailRecipient, report: ComplianceReport, workbook: () => Promise<Buffer>, test: boolean): Promise<MailOutcome> {
  const mail = composeReportMail(report, {
    lang: r.lang, every: r.every, full: r.full, previous: r.lastOpen, test,
    nodeId: ctx.config.nodeId, pageUrl: `${ctx.config.baseUrl}/v1/admin?tab=compliance`, stopUrl: stopPage(ctx, r.stopToken),
  });
  const attachments = r.full
    ? [{ filename: `compliance-${report.scope.generated_at.slice(0, 10)}.xlsx`, content: await workbook(), contentType: XLSX_TYPE }]
    : [];
  return sendMail(
    nodeContext().email,
    { kind: 'operator', to: r.email, why: 'An address the operators named for the compliance report (compliance.report_mail).' },
    {
      form: 'attachments', ...mail, attachments,
      opts: { headers: { 'List-Unsubscribe': `<${stopPost(ctx, r.stopToken)}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' } },
    },
  );
}

/** The workbook of `report` in each language, made once however many addresses ask for it. */
function workbooks(report: ComplianceReport): (lang: Locale) => Promise<Buffer> {
  const made = new Map<Locale, Promise<Buffer>>();
  return (lang) => {
    const have = made.get(lang) ?? composeReportWorkbook(report, lang);
    made.set(lang, have);
    return have;
  };
}

const freshReport = (ctx: Ctx): Promise<ComplianceReport> => buildComplianceReport(ctx.storage, ctx.config, { sinceDays: WINDOW_DAYS });

/** Send one report now to an address on the list, marked as a test. */
export async function testReportMail(ctx: Ctx, by: Actor, who: string, now: Date = new Date()): Promise<ReportMailResult<{ email: string; sent: boolean }>> {
  if (!nodeContext().email?.enabled) return refused(409, 'MAIL_OFF', 'This node sends no mail, so no report reaches anyone. Set the mail transport on the admin Email page first.');
  let hit: ReportMailRecipient | undefined;
  let soon = false;
  await write(ctx, (cur) => {
    hit = find(cur, who);
    soon = !!hit?.lastTestAt && now.getTime() - Date.parse(hit.lastTestAt) < TEST_EVERY_MS;
    if (!hit || soon) return UNCHANGED;
    const id = hit.id;
    return { ...cur, recipients: cur.recipients.map(r => (r.id === id ? { ...r, lastTestAt: now.toISOString() } : r)) };
  });
  if (!hit) return notFound();
  if (soon) return refused(429, 'TOO_SOON', 'A test went to this address less than a minute ago. Wait a moment and try again.');
  const to = hit;
  const report = await freshReport(ctx);
  const books = workbooks(report);
  const outcome = await send(ctx, to, report, () => books(to.lang), true);
  told(by, 'test', { outcome });
  if (outcome !== 'sent') {
    // Nothing reached the address, so the operator may try again at once: the wait is for a test that went.
    await patch(ctx, to.id, { lastTestAt: null });
    return refused(502, 'MAIL_FAILED', 'The mail server did not take the message. The admin Email page shows its last error.');
  }
  return { ok: true, data: { email: to.email, sent: true } };
}

/** The core job: send the report to every address that is due. */
export async function runReportMail(ctx: Ctx, now: Date = new Date()): Promise<{ due: number; sent: number; failed: number }> {
  const due = (await read(ctx)).recipients.filter(r => isDue(r, now));
  if (due.length === 0) return { due: 0, sent: 0, failed: 0 };
  if (!nodeContext().email?.enabled) {
    logger.warn('compliance report mail: addresses are due, and this node sends no mail', { due: due.length });
    return { due: due.length, sent: 0, failed: 0 };
  }
  const report = await freshReport(ctx);
  const open = report.open_items?.total ?? 0;
  const books = workbooks(report);
  let sent = 0, failed = 0;
  for (const { id } of due) {
    // Claimed on the record as it is now: an address stopped, or served by another process, meanwhile is left alone.
    let before: ReportMailRecipient | undefined;
    await write(ctx, (cur) => {
      const r = cur.recipients.find(x => x.id === id);
      before = r && isDue(r, now) ? r : undefined;
      return before ? { ...cur, recipients: cur.recipients.map(x => (x.id === id ? { ...x, lastSentAt: now.toISOString() } : x)) } : UNCHANGED;
    });
    if (!before) continue;
    const to = before;
    let outcome: MailOutcome = 'failed';
    try {
      outcome = await send(ctx, to, report, () => books(to.lang), false);
    } catch (err) {
      logger.warn('compliance report mail: a report could not be sent', { error: String(err) });
    }
    if (outcome === 'sent') {
      sent++;
      await patch(ctx, id, { lastOpen: open, lastError: null });
    } else {
      failed++;
      await patch(ctx, id, { lastSentAt: to.lastSentAt, lastError: { at: now.toISOString(), why: outcome } });
    }
  }
  emitChange('compliance');
  logger.info('compliance report mail: the run is done', { due: due.length, sent, failed, open });
  return { due: due.length, sent, failed };
}

// ── The reader stops the mails ────────────────────────────────────────────────────────────────

/** The address a stop token belongs to, or null. */
export async function recipientOfStopToken(ctx: Ctx, token: unknown): Promise<{ id: string } | null> {
  if (typeof token !== 'string' || !TOKEN.test(token)) return null;
  const hit = (await read(ctx)).recipients.find(r => r.stopToken === token);
  return hit ? { id: hit.id } : null;
}

/** The reader's own decision: the address leaves the list, and the operators are told by bell. */
export async function stopReportMail(ctx: Ctx, id: string): Promise<{ stopped: true }> {
  let email = '';
  await write(ctx, (cur) => {
    const hit = cur.recipients.find(r => r.id === id);
    email = hit?.email ?? '';
    return hit ? { ...cur, recipients: cur.recipients.filter(r => r.id !== id) } : UNCHANGED;
  });
  if (email) {
    for (const ghii of await listOperatorGhiis(ctx.storage, ctx.config)) {
      await notify(ctx.storage, ghii, {
        type: 'compliance_report_mail_stopped', title: `${email} no longer gets the compliance report`,
        body: 'The reader stopped the mails from the link in the mail. The address is off the list.',
        link: '/v1/admin?tab=compliance', i18n: { key: 'compliance_report_mail_stopped', vars: { email } },
      });
      emitChange('notifications', ghii);
    }
    emitChange('compliance');
  }
  return { stopped: true };
}
