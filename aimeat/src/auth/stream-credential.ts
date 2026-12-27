/**
 * @file src/auth/stream-credential.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The credential a long-lived connection was opened with, kept so the connection can ask
 *   later whether the node still honours it. A live event stream (routes/sse.ts) verifies its
 *   credential once, when its ticket is minted; this is the question it asks again while it runs, so
 *   a sign-out, a password change, a deleted agent, a revoked app grant or a deactivated account ends
 *   the stream (secaudit2026oct22, events-stream-outlives-revoked-credential). A token past its own
 *   expiry ends the stream too, as `expired`: the client opens a new one with its current token, as
 *   it does after any end (F-74bb309119; until 2026-12-14 such a stream ran until the client closed it).
 * @structure StreamCredential · streamCredentialOf(token) · StreamCredentialEnd ·
 *   streamCredentialEnd(storage, cred) · streamCredentialRevoked(storage, cred) · credentialHoldsFor(storage, token) ·
 *   bearerOf(header)
 * @usage
 *   const credential = await streamCredentialOf(bearerToken);         // at ticket mint
 *   const end = credential && await streamCredentialEnd(storage, credential);   // 'revoked' | 'expired' | null
 *   const holds = await credentialHoldsFor(storage, bearerOf(req.headers.authorization));   // a stream's rounds
 * @version-history
 *   v1.2.0 — 2026-12-16 — credentialHoldsFor and bearerOf: the A2A task stream and the AG-UI run ask
 *     the request's credential on every round (F-2f84610792, security review portion 21).
 *   v1.1.0 — 2026-12-14 — streamCredentialEnd: a JWT past its exp ends the connection as `expired`;
 *     streamCredentialRevoked answers true for either reason (F-74bb309119).
 *   v1.0.0 — 2026-10-25 — Initial (secaudit2026oct22).
 */
import type { Storage } from '../storage/interface.js';
import { verifyJWT, type VerifiedToken } from './jwt.js';
import { credentialRevoked } from './credential-revoked.js';
import { resolvePat, PAT_PREFIX } from '../services/owner/access-token.js';

/** The bearer value and, for a JWT, what it verified to when the connection opened. */
export interface StreamCredential {
  token: string;
  /** The verified claims of a JWT; absent for a personal access token, which storage answers for. */
  verified?: VerifiedToken;
}

/** The credential to keep for a connection opened with `token`, or null when it is neither kind. */
export async function streamCredentialOf(token: string | null | undefined): Promise<StreamCredential | null> {
  if (!token) return null;
  if (token.startsWith(PAT_PREFIX)) return { token };
  const verified = await verifyJWT(token);
  return verified ? { token, verified } : null;
}

/** Why a connection's credential no longer holds: revoked, or past its own expiry. */
export type StreamCredentialEnd = 'revoked' | 'expired';

/**
 * Whether the node has stopped honouring this credential, and why: a JWT past its `exp` is `expired`;
 * credentialRevoked() for a JWT (the token, its session, its app grant, its ecosystem app, its agent,
 * its account, a visitor's home peer) and, for a personal access token, whether it still resolves
 * (which reads its own expiry) are `revoked`. Null while it holds.
 */
export async function streamCredentialEnd(storage: Storage, cred: StreamCredential, now = Date.now()): Promise<StreamCredentialEnd | null> {
  if (!cred.verified) return (await resolvePat(storage, cred.token)) ? null : 'revoked';
  if (typeof cred.verified.exp === 'number' && cred.verified.exp * 1000 <= now) return 'expired';
  return (await credentialRevoked(cred.token, cred.verified)) ? 'revoked' : null;
}

/** Whether the node has stopped honouring this credential, for either reason (streamCredentialEnd). */
export async function streamCredentialRevoked(storage: Storage, cred: StreamCredential): Promise<boolean> {
  return (await streamCredentialEnd(storage, cred)) !== null;
}

/**
 * The question a long answer asks on each round, for the bearer `token` its request came with: does the
 * credential still hold (streamCredentialRevoked)? False when the token is neither a JWT that verifies
 * nor a personal access token. The A2A task stream and the AG-UI run ask it (F-2f84610792).
 */
export async function credentialHoldsFor(storage: Storage, token: string | null | undefined): Promise<() => Promise<boolean>> {
  const cred = await streamCredentialOf(token);
  return async () => !!cred && !(await streamCredentialRevoked(storage, cred));
}

/** The bearer value of an Authorization header, or null (the middleware reads no other place). */
export function bearerOf(header: string | string[] | undefined): string | null {
  return typeof header === 'string' && header.startsWith('Bearer ') ? header.slice(7) : null;
}
