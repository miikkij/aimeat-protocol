/**
 * @file src/services/docsign/statement.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an AIMEAT document signature IS, in bytes, so anyone can check one without
 *   this node: the signing intent a device or a key signs, the statement the node seals, and the
 *   checks that prove both.
 *
 *   THREE LAYERS, each checkable on its own:
 *   1. The document: its SHA-256. Whoever holds the file recomputes it.
 *   2. The signer's own act, one of:
 *      - passkey: a WebAuthn assertion whose challenge is the hash of the intent (request id,
 *        document hash, signer, nonce). The credential's public key travels with the signature, so
 *        the assertion re-verifies offline.
 *      - key: an Ed25519 signature with the principal's registered key over
 *        `aimeat-docsign:v1:{request}:{sha256}:{signer}`.
 *      - session: no device or key of the signer's own; the node's seal is the only evidence that
 *        this authenticated principal confirmed. The weakest of the three, and the report says so.
 *   3. The node's seal: an Ed25519 signature with the node key (published at /.well-known/aimeat)
 *      over the canonical statement (document, signer, time, method, assurance, and a hash of the
 *      evidence in 2). It fixes the time and the identity the node vouched for. Since 2026-12-03 the
 *      seal is hybrid: an ML-DSA-65 signature with the node's post-quantum key over the same bytes
 *      stands beside the Ed25519 one, and the seal is valid only when both verify, so it stays proof
 *      after Ed25519 can be broken (decision of 2026-12-03, "A post-quantum signature is Ed25519 and
 *      ML-DSA-65 side by side, both must verify"). A seal from before has the Ed25519 half only.
 *
 *   An AIMEAT signature is an electronic signature in the eIDAS sense (article 3(10)); with a
 *   passkey and a bank-verified identity it carries most of what an advanced one needs, but it is
 *   not a qualified signature, and nothing here says it is.
 * @structure SignIntent · SealedStatement · intentChallenge · keyMessage · sealStatement ·
 *   verifySeal · evidenceHash · canonicalJson
 * @usage const challenge = intentChallenge(intent);
 * @version-history
 *   v1.6.0 -- 2026-12-23 -- The caveat ISSUER_REVOCATION_UNKNOWN (security review portion 51).
 *   v1.5.0 -- 2026-12-05 -- Method `link` and the principal kind `email`: a party with no account accepts
 *     through a one-time link mailed to their address (NextGen 2026-12 #10).
 *   v1.4.0 -- 2026-12-03 -- Hybrid seals: Seal.pq, the ML-DSA-65 half; verifySeal requires it to verify
 *     when present (wish-docsign-statements-and-issued-credentials-signed-hybrid-ed25).
 *   v1.3.0 -- 2026-10-25 -- SealedStatement.certificate (a wallet signature's certificate subject and
 *     issuer) and the caveat NAME_NOT_VERIFIED (secaudit2026oct22, lead 3924).
 *   v1.2.0 -- 2026-10-25 -- SealedStatement.caveats: what the node could not establish when it sealed a
 *     wallet signature, first REVOCATION_UNKNOWN (secaudit2026oct22, lead 3895).
 *   v1.1.0 — 2026-10-25 — secaudit2026oct22: SealedStatement.test, set only for a wallet signature
 *     that chains to an EU reference-wallet test CA.
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 *   v1.1.0 — 2026-10-10 — Method eudi-wallet (wish-allekirjoitus-eudi-lompakolla).
 */
import { createHash } from 'node:crypto';
import { canonicalJson } from '../attestation/attestation.js';
import { sign, verify } from '../../auth/keypair.js';
import { deriveNodeMlDsaKey, mlDsaSign, mlDsaVerify, ML_DSA_65 } from '../../auth/node-pq-key.js';

export { canonicalJson };

/**
 * `eudi-wallet`: the person signed the PDF in an EU Digital Identity Wallet, which returned it with
 * a PAdES signature of its own (services/docsign/eudi.ts). The evidence names the signed file, the
 * certificate and the validation result; the signed file itself is the stronger proof.
 *
 * `link`: a party with no account on this node accepted through the one-time link the node mailed
 * to their email address (services/docsign/email-link.ts). The statement says exactly that: the
 * address (the signer is `email:<address>`), the time and the method. Whoever could read that
 * mailbox could accept, so it proves less than every other method: it is not an advanced and not a
 * qualified electronic signature, and no text shown to a person may say or suggest it is.
 */
export type SignMethod = 'passkey' | 'key' | 'session' | 'eudi-wallet' | 'link';

/** What a passkey ceremony signs: its hash is the WebAuthn challenge. */
export interface SignIntent {
  type: 'aimeat-docsign-intent/v1';
  request: string;
  document: string;
  signer: string;
  nonce: string;
}

export interface Assurance {
  /** The signer's identity check on this node: 0 none, 1 email, 2 bank ID or eIDAS, 3 EU wallet. */
  verificationLevel: number;
  /** The device checked the person (PIN, fingerprint, face). Passkey signatures only. */
  userVerified: boolean | null;
  /** The principal kind that signed: a person, an agent, an app, or an email address with no account here (method link). */
  principalKind: 'person' | 'agent' | 'app' | 'ecosystem' | 'email';
}

/** What the node seals. Canonical JSON of exactly this object is what the seal signature covers. */
export interface SealedStatement {
  type: 'aimeat-docsign/v1';
  node: string;
  request: string;
  title: string;
  document: { sha256: string; name: string; size: number };
  signer: string;
  signerName: string | null;
  signedAt: string;
  method: SignMethod;
  assurance: Assurance;
  /** SHA-256 of the canonical evidence (the passkey assertion or the key signature); null for session. */
  evidence: string | null;
  /**
   * Present, and true, only for a wallet signature whose certificate chains to an EU reference-wallet
   * test CA: a test with no legal effect. Absent on every other statement, so the canonical JSON of a
   * statement sealed before the field existed is unchanged and its seal still verifies.
   */
  test?: true;
  /**
   * What the node could not establish when it sealed this signature, each with its code and the
   * sentence a reader is shown (a wallet signature only, STATEMENT_CAVEATS). Absent when there is
   * none, so a statement sealed before the field existed keeps its canonical JSON and its seal.
   */
  caveats?: StatementCaveat[];
  /**
   * The certificate a wallet signature was made with: its subject and its issuer, so whoever checks
   * the seal sees whose certificate the node matched with the signer (a wallet signature only).
   * Absent on every other statement and on a wallet statement sealed before 2026-10-25.
   */
  certificate?: { subject: string; issuer: string | null };
  /**
   * The company this signer signs for, when the request names one and the signer is on its confirmed
   * list of signatories (services/docsign/internal/company-signing.ts). Absent on every other statement, so a
   * statement sealed before the field existed keeps its canonical JSON and its seal.
   */
  forCompany?: { name: string; businessId: string | null };
}

/** One recorded caveat of a sealed statement. */
export interface StatementCaveat { code: StatementCaveatCode; text: string }

export type StatementCaveatCode = 'REVOCATION_UNKNOWN' | 'ISSUER_REVOCATION_UNKNOWN' | 'NAME_NOT_VERIFIED';

/** The sentence each caveat is sealed with, in English, as the statement is. */
export const STATEMENT_CAVEATS: Record<StatementCaveatCode, string> = {
  REVOCATION_UNKNOWN: 'Whether the signing certificate had been revoked could not be established when this signature was sealed.',
  ISSUER_REVOCATION_UNKNOWN: 'Whether an authority that issued the signing certificate had been revoked could not be established when this signature was sealed.',
  NAME_NOT_VERIFIED: 'The name in the signing certificate was compared with the name the account holder gave on this server, which no identity verification has confirmed.',
};

/** A caveat with its sentence. */
export const caveat = (code: StatementCaveatCode): StatementCaveat => ({ code, text: STATEMENT_CAVEATS[code] });

export interface Seal {
  alg: 'Ed25519';
  /** The node's public key, base64 (raw 32 bytes): the same value /.well-known/aimeat publishes. */
  publicKey: string;
  signature: string;
  /**
   * The post-quantum half of a hybrid seal, from 2026-12-03: an ML-DSA-65 signature with the node's
   * ML-DSA-65 key (published in /.well-known/aimeat `public_keys` and did.json `#key-pq-1`) over the
   * same canonical statement. A seal made before has none and is checked by its Ed25519 half alone.
   */
  pq?: { alg: typeof ML_DSA_65; publicKey: string; signature: string };
}

export const sha256Hex = (data: string | Buffer): string => createHash('sha256').update(data).digest('hex');

/** The WebAuthn challenge for an intent: the SHA-256 of its canonical JSON. */
export function intentChallenge(intent: SignIntent): Uint8Array<ArrayBuffer> {
  const digest = createHash('sha256').update(canonicalJson(intent)).digest();
  const out = new Uint8Array(new ArrayBuffer(digest.length));
  out.set(digest);
  return out;
}

/** The exact string an Ed25519 key signs. */
export const keyMessage = (request: string, sha256: string, signer: string): string =>
  `aimeat-docsign:v1:${request}:${sha256}:${signer}`;

export const evidenceHash = (evidence: unknown): string | null => (evidence ? sha256Hex(canonicalJson(evidence)) : null);

/** A hybrid seal: the Ed25519 signature and, beside it, the ML-DSA-65 signature over the same bytes. */
export async function sealStatement(statement: SealedStatement, nodeKey: { publicKey: string; privateKey: string }): Promise<Seal> {
  const message = canonicalJson(statement);
  const pq = deriveNodeMlDsaKey(nodeKey.privateKey);
  return {
    alg: 'Ed25519', publicKey: nodeKey.publicKey, signature: await sign(nodeKey.privateKey, message),
    pq: { alg: ML_DSA_65, publicKey: pq.publicKey, signature: mlDsaSign(pq, message) },
  };
}

/**
 * The seal verifies with the keys it names: the Ed25519 half always, and the ML-DSA-65 half when the
 * seal has one, both over the same statement. A seal whose pq half is there and does not verify is
 * false, whatever its Ed25519 half says. Whether those keys are THE node's is the caller's question.
 */
export async function verifySeal(statement: SealedStatement, seal: Seal): Promise<boolean> {
  const message = canonicalJson(statement);
  if (seal.pq !== undefined) {
    if (seal.pq?.alg !== ML_DSA_65 || !mlDsaVerify(seal.pq.publicKey, message, seal.pq.signature)) return false;
  }
  try {
    return await verify(seal.publicKey, message, seal.signature);
  } catch {
    // eslint-disable-next-line aimeat/no-silent-catch -- a seal whose key or signature will not decode does not verify; false is the answer
    return false;
  }
}
