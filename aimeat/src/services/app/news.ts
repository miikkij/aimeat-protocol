/**
 * @file src/services/app/news.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person looking at an app can learn about it without leaving it: which version
 *   runs, when it was last updated, what the last versions changed, and, for the people who build it,
 *   that a draft is under way and what it is changing. The app-info mark on the served app
 *   (utils/app-info-badge.ts), GET /v1/apps/:owner/:filename/news and the app's live stream
 *   (routes/sse.ts) all read it here.
 *
 *   WHO SEES THE DRAFT. The owner, the owner's own agents and apps, and every person holding a
 *   development right on the app (services/app-rights/dev-grant.ts, any rung). A visitor never does: "luonnos
 *   ei näy vierailijalle, ainoastaan omistajalle ja mukana oleville" (Jouni, 2026-10-18). A visitor
 *   gets the version and the public roadmap lines, which the app catalogue already shows anyone.
 *
 *   WHAT A VERSION CHANGED is the roadmap's `done` line for it (services/app/roadmap.ts), the line a
 *   publish carries. Nothing new is stored for it here.
 *
 *   HOW A DRAFT NOTICE GOES STALE. A notice is kept with the draft slot, so discarding or promoting
 *   the draft removes it. A draft nobody has saved for DRAFT_STALE_DAYS reads as stale: the news
 *   still carries it, marked, and the app page stops presenting it as work under way.
 * @structure
 *   - DRAFT_NOTICE_MAX / DRAFT_STALE_DAYS
 *   - draftNoticeFrom(raw, by) — a door's `notice` parameter as the record the slot keeps
 *   - appViewerStanding(storage, config, auth, app) — may this caller follow the app, and does it build it
 *   - appAudienceStanding(storage, config, auth, app) — the same without the code and the pacing amount:
 *     the read gate of the roadmap and the feedback; actsForThisApp(auth, appId)
 *   - appStreamTopic(storage, config, auth, "owner/filename") — the topic a live stream ticket carries
 *   - appInfoMarkFor(storage, config, app, locale) — the serve pass's `info` for the app-info mark
 *   - readAppNews(storage, app, builder) — the news itself
 * @usage
 *   const standing = await appViewerStanding(storage, config, req.auth, app);
 *   if (!standing.follow) return 404;
 *   const news = await readAppNews(storage, app, standing.builder);
 * @version-history
 *   v1.3.0 — 2026-12-27 — appInfoMarkFor gives the address that reports the app on a node that takes reports
 *     without an account, and the owner's switches do not remove it there (consumer accounts phase 5).
 *   2026-12-16 — appAudienceStanding() and actsForThisApp(), taken out of appViewerStanding with the same
 *     answers for it, so the roadmap and the feedback ask the hide and the audience the news asks
 *     (decisions 2026-12-17: roadmap and feedback follow the hide and the audience; an app token
 *     builds only its own app).
 *   v1.2.0 — 2026-12-15 — appInfoMarkFor says `gated` for an app a visitor without an account may not
 *     follow (appViewerStanding with no caller), so the page's script asks no visitor's stream, which
 *     the ticket route answered 404 about three times per page load (seventh chat walk).
 *   v1.1.0 — 2026-12-12 — appInfoMarkFor says `closed` on a node that shows its content to its own
 *     accounts only, so the page's script asks no visitor's stream there (the gate answered it 401).
 *   v1.0.1 — 2026-12-07 — appStreamTopic takes `owner/name` without `.html`, so POST /v1/events/ticket
 *     and /v1/events/visitor-ticket follow the app by its name (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.0.0 — 2026-10-18 — Initial (wish-p-ivitysmerkki-ja-tietomerkki-sovelluksen-p-lle-merkkien-pii).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, AppRecord, AppDraftNotice } from '../../storage/interface.js';
import { readAppRoadmap } from './roadmap.js';
import { equalAppId } from '../app-record/record-keys.js';
import { effectiveDevLevel } from '../app-rights/dev-grant.js';
import { appHiddenFromPublicSurfaces } from './ai-use.js';
import { appNeedsSignIn, mayOpenApp } from '../app-access/access.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { appInfoMarkOn, appMarksTucked } from '../../utils/app-info-badge.js';
import { signedInOnly } from '../../config/visibility.js';
import type { Locale } from '../../i18n.js';
import { isSameAccount } from '../../utils/same-account.js';
import { localAccountName } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { resolveOwnerAppRef } from '../app-record/app-ref.js';

/** A notice is one sentence: what the draft changes, in the writer's own words. */
export const DRAFT_NOTICE_MAX = 280;

/** A draft nobody has saved for this long is no longer presented as work under way. */
export const DRAFT_STALE_DAYS = 14;

/** How many of the latest roadmap `done` lines the news carries. */
const CHANGES_SHOWN = 3;

/**
 * A door's `notice` parameter as the record the draft slot keeps.
 *
 * `undefined` (not sent) keeps the slot's notice; `null` or an empty string clears it; a string becomes
 * a notice by `by` at this moment. Too long is refused rather than cut, because a cut sentence says
 * something its writer did not.
 */
export function draftNoticeFrom(
  raw: unknown, by: string, now: Date = new Date(),
): AppDraftNotice | null | undefined | { refusal: string } {
  if (raw === undefined) return undefined;
  if (raw === null) return null;
  if (typeof raw !== 'string') return { refusal: 'notice must be a string: one sentence on what the draft changes.' };
  const text = raw.trim();
  if (!text) return null;
  if (text.length > DRAFT_NOTICE_MAX) {
    return { refusal: `notice is ${text.length} characters; keep it to one sentence of at most ${DRAFT_NOTICE_MAX}.` };
  }
  return { text, by: localAccountName(by), at: now.toISOString() };
}

/** The fields of an app record the standing reads. */
type AppFacts = Pick<AppRecord, 'ownerName' | 'filename' | 'accessCode' | 'operatorHidden' | 'manifest' | 'access'>;

export interface AppViewerStanding {
  /** May this caller follow the app: read its news and open its live stream. */
  follow: boolean;
  /** Does this caller build it: the owner's account, or a development right of any rung. */
  builder: boolean;
}

/** The token facts the standing reads: an AudienceAuth plus the roles and an app token's own app. */
export type AppViewerAuth = AudienceAuth & { sub?: string; roles?: readonly string[]; app?: string };

/**
 * May this caller follow the app, and do they build it.
 *
 * Following needs no account for an app anyone can open (no access code, no sign-in gate, no pacing
 * amount to take first, no operator hide). A gated app is followed by the people its gate admits, minus
 * an access code, which this cannot check: a code is typed into the page, never carried to the stream.
 * A builder always follows.
 *
 * Building is a person's standing, reached by that person and their own agents. An app token acts in
 * its signed-in person's name too, so it counts only on its OWN app: another app the owner signed
 * into must not read this app's draft. An ecosystem app never builds.
 */
export async function appViewerStanding(
  storage: Storage, config: AimeatConfig, auth: AppViewerAuth | null | undefined, app: AppFacts,
): Promise<AppViewerStanding> {
  const standing = await appAudienceStanding(storage, config, auth, app);
  if (standing.builder || !standing.follow) return standing;
  // The news is the app page's own: an app behind an access code or taken first for its pacing
  // amount is followed by its builders only.
  if (appHiddenFromPublicSurfaces(config, app)) return { follow: false, builder: false };
  return standing;
}

/**
 * Does this token act for `appId`? Every principal that is not a role-'app' token does; an app token
 * only on its OWN app, because another app the owner signed into acts in the owner's name and must
 * not count as the owner on this one.
 */
export function actsForThisApp(auth: { roles?: readonly string[]; app?: string } | null | undefined, appId: string): boolean {
  const roles = auth?.roles ?? [];
  return !roles.includes('app') || (typeof auth?.app === 'string' && equalAppId(auth.app, appId));
}

/**
 * May this caller read the app's side records (its roadmap and its feedback), and do they build it:
 * appViewerStanding without the access code and the pacing amount. A builder always may; otherwise
 * an app the operator hid is shown to nobody, an app anyone may open to anyone, and an app behind a
 * sign-in to the accounts its audience admits. The access code is not asked: the side records hold no
 * part of the app, and a code is typed into the page, never carried to these reads (decision
 * 2026-12-17, decision-an-app-s-roadmap-and-feedback-follow-the-hide-and-the-audien).
 */
export async function appAudienceStanding(
  storage: Storage, config: AimeatConfig, auth: AppViewerAuth | null | undefined, app: AppFacts,
): Promise<AppViewerStanding> {
  let builder = false;
  const roles = auth?.roles ?? [];
  if (isNodeAccount(auth) && actsForThisApp(auth, `${app.ownerName}/${app.filename}`) && !roles.includes('ecosystem')) {
    const principal = auth!.sub ?? auth!.owner!;
    builder = isSameAccount(localAccountName(principal), app.ownerName)
      || isSameAccount(auth!.owner, app.ownerName)
      || !!(await effectiveDevLevel(storage, { owner: app.ownerName, filename: app.filename, principal }));
  }
  if (builder) return { follow: true, builder };
  if (app.operatorHidden) return { follow: false, builder };
  if (!appNeedsSignIn(config, app)) return { follow: true, builder };
  return { follow: isNodeAccount(auth) && await mayOpenApp(storage, config, app, auth), builder };
}

/** The app a live stream follows: its id, and whether the stream may hear its draft. */
export interface AppStreamTopic {
  id: string;
  builder: boolean;
}

/**
 * The app a stream ticket asks to follow (`"owner/filename"`), as the topic the ticket carries, or
 * null when there is no such app or this caller may not follow it. The two answers are one on
 * purpose: a stream must not tell a stranger that a hidden app exists.
 */
export async function appStreamTopic(
  storage: Storage, config: AimeatConfig, auth: AppViewerAuth | null | undefined, raw: unknown,
): Promise<AppStreamTopic | null> {
  if (typeof raw !== 'string' || raw.length > 300) return null;
  const slash = raw.indexOf('/');
  if (slash <= 0 || slash === raw.length - 1 || raw.indexOf('/', slash + 1) >= 0) return null;
  // `alice/shop` follows `alice/shop.html` (services/app-record/app-ref.ts). The standing check below is the
  // same for either spelling, so the bare name tells a stranger nothing the full one does not.
  const ref = await resolveOwnerAppRef(storage, raw);
  const at = ref.indexOf('/');
  const app = await storage.getAppByOwnerName(ref.slice(0, at), ref.slice(at + 1));
  if (!app) return null;
  const standing = await appViewerStanding(storage, config, auth, app);
  return standing.follow ? { id: `${app.ownerName}/${app.filename}`, builder: standing.builder } : null;
}

export interface AppNewsChange {
  what: string;
  version?: number;
  at: string;
}

export interface AppDraftNews {
  /** When the draft was last saved. */
  savedAt: string;
  /** What it is changing, when somebody said. */
  notice?: AppDraftNotice;
  /** Nobody has saved it for DRAFT_STALE_DAYS. */
  stale: boolean;
}

export interface AppNews {
  app: string;
  /** The live version number. */
  version: number;
  /** The author's own version label from the manifest, when there is one. */
  label?: string;
  /** When the live version was published. */
  updatedAt: string;
  /** The latest roadmap `done` lines, newest first. */
  changes: AppNewsChange[];
  /** Builders only: the draft under way, or null when there is none. Absent for anyone else. */
  draft?: AppDraftNews | null;
}

/**
 * What the serve pass needs for the app-info mark on one served app (services/app/serve-marks.ts
 * `info`), or undefined when the owner switched the mark off (a node that takes public reports keeps it). The served bytes are the same for
 * everyone, so this is the public news: a builder's draft is added on the page by app-news.js.
 */
export async function appInfoMarkFor(
  storage: Storage, config: AimeatConfig,
  app: Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename' | 'versionNumber' | 'createdAt' | 'manifest' | 'accessCode' | 'operatorHidden' | 'access'>,
  locale: Locale,
): Promise<{ news: AppNews; tucked: boolean; moreUrl: string; locale: Locale; closed?: boolean; gated?: boolean; reportUrl?: string } | undefined> {
  // On a node that takes reports without an account the panel holds the link that reports the app, so
  // the owner's switches neither remove it nor tuck it away: the owner is who the report is about.
  if (!config.publicReports && !appInfoMarkOn(app.manifest)) return undefined;
  const base = config.baseUrl.replace(/\/+$/, '');
  const report = config.publicReports
    ? { reportUrl: `${base}/v1/report?url=${encodeURIComponent(`${base}/v1/apps/${encodeURIComponent(app.ownerName)}/${encodeURIComponent(app.filename)}`)}` } : {};
  const tucked = !config.publicReports && appMarksTucked(app.manifest);
  const news = await readAppNews(storage, app, false);
  // The catalogue opens this app's details in the view it belongs to (public/views/appcat.js ?app=).
  const moreUrl = `${base}/v1/appcat?app=${encodeURIComponent(`${app.ownerName}/${app.filename}`)}`;
  // A closed node refuses the visitor's stream, so the page's script waits for its sign-in instead.
  if (signedInOnly(config)) return { news, tucked, moreUrl, locale, closed: true, ...report };
  // So does an app a visitor without an account may not follow (a sign-in gate, an access code, an
  // operator hide): POST /v1/events/visitor-ticket answers it 404 by the same rule (appStreamTopic),
  // which the page's console showed as an error on every load. The page is served to this visitor
  // already, so the flag tells it nothing the page does not.
  const gated = !(await appViewerStanding(storage, config, null, app)).follow;
  return { news, tucked, moreUrl, locale, ...(gated ? { gated: true } : {}), ...report };
}

/**
 * The news of one app as `builder` may see it. The roadmap and the draft are read best-effort: the
 * version alone is still news, and the app page must not fail over a record beside it.
 */
export async function readAppNews(
  storage: Storage, app: Pick<AppRecord, 'ownerName' | 'ownerGaii' | 'filename' | 'versionNumber' | 'createdAt' | 'manifest'>,
  builder: boolean, now: Date = new Date(),
): Promise<AppNews> {
  const appId = `${app.ownerName}/${app.filename}`;
  const road = await readAppRoadmap(storage, appId).catch((err) => {
    logger.warn('readAppNews: the roadmap was not read; the news has no changes', { appId, error: String(err) });
    return null;
  });
  const changes = (road?.entries ?? [])
    .filter(e => e.state === 'done')
    .slice(0, CHANGES_SHOWN)
    .map(e => ({ what: e.what, ...(e.version ? { version: e.version } : {}), at: e.at }));
  const news: AppNews = {
    app: appId,
    version: app.versionNumber,
    ...(app.manifest.version ? { label: app.manifest.version } : {}),
    updatedAt: app.createdAt,
    changes,
  };
  if (builder) {
    const draft = await storage.getAppDraft(app.ownerGaii, app.filename).catch((err) => {
      logger.warn('readAppNews: the draft slot was not read; the news says there is no draft', { appId, error: String(err) });
      return null;
    });
    news.draft = draft ? {
      savedAt: draft.updatedAt,
      ...(draft.manifest.draftNotice ? { notice: draft.manifest.draftNotice } : {}),
      stale: now.getTime() - Date.parse(draft.updatedAt) > DRAFT_STALE_DAYS * 864e5,
    } : null;
  }
  return news;
}
