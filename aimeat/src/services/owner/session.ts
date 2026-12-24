/**
 * @file src/services/owner/session.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Owner (human) login sessions backed by rotating, server-side refresh
 *   tokens delivered as an httpOnly cookie. Decouples session continuity from the
 *   owner keypair so logging in on one device never invalidates another. Provides the
 *   cookie helpers, session establishment (login), and the refresh-with-rotation +
 *   reuse-detection logic used by POST /v1/auth/refresh.
 * @structure REFRESH_COOKIE constant; cookie helpers (read/set/clear/secure);
 *   establishOwnerSession() for login; checkRefreshSession() the read-only check;
 *   refreshOwnerSession() for rotation.
 * @usage import { establishOwnerSession, refreshOwnerSession, clearRefreshCookie } from './session.js'
 * @version-history
 *   2026-12-24 — endPersonSessions ends the push devices of the sign-ins it ends, at a sign-out and at a
 *     password change or reset alike (security review, item 32.1).
 *   2026-12-23 — The date of the old refresh cookie is stored in a turn and counts as seen, so the first
 *     reload of the settings does not report it as another process's change (security review portion 50, C4).
 *   2026-12-15 — signInAtHomeSentence(home): the one sentence every SIGN_IN_AT_HOME answer gives, in
 *     plain words, with the server to sign in on (middleware/refusals.ts refuseSignInAtHome).
 *   2026-12-15 — establishOwnerSession refuses an account whose home is another node (SignInAtHomeError,
 *     code SIGN_IN_AT_HOME) unless the caller came through that home (`viaHome`): the sign-in by an
 *     identity provider, the emailed link and the code step opened a session there, while the password,
 *     passkey and two-step sign-ins refused it (coherence C1). refuseSignIn() is the one test of the two
 *     account rules (deactivated, home elsewhere) that every sign-in asks before it writes, and
 *     signInRefusalOf() maps either error to its code for a route.
 *   2026-12-15 — The same-browser recovery holds only inside SAME_BROWSER_RECOVERY_MS (five minutes)
 *     after the grace window; later the previous token is reuse, the session ends and the theft alert
 *     is raised, as without the recovery. A copied User-Agent recovered a token rotated away at any
 *     earlier time (F-52ee9b52d7).
 *   2026-12-15 — setRefreshCookie sets nothing over plain http on a node whose base URL is https, the
 *     backstop of middleware/https-sign-in.ts, which refuses every sign-in route there (security audit
 *     lead u008: an unmarked token from such an answer could be planted under the old cookie name).
 *   2026-12-15 — endPersonSessions(storage, owner, { keep, liveOnly }): the one home of ending a person's
 *     own sign-in sessions; the password change and reset, DELETE /v1/auth/sessions and /others call it
 *     instead of their own copies (coherence R15). Nothing they do changes.
 *   2026-12-15 — A sign-in from another page (an app, a portfolio or company page, or an Origin or
 *     Sec-Fetch-Site that is not the node's own) sets the refresh cookie only when the browser holds
 *     no session the node's own check accepts. With one, the sign-in still answers with its session
 *     for that page, and the browser's session on the node stays (F-231e46f9b2).
 *   2026-12-14 — cookieSecure is the shared one in utils/cookies.ts, moved with no change (coherence R4).
 *   2026-12-12 — Same-browser recovery: a refresh token past its grace window, from the browser the
 *     session signed in with (same User-Agent), whose newer token was never used, rotates instead of
 *     ending the session, once per session (sameBrowserMayRecover). The skipped newer token is kept as
 *     skippedTokenHash (migration 0160) and is reuse whenever it comes back. The app-grant bridge still
 *     refuses the recovery. A browser that lost the refresh answer stayed signed out with a theft alarm.
 *     A rotation is written only on the current hash it read; a refresh that loses that race checks
 *     again, up to three times, then answers 503 SESSION_BUSY (change-prover, two refreshes at once).
 *     Only the first check may recover, so with a grace of 0 a tab that lost a race is not a recovery.
 *   2026-11-08 — establishOwnerSession decides a code key's first sign-in for every sign-in road: the
 *     key stops being the password, and the new details go in the answer or wait for the session's
 *     screen (secaudit2026nov08 round 14, key-credentials:rotation-gated-on-login-count-not-pending-invitation).
 *   2026-11-03 — restoreSessionHint(): a page load that carries the refresh cookie and no hint sets
 *     the hint, so a session from before the hint restores at boot (serveSpa; WP10e B15 follow-up).
 *   2026-11-02 — The required two-step test moved into checkRefreshSession (reason
 *     'two-step-setup-required', with the config passed), so the app-grant silent bridge refuses the
 *     session the refresh ends; the refresh answers as before (secaudit2026nov02d round 13,
 *     app-grants.ts:app-grant-silent:two-step-policy-not-applied).
 *   2026-11-01 — SESSION_HINT_COOKIE, set and cleared with the refresh cookie, so a signed-out
 *     visitor's page asks no refresh at boot (WP10e B15).
 *   2026-11-02 — A refresh of an account the required two-step policy covers, with no TOTP, passkey or
 *     identity provider link, ends the session and answers 403 TWO_STEP_SETUP_REQUIRED
 *     (services/sign-in-policy.ts; IT review).
 *   2026-10-27 — A refresh token issued for the `__Host-` cookie starts with HOST_REFRESH_TOKEN_PREFIX,
 *     and readRefreshCookie does not read such a token under the old name on https: this node never set
 *     it there, so a same-site app origin wrote it (secaudit2026oct26,
 *     owner-session:legacy-refresh-cookie-accepted-from-app-origin).
 *   2026-10-25 — On an https node the refresh cookie is `__Host-aimeat_rt`, Secure, Path=/, so a
 *     same-site app origin cannot write a cookie the apex reads. The old name `aimeat_rt` is read
 *     until auth.refresh_cookie_legacy_until (set once to 30 days after the first start,
 *     settleRefreshCookieWindowAtStart) and cleared when the new one is set; plain http keeps the
 *     old name. More than one `aimeat_rt` value is read as none (secaudit2026oct22,
 *     refresh-cookie-unprefixed-first-match).
 *   2026-10-25 — readRefreshCookie answers null for a value that is not valid percent-encoding; it threw
 *     inside every caller (secaudit2026oct22, refresh-cookie-unprefixed-first-match, the decode half).
 *   2026-10-22 — endPersonSessionsAfterPasswordChange: a password reset ends every sign-in session of the
 *     person, a password change every one but the session it was made from; agents keep theirs
 *     (secaudit2026oct22, ghii/recovery.ts password-reset-keeps-owner-sessions).
 *   2026-10-16 — A refresh token presented again after its rotation (reuse) writes a warn log line and the
 *     account event session_token_reused, besides ending the session (QA audit S1-02).
 * v1.3.0 - 2026-10-05 - checkRefreshSession: the one read-only check of a refresh session (revoked,
 *   the account's age, expiry, a reused previous token). The refresh runs it and keeps its answers;
 *   the app-grant silent bridge runs it instead of its own shorter copy (secaudit 2026-10, AUTH-1).
 * v1.2.0 - 2026-09-26 - Refresh answers 401 SESSION_REVOKED and ends the session row when no account
 *   holds the session's owner name, or the account holding it was made after the session
 *   (auth/credential-age.ts ownerRefuses); a deactivated account still answers 403 ACCOUNT_DISABLED.
 * v1.1.0 - 2026-08-23 - Deactivated accounts (BR-04): establish throws AccountDisabledError before
 *   any row or cookie exists; refresh answers 403 ACCOUNT_DISABLED and ends the session row.
 * v1.0.0 - 2026-06-03 - Initial implementation (plan 2026-06-03-owner-session-refresh-tokens).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, OwnerRecord } from '../../storage/interface.js';
import type { SessionRecord } from '../../storage/repositories/session.repository.js';
import { issueJWT, AccountDisabledError } from '../../auth/jwt.js';
import { ownerRefuses, recordIssuedAt } from '../../auth/credential-age.js';
import { recordAccountEvent } from '../account/events.js';
import { issueFirstLoginKeyCredentials, owePendingKeyCredentials, type IssuedKeyCredentials } from '../key-credentials.js';
import { logger } from '../../utils/logger.js';
import { isExternalPrincipal } from '../../utils/gaii.js';
import { twoStepCovers, hasStrongWayIn, TWO_STEP_SETUP_REQUIRED } from '../sign-in-policy.js';
import { endDevicesOfSessions } from '../notifications/sign-out-devices.js';
import { inRowTurn, noteStoredRow } from '../config/stored-rows.js';
import { cookieSecure } from '../../utils/cookies.js';
import { requestFromApp } from '../../middleware/app-origin-sign-in.js';
import { requestMadeByThisOrigin } from '../../middleware/own-origin-request.js';
import { plainHttpSignInRefusal } from '../../middleware/https-sign-in.js';

/**
 * Name of the httpOnly refresh-token cookie on an https node. The `__Host-` prefix makes the browser
 * accept it only from this host, with Secure, Path=/ and no Domain, so a same-site app origin
 * (`<slug>.apps.<apex>`) cannot write a cookie of this name that the apex would read.
 */
export const REFRESH_COOKIE = '__Host-aimeat_rt';
/** The name before 2026-10-25, Path=/v1/auth. A plain-http node keeps it (a `__Host-` cookie needs
 *  Secure); an https node reads it only until auth.refresh_cookie_legacy_until. */
export const LEGACY_REFRESH_COOKIE = 'aimeat_rt';
/**
 * A cookie the page may read that says this browser was given a refresh cookie: `1`, no secret, set and
 * cleared with the refresh cookie. The auth library asks /v1/auth/refresh at boot with no stored session
 * only when it is there (sdk-libs/auth/session.js). Grants nothing: a forged one costs one refused refresh.
 */
export const SESSION_HINT_COOKIE = 'aimeat_session_hint';
const COOKIE_PATH = '/';
const LEGACY_COOKIE_PATH = '/v1/auth';
const DAY_MS = 86_400_000;
/** Days the old cookie name is read on an https node, counted from the first start that set the window. */
export const LEGACY_REFRESH_COOKIE_DAYS = 30;
const LEGACY_UNTIL_PATH = 'auth.refresh_cookie_legacy_until';

/** SHA-256 hex of a raw token — only the hash is ever stored. */
export function hashToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

// Whether the cookie should carry the Secure flag: cookieSecure, the shared answer in utils/cookies.ts.

/** Every value of one cookie name in a Cookie header, in header order, undecoded. */
function cookieValues(header: string | undefined, name: string): string[] {
  if (!header) return [];
  const out: string[] = [];
  for (const part of header.split(';')) {
    const eq = part.indexOf('=');
    if (eq === -1) continue;
    if (part.slice(0, eq).trim() === name) out.push(part.slice(eq + 1).trim());
  }
  return out;
}

function decodeCookieValue(raw: string): string | null {
  try {
    return decodeURIComponent(raw);
  } catch {
    // A value that is not valid percent-encoding is no token of ours. It threw inside every
    // caller, so a cookie a same-site page wrote broke sign-in for that browser
    // (secaudit2026oct22, refresh-cookie-unprefixed-first-match).
    logger.warn('owner-session: a refresh cookie could not be decoded and was ignored');
    return null;
  }
}

/**
 * Whether an https node still reads the old cookie name: until the end of the day
 * auth.refresh_cookie_legacy_until names (UTC). Empty means the window was never set (a store with
 * no config persistence), and the old name is read.
 */
export function legacyRefreshCookieAccepted(config: Pick<AimeatConfig, 'refreshCookieLegacyUntil'>, now = Date.now()): boolean {
  const until = (config.refreshCookieLegacyUntil ?? '').trim();
  if (!until) return true;
  const end = Date.parse(`${until}T23:59:59.999Z`);
  return Number.isNaN(end) ? false : now <= end;
}

/**
 * Read the raw refresh token from the request's Cookie header (no cookie-parser dep). The
 * `__Host-` name wins. The old name is read on plain http, and on https inside the migration window;
 * more than one value of the old name is read as none, because only one of them can be this node's.
 */
export function readRefreshCookie(req: Request, config: Pick<AimeatConfig, 'refreshCookieLegacyUntil'>): string | null {
  const header = req.headers.cookie;
  const current = cookieValues(header, REFRESH_COOKIE);
  if (current.length) return decodeCookieValue(current[0]);
  const secure = cookieSecure(req);
  if (secure && !legacyRefreshCookieAccepted(config)) return null;
  const legacy = cookieValues(header, LEGACY_REFRESH_COOKIE);
  if (legacy.length > 1) {
    logger.warn('owner-session: a request carried more than one aimeat_rt cookie; none was read');
    return null;
  }
  const value = legacy.length ? decodeCookieValue(legacy[0]) : null;
  // On https a personal access token under the old name is not read: it never rotates, so a token
  // a same-site app wrote there would hold a browser until revoked. The PAT browser session sets
  // itself again under the new name on the next request that sends the token
  // (auth/middleware.ts maybeSetPatBrowserSession). The prefix is PAT_PREFIX
  // (services/access-token.ts, which imports this module).
  if (secure && value?.startsWith('aimeat_pat_')) return null;
  // On https a token this node issued for the `__Host-` cookie is not read under the old name: this
  // node never set it there (HOST_REFRESH_TOKEN_PREFIX; secaudit2026oct26).
  if (secure && value?.startsWith(HOST_REFRESH_TOKEN_PREFIX)) return null;
  return value;
}

/**
 * The start of every refresh token this node issues for the `__Host-` cookie. A token so marked went
 * out under the new name only, so the same value under the old name was written by someone else: a
 * same-site app origin can write `aimeat_rt` for the apex, and its author's own session would then
 * sign a signed-out visitor in to the author's account. Such a value is not read (readRefreshCookie).
 * A token from before the rename, or from a plain-http answer, has no mark and still moves over
 * (secaudit2026oct26, owner-session:legacy-refresh-cookie-accepted-from-app-origin).
 */
export const HOST_REFRESH_TOKEN_PREFIX = 'h1.';

/** A new raw refresh token for the cookie this request gets: marked when it is the `__Host-` one. */
function newRefreshToken(req: Request): string {
  const raw = randomBytes(32).toString('hex');
  return cookieSecure(req) ? `${HOST_REFRESH_TOKEN_PREFIX}${raw}` : raw;
}

/** Set the httpOnly refresh cookie. maxAge defaults to the absolute cap. On https the old name is
 *  cleared in the same answer, so a browser moves to the new name on its next refresh. */
export function setRefreshCookie(req: Request, res: Response, config: AimeatConfig, token: string): void {
  // On an https node no refresh cookie goes out over plain http: such a token carries no `__Host-` mark
  // and a same-site app origin could plant it (middleware/https-sign-in.ts). The middleware refuses
  // every sign-in route before it reads anything; this is the backstop for a route missing from its list.
  if (plainHttpSignInRefusal(req, config)) {
    logger.warn('owner-session: no refresh cookie set over plain http on an https node; add the route to SIGN_IN_PATHS', { path: req.path });
    return;
  }
  const maxAge = config.refreshAbsoluteDays * DAY_MS;
  // The hint beside it: no secret, readable by the page, so a browser that holds no refresh cookie
  // asks no refresh at boot (a signed-out visitor's page logged a 401 on every load).
  res.cookie(SESSION_HINT_COOKIE, '1', { httpOnly: false, secure: cookieSecure(req), sameSite: 'lax', path: '/', maxAge });
  if (!cookieSecure(req)) {
    res.cookie(LEGACY_REFRESH_COOKIE, token, { httpOnly: true, secure: false, sameSite: 'strict', path: LEGACY_COOKIE_PATH, maxAge });
    return;
  }
  res.cookie(REFRESH_COOKIE, token, { httpOnly: true, secure: true, sameSite: 'strict', path: COOKIE_PATH, maxAge });
  if (cookieValues(req.headers.cookie, LEGACY_REFRESH_COOKIE).length) {
    res.clearCookie(LEGACY_REFRESH_COOKIE, { httpOnly: true, secure: true, sameSite: 'strict', path: LEGACY_COOKIE_PATH });
  }
}

/**
 * Set the session hint on a request that carries a refresh cookie and no hint. A session signed in
 * before the hint existed has the refresh cookie only, and its page did not restore at boot until the
 * next sign-in. The token is not checked here: the hint grants nothing, and a refused refresh clears it.
 * Only the `__Host-` cookie (Path=/) reaches a page load; the old name is sent to /v1/auth only.
 */
export function restoreSessionHint(req: Request, res: Response, config: AimeatConfig): void {
  if (cookieValues(req.headers.cookie, SESSION_HINT_COOKIE).length) return;
  if (!readRefreshCookie(req, config)) return;
  res.cookie(SESSION_HINT_COOKIE, '1', { httpOnly: false, secure: cookieSecure(req), sameSite: 'lax', path: '/', maxAge: config.refreshAbsoluteDays * DAY_MS });
}

/** Clear the refresh cookie (logout / revocation / invalid token): both names on https. */
export function clearRefreshCookie(req: Request, res: Response): void {
  const secure = cookieSecure(req);
  if (secure) res.clearCookie(REFRESH_COOKIE, { httpOnly: true, secure: true, sameSite: 'strict', path: COOKIE_PATH });
  res.clearCookie(LEGACY_REFRESH_COOKIE, { httpOnly: true, secure, sameSite: 'strict', path: LEGACY_COOKIE_PATH });
  res.clearCookie(SESSION_HINT_COOKIE, { httpOnly: false, secure, sameSite: 'lax', path: '/' });
}

/**
 * Set the migration window once: when no source gave auth.refresh_cookie_legacy_until, it becomes the
 * date LEGACY_REFRESH_COOKIE_DAYS after this start, stored with the other settings so a restart does
 * not move it. A store without config persistence keeps it in this process only. Never throws.
 */
export async function settleRefreshCookieWindowAtStart(
  config: AimeatConfig, storage: Pick<Storage, 'supportsConfigPersistence' | 'setConfigValue'>, now = Date.now(),
): Promise<void> {
  if ((config.refreshCookieLegacyUntil ?? '').trim()) return;
  const until = new Date(now + LEGACY_REFRESH_COOKIE_DAYS * DAY_MS).toISOString().slice(0, 10);
  config.refreshCookieLegacyUntil = until;
  if (!storage.supportsConfigPersistence()) return;
  try {
    await inRowTurn(config, async () => {
      await storage.setConfigValue(LEGACY_UNTIL_PATH, until);
      noteStoredRow(config, LEGACY_UNTIL_PATH, until);
    });
    logger.info(`owner-session: the old refresh cookie name is read on https until ${until}`);
  } catch (err) {
    logger.warn('owner-session: the refresh cookie window could not be stored; it holds for this process', { error: String(err) });
  }
}

/** Best-effort human label for the session list, derived from the User-Agent. */
function deviceLabelFromUA(ua: string | undefined): string {
  if (!ua) return 'Unknown device';
  const browser = /Edg\//.test(ua) ? 'Edge'
    : /OPR\/|Opera/.test(ua) ? 'Opera'
    : /Chrome\//.test(ua) ? 'Chrome'
    : /Firefox\//.test(ua) ? 'Firefox'
    : /Safari\//.test(ua) ? 'Safari'
    : 'Browser';
  const os = /Windows/.test(ua) ? 'Windows'
    : /Mac OS X|Macintosh/.test(ua) ? 'macOS'
    : /Android/.test(ua) ? 'Android'
    : /iPhone|iPad|iPod|iOS/.test(ua) ? 'iOS'
    : /Linux/.test(ua) ? 'Linux'
    : '';
  return os ? `${browser} on ${os}` : browser;
}

/** Re-read the owner's current roles so refreshed tokens never carry stale privileges. */
async function freshOwnerRoles(storage: Storage, owner: string): Promise<string[]> {
  const ownerRecord = await storage.getOwner(owner);
  return ownerRecord?.roles ?? ['owner'];
}

/**
 * The node an account's home is when it is not this one: a member account (its home node manages it
 * here) or the account of a person who moved their home away (services/identity/move-home.ts). Both
 * are marked `managedBy: federation:<node>`. Null for an account that signs in here.
 */
export function signInHomeOf(owner: Pick<OwnerRecord, 'managedBy'> | null | undefined): string | null {
  const by = owner?.managedBy;
  return typeof by === 'string' && by.startsWith('federation:') ? by.slice('federation:'.length) : null;
}

/** Thrown when a sign-in reaches an account whose home is another node, other than through that home. */
export class SignInAtHomeError extends Error {
  readonly code = 'SIGN_IN_AT_HOME';
  /** Read by the global error handler so an uncaught throw still answers 403, not 500. */
  readonly status = 403;
  constructor(owner: string, readonly home: string) {
    super(`The home of the account "${owner}" is ${home}`);
    this.name = 'SignInAtHomeError';
  }
}

/**
 * The two account rules every sign-in asks before it writes anything (invariant 14): a deactivated
 * account opens nothing (AccountDisabledError), and an account whose home is another node signs in
 * only through that home (SignInAtHomeError). `viaHome` is the federated sign-in, which comes through
 * the home (routes/ghii/login-federated.ts). Throws; answers nothing.
 */
export function refuseSignIn(owner: Pick<OwnerRecord, 'disabledAt' | 'managedBy'> | null | undefined, name: string, opts: { viaHome?: boolean } = {}): void {
  if (owner?.disabledAt) throw new AccountDisabledError(name);
  const home = opts.viaHome ? null : signInHomeOf(owner);
  if (home) throw new SignInAtHomeError(name, home);
}

/** The one sentence of every SIGN_IN_AT_HOME answer: where the account signs in, and what to do. */
export function signInAtHomeSentence(home: string): string {
  return `This account signs in on another server, ${home}. Sign in there, and come here from that server.`;
}

/** A sign-in refusal as a route answers it: its code and a sentence, or null for any other error. */
export function signInRefusalOf(err: unknown): { code: 'ACCOUNT_DISABLED' | 'SIGN_IN_AT_HOME'; message: string; home?: string } | null {
  if (err instanceof AccountDisabledError) return { code: 'ACCOUNT_DISABLED', message: 'This account has been deactivated' };
  if (err instanceof SignInAtHomeError) {
    return { code: 'SIGN_IN_AT_HOME', message: signInAtHomeSentence(err.home), home: err.home };
  }
  return null;
}

export interface EstablishedSession {
  token: string;
  sessionId: string;
  expiresIn: number;
  /** A code key's first sign-in, with the answer able to carry them: the issued sign-in details. */
  keyCredentials?: IssuedKeyCredentials | null;
  /** A code key's first sign-in by a road that redirects: the details wait for this session's screen. */
  keyCredentialsOwed?: boolean;
}

/**
 * Create an owner login session: mint a refresh token (cookie) + a short-lived access
 * JWT bound to the session, and persist the session row. Called on successful login.
 *
 * A CODE KEY'S FIRST SIGN-IN IS DECIDED HERE, whichever way the person signed in (password, passkey,
 * an emailed link, an identity provider): the key, which the person who minted it also knows, stops
 * being the password when its invitation is still unaccepted (services/key-credentials.ts). It was
 * decided by the login count in the password route only, so a first sign-in by a link or a provider
 * left the key working (secaudit2026nov08 round 14). `keyCredentials: 'answer'` (the password and
 * passkey routes) puts the new details in the answer; otherwise they wait for this session's screen.
 */
export async function establishOwnerSession(
  storage: Storage,
  config: AimeatConfig,
  req: Request,
  res: Response,
  identity: { owner: string; roles: string[]; keyCredentials?: 'answer' | 'screen'; back?: string | null; viaHome?: boolean },
): Promise<EstablishedSession> {
  // Refuse before write (BR-04): a deactivated account, and an account whose home is another node
  // unless this sign-in came through that home, get no session row and no cookie. Callers map the
  // error with signInRefusalOf; issueJWT below refuses a deactivated account anyway (backstop).
  refuseSignIn(await storage.getOwner(identity.owner), identity.owner, { viaHome: identity.viaHome === true });

  const sessionId = randomUUID();
  const keyStep = await firstSignInKeyStep(storage, config, identity, sessionId);
  const rawToken = newRefreshToken(req);
  const now = Date.now();
  const issuedAt = new Date(now).toISOString();
  const idleExpiresAt = new Date(now + config.refreshIdleDays * DAY_MS).toISOString();
  const absoluteExpiresAt = new Date(now + config.refreshAbsoluteDays * DAY_MS).toISOString();

  await storage.createOwnerSession({
    sessionId,
    gaii: identity.owner, // owner sessions are keyed to the bare owner name (no agent GAII)
    owner: identity.owner,
    issuedAt,
    refreshTokenHash: hashToken(rawToken),
    idleExpiresAt,
    absoluteExpiresAt,
    lastUsedAt: issuedAt,
    deviceLabel: deviceLabelFromUA(req.headers['user-agent']),
    userAgent: (req.headers['user-agent'] ?? null) as string | null,
  });

  // A sign-in another page composed (an app, a portfolio or company page) answers with its session
  // for that page, and leaves a session this browser already holds on the node in place.
  if (!await keepsSignedInSession(storage, config, req)) setRefreshCookie(req, res, config, rawToken);

  const token = await issueJWT(
    { sub: identity.owner, owner: identity.owner, node: config.nodeId, roles: identity.roles },
    config.accessTtlSeconds,
    sessionId,
  );

  return { token, sessionId, expiresIn: config.accessTtlSeconds, ...keyStep };
}

/**
 * Whether this sign-in leaves the browser's session on the node as it is: the request comes from a
 * page that is not the node's own and carries a refresh cookie the node's own session check accepts.
 * An app, a portfolio page and a company page serve author script same-site with the node, so their
 * credentialed sign-in carried and replaced the node's refresh cookie: an app could sign its visitor
 * in to an account the app controls (login CSRF, F-231e46f9b2). With no such session the cookie is
 * set as before, which the app's silent sign-in reads; a session the check refuses (revoked, expired,
 * an unknown value) counts as none. "Another page" is either signal the browser sets: an Origin or a
 * request host in the app, portfolio or company family (middleware/app-origin-sign-in.ts), or an
 * Origin or Sec-Fetch-Site that is not the node's own (middleware/own-origin-request.ts).
 */
async function keepsSignedInSession(storage: Storage, config: AimeatConfig, req: Request): Promise<boolean> {
  if (!requestFromApp(req, config) && requestMadeByThisOrigin(req, config.baseUrl)) return false;
  const raw = readRefreshCookie(req, config);
  if (!raw) return false;
  return (await checkRefreshSession(storage, hashToken(raw), Date.now(), config)).ok;
}

/** The code-key step of a sign-in: nothing for every account but a code key's at its first sign-in. */
async function firstSignInKeyStep(
  storage: Storage, config: AimeatConfig,
  identity: { owner: string; keyCredentials?: 'answer' | 'screen'; back?: string | null }, sessionId: string,
): Promise<Pick<EstablishedSession, 'keyCredentials' | 'keyCredentialsOwed'>> {
  const ghii = await storage.getGHII(`${identity.owner}@${config.nodeId}`);
  if (!ghii) return {};
  if (identity.keyCredentials === 'answer') {
    const issued = await issueFirstLoginKeyCredentials(storage, config, ghii);
    return issued ? { keyCredentials: issued } : {};
  }
  return await owePendingKeyCredentials(storage, ghii, sessionId, identity.back ?? null) ? { keyCredentialsOwed: true } : {};
}

/** Why a refresh session does not hold. */
export type RefreshSessionRefusal = 'unknown' | 'revoked' | 'account-disabled' | 'account-gone' | 'expired' | 'reused'
  | 'two-step-setup-required';

/** The config the sign-in policy test of checkRefreshSession reads. */
type SessionPolicy = Pick<AimeatConfig, 'twoStepRequired' | 'passwordSignIn' | 'nodeId'>;

type RefreshSessionCheck =
  | { ok: true; session: SessionRecord; previous: boolean; recovery?: boolean }
  | { ok: false; session: SessionRecord | null; reason: RefreshSessionRefusal };

/** The browser a refresh came from, for the same-browser recovery (sameBrowserMayRecover). */
export interface RefreshRecoveryAsk { userAgent: string | undefined }

/**
 * Whether the refresh session behind a presented token holds, read-only: the one check the refresh
 * (refreshOwnerSession, which also rotates) and the app-grant silent bridge (routes/app-grants.ts,
 * which only reads who is signed in) both make. The bridge had its own copy that checked revocation
 * and expiry only, so a session outliving its account, or a stolen previous token past its grace
 * window, still approved apps there (secaudit 2026-10, AUTH-1).
 *
 * With `policy` (the node's config), a session that holds by every other test is refused with
 * 'two-step-setup-required' when the required two-step policy covers its account and the account has
 * no TOTP, no passkey and no identity provider link (services/sign-in-policy.ts). Both callers pass
 * it, so the bridge mints no app grant from a session the refresh ends (secaudit2026nov02d round 13).
 *
 * `previous` is true when the token is the one just rotated away, inside the grace window.
 *
 * With `recovery` (only the refresh passes it, because only the refresh rotates), a previous token past
 * its grace window holds with `recovery: true` when sameBrowserMayRecover says so; the bridge, which
 * does not rotate, still refuses it as 'reused'.
 */
export async function checkRefreshSession(
  storage: Storage, presentedHash: string, now = Date.now(),
  policy?: SessionPolicy, recovery?: RefreshRecoveryAsk,
): Promise<RefreshSessionCheck> {
  const check = await checkSessionHolds(storage, presentedHash, now, recovery);
  if (check.ok && policy && await twoStepEndsSession(storage, policy, check.session)) {
    return { ok: false, session: check.session, reason: 'two-step-setup-required' };
  }
  return check;
}

/**
 * Required two-step sign-in (services/sign-in-policy.ts): whether a session of a covered account with
 * no code app, no passkey and no identity provider link ends. Nothing is read while the policy is off.
 */
async function twoStepEndsSession(
  storage: Storage, policy: SessionPolicy, session: SessionRecord,
): Promise<boolean> {
  if (policy.twoStepRequired === 'off' || isExternalPrincipal(session.gaii)) return false;
  if (!twoStepCovers(policy, await storage.getOwner(session.owner))) return false;
  const ghii = await storage.getGHII(`${session.owner}@${policy.nodeId}`);
  return !!ghii && !await hasStrongWayIn(storage, ghii);
}

/** The session tests of checkRefreshSession that need no config. */
async function checkSessionHolds(
  storage: Storage, presentedHash: string, now: number, recovery?: RefreshRecoveryAsk,
): Promise<RefreshSessionCheck> {
  const session = await storage.getSessionByRefreshHash(presentedHash);
  if (!session) return { ok: false, session: null, reason: 'unknown' };
  if (session.revoked) return { ok: false, session, reason: 'revoked' };
  // The account the session was made for: deleted, deactivated (BR-04), or newer than the session
  // because the name was released and registered again (auth/credential-age.ts). The session ends
  // with the account. revokeAllSessions already marked the rows of a deactivated account, so for
  // that account this check covers a row created between the flag and the revocation.
  const ownerRecord = await storage.getOwner(session.owner);
  if (ownerRefuses(ownerRecord, recordIssuedAt(session.issuedAt))) {
    return { ok: false, session, reason: ownerRecord?.disabledAt ? 'account-disabled' : 'account-gone' };
  }
  const idle = session.idleExpiresAt ? Date.parse(session.idleExpiresAt) : 0;
  const absolute = session.absoluteExpiresAt ? Date.parse(session.absoluteExpiresAt) : 0;
  if ((idle && now >= idle) || (absolute && now >= absolute)) return { ok: false, session, reason: 'expired' };
  // The newer token a same-browser recovery skipped: whoever presents it, at any later time and after
  // any number of rotations, holds a copy the session's browser does not.
  if (session.skippedTokenHash && presentedHash === session.skippedTokenHash) return { ok: false, session, reason: 'reused' };
  // Reuse detection: the presented token matched the PREVIOUS hash. Past the grace window that is a
  // replay, which the refresh treats as theft and ends the whole session.
  if (session.prevTokenHash && presentedHash === session.prevTokenHash) {
    const graceUntil = session.prevValidUntil ? Date.parse(session.prevValidUntil) : 0;
    if (graceUntil && now < graceUntil) return { ok: true, session, previous: true };
    if (recovery && graceUntil && now < graceUntil + SAME_BROWSER_RECOVERY_MS && sameBrowserMayRecover(session, recovery.userAgent)) {
      return { ok: true, session, previous: false, recovery: true };
    }
    return { ok: false, session, reason: 'reused' };
  }
  return { ok: true, session, previous: false };
}

/**
 * How long after the grace window ends a previous token may still recover the session
 * (sameBrowserMayRecover). The recovery reads only the User-Agent, which anyone can copy, so with no
 * end a refresh token rotated away at any time earlier gave the session to whoever presented it with
 * that text (F-52ee9b52d7). Five minutes is the smallest window that keeps the lost answer
 * recoverable without the person doing anything: the browser renews five minutes before its access
 * token expires and asks again every 30 seconds while that token is valid (sdk-libs/auth/session.js
 * scheduleAutoRefresh, RENEW_RETRY_MS), so every renewal it makes on its own after a lost answer comes
 * within five minutes of that answer, inside this window. A browser that comes back later (a tab
 * closed during the answer and opened again) is refused as reuse, and the person signs in again
 * (Jouni, 2026-12-15).
 */
export const SAME_BROWSER_RECOVERY_MS = 5 * 60_000;

/**
 * Whether a previous token presented past its grace window, and inside SAME_BROWSER_RECOVERY_MS after
 * it, is the signed-in browser that lost the answer of its last refresh (the tab closed or the network dropped while the new cookie was on its
 * way), rather than a copy in someone else's hands. Three tests, all needed:
 *
 * - The newer token was never used: true whenever this code path runs, because a refresh with the
 *   newer token rotates again and the presented token then matches neither hash.
 * - The User-Agent is the one the session signed in with. A browser that updated itself since fails
 *   this and is refused as before.
 * - The session has had no recovery yet. Once per session: the recovery writes the newer token's hash
 *   as skippedTokenHash, and it stays for the rest of the session.
 *
 * The recovery moves the theft detection later and keeps it: the skipped token presented at any later
 * time is reuse (checkSessionHolds), so whoever holds it ends the session, however many rotations the
 * other holder made in between. One slot was not enough: with the skipped token kept as the previous
 * token, the other holder's next rotation overwrote it, and the session went on for that holder while
 * the browser holding the skipped token was signed out with no alarm (change-prover, 2026-12-12).
 */
function sameBrowserMayRecover(session: SessionRecord, userAgent: string | undefined): boolean {
  if (!userAgent || !session.userAgent || session.userAgent !== userAgent) return false;
  return !session.skippedTokenHash && !!session.refreshTokenHash;
}

export type RefreshResult =
  | { ok: true; token: string; expiresIn: number; rotated: boolean; displayName: string }
  | { ok: false; status: number; code: string; message: string };

/** Current display name for an owner (empty string if none) — so refreshed sessions
 *  pick up profile edits without a full re-login (drives the login pill label). */
async function freshOwnerDisplayName(storage: Storage, owner: string): Promise<string> {
  const ghii = await storage.getGHIIByOwner(owner);
  return ghii?.displayName ?? '';
}

/**
 * Validate the refresh cookie, rotate it (one-time use with a grace window), detect
 * reuse, and issue a new access token. Sets/clears the cookie on `res` as needed.
 */
export async function refreshOwnerSession(
  storage: Storage,
  config: AimeatConfig,
  req: Request,
  res: Response,
): Promise<RefreshResult> {
  const rawToken = readRefreshCookie(req, config);
  if (!rawToken) {
    return { ok: false, status: 401, code: 'AUTH_REQUIRED', message: 'No refresh token' };
  }
  // CSRF guard: cross-site requests cannot set this custom header without a CORS preflight.
  if (req.headers['x-aimeat-refresh'] !== '1') {
    return { ok: false, status: 400, code: 'CSRF_REQUIRED', message: 'Missing X-AIMEAT-Refresh header' };
  }

  // A rotation is written only on the current hash it read (rotateSessionRefresh's
  // expectRefreshTokenHash). A refresh that loses that race to another refresh of the same session
  // checks again against what the winner wrote: a sibling tab's token is then the previous one inside
  // its grace, a token a recovery skipped is reuse, and a copy that lost to the owner is unknown.
  const presentedHash = hashToken(rawToken);
  // Only the first attempt may be a same-browser recovery: the recovery is for an answer lost earlier,
  // and a retry is a request that just lost a race, whose token went past a grace of 0 at that moment.
  for (let attempt = 0; attempt < ROTATION_ATTEMPTS; attempt++) {
    const out = await refreshOnce(storage, config, req, res, presentedHash, attempt === 0);
    if (out !== ROTATION_LOST) return out;
  }
  // Not a refusal: the browser keeps its session and asks again (sdk-libs/auth/refresh-failure.js).
  return { ok: false, status: 503, code: 'SESSION_BUSY', message: 'The session was renewed by another request at the same moment; try again' };
}

/** How many times a refresh checks and rotates before it answers SESSION_BUSY. */
const ROTATION_ATTEMPTS = 3;
/** refreshOnce's answer when another refresh rotated the session between its read and its write. */
const ROTATION_LOST = Symbol('rotation-lost');

/** One check and rotation of refreshOwnerSession. */
async function refreshOnce(
  storage: Storage, config: AimeatConfig, req: Request, res: Response, presentedHash: string,
  mayRecover: boolean,
): Promise<RefreshResult | typeof ROTATION_LOST> {
  const now = Date.now();
  const userAgent = typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : undefined;
  const check = await checkRefreshSession(storage, presentedHash, now, config, mayRecover ? { userAgent } : undefined);
  if (!check.ok) {
    // A refusal that names a session ends it (the cookie's row), except one already revoked.
    if (check.session && check.reason !== 'revoked') await storage.revokeSession(check.session.sessionId);
    if (check.reason === 'reused' && check.session) {
      // The code treats a reused refresh token as a copy in someone else's hands: the session ends,
      // and the person and the operator are told, or the theft it guards against leaves no trace.
      // An owner session's `owner` is the account name on this node.
      const ownerGhii = `${check.session.owner}@${config.nodeId}`;
      logger.warn('owner-session: a refresh token was presented again after rotation; the session was ended', {
        account: ownerGhii, session: check.session.sessionId.slice(0, 8), ip: req.ip ?? '',
      });
      void recordAccountEvent(storage, { ownerGhii, kind: 'session_token_reused', subject: 'session' }, config);
    }
    clearRefreshCookie(req, res);
    switch (check.reason) {
      case 'unknown': return { ok: false, status: 401, code: 'INVALID_GRANT', message: 'Invalid refresh token' };
      case 'revoked': return { ok: false, status: 401, code: 'SESSION_REVOKED', message: 'Session has been revoked' };
      case 'account-disabled': return { ok: false, status: 403, code: 'ACCOUNT_DISABLED', message: 'This account has been deactivated' };
      case 'account-gone': return { ok: false, status: 401, code: 'SESSION_REVOKED', message: 'The account this session was made for no longer exists' };
      case 'expired': return { ok: false, status: 401, code: 'SESSION_EXPIRED', message: 'Session expired — please log in again' };
      case 'reused': return { ok: false, status: 401, code: 'SESSION_REVOKED', message: 'Refresh token reuse detected' };
      // Required two-step sign-in: the session ended above, so the person signs in again and enrols.
      case 'two-step-setup-required': return { ok: false, status: 403, code: TWO_STEP_SETUP_REQUIRED,
        message: 'The operator of this server now requires two-step sign-in for this account. Sign in again to set it up.' };
    }
  }
  const session = check.session;
  const absolute = session.absoluteExpiresAt ? Date.parse(session.absoluteExpiresAt) : 0;

  // The presented token matched the PREVIOUS hash, inside the grace window.
  if (check.previous) {
    // Within grace: an in-flight request carrying the just-rotated-away cookie. A sibling
    // request already rotated and set the new cookie, so DON'T rotate again — just issue a
    // fresh access token bound to the session.
    const roles = await freshOwnerRoles(storage, session.owner);
    const displayName = await freshOwnerDisplayName(storage, session.owner);
    const token = await issueJWT(
      { sub: session.gaii, owner: session.owner, node: config.nodeId, roles },
      config.accessTtlSeconds,
      session.sessionId,
    );
    return { ok: true, token, expiresIn: config.accessTtlSeconds, rotated: false, displayName };
  }

  // Normal path: presented token == current. Rotate one-time-use and slide the idle window.
  // A same-browser recovery (sameBrowserMayRecover) rotates too, from the token the browser presented:
  // that token is the previous one, with the normal grace for the browser's other tabs that carry it,
  // and the never-used newer token is kept as skippedTokenHash for the rest of the session.
  const roles = await freshOwnerRoles(storage, session.owner);
  const displayName = await freshOwnerDisplayName(storage, session.owner);
  const newRawToken = newRefreshToken(req);
  const newIdle = new Date(absolute ? Math.min(now + config.refreshIdleDays * DAY_MS, absolute) : now + config.refreshIdleDays * DAY_MS).toISOString();
  const rotated = await storage.rotateSessionRefresh(session.sessionId, {
    refreshTokenHash: hashToken(newRawToken),
    prevTokenHash: check.recovery ? presentedHash : session.refreshTokenHash ?? null,
    prevValidUntil: new Date(now + config.refreshGraceMs).toISOString(),
    idleExpiresAt: newIdle,
    expiresAt: newIdle,
    lastUsedAt: new Date(now).toISOString(),
    ...(check.recovery && session.refreshTokenHash ? { skippedTokenHash: session.refreshTokenHash } : {}),
    expectRefreshTokenHash: session.refreshTokenHash ?? null,
  });
  if (!rotated) return ROTATION_LOST;
  if (check.recovery) {
    logger.info('owner-session: a refresh token past its grace window came back from the signed-in browser; the session continues', {
      account: `${session.owner}@${config.nodeId}`, session: session.sessionId.slice(0, 8), ip: req.ip ?? '',
    });
  }
  setRefreshCookie(req, res, config, newRawToken);

  const token = await issueJWT(
    { sub: session.gaii, owner: session.owner, node: config.nodeId, roles },
    config.accessTtlSeconds,
    session.sessionId,
  );
  return { ok: true, token, expiresIn: config.accessTtlSeconds, rotated: true, displayName };
}

/**
 * End the person's own sign-in sessions after their password changed, keeping `keepSessionId`
 * (the session the change was made from) when given. Agent and ecosystem sessions stay: a password
 * is how the person signs in, and an agent is ended from the Agents surface, one at a time, as
 * DELETE /v1/auth/sessions does. Revoking the row also refuses the access JWTs minted for it,
 * because credentialRevoked reads the session row on every request.
 */
export async function endPersonSessionsAfterPasswordChange(storage: Storage, owner: string, keepSessionId?: string): Promise<number> {
  return endPersonSessions(storage, owner, { keep: keepSessionId });
}

/**
 * End the person's own sign-in sessions, the one home of that rule: every session row of the account
 * that is not an agent's or an ecosystem app's (isExternalPrincipal), except `keep`. `liveOnly` leaves
 * out rows already past their expiry, which changes only the count answered (DELETE
 * /v1/auth/sessions/others counts the live ones). Answers how many rows it revoked. Used by the password
 * change and reset (above) and by DELETE /v1/auth/sessions and /others (routes/auth.ts; coherence R15).
 *
 * The push devices of the ended sessions end with them, and with nothing kept every device the person's
 * browsers registered (services/notifications/sign-out-devices.ts): a browser whose sign-in ended must not
 * go on showing the account's notifications. The devices go first, so a stop between the two leaves a
 * session the person can still end; a device that could not be removed never keeps a session open.
 */
export async function endPersonSessions(
  storage: Storage, owner: string, opts: { keep?: string; liveOnly?: boolean } = {},
): Promise<number> {
  const now = Date.now();
  const mine = (await storage.listActiveSessions(owner)).filter(s => !isExternalPrincipal(s.gaii) && s.sessionId !== opts.keep
    && (!opts.liveOnly || new Date(s.expiresAt).getTime() > now));
  try {
    await endDevicesOfSessions(storage, owner, opts.keep ? mine.map(s => s.sessionId) : 'all');
  } catch (err) {
    logger.warn('Push devices were not ended with the sign-ins', { error: String(err) });
  }
  let count = 0;
  for (const s of mine) if (await storage.revokeSession(s.sessionId)) count++;
  return count;
}
