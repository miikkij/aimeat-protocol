/**
 * @file src/services/notifications/settings.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an owner decided about their own notifications, in one memory record
 *   (`notifications.settings`, under a reserved prefix a granted app cannot write): per sender, does it
 *   reach their devices as a push, or the bell only, or nowhere (muted); for the node's own
 *   notifications the same by GROUP (organisms, messages, workflows, apps, account); quiet hours
 *   with the groups that may break them; how often one sender may push; and whether unread
 *   notifications are mailed as a digest. `notify()` reads it before it writes or pushes, the
 *   Notifications page reads and writes it, the sweeps read it. Also the one place that says which
 *   SENDER a notification came from (`sourceOf`) and which group a type belongs to (`groupOfType`),
 *   including for records written before the source travelled with them.
 * @structure NOTIF_SETTINGS_KEY · types · defaultSettings · normalizeSettings ·
 *   readNotificationSettingsStrict · readNotificationSettings · updateNotificationSettings ·
 *   renameAppInNotificationSettings ·
 *   groupOfType · groupOfNotice · senderKey · sourceOf · prefsFor · quietState · localMinutes
 * @usage const s = await readNotificationSettings(storage, ghii); const p = prefsFor(s, source, type);
 *   await updateNotificationSettings(storage, ghii, cur => ({ ...cur, lastDigestAt }));
 * @version-history
 *   2027-01-02 — endAppInNotificationSettings: a person's choice for an app that is gone goes.
 *   v1.8.1 — 2026-12-26 — renameAppInNotificationSettings: a person's choice for an app that moves with its
 *     grants stays (security review portion 76).
 *   v1.8.0 — 2026-12-24 — EmailPrefs.teamStart (on unless switched off) and the mail log kind
 *     `team_start`: the email in which a team's lead asks for a first matter (services/team/start-message.ts).
 *   v1.7.0 — 2026-12-22 — groupOfNotice: the group of a notice from an app, an agent, an outside app or
 *     an extension comes from its sender, not from the type the sender wrote, so it cannot pass the
 *     quiet hours as a message (security review portion 32, F-0038786625, F-b060119c13).
 *   v1.6.0 — 2026-11-14 — `help_*` notifications (Ask someone who knows) are in the messages group.
 *   v1.5.0 — 2026-11-08 — Sender kind `ecosystem`: an outside app's notification is its own sender,
 *     keyed by its GEAI, so the owner can tell it apart and mute it (secaudit2026nov08 round 14,
 *     notification-create:ecosystem-sender-labelled-as-owner).
 *   v1.4.0 — 2026-10-28 — EmailPrefs.agentNarrowed is gone: the node no longer narrows an agent by
 *     itself, so there is no such email. The mail log kind `agent_narrowed` stays for the entries
 *     already written; a stored `agentNarrowed` is ignored.
 *   v1.3.1 — 2026-10-18 — appendMailLog and updateNotificationSettings write with updateRecord, on the
 *     version they read; serialByKey stays for this process's own order.
 *   v1.3.0 — 2026-10-18 — EmailPrefs.agentNarrowed (on unless switched off) and the mail log kind
 *     `agent_narrowed`: the email when the node narrows an agent that held all permissions
 *     (services/scope-auto-narrow.ts).
 *   v1.2.0 — 2026-10-17 — EmailPrefs.agentAsks (on unless switched off) and the mail log kind
 *     `agent_ask`: the email when an agent asks to be allowed something (services/permission/permission-ask-notice.ts).
 *   v1.1.0 — 2026-09-13 — Three ways a real record could be replaced with an older or a default one
 *     (docs/pitfalls.md §84). readNotificationSettingsStrict throws on a failed read and is what the
 *     settings and senders doors now read; updateNotificationSettings replaces
 *     writeNotificationSettings and reads the record immediately before it writes, one write per
 *     owner at a time. readNotificationSettings keeps its forgiving read for deciding delivery.
 *   v1.0.1 — 2026-09-13 — localMinutes says out loud when a timezone is unknown, the way validTz()
 *     twelve lines above it already did. Silently, an unknown zone put a person's quiet hours in
 *     UTC and woke them up. Found by no-silent-catch's fourth shape.
 *   v1.0.0 — 2026-08-30 — Initial (design canvas "AIMEAT Ilmoitusten sivu", direction A).
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { serialByKey } from '../../utils/serial-by-key.js';
import { updateMemoryRecord, updateRecord, UNCHANGED } from '../record-cas.js';
import { equalAppId } from '../../utils/app-name-match.js';

/** Under the reserved `notifications.` prefix (utils/reserved-keys.ts): a granted app cannot write it. */
export const NOTIF_SETTINGS_KEY = 'notifications.settings';

export type SenderKind = 'aimeat' | 'app' | 'extension' | 'agent' | 'owner' | 'ecosystem';
/** Who sent a notification. `id` is the stable handle (an app's owner/file, an extension's name,
 *  an agent's GAII, an outside app's GEAI); `name` is what a person reads. */
export interface NotifSource { kind: SenderKind; name: string; id?: string }
export type NotifGroup = 'organisms' | 'messages' | 'workflows' | 'apps' | 'account' | 'other';
export const NOTIF_GROUPS: NotifGroup[] = ['organisms', 'messages', 'workflows', 'apps', 'account', 'other'];

export interface SenderPrefs { push?: boolean; muted?: boolean }
export interface QuietHours { start: string; end: string; tz: string; breakthrough: NotifGroup[] }
/** The emails the node sends to the owner's own address that are theirs to switch off. The security
 *  mails (a code, a login link, a password reset) always go. `nudge` undefined means "never decided
 *  here", and the inactivity nudge then falls back to the switch it read before this record existed. */
export interface EmailPrefs {
  workflowEnd: boolean;
  nudge?: boolean;
  /** One of the person's agents asks to be allowed something it was refused (services/permission/permission-ask-notice.ts). On unless switched off. */
  agentAsks: boolean;
  /** A lead of the person's team asks them to bring a matter to it (services/team/start-message.ts). On unless switched off. */
  teamStart: boolean;
}
export interface NotificationSettings {
  /** The node's own notifications, by group. */
  groups: Partial<Record<NotifGroup, SenderPrefs>>;
  /** Everyone else, by senderKey(). */
  senders: Record<string, SenderPrefs>;
  quiet: QuietHours | null;
  /** One push per sender per this many minutes; the rest are summarised. 0 = every push at once. */
  throttleMinutes: number;
  emailDigest: { enabled: boolean; afterHours: number };
  email: EmailPrefs;
  lastDigestAt: string | null;
}

export function defaultSettings(): NotificationSettings {
  return { groups: {}, senders: {}, quiet: null, throttleMinutes: 10, emailDigest: { enabled: false, afterHours: 8 }, email: { workflowEnd: true, agentAsks: true, teamStart: true }, lastDigestAt: null };
}

/** The last emails the node sent to the owner's own address: what and when, never the content. */
export const MAIL_LOG_KEY = 'notifications.mail-log';
/** `agent_narrowed` names entries written from 2026-10-18 to 2026-10-28, when the node narrowed agents by itself. */
export type MailLogKind = 'verification' | 'password_reset' | 'username' | 'magic_link' | 'workflow_end' | 'digest' | 'nudge' | 'invitation' | 'agent_ask' | 'agent_narrowed' | 'notification' | 'operator_alert' | 'team_start';
export interface MailLogEntry { kind: MailLogKind; subject: string; at: string }
const MAIL_LOG_MAX = 50;

export async function readMailLog(storage: Storage, ownerGhii: string): Promise<MailLogEntry[]> {
  try {
    const rec = await storage.getMemory(ownerGhii, MAIL_LOG_KEY);
    return Array.isArray(rec?.value) ? (rec!.value as MailLogEntry[]).filter(e => e && typeof e.kind === 'string' && typeof e.at === 'string') : [];
  } catch (err) { logger.warn('notification-settings: mail log read failed', { error: String(err) }); return []; }
}

/** Best-effort: a failure to log never fails the send it describes. */
export async function appendMailLog(storage: Storage, ownerGhii: string, entry: { kind: MailLogKind; subject: string }): Promise<void> {
  try {
    const line: MailLogEntry = { kind: entry.kind, subject: entry.subject.slice(0, 200), at: new Date().toISOString() };
    // Prepended to the log as stored, on its version (updateRecord): two sends at once both land.
    await updateRecord(storage, ownerGhii, MAIL_LOG_KEY,
      v => (Array.isArray(v) ? v as MailLogEntry[] : []),
      list => [line, ...list].slice(0, MAIL_LOG_MAX),
      { tag: 'notifications' });
  } catch (err) { logger.warn('notification-settings: mail log append failed', { error: String(err) }); }
}

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const prefs = (raw: unknown): SenderPrefs => {
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const out: SenderPrefs = {};
  if (typeof o.push === 'boolean') out.push = o.push;
  if (typeof o.muted === 'boolean') out.muted = o.muted;
  return out;
};

/** The record as the node will act on it: unknown fields dropped, bad values replaced by defaults. */
export function normalizeSettings(raw: unknown): NotificationSettings {
  const d = defaultSettings();
  const o = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
  const groups: NotificationSettings['groups'] = {};
  const g = (o.groups && typeof o.groups === 'object' ? o.groups : {}) as Record<string, unknown>;
  for (const k of NOTIF_GROUPS) if (g[k] !== undefined) groups[k] = prefs(g[k]);
  const senders: NotificationSettings['senders'] = {};
  const s = (o.senders && typeof o.senders === 'object' ? o.senders : {}) as Record<string, unknown>;
  for (const [k, v] of Object.entries(s).slice(0, 500)) if (/^[a-z]+:.{1,300}$/.test(k)) senders[k] = prefs(v);
  let quiet: QuietHours | null = null;
  const q = o.quiet as Record<string, unknown> | null | undefined;
  if (q && typeof q === 'object' && typeof q.start === 'string' && HHMM.test(q.start) && typeof q.end === 'string' && HHMM.test(q.end)) {
    const tz = typeof q.tz === 'string' && validTz(q.tz) ? q.tz : 'UTC';
    const breakthrough = Array.isArray(q.breakthrough) ? q.breakthrough.filter((x): x is NotifGroup => NOTIF_GROUPS.includes(x as NotifGroup)) : [];
    quiet = { start: q.start, end: q.end, tz, breakthrough };
  }
  const throttleMinutes = typeof o.throttleMinutes === 'number' && Number.isFinite(o.throttleMinutes) ? Math.min(120, Math.max(0, Math.round(o.throttleMinutes))) : d.throttleMinutes;
  const e = (o.emailDigest && typeof o.emailDigest === 'object' ? o.emailDigest : {}) as Record<string, unknown>;
  const emailDigest = {
    enabled: e.enabled === true,
    afterHours: typeof e.afterHours === 'number' && Number.isFinite(e.afterHours) ? Math.min(168, Math.max(1, Math.round(e.afterHours))) : d.emailDigest.afterHours,
  };
  const em = (o.email && typeof o.email === 'object' ? o.email : {}) as Record<string, unknown>;
  const email: EmailPrefs = {
    workflowEnd: em.workflowEnd !== false, agentAsks: em.agentAsks !== false, teamStart: em.teamStart !== false,
    ...(typeof em.nudge === 'boolean' ? { nudge: em.nudge } : {}),
  };
  const lastDigestAt = typeof o.lastDigestAt === 'string' ? o.lastDigestAt : null;
  return { groups, senders, quiet, throttleMinutes, emailDigest, email, lastDigestAt };
}

function validTz(tz: string): boolean {
  // Intl as a VALIDATOR, not a formatter: building the thing IS the test, and nothing is displayed.
  // eslint-disable-next-line aimeat/no-raw-locale-format -- asking whether the runtime knows a zone
  try { new Intl.DateTimeFormat('en-GB', { timeZone: tz }); return true; }
  catch (err) { logger.warn('notification-settings: unknown timezone, using UTC', { tz, error: String(err) }); return false; }
}

/**
 * The record as it is, and a storage failure THROWN. For anything that shows the settings to someone
 * who may then change them: defaults handed to an editor look exactly like a real record, and the page
 * saves the whole record, so one toggle after a failed read erased every muted sender and the quiet
 * hours.
 */
export async function readNotificationSettingsStrict(storage: Storage, ownerGhii: string): Promise<NotificationSettings> {
  const rec = await storage.getMemory(ownerGhii, NOTIF_SETTINGS_KEY);
  return rec ? normalizeSettings(rec.value) : defaultSettings();
}

/**
 * For DECIDING what to do with a notification, never for writing back: a read failure must not
 * swallow a notification, and the defaults deliver everything.
 */
export async function readNotificationSettings(storage: Storage, ownerGhii: string): Promise<NotificationSettings> {
  try {
    return await readNotificationSettingsStrict(storage, ownerGhii);
  } catch (err) {
    logger.warn('notification-settings: reading failed, using defaults', { error: String(err) });
    return defaultSettings();
  }
}

/**
 * The one way to write the record: read it, strictly, immediately before writing, and write what
 * `change` makes of THAT. One owner's writes run one after another in this process.
 *
 * Both writers used to build on something older. The settings door kept the digest bookmark from a
 * forgiving read, so a failed read saved it as null and the next digest re-sent what had gone out. The
 * digest sweep wrote `{ ...snapshot, lastDigestAt }` with the snapshot it took before sending the
 * email, so a save made while the email went out was overwritten with the settings from before it.
 * A read that fails here throws, and nothing is written.
 */
export function updateNotificationSettings(
  storage: Storage, ownerGhii: string, change: (current: NotificationSettings) => NotificationSettings,
): Promise<NotificationSettings> {
  // The chain orders this process's writes; the write itself is made on the version that was read
  // (updateRecord), and `change` is applied again to a fresh read when another process wrote first.
  return serialByKey(`notification-settings ${ownerGhii}`, () => updateRecord(storage, ownerGhii, NOTIF_SETTINGS_KEY,
    v => (v === undefined || v === null ? defaultSettings() : normalizeSettings(v)),
    current => normalizeSettings(change(current)),
    { tag: 'settings' }));
}

/**
 * An app moved to another owner with the grants people gave it: what each person chose for its
 * notifications (muted, no push) is kept under its new name (services/app-rename/kept-permissions.ts).
 */
export async function renameAppInNotificationSettings(storage: Storage, fromRef: string, toRef: string): Promise<void> {
  const filename = fromRef.slice(fromRef.indexOf('/') + 1);
  const isIt = (sender: string): boolean => sender.startsWith('app:') && equalAppId(sender.slice('app:'.length), fromRef);
  const rows = await storage.listAllMemoryByKeyShape(NOTIF_SETTINGS_KEY, '', { valueContains: filename, includeArchived: true });
  for (const { ownerGaii } of rows.filter(r => r.key === NOTIF_SETTINGS_KEY)) {
    await updateMemoryRecord(storage, ownerGaii, NOTIF_SETTINGS_KEY, rec => {
      const v = rec?.value as { senders?: Record<string, unknown> } | null | undefined;
      const senders = Object.entries(v?.senders ?? {});
      const chosen = senders.filter(([sender]) => isIt(sender));
      if (!chosen.length) return UNCHANGED;
      const kept = senders.filter(([sender]) => !isIt(sender) && sender !== `app:${toRef}`);
      return { value: { ...v, senders: Object.fromEntries([...kept, [`app:${toRef}`, chosen[0]![1]]]) } };
    });
  }
}

/**
 * The app is gone: a person's choice for its notifications does not count for a later app of its name
 * (services/app-rename/ended-permissions.ts). `keepNo`: a mute, and a push that is off, stay.
 */
export async function endAppInNotificationSettings(storage: Storage, appRef: string, keepNo = false): Promise<void> {
  const filename = appRef.slice(appRef.indexOf('/') + 1);
  const isIt = (sender: string): boolean => sender.startsWith('app:') && equalAppId(sender.slice('app:'.length), appRef);
  const rows = await storage.listAllMemoryByKeyShape(NOTIF_SETTINGS_KEY, '', { valueContains: filename, includeArchived: true });
  for (const { ownerGaii } of rows.filter(r => r.key === NOTIF_SETTINGS_KEY)) {
    await updateMemoryRecord(storage, ownerGaii, NOTIF_SETTINGS_KEY, rec => {
      const v = rec?.value as { senders?: Record<string, unknown> } | null | undefined;
      const senders = Object.entries(v?.senders ?? {});
      const isNo = (p: unknown): boolean => (p as SenderPrefs | null)?.muted === true || (p as SenderPrefs | null)?.push === false;
      const kept = senders.filter(([sender, prefs]) => !isIt(sender) || (keepNo && isNo(prefs)));
      return kept.length === senders.length ? UNCHANGED : { value: { ...v, senders: Object.fromEntries(kept) } };
    });
  }
}

/** Every app some person chose something for (`owner/filename`). */
export async function appsInNotificationSettings(storage: Storage): Promise<string[]> {
  const rows = await storage.listAllMemoryByKeyShape(NOTIF_SETTINGS_KEY, '', { includeArchived: true });
  return rows.filter(r => r.key === NOTIF_SETTINGS_KEY)
    .flatMap(r => Object.keys((r.value as { senders?: Record<string, unknown> } | null)?.senders ?? {}))
    .filter(sender => sender.startsWith('app:')).map(sender => sender.slice('app:'.length));
}

/** Which of the node's own groups a notification type belongs to. */
export function groupOfType(type: string): NotifGroup {
  const t = (type || '').toLowerCase();
  if (t.startsWith('workflow')) return 'workflows';
  // Ask someone who knows: a question, a draft, a thanks and its deadlines travel with the messages they live in.
  // A shared matter's notices are another person speaking to this one, as a message is.
  if (t.startsWith('direct_message') || t.startsWith('message') || t.startsWith('mailbox') || t.startsWith('conversation') || t.startsWith('help_') || t.startsWith('matter_')) return 'messages';
  if (t.startsWith('workspace') || t.startsWith('organism') || t.startsWith('invitation') || t.startsWith('membership') || t.startsWith('member_') || t.startsWith('join')) return 'organisms';
  if (t.startsWith('app_') || t === 'app' || t.startsWith('exchange') || t.startsWith('contract')) return 'apps';
  if (t.startsWith('budget') || t.startsWith('quota') || t.startsWith('ledger') || t.startsWith('compliance') || t.startsWith('disclosure') || t.startsWith('security') || t.startsWith('account') || t.startsWith('tracked')) return 'account';
  return 'other';
}

/**
 * The group of a notice by who sent it. The type decides for the node's own notices and for what the
 * owner writes to themselves. Another sender chooses its type freely, so its notices have one group
 * whatever the type says: an app's are apps, everyone else's are other.
 */
export function groupOfNotice(type: string, source: Pick<NotifSource, 'kind'>): NotifGroup {
  if (source.kind === 'aimeat' || source.kind === 'owner') return groupOfType(type);
  return source.kind === 'app' ? 'apps' : 'other';
}

/** The settings key for a sender: `app:owner/file`, `extension:name`, `agent:gaii`, `ecosystem:geai`. */
export const senderKey = (s: NotifSource): string => `${s.kind}:${s.id || s.name}`;

/**
 * Who sent a stored notification. A record written since 2026-08-30 carries `source`; an older one
 * is read from what the create route did to it: an app's or an agent's name was put in front of
 * the title, and its type was set to 'app' or 'agent'; an extension's type is 'extension'.
 */
export function sourceOf(value: { type?: string; title?: string; source?: unknown }): NotifSource {
  const s = value.source as Partial<NotifSource> | undefined;
  if (s && typeof s === 'object' && typeof s.kind === 'string' && typeof s.name === 'string') {
    return { kind: s.kind as SenderKind, name: s.name, ...(typeof s.id === 'string' ? { id: s.id } : {}) };
  }
  const type = value.type || '';
  const title = value.title || '';
  const prefix = /^([^:]{1,80}):\s/.exec(title)?.[1];
  if (type === 'app') return { kind: 'app', name: prefix || 'App' };
  if (type === 'agent') return { kind: 'agent', name: prefix || 'agent' };
  if (type === 'ecosystem') return { kind: 'ecosystem', name: prefix || 'App' };
  if (type === 'extension') return { kind: 'extension', name: title || 'extension' };
  if (type === 'custom') return { kind: 'owner', name: 'owner' };
  return { kind: 'aimeat', name: 'AIMEAT' };
}

/** What the owner decided for this sender and type: push to devices, and whether it is muted. */
export function prefsFor(settings: NotificationSettings, source: NotifSource, type: string): { push: boolean; muted: boolean } {
  const p = source.kind === 'aimeat' || source.kind === 'owner'
    ? settings.groups[groupOfType(type)]
    : settings.senders[senderKey(source)];
  return { push: p?.push !== false, muted: p?.muted === true };
}

/** Minutes since local midnight in a timezone. */
export function localMinutes(now: Date, tz: string): number {
  try {
    // Intl as a CLOCK, not a formatter: this reads what o'clock it is in a zone so quiet hours can
    // be compared, and the fixed tag is what guarantees two digits to parse. Nobody reads this.
    // eslint-disable-next-line aimeat/no-raw-locale-format -- reading the wall clock in a zone
    const parts = new Intl.DateTimeFormat('en-GB', { timeZone: tz, hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).formatToParts(now);
    const h = Number(parts.find(p => p.type === 'hour')?.value ?? 0);
    const m = Number(parts.find(p => p.type === 'minute')?.value ?? 0);
    return h * 60 + m;
  } catch (err) {
    // Same treatment validTz() above already gives the same failure: UTC is the fallback, and it is
    // said out loud. Silently, this put a person's quiet hours in the wrong zone and woke them up.
    logger.warn('notification-settings: unknown timezone, using UTC for quiet hours', { tz, error: String(err) });
    return now.getUTCHours() * 60 + now.getUTCMinutes();
  }
}
const toMin = (hhmm: string): number => Number(hhmm.slice(0, 2)) * 60 + Number(hhmm.slice(3, 5));

/** Is it quiet now for this owner, and does this notice's group break through (groupOfNotice). */
export function quietState(settings: NotificationSettings, type: string, source: Pick<NotifSource, 'kind'>, now = new Date()): { quiet: boolean } {
  const q = settings.quiet;
  if (!q) return { quiet: false };
  const cur = localMinutes(now, q.tz), start = toMin(q.start), end = toMin(q.end);
  const inWindow = start <= end ? (cur >= start && cur < end) : (cur >= start || cur < end);
  if (!inWindow) return { quiet: false };
  return { quiet: !q.breakthrough.includes(groupOfNotice(type, source)) };
}

/** Did the quiet window end in the last `withinMinutes` (for the sweep that sends the morning summary). */
export function quietJustEnded(settings: NotificationSettings, withinMinutes: number, now = new Date()): boolean {
  const q = settings.quiet;
  if (!q) return false;
  const cur = localMinutes(now, q.tz), end = toMin(q.end);
  const diff = (cur - end + 1440) % 1440;
  return diff >= 0 && diff < withinMinutes;
}
