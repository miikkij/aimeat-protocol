/**
 * @file src/services/account/verification-history.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person's identity verifications as a history, and the record of to whom they gave one.
 *
 *   WHY. The account record holds one verification level and writes each new one over the last, with
 *   no time and no validity, so nothing could say how and when a person was verified on a given day.
 *   Customer due diligence needs exactly that (AMLR art. 22): each verification is kept here as its own
 *   entry (level, method, issuer, time), and a new one never replaces an old one.
 *
 *   AN OPERATOR'S CORRECTION ENDS WHAT WAS BEFORE IT. An operator lowers an account when its verification
 *   was wrong. The entries before that stay as history, and none of them is the person's identity any
 *   more: latestStrongVerification answers null until the person verifies again, and the verified name
 *   goes (services/account-facts/verified-name.ts). Until 2026-12-23 the older bank entry still went to a firm.
 *
 *   DISCLOSURES. When a person gives their verification to an organism (the KYC identify link), the
 *   gift is kept here too, so the person sees whom they gave it to. Withdrawing it later does not
 *   remove the organism's copy, which the law keeps (AMLR art. 77); the page says so.
 *
 *   Both live in the account's service namespace (services/service-records.ts): no memory route
 *   reaches them, and only this module writes them; the account's export carries them.
 * @structure VerificationEntry · Disclosure · recordVerification · readVerificationHistory ·
 *   latestStrongVerification · recordDisclosure · readDisclosures · eidasLevelOf · assuranceOf · withoutHash ·
 *   historyForExport
 * @version-history
 *   v1.3.0 — 2026-12-24 — An operator's entry carries the level before it (`previousLevel`), and the removal of
 *     the e-mail address is an entry too when it lowers the level (`cause`); that one ends no strong
 *     identification (Jouni, 2026-12-24). `assuranceFrom` says when the level is the operator's setting.
 *   v1.2.0 — 2026-12-23 — Security review portion 44: an entry carries the level the provider stated
 *     (`assurance`, `acr`), read with assuranceOf; an operator's entry below level 3 ends the strong ones
 *     before it and the verified name; an entry is added on the record's version, so two at the same
 *     moment are both kept; withoutHash for every answer.
 *   v1.1.0 — 2026-11-19 — The records live in the account's service namespace (serviceRecords), not under
 *     reserved prefixes of the account's own memory.
 *   v1.0.0 — 2026-11-19 — Initial (wish-kyc-aml-aimeatiin-suunnitelma-ja-design, platform part P3).
 */
import type { Storage } from '../../storage/interface.js';
import { serviceRecords } from '../service-records.js';
import { endVerifiedName } from '../account-facts/verified-name.js';

const MAX = 200;
const KEY = 'list';
/** The prefix of the history records in the accounts' service namespaces. */
export const HISTORY_PREFIX = 'identity-verifications.';

export type VerificationMethod = 'ftn' | 'eudiw' | 'operator' | 'email';
/** An eIDAS level of assurance. */
export type AssuranceLevel = 'low' | 'substantial' | 'high';

export interface VerificationEntry {
  at: string;
  /** The account's level after it (0 none, 1 email, 2 operator-confirmed, 3 strong electronic identification). */
  level: 0 | 1 | 2 | 3;
  method: VerificationMethod;
  issuer?: string;
  /** The claim names the credential carried (never their values). */
  attributes?: string[];
  /**
   * Tells two verifications apart without keeping the identity code or the credential: an HMAC with the
   * node's data key (identity-proof.ts identityHash). No answer returns it (withoutHash).
   */
  credentialHash?: string;
  /** The level of assurance the provider stated, and its own word for it. Absent when it stated none. */
  assurance?: AssuranceLevel;
  acr?: string;
  /** The level is the operator's setting for this provider, which stated none (eudiw.ftn_provider_levels). */
  assuranceFrom?: 'setting';
  /** Who recorded it: the person's own flow, or the operator who confirmed them. */
  by?: string;
  /** An operator's change by hand: the account's level just before it. Absent on entries from before 2026-12-24. */
  previousLevel?: 0 | 1 | 2 | 3;
  /** The level changed because the operator removed the e-mail address, not because a verification was judged. */
  cause?: 'email-cleared';
}

export interface Disclosure { at: string; organism: string; organismName: string; card: string; what: string[] }

interface List<T> { entries: T[] }
const parseList = <T>(v: unknown): List<T> => (v && typeof v === 'object' && Array.isArray((v as List<T>).entries) ? (v as List<T>) : { entries: [] });

/** The account's service namespace (services/service-records.ts): no memory route reaches these records. */
const history = (storage: Storage) => serviceRecords<List<VerificationEntry>>(storage, HISTORY_PREFIX, { parse: parseList<VerificationEntry> });
const disclosures = (storage: Storage) => serviceRecords<List<Disclosure>>(storage, 'identity-disclosures.', { parse: parseList<Disclosure> });

/**
 * The eIDAS level of assurance a method gives when its provider states none: FTN bank ID "substantial"
 * (Traficom's register says substantial or high per provider; substantial is the floor), the EU wallet
 * "high", an operator's confirmation or an e-mail "low". The account's numeric level 3 means strong
 * electronic identification, either of the first two.
 */
export function eidasLevelOf(method: VerificationMethod): AssuranceLevel {
  return method === 'eudiw' ? 'high' : method === 'ftn' ? 'substantial' : 'low';
}

/** The level of assurance of one verification: what its provider stated, else its method's floor. */
export function assuranceOf(entry: Pick<VerificationEntry, 'assurance' | 'method'>): AssuranceLevel {
  return entry.assurance ?? eidasLevelOf(entry.method);
}

/** An entry as every answer gives it: without the value that tells two verifications apart. */
export function withoutHash(entry: VerificationEntry): Omit<VerificationEntry, 'credentialHash'> {
  const rest = { ...entry };
  delete rest.credentialHash;
  return rest;
}

/** The value of a history record for the account's data export: every entry without its hash. */
export function historyForExport(key: string, value: unknown): unknown {
  return key === `${HISTORY_PREFIX}${KEY}` ? { entries: parseList<VerificationEntry>(value).entries.map(withoutHash) } : value;
}

/**
 * Whether an entry ends the identity before it: the operator set the account below a strong identification. A
 * removed e-mail address says nothing about a bank identification, so that entry ends none.
 */
const ends = (e: Pick<VerificationEntry, 'method' | 'level' | 'cause'>): boolean => e.method === 'operator' && e.level < 3 && e.cause === undefined;

export async function recordVerification(storage: Storage, ghii: string, entry: Omit<VerificationEntry, 'at'> & { at?: string }): Promise<void> {
  const e: VerificationEntry = { ...entry, at: entry.at ?? new Date().toISOString() };
  await history(storage).update(ghii, KEY, (live) => ({ entries: [...(live?.entries ?? []), e].slice(-MAX) }));
  if (ends(e)) await endVerifiedName(storage, ghii);
}

export async function readVerificationHistory(storage: Storage, ghii: string): Promise<VerificationEntry[]> {
  return ((await history(storage).get(ghii, KEY)) ?? { entries: [] }).entries;
}

/** The newest strong verification (FTN or EU wallet), or null: none, or the operator lowered the account after it. */
export async function latestStrongVerification(storage: Storage, ghii: string): Promise<VerificationEntry | null> {
  const list = await readVerificationHistory(storage, ghii);
  for (let i = list.length - 1; i >= 0; i--) {
    if (list[i].method === 'ftn' || list[i].method === 'eudiw') return list[i];
    if (ends(list[i])) return null;
  }
  return null;
}

export async function recordDisclosure(storage: Storage, ghii: string, d: Disclosure): Promise<void> {
  await disclosures(storage).update(ghii, KEY, (live) => ({ entries: [...(live?.entries ?? []), d].slice(-MAX) }));
}

export async function readDisclosures(storage: Storage, ghii: string): Promise<Disclosure[]> {
  return ((await disclosures(storage).get(ghii, KEY)) ?? { entries: [] }).entries;
}
