/**
 * @file src/services/reports/subscriptions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Report subscriptions: one report tool for four scopes (a person's own, a workspace, an
 *   organism, the node), each subscription a memory record the person or their AI writes under
 *   `reports.sub.<id>` in the person's own namespace (no new route or table: a record and the prompt
 *   that reads it). The core job report-subscriptions (every 15 minutes) reads every subscription,
 *   decides which are due, builds the report from the value, data and rhythm reports
 *   (services/value/) and sends it as a notification in each reader's language.
 *
 *   WHO MAY SEND WHAT, decided at every send and not at the write, because a role can end after the
 *   record was written: `own` goes to its writer only; `workspace` and `organism` need the writer to be
 *   the organism's creator or an admin; an owner sends them to the writer, the organism's owners or
 *   every active member, an admin who is not an owner to themselves only; a member who may read a workspace takes that workspace's report for themselves only; `node` needs the writer to be an operator, and goes to the writer or every operator. A
 *   subscription that no longer holds is skipped and says why in `lastSkip`, which the Reports page
 *   shows. A report with nothing in it is not sent: a report that says nothing teaches its reader to
 *   skip it.
 *
 *   A REPORT TO OTHERS NAMES ITS SENDER. An organism's or a workspace's report that goes to somebody
 *   other than its writer says the organism and the writer's account name, because its title is the
 *   writer's own words, and it counts in the writer's limit for that reader (notify.ts `sentFor`). The
 *   writer's own copy, and an operator's node report, read as before.
 *
 *   ONE NUMBER FOR EVERYBODY. A measure in a report counts the rows every recipient may read, so a row
 *   whose label hides it from one of them is in nobody's number, and the report says that rows were left
 *   out, with no number of them.
 *
 *   HOW IT GOES STALE. A subscription not sent for 180 days because nothing happened, or skipped for
 *   lack of a right, is left as it is and shown as quiet on the page; the person removes it.
 *
 *   A PRESET is a subscription whose fields the node fills: a record that names `preset` takes that
 *   preset's name, scope, recipients, cadence and contents wherever it gives none of its own.
 *   `monthly-benefit` is the person's own report once a month with the time counted as saved; a page
 *   and an AI write `reports.sub.monthly-benefit` { preset: "monthly-benefit" } and nothing else.
 *
 *   ONE ACCOUNT'S SHARE OF A RUN. A cron cadence is due at most once an hour (MIN_CRON_GAP_MS), one
 *   run builds at most MAX_SUBSCRIPTIONS_PER_WRITER of one writer's due subscriptions, and reports
 *   that read the same thing over the same days are computed once a run (ReportMemo).
 * @structure SUBSCRIPTION_PREFIX · REPORT_PRESETS · ReportSubscription · parseSubscription ·
 *   MIN_CRON_GAP_MS · MAX_SUBSCRIPTIONS_PER_WRITER · isDue · windowOf · recipientsOf · ReportMemo ·
 *   buildReport · runReportSubscriptions
 * @version-history
 *   v1.5.0 — 2026-12-30 — The measures of a report count the rows every recipient may read, and the report
 *     says when the place holds others (security review portion 98).
 *   2026-12-29 — A subscription of a read-only or deactivated account waits (services/account/paused.ts).
 *   v1.4.0 — 2026-12-26 — An organism's report to others names the organism and the sender, and counts in
 *     the sender's limit (F-fab6846dd5).
 *   v1.3.3 — 2026-12-26 — An active organism admin who is not an owner sends an organism or workspace
 *     report to themselves; a wider list is skipped as `admin-to-self-only`, not as
 *     `not-organism-owner`, which told the admin they had lost the role (security review U5
 *     decision 1, C3).
 *   v1.3.2 — 2026-12-26 — A report is stored only for a reader with an account on this node at the send
 *     (`accountSince` of notify; security review portion 80).
 *   v1.3.1 — 2026-12-23 — A cron cadence's next time is looked for in the next 50 years only
 *     (schedule-record/cron-check.ts; security review portion 40, F-bfb4acaaf2).
 *   v1.3.0 — 2026-12-11 — A cron cadence waits an hour between sends, one writer's due
 *     subscriptions are built at most MAX_SUBSCRIPTIONS_PER_WRITER a run, and one run computes a
 *     report once for every subscription that reads it (secaudit2026nov23 round 1,
 *     reports/subscriptions:per-run-recompute-).
 *   v1.2.0 — 2026-12-05 — Contents `time` (a person's own report says the time counted as saved and
 *     where it comes from, services/value/time-saved.ts) and the preset `monthly-benefit`
 *     (wish-hy-tyraportti-kerran-kuussa-s-stetty-aika-ja-raportti-omista).
 *   v1.1.0 — 2026-11-20 — `lastSkip` is a code (SKIP) the Reports page words in the reader's language,
 *     kept on parse so an unchanged reason is not written again every run; a record that is not a
 *     subscription says why (`invalid`, `lastSkipDetail`); contents `measures` adds an organism's own
 *     measures (services/reports/measures.ts) to an organism or workspace report; a member who may read
 *     a workspace subscribes to its report for themselves (`no-workspace-read` when that ends).
 *   v1.0.0 — 2026-11-20 — Initial (wish-ai-n-hy-ty-n-kyy-kulu-hy-ty-ja-k-yt-n-rytmi, phase 4).
 */
import { Cron } from 'croner';
import { cronRuns } from '../schedule-record/cron-check.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { FEDERATED_ROLE, ownerGhiiOf, localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { pausedAccountSkip } from '../account/paused.js';
import { notify, type NotifyInput } from '../notify.js';
import { organismOwners } from '../place/owners.js';
import { canReadWorkspace, isOrgManager } from '../access-guard.js';
import { readValueReport } from '../value/report.js';
import { readDataReport } from '../value/data-report.js';
import { readUsageRhythm } from '../value/usage-rhythm.js';
import { readMeasures } from './measures.js';
import { readerFor, type ContentReader } from '../classification/reader.js';
import { recipientLocale } from '../notifications/recipient-words.js';
import type { Locale } from '../../i18n.js';
import { formatMinutes, type TimeSaved } from '../value/time-saved.js';

export const SUBSCRIPTION_PREFIX = 'reports.sub.';

export type ReportScope = 'own' | 'workspace' | 'organism' | 'node';
export type ReportCadence = 'daily' | 'every-other-day' | 'weekly' | 'monthly' | 'cron' | 'burst';
export type ReportRecipients = 'me' | 'owners' | 'members' | 'operators';
/**
 * `measures`: an organism or workspace report's own measures (services/reports/measures.ts).
 * `time`: a person's own report says the time counted as saved and its sources (services/value/time-saved.ts).
 */
export type ReportContent = 'value' | 'data' | 'rhythm' | 'goals' | 'measures' | 'time';

/**
 * Ready subscriptions. A record that names one takes its name and fields wherever the record gives
 * none of its own. GET /v1/usage/reports lists them with the key and the value to write.
 */
export const REPORT_PRESETS = {
  'monthly-benefit': {
    name: 'Monthly benefit report',
    describes: 'Once a month, to you: what your AI made, what was corrected or deleted, and the time counted as saved with where the minutes come from.',
    fields: { scope: 'own', recipients: 'me', cadence: 'monthly', contents: ['value', 'time'] },
  },
} as const satisfies Record<string, { name: string; describes: string; fields: { scope: ReportScope; recipients: ReportRecipients; cadence: ReportCadence; contents: readonly ReportContent[] } }>;
export type ReportPreset = keyof typeof REPORT_PRESETS;

export interface ReportSubscription {
  id: string;
  name: string;
  /** The preset the record names, when it names one. */
  preset?: ReportPreset;
  scope: ReportScope;
  orgId?: string;
  wsId?: string;
  recipients: ReportRecipients;
  cadence: ReportCadence;
  /** UTC hour 0..23 for daily, every-other-day, weekly and monthly; default 7. */
  hour?: number;
  /** ISO weekday 1 (Monday) .. 7 for weekly; default 1. */
  weekday?: number;
  /** Day of the month 1..28 for monthly; default 1. */
  monthDay?: number;
  cron?: string;
  contents: ReportContent[];
  paused?: boolean;
  lastSentAt?: string;
  lastBurstDay?: string;
  /** Why the last due run sent nothing, as a code the Reports page words (SKIP). */
  lastSkip?: SkipCode;
  /** For `invalid`: what in the record is wrong, in the parser's words (for the person's AI). */
  lastSkipDetail?: string;
}

/** Why a due subscription sent nothing. Stored as a code so the page can say it in the reader's language. */
export const SKIP = {
  nothing: 'nothing',
  notOperator: 'not-operator',
  organismGone: 'organism-gone',
  notOrganismOwner: 'not-organism-owner',
  /** An admin who is not an owner named recipients other than themselves. */
  adminToSelfOnly: 'admin-to-self-only',
  noWorkspaceRead: 'no-workspace-read',
  invalid: 'invalid',
} as const;
export type SkipCode = typeof SKIP[keyof typeof SKIP];

const CADENCES: readonly ReportCadence[] = ['daily', 'every-other-day', 'weekly', 'monthly', 'cron', 'burst'];
const SCOPES: readonly ReportScope[] = ['own', 'workspace', 'organism', 'node'];
const RECIPIENTS: readonly ReportRecipients[] = ['me', 'owners', 'members', 'operators'];
const CONTENTS: readonly ReportContent[] = ['value', 'data', 'rhythm', 'goals', 'measures', 'time'];

/** A stored value as a subscription, or the reason it is not one. */
export function parseSubscription(id: string, value: unknown): { ok: true; sub: ReportSubscription } | { ok: false; reason: string } {
  if (!value || typeof value !== 'object') return { ok: false, reason: 'not an object' };
  const given = value as Record<string, unknown>;
  const presetId = given.preset;
  if (presetId !== undefined && (typeof presetId !== 'string' || !Object.hasOwn(REPORT_PRESETS, presetId))) {
    return { ok: false, reason: `preset is one of ${Object.keys(REPORT_PRESETS).join(', ')}` };
  }
  const preset = presetId === undefined ? null : REPORT_PRESETS[presetId as ReportPreset];
  // The preset's fields stand wherever the record gives none of its own.
  const v: Record<string, unknown> = preset ? { name: preset.name, ...preset.fields, ...given } : given;
  const scope = v.scope as ReportScope;
  if (!SCOPES.includes(scope)) return { ok: false, reason: `scope is one of ${SCOPES.join(', ')}` };
  const cadence = v.cadence as ReportCadence;
  if (!CADENCES.includes(cadence)) return { ok: false, reason: `cadence is one of ${CADENCES.join(', ')}` };
  const recipients = (v.recipients ?? 'me') as ReportRecipients;
  if (!RECIPIENTS.includes(recipients)) return { ok: false, reason: `recipients is one of ${RECIPIENTS.join(', ')}` };
  if (scope === 'own' && recipients !== 'me') return { ok: false, reason: 'an own report goes to its writer only' };
  if ((scope === 'workspace' || scope === 'organism') && (typeof v.orgId !== 'string' || !v.orgId)) return { ok: false, reason: 'orgId is required' };
  if (scope === 'workspace' && (typeof v.wsId !== 'string' || !v.wsId)) return { ok: false, reason: 'wsId is required' };
  if (scope === 'node' && recipients !== 'me' && recipients !== 'operators') return { ok: false, reason: 'a node report goes to its writer or the operators' };
  if (scope !== 'node' && recipients === 'operators') return { ok: false, reason: 'only a node report goes to the operators' };
  if (cadence === 'cron') {
    try { new Cron(String(v.cron ?? ''), { paused: true }); } catch { return { ok: false, reason: 'cron is not a valid cron expression' }; }
  }
  const contents = (Array.isArray(v.contents) ? v.contents : ['value']).filter((c): c is ReportContent => CONTENTS.includes(c as ReportContent));
  if (contents.length === 0) return { ok: false, reason: `contents names at least one of ${CONTENTS.join(', ')}` };
  const int = (x: unknown, lo: number, hi: number): number | undefined => (Number.isInteger(x) && (x as number) >= lo && (x as number) <= hi ? x as number : undefined);
  return {
    ok: true,
    sub: {
      id, name: typeof v.name === 'string' && v.name.trim() ? v.name.trim().slice(0, 120) : id,
      ...(preset ? { preset: presetId as ReportPreset } : {}),
      scope, ...(typeof v.orgId === 'string' ? { orgId: v.orgId } : {}), ...(typeof v.wsId === 'string' ? { wsId: v.wsId } : {}),
      recipients, cadence, hour: int(v.hour, 0, 23), weekday: int(v.weekday, 1, 7), monthDay: int(v.monthDay, 1, 28),
      ...(cadence === 'cron' ? { cron: String(v.cron) } : {}),
      contents, paused: v.paused === true,
      ...(typeof v.lastSentAt === 'string' ? { lastSentAt: v.lastSentAt } : {}),
      ...(typeof v.lastBurstDay === 'string' ? { lastBurstDay: v.lastBurstDay } : {}),
      ...(typeof v.lastSkip === 'string' ? { lastSkip: v.lastSkip as SkipCode } : {}),
    },
  };
}

const day = (d: Date): string => d.toISOString().slice(0, 10);

/**
 * The shortest gap between two sends of a cron cadence. A cron that fires every minute was due on
 * every run of the job, and its report was built each time (secaudit2026nov23 round 1,
 * reports/subscriptions:per-run-recompute-). Hourly, daily and weekday crons are due as written.
 */
export const MIN_CRON_GAP_MS = 3_600_000;

/**
 * The most due subscriptions of one writer one run builds. The rest are due on the next run, so a
 * person with many reports gets them all, a run later; another person's report never waits behind
 * them (secaudit2026nov23 round 1).
 */
export const MAX_SUBSCRIPTIONS_PER_WRITER = 20;

/** Whether a subscription is due at `now` (the burst cadence is decided by buildReport). */
export function isDue(sub: ReportSubscription, now: Date): boolean {
  if (sub.paused) return false;
  if (sub.cadence === 'burst') return true;
  const sentToday = !!sub.lastSentAt && sub.lastSentAt.slice(0, 10) === day(now);
  if (sub.cadence === 'cron') {
    if (sub.lastSentAt && now.getTime() - Date.parse(sub.lastSentAt) < MIN_CRON_GAP_MS) return false;
    const from = sub.lastSentAt ? new Date(sub.lastSentAt) : new Date(now.getTime() - 86_400_000);
    const next = cronRuns(sub.cron ?? '', { from, max: 1 })[0];
    return !!next && next.getTime() <= now.getTime();
  }
  if (sentToday || now.getUTCHours() < (sub.hour ?? 7)) return false;
  if (sub.cadence === 'daily') return true;
  if (sub.cadence === 'every-other-day') return now.getUTCDate() % 2 === 0;
  if (sub.cadence === 'weekly') return ((now.getUTCDay() + 6) % 7) + 1 === (sub.weekday ?? 1);
  return now.getUTCDate() === (sub.monthDay ?? 1);
}

/** The days a report covers: since the last send, or the cadence's own span. */
export function windowOf(sub: ReportSubscription, now: Date): { from: string; to: string } {
  const span = { daily: 1, 'every-other-day': 2, weekly: 7, monthly: 30, cron: 7, burst: 1 }[sub.cadence];
  const from = sub.lastSentAt && sub.cadence !== 'burst' ? sub.lastSentAt.slice(0, 10) : day(new Date(now.getTime() - span * 86_400_000));
  return { from, to: day(now) };
}

/** Who receives it, decided now from the writer's current rights, and the organism it is sent in; or why it may not be sent. */
export async function recipientsOf(storage: Storage, config: AimeatConfig, writerGhii: string, sub: ReportSubscription): Promise<{ ok: true; to: string[]; organism?: { id: string; name: string } } | { ok: false; reason: SkipCode }> {
  if (sub.scope === 'own') return { ok: true, to: [writerGhii] };
  const name = localAccountName(writerGhii);
  if (sub.scope === 'node') {
    const operators = await storage.listOperatorNames({ limit: 50 });
    if (!operators.includes(name)) return { ok: false, reason: SKIP.notOperator };
    return { ok: true, to: sub.recipients === 'operators' ? operators.map(o => `${o}@${config.nodeId}`) : [writerGhii] };
  }
  const org = await storage.getOrganism(sub.orgId!);
  if (!org) return { ok: false, reason: SKIP.organismGone };
  const owners = organismOwners(org);
  if (!owners.includes(name)) {
    // An active admin reads the organism's and every workspace's report (GET /v1/organisms/:id/value),
    // so the report goes to them. Who else receives it stays the owners' choice.
    if (await isOrgManager(storage, sub.orgId!, name)) {
      return sub.recipients === 'me' ? { ok: true, to: [writerGhii] } : { ok: false, reason: SKIP.adminToSelfOnly };
    }
    // A member who may read the workspace takes its report for themselves: its sums say nothing the
    // workspace does not already show them. Anything wider is the organism's creators' and admins'.
    if (sub.scope === 'workspace' && sub.recipients === 'me') {
      return await canReadWorkspace(storage, config, org, name, name, writerGhii, sub.wsId!)
        ? { ok: true, to: [writerGhii] } : { ok: false, reason: SKIP.noWorkspaceRead };
    }
    return { ok: false, reason: SKIP.notOrganismOwner };
  }
  if (sub.recipients === 'me') return { ok: true, to: [writerGhii] };
  const organism = { id: org.id, name: org.name };
  if (sub.recipients === 'owners') return { ok: true, to: owners.map(o => `${o}@${config.nodeId}`), organism };
  const members = await storage.listMembers(sub.orgId!, { status: 'active' });
  const asGhii = (who: string): string => (who.includes('@') ? who : `${who}@${config.nodeId}`);
  return { ok: true, to: [...new Set([...owners.map(asGhii), ...members.map(m => asGhii(m.ghii))])], organism };
}

/**
 * The time lines of a person's own report: the English sentence, the figures as a person reads them,
 * and which of the four wordings applies (the notification's locale key ends in it).
 */
function timeLines(t: TimeSaved): { wording: 'both' | 'goals' | 'kinds' | 'none'; text: string; vars: Record<string, string | number> } {
  const vars = {
    time: formatMinutes(t.minutes ?? 0), goal_time: formatMinutes(t.from_goal_baselines), kind_time: formatMinutes(t.from_kind_defaults),
    by_ai: t.defaults.by_ai, by_owner: t.defaults.by_owner, defaults_date: t.defaults.last_set_at ?? '-',
  };
  const source = `${vars.by_ai} proposed by your AI, ${vars.by_owner} set by you, latest ${vars.defaults_date}`;
  if (t.basis === 'none') {
    return { wording: 'none', vars, text: 'Time saved is not counted: no goal has a baseline and no default minutes per kind of result are set. Ask your AI to propose them.' };
  }
  if (t.basis === 'goals-only') {
    return { wording: 'goals', vars, text: `Time saved: about ${vars.time}, counted from your goals' baselines only. Results outside a goal count no time, because no default minutes per kind of result are set; your AI can propose them.` };
  }
  if (t.basis === 'kinds-only') {
    return { wording: 'kinds', vars, text: `Time saved: about ${vars.time}, counted from your default minutes per kind of result (${source}).` };
  }
  return { wording: 'both', vars, text: `Time saved: about ${vars.time}. ${vars.goal_time} comes from your goals' baselines and ${vars.kind_time} from your default minutes per kind of result (${source}).` };
}

/**
 * One run's computed reports, by what they read: two subscriptions that ask the same report over the
 * same days share one computation (secaudit2026nov23 round 1).
 */
export type ReportMemo = Map<string, Promise<unknown>>;

function once<T>(memo: ReportMemo | undefined, key: string, compute: () => Promise<T>): Promise<T> {
  if (!memo) return compute();
  let p = memo.get(key) as Promise<T> | undefined;
  if (!p) { p = compute(); memo.set(key, p); }
  return p;
}

/** The content reader of a person who gets a report; a member from another node reads as a visitor. */
function personReader(deps: { storage: Storage; config: AimeatConfig }, ghii: string): ContentReader {
  return readerFor(deps, ghii.endsWith(`@${deps.config.nodeId}`)
    ? { sub: localAccountName(ghii), owner: localAccountName(ghii), roles: ['owner'] }
    : { sub: ghii, owner: ghii, roles: [FEDERATED_ROLE], federated: true });
}

/**
 * The report's figures and its words, or `empty` when nothing happened. `i18nKey` names the
 * notification's wording. `recipients`: everybody who gets this report beside its writer, whose reach the
 * measures keep to.
 */
export async function buildReport(
  deps: { storage: Storage; config: AimeatConfig; memo?: ReportMemo }, writerGhii: string, sub: ReportSubscription, now: Date,
  recipients: readonly string[] = [],
): Promise<{ empty: boolean; vars: Record<string, string | number>; text: string; i18nKey: string; burstDay?: string; measuresLeftOut?: boolean }> {
  const { from, to } = windowOf(sub, now);
  const memo = deps.memo;
  const parts: string[] = [];
  const vars: Record<string, string | number> = {
    name: sub.name, from, to, made: 0, corrected: 0, rejected: 0, used: 0, writes: 0, burst: '-', measures: '',
    time: '', goal_time: '', kind_time: '', by_ai: 0, by_owner: 0, defaults_date: '-',
  };
  let i18nKey = 'report_subscription';
  let burstDay: string | undefined;
  let measuresLeftOut = false;
  if (sub.contents.includes('value') || sub.contents.includes('goals') || sub.contents.includes('time') || sub.cadence === 'burst') {
    const scope = sub.scope === 'own' ? { kind: 'own' as const, ownerGhii: writerGhii }
      : sub.scope === 'node' ? { kind: 'node' as const }
        : { kind: 'organism' as const, orgId: sub.orgId!, ...(sub.wsId ? { wsId: sub.wsId } : {}) };
    const range = sub.cadence === 'burst' ? { from: day(new Date(now.getTime() - 60 * 86_400_000)), to } : { from, to };
    const v = await once(memo, `value|${JSON.stringify(scope)}|${range.from}|${range.to}`, () => readValueReport(deps, scope, range));
    if (sub.cadence === 'burst') {
      const b = v.rhythm.bursts[0];
      const yesterday = day(new Date(now.getTime() - 86_400_000));
      if (!b || b.day < yesterday || b.day === sub.lastBurstDay) return { empty: true, vars, text: '', i18nKey };
      burstDay = b.day;
      vars.burst = `${b.day} (${b.times} ×)`;
      parts.push(`Burst on ${b.day}: ${b.count}, usually ${b.usual}.`);
    }
    vars.made = v.signals.produced + v.signals.refined;
    vars.corrected = v.signals.corrected;
    vars.rejected = v.signals.rejected;
    vars.used = v.signals.used;
    if (vars.made || vars.corrected || vars.rejected || vars.used) {
      parts.push(`AI made ${vars.made}: ${vars.corrected} corrected, ${vars.rejected} deleted, ${vars.used} opened by someone else.`);
    }
    if (sub.contents.includes('goals') && v.goals?.length) {
      const saving = v.goals.reduce((s, g) => s + (g.saving_minutes ?? 0), 0);
      if (saving) { vars.saving = Math.round(saving); parts.push(`Saving counted from the goals' baselines: ${Math.round(saving)} min.`); }
    }
    // The time counted as saved, for the person's own report, when there is anything to report it beside.
    if (sub.contents.includes('time') && sub.scope === 'own' && v.time_saved && 'basis' in v.time_saved && (parts.length > 0 || (v.time_saved.minutes ?? 0) > 0)) {
      const lines = timeLines(v.time_saved);
      Object.assign(vars, lines.vars);
      parts.push(lines.text);
      i18nKey = `report_subscription_time_${lines.wording}`;
    }
  }
  if (sub.contents.includes('data') && (sub.scope === 'own' || sub.scope === 'node')) {
    const dataScope = sub.scope === 'own' ? { kind: 'own' as const, ownerGhii: writerGhii } : { kind: 'node' as const };
    const d = await once(memo, `data|${JSON.stringify(dataScope)}|${from}|${to}`, () => readDataReport(deps.storage, deps.config.nodeId, dataScope, { from, to }));
    vars.writes = d.total.count;
    if (d.total.count) parts.push(`Data written: ${d.total.count}.`);
  }
  if (sub.contents.includes('rhythm') && sub.scope === 'node') {
    const r = await once(memo, `rhythm|${from}|${to}`, () => readUsageRhythm(deps.storage, { from, to }));
    const top = r.features.slice(0, 3).map(f => `${f.feature} ${f.calls}`).join(', ');
    if (top) parts.push(`Most used: ${top}.`);
  }
  if (sub.contents.includes('measures') && (sub.scope === 'organism' || sub.scope === 'workspace')) {
    // The writer's own measures of the organism, each counted only where the writer may read.
    const readers = [...new Set([writerGhii, ...recipients])].sort();
    const counted = (await once(memo, `measures|${writerGhii}|${sub.orgId}|${sub.wsId ?? ''}|${from}|${to}|${readers.join(' ')}`,
      () => readMeasures(deps, writerGhii, sub.orgId!, { from, to, ...(sub.wsId ? { wsId: sub.wsId } : {}) }, readers.map(r => personReader(deps, r)))))
      .filter(m => !m.problem && m.value !== null);
    if (counted.length) {
      measuresLeftOut = counted.some(m => m.left_out);
      vars.measures = counted.map(m => `${m.name}: ${Math.round(m.value! * 100) / 100}${m.unit ? ` ${m.unit}` : ''}`).join(' · ');
      parts.push(`${vars.measures}.`);
    }
  }
  return { empty: parts.length === 0, vars, text: parts.join(' '), i18nKey, ...(burstDay ? { burstDay } : {}), ...(measuresLeftOut ? { measuresLeftOut } : {}) };
}

/** What a report says after its measures when the place holds rows they do not count, in a reader's language. */
export const LEFT_OUT_WORDS: Readonly<Record<Locale, string>> = {
  en: 'The measures leave out rows that not every reader of this report may see.',
  fi: 'Mittareista puuttuvat rivit, joita kaikki raportin saajat eivät saa nähdä.',
  es: 'Las medidas no incluyen filas que no todos los destinatarios de este informe pueden ver.',
};

/** The report with that sentence, in the language this recipient reads. */
async function withLeftOut(storage: Storage, ghii: string, input: NotifyInput): Promise<NotifyInput> {
  const words = LEFT_OUT_WORDS[await recipientLocale(storage, ghii)];
  const vars = input.i18n?.vars;
  return {
    ...input, body: `${input.body} ${LEFT_OUT_WORDS.en}`,
    ...(input.i18n ? { i18n: { ...input.i18n, vars: { ...vars, measures: `${vars?.measures ?? ''}. ${words}` } } } : {}),
  };
}

/** An organism's report as somebody other than its writer gets it: with the organism, and the account that sends it. */
function forOthers(own: NotifyInput, writerGhii: string, organism: { id: string; name: string }, vars: Record<string, string | number>): NotifyInput {
  const sender = localAccountName(writerGhii);
  return {
    ...own, sentFor: writerGhii,
    title: `${organism.name}: ${own.title}`, body: `${sender} sent this report to you in the shared place ${organism.name}. ${own.body}`,
    i18n: { key: 'report_from_organism', vars: { ...vars, organism: organism.name, sender }, orgVars: { organism: organism.id } },
  };
}

/** Write back what the run learned about one subscription, on the version it read. */
async function stamp(storage: Storage, rec: MemoryRecord, patch: Partial<ReportSubscription>): Promise<void> {
  const value = { ...(rec.value as Record<string, unknown>), ...patch };
  const ok = await storage.setMemoryIfVersion({ ...rec, value, version: rec.version + 1, updatedAt: new Date().toISOString() }, rec.version);
  if (!ok) logger.info('report-subscriptions: a subscription changed during the run; its stamp waits for the next run', { key: rec.key });
}

/** One run: every due subscription is built and sent. Answers how many reports were sent. */
export async function runReportSubscriptions(storage: Storage, config: AimeatConfig, now = new Date()): Promise<number> {
  let sent = 0;
  const PAGE = 500;
  // One run's share per writer, and the reports it has computed (secaudit2026nov23 round 1).
  const built = new Map<string, number>();
  const memo: ReportMemo = new Map();
  const paused = new Map<string, boolean>();
  for (let offset = 0; ; offset += PAGE) {
    const { items } = await storage.listAllMemory({ prefix: SUBSCRIPTION_PREFIX, limit: PAGE, offset });
    for (const rec of items) {
      const writerGhii = ownerGhiiOf(rec.ownerGaii);
      // Only a person's own record counts: a subscription in an agent's namespace is the agent's note.
      if (writerGhii !== rec.ownerGaii) continue;
      // Nothing is sent or stamped for a read-only or deactivated account; the subscription stays due.
      if (!paused.has(writerGhii)) paused.set(writerGhii, await pausedAccountSkip(storage, writerGhii) !== null);
      if (paused.get(writerGhii)) continue;
      const parsed = parseSubscription(rec.key.slice(SUBSCRIPTION_PREFIX.length), rec.value);
      if (!parsed.ok) {
        // A record the person can open says why it sends nothing; one that is not an object stays as it is.
        const v = rec.value as Record<string, unknown> | null;
        if (v && typeof v === 'object' && !Array.isArray(v) && (v.lastSkip !== SKIP.invalid || v.lastSkipDetail !== parsed.reason)) {
          await stamp(storage, rec, { lastSkip: SKIP.invalid, lastSkipDetail: parsed.reason });
        }
        continue;
      }
      const sub = parsed.sub;
      try {
        if (!isDue(sub, now)) continue;
        // Past the writer's share of this run the subscription stays due and is built on the next run.
        const share = built.get(writerGhii) ?? 0;
        if (share >= MAX_SUBSCRIPTIONS_PER_WRITER) continue;
        // Read before the readers are: a reader whose account is erased while the report is built gets
        // no notice, and neither does a later holder of the name.
        const accountSince = new Date().toISOString();
        const to = await recipientsOf(storage, config, writerGhii, sub);
        if (!to.ok) { if (sub.lastSkip !== to.reason) await stamp(storage, rec, { lastSkip: to.reason, lastSkipDetail: undefined }); continue; }
        built.set(writerGhii, share + 1);
        const report = await buildReport({ storage, config, memo }, writerGhii, sub, now, to.to);
        if (report.empty) {
          if (sub.cadence !== 'burst') await stamp(storage, rec, { lastSentAt: now.toISOString(), lastSkip: SKIP.nothing, lastSkipDetail: undefined });
          continue;
        }
        const title = `${sub.name}: ${report.vars.made} made by AI${report.vars.time && !report.i18nKey.endsWith('_none') ? `, about ${report.vars.time} saved` : ''}`;
        const own: NotifyInput = { type: 'report', title, body: report.text, link: '/v1/profile?tab=reports', i18n: { key: report.i18nKey, vars: report.vars }, accountSince };
        const others = to.organism ? forOthers(own, writerGhii, to.organism, report.vars) : own;
        for (const ghii of to.to) {
          const input = ghii === writerGhii ? own : others;
          await notify(storage, ghii, report.measuresLeftOut ? await withLeftOut(storage, ghii, input) : input);
        }
        sent++;
        await stamp(storage, rec, { lastSentAt: now.toISOString(), lastSkip: undefined, lastSkipDetail: undefined, ...(report.burstDay ? { lastBurstDay: report.burstDay } : {}) });
      } catch (err) {
        logger.warn('report-subscriptions: one subscription failed', { key: rec.key, error: String(err) });
      }
    }
    if (items.length < PAGE) break;
  }
  return sent;
}
