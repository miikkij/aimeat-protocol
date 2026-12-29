/**
 * @file src/services/notifications/operator-alerts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the people who run this node are told when something needs them, and how: per
 *   alert, nothing, a bell notification, a bell notification and an email at once, or a bell
 *   notification and a place in one email a day. A person's own four email switches
 *   (services/notifications/settings.ts) are another thing and stay as they are: these alerts are
 *   about the node, and go to its operators.
 *
 *   THE ALERTS. A security incident opened; a finding of the usage watch of class attack or
 *   malicious at severity high or critical; agents stopped on a reach wider than one agent; an event
 *   target that stopped taking events; the node's own state (its database or its mail transport);
 *   a custom domain's certificate that failed; a blocking hook with no action to call; a scheduled
 *   job of the node that failed. The last three were bell notifications before this file and keep
 *   that default.
 *
 *   WHO GETS THE EMAIL. Every operator account with a verified address, and the further addresses
 *   the operators named here (a SOC's mailbox), at most MAX_EMAILS. An address is written by an
 *   operator, so it is sent to as the operator's own (mail-gate.ts, intent `operator`).
 *
 *   NEVER IN THE WAY. raiseOperatorAlert never throws and is not awaited by the event it reports.
 *   At most EMAILS_PER_HOUR immediate emails leave per alert in an hour from one process; the ones
 *   past it go into the day's email, so a burst is told once and nothing is left out.
 *
 *   THE SETTINGS are one record, `security.operator-alerts`, under the node's security account,
 *   written on its version. The day's email is claimed before it is sent, so two processes running
 *   the sweep send one.
 * @structure OPERATOR_ALERTS · ALERT_CHANNELS · ALERT_DEFAULTS · raiseOperatorAlert · operatorAlertsView ·
 *   setOperatorAlerts · testOperatorAlert · sweepOperatorAlertDigest · alertEmail
 * @version-history
 *   2026-12-29 — The alert ai_key_spent: the node's own AI key has no money left.
 *   v1.0.1 — 2026-12-19 — An alert tells each operator's open pages through the live event
 *     `notifications`: the bell showed a new alert only after a reload.
 *   v1.0.0 — 2026-12-19 — Initial (wish-aimeat-node-tapahtumien-l-hetys-useaan-ulkoiseen-j-rjestelm-).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { createT, toLocale, type Locale } from '../../i18n.js';
import { escapeHtml as esc } from '../../utils/html-escape.js';
import { logger } from '../../utils/logger.js';
import { wrapHtml } from '../email/templates.js';
import { emitChange } from '../event-bus.js';
import { sendMail } from '../mail-gate.js';
import { nodeContext } from '../node/context.js';
import { notify, type NotifyInput } from '../notify.js';
import { recordOperatorNodeAct } from '../operator-record/access-audit.js';
import { listOperatorGhiis } from '../operators.js';
import { provenOwnerAddress } from '../email/owner-mail-address.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { securityOwner } from '../security-incident.js';
import { appendMailLog } from './settings.js';
import { digestText } from './sweeps.js';

export const OPERATOR_ALERTS = [
    'security_incident', 'usage_watch_finding', 'agents_stopped', 'export_failed', 'node_degraded',
    'certificate_failed', 'hook_action_missing', 'job_failed', 'content_reported', 'ai_key_spent',
] as const;
export type OperatorAlert = typeof OPERATOR_ALERTS[number];
export const ALERT_CHANNELS = ['off', 'bell', 'email', 'digest'] as const;
export type AlertChannel = typeof ALERT_CHANNELS[number];

/**
 * What an alert does until an operator chooses. A security incident and the node's own state are
 * mailed at once. A failed job is off: the node already writes its operators a message about it
 * (services/schedule/system-fault-report.ts).
 */
export const ALERT_DEFAULTS: Readonly<Record<OperatorAlert, AlertChannel>> = {
    security_incident: 'email', node_degraded: 'email',
    usage_watch_finding: 'bell', agents_stopped: 'bell', export_failed: 'bell',
    certificate_failed: 'bell', hook_action_missing: 'bell', job_failed: 'off', content_reported: 'bell', ai_key_spent: 'bell',
};

export const OPERATOR_ALERTS_KEY = 'security.operator-alerts';
const SPEC = 'aimeat.operator-alerts/v1';
export const MAX_EMAILS = 5;
const MAX_PENDING = 200;
/** The most immediate emails one alert sends in an hour from one process; the rest wait for the day's email. */
export const EMAILS_PER_HOUR = 10;
const DAY_MS = 86_400_000;
const SECURITY_PAGE = '/v1/admin?tab=security';
const MAIL = /^[^\s@<>"',;]+@[^\s@<>"',;]+\.[^\s@<>"',;]+$/;

interface PendingItem { alert: OperatorAlert; at: string; title: string; body: string; link?: string; i18n?: NotifyInput['i18n'] }
interface AlertsRecord {
    spec: typeof SPEC;
    alerts: Partial<Record<OperatorAlert, AlertChannel>>;
    emails: string[];
    pending: PendingItem[];
    /** How many items left `pending` unsent because it was full. */
    pendingDropped: number;
    lastDigestAt: string | null;
}

type Ctx = { storage: Storage; config: AimeatConfig };
export interface Actor { operatorGhii: string; principal: string }
export type AlertsResult<T> = { ok: true; data: T } | { ok: false; status: number; code: string; message: string };

const isAlert = (v: unknown): v is OperatorAlert => typeof v === 'string' && (OPERATOR_ALERTS as readonly string[]).includes(v);
const isChannel = (v: unknown): v is AlertChannel => typeof v === 'string' && (ALERT_CHANNELS as readonly string[]).includes(v);

function parse(v: unknown): AlertsRecord {
    const r = (v && typeof v === 'object' ? v : {}) as Partial<AlertsRecord>;
    const alerts: Partial<Record<OperatorAlert, AlertChannel>> = {};
    for (const [k, c] of Object.entries(r.alerts ?? {})) if (isAlert(k) && isChannel(c)) alerts[k] = c;
    return {
        spec: SPEC, alerts,
        emails: Array.isArray(r.emails) ? r.emails.filter((e): e is string => typeof e === 'string' && MAIL.test(e)).slice(0, MAX_EMAILS) : [],
        pending: Array.isArray(r.pending) ? r.pending.filter(p => p && isAlert(p.alert) && typeof p.title === 'string').slice(-MAX_PENDING) : [],
        pendingDropped: typeof r.pendingDropped === 'number' ? r.pendingDropped : 0,
        lastDigestAt: typeof r.lastDigestAt === 'string' ? r.lastDigestAt : null,
    };
}

async function read(ctx: Ctx): Promise<AlertsRecord> {
    const rec = await ctx.storage.getMemory(securityOwner(ctx.config.nodeId), OPERATOR_ALERTS_KEY);
    return parse(rec?.value);
}

const write = (ctx: Ctx, mutate: (cur: AlertsRecord) => AlertsRecord | typeof UNCHANGED): Promise<AlertsRecord> =>
    updateRecord<AlertsRecord>(ctx.storage, securityOwner(ctx.config.nodeId), OPERATOR_ALERTS_KEY, parse, mutate, { tag: 'operator-alerts' });

const channelOf = (rec: AlertsRecord, alert: OperatorAlert): AlertChannel => rec.alerts[alert] ?? ALERT_DEFAULTS[alert];

// process-local: each process counts the immediate emails it sent per alert, so N processes allow N times EMAILS_PER_HOUR.
const mailedAt = new Map<OperatorAlert, number[]>();

/** Take one of the alert's hourly slots; false when this process used them. */
function takeHourlySlot(alert: OperatorAlert, now: number): boolean {
    const recent = (mailedAt.get(alert) ?? []).filter(at => now - at < 3_600_000);
    if (recent.length >= EMAILS_PER_HOUR) { mailedAt.set(alert, recent); return false; }
    recent.push(now);
    mailedAt.set(alert, recent);
    return true;
}

/**
 * The email of one alert, or of the day's alerts: the subject names this node, each alert has its
 * title, its time and its sentence, and one button opens the admin Security page.
 */
export function alertEmail(items: readonly PendingItem[], locale: Locale, o: { nodeId: string; baseUrl: string; dropped?: number }): { subject: string; html: string; text: string } {
    const t = createT(locale);
    const said = items.map(i => ({ ...digestText({ title: i.title, body: i.body, i18n: i.i18n }, locale), at: i.at, link: i.link }));
    const one = said.length === 1;
    const subject = one
        ? t('operatorAlerts.email.subject', { node: o.nodeId, title: said[0].title })
        : t('operatorAlerts.email.digestSubject', { node: o.nodeId, count: String(said.length) });
    const lead = one ? t('operatorAlerts.email.lead', { node: o.nodeId }) : t('operatorAlerts.email.digestLead', { node: o.nodeId, count: String(said.length) });
    const page = `${o.baseUrl}${one && said[0].link ? said[0].link : SECURITY_PAGE}`;
    const button = t('operatorAlerts.email.button');
    const why = t('operatorAlerts.email.why', { node: o.nodeId });
    const more = o.dropped ? t('operatorAlerts.email.dropped', { count: String(o.dropped) }) : '';
    const html = wrapHtml(esc(subject), `
    <p>${esc(lead)}</p>
    ${said.map(s => `<p><strong>${esc(s.title)}</strong><br>${esc(s.body)}<br><span style="color:#777;font-size:12px;">${esc(s.at)}</span></p>`).join('')}
    ${more ? `<p>${esc(more)}</p>` : ''}
    <p style="text-align: center;"><a href="${esc(page)}" class="btn">${esc(button)}</a></p>
    <p class="url-fallback">${esc(page)}</p>
    <p style="color:#777;font-size:12px;">${esc(why)}</p>
  `, locale);
    const text = [subject, '', lead, '', ...said.flatMap(s => [`${s.title} (${s.at})`, s.body, '']), ...(more ? [more, ''] : []), `${button}: ${page}`, '', why].join('\n');
    return { subject, html, text };
}

/** Send `items` as one email to every operator with a verified address and to the further addresses. */
async function mailOperators(ctx: Ctx, rec: AlertsRecord, items: readonly PendingItem[], dropped = 0): Promise<{ sent: number; tried: number; mail_off: boolean }> {
    const email = nodeContext().email;
    if (!email?.enabled) return { sent: 0, tried: 0, mail_off: true };
    const o = { nodeId: ctx.config.nodeId, baseUrl: ctx.config.baseUrl, dropped };
    const seen = new Set<string>();
    let sent = 0, tried = 0;
    for (const ghii of await listOperatorGhiis(ctx.storage, ctx.config)) {
        const g = await ctx.storage.getGHII(ghii);
        const to = provenOwnerAddress(g);
        if (!g || !to || seen.has(to.toLowerCase())) continue;
        seen.add(to.toLowerCase());
        tried++;
        const m = alertEmail(items, toLocale(g.locale), o);
        if (await sendMail(email, { kind: 'owner', account: g }, { form: 'html', ...m }) === 'sent') {
            sent++;
            await appendMailLog(ctx.storage, ghii, { kind: 'operator_alert', subject: m.subject });
        }
    }
    // A further address has no account, so no language of its own: the node's default language (site.default_locale).
    const nodeLocale = toLocale(ctx.config.siteLinks?.defaultLocale);
    for (const to of rec.emails) {
        if (seen.has(to.toLowerCase())) continue;
        seen.add(to.toLowerCase());
        tried++;
        const m = alertEmail(items, nodeLocale, o);
        if (await sendMail(email, { kind: 'operator', to, why: 'An address the operators named for the node\'s alerts (security.operator-alerts).' }, { form: 'html', ...m }) === 'sent') sent++;
    }
    return { sent, tried, mail_off: false };
}

/** Put `item` into the day's email; the oldest item leaves a full list and is counted. */
async function queueForDigest(ctx: Ctx, item: PendingItem): Promise<void> {
    await write(ctx, cur => {
        const over = cur.pending.length + 1 - MAX_PENDING;
        return { ...cur, pending: [...cur.pending, item].slice(-MAX_PENDING), pendingDropped: cur.pendingDropped + Math.max(0, over) };
    });
}

/**
 * Tell the operators of `alert` on the channel they chose for it. `input` is the bell notification:
 * its title and body are the English text, and its `i18n` key says them in each reader's language,
 * in the bell and in the email alike. Never throws. Answers the channel that was used.
 */
export async function raiseOperatorAlert(ctx: Ctx, alert: OperatorAlert, input: NotifyInput): Promise<AlertChannel> {
    try {
        const rec = await read(ctx);
        const channel = channelOf(rec, alert);
        if (channel === 'off') return 'off';
        const notice: NotifyInput = { link: SECURITY_PAGE, ...input };
        const operators = await listOperatorGhiis(ctx.storage, ctx.config);
        await Promise.all(operators.map(ghii => notify(ctx.storage, ghii, notice)));
        // An operator's open page hears of it at once (notify stores and pushes; the live event is the caller's).
        for (const ghii of operators) emitChange('notifications', ghii);
        if (channel === 'bell') return 'bell';
        const item: PendingItem = { alert, at: new Date().toISOString(), title: notice.title, body: notice.body ?? '', ...(notice.link ? { link: notice.link } : {}), ...(notice.i18n ? { i18n: notice.i18n } : {}) };
        if (channel === 'email' && takeHourlySlot(alert, Date.now())) {
            const r = await mailOperators(ctx, rec, [item]);
            if (r.mail_off) logger.warn('operator alerts: an alert is set to email, and this node sends no mail', { alert });
            return 'email';
        }
        // The day's email: the operators chose it, or this hour's immediate emails are used.
        await queueForDigest(ctx, item);
        return 'digest';
    } catch (err) {
        logger.warn('operator alerts: an alert could not be told', { alert, error: String(err) });
        return 'off';
    }
}

/** The alerts with the channel each has now, who gets the email, and what waits for the day's email. */
export async function operatorAlertsView(ctx: Ctx): Promise<{
    alerts: Array<{ id: OperatorAlert; channel: AlertChannel; default: AlertChannel }>;
    channels: readonly AlertChannel[]; emails: string[]; max_emails: number; mail_on: boolean;
    recipients: { operators: number; operators_with_address: number; further_addresses: number };
    digest: { waiting: number; last_sent_at: string | null; every_hours: number };
    emails_per_hour: number;
}> {
    const rec = await read(ctx);
    const operators = await listOperatorGhiis(ctx.storage, ctx.config);
    let withAddress = 0;
    for (const ghii of operators) if (provenOwnerAddress(await ctx.storage.getGHII(ghii))) withAddress++;
    return {
        alerts: OPERATOR_ALERTS.map(id => ({ id, channel: channelOf(rec, id), default: ALERT_DEFAULTS[id] })),
        channels: ALERT_CHANNELS, emails: rec.emails, max_emails: MAX_EMAILS, mail_on: !!nodeContext().email?.enabled,
        recipients: { operators: operators.length, operators_with_address: withAddress, further_addresses: rec.emails.length },
        digest: { waiting: rec.pending.length, last_sent_at: rec.lastDigestAt, every_hours: 24 },
        emails_per_hour: EMAILS_PER_HOUR,
    };
}

/**
 * Change the channel of one or more alerts (`alerts`: { <alert>: off | bell | email | digest }) and
 * the further addresses (`emails`, the whole list). What is left out stays.
 */
export async function setOperatorAlerts(ctx: Ctx, by: Actor, input: Record<string, unknown>): Promise<AlertsResult<Awaited<ReturnType<typeof operatorAlertsView>>>> {
    const bad = (message: string) => ({ ok: false as const, status: 400, code: 'INVALID_INPUT', message });
    const changes: Partial<Record<OperatorAlert, AlertChannel>> = {};
    if (input.alerts !== undefined) {
        if (!input.alerts || typeof input.alerts !== 'object' || Array.isArray(input.alerts)) return bad('`alerts` is an object: { "<alert>": "off" | "bell" | "email" | "digest" }.');
        for (const [k, c] of Object.entries(input.alerts as Record<string, unknown>)) {
            if (!isAlert(k)) return bad(`"${k}" is not an alert. The alerts are ${OPERATOR_ALERTS.join(', ')}.`);
            if (!isChannel(c)) return bad(`The channel of ${k} is one of ${ALERT_CHANNELS.join(', ')}.`);
            changes[k] = c;
        }
    }
    let emails: string[] | undefined;
    if (input.emails !== undefined) {
        if (!Array.isArray(input.emails) || input.emails.length > MAX_EMAILS) return bad(`\`emails\` is a list of at most ${MAX_EMAILS} addresses.`);
        const list = input.emails.map(e => String(e).trim());
        const wrong = list.find(e => !MAIL.test(e) || e.length > 254);
        if (wrong !== undefined) return bad(`"${wrong}" is not an email address.`);
        emails = [...new Set(list.map(e => e.toLowerCase()))];
    }
    if (!Object.keys(changes).length && emails === undefined) return bad('Give `alerts`, `emails` or both.');
    await write(ctx, cur => ({ ...cur, alerts: { ...cur.alerts, ...changes }, ...(emails ? { emails } : {}) }));
    recordOperatorNodeAct({
        operatorGhii: by.operatorGhii, actorGaii: by.principal, area: 'operator_alerts', action: 'set',
        meta: { ...Object.fromEntries(Object.entries(changes).map(([k, c]) => [k, c as string])), ...(emails ? { emails: emails.length } : {}) },
    });
    return { ok: true, data: await operatorAlertsView(ctx) };
}

/**
 * Send one test alert now: a bell notification to the caller's own operator account, or an email
 * to every address the alerts go to. Answers how many were sent.
 */
export async function testOperatorAlert(ctx: Ctx, by: Actor, channel: 'bell' | 'email'): Promise<AlertsResult<{ channel: 'bell' | 'email'; sent: number; tried: number; mail_on: boolean; note: string }>> {
    const item: PendingItem = {
        alert: 'node_degraded', at: new Date().toISOString(), title: 'A test alert', body: 'Nothing happened. An operator asked this server to send one alert, to see that it arrives.',
        i18n: { key: 'operator_alert_test' },
    };
    recordOperatorNodeAct({ operatorGhii: by.operatorGhii, actorGaii: by.principal, area: 'operator_alerts', action: 'test', meta: { channel } });
    if (channel === 'bell') {
        const r = await notify(ctx.storage, by.operatorGhii, { type: 'security_operator_alert_test', title: item.title, body: item.body, link: SECURITY_PAGE, i18n: item.i18n });
        emitChange('notifications', by.operatorGhii);
        return { ok: true, data: { channel, sent: r.stored ? 1 : 0, tried: 1, mail_on: !!nodeContext().email?.enabled, note: 'One bell notification to your own account.' } };
    }
    const r = await mailOperators(ctx, await read(ctx), [item]);
    if (r.mail_off) return { ok: false, status: 409, code: 'MAIL_OFF', message: 'This node sends no mail, so no alert reaches anyone by email. Set the mail transport on the admin Email page first.' };
    return { ok: true, data: { channel, sent: r.sent, tried: r.tried, mail_on: true, note: r.tried ? 'One email to every operator with a verified address and to each further address.' : 'No operator has a verified address and no further address is set, so nobody was mailed.' } };
}

/**
 * The day's email: what waited is sent as one email when a day has passed since the last one. The
 * list is taken out of the record before the send, and put back when nothing could be sent.
 */
export async function sweepOperatorAlertDigest(ctx: Ctx, nowMs: number = Date.now()): Promise<{ sent: number; items: number }> {
    if (!nodeContext().email?.enabled) return { sent: 0, items: 0 };
    let taken: PendingItem[] = [];
    let dropped = 0;
    let before: string | null = null;
    const rec = await write(ctx, cur => {
        taken = [];
        if (!cur.pending.length) return UNCHANGED;
        if (cur.lastDigestAt && nowMs - Date.parse(cur.lastDigestAt) < DAY_MS) return UNCHANGED;
        taken = cur.pending; dropped = cur.pendingDropped; before = cur.lastDigestAt;
        return { ...cur, pending: [], pendingDropped: 0, lastDigestAt: new Date(nowMs).toISOString() };
    });
    if (!taken.length) return { sent: 0, items: 0 };
    const items = taken;
    const r = await mailOperators(ctx, rec, items, dropped);
    if (r.sent === 0) {
        // Nobody got it: the items go back in front of what arrived meanwhile, and the day starts over.
        await write(ctx, cur => ({ ...cur, pending: [...items, ...cur.pending].slice(-MAX_PENDING), pendingDropped: cur.pendingDropped + dropped, lastDigestAt: before }));
    }
    return { sent: r.sent, items: items.length };
}
