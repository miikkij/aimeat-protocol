/**
 * @file src/services/account-facts/verified-name.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The name an identity verification proved for an account holder: the given and family
 *   names an EU Digital Identity Wallet presentation (routes/verification.ts, EUDIW) or a bank
 *   identification (FTN) carried, kept when the verification succeeds.
 *
 *   WHY. A wallet signature is sealed as account X only when the signing certificate's holder is the
 *   person behind X. The seal compared the certificate's name with the display name, which the
 *   account holder edits freely, so it vouched for a binding the node never established
 *   (secaudit2026oct22, docsign/eudi.ts:wallet-signer-bound-by-editable-display-name; developer
 *   decision 2026-10-25). The verified name is what the seal compares with now; an account without
 *   one still seals on its display name, and the sealed statement says the name was not verified.
 *
 *   THE RECORD. `identity.verified-name.current` under the account's GHII, private. `identity.verified-name.`
 *   is a service-owned prefix (utils/reserved-keys.ts): no memory route writes it, so neither the
 *   account holder nor an agent can change what the verification proved. Only the verification
 *   routes write it, straight to storage. It holds the name, the method and the time, nothing else
 *   (no birth date, no identity code).
 *
 *   ONE NAME, ONE VERIFICATION. The time is the verification's own, so a reader can tell whether the
 *   name belongs to the verification it is shown with (nameOfVerification). The name goes when the
 *   operator lowers the account (services/account/verification-history.ts).
 * @structure VERIFIED_NAME_KEY · VerifiedName · verifiedNameOfClaims · recordVerifiedName · endVerifiedName ·
 *   readVerifiedName · nameOfVerification · namesAgree · nameProven
 * @usage
 *   const name = verifiedNameOfClaims(claims); if (name) await recordVerifiedName(storage, ghii, name, 'ftn');
 *   const verified = await readVerifiedName(storage, signerGhii);
 * @version-history
 *   v1.1.0 -- 2026-12-23 -- Security review portion 44: the name carries its verification's time, is
 *     written on the record's version, and goes when the operator lowers the account; nameOfVerification
 *     and namesAgree for the identify link of customer due diligence.
 *   v1.0.0 -- 2026-10-25 -- Initial (secaudit2026oct22, lead 3924).
 */
import type { Storage } from '../../storage/interface.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

export const VERIFIED_NAME_KEY = 'identity.verified-name.current';

export interface VerifiedName {
  /** "Given Family", as the credential carried it. */
  name: string;
  method: 'eudiw' | 'ftn';
  verifiedAt: string;
}

const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** The name a verification's claims carry, or null when they carry no given or family name. */
export function verifiedNameOfClaims(claims: Record<string, unknown> | undefined | null): string | null {
  if (!claims) return null;
  const name = [text(claims.given_name), text(claims.family_name)].filter(Boolean).join(' ').slice(0, 200);
  return name || null;
}

/**
 * Keep the name a verification proved at `at`. Writes straight to storage: the prefix is service-owned.
 * A later verification's name is never replaced by an earlier one that was saved after it.
 */
export async function recordVerifiedName(
  storage: Storage, ownerGhii: string, name: string, method: VerifiedName['method'], at = new Date().toISOString(),
): Promise<void> {
  await updateRecord<VerifiedName | null>(storage, ownerGhii, VERIFIED_NAME_KEY, (v) => (v ?? null) as VerifiedName | null,
    (cur) => (cur && Date.parse(cur.verifiedAt) > Date.parse(at) ? UNCHANGED : { name, method, verifiedAt: at }),
    { tag: 'identity', tags: [] });
}

/** Remove the verified name: the operator lowered the account, so no verification vouches for it now. */
export async function endVerifiedName(storage: Storage, ownerGhii: string): Promise<void> {
  await storage.deleteMemory(ownerGhii, VERIFIED_NAME_KEY, ownerGhii);
}

/** How far the times of a verification's two records may differ: until 2026-12-23 each took its own. */
const SAME_VERIFICATION_MS = 60_000;

/** The name `verification` proved, or null when the kept name belongs to another verification or there is none. */
export function nameOfVerification(name: VerifiedName | null, verification: { method: string; at: string }): string | null {
  if (!name || name.method !== verification.method) return null;
  return Math.abs(Date.parse(name.verifiedAt) - Date.parse(verification.at)) <= SAME_VERIFICATION_MS ? name.name : null;
}

/**
 * Whether two names can be one person's: every word of the shorter one is in the longer one, two words at
 * least, letter case, accents and order aside. A bank gives every given name ("Matti Juhani Meikäläinen")
 * and a card often one, so a word more is no difference; a word that only each of them has is.
 */
export function namesAgree(a: string, b: string): boolean {
  const [short, long] = [nameWords(a), nameWords(b)].sort((x, y) => x.size - y.size);
  if (!short.size || (short.size === 1 && long.size > 1)) return false;
  return [...short].every(w => long.has(w));
}

const nameWords = (s: string, between = /[^\p{L}]+/u): Set<string> => new Set(s.normalize('NFD').replace(/\p{M}+/gu, '').toLowerCase().split(between).filter(Boolean));

/**
 * Whether `shown` says no more than the `proven` name: they agree, and every word shown was proven. A name
 * that somebody signs for as verified asks this; a title or a second name the holder added is not proven.
 */
export function nameProven(proven: string, shown: string): boolean {
  const wordsAndNumbers = /[^\p{L}\p{N}]+/u;
  const known = nameWords(proven, wordsAndNumbers);
  return namesAgree(proven, shown) && [...nameWords(shown, wordsAndNumbers)].every(w => known.has(w));
}

/** The verified name of `ownerGhii`, or null when no verification recorded one. */
export async function readVerifiedName(storage: Pick<Storage, 'getMemory'>, ownerGhii: string): Promise<VerifiedName | null> {
  const v = (await storage.getMemory(ownerGhii, VERIFIED_NAME_KEY))?.value as Partial<VerifiedName> | undefined;
  return v && typeof v.name === 'string' && v.name && (v.method === 'eudiw' || v.method === 'ftn') && typeof v.verifiedAt === 'string'
    ? { name: v.name, method: v.method, verifiedAt: v.verifiedAt } : null;
}
