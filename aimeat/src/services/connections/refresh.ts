/**
 * @file refresh.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Keeping a connection's credential usable, and taking it away (TARGET-057).
 *
 *   SINGLE FLIGHT, AND WHY. Several providers invalidate the old refresh token as part of issuing a
 *   new one. Two concurrent publishes on one connection therefore refresh twice, and the second
 *   exchange presents a token the provider has already retired: one publish works, the other parks
 *   the connection in `needs_reauth`, and the owner is told to reconnect an account that was never
 *   broken. The claim in the store makes exactly one caller refresh; the others wait and re-read.
 *
 *   REFRESH BEFORE EXPIRY, NOT AFTER. A token that expires mid-upload fails a request that has
 *   already moved bytes. The skew below is what turns "it expired" into "it was replaced".
 *
 *   REVOKING MEANS REVOKING. Deleting our row while the provider still honours the token is not a
 *   revocation, it is forgetting. The provider is told first, wherever it offers a way to be told.
 *
 *   THE OPERATOR'S SWITCH IS ASKED HERE. Every use of a connected account, whoever started it (a
 *   request, the scheduler, the mail sender, the mail reader), takes its credential from
 *   ensureFreshCredential, so that is where connections.enabled stops them all. The connection stays
 *   as it is, and works again when the switch is on.
 *
 *   A RENEWAL WRITES ONLY OVER WHAT IT READ. The person may connect the account again while a
 *   renewal waits for the provider; their new sign-in stands, and the renewal's result is dropped.
 * @structure ensureFreshCredential · revocationOf · sendRevocation · revokeConnection
 * @usage import { ensureFreshCredential } from './refresh.js';
 * @version-history
 *   2026-12-30 — The provider's expires_in is read by expiryFrom, ten years at most (security review portion 98).
 *   2026-12-25 — The wait for another caller's renewal is ./renewal-wait.ts, shared with the MCP
 *     servers; it is as long as before (security review portion 58).
 *   2026-12-25 — revocationOf and sendRevocation are parts of their own, for the removal of a whole principal
 *     (end-at-provider.ts; security review, decisions of portions 53 and 54).
 *   v1.3.0 — 2026-12-25 — Security review portion 54: the operator's switch is asked here; a renewal
 *     and its refusal apply only to the credential they read; a disconnect is told to the provider
 *     with the app the account was connected with; the provider's answers are read under a limit.
 *   v1.2.0 — 2026-11-27 — A connection that now needs a new sign-in, and a removed one, are announced on
 *     the owner's `connections` live domain (live.ts), so the pages that list them update without asking.
 *   v1.1.0 — 2026-10-15 — A provider may renew further ahead than five minutes (refreshSkewMs), and
 *     Instagram renews by its own GET on the current token. Revocation sends the client in a Basic
 *     header for a provider whose token endpoint wants it there (Reddit, X).
 *   v1.0.0 — 2026-08-02 — TARGET-057 Phase 1c.
 */

import { safeFetch } from '../../utils/url-validator.js';
import { logger } from '../../utils/logger.js';
import { sealCredential, openCredential } from './credential.js';
import { findProvider, tokenRequest } from './providers.js';
import type { OutboundProvider } from './providers.js';
import { mintSession } from './attach.js';
import { renewInstagram } from './internal/social-finish.js';
import type { ConnectContext } from './oauth.js';
import { renewedElsewhere } from './renewal-wait.js';
import { markNeedsReauth, announceConnectionChange } from './live.js';
import { forgetRemovedDelegations } from './delegation-binding.js';
import { PROVIDER_ANSWER_MAX_BYTES } from './internal/publish-answers.js';
import { readJson } from '../../utils/read-capped.js';
import { expiryFrom } from '../../utils/expiry.js';
import type { ConnectionCredential, ConnectionRecord } from '../../models/connection-schemas.js';

/** Refresh this far ahead of expiry, so a long upload does not start on a token about to die. */
const REFRESH_SKEW_MS = 5 * 60 * 1000;

/** A claim older than this is treated as abandoned — a crash mid-refresh must not wedge a connection. */
const CLAIM_STALE_MS = 60 * 1000;

export type FreshResult =
  | { ok: true; credential: ConnectionCredential; connection: ConnectionRecord }
  | { ok: false; code: string; reason: string };

function needsRefresh(c: ConnectionRecord, providers: OutboundProvider[]): boolean {
  // null expiry is a provider that does not expire tokens, not an unknown. Treating it as expired
  // would refresh a Mastodon connection forever, using a refresh token it does not have.
  if (!c.expiresAt) return false;
  // A provider may renew further ahead than the default (Instagram: a week before its 60 days end).
  const skew = findProvider(providers, c.provider)?.refreshSkewMs ?? REFRESH_SKEW_MS;
  return new Date(c.expiresAt).getTime() - Date.now() < skew;
}

const UNREADABLE: FreshResult = { ok: false, code: 'UNREADABLE', reason: 'stored credential cannot be read; reconnect this account' };

/**
 * The connection as it stands now, for a renewal whose result no longer applies: the account was
 * connected again, renewed by another process, or removed, while this one waited for the provider.
 */
async function asItStands(ctx: ConnectContext, connectionId: string): Promise<FreshResult> {
  const conn = await ctx.storage.getConnection(connectionId);
  if (!conn) return { ok: false, code: 'NOT_FOUND', reason: 'no such connection' };
  if (conn.status !== 'active') {
    return { ok: false, code: 'NEEDS_REAUTH', reason: conn.lastError ?? 'this account needs to be reconnected' };
  }
  const credential = openCredential(conn.credential, ctx.key);
  return credential ? { ok: true, credential, connection: conn } : UNREADABLE;
}

/** Store what a renewal of `conn` minted, unless its credential is no longer the stored one. */
async function storeRenewed(
  ctx: ConnectContext, conn: ConnectionRecord, next: ConnectionCredential, expiresAt: string | null,
): Promise<FreshResult> {
  const applied = await ctx.storage.updateConnectionCredential(
    conn.id, sealCredential(next, ctx.key), expiresAt, undefined, undefined, conn.credential,
  );
  if (!applied) return asItStands(ctx, conn.id);
  return { ok: true, credential: next, connection: (await ctx.storage.getConnection(conn.id)) ?? conn };
}

/** The renewal of `conn` was refused for good: mark it, unless another credential is stored by now. */
async function refused(ctx: ConnectContext, conn: ConnectionRecord, why: string, answer: FreshResult): Promise<FreshResult> {
  return await markNeedsReauth(ctx.storage, conn, why) ? answer : asItStands(ctx, conn.id);
}

/**
 * A credential that will still be valid when it is used.
 *
 * Returns a failure rather than throwing for every expected outcome — a dead refresh token, a
 * missing key, a provider that is gone — because every caller has to show the owner something, and
 * an exception at this depth surfaces as a 500 in whatever background job touched it first.
 */
export async function ensureFreshCredential(
  ctx: ConnectContext, connectionId: string,
): Promise<FreshResult> {
  if (ctx.config.connectionsEnabled === false) {
    return {
      ok: false, code: 'CONNECTIONS_DISABLED',
      reason: 'outbound connections are switched off on this node (AIMEAT_CONNECTIONS_ENABLED); this account works again when the operator switches them on',
    };
  }
  let conn = await ctx.storage.getConnection(connectionId);
  if (!conn) return { ok: false, code: 'NOT_FOUND', reason: 'no such connection' };
  if (conn.status === 'revoked') return { ok: false, code: 'REVOKED', reason: 'this connection was revoked' };

  if (!needsRefresh(conn, ctx.providers)) {
    const credential = openCredential(conn.credential, ctx.key);
    if (!credential) {
      // Unreadable ciphertext is a rotated key or a restored backup. The honest thing to tell the
      // owner is "reconnect", so the connection is parked rather than the request 500ing.
      await markNeedsReauth(ctx.storage, conn, 'stored credential cannot be read');
      return UNREADABLE;
    }
    return { ok: true, credential, connection: conn };
  }

  const won = await ctx.storage.claimConnectionRefresh(conn.id, CLAIM_STALE_MS);
  if (!won) {
    // Someone else is refreshing. Wait for their result instead of racing them into the failure
    // this whole mechanism exists to prevent.
    const { id } = conn;
    const seen = await renewedElsewhere(async (): Promise<FreshResult | undefined> => {
      const latest = await ctx.storage.getConnection(id);
      if (!latest) return { ok: false, code: 'NOT_FOUND', reason: 'no such connection' };
      if (latest.status === 'needs_reauth') {
        return { ok: false, code: 'NEEDS_REAUTH', reason: latest.lastError ?? 'this account needs to be reconnected' };
      }
      if (needsRefresh(latest, ctx.providers)) return undefined;
      const credential = openCredential(latest.credential, ctx.key);
      if (!credential) return { ok: false, code: 'UNREADABLE', reason: 'stored credential cannot be read' };
      return { ok: true, credential, connection: latest };
    });
    return seen ?? { ok: false, code: 'REFRESH_BUSY', reason: 'another refresh is still running; try again' };
  }

  try {
    // Re-read under the claim: the winner may have been queued behind a refresh that already
    // finished, and refreshing again would burn a token that was just issued.
    conn = (await ctx.storage.getConnection(conn.id)) ?? conn;
    if (!needsRefresh(conn, ctx.providers)) {
      const credential = openCredential(conn.credential, ctx.key);
      if (!credential) return { ok: false, code: 'UNREADABLE', reason: 'stored credential cannot be read' };
      return { ok: true, credential, connection: conn };
    }
    return await performRefresh(ctx, conn);
  } finally {
    await ctx.storage.releaseConnectionRefresh(conn.id);
  }
}

/** The exchange itself. Only ever runs inside a held claim. */
/**
 * The client that must speak for THIS connection, which is the one that issued its token.
 *
 * A refresh token belongs to the client that minted it. Renewing with a different client is an
 * invalid_grant that names nothing, arriving hours after everything appeared to work and looking
 * exactly like a revoked account. So the order here is not a preference, it is a correctness rule:
 *
 *   * `providerClientId` set means a principal brought their own app. That row, or nothing. Falling
 *     back to the node's client here would produce precisely the unreadable failure above, and it
 *     would also mean quietly using a different application than the person consented to.
 *   * An instance-scoped connection finds its registration by (provider, instance), which is where
 *     it was minted.
 *   * Otherwise the node's configured client, which is what minted every other connection.
 */
async function clientThatIssued(
  ctx: ConnectContext,
  provider: OutboundProvider,
  conn: ConnectionRecord,
): Promise<{ clientId: string; clientSecret: string; tenant: string | null } | { error: string }> {
  if (conn.providerClientId) {
    const own = await ctx.storage.getProviderClientById(conn.providerClientId);
    if (!own) {
      return { error: 'the app this connection was made with is gone; reconnect it' };
    }
    const secret = openCredential(own.clientSecret, ctx.key);
    if (!secret) return { error: 'the app credentials this connection was made with cannot be read' };
    // The tenant comes from the SAME row as the credentials, for the same reason the credentials do:
    // a renewal against a different directory than the one that issued the token is an invalid_grant
    // nobody can read, hours later, indistinguishable from a revoked account.
    return { clientId: own.clientId, clientSecret: secret.accessToken, tenant: own.tenant ?? null };
  }
  if (provider.instanceScoped) {
    const pc = conn.instance
      ? await ctx.storage.getProviderClient(provider.id, conn.instance)
      : undefined;
    if (!pc) return { error: 'no client registration for this instance' };
    const secret = openCredential(pc.clientSecret, ctx.key);
    if (!secret) return { error: 'the stored registration for this instance cannot be read' };
    return { clientId: pc.clientId, clientSecret: secret.accessToken, tenant: null };
  }
  if (!provider.client) return { error: 'no client credentials for this provider' };
  return { clientId: provider.client.id, clientSecret: provider.client.secret, tenant: null };
}

async function performRefresh(ctx: ConnectContext, conn: ConnectionRecord): Promise<FreshResult> {
  const current = openCredential(conn.credential, ctx.key);
  if (!current) {
    return refused(ctx, conn, 'stored credential cannot be read', UNREADABLE);
  }
  const provider = findProvider(ctx.providers, conn.provider);
  if (!provider) {
    return { ok: false, code: 'PROVIDER_GONE', reason: 'that provider is no longer configured on this server' };
  }

  // BEFORE the refresh-token guard below, and that order is load-bearing: a session-shaped
  // credential whose refresh token is gone can still be re-minted from the stored secret, and
  // checking for a refresh token first would park exactly the connection that has a second chance.
  if (current.shape === 'session') return refreshSession(ctx, conn, current);

  // Instagram renews by presenting the CURRENT token to its own GET; there is no refresh token.
  // Before the guard below for the same reason as the session branch: it has a way to renew that
  // the refresh-token check would not see.
  if (provider.id === 'instagram') return refreshInstagram(ctx, conn, current);

  if (!current.refreshToken) {
    // An expiring token with no way to renew it. Google does this when access_type=offline was
    // missing, and the connection is genuinely finished — say so instead of retrying forever.
    return refused(ctx, conn, 'no refresh token; reconnect this account',
      { ok: false, code: 'NEEDS_REAUTH', reason: 'this account needs to be reconnected' });
  }

  // The client comes FIRST now, because the token endpoint depends on it: a Microsoft app registered
  // in one directory has its own authorize and token URLs, and building them before knowing which
  // app issued the token would renew against the wrong directory.
  const client = await clientThatIssued(ctx, provider, conn);
  if ('error' in client) return { ok: false, code: 'CLIENT_UNAVAILABLE', reason: client.error };

  const endpoints = provider.endpoints(conn.instance, client.tenant);
  if (!endpoints) {
    return { ok: false, code: 'PROVIDER_GONE', reason: 'that provider is no longer configured on this server' };
  }

  // Same builder as the first exchange. A refresh that authenticated differently from the exchange
  // is a connection that links successfully and then cannot renew -- visible only hours later.
  const req = tokenRequest(provider, client, {
    grant_type: 'refresh_token',
    refresh_token: current.refreshToken,
  });

  let res: Response;
  try {
    res = await safeFetch(endpoints.token, {
      method: 'POST',
      headers: req.headers,
      body: req.body,
      signal: AbortSignal.timeout(20_000),
    });
  } catch (err) {
    // A network failure is NOT a dead token. Leaving the status alone means the next attempt tries
    // again; parking it here would make an outage at the provider look like a revoked account.
    return { ok: false, code: 'REFRESH_UNREACHABLE', reason: `could not reach the provider: ${(err as Error).message}` };
  }

  if (!res.ok) {
    // 4xx from a token endpoint means the grant is gone: revoked at the provider, expired past its
    // limit, or a testing-mode token past its seven days. That IS a reconnect.
    if (res.status >= 400 && res.status < 500) {
      return refused(ctx, conn, 'the provider no longer accepts this authorization',
        { ok: false, code: 'NEEDS_REAUTH', reason: 'this account needs to be reconnected' });
    }
    return { ok: false, code: 'REFRESH_FAILED', reason: `the provider failed the refresh (HTTP ${res.status})` };
  }

  const json = await readJson(res, PROVIDER_ANSWER_MAX_BYTES).catch((err: unknown) => {
    // A 200 that is not JSON is a different fault from a 200 whose JSON lacks access_token, and both
    // end at the same message below. Logged so the two can be told apart in production.
    logger.warn('connections: refresh response was unparseable', {
      connectionId: conn.id, provider: conn.provider, error: String(err),
    });
    return null;
  }) as { access_token?: unknown; refresh_token?: unknown; expires_in?: unknown } | null;
  const accessToken = typeof json?.access_token === 'string' ? json.access_token : '';
  if (!accessToken) return { ok: false, code: 'REFRESH_FAILED', reason: 'the provider returned no access token' };

  const next: ConnectionCredential = {
    shape: current.shape,
    accessToken,
    // A refresh response that omits refresh_token means "keep using the one you have". Dropping it
    // here would leave the connection unable to renew again, one refresh from now.
    ...(typeof json?.refresh_token === 'string' ? { refreshToken: json.refresh_token } : current.refreshToken ? { refreshToken: current.refreshToken } : {}),
    ...(current.extra ? { extra: current.extra } : {}),
  };
  return storeRenewed(ctx, conn, next, expiryFrom(json?.expires_in));
}

/**
 * Renew a session-shaped credential, with a fallback the OAuth path does not have.
 *
 * AT Proto refreshes by presenting the refresh token as a BEARER, not as a form field, which is why
 * this is a separate function rather than a parameter on the OAuth exchange. And when that is
 * refused — rotated away, expired, revoked — the stored app password can mint a fresh session. A
 * user who supplied a non-expiring secret should not be asked for it twice.
 */
async function refreshSession(
  ctx: ConnectContext, conn: ConnectionRecord, current: ConnectionCredential,
): Promise<FreshResult> {
  const pds = current.extra?.pds ?? '';
  if (current.refreshToken && pds) {
    try {
      const r = await safeFetch(`${pds}/xrpc/com.atproto.server.refreshSession`, {
        method: 'POST',
        headers: { Authorization: `Bearer ${current.refreshToken}` },
        signal: AbortSignal.timeout(15_000),
      });
      if (r.ok) {
        const j = await readJson(r, PROVIDER_ANSWER_MAX_BYTES).catch((err: unknown) => {
          logger.warn('connections: session refresh response was unparseable', {
            connectionId: conn.id, provider: conn.provider, error: String(err),
          });
          return null;
        }) as { accessJwt?: unknown; refreshJwt?: unknown } | null;
        const accessToken = typeof j?.accessJwt === 'string' ? j.accessJwt : '';
        if (accessToken) {
          const next: ConnectionCredential = {
            shape: 'session',
            accessToken,
            ...(typeof j?.refreshJwt === 'string' ? { refreshToken: j.refreshJwt } : current.refreshToken ? { refreshToken: current.refreshToken } : {}),
            ...(current.extra ? { extra: current.extra } : {}),
          };
          return await storeRenewed(ctx, conn, next, null);
        }
      }
    } catch (err) {
      // Not fatal and not final: the mint below is the second chance, and reaching it is the point.
      logger.warn('connections: session refresh failed; falling back to re-minting from the stored secret', {
        connectionId: conn.id, provider: conn.provider, error: String(err),
      });
    }
  }

  const secret = current.extra?.appPassword;
  const identifier = current.extra?.identifier;
  if (!secret || !identifier) {
    return refused(ctx, conn, 'the session expired and no stored secret can renew it',
      { ok: false, code: 'NEEDS_REAUTH', reason: 'this account needs to be connected again' });
  }

  const minted = await mintSession(conn.provider, { identifier, password: secret }, ctx.config.connectFakeBaseUrl);
  if ('error' in minted) {
    // The secret itself no longer works — revoked at the provider, or the account changed. That IS
    // a reconnect, and the reason is the one the owner can act on.
    return refused(ctx, conn, minted.error, { ok: false, code: 'NEEDS_REAUTH', reason: minted.error });
  }
  return storeRenewed(ctx, conn, minted.credential, minted.expiresAt);
}

/**
 * Renew an Instagram connection's 60-day token. A refused renewal is a reconnect only when Meta
 * refused the token itself (4xx); a network failure leaves the connection alone, so the next use
 * tries again while the old token is still valid.
 */
async function refreshInstagram(
  ctx: ConnectContext, conn: ConnectionRecord, current: ConnectionCredential,
): Promise<FreshResult> {
  let out: Awaited<ReturnType<typeof renewInstagram>>;
  try {
    out = await renewInstagram(current.accessToken);
  } catch (err) {
    return { ok: false, code: 'REFRESH_UNREACHABLE', reason: `could not reach Instagram: ${(err as Error).message}` };
  }
  if (!out.ok) {
    // An expired token cannot be renewed at all; one still inside its 60 days keeps working, so a
    // refusal while it is valid is reported without parking the connection.
    const expired = conn.expiresAt ? new Date(conn.expiresAt).getTime() <= Date.now() : false;
    if (out.status >= 400 && out.status < 500 && expired) {
      return refused(ctx, conn, out.reason,
        { ok: false, code: 'NEEDS_REAUTH', reason: 'this Instagram account needs to be connected again' });
    }
    if (!expired) {
      logger.warn('connections: Instagram renewal refused; the current token is still valid', {
        connectionId: conn.id, reason: out.reason,
      });
      return { ok: true, credential: current, connection: conn };
    }
    return { ok: false, code: 'REFRESH_FAILED', reason: out.reason };
  }
  const next: ConnectionCredential = { ...current, accessToken: out.accessToken };
  return storeRenewed(ctx, conn, next, out.expiresAt);
}

/** The request that ends a connection's access at its provider, ready to send. It holds the token: never stored or logged. */
export interface Revocation { connectionId: string; provider: string; url: string; headers: Record<string, string>; body: string }

/**
 * The revocation of `conn`, or null when the provider has no address for it or the stored credential
 * cannot be read. Built while the connection and its app registration are still stored, so a caller
 * that deletes both first can send it after.
 */
export async function revocationOf(ctx: ConnectContext, conn: ConnectionRecord): Promise<Revocation | null> {
  const provider = findProvider(ctx.providers, conn.provider);
  const credential = openCredential(conn.credential, ctx.key);
  // The app that issued the token speaks for it here as it does at a renewal: a provider refuses a
  // token presented by another app, and it would stay live there after the disconnect.
  const issuer = provider && credential && provider.endpoints(conn.instance)?.revoke
    ? await clientThatIssued(ctx, provider, conn) : null;
  const client = issuer && !('error' in issuer) ? issuer : null;
  const revokeUrl = provider?.endpoints(conn.instance, client?.tenant ?? null)?.revoke ?? null;

  if (!revokeUrl || !credential) return null;
  const body = new URLSearchParams({ token: credential.refreshToken ?? credential.accessToken });
  if (client) {
    body.set('client_id', client.clientId);
    body.set('client_secret', client.clientSecret);
  }
  const headers: Record<string, string> = {
    'Content-Type': 'application/x-www-form-urlencoded', ...(provider?.tokenHeaders ?? {}),
  };
  // A provider that wants its secret in a Basic header at the token endpoint wants it there at
  // the revocation endpoint too (Reddit, X); in the body it is a 401 and the token stays live.
  if (provider?.tokenAuth === 'basic' && client) {
    headers.Authorization = `Basic ${Buffer.from(`${client.clientId}:${client.clientSecret}`).toString('base64')}`;
    if (credential.refreshToken) body.set('token_type_hint', 'refresh_token');
  }
  return { connectionId: conn.id, provider: conn.provider, url: revokeUrl, headers, body: body.toString() };
}

/** Tell the provider. True only when it answered that the access ended. Never throws. */
export async function sendRevocation(r: Revocation, timeoutMs = 10_000): Promise<boolean> {
  try {
    const answer = await safeFetch(r.url, {
      method: 'POST',
      headers: r.headers,
      body: r.body,
      signal: AbortSignal.timeout(timeoutMs),
    });
    return answer.ok;
  } catch (err) {
    // NOT swallowed: the local removal is what the owner asked for and must happen whether or not the
    // provider is reachable, but a token still live at the provider is exactly the kind of thing an
    // operator needs to be able to find later. The answer reports it to the caller and this reports it
    // to the log.
    logger.warn('connections: provider revocation failed; the local credential is removed all the same', {
      connectionId: r.connectionId, provider: r.provider, error: String(err),
    });
    return false;
  }
}

/**
 * Revoke: tell the provider first where it offers a way to be told, then drop the credential.
 *
 * The provider call is best-effort and its failure does NOT stop the local removal. An owner who
 * asked to disconnect an account must end up disconnected even when the provider is down; the
 * alternative is a button that sometimes silently does nothing.
 */
export async function revokeConnection(
  ctx: ConnectContext, connectionId: string,
): Promise<{ ok: true; toldProvider: boolean } | { ok: false; code: string; reason: string }> {
  const conn = await ctx.storage.getConnection(connectionId);
  if (!conn) return { ok: false, code: 'NOT_FOUND', reason: 'no such connection' };

  const revocation = await revocationOf(ctx, conn);
  const toldProvider = revocation ? await sendRevocation(revocation) : false;

  await ctx.storage.deleteConnection(conn.id);
  await forgetRemovedDelegations(ctx.storage, ctx.config.nodeId);
  announceConnectionChange(conn.principal);
  return { ok: true, toldProvider };
}
