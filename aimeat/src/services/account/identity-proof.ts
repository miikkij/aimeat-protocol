/**
 * @file src/services/account/identity-proof.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an identity verification proved, and how it reaches the account: the one writer behind
 *   the bank sign-in (FTN) and the EU wallet (routes/verification.ts).
 *
 *   WHOSE IDENTITY IT IS. A round is opened by the account holder and finished at a bank or in a wallet,
 *   and the callback carries no session. So whoever finished it had their identity written to the account
 *   that opened it, also when that was somebody else who sent them the address (security review portion
 *   44, F-ec85c03218). Now a bank round writes at the callback only in the browser that opened it (its
 *   cookie, middleware/oauth-round-cookie.ts). Every other finish, and every wallet callback, which has
 *   no browser of ours in it, is kept here for a few minutes under a code given only to the one who
 *   finished; it is written when that person sends the code signed in to the account that opened the
 *   round (finishPendingProof). An address opened on another device therefore still works for its owner.
 *
 *   THE LEVEL IS WHAT THE PROVIDER SAID. The bank's token may name its level of assurance (`acr`). A low
 *   one is no strong electronic identification and is refused; a substantial or a high one is recorded as
 *   such. A bank that states none has the level the operator set for that provider (eudiw.ftn_provider_levels,
 *   assuranceOfBank), and without a setting the floor of the method (eidasLevelOf: the act 617/2009, section 2
 *   paragraph 1 and section 8, asks at least substantial of a strong electronic identification). The words it
 *   sent are recorded too. A level of the provider's test service proves nothing about a person, because anybody
 *   gets test credentials, so it is refused before all of this unless the operator allows it on a test server
 *   (eudiw.ftn_test_provider, isTestAcr; Jouni, 2026-12-24).
 *
 *   THE IDENTITY CODE is never kept. `credentialHash` tells two verifications apart and is an HMAC with
 *   the node's data key (its pseudonym key on a node without one): a Finnish identity code has some tens
 *   of millions of values in a century, so a plain hash of one gives the code away to anybody who reads
 *   it (F-6f5e6dafa4). No answer returns it. The values stored before are turned into the keyed form at
 *   start, which needs only the old hash.
 * @structure IdentityProof · assuranceOfAcr · isTestAcr · assuranceOfBank · identityHash · writeIdentityProof · keepPendingProof ·
 *   openedByThisAccount · finishPendingProof · levelOfProof · rekeyIdentityHashesOnce
 * @usage
 *   await writeIdentityProof(storage, ghii, proof);
 *   const code = await keepPendingProof(storage, round, proof, back);
 *   const out = await finishPendingProof(storage, owner, code);
 * @version-history
 *   2026-12-30 — rekeyIdentityHashesOnce reads the histories the node keeps, in the service namespaces, and
 *     passes over an entry that is none (security review portion 98).
 *   2026-12-26 — assuranceOfAcr reads the level of a scheme that is not notified to the EU, so the level
 *     the bank named decides and not the operator's setting (security review portion 77).
 *   v1.2.0 — 2026-12-26 — writeIdentityProof stores all of a proof or none of it, and none when the account
 *     was erased since it was read (security review portion 66, F-b4a1c094fe).
 *   v1.1.0 — 2026-12-24 — A bank that states no level has the operator's setting for it, and isTestAcr
 *     names a level of a test service (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 44).
 */
import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import { ftnProviderLevel } from '../../config/ftn-provider-levels.js';
import type { GHIIRecord, Storage, VerificationNonceRecord } from '../../storage/interface.js';
import { listAllMemoryPages } from '../../storage/memory-pages.js';
import { logger } from '../../utils/logger.js';
import { SERVICE_NAMESPACE_PREFIX } from '../../utils/service-namespace.js';
import { recordAdult } from '../account-facts/adult-assurance.js';
import { pseudonymKey } from '../security/pseudonym-key.js';
import { getEncryptionKey } from '../encryption.js';
import { claimOnceOnlyStep } from '../once-only-step.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { recordVerifiedName } from '../account-facts/verified-name.js';
import { AccountGoneError, accountsNow } from './late-write.js';
import { isSameAccount } from './mark.js';
import { eidasLevelOf, HISTORY_PREFIX, recordVerification, type AssuranceLevel } from './verification-history.js';

/** What a verification proved, with nothing of its values but the name. */
export interface IdentityProof {
  method: 'ftn' | 'eudiw';
  issuer: string;
  /** The claim names the credential carried. */
  attributes: string[];
  /** identityHash() of the identity code or the credential; absent when the token carried none. */
  credentialHash?: string;
  /** The given and family name, or null when it carried none. */
  name: string | null;
  adult: boolean;
  /** The level the provider stated, and its own word for it. */
  assurance?: AssuranceLevel;
  acr?: string;
  /** The level is the operator's setting, because the provider stated none. */
  assuranceFrom?: 'setting';
}

/** Minutes a finished check waits for its account holder. */
const PENDING_MS = 15 * 60_000;
const KEYED = 'hmac-sha256:';

/**
 * The eIDAS level an OIDC `acr` value names, or null for a value that names none. Read: the eIDAS
 * regulation's own URIs (http://eidas.europa.eu/LoA/substantial), the same for a scheme its country has
 * not notified to the EU (http://eidas.europa.eu/LoA/NotNotified/substantial), and the Finnish Trust
 * Network's (http://ftn.ficora.fi/2017/loa2, loa3; loatest2, loatest3 in the test environment).
 */
export function assuranceOfAcr(acr: unknown): AssuranceLevel | null {
  if (typeof acr !== 'string') return null;
  const eidas = /\/loa\/(?:notnotified\/)?(low|substantial|high)$/i.exec(acr.trim());
  if (eidas) return eidas[1]!.toLowerCase() as AssuranceLevel;
  const ftn = /\/loa(?:test)?([123])$/i.exec(acr.trim());
  return ftn ? ({ 1: 'low', 2: 'substantial', 3: 'high' } as const)[Number(ftn[1]) as 1 | 2 | 3] : null;
}

/** Whether an `acr` value is a level of the Finnish Trust Network's test environment (loatest1 to loatest3). */
export function isTestAcr(acr: unknown): boolean {
  return typeof acr === 'string' && /\/loatest\d+$/i.test(acr.trim());
}

/**
 * The level of a bank identification: what the bank stated, else the operator's setting for that bank. Neither:
 * an empty answer, and the entry counts with the method's floor, substantial (assuranceOf).
 */
export function assuranceOfBank(config: AimeatConfig, acr: unknown): Pick<IdentityProof, 'assurance' | 'assuranceFrom'> {
  const stated = assuranceOfAcr(acr);
  if (stated) return { assurance: stated };
  const set = ftnProviderLevel(config.ftnProviderLevels, config.ftnProviderUrl);
  return set ? { assurance: set, assuranceFrom: 'setting' } : {};
}

/** The keyed form of a plain sha256 (hex). The old stored values are exactly that, so they convert too. */
async function keyed(storage: Storage, config: AimeatConfig, sha256Hex: string): Promise<string> {
  const key = getEncryptionKey(config) ?? await pseudonymKey(storage, config.nodeId);
  return KEYED + createHmac('sha256', key).update(`identity-credential|${sha256Hex}`).digest('hex');
}

/** The value stored to tell two verifications apart: keyed, so it cannot be turned back by trying every code. */
export function identityHash(storage: Storage, config: AimeatConfig, value: string): Promise<string> {
  return keyed(storage, config, createHash('sha256').update(value).digest('hex'));
}

/**
 * Write what a verification proved onto the account: its level, its adult status, its name and its history.
 * All of it, or none: an account that was erased since `ghii` was read, or whose name another person has
 * registered since, throws AccountGoneError and nothing of the identity is stored under the name.
 */
export async function writeIdentityProof(storage: Storage, ghii: GHIIRecord, proof: IdentityProof): Promise<void> {
  const accounts = await accountsNow(storage, ghii.ghii);
  if (!await isSameAccount(storage, ghii.ghii, ghii.createdAt)) throw new AccountGoneError();
  await accounts.write(() => storeIdentityProof(storage, ghii, proof));
}

async function storeIdentityProof(storage: Storage, ghii: GHIIRecord, proof: IdentityProof): Promise<void> {
  const now = new Date().toISOString();
  await storage.updateGHII(ghii.ghii, {
    verificationLevel: 3,
    ...(proof.method === 'ftn' ? { ftnVerified: true } : {}),
    verifiedAttributes: proof.attributes,
    verificationIssuer: proof.issuer,
    verificationCredentialHash: proof.credentialHash ?? '',
    verificationMethod: 'eidas',
    updatedAt: now,
  });
  // Adult or not, from the attested claims of this round; the birth date is not kept.
  if (proof.adult) await recordAdult(storage, ghii.ghii, proof.method);
  // The name the verification proved, which a wallet signature's seal compares with (services/account-facts/verified-name.ts).
  if (proof.name) await recordVerifiedName(storage, ghii.ghii, proof.name, proof.method, now);
  // One more entry of the person's verification history, never over the last (customer due diligence).
  await recordVerification(storage, ghii.ghii, {
    at: now, level: 3, method: proof.method, issuer: proof.issuer, attributes: proof.attributes, by: ghii.ghii,
    ...(proof.credentialHash ? { credentialHash: proof.credentialHash } : {}),
    ...(proof.assurance ? { assurance: proof.assurance } : {}),
    ...(proof.assuranceFrom ? { assuranceFrom: proof.assuranceFrom } : {}), ...(proof.acr ? { acr: proof.acr } : {}),
  });
}

const codeState = (code: string): string => `identity-proof:${createHash('sha256').update(code).digest('hex')}`;

/**
 * Keep a finished check until its account holder sends the code. `back` is where the person goes after.
 * The code is answered to the one who finished the check and stored only as its hash.
 */
export async function keepPendingProof(
  storage: Storage, round: Pick<VerificationNonceRecord, 'owner' | 'createdAt'>, proof: IdentityProof, back = '',
): Promise<string> {
  const code = randomBytes(24).toString('base64url');
  const now = Date.now();
  await storage.createVerificationNonce({
    id: randomUUID(), owner: round.owner, type: 'identity_proof', state: codeState(code), nonce: '', redirectUri: back,
    payload: JSON.stringify({ proof, openedAt: round.createdAt }),
    createdAt: new Date(now).toISOString(), expiresAt: new Date(now + PENDING_MS).toISOString(),
  });
  return code;
}

export type FinishResult =
  | { ok: true; ghii: string; proof: IdentityProof; back: string }
  | { ok: false; status: 403 | 404 | 410; code: string; message: string };

/** Whether the account is the one that opened the round, and not a later one with the same name. */
export function openedByThisAccount(ghii: Pick<GHIIRecord, 'createdAt'>, openedAt: string): boolean {
  return !(Date.parse(ghii.createdAt) > Date.parse(openedAt));
}

/** Write a kept check to the account that opened its round, sent by that account's holder. */
export async function finishPendingProof(storage: Storage, owner: string, code: string): Promise<FinishResult> {
  const state = codeState(code);
  const row = await storage.getVerificationNonce(state);
  if (!row || row.type !== 'identity_proof' || Date.parse(row.expiresAt) < Date.now()) {
    return { ok: false, status: 404, code: 'IDENTITY_CHECK_NOT_FOUND', message: 'This identity check has expired or was saved already. Start the check again from your account.' };
  }
  if (row.owner !== owner) {
    return { ok: false, status: 403, code: 'IDENTITY_CHECK_OTHER_ACCOUNT', message: 'Another account started this identity check, so nothing was saved. If somebody sent you the address, do not go on: your identity would go to their account. If the other account is yours too, sign in to it and open this page again.' };
  }
  const { proof, openedAt } = JSON.parse(row.payload ?? '{}') as { proof: IdentityProof; openedAt: string };
  const ghii = await storage.getGHIIByOwner(owner);
  const gone = { ok: false, status: 404, code: 'IDENTITY_CHECK_NOT_FOUND', message: 'The account that started this identity check is not here any more.' } as const;
  if (!ghii || !openedByThisAccount(ghii, openedAt)) return gone;
  // The delete is the spend: of two requests with the same code exactly one writes.
  if (!(await storage.deleteVerificationNonce(state))) {
    return { ok: false, status: 410, code: 'IDENTITY_CHECK_NOT_FOUND', message: 'This identity check was saved already.' };
  }
  try {
    await writeIdentityProof(storage, ghii, proof);
  } catch (err) {
    if (err instanceof AccountGoneError) return gone;
    throw err;
  }
  return { ok: true, ghii: ghii.ghii, proof, back: row.redirectUri };
}

/** The level a check gives, for an answer. */
export function levelOfProof(proof: Pick<IdentityProof, 'assurance' | 'method'>): AssuranceLevel {
  return proof.assurance ?? eidasLevelOf(proof.method);
}

const REKEY_STEP = 'identity.credential-hash-keyed';
const PLAIN = /^[0-9a-f]{64}$/;
/** An entry of a history whose hash is still a plain one. The list holds whatever was stored in it. */
const hasPlainHash = (e: unknown): e is { credentialHash: string } => {
  const hash = (e as { credentialHash?: unknown } | null | undefined)?.credentialHash;
  return typeof hash === 'string' && PLAIN.test(hash);
};

/**
 * Turn the plain hashes stored before 2026-12-23 into the keyed form, once: on the account records and in
 * the verification histories. The keyed form is made from the old hash, so the identity code is not
 * needed. Answers how many values changed, or null when the step was done before.
 */
export async function rekeyIdentityHashesOnce(storage: Storage, config: AimeatConfig): Promise<number | null> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, REKEY_STEP);
  if (!claim) return null;
  try {
    let changed = 0;
    for (const g of await storage.listGHIIs()) {
      if (!PLAIN.test(g.verificationCredentialHash ?? '')) continue;
      await storage.updateGHII(g.ghii, { verificationCredentialHash: await keyed(storage, config, g.verificationCredentialHash!) });
      changed++;
    }
    // The histories are in the accounts' service namespaces, which only the node writes. A record of the
    // same name in an account's own memory is that account's.
    const { items } = await listAllMemoryPages(storage, { prefix: HISTORY_PREFIX, ownerPrefix: SERVICE_NAMESPACE_PREFIX, excludeVersionRows: true });
    for (const r of items) {
      await updateRecord(storage, r.ownerGaii, r.key, (v) => v as { entries?: unknown[] } | null, async (cur) => {
        if (!cur || !Array.isArray(cur.entries) || !cur.entries.some(hasPlainHash)) return UNCHANGED;
        const entries: unknown[] = [];
        for (const e of cur.entries) {
          if (!hasPlainHash(e)) { entries.push(e); continue; }
          entries.push({ ...e, credentialHash: await keyed(storage, config, e.credentialHash) });
          changed++;
        }
        return { ...cur, entries };
      }, { tag: 'identity', tags: r.tags });
    }
    await claim.finish({ at: new Date().toISOString(), changed });
    if (changed) logger.info(`Identity checks: ${changed} stored hash(es) of an identity code or credential are keyed now`);
    return changed;
  } catch (err) {
    await claim.release();
    throw err;
  }
}
