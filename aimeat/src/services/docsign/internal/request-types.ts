/**
 * @file src/services/docsign/internal/request-types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a signing request and its signatures are as stored, and the signing service's own
 *   error. Moved out of records.ts unchanged, so the storage part (request-store.ts), the public
 *   lookup (public-lookup.ts) and records.ts share them without an import cycle; records.ts exports
 *   every name as before.
 * @structure DocsignCtx · PasskeyEvidence · KeyEvidence · WalletEvidence · LinkEvidence · SigningLink ·
 *   DocSignature · DocSignRecord · DocsignError
 * @usage import { DocsignError, type DocSignRecord } from './request-types.js';
 * @version-history
 *   2026-12-23 — SigningLink.earlier: the link a party holds stays valid until a newer one is mailed
 *     (security review portion 44: F-7417ed2473).
 *   v1.0.0 — 2026-12-23 — Initial: moved from records.ts (max-file-lines; security review portion 51).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { SignIntent, SealedStatement, Seal, StatementCaveat } from '../statement.js';
import type { CompanySigning } from './company-signing.js';

export interface DocsignCtx { storage: Storage; config: AimeatConfig }

export interface PasskeyEvidence {
  credentialId: string;
  /** COSE public key, base64url: the key the assertion verifies with, carried for offline checks. */
  publicKey: string;
  origin: string;
  intent: SignIntent;
  /** The WebAuthn assertion as the browser returned it (id, rawId, type, response). */
  assertion: Record<string, unknown>;
}

export interface KeyEvidence { publicKey: string; signature: string; message: string }

/** What an EU Digital Identity Wallet signature left behind (services/docsign/eudi.ts). */
export interface WalletEvidence {
  protocol: 'eudi-rqes-document-retrieval/1';
  clientId: string;
  signatureQualifier: string;
  /** The PDF the wallet was given: the request's document, or the latest signed version of it. */
  input: { sha256: string; size: number };
  /** The PDF the wallet returned, stored in the signer's own files. */
  signed: { sha256: string; size: number; owner: string; key: string };
  certificate: { subject: string; issuer: string | null; serialNumber: string | null; sha256: string | null };
  validation: { verdict: string; level: string; reasons: string[]; trustSource: string | null; test: boolean };
  /** The certificate's holder name matches the signer's display name on this node; null when it cannot be told. */
  nameMatches: boolean | null;
  /** What could not be established, sealed into the statement (statement.ts STATEMENT_CAVEATS). */
  caveats?: StatementCaveat[];
  /** Which name the certificate was matched with: the verified one, or the display name (eudi.ts walletNameBinding). */
  nameBasis?: 'verified' | 'display-name';
}

/** What an acceptance through a mailed one-time link left behind (services/docsign/email-link.ts). */
export interface LinkEvidence {
  /** The address the link was mailed to. */
  email: string;
  /** SHA-256 of the link's token: which link was used, without the token itself. */
  linkHash: string;
  linkMadeAt: string;
}

/** One party's one-time link: only the token's hash is kept. `earlier` is the link the party already holds, which opens until the mail with this one has left (email-link.ts confirmSigningLink). */
export interface SigningLink { hash: string; madeAt: string; expiresAt: string; usedAt: string | null; earlier?: { hash: string; madeAt: string; expiresAt: string } }

export interface DocSignature {
  statement: SealedStatement;
  seal: Seal;
  passkey?: PasskeyEvidence;
  key?: KeyEvidence;
  wallet?: WalletEvidence;
  link?: LinkEvidence;
}

export interface DocSignRecord {
  v: 1;
  id: string;
  state: 'open' | 'complete' | 'cancelled';
  title: string;
  message: string | null;
  /**
   * `source`: where the creator's own copy is, when the request was made from a stored file. The
   * file stays in its owner's files; this lets a wallet signature start without sending it again.
   */
  document: { sha256: string; name: string; size: number; mediaType: string | null; source?: { owner: string; key: string } };
  /** `kind: 'email'`: a party with no account here, identity `email:<address>`, who accepts through a mailed link. */
  parties: { identity: string; name: string | null; kind?: 'email' }[];
  /** The open one-time link of each email party, by party identity. */
  links?: Record<string, SigningLink>;
  /** What the request is about, when another service made it (a quote: { kind: 'quote', id }). */
  subject?: { kind: string; id: string };
  signatures: Record<string, DocSignature>;
  createdBy: string;
  createdAt: string;
  completedAt: string | null;
  cancelledAt: string | null;
  /**
   * The newest PDF a wallet returned for this request. A later wallet signer signs this one, so
   * every wallet signature lands in one file. Absent until the first wallet signature.
   */
  walletDocument?: { sha256: string; size: number; owner: string; key: string; name: string };
  /**
   * The last wallet answer this node refused, so the page and an AI can say why nothing was
   * signed. `rejectedKey` is the PDF the wallet returned, kept in the signer's files. Cleared by
   * the next wallet signature. Every party reads it, so `message` names no person (eudi.ts refuse).
   */
  walletLastAttempt?: { at: string; signer: string; code: string; message: string; rejectedKey?: string };
  /**
   * The company some of the parties sign for, and which of them (company-signing.ts). Absent on a
   * request where every party signs for themselves.
   */
  company?: CompanySigning;
}

export class DocsignError extends Error {
  constructor(public readonly code: string, public readonly status: number, message: string) { super(message); }
}
