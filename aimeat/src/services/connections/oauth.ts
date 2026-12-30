/**
 * @file oauth.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The authorization round for an outbound connection (TARGET-057): start it, and
 *   complete it when the provider redirects back.
 *
 *   WHAT THE URL MUST NOT CARRY. Everything the callback needs to make a decision — which provider,
 *   which instance, which mode, who asked — is stored server-side against a single-use `state` and
 *   never put in the redirect URL. Carrying it in the URL would let whoever reaches the callback
 *   choose which provider their code is redeemed against and whose connection it becomes.
 *
 *   THE STATE NAMES WHO, THE BINDING NAMES WHICH BROWSER. The state alone said whose connection the
 *   account becomes, and nothing said who approved it, so an authorize address handed to somebody
 *   else connected THEIR account to the starter. The callback now also needs the round's browser
 *   binding (services/oauth/round-secrets.ts): the starter's own browser, or the owner's after they
 *   confirmed a round an agent started (secrets audit 2026-10-09, chapter 2).
 *
 *   WHY THE STATE IS CONSUMED FIRST. `completeAuthorization` deletes the nonce BEFORE it exchanges
 *   the code. A replayed callback then finds nothing and stops, rather than racing the original and
 *   producing two connections from one authorization.
 *
 *   THE GOOGLE PARAMETERS ARE NOT OPTIONAL. `access_type=offline` and `prompt=consent` are why a
 *   refresh token arrives at all. Without them a repeat authorization returns an access token and no
 *   refresh token, and the connection silently becomes a one-hour connection that dies and cannot
 *   renew — with nothing in the response to say so.
 * @structure startAuthorization · completeAuthorization · resolveClient · ownClientAdmits · fetchAccountIdentity
 * @usage import { startAuthorization, completeAuthorization } from './oauth.js';
 * @version-history
 *   2026-12-30 — The provider's expires_in is read by expiryFrom, ten years at most (security review portion 98).
 *   2026-12-25 — A round started by an account that is gone stores nothing, also when somebody else has the
 *     name now (security review portion 58, C1).
 *   2026-12-25 — The callback accepts only the answer of the server the round was started with: at the
 *     address of that instance, and under its name when the answer carries `iss` (issuer.ts,
 *     F-c6cedd0004; security review portion 54).
 *   2026-12-06 — A reconnect stores the client that minted the new token on the connection. It kept the
 *     old one, so a reconnect through the owner's own app was refreshed with the node's client and the
 *     own app could be deleted while the connection needed it.
 *   2026-11-30 — The callback admits a round made with the principal's own app for a provider the
 *     node does not offer (ownClientAdmits), as the start already did; before, such a round was
 *     refused at the callback with PROVIDER_DISABLED.
 *   2026-12-05 — `google-calendar-write` learns its account from userinfo, the Microsoft calendar pair
 *     from /me; a provider's `identityUrl` names the address when the entry builds it (the calendar
 *     providers, whose API root is a local stand-in in the sandbox and the tests).
 *   2026-11-28 — `google-calendar` learns its account from the primary calendar, whose id is the
 *     account's address, so the read scope is the only one it asks for.
 *   2026-11-27 — completeAuthorization announces a new or a renewed connection on the owner's
 *     `connections` live domain (live.ts): the Email and Access pages wait on it instead of polling.
 *   2026-11-02 — The files pair (microsoft-files, microsoft-files-write) learns its account from Graph's
 *     /me, as Outlook does.
 *   v1.3.1 — 2026-10-31 — The round stores which cookie carries its binding (`bindCookie`), and the
 *     completion reads the `__Host-` cookie for a round bound over https (roundBindingHeld)
 *     (secaudit2026oct31w2 round 10, W2-19).
 *   v1.3.0 — 2026-10-15 — Facebook, Instagram and Reddit: the scopes join with the provider's own
 *     separator, its extra authorize parameters ride along, a token answer wrapped in `data` is read,
 *     and the round ends in social-finish.ts, which turns the exchanged token into the publishing
 *     credential (a Page token, a 60-day Instagram token). The start takes an `account` hint that
 *     chooses among the pages the provider lists for this person.
 *   v1.2.0 — 2026-10-09 — A round is bound to one browser: the start stores the hash of a cookie
 *     (bindBrowser) and the completion refuses a callback without it (NOT_THIS_BROWSER) before the
 *     code is exchanged. The PKCE verifier is sealed to the round, and the provider address is kept
 *     for the owner's confirmation step. Only the caller whose delete consumed the state goes on.
 *     The comment that claimed a check by principal is gone: there was none (secrets audit 2026-10-09).
 *   v1.1.1 — 2026-10-05 — The token and profile answers are read under a ceiling (readJson; secaudit 2026-10, C6).
 *   v1.1.0 — 2026-09-29 — The sandbox's `fake-mail` provider asks the same /me as `fake`.
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1c.
 */

import { randomUUID, randomBytes, createHash } from 'node:crypto';
import { safeFetch } from '../../utils/url-validator.js';
import { readJson } from '../../utils/read-capped.js';
import { AccountGoneError, accountsNow, type AccountsNow } from '../account/late-write.js';

/** A token answer or a profile read is a few kilobytes; a provider never needs this node to read
 *  more than this to sign a person in (secaudit 2026-10, C6). */
const OAUTH_ANSWER_MAX_BYTES = 256 * 1024;
import { sealCredential, openCredential } from './credential.js';
import { roundBindingHeld, roundApprovalUrl, sealRoundSecret, openRoundSecret, type RoundBindCookie, type RoundCookies } from '../oauth/round-secrets.js';
import { normalizeInstance, registerAtInstance, type InstanceClient } from './internal/instance.js';
import { findProvider, type OutboundProvider, tokenRequest } from './providers.js';
import { finishSocialToken, SOCIAL_FINISH_PROVIDERS } from './internal/social-finish.js';
import { announceConnectionChange } from './live.js';
import { CONNECT_CALLBACK_PATH, callbackAt, issuerIsNot, issuerTagOf } from './internal/issuer.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ConnectionMode, ConnectionRecord } from '../../models/connection-schemas.js';
import { trimEndOf } from '../../utils/trim-end.js';
import { expiryFrom } from '../../utils/expiry.js';

/** How long an unfinished authorization stays valid. Long enough to read a consent screen. */
const STATE_TTL_MS = 10 * 60 * 1000;

export interface ConnectContext {
  config: AimeatConfig;
  storage: Storage;
  providers: OutboundProvider[];
  key: Buffer;
}

/** What the callback needs and the URL must not carry. Stored against the state, server-side. */
interface StatePayload {
  provider: string;
  instance: string | null;
  mode: ConnectionMode;
  /**
   * SHA-256 of the cookie that binds the round to one browser (services/oauth/round-secrets.ts).
   * Absent until the owner confirms a round started outside their browser.
   */
  bind?: string;
  /** Which cookie carries the binding; absent on a round written before 2026-10-31 (the plain one). */
  bindCookie?: RoundBindCookie;
  /** The provider's authorize address, kept so the confirmation step can hand it to the owner. */
  authorizeUrl?: string;
  /**
   * Which of the person's accounts at the provider they mean, when the provider offers several
   * behind one sign-in (a Facebook Page, by name or id). It only chooses among what the provider
   * lists for this person; social-finish.ts never trusts it as an identity.
   */
  account?: string;
  /** The segment of the callback address this round comes back to (issuer.ts); absent for the plain one. */
  callbackTag?: string;
}

export type StartResult =
  /** `authorizeUrl` is the provider's; `approvalUrl` is the node's confirmation page for this round. */
  | { ok: true; authorizeUrl: string; approvalUrl: string; state: string; ttlMs: number }
  | { ok: false; code: string; reason: string };

/** The context the PKCE verifier of a waiting connection round is sealed to. */
const verifierContext = (state: string): string => `connect-oauth-round:${state}:verifier`;

export type CompleteResult =
  | { ok: true; connection: ConnectionRecord; returnUrl: string; created: boolean }
  /** `offered`: with PAGE_NOT_FOUND, the names of the pages the provider offered. */
  | { ok: false; code: string; reason: string; offered?: string };

/** base64url without padding — what PKCE and OAuth2 expect. */
function b64url(buf: Buffer): string {
  return trimEndOf(buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_'), '=');
}

/**
 * The node's own callback address. It must match the provider registration byte for byte. One per node
 * for the providers an operator registers at; an instance has its own below it (issuer.ts callbackAt).
 */
export function callbackUrl(config: AimeatConfig): string {
  return config.connectRedirectUri || `${config.baseUrl.replace(/\/$/, '')}${CONNECT_CALLBACK_PATH}`;
}

/**
 * Client credentials for this provider: from config for a fixed endpoint, from the node's
 * registration at the instance for a federated one (registering on first contact).
 */
/**
 * Which client should speak to the provider for THIS principal, and which stored row it came from.
 *
 * Three branches, in this order.
 *
 *   1. THE PRINCIPAL'S OWN APP, if they brought one. This is what stops a node's thousand users
 *      from being one application to LinkedIn or X, sharing one rate limit, one reputation and, on
 *      X, one bill. A principal who registers their own app spends their own allowance.
 *   2. An instance-scoped provider registers the node at the instance and remembers it.
 *   3. The node's configured client, which is the default and always was.
 *
 * `recordId` is not decoration: it is written onto the connection so a refresh can be made by the
 * SAME client that issued the token. Renewing with a different client is an invalid_grant nobody
 * can read, hours later, indistinguishable from a revoked account.
 */
async function resolveClient(
  ctx: ConnectContext, provider: OutboundProvider, instance: string | null, principal: string,
): Promise<(InstanceClient & { recordId: string | null; tenant: string | null }) | { error: string }> {
  const own = await ctx.storage.getPrincipalProviderClient(provider.id, principal);
  if (own) {
    const secret = openCredential(own.clientSecret, ctx.key);
    if (!secret) {
      // Refusing beats falling back to the node's client: the principal asked to use their own app,
      // and quietly using someone else's is the wrong answer to an unreadable secret.
      return { error: 'your own app credentials for this provider could not be read; re-enter them' };
    }
    // The tenant rides with the credentials because it is a property of the SAME registration:
    // a principal who brought a single-tenant Entra app brought its directory with it.
    // Registered by the person, with the one address the node publishes for that: the plain one.
    return { clientId: own.clientId, clientSecret: secret.accessToken, callbackTag: '', recordId: own.id, tenant: own.tenant ?? null };
  }
  if (!provider.instanceScoped) {
    if (!provider.client) return { error: provider.disabledReason ?? 'provider is not configured' };
    return { clientId: provider.client.id, clientSecret: provider.client.secret, callbackTag: '', recordId: null, tenant: null };
  }
  if (!instance) return { error: 'this provider needs an instance address' };
  const plain = callbackUrl(ctx.config);
  const redirectUri = callbackAt(plain, issuerTagOf(instance));
  const registered = await registerAtInstance(ctx.storage, ctx.key, provider.id, instance, {
    name: 'AIMEAT',
    redirectUri,
    ...(redirectUri === plain ? {} : { callbackTag: issuerTagOf(instance) }),
    scopes: provider.scopes,
    website: ctx.config.baseUrl,
  });
  if ('error' in registered) return registered;
  // recordId stays null for an instance registration: the connection already carries its instance,
  // and the refresh path finds the same row by (provider, instance). Only a principal's own client
  // needs to be pinned by id, because nothing else on the row points at it.
  // A tenant is Microsoft's, and Microsoft is not instance-scoped: nothing registered at an instance
  // has one.
  return { ...registered, recordId: null, tenant: null };
}

/**
 * Whether a provider the node does not offer is still usable by this principal: they brought their
 * own app for it. That is the point of bringing one: an operator's decision not to register at
 * LinkedIn, or not to offer Gmail on the node's Google app, should not stand between a person and
 * their own registration. The capability master switch is separate and still refuses everything.
 */
async function ownClientAdmits(ctx: ConnectContext, providerId: string, principal: string): Promise<boolean> {
  if (!ctx.config.connectionsEnabled) return false;
  return Boolean(await ctx.storage.getPrincipalProviderClient(providerId, principal));
}

/**
 * Begin an authorization. Returns the URL to send the user's browser to; the user grants consent at
 * the PROVIDER, never here.
 */
export async function startAuthorization(
  ctx: ConnectContext,
  input: {
    principal: string; provider: string; instance?: string; mode: ConnectionMode; returnUrl: string;
    /** Which account behind the sign-in, for a provider that offers several (a Facebook Page). */
    account?: string;
    /**
     * Makes the binding for this browser and returns its hash, when the start comes from the owner's
     * own browser (middleware/oauth-round-cookie.ts). Called once the state exists. Absent for every
     * other caller, whose round then waits for the owner to confirm it on the node's page.
     */
    bindBrowser?: (state: string, ttlMs: number) => string;
    /** Which cookie bindBrowser set ('host' over https), stored with the binding. */
    bindCookie?: RoundBindCookie;
  },
): Promise<StartResult> {
  const provider = findProvider(ctx.providers, input.provider);
  if (!provider) return { ok: false, code: 'UNKNOWN_PROVIDER', reason: `no provider '${input.provider}'` };
  if (!provider.enabled && !(await ownClientAdmits(ctx, provider.id, input.principal))) {
    // The reason travels with the refusal: an operator staring at "disabled" has nothing to act on.
    return { ok: false, code: 'PROVIDER_DISABLED', reason: provider.disabledReason ?? 'provider is disabled' };
  }
  if (provider.credentialShape !== 'oauth2') {
    return { ok: false, code: 'NOT_AN_OAUTH_PROVIDER', reason: `${provider.id} does not use an authorization round` };
  }

  let instance: string | null = null;
  if (provider.instanceScoped) {
    const norm = normalizeInstance(input.instance ?? '');
    if (!norm.ok) return { ok: false, code: 'BAD_INSTANCE', reason: norm.reason };
    instance = norm.origin;
  }

  const client = await resolveClient(ctx, provider, instance, input.principal);
  if ('error' in client) return { ok: false, code: 'CLIENT_UNAVAILABLE', reason: client.error };

  // The tenant comes from the CLIENT, not from the request: the app registration decides which
  // directory it belongs to, and letting a caller name one would let them send this node's
  // authorize round somewhere the app was never registered.
  const endpoints = provider.endpoints(instance, client.tenant);
  if (!endpoints) return { ok: false, code: 'NO_ENDPOINTS', reason: 'provider has no authorization endpoint' };

  const state = b64url(randomBytes(24));
  const verifier = b64url(randomBytes(32));

  const q = new URLSearchParams({
    response_type: 'code',
    client_id: client.clientId,
    redirect_uri: callbackAt(callbackUrl(ctx.config), client.callbackTag),
    scope: provider.scopes.join(provider.scopeSeparator ?? ' '),
    state,
    // Provider-specific parameters (Reddit's duration=permanent) go in before PKCE and offline
    // access, which they can never name.
    ...(provider.authorizeParams ?? {}),
  });
  if (provider.pkce) {
    q.set('code_challenge', b64url(createHash('sha256').update(verifier).digest()));
    q.set('code_challenge_method', 'S256');
  }
  if (provider.offlineAccess) {
    // Not optional, and the failure is silent: without these Google returns no refresh token on a
    // repeat authorization and the connection quietly becomes a one-hour connection.
    //
    // Read from the PROVIDER rather than matched on its id. It was an id check until a second
    // Google provider arrived and silently inherited a one-hour lifetime -- the exact shape of
    // defect this file already warns about for tokenAuth, one field over.
    q.set('access_type', 'offline');
    q.set('prompt', 'consent');
  }
  const authorizeUrl = `${endpoints.authorize}?${q.toString()}`;

  // The state names who the connection will belong to (`owner`); the binding names which browser
  // may finish it. Without the second, whoever approved this address at the provider connected
  // THEIR account to the starter (secrets audit 2026-10-09, chapter 2).
  const bind = input.bindBrowser?.(state, STATE_TTL_MS);
  const account = typeof input.account === 'string' ? input.account.trim().slice(0, 200) : '';
  const payload: StatePayload = {
    provider: provider.id, instance, mode: input.mode, authorizeUrl,
    ...(bind ? { bind, ...(input.bindCookie ? { bindCookie: input.bindCookie } : {}) } : {}), ...(account ? { account } : {}),
    ...(client.callbackTag ? { callbackTag: client.callbackTag } : {}),
  };

  await ctx.storage.createVerificationNonce({
    id: randomUUID(),
    owner: input.principal,
    type: 'connect',
    state,
    // The PKCE verifier stays HERE, sealed to this round. It is the half of the exchange that never travels.
    nonce: sealRoundSecret(verifier, ctx.key, verifierContext(state)),
    redirectUri: input.returnUrl,
    payload: JSON.stringify(payload),
    createdAt: new Date().toISOString(),
    expiresAt: new Date(Date.now() + STATE_TTL_MS).toISOString(),
  });

  return {
    ok: true, authorizeUrl, approvalUrl: roundApprovalUrl(ctx.config, state), state, ttlMs: STATE_TTL_MS,
  };
}

/** The provider's answer to a token request, narrowed to what is actually used. */
interface TokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  scope?: unknown;
}

/** Who this account is at the provider. Both fields come FROM the provider, never from input. */
interface AccountIdentity {
  externalId: string;
  accountLabel: string;
}

/**
 * Ask the provider who the token belongs to.
 *
 * This lives in the node rather than in a publishing recipe because it is part of the CONNECTION's
 * lifecycle, not of publishing: `externalId` is the dedupe key that stops one account becoming two
 * rows, and `accountLabel` is what the owner reads in the panel. A label the app supplied would be
 * a label the app chose.
 */
async function fetchAccountIdentity(
  provider: OutboundProvider, instance: string | null, accessToken: string,
): Promise<AccountIdentity | { error: string }> {
  const auth = { Authorization: `Bearer ${accessToken}` };
  try {
    if (provider.id === 'mastodon') {
      const r = await safeFetch(`${instance}/api/v1/accounts/verify_credentials`, {
        headers: auth, signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) return { error: `instance rejected the token (HTTP ${r.status})` };
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { id?: unknown; acct?: unknown };
      const id = typeof j.id === 'string' ? j.id : '';
      const acct = typeof j.acct === 'string' ? j.acct : '';
      if (!id) return { error: 'instance returned no account id' };
      const host = instance ? new URL(instance).hostname : '';
      return { externalId: id, accountLabel: acct ? `@${acct}@${host}` : host };
    }
    if (provider.id === 'youtube') {
      const r = await safeFetch(
        'https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true',
        { headers: auth, signal: AbortSignal.timeout(15_000) },
      );
      if (!r.ok) {
        // 403 here means the token is valid but not scoped for the read, which is a DIFFERENT
        // problem from a bad token and has a different fix. Naming it saves the next person the
        // hour it cost to find that youtube.upload alone cannot list your own channel.
        return { error: r.status === 403
          ? 'Google accepted the sign-in but would not say which channel it is for. The connection was authorised before youtube.readonly was requested; disconnect and connect again.'
          : `Google rejected the token (HTTP ${r.status})` };
      }
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { items?: { id?: unknown; snippet?: { title?: unknown } }[] };
      const item = Array.isArray(j.items) ? j.items[0] : undefined;
      const id = typeof item?.id === 'string' ? item.id : '';
      // A Google account with no YouTube channel authorizes fine and then has nothing to publish to.
      // Saying so here is far kinder than an upload failing later for a reason nobody can read.
      if (!id) return { error: 'this Google account has no YouTube channel' };
      const title = typeof item?.snippet?.title === 'string' ? item.snippet.title : id;
      return { externalId: id, accountLabel: title };
    }
    if (provider.id === 'x') {
      const r = await safeFetch('https://api.x.com/2/users/me', {
        headers: auth, signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) {
        return { error: r.status === 403
          ? 'X accepted the sign-in but would not say which account it is for. Check that the app requests the users.read scope.'
          : `X rejected the token (HTTP ${r.status})` };
      }
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { data?: { id?: unknown; username?: unknown } };
      const id = typeof j.data?.id === 'string' ? j.data.id : '';
      if (!id) return { error: 'X returned no account id' };
      const handle = typeof j.data?.username === 'string' ? j.data.username : '';
      return { externalId: id, accountLabel: handle ? `@${handle}` : id };
    }
    if (provider.id === 'linkedin') {
      // The OIDC userinfo endpoint, which is what the openid+profile scopes are for. `sub` is the
      // stable member id and the dedupe key; the name is what the owner reads in the panel.
      const r = await safeFetch('https://api.linkedin.com/v2/userinfo', {
        headers: auth, signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) {
        return { error: r.status === 403
          ? 'LinkedIn accepted the sign-in but would not say which member it is for. Check that the app has "Sign In with LinkedIn using OpenID Connect" enabled.'
          : `LinkedIn rejected the token (HTTP ${r.status})` };
      }
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { sub?: unknown; name?: unknown };
      const sub = typeof j.sub === 'string' ? j.sub : '';
      if (!sub) return { error: 'LinkedIn returned no member id' };
      return { externalId: sub, accountLabel: typeof j.name === 'string' ? j.name : sub };
    }
    if (provider.id === 'google-mail') {
      // WHICH MAILBOX THIS IS. Missing until 2026-08-26: the provider shipped with `resources` and a
      // skill describing the flow, and every attempt to connect it ended at IDENTITY_FAILED because
      // there was no branch here. It went unnoticed because the capability is off by default and the
      // Google client is usually unset, so nobody reached the last step.
      const r = await safeFetch('https://gmail.googleapis.com/gmail/v1/users/me/profile', {
        headers: auth, signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) {
        return { error: r.status === 403
          ? 'Google accepted the sign-in but would not say which mailbox it is for. Disconnect and connect again so the read permission is granted.'
          : `Google rejected the token (HTTP ${r.status})` };
      }
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { emailAddress?: unknown };
      const email = typeof j.emailAddress === 'string' ? j.emailAddress : '';
      if (!email) return { error: 'Google returned no mailbox address' };
      // The address IS the dedupe key here: one Google account is one mailbox, and the address is
      // also what the owner reads in the panel, so there is nothing to gain from a separate id.
      return { externalId: email, accountLabel: email };
    }
    if (provider.id === 'google-mail-send' || provider.id === 'google-calendar-write') {
      // NOT the Gmail profile: `gmail.send` grants the write and nothing else, so users.getProfile
      // answers 403 with a perfectly valid token. `userinfo.email` is in this provider's scopes for
      // exactly this call, and it is why the scope is there. The calendar write scope is the same
      // case: it cannot read the primary calendar's record, so it asks userinfo too.
      const r = await safeFetch(provider.identityUrl ?? 'https://www.googleapis.com/oauth2/v3/userinfo', {
        headers: auth, signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) {
        return { error: r.status === 403
          ? 'Google accepted the sign-in but would not say which account it is for. Check that the app requests the userinfo.email scope.'
          : `Google rejected the token (HTTP ${r.status})` };
      }
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { sub?: unknown; email?: unknown };
      const sub = typeof j.sub === 'string' ? j.sub : '';
      if (!sub) return { error: 'Google returned no account id' };
      const email = typeof j.email === 'string' ? j.email : sub;
      return { externalId: sub, accountLabel: email };
    }
    if (provider.id === 'google-calendar') {
      // The primary calendar's id IS the account's address, and calendar.readonly may read it, so
      // the read scope alone names the account: no userinfo scope is asked for beside it.
      const r = await safeFetch(provider.identityUrl ?? 'https://www.googleapis.com/calendar/v3/calendars/primary', {
        headers: auth, signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) {
        return { error: r.status === 403
          ? 'Google accepted the sign-in but would not show the calendar. Disconnect and connect again so the calendar read permission is granted.'
          : `Google rejected the token (HTTP ${r.status})` };
      }
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { id?: unknown; summary?: unknown };
      const id = typeof j.id === 'string' ? j.id : '';
      if (!id) return { error: 'Google returned no calendar id' };
      return { externalId: id, accountLabel: typeof j.summary === 'string' && j.summary ? j.summary : id };
    }
    if (provider.id === 'microsoft-mail' || provider.id === 'microsoft-mail-send'
      || provider.id === 'microsoft-files' || provider.id === 'microsoft-files-write'
      || provider.id === 'microsoft-calendar' || provider.id === 'microsoft-calendar-write') {
      const r = await safeFetch(provider.identityUrl ?? 'https://graph.microsoft.com/v1.0/me', {
        headers: auth, signal: AbortSignal.timeout(15_000),
      });
      if (!r.ok) {
        return { error: r.status === 403
          ? 'Microsoft accepted the sign-in but would not say which mailbox it is for. Check that the app requests the User.Read permission.'
          : `Microsoft rejected the token (HTTP ${r.status})` };
      }
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { id?: unknown; mail?: unknown; userPrincipalName?: unknown };
      const id = typeof j.id === 'string' ? j.id : '';
      if (!id) return { error: 'Microsoft returned no account id' };
      // `mail` is empty on an account with no mailbox licence, and userPrincipalName is then all
      // there is to show. Both are the person's own address as they know it.
      const label = typeof j.mail === 'string' && j.mail
        ? j.mail
        : (typeof j.userPrincipalName === 'string' ? j.userPrincipalName : id);
      return { externalId: id, accountLabel: label };
    }
    if (provider.id === 'fake' || provider.id === 'fake-mail') {
      // Test-only, and reached only when a base URL is configured. It goes through the same
      // safeFetch + shape-checking path as the real ones so the tests exercise that code rather
      // than a shortcut around it.
      const base = provider.endpoints(null)?.token.replace(/\/token$/, '') ?? '';
      const r = await safeFetch(`${base}/me`, { headers: auth, signal: AbortSignal.timeout(15_000) });
      if (!r.ok) return { error: `test provider rejected the token (HTTP ${r.status})` };
      const j = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as { id?: unknown; label?: unknown };
      const id = typeof j.id === 'string' ? j.id : '';
      if (!id) return { error: 'test provider returned no account id' };
      return { externalId: id, accountLabel: typeof j.label === 'string' ? j.label : id };
    }
    return { error: `no identity lookup for ${provider.id}` };
  } catch (err) {
    return { error: `could not reach the provider: ${(err as Error).message}` };
  }
}

/**
 * Complete an authorization: consume the state, exchange the code, learn who the account is, and
 * store the connection.
 *
 * Re-authorising an account already connected UPDATES that row rather than adding a second one —
 * which is what makes "reconnect" a repair rather than a way to accumulate duplicates.
 */
export async function completeAuthorization(
  ctx: ConnectContext,
  /**
   * `binding` is the plain round cookie the callback request carried ('' when it carried none),
   * `hostBinding` the `__Host-` one, `secure` whether it came over https (RoundCookies). `callbackTag`
   * is the segment of the address it arrived at and `iss` the name on the answer, '' for none.
   */
  input: { state: string; code: string; callbackTag?: string; iss?: string } & RoundCookies,
): Promise<CompleteResult> {
  const nonce = await ctx.storage.getVerificationNonce(input.state);
  if (!nonce || nonce.type !== 'connect') {
    return { ok: false, code: 'UNKNOWN_STATE', reason: 'this authorization is not one we started' };
  }
  // Consumed BEFORE the exchange: a replayed callback then finds nothing, rather than racing the
  // original and producing two connections from one authorization. Only the caller whose delete
  // removed the row goes on.
  if (!(await ctx.storage.deleteVerificationNonce(input.state))) {
    return { ok: false, code: 'UNKNOWN_STATE', reason: 'this authorization is not one we started' };
  }
  if (new Date(nonce.expiresAt).getTime() < Date.now()) {
    return { ok: false, code: 'STATE_EXPIRED', reason: 'the authorization took too long; start again' };
  }

  let payload: StatePayload;
  try {
    payload = JSON.parse(nonce.payload ?? '') as StatePayload;
  } catch {
    return { ok: false, code: 'BAD_STATE', reason: 'the stored authorization is unreadable' };
  }
  // The browser that approved at the provider must be the one the round was bound to: the starter's
  // own, or the owner's after they confirmed it on the node's page. Refused before the code is
  // exchanged, so nothing is sealed for anybody else (secrets audit 2026-10-09, chapter 2).
  if (!roundBindingHeld(input, payload.bind, payload.bindCookie)) {
    return {
      ok: false, code: 'NOT_THIS_BROWSER',
      reason: 'this sign-in was not started in this browser, so nothing was connected. Start again from your own account.',
    };
  }
  const verifier = openRoundSecret(nonce.nonce, ctx.key, verifierContext(input.state));
  if (verifier === null) return { ok: false, code: 'BAD_STATE', reason: 'the stored authorization is unreadable' };
  const account = await accountsNow(ctx.storage, nonce.owner, [], { startedAt: nonce.createdAt });

  const provider = findProvider(ctx.providers, payload.provider);
  // The same test as the start: a round started with the principal's own app finishes with it,
  // although the node offers no app of its own for this provider.
  if (!provider || (!provider.enabled && !(await ownClientAdmits(ctx, provider.id, nonce.owner)))) {
    return { ok: false, code: 'PROVIDER_DISABLED', reason: 'that provider is no longer available' };
  }
  const client = await resolveClient(ctx, provider, payload.instance, nonce.owner);
  if ('error' in client) return { ok: false, code: 'CLIENT_UNAVAILABLE', reason: client.error };
  // Same client, same tenant as the authorize round. A token exchange against a different directory
  // than the one that issued the code is a refusal whose message names neither.
  const endpoints = provider.endpoints(payload.instance, client.tenant);
  if (!endpoints) return { ok: false, code: 'NO_ENDPOINTS', reason: 'provider has no token endpoint' };
  // The code is redeemed at the server the round was started with, so it must be that server's code.
  // Asked before the exchange: a code of another server's never leaves this node.
  if ((input.callbackTag ?? '') !== (payload.callbackTag ?? '')
    || (input.iss && issuerIsNot(input.iss, provider, endpoints.authorize, ctx.providers))) {
    return { ok: false, code: 'WRONG_PROVIDER', reason: 'the answer came from another provider than the one this sign-in was started with' };
  }

  const req = tokenRequest(provider, client, {
    grant_type: 'authorization_code',
    code: input.code,
    redirect_uri: callbackAt(callbackUrl(ctx.config), payload.callbackTag ?? ''),
    ...(provider.pkce ? { code_verifier: verifier } : {}),
  });

  let token: TokenResponse;
  try {
    const r = await safeFetch(endpoints.token, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(20_000),
    });
    if (!r.ok) return { ok: false, code: 'EXCHANGE_FAILED', reason: `the provider refused the code (HTTP ${r.status})` };
    const raw = await readJson(r, OAUTH_ANSWER_MAX_BYTES) as TokenResponse & { data?: unknown };
    // Instagram's token endpoint has been documented answering both bare and wrapped in a `data`
    // array. Reading only one of the two is a connection that fails at the last step for half the
    // people, depending on which shape their app was given.
    token = Array.isArray(raw.data) && raw.data[0] && typeof raw.data[0] === 'object'
      ? raw.data[0] as TokenResponse
      : raw;
  } catch (err) {
    return { ok: false, code: 'EXCHANGE_FAILED', reason: `could not reach the provider: ${(err as Error).message}` };
  }

  let accessToken = typeof token.access_token === 'string' ? token.access_token : '';
  if (!accessToken) return { ok: false, code: 'EXCHANGE_FAILED', reason: 'the provider returned no access token' };
  let refreshToken = typeof token.refresh_token === 'string' ? token.refresh_token : undefined;
  // No expiry is NOT an error and NOT zero: some providers issue tokens that never expire, and treating
  // the absence as "expired" would park a working connection on its first refresh check.
  let expiresAt = expiryFrom(token.expires_in);
  const scopes = typeof token.scope === 'string'
    ? token.scope.split(/[\s,]+/).filter(Boolean)
    : typeof (token as { permissions?: unknown }).permissions === 'string'
      ? String((token as { permissions?: unknown }).permissions).split(/[\s,]+/).filter(Boolean)
      : provider.scopes;

  // Facebook, Instagram and Reddit turn the exchanged token into the publishing credential and learn
  // the account in one step (services/connections/internal/social-finish.ts); every other provider's token
  // already is the credential and only the identity is asked.
  let identity: AccountIdentity | { error: string };
  let extra: Record<string, string> | undefined;
  if (SOCIAL_FINISH_PROVIDERS.has(provider.id)) {
    const userId = (token as { user_id?: unknown }).user_id;
    const finished = await finishSocialToken(provider, client, {
      accessToken, refreshToken, expiresAt,
      userId: typeof userId === 'string' || typeof userId === 'number' ? String(userId) : '',
    }, payload.account ?? '');
    if ('error' in finished) return { ok: false, code: finished.code ?? 'IDENTITY_FAILED', reason: finished.error, offered: finished.offered };
    accessToken = finished.accessToken;
    refreshToken = finished.refreshToken;
    expiresAt = finished.expiresAt;
    extra = finished.extra;
    identity = { externalId: finished.externalId, accountLabel: finished.accountLabel };
  } else {
    identity = await fetchAccountIdentity(provider, payload.instance, accessToken);
  }
  if ('error' in identity) return { ok: false, code: 'IDENTITY_FAILED', reason: identity.error };

  const credential = sealCredential(
    {
      shape: provider.credentialShape, accessToken,
      ...(refreshToken ? { refreshToken } : {}), ...(extra ? { extra } : {}),
    },
    ctx.key,
  );
  const now = new Date().toISOString();

  const existing = await ctx.storage.findConnection(
    nonce.owner, provider.id, identity.externalId, payload.instance,
  );
  if (existing) {
    // Re-authorising repairs the row it already has. updateConnectionCredential also clears the
    // error state, because a successful exchange IS the evidence that whatever was wrong is not.
    // The client that minted this token goes with it: a reconnect through the owner's own app is
    // refreshed by that app from now on, and that app cannot be deleted while this row needs it.
    const gone = await storeOrGone(account, () => ctx.storage.updateConnectionCredential(existing.id, credential, expiresAt, scopes, client.recordId));
    if (gone) return gone;
    announceConnectionChange(existing.principal);
    const refreshed = await ctx.storage.getConnection(existing.id);
    return { ok: true, connection: refreshed ?? existing, returnUrl: nonce.redirectUri, created: false };
  }

  const connection: ConnectionRecord = {
    id: randomUUID(),
    principal: nonce.owner,
    mode: payload.mode,
    provider: provider.id,
    instance: payload.instance,
    accountLabel: identity.accountLabel,
    externalId: identity.externalId,
    credential,
    credentialShape: provider.credentialShape,
    scopes,
    expiresAt,
    status: 'active',
    lastOkAt: now,
    lastError: null,
    // Which client minted this token. Null = the node own client, which is the default.
    providerClientId: client.recordId,
    createdAt: now,
    updatedAt: now,
  };
  const gone = await storeOrGone(account, () => ctx.storage.createConnection(connection));
  if (gone) return gone;
  announceConnectionChange(connection.principal);
  return { ok: true, connection, returnUrl: nonce.redirectUri, created: true };
}

/** Store under the account the round was started for. A round whose account is gone is a refusal, which the callback page words. */
async function storeOrGone(account: AccountsNow, store: () => Promise<unknown>): Promise<Extract<CompleteResult, { ok: false }> | null> {
  try {
    await account.write(store);
    return null;
  } catch (err) {
    if (err instanceof AccountGoneError) return { ok: false, code: err.code, reason: err.message };
    throw err;
  }
}
