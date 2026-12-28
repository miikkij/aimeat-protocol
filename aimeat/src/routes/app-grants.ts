/**
 * @file app-grants.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Explicit, scoped, user-approved grants that let a user-published app (running on
 *   the isolated app origin, `*.apps.<apex>`) access the granting owner's data with a narrow,
 *   revocable token instead of the ambient session (closes H-2's "apps get the session" half).
 *   An OAuth-like, PKCE-protected code flow mirroring the MCP OAuth flow:
 *     app → GET /v1/app-grants/authorize → (owner approves on aimeat.io) → code → app exchanges
 *     it at POST /v1/app-grants/token for a short scoped access JWT (roles:['app'], the granted
 *     agent scopes, an `app_grant` claim) + a rotating refresh token bound to a persistent
 *     AppGrantRecord. The token resolves to the OWNER's data identity (sub = owner GHII) but,
 *     because role is 'app' (not 'owner'), requireScope still enforces the granted scopes — so
 *     the blast radius is exactly what the user approved, never the full session.
 * @structure
 *   - APP_GRANTABLE_SCOPES — the scope vocabulary an app may request (+ i18n-able descriptions)
 *   - pendingRequests / authCodes: short-lived one-time values in the node's storage (services/ephemeral-claims.ts)
 *   - appGrantsRouter(config, storage): GET /authorize, GET /request/:id, POST /authorize-consent,
 *     POST /token, the silent bridge. The owner's list / narrow / spend-cap / revoke doors are
 *     routes/app-grants-manage.ts.
 * @usage app.use(appGrantsRouter(config, storage));
 * @version-history
 *   2026-12-28 — The consent request of an app of a closed account that an organism's members keep names its file
 *     alone (security review portion 85, C-4).
 *   2026-12-26 — GET /v1/app-grants/request/:requestId/data-answer: the four answers about the app's data
 *     that the consent page shows (services/app/person-answer-read.ts).
 *   2026-12-26 — The silent bridge asks the owner of an app once after they ended its whole grant
 *     (`why: owner_revoked`, services/app/own-app-consent.ts; Jouni, 2026-12-26).
 *   2026-12-26 — The silent bridge answers only a page's own fetch: a picture address in a text another
 *     person wrote no longer changes the reader's grant (security review portions 81 and 82).
 *   2026-12-26 — An app only its owner opens is named by its file alone, with no icon and no description,
 *     in the request's display answer and in what the silent bridge answers before the person is known.
 *   2026-12-25 — A draft's refresh token stays the draft's for everybody, a drafter included, also from the
 *     app's own address (Jouni, 2026-12-25; security review, decisions of portions 53 and 54).
 *   2026-12-24 — An app the operator hid gets no new token except its owner's: the silent bridge, the
 *     consent, the code exchange and the refresh ask services/app/grant-standing.ts (F-aee8b8cc30). A
 *     grant's words are written on the words that were read (F-008447ee23), a code approved before a
 *     revoke or a narrowing gives nothing back (F-174c04d3ba), and a draft's refresh token carries the
 *     draft's mark itself (F-5359fcaa5f) (security review portion 53).
 *   2026-12-22 — The request answers `unpublished`, true for a draft in a frame, on the draft origin and in
 *     the App Catalog's preview, so the consent page says whose code asks (Jouni, 2026-12-22).
 *   2026-12-22 — An app may ask for datapackage:read:<name>, one data package and nothing else; the
 *     vocabulary answers it under `patterns`. An app that moves to it from storage:read asks nobody again.
 *   2026-12-22 — Authorize without `app` takes the app served at the redirect's own address, so a sign-in
 *     works when the silent bridge gave no answer; `bytes=unpublished` on authorize and on the refresh marks
 *     a draft in a frame, as it does on the silent sign-in (security review portion 30).
 *   2026-12-21 — Authorize takes `prompt=key` and the request answers it, so the page opens the sign-in
 *     on the code key field (signIn({ key: true }); services/owner/code-key-lookup.ts).
 *   2026-12-13 — POST /authorize-consent by a session on a personal access token records that token on
 *     the code and the code exchange writes it on the grant (`approvedByPat`), so revoking the token
 *     revokes the grant; a token revoked while either step writes answers 401 and takes back what it
 *     wrote. The person's own sign-in records null (services/owner/pat-approvals.ts; security review M3).
 *   2026-12-08 — A token minted for the app's draft origin (the silent bridge on unpublished code, the
 *     code exchange of a redirect on the draft origin, a refresh from it) carries `app_space: 'draft'`.
 *   2026-12-01 — /authorize takes a redirect on an app's own address (services/app-domains/) and binds it
 *     to the app that address serves, as it binds a per-app subdomain.
 *   2026-11-23 — POST /token with authorization_code answers the owner's display_name, as the silent bridge does; an app's login pill showed the full GHII after a sign-in through the consent window until a reload.
 *   2026-11-20 — /authorize and the silent bridge take `app` named without `.html`, settled before any
 *     check reads it (services/app-record/app-ref.ts).
 *   2026-11-04 — The pending authorize requests and the authorization codes are kept in the node's storage (oneTimeStore 'app-grant-request' and 'app-grant-code'), so a request or code made on one process is used on another; lifetimes and answers are unchanged (codebase analysis 2026-11-03, HA stage 2).
 *   2026-11-02 — The silent bridge answers login_required with reason two_step_setup_required for a session the required two-step policy ends on refresh, and mints no grant from it (secaudit2026nov02d round 13).
 *   2026-11-02 — GET /v1/app-grants/authorize from an app's draft origin reads the draft when the app was never published; it answered 404 APP_NOT_FOUND, so the owner could not sign in to a draft (services/app-origin-target.ts appRecordForAuthorize).
 *   2026-10-31 — GET /v1/app-grants/authorize carries the app's `lang` (en, fi, es) to the consent page (v27 P1).
 *   2026-10-31 — The owner's own portfolio origin gets its memory:read token, on the silent bridge and on refresh, only while the page served now was written by a writer with memory:read or allowed by the owner; otherwise consent_required with reason portfolio_read_waits and the request id, and 403 PORTFOLIO_READ_WAITS on refresh (services/portfolio-read-hold.ts; audit H-9, f-2026aug-h-9).
 *   2026-10-27 — A version another author's app published through its grant (`manifest.publishedByApp`) asks like one another account published: the silent bridge adds `published_by_app`, and `published_by_other` names that app (services/app-published-by-app.ts; secaudit2026oct26).
 *   2026-10-25 — The owner's own app asks the owner for the words the grant lacks when another account published the live version or the owner narrowed the grant by hand: the silent bridge answers consent_required (reason app_updated, `why`, `added`, `published_by`) and the request answers `published_by_other` so the consent page shows the screen (services/app/own-app-consent.ts; secaudit2026oct22, own-app-silent-ignores-publisher-and-owner-narrowing). The portfolio ceiling moved unchanged to services/app-grant-portfolio.ts (line limit).
 *   2026-10-25 — The silent bridge reads the refresh cookie by the node's config (`__Host-aimeat_rt` on https; secaudit2026oct22, refresh-cookie-unprefixed-first-match).
 *   2026-10-25 — A grant given to an earlier holder's app of the author's name counts as absent on the silent bridge, the code exchange and the refresh (services/app-grant-author.ts; secaudit2026oct22).
 *   v1.27.0 — 2026-10-25 — A redirect on the bare app host is the app's own path-form address, or the host's root in web_message mode, else 400 INVALID_REDIRECT_URI (secaudit2026oct22; Jouni, 2026-10-25).
 *   v1.26.0 — 2026-10-13 — An app's allowance from the move to 4.0 (services/app-scope-allowance.ts) counts as declared:
 *     authorize and the silent bridge ask for it, and the refresh's narrowing keeps it.
 *   v1.25.0 — 2026-10-06 — SECURITY: code at an app's draft origin (`<sub>--draft.<appHost>`) is
 *     unpublished on the silent bridge whatever its page sends, so it keeps the grant the owner holds
 *     and asks for anything wider; its authorize request is not origin-bound, so the consent screen
 *     shows even to the owner (secaudit 2026-10 follow-up, A2).
 *   v1.24.1 — 2026-10-05 — The grant redirect check asks appOriginHostFamily (services/app-origin-target.ts)
 *     for the host families, as resolveAppOriginTarget does; a subdomain two labels deep under the app
 *     host is no longer an app address (secaudit 2026-10, C8).
 *   v1.24.0 — 2026-10-05 — The silent bridge reads who is signed in with checkRefreshSession
 *     (owner-session.ts), the refresh's own check: a session that outlived its account, or a
 *     previous token replayed past its grace window, approved apps here (secaudit 2026-10, AUTH-1).
 *   v1.23.0 — 2026-10-05 — `bytes=unpublished` on the silent bridge: a preview's bytes are never the
 *     owner's own app, so they get the consent screen (secaudit 2026-10, WEB-2).
 *   v1.22.0 — 2026-10-04 — The visible consent flow knows a package-installed app is not the owner's
 *     own: authorize records `packageApp`, the request answers `package_app`, and authorize-consent
 *     never marks it own. The consent page had approved such an app for its owner with no screen,
 *     while the silent bridge asked. Authorize also takes `prompt=create` (the OIDC registration
 *     hint) and the request answers it as `prompt`, so the page opens on the create-account form.
 *   v1.21.0 — 2026-10-04 — upsertGrant moved, unchanged, to services/app-grant-upsert.ts so the install
 *     set can write the grants it records through the same code (pure extraction).
 *   v1.20.0 — 2026-10-02 — A grant of memory:delete carries memory:purge (withAppPurge).
 *   v1.19.0 — 2026-10-02 — The silent bridge does not self-approve an app a package installed for the
 *     owner: it asks for consent like any other app (package sale design, T2).
 *   v1.18.0 — 2026-09-26 — The refresh mints for a grant only while an account holds its owner name,
 *     is not deactivated, and is not newer than the grant (auth/credential-age.ts ownerRefuses).
 *   v1.17.1 — 2026-09-26 — The app owner behind a grant target comes from localAccountName
 *     (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local
 *     namesake (secaudit 2026-09, F-1).
 *   v1.17.0 — 2026-09-26 — The App Catalog's preview asks the same way, on every node: `?app=` is
 *     answered wherever a page of the node asks, and the app's own path is a bound redirect on every
 *     node (services/app-frame-redirect.ts). The catalog handed the owner's session to the code it
 *     previewed instead.
 *   v1.16.0 — 2026-09-26 — The isolated frame (audit A7-1). On a node several people share with no
 *     app origin, the page that holds an app in its frame asks the silent bridge by the app's name
 *     (`?app=owner/filename`) instead of by an address the app does not have, and the visible flow
 *     accepts that page's own address as the redirect, bound to the app it names. On such a node
 *     no other address on the node's own origin is accepted as a redirect. That rule and apexOrigin
 *     live in services/app-frame-redirect.ts, which keeps this file under the line ceiling.
 *   v1.15.0 — 2026-09-26 — A word the owner added to a grant by hand (ownerAddedScopes) stays through
 *     every rewrite: the refresh and the silent sign-in that follow the app's declaration down, and a
 *     consent that did not list it. A consent screen that listed it and left it unticked takes it
 *     away. The token answers say the scopes that were written.
 *   v1.14.0 — 2026-09-13 — The silent bridge's invalid_scope answer names the app (`app`, `app_name`)
 *     and the words the node cannot grant (`unknown`, space-separated), and it is given before the
 *     session is read, because one unknown word refuses the sign-in for everybody. It was a bare
 *     `invalid_scope`, which left the SDK nothing to say, so Sign In did nothing and said nothing.
 *     A known word is now checked with hasOwnProperty on both doors, so `constructor` is not
 *     mistaken for one.
 *   v1.13.0 — 2026-09-05 — GET /v1/app-grants, PATCH /:grantId/spend-cap and DELETE /:grantId moved by
 *     pure extraction to routes/app-grants-manage.ts, where the narrowing door joined them; this file
 *     was one route short of 800 lines.
 *   v1.12.0 — 2026-08-23 — A company address (`<slug>.co.<apex>`) is a valid redirect origin, and it
 *     binds to its company's front-page app the way a per-app subdomain binds to its app. The co
 *     host is a SIBLING of the app host rather than a child, so the one endsWith test admitted
 *     neither the origin nor the binding: an app published as a company's front page could not
 *     complete this flow, and the person it served had no way to sign in.
 *   v1.11.0 — 2026-08-17 — Consent rows carry `description_keys`: the ordered locale-key chain the
 *     consent UI already resolves client-side (consent-vocab.js), served so API consumers can
 *     localize the sentence instead of hardcoding the English `description`. Display metadata only,
 *     never part of the gate; the validation vocabulary (the APP_GRANTABLE_SCOPES keys) is untouched.
 *   v1.10.0 — 2026-08-11 — Security audit 1-later-c, step ONE of three: `app:write` joins
 *     APP_GRANTABLE_SCOPES, so an app can ask to publish under its owner's name and the owner can
 *     refuse. Publishing was reachable on an app-grant token and missing from this vocabulary, which
 *     is why no owner had ever been asked. Nothing enforces it yet, and the ordering matters: the
 *     entry's own comment names what has to be true before the publish doors may require it.
 *   v1.9.0 — 2026-08-10 — Security audit H-9: a token minted for a PORTFOLIO origin is capped at the
 *     ceiling the node already publishes for that origin (memory:read). The silent bridge took the
 *     own-app branch and granted whatever the page asked for, and a portfolio page writes that ask
 *     itself. Narrows the escalation; the unconditional own-app branch behind it is untouched.
 *   v1.8.0 — 2026-08-10 — Security audit C-1: the silent bridge now refuses any caller that is not the
 *     apex page. It reads the session cookie and takes the app's identity from `?origin=`, and app
 *     origins are same-site with the apex, so any published app could ask for, and read back, a
 *     scoped token minted for a visiting owner. `Sec-Fetch-Site` separates the apex bridge
 *     (`same-origin`) from an app origin (`same-site`); both header names are script-forbidden.
 *   v1.4.0 — 2026-07-28 — `contract:spend` + a per-app ceiling (PATCH /:grantId/spend-cap). Reading your
 *     data and buying with your money are separate favours, and the useful answer to the second is an
 *     amount rather than a yes. The token now carries the app's own id so the caller can be NAMED.
 *   v1.0.0 — 2026-06-20 — Initial (H-2 app-origin isolation, Phase 3: explicit scoped app grants).
 *   v1.1.0 — 2026-06-20 — Add silent SSO bridge GET /v1/auth/app-grant-silent: when the owner is
 *     logged into the apex, their own app (bound by its per-app subdomain origin) gets a scoped
 *     grant token with no visible login (same-site iframe + postMessage). Others → consent_required.
 *   v1.2.0 — 2026-06-26 — Silent bridge reply includes the owner's display_name so the app login pill
 *     can show a human label instead of the raw GHII (non-sensitive; '' when unset).
 *   v1.3.0 — 2026-07-03 — Silent bridge accepts the portfolio origin family
 *     (`<username>.portfolio.<apex>` → grant target `portfolio:<username>`): the owner
 *     visiting their OWN standalone portfolio auto-gets a scoped token (members data
 *     works); other visitors get consent_required and stay logged out — the visible
 *     authorize flow still resolves app targets only.
 *   v1.4.0 — 2026-07-07 — Add task:read/task:write + workflow:read/workflow:write to
 *     APP_GRANTABLE_SCOPES so a control-plane app (TARGET-006 AGENCY) can orchestrate the owner's
 *     OWN agents/automations with explicit consent. Enforcement stays in the task routes
 *     (owner-match) + requireScope on workflow routes — never cross-owner, never a scope escalation.
 *   v1.5.0 — 2026-07-19 — Own-app parity for the VISIBLE flow (Band Jam scope-upgrade findings):
 *     authorize validates that a per-app-subdomain redirect_uri maps to exactly the requesting app
 *     (else INVALID_REDIRECT_URI — app X can no longer run the flow in app Y's name) and records
 *     originBound; GET /request/:id exposes app_owner + origin_bound so the consent page can
 *     auto-approve the owner's OWN app (silent-bridge policy); the authorization_code token
 *     response carries app + own so the SDK's pill/gear metadata stays correct via this path too.
 *   v1.6.0 — 2026-07-25 — One live grant per (owner, app). The authorization_code exchange upserts
 *     instead of always creating: it used to stack a new row on every silent auto-approval (own app
 *     / already-covered scopes), so grants accumulated — 86 on one account — and since only the
 *     newest row kept a live refresh hash, the stale ones showed in the Access tab as active access
 *     that nothing could use. Both consent paths now resolve the live grant via a direct
 *     getAppGrantByOwnerAndApp lookup, and a partial unique index enforces the invariant in the DB.
 *   v1.7.0 — 2026-07-27 — GET /request/:id also returns app_icon + app_description (from the app
 *     manifest, already loaded in authorize — no extra query). The consent screen showed a stranger
 *     nothing but a name, a raw origin and a wall of scope boxes; the icon/monogram and the app's
 *     own one-liner give them something to decide ON. Display-only, never part of the gate.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { createHash, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { optionalAuth, requireAuth, requireRole } from '../auth/middleware.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { callerOf } from '../middleware/caller.js';
import { answerAtConsent } from '../services/app/person-answer-read.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity, localAccountName } from '../utils/gaii.js';
import { issueJWT } from '../auth/jwt.js';
import { ownerRefuses, recordIssuedAt } from '../auth/credential-age.js';
import { readRefreshCookie, checkRefreshSession } from '../services/owner/session.js';
import { appOriginHostFamily, resolveAppOriginTarget, resolveFrameAppTarget, draftBaseLabel, namedByFileOnly, appRecordForAuthorize, appAtRedirect } from '../services/app-address/origin-target.js';
import { servedDomain } from '../services/app-domains-record/registry.js';
import { PORTFOLIO_GRANT_SCOPES, isPortfolioTarget, capPortfolioScopes } from '../services/app/grant-portfolio.js';
import { portfolioReadHold } from '../services/portfolio/read-hold.js';
import { ownAppConsentNeed } from '../services/app/own-app-consent.js';
import { byAnotherAuthorsApp } from '../services/app/published-by-app.js';
import { accountOf } from '../services/app-members/members.js';
import { apexOrigin, frameRedirect, bareAppHostRedirectOk } from '../services/app/frame-redirect.js';
import { parseAppScopes } from '../services/subdomain/protected-resource.js';
import { beyondGrant, heldOwnerAdded, narrowToDeclared } from '../services/app-record/grant-scopes.js';
import { appAllowanceWords, withAllowance } from '../services/app-record/scope-allowance-store.js';
import { grantWrite, hashGrantToken, isDraftRefreshToken, newRefreshToken, type SavedGrant } from '../services/app/grant-upsert.js';
import { approvalNow, closedToGrantee, type CodeApproval } from '../services/app/grant-standing.js';
import { changeAppGrant } from '../services/scope/list-swap.js';
import { grantGivenToEarlierAuthor, liveAppGrantFor } from '../services/app-access/grant-author.js';
import type { AppGrantRecord } from '../storage/interface.js';
import { logger } from '../utils/logger.js';

import { APP_GRANTABLE_PATTERNS, APP_GRANTABLE_SCOPES, appScopeDescription, isAppGrantable } from '../services/app-record/grant-vocabulary.js';
import { isPackageApp } from '../services/packages/install/package-approvals.js';
import { LOCALES, resolveLocale } from '../i18n.js';
import { oneTimeStore, type ClaimEntry } from '../services/ephemeral-claims.js';
import { resolveOwnerAppRef } from '../services/app-record/app-ref.js';
import { approvingPat, patStillLive, endAppGrantApproval } from '../services/owner/pat-approvals.js';
export { APP_GRANTABLE_SCOPES, PORTFOLIO_GRANT_SCOPES };

/**
 * Ordered locale-key candidates for one scope's consent sentence. The consent UI localizes
 * client-side (public/js/consent-vocab.js applies this exact chain); this is served so an API
 * consumer can localize the same way instead of hardcoding the English `description`. The
 * app-context override tree wins over the shared agent sentence tree; the first key that exists in
 * the locale file is the sentence.
 */
export function scopeDescriptionKeys(scope: string): string[] {
  const [family, perm] = scope.split(':');
  return [
    `appGrant.scopeText.${family}.${perm}`,
    `profile.agents.scopeUi.scopeText.${family}.${perm}`,
  ];
}

/**
 * What the app at this grant target declares TODAY, or null when it says nothing.
 *
 * `<meta name="aimeat-scopes">` is the app's own statement of what it will ask for, and it is the
 * only place the answer lives — the publish path does not copy it onto the app record. Reading it
 * from the stored bytes costs one row and no HTTP.
 *
 * Null, not the empty list, when the app declares nothing: an app with no tag has made no statement,
 * and a caller must be able to tell that apart from "asks for nothing".
 */
async function declaredScopesOf(storage: Storage, target: string): Promise<string[] | null> {
  if (isPortfolioTarget(target)) return null;
  const slash = target.indexOf('/');
  if (slash <= 0 || slash === target.length - 1) return null;
  const owner = target.slice(0, slash);
  const filename = target.slice(slash + 1);
  const bare = localAccountName(owner);
  const app = await storage.getAppByOwnerName(bare, filename).catch(err => {
    logger.warn('app-grants: could not read the app behind a grant target', { target, error: String(err) });
    return null;
  });
  if (!app) return null;
  const data = app.data as Buffer | Uint8Array | string;
  const html = typeof data === 'string' ? data : Buffer.from(data).toString('utf-8');
  const declared = parseAppScopes(html);
  return declared.length ? declared : null;
}

const CODE_TTL_MS = 60_000;        // authorization code: single-use, 60s
const REQUEST_TTL_MS = 10 * 60_000; // pending authorize request awaiting consent: 10 min

interface PendingRequest {
  requestId: string;
  app: string;          // owner/filename
  appName: string;
  appIcon: string;      // manifest icon (emoji or URL); '' → consent page draws a monogram
  appDescription: string; // manifest description — the "what is this" line for a first-time visitor
  ownerOnly?: boolean;  // origin-target.ts namedByFileOnly: the display answer, which asks no session, names the file alone
  appOrigin: string;    // origin of redirect_uri (shown to user, bound into the grant)
  scopes: string[];
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256' | 'plain';
  responseMode: 'query' | 'web_message'; // web_message → consent page postMessages the code to the popup-opener app
  manage: boolean; // true → consent page always shows the management screen (gear); false → may auto-approve an existing grant
  originBound: boolean; // redirect_uri verified to be THE per-app subdomain mapped to this app → own-app auto-approve eligible
  unpublished?: boolean; // not the published version (the frame's page said so, or the draft origin): never bound, the token is a draft's
  packageApp: boolean;  // a package installed this app: somebody else's code under the owner's name, never "own"
  prompt: '' | 'create' | 'key'; // OIDC prompt=create: the create-account form first; 'key': the code key field
  publishedByOther: string; // who published the live version when it is another account than the app's owner, else ''
  expiresAt: number;
}

interface AuthCode extends CodeApproval {
  code: string;
  app: string;
  appName: string;
  appOrigin: string;
  owner: string;        // bare owner name
  gaii: string;         // owner GHII the token resolves to
  scopes: string[];
  shown: string[];      // what the consent screen listed: an owner-added word listed and left unticked goes
  redirectUri: string;
  state: string;
  codeChallenge: string;
  codeChallengeMethod: 'S256' | 'plain';
  own: boolean;         // origin-bound request approved by the app's own owner (parity with the silent bridge's `own`)
  /** The personal access token whose session approved, or null (services/owner/pat-approvals.ts). Absent on a code from before 2026-12-13. */
  viaPat?: string | null;
  unpublished?: boolean; // PendingRequest.unpublished
  expiresAt: number;
}

/** SHA-256 hex (refresh-token storage); one implementation with the grant writer's. */
const hashToken = hashGrantToken;

/** The refusal when the access token an approving session ran on is revoked or expired. */
const PAT_GONE = 'The access token this session runs on is revoked or expired';

/** PKCE verification. S256 (default): base64url(sha256(verifier)) === challenge. plain: verifier ===
 *  challenge (used only by non-secure-context clients without crypto.subtle; real app origins use S256). */
function verifyPkce(codeVerifier: string, codeChallenge: string, method: 'S256' | 'plain' = 'S256'): boolean {
  if (method === 'plain') return codeVerifier === codeChallenge;
  const computed = createHash('sha256').update(codeVerifier).digest('base64url');
  return computed === codeChallenge;
}

export function appGrantsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  const pendingRequests = oneTimeStore<PendingRequest>('app-grant-request');
  const authCodes = oneTimeStore<AuthCode>('app-grant-code');
  /** The value of a stored entry while it is valid (expiresAt after now), else undefined. */
  const live = <T extends { expiresAt: number }>(e: ClaimEntry<T> | null): T | undefined => (e && e.data.expiresAt > Date.now() ? e.data : undefined);

  /**
   * The stored scopes, trimmed to what the app declares now — or null when nothing changes.
   *
   * Only ever removes. An app that gained a permission in its manifest has to go through the consent
   * screen for it, and a refresh is not consent. An app that declares nothing is left as it is. A word
   * the OWNER added by hand (`ownerAdded`) is not the app's to drop: it stays until the owner takes it
   * away (services/app-record/grant-scopes.ts).
   */
  async function narrowToDeclaration(target: string, stored: string[], ownerAdded: string[] = []): Promise<string[] | null> {
    const declared = await declaredScopesOf(storage, target);
    if (!declared) return null;
    const kept = narrowToDeclared(stored, declared, ownerAdded, await appAllowanceWords(storage, target));
    return kept.length === stored.length && kept.every(s => stored.includes(s)) ? null : kept;
  }

  /**
   * redirect_uri must be an absolute http(s) URL on an origin this node serves apps from — never
   * the apex.
   *
   * Two families qualify. `<sub>.apps.<apex>` is an app's own address. `<slug>.co.<apex>` is a
   * company's, and it is a SIBLING of the app host rather than a child (deriveCoHost rewrites the
   * leading label), so the endsWith test below had to be written for it separately — until
   * 2026-08-23 an app served as a company's front page could not complete this flow at all. Bare
   * `co.<apex>` is excluded: it names no company and redirects to the profile.
   */
  function validRedirect(uri: string): { ok: true; origin: string } | { ok: false } {
    let u: URL;
    try { u = new URL(uri); } catch { return { ok: false }; }
    if (u.protocol !== 'https:' && u.protocol !== 'http:') return { ok: false };
    const host = u.hostname.toLowerCase();
    const appHost = (config.appHost || '').toLowerCase();
    // The host families are services/app-address/origin-target.ts appOriginHostFamily, the test
    // resolveAppOriginTarget asks too (secaudit 2026-10, C8). A per-app subdomain, or the app host
    // itself, which serves apps by path — never the apex SPA origin.
    const family = appOriginHostFamily(config, host);
    const onApps = !!appHost && (host === appHost || family?.family === 'app');
    // A company address. Bare `co.<apex>` names no company, so it is not one.
    const onCo = family?.family === 'co';
    // No app origin provisioned (dev): allow localhost so the flow stays testable. Gated on the
    // app host being absent, exactly as before — a node that HAS one must not accept loopback.
    const onDevLoopback = !appHost && (host === 'localhost' || host === '127.0.0.1');
    if (!onApps && !onCo && !onDevLoopback) return { ok: false };
    return { ok: true, origin: u.origin };
  }

  // Which redirect is the node itself, and which is the page that holds an app in a frame:
  // services/app/frame-redirect.ts (frameRedirect), moved out unchanged at the line ceiling.

  // ── GET /v1/app-grants/scopes ── the grantable scope vocabulary, machine-readable + public.
  // Apps and agentic coders check this BEFORE declaring <meta name="aimeat-scopes">: requesting
  // ANY name outside the vocabulary fails the whole authorize with INVALID_SCOPE, and guessing
  // names by analogy (storage:delete) is the #1 way that happens (AEB-2 finding). File deletion
  // is intentionally covered by storage:write — overwriting is equally destructive, so the
  // consent line "save and update your files" already covers it; there is no storage:delete.
  router.get('/v1/app-grants/scopes', (_req: Request, res: Response) => {
    const DEFAULT_SCOPES = ['memory:read', 'memory:write', 'storage:read', 'storage:write'];
    res.json(success(config.nodeId, {
      scopes: Object.entries(APP_GRANTABLE_SCOPES).map(([scope, description]) => ({
        scope, description, description_keys: scopeDescriptionKeys(scope), default: DEFAULT_SCOPES.includes(scope),
      })),
      patterns: APP_GRANTABLE_PATTERNS.map(p => ({ ...p, description_keys: scopeDescriptionKeys(p.example) })),
      declare_with: '<meta name="aimeat-scopes" content="memory:read memory:write storage:read storage:write memory:delete ai:use">',
      notes: [
        'Apps that declare nothing get exactly the scopes marked default: true.',
        'Requesting any scope outside this vocabulary fails the whole authorize with INVALID_SCOPE — check this list first.',
        'File deletion is covered by storage:write; there is no storage:delete scope.',
        'memory:delete is NOT in the default set — declare it when the app deletes memory keys.',
        'An app that only shows data packages asks for datapackage:read:<name>, one word per package, and not storage:read, which opens every file of the person.',
      ],
    }));
  });

  // ── GET /v1/app-grants/authorize ── app sends the owner's browser here to start the grant.
  router.get('/v1/app-grants/authorize', async (req: Request, res: Response) => {
    // `alice/shop` names `alice/shop.html` (services/app-record/app-ref.ts). Settled first, so the redirect
    // binding, the subdomain check and the grant all read this one value.
    // Without `app` it is the app this node serves at the redirect's own address: the SDK leaves the name
    // out when the silent bridge gave no answer to take it from. The binding below holds either way.
    const redirectUri = String(req.query.redirect_uri ?? '').trim();
    const app = await resolveOwnerAppRef(storage, String(req.query.app ?? '').trim() || await appAtRedirect(config, storage, redirectUri));
    const responseType = String(req.query.response_type ?? 'code');
    const state = String(req.query.state ?? '');
    const codeChallenge = String(req.query.code_challenge ?? '');
    const method = String(req.query.code_challenge_method ?? '');
    const scopeStr = String(req.query.scope ?? '');
    const requested = scopeStr.split(/[\s,]+/).map(s => s.trim()).filter(Boolean);

    if (responseType !== 'code') {
      return res.status(400).json(error(config.nodeId, 'UNSUPPORTED_RESPONSE_TYPE', 'response_type must be "code"'));
    }
    if ((method !== 'S256' && method !== 'plain') || !codeChallenge) {
      return res.status(400).json(error(config.nodeId, 'PKCE_REQUIRED', 'code_challenge with code_challenge_method S256 (or plain on non-secure-context clients) is required'));
    }
    let rd = validRedirect(redirectUri);
    // The app's own path on the node is a redirect bound to exactly this app, on every node. A node that
    // runs apps in the isolated frame takes no other address of its own (services/app/frame-redirect.ts).
    const frame = await frameRedirect(config, storage, redirectUri, app);
    if (frame.onNode) rd = frame.bound ? { ok: true, origin: frame.origin } : { ok: false };
    if (!rd.ok) {
      return res.status(400).json(error(config.nodeId, 'INVALID_REDIRECT_URI', 'redirect_uri must be an absolute http(s) URL on the app origin'));
    }
    if (requested.length === 0) {
      return res.status(400).json(error(config.nodeId, 'INVALID_SCOPE', 'At least one scope is required'));
    }
    const invalid = requested.filter(s => !isAppGrantable(s));
    if (invalid.length) {
      return res.status(400).json(error(config.nodeId, 'INVALID_SCOPE', `Not grantable: ${invalid.join(', ')}. The vocabulary is served at GET /v1/app-grants/scopes (note: file deletion is covered by storage:write).`));
    }

    const slash = app.indexOf('/');
    if (slash <= 0 || slash === app.length - 1) {
      return res.status(400).json(error(config.nodeId, 'INVALID_APP', 'app must be "owner/filename"'));
    }
    // A never-published app's draft signs in from its draft origin (services/app-address/origin-target.ts).
    const appRecord = await appRecordForAuthorize(config, storage, app, redirectUri);
    if (!appRecord) {
      return res.status(404).json(error(config.nodeId, 'APP_NOT_FOUND', `No published app "${app}"`));
    }

    // Origin binding: when redirect_uri lives on a PER-APP subdomain, that subdomain must map to
    // exactly this app — otherwise app X could run the flow in app Y's name and harvest a code on
    // its own origin. A bound request is what makes own-app auto-approve safe on the consent page
    // (parity with the silent bridge, which binds by origin the same way). Path-form apps share the
    // bare app host → cannot be bound → they keep the manual consent screen.
    // The frame page of exactly this app is bound to it the way a per-app subdomain is: the node
    // serves that page for this app alone, and the page names only the app it was served for.
    let originBound = frame.bound;
    // Code that is not the app's published version: the page that holds it in a frame says so, and a
    // redirect on the app's draft origin shows it. The consent page tells the person.
    let unpublished = req.query.bytes === 'unpublished';
    const appHostL = (config.appHost || '').toLowerCase();
    const coHostL = (config.coOriginEnabled ? (config.coHost || '') : '').toLowerCase();
    const rdHost = new URL(redirectUri).hostname.toLowerCase();
    const responseMode = String(req.query.response_mode ?? 'query') === 'web_message' ? 'web_message' : 'query';
    // The bare app host: the app's own path-form address, or its root in web_message mode (services/app/frame-redirect.ts).
    if (appHostL && rdHost === appHostL && !bareAppHostRedirectOk(redirectUri, app, responseMode)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_REDIRECT_URI', 'redirect_uri on the shared app host must be this app\'s own address, /<owner>/<filename>'));
    } else if (servedDomain(rdHost)) {
      // An app's own address (services/app-domains/) binds like its address on the app host: the
      // address serves exactly one app, and that app must be the one asking.
      const own = servedDomain(rdHost);
      if (!own || `${own.owner}/${own.filename}` !== app) {
        return res.status(400).json(error(config.nodeId, 'INVALID_REDIRECT_URI', 'redirect_uri address is not bound to this app'));
      }
      originBound = true;
    } else if (appHostL && rdHost !== appHostL && rdHost.endsWith('.' + appHostL)) {
      const label = rdHost.slice(0, -(appHostL.length + 1));
      // The app's draft origin belongs to the app, but its code is unpublished: the consent screen is
      // shown even to the app's owner, because the request is not bound (secaudit 2026-10 follow-up, A2).
      const draftOf = draftBaseLabel(label);
      const sub = draftOf ?? label;
      const site = sub && !sub.includes('.') ? await storage.getSubdomainSite(sub) : null;
      if (!site || !site.enabled || site.kind !== 'app' || site.target !== app) {
        return res.status(400).json(error(config.nodeId, 'INVALID_REDIRECT_URI', 'redirect_uri subdomain is not bound to this app'));
      }
      originBound = draftOf === null;
      if (draftOf !== null) unpublished = true;
    } else if (coHostL && rdHost !== coHostL && rdHost.endsWith('.' + coHostL)) {
      // A company address binds the same way, and it has to: without this an app could name a
      // company's origin as its redirect and harvest a code there in that company's name. The
      // company's front page IS the app or the request is refused — resolveAppOriginTarget answers
      // which app runs at this address, so the binding rule is written once and both doors ask it.
      const resolved = await resolveAppOriginTarget(config, storage, new URL(redirectUri).origin);
      if (!resolved.ok || resolved.family !== 'app' || resolved.target !== app) {
        return res.status(400).json(error(config.nodeId, 'INVALID_REDIRECT_URI', 'redirect_uri company address is not bound to this app'));
      }
      originBound = true;
    }
    // The page that holds the app in a frame says the code in it is not the published version (a draft), as
    // it says on the silent sign-in: the person always sees the screen, and the token works on the draft side.
    if (unpublished) originBound = false;

    const manage =String(req.query.manage ?? '') === '1';
    // An app a package installed is not the owner's own, whoever it is registered under: the consent
    // page and authorize-consent read this, as the silent bridge does (package-approvals.ts).
    const packageApp = await isPackageApp(storage, app.slice(0, slash), app);
    const requestId = `agreq-${randomBytes(18).toString('hex')}`;
    await pendingRequests.put(requestId, {
      requestId, app, appName: appRecord.manifest?.name || app.slice(slash + 1),
      appIcon: appRecord.manifest?.icon || '', appDescription: appRecord.manifest?.description || '',
      ...(namedByFileOnly(appRecord) ? { ownerOnly: true } : {}),
      appOrigin: rd.origin, scopes: withAllowance(requested, await appAllowanceWords(storage, app)), redirectUri, state, codeChallenge,
      codeChallengeMethod: method === 'plain' ? 'plain' : 'S256', responseMode, manage, originBound, unpublished,
      packageApp, prompt: String(req.query.prompt ?? '') === 'create' ? 'create' : String(req.query.prompt ?? '') === 'key' ? 'key' : '',
      // Another account published the live version: the consent page asks the owner for new words (services/app/own-app-consent.ts).
      // A version another author's app published through its grant names that app (services/app/published-by-app.ts).
      publishedByOther: typeof appRecord.manifest?.publishedBy === 'string' && accountOf(appRecord.manifest.publishedBy) !== accountOf(app.slice(0, slash))
        ? appRecord.manifest.publishedBy
        : byAnotherAuthorsApp(appRecord.manifest?.publishedByApp, app.slice(0, slash)) ? appRecord.manifest.publishedByApp : '',
      expiresAt: Date.now() + REQUEST_TTL_MS,
    }, Date.now() + REQUEST_TTL_MS);

    // Send the owner to the trusted apex consent page (SPA route) to review + approve. The app's
    // language rides along, so the page, its sign-in dialog and the mailed link are in it (v27 P1).
    const lang = typeof req.query.lang === 'string' && (LOCALES as readonly string[]).includes(req.query.lang) ? `&lang=${req.query.lang}` : '';
    res.redirect(302, `${config.baseUrl}/v1/app-grant?req=${encodeURIComponent(requestId)}${lang}`);
  });

  // ── GET /v1/app-grants/request/:requestId ── consent UI fetches what's being requested (display).
  router.get('/v1/app-grants/request/:requestId', async (req: Request, res: Response) => {
    const pending = live(await pendingRequests.get(req.params.requestId as string));
    if (!pending) {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Authorization request not found or expired'));
    }
    res.json(success(config.nodeId, {
      request_id: pending.requestId,
      app: pending.app,
      app_name: pending.ownerOnly ? pending.app.slice(pending.app.indexOf('/') + 1) : pending.appName,
      // Identity + context for the consent screen: a stranger deciding on an app they have never
      // seen needs to know WHAT it is, not only which scopes it asks for. Both are display-only.
      app_icon: pending.ownerOnly ? '' : pending.appIcon,
      app_description: pending.ownerOnly ? '' : pending.appDescription,
      app_origin: pending.appOrigin,
      response_mode: pending.responseMode,
      manage: pending.manage, // true → always show the management screen; false → may auto-approve an existing grant
      state: pending.state, // echoed back by the consent page in the web_message revoke postMessage
      // app_owner + origin_bound let the consent page recognise the owner's OWN app (auto-approve,
      // same policy as the silent bridge) — but ONLY when the redirect origin is bound to this app.
      app_owner: pending.app.includes('/') ? pending.app.slice(0, pending.app.indexOf('/')) : null,
      origin_bound: pending.originBound,
      // A package installed the app: the consent page shows the screen even to the app's owner.
      package_app: pending.packageApp,
      published_by_other: pending.publishedByOther || null,
      // A draft, or other code that is not the published version: the page says so (Jouni, 2026-12-22).
      unpublished: pending.unpublished === true,
      // 'create' when the app asked for the create-account form (signIn({ register: true })), 'key' for
      // the code key field (signIn({ key: true })).
      prompt: pending.prompt || null,
      scopes: pending.scopes.map(s => ({ scope: s, description: appScopeDescription(s), description_keys: scopeDescriptionKeys(s) })),
    }));
  });

  // ── GET /v1/app-grants/request/:requestId/data-answer ── where the asking app's data goes, who sees it,
  // what leaves and what happens when the permission ends. A signed-in person gets it for the app they are
  // asked about; without a sign-in it is given only for an app whose data map anyone may read, else null.
  router.get('/v1/app-grants/request/:requestId/data-answer', optionalAuth(), async (req: Request, res: Response) => {
    const pending = live(await pendingRequests.get(req.params.requestId as string));
    if (!pending) {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Authorization request not found or expired'));
    }
    const caller = req.auth && !isAnonymousPrincipal(req.auth) ? callerOf(req, config.nodeId, storage) : null;
    const lang = resolveLocale(typeof req.query.lang === 'string' ? req.query.lang : undefined, req.headers.cookie, req.headers['accept-language']);
    return res.json(success(config.nodeId, {
      app: pending.app,
      person_answer: await answerAtConsent(storage, config, pending,
        caller?.isPerson && !caller.visitor ? { owner: caller.owner, auth: caller.auth } : null, lang),
    }));
  });

  // ── POST /v1/app-grants/authorize-consent ── owner approves on aimeat.io (authenticated SPA).
  router.post('/v1/app-grants/authorize-consent', requireAuth(), requireRole('owner'), async (req: Request, res: Response) => {
    const requestId = String(req.body?.request_id ?? '');
    // Taken whatever follows: a request is decided once.
    const pending = live(await pendingRequests.take(requestId));
    if (!pending) {
      return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Authorization request not found or expired'));
    }

    // Optional "Advanced" scope subset: the user may approve FEWER scopes than requested, never more.
    const requestedSubset: unknown = req.body?.scopes;
    let grantedScopes = pending.scopes;
    if (Array.isArray(requestedSubset)) {
      const subset = requestedSubset.filter((s): s is string => typeof s === 'string' && pending.scopes.includes(s));
      if (subset.length) grantedScopes = subset;
    }

    const gaii = resolveIdentity(req.auth!, config.nodeId); // owner GHII (alice@node)
    const owner = req.auth!.owner;
    // Own only when the approving owner IS the app's owner AND the request is origin-bound — an
    // unbound request (path-form app, dev localhost) never earns the own flag even for the owner.
    const appOwner = pending.app.includes('/') ? pending.app.slice(0, pending.app.indexOf('/')) : '';
    const own = pending.originBound && !!appOwner && owner === appOwner && !pending.packageApp;
    // A session on a personal access token approves as the owner and stays able to; the code carries
    // the token, the grant records it, and revoking the token revokes the grant (services/owner/pat-approvals.ts).
    const viaPat = await approvingPat(storage, req.auth);
    if (viaPat === false) {
      return res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
    }
    // An app the operator hid is answered as an app that does not exist, except to its owner.
    if (await closedToGrantee(storage, pending.app, owner)) {
      return res.status(404).json(error(config.nodeId, 'APP_NOT_FOUND', `No published app "${pending.app}"`));
    }
    const code = `agc-${randomBytes(24).toString('hex')}`;
    const approvedAt = Date.now();
    const standsOn = (await liveAppGrantFor(storage, owner, pending.app))?.grantId ?? null;
    await authCodes.put(code, {
      approvedAt, standsOn, code, app: pending.app, appName: pending.appName, appOrigin: pending.appOrigin,
      owner, gaii, scopes: grantedScopes, shown: pending.scopes, redirectUri: pending.redirectUri,
      state: pending.state, codeChallenge: pending.codeChallenge, codeChallengeMethod: pending.codeChallengeMethod,
      own, viaPat, unpublished: pending.unpublished, expiresAt: Date.now() + CODE_TTL_MS,
    }, Date.now() + CODE_TTL_MS);
    // The token revoked while the code was written: the code is taken back, and the exchange reads the
    // token again before it answers.
    if (viaPat && !await patStillLive(storage, viaPat)) {
      await authCodes.take(code);
      return res.status(401).json(error(config.nodeId, 'UNAUTHORIZED', PAT_GONE));
    }

    const url = new URL(pending.redirectUri);
    url.searchParams.set('code', code);
    if (pending.state) url.searchParams.set('state', pending.state);
    res.json(success(config.nodeId, { redirect_url: url.toString() }));
  });

  // Both consent paths (silent SSO bridge, authorization_code exchange) write the owner's SINGLE live
  // grant for an app with grantWrite (services/app/grant-upsert.ts), so neither can stack duplicates.

  /** Mint a scoped access JWT for a grant: sub = owner GHII, role 'app', granted scopes only. */
  async function issueAccessToken(grant: { gaii: string; owner: string; scopes: string[]; grantId: string; app?: string; draft?: boolean }): Promise<{ token: string; expiresIn: number }> {
    const token = await issueJWT(
      // `sub` stays the OWNER's GHII: a hosted app reads and writes the owner's namespace, and moving
      // that would move every existing app's data. `app` names the app beside it, so the caller can be
      // identified where the question is who acted rather than whose space it acted in. `app_space`
      // marks a token of the app's unpublished code: its app space work is on the draft side.
      { sub: grant.gaii, owner: grant.owner, node: config.nodeId, roles: ['app'], scopes: grant.scopes, app_grant: grant.grantId, app: grant.app, ...(grant.draft ? { app_space: 'draft' as const } : {}) },
      config.accessTtlSeconds,
    );
    return { token, expiresIn: config.accessTtlSeconds };
  }

  /**
   * Which side of this app an address is: its draft origin, its own live origin, or neither. The code
   * exchange asks it of the redirect address, the refresh of the request's Origin. A forged Origin gains
   * nothing: the draft side still admits only the app's builders (services/app-space/access.ts), and a
   * refresh token issued to the draft carries the draft's mark itself (services/app/grant-upsert.ts).
   */
  async function sideOfAddress(address: string, app: string): Promise<'draft' | 'live' | null> {
    if (!URL.canParse(address)) return null;
    const r = await resolveAppOriginTarget(config, storage, new URL(address).origin);
    return r.ok && r.target === app ? (r.unpublished === true ? 'draft' : 'live') : null;
  }

  // ── GET /v1/auth/app-grant-silent ── seamless SSO bridge (no visible login). Mounted under
  // /v1/auth so the host-only refresh cookie reaches it. Called credentialed + same-origin by the
  // apex bridge page (app-silent.html) that an app embeds in a hidden iframe. Security model:
  //   • The app is identified ONLY by its per-app subdomain (origin → subdomain → mapped app), so a
  //     token is bound to exactly one app origin — apps cannot impersonate each other. Per-app
  //     subdomain REQUIRED (path-form apps share one origin → not eligible for silent SSO).
  //   • Auto-approve ONLY the owner's OWN app, or an app the owner already granted (remembered).
  //     Anyone else → consent_required (the visible code flow).
  //   • Issues the same scoped, revocable grant token as the code flow — NEVER the session.
  router.get('/v1/auth/app-grant-silent', async (req: Request, res: Response) => {
    res.setHeader('Cache-Control', 'no-store');
    const reply = (data: Record<string, unknown>) => res.json(success(config.nodeId, data));

    // SECURITY (C-1): this endpoint turns the session COOKIE into a scoped token, and it takes the
    // app's identity from `?origin=` — a value the caller writes. Only the apex bridge page may call
    // it. App origins are `<sub>.apps.<apex>`, i.e. the SAME SITE as the apex, so `SameSite=Strict`
    // does not fence them: without this check any published app could fetch the bridge endpoint
    // credentialed, name an app the visiting owner owns, and read back a token for that owner.
    // `Sec-Fetch-Site` distinguishes exactly the two cases — the apex bridge sends `same-origin`,
    // an app origin sends `same-site`. Both header names are forbidden to scripts, so a browser
    // caller cannot forge them; a non-browser caller sends neither and carries no cookie to steal,
    // so absence stays allowed (curl, the E2E suites, an agent's HTTP client).
    const fetchSite = String(req.headers['sec-fetch-site'] ?? '').toLowerCase();
    if (fetchSite && fetchSite !== 'same-origin') return reply({ ok: false, error: 'bad_caller' });
    // The route writes the grant, and a page of this origin draws pictures whose address another person
    // wrote (a document, a message). The bridge pages call it with fetch, which a browser marks `empty`;
    // a picture, a frame or a navigation carries its own word and gets no answer.
    const fetchDest = String(req.headers['sec-fetch-dest'] ?? '').toLowerCase();
    if (fetchDest && fetchDest !== 'empty') return reply({ ok: false, error: 'bad_caller' });
    const callerOrigin = String(req.headers.origin ?? '').toLowerCase();
    if (callerOrigin && callerOrigin !== apexOrigin(config)) return reply({ ok: false, error: 'bad_caller' });

    // Origin → grant target, resolved by the one function that knows the binding
    // (services/app-address/origin-target.ts). The origin is a value the CALLER writes; nothing downstream
    // trusts it beyond what this node actually publishes at that hostname.
    //
    // `app` instead of `origin` is a page of the node holding app code in an opaque-origin frame (audit
    // A7-1): the isolated frame's page, or the App Catalog's preview. The frame has no address of its
    // own, so the page names the app. The caller check above is what makes that safe: only a page of
    // the node's own origin gets here, and what runs on that origin is the node's pages or, on a node
    // one person uses, that person's own apps, which hold that person's session already.
    const frameApp = typeof req.query.app === 'string' ? await resolveOwnerAppRef(storage, req.query.app.trim()) : '';
    const resolvedOrigin = frameApp
      ? await resolveFrameAppTarget(config, storage, frameApp)
      : await resolveAppOriginTarget(config, storage, String(req.query.origin ?? ''));
    if (!resolvedOrigin.ok) return reply({ ok: false, error: resolvedOrigin.error });
    const grantTarget = resolvedOrigin.target;   // "owner/file.html" or "portfolio:<username>"
    const grantName = resolvedOrigin.name;       // human label for consent surfaces
    const grantOwner = resolvedOrigin.owner;     // bare owner whose own visit auto-approves
    // What an answer names the app by before the person is known.
    const shownName = resolvedOrigin.ownerOnly ? grantTarget.slice(grantTarget.indexOf('/') + 1) : grantName;
    // The origin as the resolver accepted it, for the grant row's display/redirect field. An app in the
    // isolated frame runs at the node's own address, so that is what its row shows.
    // A draft origin's grant is the app's grant, so the row keeps naming the app's own origin.
    const grantOrigin = frameApp
      ? apexOrigin(config)
      : resolvedOrigin.appOrigin ?? `https://${new URL(String(req.query.origin ?? '')).hostname.toLowerCase()}`;

    // A word outside the vocabulary refuses the whole list, whoever is signed in, so it is answered
    // before the session is read. The answer names the app and the words: it used to be a bare
    // `invalid_scope`, and the SDK, having no app to name and no popup that could succeed, did
    // nothing, so Sign In did nothing and said nothing (appdev pitfall
    // declare-aimeat-scopes-or-get-the-silent-four). The caller is the apex bridge page (checked
    // above), `app` is what this node publishes at that origin, and `unknown` is the caller's own
    // words handed back, so nothing here is new to the page that asked.
    const asked = String(req.query.scope ?? '').split(/[\s,]+/).map(s => s.trim()).filter(Boolean);
    const unknownScopes = [...new Set(asked.filter(s => !isAppGrantable(s)))];
    if (unknownScopes.length) {
      return reply({ ok: false, error: 'invalid_scope', app: grantTarget, app_name: shownName, unknown: unknownScopes.join(' ') });
    }

    // Who is logged in on the apex (refresh cookie → session). Read-only; no rotation. The same check
    // the refresh makes (checkRefreshSession: the account's age, a reused token and the required two-step policy).
    const raw = readRefreshCookie(req, config);
    const check = raw ? await checkRefreshSession(storage, hashToken(raw), Date.now(), config) : null;
    // Include the resolved app so the SDK can open the consent popup (which prompts apex login) even
    // when no one is logged in — the user logs in there, then approves, in one flow.
    if (!check?.ok) return reply({ ok: false, error: 'login_required', ...(check?.reason === 'two-step-setup-required' ? { reason: 'two_step_setup_required' } : {}), app: grantTarget, app_name: shownName });
    const owner = check.session.owner;
    // An app the operator hid signs in nobody but its owner: the answer its address and the frame give
    // (resolveFrameAppTarget), asked here because only now is the person known (F-aee8b8cc30).
    if (await closedToGrantee(storage, grantTarget, owner)) return reply({ ok: false, error: 'unknown_app' });

    // AUDIT H-9: a portfolio target gets the published ceiling and nothing more, before any branch
    // below decides whether to approve it — including the own-app branch, which asks the page what
    // it wants and believes the answer. See capPortfolioScopes for what this does and does not fix.
    const requested = isPortfolioTarget(grantTarget) ? capPortfolioScopes(asked) : asked;
    // AUDIT H-9: the owner's own page reads their memory only when the page served now was written by a
    // writer with memory:read or allowed by the owner (services/portfolio/read-hold.ts); else it waits.
    const readHeld = isPortfolioTarget(grantTarget) && owner === grantOwner ? await portfolioReadHold({ storage, config }, owner) : null;
    if (readHeld) return reply({ ok: false, error: 'consent_required', reason: 'portfolio_read_waits', app: grantTarget, app_name: grantName, request_id: readHeld.request_id });

    // Policy: a live grant is answered from what the app asks for TODAY, not from what it asked for
    // the day the grant was made.
    //
    // A grant used to be a snapshot: the scopes were written at the handshake, and every later
    // `grant_type=refresh_token` minted from that stored list without ever re-reading the app. So an
    // app could narrow its `<meta name="aimeat-scopes">` and keep the wider grant indefinitely.
    // Measured on aimeat.io on 2026-08-18: of 108 live grants, 2 matched the app's current
    // declaration and 106 carried permissions the app no longer asks for.
    //
    // Two directions, two answers:
    //   NARROWING  — the app asks for less than the grant holds. Applied silently. Nobody needs to be
    //                asked for permission to take a permission away, and asking would train people to
    //                click through the screen that matters.
    //   WIDENING   — the app asks for something the grant does not carry. The consent screen, with
    //                `reason: 'app_updated'` so the SDK can say WHY it is asking again: the app was
    //                updated and the new permissions have not been approved by this person yet.
    // The owner's OWN app keeps approving itself in both directions. Publishing the app IS the
    // author's decision about their own account, and a screen on every scope edit would land on the
    // one person who wrote the line that triggered it. Their drift is closed by the narrowing above
    // and by the same narrowing on refresh, without a prompt anywhere.
    // An app a package installed is somebody else's code under the owner's name: consent, not self-approval (package-approvals.ts).
    // So is code that is not the app's published version (`bytes=unpublished`: a draft, a checkpoint,
    // an AI proposal in a preview): a builder or a fork's author may have written it, and the owner
    // has not published it. It keeps the grant the owner holds and asks for consent beyond it
    // (secaudit 2026-10, WEB-2). Only a page of the node's own origin reaches this line (the caller
    // check above), and the frame's code cannot remove the flag the page adds.
    // The app's draft origin is unpublished code too, decided by the address it runs at rather than
    // by a flag its page adds (secaudit 2026-10 follow-up, A2).
    const unpublishedBytes = req.query.bytes === 'unpublished' || resolvedOrigin.unpublished === true;
    const isOwnApp = owner === grantOwner && !unpublishedBytes && !(await isPackageApp(storage, owner, grantTarget));
    const fallback =['memory:read', 'memory:write', 'storage:read', 'storage:write'];
    const allowance = await appAllowanceWords(storage, grantTarget);
    const ownerGhii = `${owner}@${config.nodeId}`;
    // Decided on the live grant (not one an earlier author's app got) and written on the words it was
    // decided from: when the owner narrows or revokes the grant meanwhile, the whole question is asked
    // again from what is stored then (services/scope/list-swap.ts, F-008447ee23).
    const decided = await changeAppGrant<{ ask: Record<string, unknown> } | { minted: SavedGrant }>(storage, () => liveAppGrantFor(storage, owner, grantTarget), async (existing) => {
      const wanted = withAllowance(requested.length ? requested : (existing?.scopes ?? fallback), allowance);
      const added = existing ? beyondGrant(existing.scopes, wanted) : [];
      const ask = (more: Record<string, unknown>) => ({ stop: { ask: { ok: false, error: 'consent_required', app: grantTarget, app_name: grantName, scope: wanted.join(' '), ...more } } });
      // The owner's own app asks the owner after all for words the grant lacks when another account
      // published the live version or the owner narrowed the grant by hand (services/app/own-app-consent.ts).
      const ownNeed = isOwnApp ? await ownAppConsentNeed(storage, owner, grantTarget, existing, wanted) : null;
      if (ownNeed) {
        // An ended grant carries no `reason`, as another person's app without a grant: the app then reads
        // as signed out, and not as an updated app that asks for more.
        return ask({ ...(ownNeed.reason === 'owner_revoked' ? {} : { reason: 'app_updated' }), why: ownNeed.reason, added: ownNeed.added.join(' '),
          ...(ownNeed.publisher ? { published_by: ownNeed.publisher } : {}), ...(ownNeed.publisherApp ? { published_by_app: ownNeed.publisherApp } : {}) });
      }
      if (!isOwnApp && !existing) return ask({});
      // Surface what the app is + what it's asking for, so the SDK can launch the visible consent
      // popup (the authorize flow) without a second round-trip to discover the app identity.
      // NOTE: the visible authorize flow resolves app targets only (owner/file) — a portfolio
      // visitor lands here and stays logged out (safe placeholder); the apex viewer covers them.
      if (!isOwnApp && added.length) return ask({ reason: 'app_updated', added: added.join(' ') });
      // Mint: the owner's own app, or the same set or a narrower one, where the app is taken at its word
      // and the grant shrinks to match. Reuse this owner's live grant for the app, else create one (one
      // live grant per app). A word the owner added by hand stays, whatever the app declares.
      const { answer, ...write } = grantWrite({ app: grantTarget, appName: grantName, appOrigin: grantOrigin, owner, gaii: ownerGhii, scopes: wanted, draft: unpublishedBytes }, existing);
      return { ...write, answer: { minted: answer } };
    });

    if ('ask' in decided) return reply(decided.ask);
    const { grantId, rawRefresh, scopes } = decided.minted;
    const { token, expiresIn } = await issueAccessToken({ gaii: ownerGhii, owner, scopes, grantId, app: grantTarget, draft: unpublishedBytes });
    // The owner's display name (if set) so the app's login pill can show a human label instead of the
    // raw GHII. Non-sensitive (it's the public profile name); falls back to '' → the SDK shows the GHII.
    const ghiiRec = await storage.getGHII(ownerGhii);
    // Include `app` (owner/filename) + `own` so the SDK can offer in-app grant management (the gear on
    // the login pill re-opens the consent screen for exactly this app).
    reply({ ok: true, access_token: token, refresh_token: rawRefresh, expires_in: expiresIn, scope: scopes.join(' '), grant_id: grantId, app: grantTarget, own: isOwnApp, display_name: ghiiRec?.displayName ?? '' });
  });

  // ── POST /v1/app-grants/token ── the app (cross-origin, CORS *) exchanges code / refreshes.
  router.post('/v1/app-grants/token', async (req: Request, res: Response) => {
    const grantType = String(req.body?.grant_type ?? '');

    if (grantType === 'authorization_code') {
      const code = String(req.body?.code ?? '');
      const verifier = String(req.body?.code_verifier ?? '');
      const redirectUri = String(req.body?.redirect_uri ?? '');
      const ac = live(await authCodes.take(code)); // single-use: taken whatever follows
      if (!ac) return res.status(400).json(error(config.nodeId, 'INVALID_GRANT', 'Invalid or expired authorization code'));
      if (ac.redirectUri !== redirectUri) {
        return res.status(400).json(error(config.nodeId, 'INVALID_GRANT', 'redirect_uri mismatch'));
      }
      if (!verifier || !verifyPkce(verifier, ac.codeChallenge, ac.codeChallengeMethod)) {
        return res.status(400).json(error(config.nodeId, 'INVALID_GRANT', 'PKCE verification failed'));
      }

      // Upsert, never blind insert. The consent page auto-approves an owner's OWN app and any app
      // whose live grant already covers the requested scopes, both with no visible prompt — so an
      // unconditional create stacked a fresh row on every app load that missed the silent bridge
      // (no apex session yet, a scope upgrade, or a path-form app with no per-app subdomain). One
      // account reached 86 grants that way, and because only the newest row keeps a live refresh
      // hash, the leftovers stayed revoked=false and the Access tab showed dead grants as live
      // access. One live grant per (owner, app) — a partial unique index enforces it in the DB too.
      // The approval this code carries decides the grant's mark: the access token whose session
      // approved, or null for the person's own sign-in (services/owner/pat-approvals.ts).
      const viaPat = ac.viaPat ?? null;
      const draft = ac.unpublished === true || await sideOfAddress(redirectUri, ac.app) === 'draft';
      // What the person did after the approval counts: an app hidden, revoked or narrowed since then gets
      // nothing back from the code (services/app/grant-standing.ts, F-174c04d3ba, F-aee8b8cc30).
      const saved = await closedToGrantee(storage, ac.app, ac.owner) ? null : await changeAppGrant<SavedGrant | null>(
        storage, () => liveAppGrantFor(storage, ac.owner, ac.app), async (existing) => {
          const words = await approvalNow(storage, ac, existing);
          return words ? grantWrite({
            app: ac.app, appName: ac.appName, appOrigin: ac.appOrigin, owner: ac.owner, gaii: ac.gaii,
            scopes: words, shown: ac.shown, approvedByPat: viaPat, draft,
          }, existing) : { stop: null };
        });
      if (!saved) return res.status(400).json(error(config.nodeId, 'INVALID_GRANT', 'This approval no longer holds: the app or its access was closed after it was given. Sign in to the app again'));
      const { grantId, rawRefresh, scopes } = saved;
      // The approving token revoked before or while the grant was written: the revoke may have read
      // the grants before this one was marked, so the exchange revokes what it wrote.
      if (viaPat && !await patStillLive(storage, viaPat)) {
        await endAppGrantApproval(storage, grantId);
        return res.status(401).json(error(config.nodeId, 'INVALID_GRANT', PAT_GONE));
      }
      const { token, expiresIn } = await issueAccessToken({ gaii: ac.gaii, owner: ac.owner, scopes, grantId, app: ac.app, draft });
      // app + own + display_name: the same metadata the silent bridge returns, so the SDK's login
      // pill shows the same grant-gear state and the same name when the session came through the
      // visible consent flow instead. Without display_name the pill showed the full GHII until a
      // reload took the silent bridge.
      const ghiiRec = await storage.getGHII(ac.gaii);
      return res.json(success(config.nodeId, {
        access_token: token, token_type: 'Bearer', expires_in: expiresIn,
        refresh_token: rawRefresh, scope: scopes.join(' '), grant_id: grantId,
        app: ac.app, own: ac.own, display_name: ghiiRec?.displayName ?? '',
      }));
    }

    if (grantType === 'refresh_token') {
      const raw = String(req.body?.refresh_token ?? '');
      if (!raw) return res.status(400).json(error(config.nodeId, 'INVALID_GRANT', 'refresh_token required'));
      const grant = await storage.getAppGrantByRefreshHash(hashToken(raw));
      // A grant counts only while the account it was given by holds the owner name and is not newer
      // than the grant (auth/credential-age.ts): the refresh mints nothing for an earlier account's app.
      if (!grant || grant.revoked || !grant.refreshTokenHash || await grantGivenToEarlierAuthor(storage, grant)
        || ownerRefuses(await storage.getOwner(grant.owner), recordIssuedAt(grant.createdAt))
        // An app the operator hid renews for nobody but its owner; the grant and its token stay as they are,
        // so the app works again when it is shown again (services/app/grant-standing.ts, F-aee8b8cc30).
        || await closedToGrantee(storage, grant.app, grant.owner)) {
        return res.status(401).json(error(config.nodeId, 'INVALID_GRANT', 'Grant revoked or refresh token invalid'));
      }
      // AUDIT H-9: a page that waits for the owner does not refresh its way into a memory:read token.
      if (isPortfolioTarget(grant.app) && await portfolioReadHold({ storage, config }, grant.app.slice(grant.app.indexOf(':') + 1))) {
        return res.status(403).json(error(config.nodeId, 'PORTFOLIO_READ_WAITS',
          'The welcome page served now waits for its owner before it reads their memory. The owner allows it with the request the node filed (GET /v1/publish-requests).'));
      }
      // The draft side of the app's space: the refresh token's own mark says it, so a draft's token stays a
      // draft's whatever this request says or leaves out (F-5359fcaa5f). The request can only add it.
      const from = await sideOfAddress(String(req.headers.origin ?? ''), grant.app);
      const marked = isDraftRefreshToken(raw);
      const draft = req.body?.bytes === 'unpublished' || from === 'draft' || marked;
      // Rotate the refresh token (one-time use).
      const newRaw = newRefreshToken(marked || draft);
      // …and bring the grant down to what the app asks for TODAY. This is the second half of the
      // drift fix: the silent bridge only runs on a fresh page load, so an app that lives on refresh
      // tokens would otherwise carry its old snapshot for as long as it keeps refreshing.
      //
      // NARROWING ONLY. Widening is the consent screen's business, never a side effect of a refresh.
      // And an app that declares NOTHING is left alone rather than shrunk to the default set: a
      // publish that drops the meta tag by accident must not quietly cut an app's reach.
      //
      // Written on the words that were read: when the owner narrowed or revoked the grant meanwhile, it
      // is read again and narrowed from there, or refused (services/scope/list-swap.ts, F-008447ee23).
      let row: AppGrantRecord | null = grant;
      const held = await changeAppGrant<string[] | null>(storage, async () => { const r = row; row = null; return r ?? storage.getAppGrant(grant.grantId); }, async (now) => {
        if (!now || now.revoked) return { stop: null };
        const words = await narrowToDeclaration(now.app, now.scopes, heldOwnerAdded(now)) ?? now.scopes;
        return { scopes: words, also: { refreshTokenHash: hashToken(newRaw), lastUsedAt: new Date().toISOString() }, answer: words };
      });
      if (!held) return res.status(401).json(error(config.nodeId, 'INVALID_GRANT', 'Grant revoked or refresh token invalid'));
      // AUDIT H-9: the same portfolio ceiling, applied at the second door that mints from a stored
      // grant. The silent bridge caps what it writes, so a fresh record can no longer hold more than
      // memory:read for a portfolio — a record written before that cap existed still can, and this
      // stops it refreshing itself back into a wide token.
      const scopes = isPortfolioTarget(grant.app) ? capPortfolioScopes(held) : held;
      const { token, expiresIn } = await issueAccessToken({ gaii: grant.gaii, owner: grant.owner, scopes, grantId: grant.grantId, app: grant.app, draft });
      return res.json(success(config.nodeId, {
        access_token: token, token_type: 'Bearer', expires_in: expiresIn,
        refresh_token: newRaw, scope: scopes.join(' '), grant_id: grant.grantId,
      }));
    }

    return res.status(400).json(error(config.nodeId, 'UNSUPPORTED_GRANT_TYPE', 'grant_type must be authorization_code or refresh_token'));
  });

  // The owner's side once a grant exists — GET /v1/app-grants, PATCH /:grantId (narrow), PATCH
  // /:grantId/spend-cap and DELETE /:grantId — moved by pure extraction to routes/app-grants-manage.ts
  // on 2026-09-05, when the narrowing door would have taken this file past 800 lines.

  return router;
}
