/**
 * @file src/services/app/marks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An app owner's say over the chrome the node adds to their served app, and the one
 *   declaration that changes what the AI label says: a named person who reviewed the app.
 *
 *   THREE SWITCHES, ONE PLACE. The "publish your own app" badge and the browser install chip used
 *   to be permanent on every served app (utils/app-badge.ts said so on purpose, as a viral
 *   attribution). On 2026-08-29 Jouni made the product decision that both become the owner's
 *   choice, on by default. The third is not a switch but a declaration: the account holder, in
 *   person, names the natural person who has reviewed this app and answers for it. That is the
 *   Art. 50(4) exemption — "human review or editorial control" with somebody holding editorial
 *   responsibility — and it is an attributable legal act, so:
 *
 *     - only an OWNER PRINCIPAL may declare or withdraw it. An agent, an app grant or an
 *       ecosystem app acting in the owner's name is refused at the door (the owner name is not a
 *       principal; naming the principal is the check);
 *     - every declaration and withdrawal is appended to `authorshipLog` with the name, the GHII
 *       and the time, and the log is served to the owner so the history is auditable;
 *     - it lifts the VISIBLE content label only. The machine-readable provenance (the record, the
 *       ai-disclosure attribute, the JSON-LD) says exactly what it said before: synthesis may have
 *       happened. And it never touches the interactive notice: an app that talks to a person as an
 *       AI still says so (Art. 50(1)), whoever reviewed it.
 *
 *   Both PATCH /v1/apps/:filename and the MCP tool call the functions here, so the parsing, the
 *   refusal, the log and the note are written once. The serve paths read the three predicates at
 *   the bottom, so "absent means on" is decided in one line rather than at three call sites.
 * @structure
 *   - appBadgeOn / appInstallChipOn / appReviewedBy — what a manifest means for the served bytes
 *   - parseMarksInput / parseAuthorInput — the two request shapes, validated
 *   - applyOwnerMarksUpdate — the write, the log and the note (both doors)
 *   - ownerAppMarks — the agent-shaped entry: caller identity + filename, marks only
 *   - appMarksState — the state a listing or a response carries
 * @usage
 *   const out = await applyOwnerMarksUpdate(storage, { ownerGaii, filename },
 *     { marks: body.marks, author: body.author, actor: { ghii, ownerPrincipal } });
 * @version-history
 *   v1.9.0 — 2026-12-23 — An eighth key, `analytics`: the owner's Clarity and Google Analytics tags on
 *     this app (absent = on, services/visibility/analytics-tags.ts appAnalyticsOn).
 *   v1.8.0 — 2026-12-20 — A seventh key, `errorReports`: the error reporter on the app (absent = on),
 *     and servedErrorReportsOn(), the node's AIMEAT_APP_ERRORS first, then the per-app switch.
 *   v1.7.0 — 2026-12-12 — A sixth key, `feedback`: the app's feedback channel, 'off' | 'on' | 'hidden'
 *     (services/app/feedback.ts). A string rather than a boolean, and absent = off.
 *   v1.6.0 — 2026-11-15 — ownerAppMarks answers `install` (services/app/install-readiness.ts): who can
 *     install the app and whether it has its own PNG icon.
 *   v1.5.0 — 2026-10-18 — Two more: `info`, the app-info mark (absent = on), and `tucked`, whether the
 *     optional marks start tucked away for a visitor who has not chosen (absent = false, in view).
 *   v1.4.0 — 2026-10-09 — A third switch, `aiUse`: the "Use with your AI" mark (services/app-ai-use.ts). Absent = on.
 *   v1.3.0 — 2026-09-29 — servedBadgeOn(): the node's AIMEAT_APP_BADGE switch, then the per-app one.
 *   v1.2.0 — 2026-09-26 — `labelPolicy`: the declaration's note says the visible label stays on a
 *     public app under the node's strict policy, and now names the reviewer, instead of saying it
 *     comes off on every node.
 *   v1.1.0 — 2026-08-29 — Every change also lands in the app's audit log (services/app-audit.ts).
 *   v1.0.0 — 2026-08-29 — Initial: badge and install switches, the named reviewer, the log.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type {
  AppManifest, AppMarks, AppAuthorship, AppAuthorshipLogEntry, AppSummaryRecord,
} from '../../storage/types/apps.js';
import { AUTHORSHIP_LOG_MAX } from '../../storage/types/apps.js';
import { resolveAppOwnerScope } from './lifecycle.js';
import { emitChange } from '../event-bus.js';
import { recordAppAudit, type AppAuditAction } from '../app-audit/audit.js';
import { appAiUseOn } from '../../utils/app-ai-use-badge.js';
import { appInfoMarkOn, appMarksTucked } from '../../utils/app-info-badge.js';
import { appInstallReadiness, type AppInstallReadiness } from './install-readiness.js';
import { appFeedbackMode, FEEDBACK_MODES, type FeedbackMode } from './feedback.js';
import { appErrorReportsOn, servedErrorReportsOn } from '../app-record/error-report-script.js';
import { appAnalyticsOn } from '../visibility/analytics-tags.js';

export const AUTHOR_NAME_MAX = 120;

// ── What a manifest means for the served bytes ──────────────────────────────────────────────────

/** The attribution badge. Absent = on, which is what every app served before the switch got. */
export function appBadgeOn(m: AppManifest | undefined | null): boolean {
  return m?.marks?.badge !== false;
}

/**
 * Whether a served page carries the badge: the node's switch first (AIMEAT_APP_BADGE, 'off' takes it
 * off every app, for a node the shop sells), then the owner's per-app switch.
 */
export function servedBadgeOn(config: Pick<AimeatConfig, 'appBadge'>, m?: AppManifest | null): boolean {
  return config.appBadge !== 'off' && appBadgeOn(m);
}

/** The browser "Install this app" chip on the app origin. Absent = on. */
export function appInstallChipOn(m: AppManifest | undefined | null): boolean {
  return m?.marks?.install !== false;
}

/**
 * The "Use with your AI" mark. Absent = on. Declared beside the mark (utils/app-ai-use-badge.ts),
 * so services/app/ai-use.ts reads it without importing this file and closing an import cycle.
 */
export { appAiUseOn };

/**
 * The app-info mark (absent = on) and the row's starting state (absent = in view). Declared beside the
 * mark (utils/app-info-badge.ts) for the same reason as appAiUseOn.
 */
export { appInfoMarkOn, appMarksTucked };

/**
 * The error reporter's switches: the owner's per-app one (absent = on) and the node's first. Declared
 * beside the script (error-report-script.ts), so the serve path reads them without this file.
 */
export { appErrorReportsOn, servedErrorReportsOn };

/** The declared reviewer's name, or undefined when nobody has declared. */
export function appReviewedBy(m: AppManifest | undefined | null): string | undefined {
  const name = m?.authorship?.name?.trim();
  return name || undefined;
}

// ── Request shapes ──────────────────────────────────────────────────────────────────────────────

const MARK_KEYS = ['badge', 'install', 'aiUse', 'info', 'tucked', 'errorReports', 'analytics'] as const;

/**
 * `{ badge?, install?, aiUse?, info?, tucked?, errorReports?, analytics?, feedback? }`: the first seven booleans,
 * `feedback` one of 'off', 'on' or 'hidden'. Anything else is refused by name.
 */
export function parseMarksInput(input: unknown): { marks: Partial<AppMarks> } | { error: string } {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) {
    return { error: 'marks must be an object (badge, install, aiUse, info, tucked, errorReports, analytics as booleans; feedback as off, on or hidden)' };
  }
  const marks: Partial<AppMarks> = {};
  for (const [k, v] of Object.entries(input as Record<string, unknown>)) {
    if (k === 'feedback') {
      if (typeof v !== 'string' || !(FEEDBACK_MODES as readonly string[]).includes(v)) {
        return { error: 'marks.feedback must be off, on or hidden' };
      }
      marks.feedback = v as FeedbackMode;
      continue;
    }
    if (!(MARK_KEYS as readonly string[]).includes(k)) return { error: `marks.${k} is not a mark (badge, install, aiUse, info, tucked, errorReports, analytics, feedback)` };
    if (typeof v !== 'boolean') return { error: `marks.${k} must be a boolean` };
    marks[k as (typeof MARK_KEYS)[number]] = v;
  }
  return { marks };
}

/**
 * The reviewer's name: a string of 1 to 120 printable characters declares, an empty string or
 * null withdraws. Line breaks and control characters are refused rather than stripped, because
 * the value is served verbatim inside a `<meta>` attribute and read by whoever audits it.
 */
export function parseAuthorInput(input: unknown): { name: string | null } | { error: string } {
  if (input === null) return { name: null };
  if (typeof input !== 'string') return { error: 'author must be a string (the reviewer\'s name) or null to withdraw' };
  const name = input.trim();
  if (!name) return { name: null };
  if (name.length > AUTHOR_NAME_MAX) return { error: `author must be at most ${AUTHOR_NAME_MAX} characters` };
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(name)) return { error: 'author must be a single line without control characters' };
  return { name };
}

// ── State and notes ─────────────────────────────────────────────────────────────────────────────

export interface AppMarksState {
  marks: { badge: boolean; install: boolean; aiUse: boolean; info: boolean; tucked: boolean; errorReports: boolean; analytics: boolean; feedback: FeedbackMode };
  authorship: AppAuthorship | null;
  authorshipLog: AppAuthorshipLogEntry[];
}

export function appMarksState(app: Pick<AppSummaryRecord, 'manifest'>): AppMarksState {
  const m = app.manifest;
  return {
    marks: {
      badge: appBadgeOn(m), install: appInstallChipOn(m), aiUse: appAiUseOn(m),
      info: appInfoMarkOn(m), tucked: appMarksTucked(m), errorReports: appErrorReportsOn(m),
      analytics: appAnalyticsOn(m), feedback: appFeedbackMode(m),
    },
    authorship: m?.authorship ?? null,
    authorshipLog: m?.authorshipLog ?? [],
  };
}

export interface MarksActor {
  /** The GHII the change is recorded under. */
  ghii: string;
  /** True only when the account holder is signed in as themselves — no agent, app or ecosystem role. */
  ownerPrincipal: boolean;
}

export interface MarksUpdateInput {
  marks?: unknown;
  author?: unknown;
  actor: MarksActor;
  /** The node's visible-label policy (config.aiLabelPublic), so the note says what the label does. */
  labelPolicy?: AimeatConfig['aiLabelPublic'];
}

export type MarksUpdateResult =
  | { state: AppMarksState; note: string }
  | { error: string; status: 400 | 403 | 404 };

export const AUTHOR_NEEDS_OWNER_PRINCIPAL =
  'Naming the person who answers for this app is reserved to the account holder signed in as themselves. '
  + 'An agent, an app or an ecosystem app acting in their name cannot declare it — the declaration is a legal act by a person, and it is kept on the record under their name.';

/**
 * The write. Parses both shapes, refuses the declaration from anything but an owner principal,
 * appends the log entry, writes the manifest once, and says in one sentence per change what the
 * served app now does. Emits the catalogue change here so both doors announce it.
 */
export async function applyOwnerMarksUpdate(
  storage: Storage,
  target: { ownerGaii: string; filename: string },
  input: MarksUpdateInput,
): Promise<MarksUpdateResult> {
  const notes: string[] = [];
  const update: {
    marks?: Partial<AppMarks>; authorship?: AppAuthorship | null; authorshipLog?: AppAuthorshipLogEntry[];
  } = {};

  if (input.marks !== undefined) {
    const parsed = parseMarksInput(input.marks);
    if ('error' in parsed) return { error: parsed.error, status: 400 };
    update.marks = parsed.marks;
  }

  let author: string | null | undefined;
  if (input.author !== undefined) {
    // Refuse BEFORE the read, and before any write: the order is the check.
    if (!input.actor.ownerPrincipal) return { error: AUTHOR_NEEDS_OWNER_PRINCIPAL, status: 403 };
    const parsed = parseAuthorInput(input.author);
    if ('error' in parsed) return { error: parsed.error, status: 400 };
    author = parsed.name;
  }

  const app = await storage.getApp(target.ownerGaii, target.filename);
  if (!app) return { error: `App "${target.filename}" not found in your uploads`, status: 404 };
  const before = appMarksState(app);

  if (update.marks) {
    if (update.marks.badge !== undefined && update.marks.badge !== before.marks.badge) {
      notes.push(update.marks.badge
        ? 'The "publish your own app" badge is shown on this app again.'
        : 'The "publish your own app" badge is no longer shown on this app.');
    }
    if (update.marks.install !== undefined && update.marks.install !== before.marks.install) {
      notes.push(update.marks.install
        ? 'Visitors are offered to install this app in their browser again.'
        : 'Visitors are no longer offered to install this app.');
    }
    if (update.marks.aiUse !== undefined && update.marks.aiUse !== before.marks.aiUse) {
      notes.push(update.marks.aiUse
        ? 'The "Use with your AI" mark is shown on this app again whenever it has public app tools or skills.'
        : 'The "Use with your AI" mark is no longer shown on this app. Its tools and skills stay public to agents.');
    }
    if (update.marks.info !== undefined && update.marks.info !== before.marks.info) {
      notes.push(update.marks.info
        ? 'The app-info mark is shown on this app again: its version, when it was last updated and what changed.'
        : 'The app-info mark is no longer shown on this app. An open page still reloads itself when a new version is published.');
    }
    if (update.marks.tucked !== undefined && update.marks.tucked !== before.marks.tucked) {
      notes.push(update.marks.tucked
        ? 'The marks on this app now start tucked away and come into view when the pointer nears the corner. The AI label and the cookie mark stay in view. A visitor who chose otherwise keeps their choice.'
        : 'The marks on this app now start in view. A visitor who tucked them away keeps their choice.');
    }
    if (update.marks.errorReports !== undefined && update.marks.errorReports !== before.marks.errorReports) {
      notes.push(update.marks.errorReports
        ? 'This app reports its page errors to you again from its next page load.'
        : 'This app no longer reports its page errors: it is served without the error reporter, and no report is recorded for it. The errors already kept stay until you empty the list.');
    }
    if (update.marks.analytics !== undefined && update.marks.analytics !== before.marks.analytics) {
      notes.push(update.marks.analytics
        ? 'This app carries your Clarity or Google Analytics tag again, if you have set one, and its privacy notice says so.'
        : 'This app is served without your Clarity and Google Analytics tags. Your other apps and pages keep them.');
    }
    if (update.marks.feedback !== undefined && update.marks.feedback !== before.marks.feedback) {
      notes.push(FEEDBACK_NOTES[update.marks.feedback]);
    }
  }

  if (author !== undefined) {
    const current = before.authorship?.name ?? null;
    const at = new Date().toISOString();
    if (author === null && current !== null) {
      update.authorship = null;
      update.authorshipLog = appendLog(before.authorshipLog, { at, by: input.actor.ghii, action: 'cleared', name: current });
      notes.push('The reviewer\'s name has been withdrawn. The AI-generated label follows the provenance record again, and the withdrawal is on the record.');
    } else if (author !== null && author !== current) {
      update.authorship = { name: author, declaredBy: input.actor.ghii, declaredAt: at };
      update.authorshipLog = appendLog(before.authorshipLog, { at, by: input.actor.ghii, action: 'declared', name: author });
      // What the visible label does next depends on the NODE's policy, and the note says which,
      // because the old sentence ("the label comes off") was false on every strict node.
      const label = input.labelPolicy === 'strict'
        ? `On a public app the visible label stays, because this node also labels what the law does not require, and it now says that ${author} reviewed the app. `
        : 'The visible AI-generated label comes off. ';
      notes.push(`${author} now answers for this app as its reviewer. The name is served in the app's source. `
        + label + 'The machine-readable provenance stays as it was. '
        + 'This is on the record: every declaration and withdrawal is kept with the name and the time.');
    }
  }

  if (update.marks || update.authorship !== undefined) {
    await storage.updateAppMeta(target.ownerGaii, target.filename, update);
    // The app's audit log (services/app-audit/audit.ts): the reviewer entries land there as well as on
    // the manifest's own log, so one place answers "what happened to this app".
    const audit = (action: AppAuditAction, detail?: Record<string, string | number | boolean | null>) =>
      recordAppAudit(storage, { ownerGhii: target.ownerGaii, filename: target.filename, by: input.actor.ghii, action, detail });
    if (update.marks?.badge !== undefined && update.marks.badge !== before.marks.badge) await audit('marks.badge', { on: update.marks.badge });
    if (update.marks?.install !== undefined && update.marks.install !== before.marks.install) await audit('marks.install', { on: update.marks.install });
    if (update.marks?.aiUse !== undefined && update.marks.aiUse !== before.marks.aiUse) await audit('marks.aiUse', { on: update.marks.aiUse });
    if (update.marks?.info !== undefined && update.marks.info !== before.marks.info) await audit('marks.info', { on: update.marks.info });
    if (update.marks?.tucked !== undefined && update.marks.tucked !== before.marks.tucked) await audit('marks.tucked', { on: update.marks.tucked });
    if (update.marks?.feedback !== undefined && update.marks.feedback !== before.marks.feedback) await audit('marks.feedback', { mode: update.marks.feedback });
    if (update.marks?.errorReports !== undefined && update.marks.errorReports !== before.marks.errorReports) await audit('marks.errorReports', { on: update.marks.errorReports });
    if (update.marks?.analytics !== undefined && update.marks.analytics !== before.marks.analytics) await audit('marks.analytics', { on: update.marks.analytics });
    if (update.authorship === null) await audit('authorship.cleared', { name: before.authorship?.name ?? null });
    else if (update.authorship) await audit('authorship.declared', { name: update.authorship.name });
    // The catalogue card and the details view read these, so the views watching 'apps' have to
    // hear about it — emitted here so the MCP door announces it without restating it.
    emitChange('apps');
  }

  const after = await storage.getApp(target.ownerGaii, target.filename);
  if (!after) return { error: 'The app was not found after the update', status: 404 };
  if (!notes.length) notes.push('Nothing changed: the app already stood where you asked.');
  return { state: appMarksState(after), note: notes.join(' ') };
}

/** What the served app does after the feedback switch changed, one sentence per mode. */
const FEEDBACK_NOTES: Record<FeedbackMode, string> = {
  off: 'This app takes no feedback now. Feedback already given stays where it is until you handle it.',
  on: 'This app takes feedback now: the feedback mark is on the served app, and signed-in people and their AIs can send you feedback. It arrives in your Messages and in the app\'s Feedback section.',
  hidden: 'This app takes feedback now without a mark: signed-in people reach the feedback page through your own link or button, and their AIs through the feedback tool. It arrives in your Messages and in the app\'s Feedback section.',
};

function appendLog(log: AppAuthorshipLogEntry[], entry: AppAuthorshipLogEntry): AppAuthorshipLogEntry[] {
  const next = [...log, entry];
  return next.length > AUTHORSHIP_LOG_MAX ? next.slice(next.length - AUTHORSHIP_LOG_MAX) : next;
}

/**
 * The same capability addressed the way an AGENT holds it: by the caller's own identity and an app
 * name. Marks only — an agent is never an owner principal, so the reviewer's name is not a field
 * here at all rather than a field that always refuses. Naming nothing reports where the app stands.
 */
export async function ownerAppMarks(
  storage: Storage,
  config: AimeatConfig,
  args: { callerGaii: string; filename: string; marks?: Record<string, unknown> },
): Promise<{ state: AppMarksState; note?: string; install: AppInstallReadiness } | { error: string }> {
  const scope = await resolveAppOwnerScope(storage, config, args.callerGaii);
  if (!scope) return { error: 'This connection is not acting for an owner, so it has no app catalogue to change.' };

  const app = await storage.getApp(scope.ownerGhii, args.filename);
  if (!app) return { error: `No app named "${args.filename}" in your catalogue.` };

  if (!args.marks || Object.keys(args.marks).length === 0) {
    return { state: appMarksState(app), install: await appInstallReadiness(storage, config, app, appInstallChipOn(app.manifest)) };
  }

  const out = await applyOwnerMarksUpdate(storage, { ownerGaii: scope.ownerGhii, filename: args.filename },
    { marks: args.marks, actor: { ghii: scope.ownerGhii, ownerPrincipal: false } });
  if ('error' in out) return { error: out.error };
  const after = await storage.getApp(scope.ownerGhii, args.filename);
  const current = after ?? app;
  return { ...out, install: await appInstallReadiness(storage, config, current, appInstallChipOn(current.manifest)) };
}
