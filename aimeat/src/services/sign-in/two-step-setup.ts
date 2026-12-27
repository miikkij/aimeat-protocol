/**
 * @file src/services/sign-in/two-step-setup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The setup token of a required two-step enrolment (services/sign-in/sign-in-policy.ts). When a
 *   password or emailed-link sign-in would succeed for an account the policy covers and the account
 *   has no TOTP armed, the route opens no session: it answers 403 TWO_STEP_SETUP_REQUIRED with a
 *   setup token, and the person enrols at POST /v1/ghii/login/two-step/start and /finish
 *   (routes/ghii/login-two-step.ts).
 *
 *   THE TOKEN. 32 random bytes, base64url. Only its SHA-256 is stored, in the verification-nonce
 *   table under type `two_step_setup`, the shape the emailed link's second factor uses
 *   (routes/ghii/login-link-second-factor.ts). Ten minutes, bound to one account (the payload names
 *   it, and the routes take no account name), single purpose (the type), single use (finish deletes
 *   it, and only the request whose delete removed the row goes on). Start writes the pending secret,
 *   encrypted, into the payload; the nonce table has no update, so the row is written again under the
 *   same key with its first expiry.
 *   It ends when the account's credentials change (credentialStateOf; login-two-step.ts compares it), and
 *   the emailed link's second-factor ticket keeps the same hash.
 * @structure SETUP_TOKEN_TYPE · SETUP_TOKEN_TTL_MS · credentialStateOf() · SetupTicket · issueSetupToken() ·
 *   readSetupTicket() · storePendingSecret() · spendSetupTicket()
 * @usage const token = await issueSetupToken(storage, ghii, back);
 * @version-history
 *   2026-12-25 — The ticket keeps the account's credential state and ends with it, and storePendingSecret
 *     writes the row again only when its delete removed it (security review portion 53, F-6aac328512).
 *   v1.0.0 — 2026-11-02 — Initial (required two-step sign-in, IT review).
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type { Storage, GHIIRecord } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';

export const SETUP_TOKEN_TYPE = 'two_step_setup';
export const SETUP_TOKEN_TTL_MS = 10 * 60 * 1000;

/**
 * The credentials of an account as one hash: its password, its proven and its mail address, its armed
 * second factor, and the account itself (a name may be registered again). A ticket given after a password
 * or a link was checked keeps it, and a ticket whose hash is no longer the account's has ended: the
 * sign-in it carries on rests on a credential the account has replaced.
 */
export function credentialStateOf(rec: GHIIRecord): string {
  return createHash('sha256').update(JSON.stringify([
    rec.createdAt, rec.passwordHash ?? null, rec.emailHash ?? null, rec.notificationEmail ?? null,
    rec.totpEnabled ? rec.totpSecret ?? null : null,
  ])).digest('hex');
}

/** What a setup token carries. `back` is the checked return address of an emailed link, or null. */
export interface SetupTicket {
  key: string;
  owner: string;
  back: string | null;
  /** credentialStateOf() of the account when the ticket was made; empty never matches. */
  credentials: string;
  /** The secret start made, encrypted as setupTotp() encrypts it; absent until start runs. */
  pendingSecret?: string;
  expiresAt: string;
}

const tokenKey = (raw: string): string => createHash('sha256').update(raw).digest('hex');

/**
 * Make a setup token for this account and store its hash. Returns the raw token, given once. `ghii` is
 * the record the password or the link was checked against, so a password changed since then ends it.
 */
export async function issueSetupToken(storage: Storage, ghii: GHIIRecord, back: string | null = null): Promise<{ token: string; expiresAt: string }> {
  const raw = randomBytes(32).toString('base64url');
  const now = Date.now();
  const expiresAt = new Date(now + SETUP_TOKEN_TTL_MS).toISOString();
  await storage.createVerificationNonce({
    id: randomUUID(), owner: ghii.ownerName, type: SETUP_TOKEN_TYPE, state: tokenKey(raw), nonce: '', redirectUri: '',
    payload: JSON.stringify({ owner: ghii.ownerName, back, credentials: credentialStateOf(ghii) }),
    createdAt: new Date(now).toISOString(), expiresAt,
  });
  return { token: raw, expiresAt };
}

/**
 * The live ticket behind a raw token, or null for a token that is malformed, unknown, of another
 * type, or expired (an expired row is deleted here).
 */
export async function readSetupTicket(storage: Storage, raw: unknown): Promise<SetupTicket | null> {
  if (typeof raw !== 'string' || !/^[A-Za-z0-9_-]{43}$/.test(raw)) return null;
  const key = tokenKey(raw);
  const row = await storage.getVerificationNonce(key);
  if (!row || row.type !== SETUP_TOKEN_TYPE) return null;
  if (new Date(row.expiresAt).getTime() < Date.now()) {
    await storage.deleteVerificationNonce(key);
    return null;
  }
  let p: { owner?: unknown; back?: unknown; credentials?: unknown; pendingSecret?: unknown };
  try {
    p = JSON.parse(row.payload ?? '') as typeof p;
  } catch (err) {
    // A payload that does not parse is a ticket that does not exist; the row is this node's own, so say so.
    logger.warn('two-step-setup: a setup ticket payload did not parse and was read as none', { error: String(err) });
    return null;
  }
  if (typeof p.owner !== 'string' || !p.owner || p.owner !== row.owner) return null;
  return {
    key, owner: p.owner, back: typeof p.back === 'string' ? p.back : null, expiresAt: row.expiresAt,
    credentials: typeof p.credentials === 'string' ? p.credentials : '',
    ...(typeof p.pendingSecret === 'string' && p.pendingSecret ? { pendingSecret: p.pendingSecret } : {}),
  };
}

/**
 * Keep the secret start made in the ticket, under the same key and with the first expiry. False when
 * the ticket is gone: the row is written again only by the request whose delete removed it, so a ticket
 * that was spent in the meantime does not come back.
 */
export async function storePendingSecret(storage: Storage, ticket: SetupTicket, encryptedSecret: string): Promise<boolean> {
  const row = await storage.getVerificationNonce(ticket.key);
  if (!row || !await storage.deleteVerificationNonce(ticket.key)) return false;
  await storage.createVerificationNonce({
    ...row, id: randomUUID(),
    payload: JSON.stringify({ owner: ticket.owner, back: ticket.back, credentials: ticket.credentials, pendingSecret: encryptedSecret }),
  });
  return true;
}

/** Spend the ticket. True only for the request whose delete removed the row (single use under a race). */
export async function spendSetupTicket(storage: Storage, ticket: SetupTicket): Promise<boolean> {
  return !!(await storage.deleteVerificationNonce(ticket.key));
}
