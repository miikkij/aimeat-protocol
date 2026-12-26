/**
 * @file src/services/docsign/internal/revocation-answer.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an OCSP response and a revocation list have in common: the shape of an answer
 *   about one certificate, the names and numbers that say which certificate it is about, and how long
 *   an answer speaks for the present.
 *
 *   ONLY "GOOD" GROWS OLD. A certificate that was revoked stays revoked, so an old answer that says
 *   so is used. One that says good speaks for its own thisUpdate: it is current until the nextUpdate it
 *   states, and after that only for a proven signing time it was made at or after.
 * @structure RevocationResult · reasonOf · certNames · normSerial · isoOrNull · staleness
 * @usage const why = staleness({ thisUpdate, nextUpdate }, cert, provenTime);
 * @version-history
 *   2026-12-23 — An answer whose dates cannot be read says nothing about now (security review portion 51,
 *     third round).
 *   v1.0.0 — 2026-12-23 — Initial: the shared parts moved from revocation.ts; staleness is new
 *     (security review portion 51, F-59641540b8).
 */
import { Certificate, CRLReasons } from '@peculiar/asn1-x509';
import { asType, berRoot, type Block } from './ber.js';
import { spendWork } from './check-budget.js';
import type { CertInfo } from './x509-info.js';

export interface RevocationResult {
  status: 'good' | 'revoked' | 'unknown' | 'unchecked';
  source: 'embedded-ocsp' | 'ocsp' | 'crl' | null;
  revokedAt: string | null;
  /** Why it was revoked, when the answer says so: the RFC 5280 name (`keyCompromise`, `superseded`). */
  reason?: string;
  /** When the answer was produced (OCSP thisUpdate, CRL thisUpdate). */
  producedAt: string | null;
  /** What was tried and why it did not answer, for the report. */
  notes: string[];
}

/** The `reason` field for a CRLReason code; no field when the answer states none this node knows. */
export function reasonOf(code: number | undefined): { reason?: string } {
  const text = code === undefined ? undefined : CRLReasons[code];
  return text ? { reason: text } : {};
}

/** The parts of a certificate a revocation answer names it by, as the certificate encodes them. */
export interface CertNames { subject: Buffer; issuer: Buffer; keyBits: Buffer; serial: Buffer }

const kids = (b: Block | undefined): Block[] => (b?.valueBlock?.value ?? []) as Block[];

const known = new WeakMap<CertInfo, CertNames>();

export function certNames(cert: CertInfo): CertNames {
  const before = known.get(cert);
  if (before) return before;
  spendWork(1_000);
  const root = berRoot(cert.der, true);
  const { tbsCertificate: tbs } = asType(root, Certificate);
  const fields = kids(kids(root)[0]);
  // tbsCertificate: [0] version (optional), serialNumber, signature, issuer, validity, subject, …
  const off = fields[0]?.idBlock.tagClass === 3 ? 1 : 0;
  const raw = (i: number) => Buffer.from(fields[off + i]!.valueBeforeDecodeView);
  const names: CertNames = {
    issuer: raw(2), subject: raw(4),
    keyBits: Buffer.from(tbs.subjectPublicKeyInfo.subjectPublicKey), serial: normSerial(tbs.serialNumber),
  };
  known.set(cert, names);
  return names;
}

/** A serial number without its leading zero bytes: the same number has one form. */
export function normSerial(b: ArrayBuffer | Buffer): Buffer {
  const bytes = Buffer.isBuffer(b) ? b : Buffer.from(b);
  let at = 0;
  while (at < bytes.length && bytes[at] === 0) at++;
  return bytes.subarray(at);
}

/** A date read from a file, or null when it is none: a structure may hold a date that no calendar has. */
export const isoOrNull = (d: Date): string | null => (Number.isNaN(d.getTime()) ? null : d.toISOString());

/** How far the clocks of a CA and of this node may differ. */
const CLOCK_SKEW_MS = 5 * 60_000;
const DAY_MS = 86_400_000;
/**
 * How long an answer that states no nextUpdate counts as current. A CA asks its own root about its
 * authorities a few times a year, about its customers at least daily.
 */
const UNDATED_DAYS = { holder: 7, authority: 366 };

/** Why an answer fetched now does not say how things are now, or null when it does. */
export function staleness(answer: { thisUpdate: Date; nextUpdate: Date | null }, cert: CertInfo, provenTime: Date | null): string | null {
  const now = Date.now();
  const made = answer.thisUpdate.getTime();
  if (Number.isNaN(made) || (answer.nextUpdate && !isoOrNull(answer.nextUpdate))) return 'the answer states a date that cannot be read';
  if (!(made <= now + CLOCK_SKEW_MS)) return 'the answer is dated in the future';
  if (provenTime && made >= provenTime.getTime()) return null;
  if (answer.nextUpdate) {
    return answer.nextUpdate.getTime() + CLOCK_SKEW_MS < now ? `the answer is from ${answer.thisUpdate.toISOString()} and a newer answer was due on ${answer.nextUpdate.toISOString()}` : null;
  }
  const days = cert.isCa ? UNDATED_DAYS.authority : UNDATED_DAYS.holder;
  return made + days * DAY_MS < now ? `the answer is from ${answer.thisUpdate.toISOString()} and does not say how long it holds` : null;
}
