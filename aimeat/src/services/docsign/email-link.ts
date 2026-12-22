/**
 * @file src/services/docsign/email-link.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A party with no account on this node accepts a signing request through a one-time
 *   link mailed to their email address: the party kind `email` and the method `link` of the signing
 *   service (records.ts, statement.ts). A customer accepting a quote is the first use
 *   (services/quotes/); a signing request made with `email_parties` is the general one.
 *
 *   WHAT THE ACCEPTANCE IS. The sealed statement says: this address (signer `email:<address>`)
 *   accepted this document at this time through an emailed link. Whoever could read that mailbox
 *   could accept. It is an electronic acceptance, NOT an advanced and NOT a qualified electronic
 *   signature, and no text a person reads may say or suggest otherwise. A stronger signature stays
 *   available to parties with an account (passkey, EU wallet).
 *
 *   THE LINK. A 256-bit random token, mailed once; the request keeps only its SHA-256, the time it
 *   was made and when it stops working. It is bound to one request and one party, works once
 *   (`usedAt`), and a new link for the same party replaces the old one. A wrong token, a used link,
 *   an expired link, a closed request and an unknown request answer the same refusal, so the answer
 *   says nothing about which of them it was.
 *
 *   LIMITS. Wrong tokens are counted per request and per client address (windowCounter
 *   'docsign-link'): ten in fifteen minutes stop both for the rest of the window. The routes add a
 *   per-address request limit (routes/docsign-link.ts).
 *
 *   The one verifier is openSigningLink: the credential strategy 'docsign-link'
 *   (auth/credential-strategies.ts) calls it, and nothing else decides whether a link opens.
 * @structure LINK_REFUSAL · createAcceptanceRequest · mintSigningLink · openSigningLink ·
 *   signByLink · linkCard · OpenedLink · LinkCard
 * @usage const { request, token } = await createAcceptanceRequest(ctx, ownerGhii, { title, document, email, expiresAt, subject });
 * @version-history
 *   v1.0.1 — 2026-12-22 — A party's address is checked by the shared isValidEmail, so a comma no longer
 *     sends the signing link to another address.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10, wish-tarjouksesta-maksuun-yhten-ketjuna).
 */
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { isValidEmail } from '../../utils/email-validator.js';
import { windowCounter } from '../ephemeral-claims.js';
import { sha256Hex, type Assurance } from './statement.js';
import {
  DocsignError, storeRequest, loadRequest, withRequestLock, writeRequest, sealInto, emailIdentity,
  type DocsignCtx, type DocSignRecord, type CreateInput, type SigningLink,
} from './records.js';

const TRIES = 10;
const TRIES_WINDOW_MS = 15 * 60 * 1000;
const tries = windowCounter('docsign-link');
const DEFAULT_LINK_DAYS = 30;

/** The one refusal of a link that opens nothing. */
export const LINK_REFUSAL = { status: 404, code: 'LINK_NOT_VALID', message: 'This link opens nothing: it is not right, it was already used, or its time has passed.' } as const;

/** An address a link can be mailed to, in its stored form; refused otherwise. */
export function checkedEmail(email: string): string {
  const e = String(email ?? '').trim().toLowerCase();
  if (e.length > 200 || !isValidEmail(e)) throw new DocsignError('INVALID_INPUT', 400, `"${String(email).slice(0, 80)}" is not an email address.`);
  return e;
}

/** A new one-time link for one email party of a request. The token is returned once and never stored. */
export async function mintSigningLink(ctx: DocsignCtx, id: string, identity: string, expiresAt?: string): Promise<{ token: string; link: SigningLink }> {
  return withRequestLock(id, async () => {
    const rec = await loadRequest(ctx, id);
    if (rec.state !== 'open') throw new DocsignError('NOT_OPEN', 409, `The request is ${rec.state}; no link can be made for it.`);
    if (!rec.parties.some((p) => p.identity === identity && p.kind === 'email')) throw new DocsignError('NOT_A_PARTY', 404, 'This request has no such email party.');
    if (rec.signatures[identity]) throw new DocsignError('ALREADY_SIGNED', 409, 'This party has already accepted.');
    const token = randomBytes(32).toString('base64url');
    const now = new Date();
    const link: SigningLink = {
      hash: sha256Hex(token), madeAt: now.toISOString(),
      expiresAt: expiresAt ?? new Date(now.getTime() + DEFAULT_LINK_DAYS * 86_400_000).toISOString(), usedAt: null,
    };
    rec.links = { ...(rec.links ?? {}), [identity]: link };
    await writeRequest(ctx, rec);
    return { token, link };
  });
}

export interface AcceptanceInput {
  title: string;
  message?: string | null;
  document: CreateInput['document'];
  email: string;
  name?: string | null;
  /** When the link stops working (ISO time). */
  expiresAt: string;
  subject: { kind: string; id: string };
}

/**
 * A request whose only party is an email address: the node's own services call this for an
 * acceptance a customer gives with no account (a quote). `ownerGhii` made it and reads it.
 */
export async function createAcceptanceRequest(ctx: DocsignCtx, ownerGhii: string, input: AcceptanceInput): Promise<{ request: DocSignRecord; token: string }> {
  const email = checkedEmail(input.email);
  const sha = input.document.sha256.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new DocsignError('INVALID_INPUT', 400, 'document.sha256 must be the 64-character hex SHA-256 of the file.');
  const request = await storeRequest(ctx, ownerGhii, true, {
    title: input.title, message: input.message ?? null, document: input.document, parties: [],
    emailParties: [{ email, name: input.name ?? null }], subject: input.subject,
  }, sha, []);
  const { token } = await mintSigningLink(ctx, request.id, emailIdentity(email), input.expiresAt);
  return { request, token };
}

/** What a verified link is: the request it opens and the party it was mailed to. */
export interface OpenedLink { requestId: string; party: string; email: string }

const sameHash = (a: string, b: string): boolean => {
  const x = Buffer.from(a, 'hex'), y = Buffer.from(b, 'hex');
  return x.length === y.length && x.length > 0 && timingSafeEqual(x, y);
};

/**
 * The one verifier of a signing link: does `token` open request `id` now? Every failure is the same
 * refusal (LINK_REFUSAL), except too many wrong tokens, which is 429 for the rest of the window.
 */
export async function openSigningLink(
  ctx: DocsignCtx, id: string, token: string, address: string,
): Promise<{ ok: true; link: OpenedLink } | { ok: false; status: number; code: string; message: string }> {
  const now = Date.now();
  const perRequest = await tries.read(`req:${id.slice(0, 64)}`);
  const perAddress = address ? await tries.read(`addr:${address}`) : null;
  const over = (c: { count: number; expiresAt: number } | null) => !!c && c.expiresAt > now && c.count >= TRIES;
  if (over(perRequest) || over(perAddress)) {
    return { ok: false, status: 429, code: 'TOO_MANY_TRIES', message: 'Too many tries with a link that does not open. Wait 15 minutes and try again.' };
  }
  const miss = async () => {
    await tries.bump(`req:${id.slice(0, 64)}`, { windowMs: TRIES_WINDOW_MS });
    if (address) await tries.bump(`addr:${address}`, { windowMs: TRIES_WINDOW_MS });
    return { ok: false as const, ...LINK_REFUSAL };
  };
  if (!token || token.length > 200 || !/^ds-[0-9a-f-]{36}$/.test(id)) return miss();
  let rec: DocSignRecord;
  try {
    rec = await loadRequest(ctx, id);
  } catch (err) {
    if (err instanceof DocsignError) return miss();
    throw err;
  }
  const offered = sha256Hex(token);
  const hit = Object.entries(rec.links ?? {}).find(([, l]) => sameHash(l.hash, offered));
  if (!hit) return miss();
  const [party, link] = hit;
  // The right token of a link that no longer opens: the same refusal, and no wrong-token count.
  if (rec.state !== 'open' || link.usedAt || Date.parse(link.expiresAt) < now || rec.signatures[party]) return { ok: false, ...LINK_REFUSAL };
  return { ok: true, link: { requestId: rec.id, party, email: party.replace(/^email:/, '') } };
}

/**
 * Seal the acceptance of the party a verified link names, and use the link up. Checked again under
 * the request's lock, so two presses of one link seal once: the second gets LINK_REFUSAL.
 */
export async function signByLink(ctx: DocsignCtx, opened: OpenedLink): Promise<DocSignRecord> {
  return withRequestLock(opened.requestId, async () => {
    const rec = await loadRequest(ctx, opened.requestId);
    const link = rec.links?.[opened.party];
    if (rec.state !== 'open' || !link || link.usedAt || Date.parse(link.expiresAt) < Date.now() || rec.signatures[opened.party]) {
      throw new DocsignError(LINK_REFUSAL.code, LINK_REFUSAL.status, LINK_REFUSAL.message);
    }
    link.usedAt = new Date().toISOString();
    // No identity check and no device check stand behind an emailed link: the assurance says so.
    const assurance: Assurance = { verificationLevel: 0, userVerified: null, principalKind: 'email' };
    return sealInto(ctx, rec, opened.party, 'link', { link: { email: opened.email, linkHash: link.hash, linkMadeAt: link.madeAt } }, assurance);
  });
}

/** What the link's holder is shown of the request before accepting. Never another party's identity. */
export interface LinkCard {
  id: string;
  title: string;
  message: string | null;
  document: { name: string; sha256: string; size: number };
  /** The address the link was mailed to: the holder's own. */
  email: string;
  expires_at: string;
  subject: { kind: string; id: string } | null;
}

export async function linkCard(ctx: DocsignCtx, opened: OpenedLink): Promise<LinkCard> {
  const rec = await loadRequest(ctx, opened.requestId);
  return {
    id: rec.id, title: rec.title, message: rec.message,
    document: { name: rec.document.name, sha256: rec.document.sha256, size: rec.document.size },
    email: opened.email, expires_at: rec.links?.[opened.party]?.expiresAt ?? '', subject: rec.subject ?? null,
  };
}
