/**
 * @file src/services/app-access/access.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who may OPEN an app, beside the access code (plan doc-mvcn6c7e4e5q, V2). Listing says
 *   who sees the app in a list; this says who gets it served. Four values:
 *
 *     anyone          the default, stored as no value: the link opens it, as before.
 *     signed-in       any account of this node, and its agents and apps.
 *     organism:<id>   the members of one organism.
 *     owner           the app's owner, and the owner's agents and apps ('private' in services/audience.ts).
 *                     The app is in nobody else's list, search or SEO, whatever its listing says.
 *
 *   A node set to signed-in content access treats every app as at least 'signed-in'.
 *
 *   The decision itself is services/audience.ts, the same one every content kind asks. The owner and
 *   an operator are exempt the way they are exempt from the code: the caller of mayOpenApp decides
 *   that, because the operator pass writes a trail line (routes/apps/read.ts operatorReads).
 * @structure APP_ACCESS_VALUES · parseAppAccessInput · appAccessOf · appAccessLevelOf · openToAnswer · appAudience · appNeedsCodeOrPayment · appNeedsSignIn · mayOpenApp ·
 *   screenshotFollowsSignIn · screenshotFollowsAccess ·
 *   resolveAppTarget · resolveServableApp · appIsRestricted (which app an app origin serves, and whether it needs a grant) ·
 *   appIsOwnerOnly · ownerOnlyAppsAmong · appClosureOf · keptForCaller · appClosedNow (whether the app is closed to everyone but its owner and
 *   an operator, for what an app carries beside its page)
 * @usage
 *   if (appNeedsSignIn(config, app) && !(await mayOpenApp(storage, config, app, req.auth))) → refuse
 * @version-history
 *   2026-12-30 — appClosureOf and ownerOnlyAppsAmong ask about the app a name without `.html` stands for
 *     (services/app-record/app-ref.ts closedAppsNamed; security review portion 98).
 *   2026-12-28 — screenshotFollowsSignIn and screenshotFollowsAccess moved here unchanged from routes/apps/open.ts:
 *     the file address of a screenshot asks them too (security review portion 87).
 *   2026-12-28 — keptForCaller: the members of the organism an app is opened to keep it when its owner's
 *     account closes (security review portion 85, C-4).
 *   2026-12-27 — AppAccess moved to app-record/access-facts.ts (folder boundaries).
 *   2026-12-27 — appAccessOf, appNeedsCodeOrPayment, resolveAppTarget moved to
 *     app-record/access-facts.ts (folder boundaries).
 *   v1.6.0 — 2026-12-26 — openToAnswer: a publish answers who may open the app (consumer accounts phase 4).
 *   v1.5.0 — 2026-12-26 — The value 'owner': only the app's owner opens it. appClosureOf says why an app is
 *     closed (an operator hid it, or its owner keeps it), and appClosedNow is true for both.
 *   v1.4.0 — 2026-12-22 — appClosedNow: the operator's hide, asked by the app's own space and its own
 *     users as the app page asks it (security review portion 30, F-55b22dea49).
 *   v1.3.0 — 2026-11-13 — resolveAppTarget, resolveServableApp and appIsRestricted moved here unchanged from
 *     routes/subdomain-app-gate.ts (its history holds theirs), so services/subdomain-sites.ts no longer
 *     imports a route file (structure programme 2026-11, unit 4).
 *   v1.2.0 — 2026-10-25 — An app opened to the internet on a closed node keeps the audience anyone while
 *     its opening is in force (services/internet-opening/); the app record's owner name and filename
 *     name it.
 *   v1.1.0 — 2026-10-18 — appAccessLevelOf: the setting without the organism's id, for a listing row
 *     read by someone other than the owner (plan doc-mvcn6c7e4e5q, V2.5).
 *   v1.0.0 — 2026-10-17 — Initial (plan doc-mvcn6c7e4e5q, V2.1).
 */
import type { Storage, AppRecord } from '../../storage/interface.js';
import type { ClosedApp } from '../../storage/types/app-gates.js';
import type { AimeatConfig } from '../../config.js';
import { signedInOnly, type ContentAccess } from '../../config/visibility.js';
import { parseAudience, audienceAllows, isOrganismMember, type Audience, type AudienceAuth } from '../audience.js';
import { isAppOpenToInternet } from '../internet-opening/opening-registry.js';
import { appAccessOf, appNeedsCodeOrPayment, resolveAppTarget, type AppAccess } from '../app-record/access-facts.js';
import { closedAppsNamed } from '../app-record/app-ref.js';

export const APP_ACCESS_VALUES = ['anyone', 'signed-in', 'organism:<id>', 'owner'] as const;

/**
 * Read an owner's `access` value. Returns the value to STORE (null for anyone), or a refusal message.
 * The organism is checked by the caller, which has the storage and knows the owner.
 */
export function parseAppAccessInput(value: unknown): { store: string | null } | { refusal: string } {
  if (value === 'anyone' || value === null) return { store: null };
  if (value === 'signed-in' || value === 'owner') return { store: value };
  if (typeof value === 'string' && value.startsWith('organism:')) {
    const a = parseAudience(value);
    if (a?.level === 'organism') return { store: value };
  }
  return { refusal: "access must be 'anyone', 'signed-in', 'organism:<organism id>' or 'owner'" };
}

/**
 * The app's own setting as anybody but its owner reads it: the level without the organism's id
 * ('anyone' | 'signed-in' | 'organism' | 'owner'), so a listing says who may open an app without
 * naming the owner's organism to people outside it.
 */
export function appAccessLevelOf(app: Pick<AppRecord, 'access'> | null | undefined): 'anyone' | 'signed-in' | 'organism' | 'owner' {
  const own = appAccessOf(app);
  return own === 'anyone' || own === 'signed-in' || own === 'owner' ? own : 'organism';
}

/**
 * Who may open the app, as the answer of a publish, a draft publish and a fork carries it. An app that starts as its
 * owner's alone (apps.default_access) says how it is opened to others, so nobody is given an address that does not open.
 */
export function openToAnswer(openTo: AppAccess): { open_to: AppAccess; open_to_note?: string } {
  return openTo !== 'owner' ? { open_to: openTo } : {
    open_to: openTo,
    open_to_note: 'Only the owner, their agents and the apps they signed in to can open this app: its address opens for nobody else.'
      + ' To open it to others, set open_to to signed-in, organism:<organism id> or anyone (aimeat_app_manage action settings, or PATCH /v1/apps/{filename}).',
  };
}

/** Does only its owner open this app? */
export function appIsOwnerOnly(app: Pick<AppRecord, 'access'> | null | undefined): boolean {
  return appAccessOf(app) === 'owner';
}

/** The app fields the decision reads: its own setting, and the name an opening is kept under. */
type AppForAudience = Pick<AppRecord, 'access'> & Partial<Pick<AppRecord, 'ownerName' | 'filename'>>;

/**
 * The audience that decides who opens the app, or null for anyone. The node's own setting raises
 * 'anyone' to the node's accounts, except for an app opened to the internet
 * (services/internet-opening/), which stays open to anyone while its opening is in force.
 */
export function appAudience(config: { contentAccess?: ContentAccess }, app: AppForAudience): Audience | null {
  const own = appAccessOf(app);
  if (own === 'signed-in') return { level: 'members' };
  if (own === 'owner') return { level: 'private' };
  if (own !== 'anyone') return parseAudience(own);
  if (!signedInOnly(config)) return null;
  return app.ownerName && app.filename && isAppOpenToInternet(app.ownerName, app.filename) ? null : { level: 'members' };
}

/** True when opening the app needs a sign-in (its own setting, or the node's). */
export function appNeedsSignIn(config: { contentAccess?: ContentAccess }, app: AppForAudience): boolean {
  return appAudience(config, app) !== null;
}

/** Does this caller pass the app's sign-in gate? True when the app has none. An app only its owner opens
 *  admits nobody when `app` does not carry its owner's name. */
export async function mayOpenApp(
  storage: Storage, config: { contentAccess?: ContentAccess }, app: AppForAudience,
  auth: AudienceAuth | null | undefined,
): Promise<boolean> {
  const audience = appAudience(config, app);
  return audience === null || audienceAllows(storage, audience, auth, { ownerName: app.ownerName });
}

/** The app fields the screenshot decisions read; a listing row (AppSummaryRecord) carries them. */
type AppWithScreenshot = Pick<AppRecord, 'access' | 'manifest' | 'ownerName' | 'filename'> & Partial<Pick<AppRecord, 'operatorHidden'>>;

/** Whether the app's sign-in decides who sees its screenshot: it needs one, and its owner did not show the
 *  screenshot to everyone. The screenshot of an app only its owner opens is the owner's, whatever that choice says. */
export function screenshotFollowsSignIn(config: { contentAccess?: ContentAccess }, app: AppWithScreenshot): boolean {
  return appIsOwnerOnly(app) || (appNeedsSignIn(config, app) && app.manifest?.screenshotPublic !== true);
}

/**
 * Whether the screenshot of `app` follows who may open it: the operator hid the app, or the app needs
 * a sign-in (its own setting or the node's) and its owner has not chosen to show the screenshot to
 * everyone. An app anyone may open answers false, so its screenshot stays public (secaudit2026oct31w2
 * round 10, W2-12). A hidden app's screenshot is a picture of what the operator took down, so it goes
 * only where the app itself goes: its owner and the operator (security review portion 22, C1).
 */
export function screenshotFollowsAccess(config: { contentAccess?: ContentAccess }, app: AppWithScreenshot): boolean {
  return !!app.operatorHidden || screenshotFollowsSignIn(config, app);
}

/** The app an app origin may serve: null when there is none or an operator hid it. The origin holds
 *  no session, so the owner and an operator look like strangers here; the apex keeps their pass. */
export async function resolveServableApp(storage: Storage, target: string): Promise<AppRecord | null> {
  const app = await resolveAppTarget(storage, target);
  return app && !app.operatorHidden ? app : null;
}

/** What the closure of an app is read from: the closed apps, and the filename a name without `.html` stands for. */
export type ClosureReads = Pick<Storage, 'findClosedApps' | 'appFilenamesAmong'>;

/**
 * Why this app is closed to everyone but its owner and an operator, from its latest version's row (the
 * row the page's own gates read, services/app-access/read-gate.ts), or null when it is not: an operator hid it,
 * only its owner opens it, or both. What an app carries beside its page asks it: its space
 * (services/app-space/) and its own users. Who still gets in is the caller's to say, as on the page:
 * the owner and an operator, and nobody else, who is answered as for an app that does not exist. The
 * reason matters to one caller only: a signed-out one, whom an app that is owner-only and not hidden
 * asks to sign in, because the owner's own page sends its first call without a session. An app with
 * `keptFor` has more people who still get in, the members of that organism (keptForCaller), and their
 * signed-out page is asked to sign in for the same reason.
 *
 * A closed account does not hide its apps unless the node does so (moderation.hide_closed_content; then
 * storage/withheld-state.ts marks them): elsewhere the credentials end and the published pages stay
 * (docs/it-adoption/07-security.md, Deprovisioning). An app with no published version answers null, except
 * one of such an account or one a moderator decided against.
 */
export async function appClosureOf(
  storage: ClosureReads, app: Pick<AppRecord, 'ownerName' | 'filename'>,
): Promise<Pick<ClosedApp, 'operatorHidden' | 'ownerOnly' | 'keptFor'> | null> {
  return (await closedAppsNamed(storage, [{ ownerName: app.ownerName, filename: app.filename }]))[0] ?? null;
}

/**
 * Does this closure leave the app open to this caller? Only the owner's closed account closes the app, the
 * app is opened to one organism, and the caller is an active member of it (Jouni, 2026-12-28).
 */
export async function keptForCaller(
  storage: Pick<Storage, 'getOrganism' | 'getMembership'>, closure: Pick<ClosedApp, 'keptFor'> | null, auth: AudienceAuth | null | undefined,
): Promise<boolean> {
  const organismId = parseAudience(closure?.keptFor)?.organismId;
  return !!organismId && isOrganismMember(storage, organismId, auth);
}

/** Which of one owner's named apps only the owner opens, in one read. */
export async function ownerOnlyAppsAmong(
  storage: ClosureReads, ownerName: string, filenames: readonly string[],
): Promise<Set<string>> {
  const closed = await closedAppsNamed(storage, [...new Set(filenames)].map(filename => ({ ownerName, filename })));
  return new Set(closed.filter(a => a.ownerOnly).map(a => a.filename));
}

/** Whether this app is closed to everyone but its owner and an operator (appClosureOf). */
export async function appClosedNow(
  storage: ClosureReads, app: Pick<AppRecord, 'ownerName' | 'filename'>,
): Promise<boolean> {
  return (await appClosureOf(storage, app)) !== null;
}

/** True when the app must not be served openly at a subdomain root: a code, a payment, or a sign-in
 *  (the app's own access setting or the node's signed-in content access, services/app-access/access.ts). */
export function appIsRestricted(config: AimeatConfig, app: AppRecord): boolean {
  return appNeedsCodeOrPayment(config, app) || appNeedsSignIn(config, app);
}
