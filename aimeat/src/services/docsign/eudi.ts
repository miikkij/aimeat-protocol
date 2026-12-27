/**
 * @file src/services/docsign/eudi.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Signing a PDF with an EU Digital Identity Wallet: this node is the relying party,
 *   the wallet makes the signature through its own qualified trust service provider, and this node
 *   needs no account at any provider. The person confirms in their own wallet; what comes back is
 *   the PDF with a PAdES signature in it, which the node checks, stores in the signer's own files
 *   and seals into the signing request (records.ts, method `eudi-wallet`).
 *
 *   THE PROTOCOL IS PRE-STANDARD, AND KEPT TO THIS FILE. The released EU reference wallet
 *   (Android) speaks the "Document Retrieval" flow of the CSC rQES work: a deep link
 *   `eudi-rqes://<host>?client_id=<host>&request_uri=<url>` names a signed request object; the
 *   wallet fetches it, downloads the document from the address in it, signs, and posts the signed
 *   PDF to `response_uri` as a form. ETSI TS 119 432 (OpenID4VP with QES transaction data) is
 *   meant to replace it, and national wallets will speak that one; when they do, it is a second
 *   adapter beside this one, and records.ts does not change. Field names and checks follow
 *   eudi-lib-jvm-rqes-csc-kt (RequestObjectValidator, DefaultResponseDispatcher) as of 2026-10.
 *
 *   TRUST. The request object is a JWS signed with this node's access certificate (ES256/384/512,
 *   the chain in `x5c`). The wallet checks that the certificate names this node and chains to an
 *   anchor it holds. A certificate naming the host (DNS:) gives `client_id_scheme` x509_san_dns
 *   and a response address per session; one naming an address (URI:https://aimeat.io, what the EU
 *   test registrar at registry.serviceproviders.eudiw.dev issues) gives x509_san_uri, and then the
 *   wallet answers at exactly that address, where the session is found by its state
 *   (walletClient, receiveWalletResponseByState). The operator names the PEM file in
 *   docsign.eudi_rp_credential.
 *
 *   NOTHING IS KEPT THAT THE REQUEST DID NOT ALREADY HOLD. The PDF lives in this process's memory
 *   for one wallet session (15 minutes), so the wallet can download it, and is then dropped; the
 *   node keeps hashes, as it does for every other signature. The signed PDF goes to the signer's
 *   own files, under their quota, and the request records its place and hash.
 *
 *   THREE PUBLIC ENDPOINTS, because the wallet carries no AIMEAT credentials: the request object,
 *   the document and the response. Each needs the session id (128 random bits); the document also
 *   needs its own token, and the response its `state`. A session serves one signature and closes.
 * @structure WalletStatus · walletStatus · startWalletSignature · walletSessionStatus ·
 *   WalletSession · WalletProof · walletSessionFor · anyOpenWalletSession · openWalletSessionByState ·
 *   walletRequestObject · walletDocument · receiveWalletResponse · answerWalletResponse ·
 *   receiveWalletResponseByState · walletClient · parseDocumentWithSignature · closeWalletSessionsOf
 * @usage const s = await startWalletSignature(ctx, caller, id, { bytes });
 * @version-history
 *   2026-12-26 -- anyOpenWalletSession(), which the answer routes ask before they read a form (security
 *     review portion 66, F-25a3943c5f).
 *   2026-12-23 -- The signer's account is read before the caller is checked, and a session whose signer was
 *     erased while it started is not kept. A PDF taken back takes its classification label with it
 *     (takeBackPdf; security review portion 51, change-prover).
 *   2026-12-23 -- A session signs only for the account it started with: the erasure of the signer closes it,
 *     and an answer that arrives later stores no file and no signature, also under a name somebody else
 *     has registered since (storeForSigner, closeWalletSessionsOf; security review portion 51, change-prover).
 *   2026-12-23 -- Security review portion 51. The returned PDF is the document plus one signature, by the
 *     change check of a validation (F-cd140caf91, C6); one answer per session, and the signed PDF of a
 *     stored signature is never removed (F-ea11a48833); one person keeps five sessions open and the
 *     node counts open ones only (F-8bda002788); the reason on the request names nobody
 *     (F-2cf221dc9d); an unexpected error closes the session with a fixed sentence (F-d0c8d2a44e); the
 *     PDFs the node keeps carry the document's label (C2); a revoked issuing authority is refused, and
 *     one whose status is unknown is a caveat.
 *   2026-11-05 -- What a wallet presents (the session id, the document token, the state) is checked by
 *     walletSessionFor() and openWalletSessionByState(), which the 'docsign-wallet' credential strategy
 *     calls (src/auth/credential-strategies.ts); walletRequestObject, walletDocument and
 *     answerWalletResponse take the verified session. The same checks in the same order with the same
 *     refusals (codebase analysis 2026-11-03, decision 2 of 2026-11-05).
 *   2026-10-31 -- receiveWalletResponse checks that the request is still open (checkWalletSignature) before any refusal keeps the returned PDF in the signer's files, and again before the signed PDF is stored; an answer for a cancelled or already signed request had its PDF kept as rejected-*.pdf and charged to the quota (secaudit 2026-10-31 inv-17).
 *   2026-10-25 -- The certificate's holder name is compared with the name the account's identity verification recorded, when there is one, not with the editable display name (walletNameBinding); an account without one seals on its display name with the caveat NAME_NOT_VERIFIED (secaudit2026oct22, lead 3924).
 *   2026-10-25 -- A wallet signature whose certificate's revocation status could not be established is sealed with the caveat REVOCATION_UNKNOWN, which the statement and the public lookup carry (walletCaveats; secaudit2026oct22, lead 3895).
 *   2026-10-25 — The seal rule is walletSealRefusal(); a certificate revoked now is refused (422 CERTIFICATE_REVOKED) whatever signing time the signature claims (secaudit2026oct22, eudi.ts:wallet-seal-accepts-indeterminate-revocation).
 *   2026-10-15 — A wallet signature is sealed only when its chain reaches a trusted root (422 SIGNER_NOT_TRUSTED) and the certificate names the account holder (422 NAME_MISMATCH) (feature-list audit 38).
 *   v1.0.0 — 2026-10-10 — Initial (wish-allekirjoitus-eudi-lompakolla).
 *   v1.1.0 — 2026-10-10 — x509_san_uri: the EU test registrar's access certificate for aimeat.io
 *     names URI:https://aimeat.io, and the wallet then requires response_uri to equal it, so the
 *     response arrives at that one address and the session is found by its state.
 *   v1.2.0 — 2026-10-10 — A refused wallet answer is logged, noted on the request
 *     (walletLastAttempt) and, when a PDF came back, that PDF is kept in the signer's files.
 *   v1.2.1 — 2026-10-10 — The request is checked (checkWalletSignature) before the signed PDF is
 *     stored, and a PDF stored for an answer the seal then refuses is removed (secaudit 2026-10-10 I14).
 */
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { randomBytes, createPrivateKey, createPublicKey, timingSafeEqual, X509Certificate, type KeyObject } from 'node:crypto';
import { SignJWT } from 'jose';
import type { CallerContext } from '../caller-context.js';
import { writeStorageFile, removeStorageFile, type StorageFileWriteResult } from '../stored-files/write.js';
import { logger } from '../../utils/logger.js';
import { docsignMaxBytes } from '../../config/docsign.js';
import { validatePdf, ValidationInputError, type SignatureReport } from './validate.js';
import { PdfChanges } from './pdf-changes.js';
import { caveat, type StatementCaveat } from './statement.js';
import { readVerifiedName } from '../account-facts/verified-name.js';
import { carryFileLabelToCopy, CopyLabelError } from '../classification-answer/exits.js';
import { fileTarget } from '../classification/labels.js';
import {
  DocsignError, walletSigner, checkWalletSignature, recordWalletSignature, noteWalletAttempt, noteDocumentSource, documentHash, loadRequest,
  type DocsignCtx, type WalletEvidence,
} from './records.js';
import { ACCOUNT_GONE, isSameAccount, assertSameAccount } from './internal/account-mark.js';

// CJS-ESM interop for qrcode, as services/sign-in/totp.ts does.
const QRCode = createRequire(import.meta.url)('qrcode') as { toDataURL: (text: string, opts?: Record<string, unknown>) => Promise<string> };

const SESSION_TTL_MS = 15 * 60_000;
/** Open sessions on the node, and the PDFs they hold. */
const MAX_SESSIONS = 100;
const MAX_HELD_BYTES = 256 * 1024 * 1024;
/** One person's share of both, and how many of their closed sessions can still say how they ended. */
const MAX_OPEN_PER_SIGNER = 5;
const MAX_HELD_PER_SIGNER = MAX_HELD_BYTES / 3;
const MAX_CLOSED_PER_SIGNER = 20;
const SHA256_OID = '2.16.840.1.101.3.4.2.1';

// ── the relying-party credential ──

interface RpCredential { key: KeyObject; alg: 'ES256' | 'ES384' | 'ES512'; x5c: string[]; dnsNames: string[]; uris: string[] }

/**
 * How this node names itself to a wallet, read from what its access certificate says.
 * - x509_san_dns: the certificate names the host (DNS:aimeat.io). client_id is the host, and the
 *   wallet requires only that response_uri is on that host, so each session gets its own path.
 * - x509_san_uri: the certificate names an address (URI:https://aimeat.io), which is what the EU
 *   test registrar issues. client_id is that address, and the wallet requires response_uri to be
 *   EXACTLY it (eudi-lib-jvm-rqes-csc-kt RequestObjectValidator), so every session answers at the
 *   one address and is found by its `state`.
 */
export interface WalletClient { scheme: 'x509_san_dns' | 'x509_san_uri'; clientId: string; fixedResponseUri: string | null }

export function walletClient(baseUrl: string, dnsNames: string[], uris: string[]): WalletClient | { reason: string } {
  const host = new URL(baseUrl).hostname.toLowerCase();
  if (dnsNames.includes(host)) return { scheme: 'x509_san_dns', clientId: host, fixedResponseUri: null };
  const uri = uris.find((u) => {
    // eslint-disable-next-line aimeat/no-silent-catch -- a SAN entry that is not a URL names no host, so it is not this node
    try { return new URL(u).hostname.toLowerCase() === host; } catch { return false; }
  });
  if (uri) return { scheme: 'x509_san_uri', clientId: uri, fixedResponseUri: uri };
  const named = [...dnsNames, ...uris].join(', ') || 'nothing';
  return { reason: `The access certificate names ${named}, not ${host}; a wallet refuses it.` };
}

let credCache: { path: string; cred: RpCredential | null; reason: string | null } | null = null;

const ALG_BY_CURVE: Record<string, RpCredential['alg']> = { prime256v1: 'ES256', secp384r1: 'ES384', secp521r1: 'ES512' };

function readCredential(path: string): { cred: RpCredential | null; reason: string | null } {
  let text: string;
  try {
    text = readFileSync(path, 'utf8');
  } catch (err) {
    return { cred: null, reason: `The access certificate file ${path} could not be read: ${String(err)}` };
  }
  const keyPem = text.match(/-----BEGIN (?:EC )?PRIVATE KEY-----[\s\S]+?-----END (?:EC )?PRIVATE KEY-----/)?.[0];
  const certs = [...text.matchAll(/-----BEGIN CERTIFICATE-----([\s\S]+?)-----END CERTIFICATE-----/g)].map((m) => m[1]!.replace(/\s+/g, ''));
  if (!keyPem || !certs.length) return { cred: null, reason: 'The access certificate file must hold the EC private key and the certificate, leaf first.' };
  const key = createPrivateKey(keyPem);
  const alg = ALG_BY_CURVE[key.asymmetricKeyDetails?.namedCurve ?? ''];
  if (key.asymmetricKeyType !== 'ec' || !alg) return { cred: null, reason: 'The access certificate key must be an EC key on P-256, P-384 or P-521.' };
  const leaf = new X509Certificate(Buffer.from(certs[0]!, 'base64'));
  const spki = (k: KeyObject) => k.export({ type: 'spki', format: 'der' });
  if (!spki(createPublicKey(key)).equals(spki(leaf.publicKey))) {
    return { cred: null, reason: 'The private key does not belong to the first certificate in the file.' };
  }
  const san = (leaf.subjectAltName ?? '').split(',').map((s) => s.trim());
  const dnsNames = san.filter((s) => s.startsWith('DNS:')).map((s) => s.slice(4).toLowerCase());
  const uris = san.filter((s) => s.startsWith('URI:')).map((s) => s.slice(4));
  return { cred: { key, alg, x5c: certs, dnsNames, uris }, reason: null };
}

function credential(ctx: DocsignCtx): { cred: RpCredential | null; client: WalletClient | null; reason: string | null } {
  const path = ctx.config.docsignEudiRpCredentialPath;
  if (!path) return { cred: null, client: null, reason: 'No wallet access certificate is configured (docsign.eudi_rp_credential).' };
  if (credCache?.path !== path) {
    try {
      credCache = { path, ...readCredential(path) };
    } catch (err) {
      credCache = { path, cred: null, reason: `The access certificate file could not be used: ${String(err)}` };
    }
    if (credCache.reason) logger.warn('docsign: the wallet access certificate is not usable', { path, reason: credCache.reason });
  }
  const { cred, reason } = credCache;
  if (!cred) return { cred, client: null, reason };
  const client = walletClient(ctx.config.baseUrl, cred.dnsNames, cred.uris);
  if ('reason' in client) return { cred: null, client: null, reason: client.reason };
  return { cred, client, reason: null };
}

/** What the wallet will see as client_id, or this node's host when no certificate is usable yet. */
const clientIdOf = (ctx: DocsignCtx, client: WalletClient | null) => client?.clientId ?? new URL(ctx.config.baseUrl).hostname.toLowerCase();

export interface WalletStatus {
  enabled: boolean;
  ready: boolean;
  /** Why wallet signing is not ready, when it is not. */
  reason: string | null;
  client_id: string;
  /** x509_san_dns or x509_san_uri, from what the access certificate names; null until one is usable. */
  client_id_scheme: WalletClient['scheme'] | null;
  protocol: string;
  formats: string[];
  test_roots_trusted: boolean;
}

export function walletStatus(ctx: DocsignCtx): WalletStatus {
  const base = {
    protocol: 'eudi-rqes document retrieval (pre-standard; EU reference wallet on Android)',
    formats: ['application/pdf'], test_roots_trusted: ctx.config.docsignEudiTestRoots,
  };
  if (!ctx.config.docsignEnabled || !ctx.config.docsignEudiEnabled) {
    return { enabled: false, ready: false, reason: 'Wallet signing is switched off on this node (docsign.eudi_enabled).', client_id: clientIdOf(ctx, null), client_id_scheme: null, ...base };
  }
  const { cred, client, reason } = credential(ctx);
  return { enabled: true, ready: !!cred, reason, client_id: clientIdOf(ctx, client), client_id_scheme: client?.scheme ?? null, ...base };
}

// ── sessions ──

type SessionStatus = 'waiting' | 'fetched' | 'signed' | 'failed' | 'expired';

export interface WalletSession {
  id: string;
  requestId: string;
  signer: string;
  startedBy: string;
  name: string;
  bytes: Buffer | null;
  sha256: string;
  docToken: string;
  nonce: string;
  state: string;
  expires: number;
  status: SessionStatus;
  error: { code: string; message: string } | null;
  /** The signer's stored file the PDF was read from, when they named one. */
  source: { owner: string; key: string } | null;
  /** Which account the signer was when the session started (account-mark.ts): an answer signs for no other. */
  account: string;
  /** The one answer this session gets, from the moment its processing starts. */
  answer: Promise<{ redirect_uri: string }> | null;
}

const isOpen = (s: WalletSession) => s.status === 'waiting' || s.status === 'fetched';

const sessions = new Map<string, WalletSession>();

function sweep(): void {
  const now = Date.now();
  for (const [id, s] of sessions) {
    if (s.expires < now) {
      s.bytes = null;
      if (s.status === 'waiting' || s.status === 'fetched') s.status = 'expired';
      // A closed session is kept as long again, so the page that started it can still read how it ended.
      if (s.expires + SESSION_TTL_MS < now) sessions.delete(id);
    }
  }
}

const bytesOf = (list: Iterable<WalletSession>) => [...list].reduce((n, s) => n + (s.bytes?.length ?? 0), 0);

/**
 * Make room for one more session of `signer`, from that person's own sessions only: past the number or
 * the bytes one person may keep open, their oldest is closed, unless its answer is being processed,
 * and their oldest closed ones are dropped. So one person who starts again and again never takes the
 * places of everybody else (security review portion 51, F-8bda002788).
 */
function makeRoomFor(signer: string, bytes: number): void {
  // The map holds the sessions in the order they were started.
  const own = [...sessions.values()].filter((s) => s.signer === signer);
  const open = own.filter(isOpen);
  while (open.length >= MAX_OPEN_PER_SIGNER || (open.length && bytesOf(open) + bytes > MAX_HELD_PER_SIGNER)) {
    const at = open.findIndex((s) => !s.answer);
    if (at < 0) break;
    const [oldest] = open.splice(at, 1);
    oldest!.status = 'failed';
    oldest!.bytes = null;
    oldest!.error = { code: 'REPLACED', message: 'This wallet signature was closed because newer ones were started. Use the newest link or QR code.' };
  }
  for (const s of own.filter((x) => !isOpen(x)).slice(0, -MAX_CLOSED_PER_SIGNER)) sessions.delete(s.id);
}

function openSession(id: string): WalletSession {
  sweep();
  const s = /^[0-9a-f]{32}$/.test(id) ? sessions.get(id) : undefined;
  if (!s) throw new DocsignError('NOT_FOUND', 404, 'No such wallet session. It may have expired: start the signature again.');
  return s;
}

const sameSecret = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/**
 * Close every session of a person whose account was erased (docsign/erasure.ts) and drop the PDFs they
 * hold. Those started up to `line` (an ISO time) only: a later one is the name's next holder's. An answer
 * already under way, and a session of another process, are stopped by the account they started with
 * (account-mark.ts).
 */
export function closeWalletSessionsOf(signer: string, line: string): void {
  for (const [id, s] of sessions) {
    if (s.signer !== signer || s.expires - SESSION_TTL_MS > Date.parse(line)) continue;
    s.bytes = null;
    sessions.delete(id);
  }
}

const urls = (ctx: DocsignCtx, s: WalletSession) => {
  const base = `${ctx.config.baseUrl.replace(/\/+$/, '')}/v1/docsign/wallet/${s.id}`;
  return { request: `${base}/request`, document: `${base}/document/${s.docToken}`, response: `${base}/response` };
};

export interface WalletStart {
  session_id: string;
  /** Open on the phone, or show as a QR code the wallet scans. */
  wallet_link: string;
  /** wallet_link as a QR code (PNG data URL), for a page on a computer: the wallet scans it. */
  wallet_qr: string;
  request_uri: string;
  expires_at: string;
  signer: string;
}

/**
 * Start a wallet signature on request `id`. `bytes` is the PDF the wallet signs: the request's own
 * document, or once a wallet has signed, the newest signed PDF (so every wallet signature lands in
 * one file). It is checked against the hash the request holds. `source` is the caller's stored file the
 * bytes were read from, whose classification label the PDFs kept for the request carry.
 */
export async function startWalletSignature(
  ctx: DocsignCtx, caller: CallerContext, id: string, doc: { bytes: Buffer; name?: string; source?: { owner: string; key: string } },
): Promise<WalletStart> {
  const status = walletStatus(ctx);
  if (!status.enabled) throw new DocsignError('FEATURE_DISABLED', 404, status.reason!);
  if (!status.ready) throw new DocsignError('WALLET_NOT_READY', 503, status.reason!);
  const { rec, signer, account, expectedSha256 } = await walletSigner(ctx, caller, id);
  const sha = documentHash(doc.bytes);
  if (sha !== expectedSha256) {
    throw new DocsignError('DOCUMENT_MISMATCH', 409, rec.walletDocument
      ? 'This request already has a wallet signature: sign the signed PDF (GET /v1/docsign/requests/{id}/signed-document), so every signature goes into one file.'
      : 'This file is not the document of the request: its SHA-256 differs.');
  }
  if (doc.bytes.subarray(0, 5).toString('latin1') !== '%PDF-') {
    throw new DocsignError('UNSUPPORTED_FORMAT', 415, 'A wallet signs a PDF. Make the document a PDF and create the request for that file.');
  }
  if (doc.bytes.length > docsignMaxBytes(ctx.config)) throw new DocsignError('TOO_LARGE', 413, 'The PDF is larger than this node checks (docsign.max_mb).');
  sweep();
  makeRoomFor(signer, doc.bytes.length);
  const open = [...sessions.values()].filter(isOpen);
  if (open.length >= MAX_SESSIONS || bytesOf(open) + doc.bytes.length > MAX_HELD_BYTES) {
    throw new DocsignError('BUSY', 503, 'Too many wallet signatures are waiting on this node. Try again in a few minutes.');
  }
  const s: WalletSession = {
    id: randomBytes(16).toString('hex'), requestId: rec.id, signer, startedBy: caller.principal,
    name: (doc.name || rec.walletDocument?.name || rec.document.name).slice(0, 200),
    bytes: doc.bytes, sha256: sha, docToken: randomBytes(24).toString('base64url'),
    nonce: randomBytes(16).toString('base64url'), state: randomBytes(16).toString('base64url'),
    expires: Date.now() + SESSION_TTL_MS, status: 'waiting', error: null,
    source: doc.source ?? null, account, answer: null,
  };
  sessions.set(s.id, s);
  // A request made from a hash alone: keep the PDF the signer just sent in their own files and
  // remember it on the request, so a second try (or the next signer) is not asked for it again.
  if (!rec.document.source && !rec.walletDocument) {
    const key = `docsign/${rec.id}/${s.name.replace(/[\\/]+/g, '_')}`;
    try {
      const kept = await storeForSigner(ctx, s, key, doc.bytes);
      if (kept.ok) await noteDocumentSource(ctx, rec.id, { owner: signer, key }, account);
      else logger.warn('docsign: the request\'s PDF could not be kept for later wallet signatures', { request: rec.id, code: kept.code });
    } catch (err) {
      // The signature works without the copy; the next one is then asked for the PDF again.
      if (err instanceof DocsignError && err.code === ACCOUNT_GONE) sessions.delete(s.id);
      if (!(err instanceof CopyLabelError)) throw err;
      logger.warn('docsign: the request\'s PDF was not kept, because the copy could not carry its label', { request: rec.id, reason: err.message });
    }
  }
  // An erasure that closed the person's sessions before this one was kept did not see it, nor its PDF.
  if (!await isSameAccount(ctx.storage, signer, account)) {
    sessions.delete(s.id);
    await assertSameAccount(ctx.storage, signer, account);
  }
  const u = urls(ctx, s);
  const host = new URL(ctx.config.baseUrl).hostname.toLowerCase();
  const walletClientId = clientIdOf(ctx, credential(ctx).client);
  const link = `eudi-rqes://${host}?client_id=${encodeURIComponent(walletClientId)}&request_uri=${encodeURIComponent(u.request)}`;
  return {
    session_id: s.id, request_uri: u.request, signer, wallet_link: link,
    wallet_qr: await QRCode.toDataURL(link, { margin: 2, width: 320, errorCorrectionLevel: 'M' }),
    expires_at: new Date(s.expires).toISOString(),
  };
}

/** How a wallet session stands, for whoever started it or the signer. */
export function walletSessionStatus(caller: CallerContext, requestId: string, sessionId: string): {
  status: SessionStatus; error: { code: string; message: string } | null; expires_at: string; signer: string;
} {
  const s = openSession(sessionId);
  if (s.requestId !== requestId || (caller.principal !== s.startedBy && caller.principal !== s.signer && caller.ownerGhii !== s.signer)) {
    throw new DocsignError('NOT_FOUND', 404, 'No such wallet session.');
  }
  return { status: s.status, error: s.error, expires_at: new Date(s.expires).toISOString(), signer: s.signer };
}

// ── what the wallet calls ──

/**
 * What a wallet presents besides the session id: nothing (the request object), the document token,
 * or the `state` its answer carries.
 */
export type WalletProof = { kind: 'open' } | { kind: 'document'; token: string } | { kind: 'state'; form: Record<string, unknown> };

/**
 * The open session a wallet's request names, or the DocsignError the wallet is answered with: an
 * unknown session 404, a session no longer open 409, a document token that is not the session's 404,
 * a state that is not the session's 400.
 */
export function walletSessionFor(sessionId: string, proof: WalletProof): WalletSession {
  const s = openSession(sessionId);
  if (proof.kind === 'document') {
    if (!s.bytes || (s.status !== 'waiting' && s.status !== 'fetched') || !sameSecret(proof.token, s.docToken)) {
      throw new DocsignError('NOT_FOUND', 404, 'No such document.');
    }
    return s;
  }
  if (s.status !== 'waiting' && s.status !== 'fetched') throw new DocsignError('NOT_OPEN', 409, `This wallet session is ${s.status}.`);
  if (proof.kind === 'state' && (typeof proof.form.state !== 'string' || !sameSecret(proof.form.state, s.state))) {
    throw new DocsignError('INVALID_STATE', 400, 'state does not match this session.');
  }
  return s;
}

/** Whether any wallet session is open here. While none is, no form can belong to one, so its body needs no reading. */
export function anyOpenWalletSession(): boolean {
  sweep();
  return [...sessions.values()].some(isOpen);
}

/** The open session whose `state` a wallet's form carries, or null when no open session has it. */
export function openWalletSessionByState(form: Record<string, unknown>): WalletSession | null {
  if (typeof form.state !== 'string' || !form.state) return null;
  sweep();
  const state = form.state;
  return [...sessions.values()].find((x) => (x.status === 'waiting' || x.status === 'fetched') && sameSecret(state, x.state)) ?? null;
}

/** The signed request object the wallet fetches from request_uri, for a session walletSessionFor() opened. */
export async function walletRequestObject(ctx: DocsignCtx, s: WalletSession): Promise<string> {
  const { cred, client, reason } = credential(ctx);
  if (!cred || !client) throw new DocsignError('WALLET_NOT_READY', 503, reason!);
  const u = urls(ctx, s);
  const claims = {
    response_type: 'sign_response',
    client_id: client.clientId,
    client_id_scheme: client.scheme,
    response_mode: 'direct_post',
    // x509_san_uri: the wallet answers at the certificate's own address, and the state finds the session.
    response_uri: client.fixedResponseUri ?? u.response,
    nonce: s.nonce,
    state: s.state,
    signatureQualifier: 'eu_eidas_qes',
    documentDigests: [{ hash: Buffer.from(s.sha256, 'hex').toString('base64'), label: s.name }],
    documentLocations: [{ uri: u.document, method: { type: 'public' } }],
    hashAlgorithmOID: SHA256_OID,
    clientData: s.requestId,
  };
  return new SignJWT(claims)
    .setProtectedHeader({ alg: cred.alg, typ: 'oauth-authz-req+jwt', x5c: cred.x5c })
    .setIssuedAt()
    .sign(cred.key);
}

/** The PDF the wallet downloads, for a session walletSessionFor() opened with its document token. */
export function walletDocument(s: WalletSession): { bytes: Buffer; name: string } {
  s.status = 'fetched';
  return { bytes: s.bytes!, name: s.name };
}

/**
 * The signed PDFs in a wallet's response form. The reference wallet sends one field holding a JSON
 * array of base64 strings; other implementations repeat the field, index it, or separate the
 * values with commas, and each of those is read too.
 */
export function parseDocumentWithSignature(form: Record<string, unknown>): string[] {
  const out: string[] = [];
  const take = (v: unknown) => {
    if (Array.isArray(v)) { v.forEach(take); return; }
    if (typeof v !== 'string' || !v.trim()) return;
    const t = v.trim();
    if (t.startsWith('[')) {
      // eslint-disable-next-line aimeat/no-silent-catch -- a value that only looks like a JSON array is read as the plain or comma-separated form below
      try { take(JSON.parse(t)); return; } catch { /* not JSON after all */ }
    }
    t.split(',').map((x) => x.trim()).filter(Boolean).forEach((x) => out.push(x));
  };
  take(form.documentWithSignature);
  for (const [k, v] of Object.entries(form)) if (/^documentWithSignature\[\d*\]$/.test(k)) take(v);
  return out;
}

const fromBase64 = (s: string) => Buffer.from(s.replace(/-/g, '+').replace(/_/g, '/'), 'base64');

/**
 * Why a wallet's newest signature cannot be sealed: the code, the whole reason for the log and the
 * signer, the same without the certificate's names for the request every party reads, and the answer.
 */
export interface WalletSealRefusal { code: string; log: string; note: string; message: string }

/**
 * The rule a wallet's newest signature must pass before the node seals it as the person's own, or
 * null when it passes. `fields` is how many signature fields the returned PDF holds, for the log.
 */
export function walletSealRefusal(newest: SignatureReport | undefined, fields: number): WalletSealRefusal | null {
  if (!newest || !newest.integrity.contentIntact || !newest.integrity.signatureValid || newest.verdict === 'invalid' || newest.coverage?.wholeFile === false) {
    // `summary` names the certificate's holder, so what the other parties read leaves it out.
    const said = (summary: string) => (newest
      ? `${newest.verdict}${summary} [reasons ${newest.reasons.join(',') || 'none'}; content intact ${newest.integrity.contentIntact}; signature valid ${newest.integrity.signatureValid}; algorithm ${newest.integrity.algorithm}; whole file ${newest.coverage?.wholeFile}]`
      : `no signature in the returned PDF (${fields} fields)`);
    const why = said(`: ${newest?.summary}`);
    const noted = said('');
    return {
      code: 'SIGNATURE_NOT_VALID', log: `The wallet's signature did not check out (${why}).`,
      note: `The wallet's signature did not check out (${noted}).`, message: `The returned signature did not check out: ${why}`,
    };
  }
  // A wallet signature is sealed as the person's own only when its chain reaches a trusted root (the
  // EU trusted list, an operator anchor, or an EUDI test root, decision "EU wallet signing",
  // 2026-10-09) and the certificate names the person who signs. An unverified chain was accepted as
  // indeterminate and the name match was only recorded (feature-list audit 38).
  if (!newest.trust.source) {
    return {
      code: 'SIGNER_NOT_TRUSTED',
      log: `The signing certificate's chain does not reach a root this node trusts (issuer ${newest.issuer?.name ?? 'unknown'}), so the signature cannot be sealed as yours.`,
      note: 'The signing certificate\'s chain does not reach a root this node trusts, so the signature was not sealed.',
      message: 'The wallet signed with a certificate whose chain reaches no root this node trusts, so nothing was sealed. Sign with a wallet whose certificate comes from a trusted provider, or ask the operator which providers this node trusts.',
    };
  }
  // A wallet signs during this session, so its certificate must not be revoked NOW. The validator's
  // leniency for an unproven historical signing time (validate.ts, REVOKED_NO_PROOF_OF_TIME as a
  // doubt) and its "revoked after signing" reading do not apply to a signature the node knows was
  // made a moment ago; the claimed time inside the signature is the signer's own statement.
  if (newest.revocation.status === 'revoked') {
    return {
      code: 'CERTIFICATE_REVOKED',
      log: `The signing certificate was revoked${newest.revocation.revokedAt ? ` at ${newest.revocation.revokedAt}` : ''}, so the signature cannot be sealed as yours.`,
      note: `The signing certificate was revoked${newest.revocation.revokedAt ? ` at ${newest.revocation.revokedAt}` : ''}, so the signature was not sealed.`,
      message: 'The certificate your wallet signed with has been revoked, so nothing was sealed. Renew the signing certificate in your wallet, then sign again.',
    };
  }
  // The same for the authorities above it: a certificate is worth what its issuer is worth now
  // (security review portion 51; validate.ts ISSUER_REVOKED).
  if (newest.reasons?.includes('ISSUER_REVOKED')) {
    const why = 'A certification authority in the signing certificate\'s chain has been revoked';
    return {
      code: 'CERTIFICATE_REVOKED', log: `${why}, so the signature cannot be sealed as yours.`, note: `${why}, so the signature was not sealed.`,
      message: 'An authority that issued your wallet\'s signing certificate has been revoked, so nothing was sealed. Ask the provider of your wallet\'s certificate for a new one, then sign again.',
    };
  }
  return null;
}

/**
 * What the node cannot establish about a wallet signature that passed walletSealRefusal, sealed with
 * it as caveats (statement.ts). A certificate whose revocation status is not known (the responder did
 * not answer, the node checks offline, or the responder does not know it) is still sealed, because
 * the person signed in their own wallet a moment ago, and the statement says it could not be checked
 * (secaudit2026oct22, lead 3895; developer decision 2026-10-25). A revoked one is refused above.
 */
export function walletCaveats(newest: SignatureReport, nameBasis: WalletNameBasis = 'verified'): StatementCaveat[] {
  return [
    ...(newest.revocation.status === 'good' ? [] : [caveat('REVOCATION_UNKNOWN')]),
    ...(newest.reasons?.includes('ISSUER_REVOCATION_UNKNOWN') ? [caveat('ISSUER_REVOCATION_UNKNOWN')] : []),
    ...(nameBasis === 'display-name' ? [caveat('NAME_NOT_VERIFIED')] : []),
  ];
}

/** Which of the account's names the certificate's holder name was compared with. */
export type WalletNameBasis = 'verified' | 'display-name';

/**
 * Does the certificate name the person behind the account. With a name an identity verification
 * proved (services/account-facts/verified-name.ts) the certificate is compared with that name, and the editable
 * display name does not count; without one it is compared with the display name, and the seal then
 * carries the caveat NAME_NOT_VERIFIED (secaudit2026oct22, lead 3924; developer decision 2026-10-25).
 */
export function walletNameBinding(
  certificateName: string | null | undefined, verifiedName: string | null | undefined, displayName: string | null | undefined,
): { matches: boolean; basis: WalletNameBasis } {
  if (verifiedName) return { matches: sameName(certificateName, verifiedName) === true, basis: 'verified' };
  return { matches: sameName(certificateName, displayName) === true, basis: 'display-name' };
}

/** "Matti Meikäläinen" and "MEIKÄLÄINEN Matti" name the same person; anything else does not. */
function sameName(a: string | null | undefined, b: string | null | undefined): boolean | null {
  const words = (s: string) => s.toLocaleLowerCase('fi').normalize('NFC').split(/[^\p{L}]+/u).filter((w) => w.length > 1).sort().join(' ');
  if (!a || !b) return null;
  const wa = words(a), wb = words(b);
  return wa.length && wb.length ? wa === wb : null;
}

/**
 * A wallet's answer at the certificate's own address (x509_san_uri), where the path names no
 * session: the session is the one whose `state` the form carries. Null when no open session has
 * it, so the caller answers as it would have without this route.
 */
export async function receiveWalletResponseByState(ctx: DocsignCtx, form: Record<string, unknown>): Promise<{ redirect_uri: string } | null> {
  const s = openWalletSessionByState(form);
  return s ? receiveWalletResponse(ctx, s.id, form) : null;
}

/**
 * The wallet's answer at response_uri: the signed PDF, or an error such as user_cancelled.
 * Returns where the wallet should send the person next.
 */
export async function receiveWalletResponse(ctx: DocsignCtx, sessionId: string, form: Record<string, unknown>): Promise<{ redirect_uri: string }> {
  return answerWalletResponse(ctx, walletSessionFor(sessionId, { kind: 'state', form }), form);
}

/**
 * The wallet's answer, for a session walletSessionFor() opened with the state the form carries. A
 * session is answered once: the same answer posted again while the first is processed gets the first
 * one's result, so it neither stores nor removes the signed PDF a second time (F-ea11a48833).
 */
export async function answerWalletResponse(ctx: DocsignCtx, s: WalletSession, form: Record<string, unknown>): Promise<{ redirect_uri: string }> {
  s.answer ??= processWalletResponse(ctx, s, form);
  return s.answer;
}

/** What a party reads on the request when the node itself failed; the log has the error. */
const PROCESSING_FAILED = 'The server could not process the wallet\'s answer, so nothing was signed. Start the wallet signature again.';

async function processWalletResponse(ctx: DocsignCtx, s: WalletSession, form: Record<string, unknown>): Promise<{ redirect_uri: string }> {
  const appBase = ctx.config.docsignAppUrl || ctx.config.baseUrl.replace(/\/+$/, '');
  const redirect_uri = `${appBase}/?request=${encodeURIComponent(s.requestId)}`;
  let finished = false;
  const finish = (status: SessionStatus, error: WalletSession['error']) => { finished = true; s.status = status; s.error = error; s.bytes = null; };
  /**
   * A refused answer leaves a trace that outlives the session: a log line, the reason on the
   * request (so the page and an AI can say why nothing was signed), and, when the wallet did
   * return a PDF, that PDF in the signer's own files so it can be looked at. Every party reads the
   * request, so `message` names nobody; `forSigner` is the whole reason, which only the signer and
   * whoever started the session read, from the session (F-2cf221dc9d).
   */
  const refuse = async (code: string, message: string, returned?: Buffer, forSigner = message) => {
    finish('failed', { code, message: forSigner });
    // The signer's account is gone, or somebody else holds the name now: nothing is kept in it and the
    // request gets no note about it.
    if (!await isSameAccount(ctx.storage, s.signer, s.account)) {
      logger.warn('docsign: a wallet answered after the account of its signer was erased; nothing was kept', { request: s.requestId, session: s.id.slice(0, 8), code });
      return;
    }
    const rejectedKey = returned?.length ? await keepRefusedPdf(ctx, s, returned) : null;
    logger.warn('docsign: a wallet response was refused', { request: s.requestId, session: s.id.slice(0, 8), code, message: forSigner, rejectedKey });
    try {
      await noteWalletAttempt(ctx, s.requestId, { at: new Date().toISOString(), signer: s.signer, code, message, ...(rejectedKey ? { rejectedKey } : {}) }, s.account);
    } catch (err) {
      logger.warn('docsign: the refused wallet response could not be noted on the request', { request: s.requestId, error: String(err) });
    }
  };
  try {
    await sealWalletResponse(ctx, s, form, { refuse, finish });
  } catch (err) {
    // A refusal finished the session before it threw. Anything else finishes it here, so the page that
    // waits is told and the person can start again.
    if (!finished) {
      if (err instanceof DocsignError) await refuse(err.code, err.message);
      else if (err instanceof ValidationInputError) {
        // A PDF the check does not read (too many signatures, too complex): the text is written for the caller.
        await refuse(err.code, err.message);
        throw new DocsignError(err.code, 422, err.message);
      } else {
        logger.error('docsign: a wallet response could not be processed', { request: s.requestId, session: s.id.slice(0, 8), error: String(err) });
        await refuse('DOCSIGN_ERROR', PROCESSING_FAILED);
      }
    }
    throw err;
  }
  return { redirect_uri };
}

/**
 * Store a PDF in the signer's files with the document's classification label, for the account the session
 * started with and no other: the account is asked before the first write and after the last one, so an
 * erasure in between leaves neither the file nor its label. The label is written before the bytes, so
 * the PDF is never readable without it. Every PDF this file writes goes through here. Throws
 * ACCOUNT_GONE, and CopyLabelError when the copy cannot carry the label.
 */
async function storeForSigner(ctx: DocsignCtx, s: WalletSession, key: string, data: Buffer): Promise<StorageFileWriteResult> {
  await assertSameAccount(ctx.storage, s.signer, s.account);
  let failed: unknown;
  let stored: StorageFileWriteResult | undefined;
  try {
    await labelFromDocument(ctx, s, key);
    stored = await writeStorageFile({ storage: ctx.storage, config: ctx.config }, s.signer, { key, data, mimeType: 'application/pdf', visibility: 'private' });
  } catch (err) {
    failed = err; // thrown below, unless the account is gone: then that is the answer
  }
  if (!await isSameAccount(ctx.storage, s.signer, s.account)) {
    if (failed) logger.warn('docsign: a PDF was not stored beside the erasure of its signer', { request: s.requestId, error: String(failed) });
    await takeBackPdf(ctx, s, key);
    await assertSameAccount(ctx.storage, s.signer, s.account);
  }
  if (!stored) throw failed;
  return stored;
}

/** Remove a PDF that storeForSigner kept, and its label: the account is gone, or the signature was refused. */
async function takeBackPdf(ctx: DocsignCtx, s: WalletSession, key: string): Promise<void> {
  const removed = await removeStorageFile({ storage: ctx.storage, config: ctx.config }, s.signer, key);
  if (!removed.ok && removed.status !== 404) logger.warn('docsign: a PDF stored for a wallet signature that did not stand could not be removed', { request: s.requestId, key, code: removed.code });
  await ctx.storage.deleteContentLabel(fileTarget(s.signer, key));
}

/** Keep a refused PDF in the signer's files. Null when it was not kept; the refusal stands either way. */
async function keepRefusedPdf(ctx: DocsignCtx, s: WalletSession, returned: Buffer): Promise<string | null> {
  const key = `docsign/${s.requestId}/rejected-${documentHash(returned).slice(0, 8)}.pdf`;
  try {
    const kept = await storeForSigner(ctx, s, key, returned);
    if (kept.ok) return key;
    logger.warn('docsign: the refused PDF could not be kept', { request: s.requestId, code: kept.code });
  } catch (err) {
    logger.warn('docsign: the refused PDF could not be kept', { request: s.requestId, error: String(err) });
  }
  return null;
}

/**
 * A PDF this node writes for a request is a copy of the request's document, so it carries that file's
 * classification label, set before the bytes are stored (security review portion 51, C2). The label
 * comes from the file the signer started from, and from the file the request names. A label the copy
 * cannot carry throws CopyLabelError.
 */
async function labelFromDocument(ctx: DocsignCtx, s: Pick<WalletSession, 'requestId' | 'signer' | 'source'>, key: string): Promise<void> {
  const rec = await loadRequest(ctx, s.requestId);
  const sources = [s.source, rec.walletDocument ?? rec.document.source].filter((x) => !!x);
  for (const from of sources) {
    const meta = await ctx.storage.getStorageFileMeta(from.owner, from.key);
    await carryFileLabelToCopy(ctx, { ownerGaii: from.owner, key: from.key, workspaceRef: meta?.workspaceRef }, fileTarget(s.signer, key));
  }
}

interface AnswerEnds {
  refuse: (code: string, message: string, returned?: Buffer, forSigner?: string) => Promise<void>;
  finish: (status: SessionStatus, error: WalletSession['error']) => void;
}

/** Check the wallet's answer, store the signed PDF and seal the signature, or refuse and say why. */
async function sealWalletResponse(ctx: DocsignCtx, s: WalletSession, form: Record<string, unknown>, { refuse, finish }: AnswerEnds): Promise<void> {
  if (typeof form.error === 'string' && form.error) {
    const code = form.error.slice(0, 60);
    const said = `The wallet answered ${code}`;
    if (code === 'user_cancelled') await refuse(code, 'The person cancelled in the wallet.');
    else await refuse(code, `${said}.`, undefined, `${said}${typeof form.error_description === 'string' ? `: ${form.error_description.slice(0, 300)}` : ''}.`);
    return;
  }
  const original = s.bytes;
  if (!original) throw new DocsignError('NOT_OPEN', 409, 'This wallet session has expired.');
  const docs = parseDocumentWithSignature(form);
  if (docs.length !== 1) {
    const fields = Object.entries(form).map(([k, v]) => `${k}(${typeof v === 'string' ? v.length : Array.isArray(v) ? `${v.length} values` : typeof v})`).join(', ');
    await refuse('NO_SIGNED_DOCUMENT', `The wallet returned ${docs.length} documents; one signed PDF was expected. Form fields: ${fields.slice(0, 400) || 'none'}.`);
    throw new DocsignError('INVALID_INPUT', 400, 'documentWithSignature must hold the one signed PDF.');
  }
  const signed = fromBase64(docs[0]!);

  // The request may have moved on while the person was in the wallet (cancelled, signed some other
  // way, a newer wallet PDF). Checked before any refusal below keeps the returned PDF in the signer's
  // files, so an answer for a request that is no longer open writes nothing and charges nothing to
  // their quota (secaudit 2026-10-10 I14; secaudit 2026-10-31 inv-17). Checked again before the
  // signed PDF is stored, because the validation between the two can take seconds.
  const stillOpen = () => checkWalletSignature(ctx, s.requestId, s.signer, s.sha256);
  await assertSameAccount(ctx.storage, s.signer, s.account);
  await stillOpen();

  // The wallet appends its signature to the PDF it was given, so the given bytes come first,
  // unchanged. That is what proves the signed file is this request's document.
  if (signed.length <= original.length || !signed.subarray(0, original.length).equals(original)) {
    let at = 0;
    while (at < original.length && at < signed.length && original[at] === signed[at]) at++;
    await refuse('DOCUMENT_CHANGED', `The PDF the wallet returned does not start with the PDF it was given, so it cannot be shown to be the same document (sent ${original.length} bytes, returned ${signed.length}, first difference at byte ${at}).`, signed);
    throw new DocsignError('DOCUMENT_CHANGED', 422, 'The returned PDF is not an incremental update of the document that was sent.');
  }
  const report = await validatePdf(ctx.config, signed);
  const newest = report.signatures.filter((x) => x.kind === 'signature').sort((a, b) => b.index - a.index)[0];
  const refusal = walletSealRefusal(newest, report.signatures.length);
  if (refusal) {
    await refuse(refusal.code, refusal.note, signed, refusal.log);
    throw new DocsignError(refusal.code, 422, refusal.message);
  }
  // The given bytes come first, but an update after them can still show the reader another page. The
  // file holds the document and one signature, and nothing else a reader shows (pdf-changes.ts, the
  // rule a check uses for what stands after a signature; security review portion 51, F-cd140caf91 and C6).
  const appended = new PdfChanges(signed.toString('latin1')).after(original.length);
  if (appended.otherChanges || appended.laterSignatures !== 1) {
    await refuse('DOCUMENT_CHANGED', `The PDF the wallet returned holds more than the document it was given and one signature, so it cannot be shown to be the same document (signatures added ${appended.laterSignatures}; added objects ${appended.types.slice(0, 12).join(', ') || 'none named'}).`, signed);
    throw new DocsignError('DOCUMENT_CHANGED', 422, 'The returned PDF changes the document besides signing it, so nothing was sealed. Start again and sign the document as it was sent.');
  }
  // walletSealRefusal refuses a missing signature; this narrows the type for what follows.
  if (!newest) throw new DocsignError('SIGNATURE_NOT_VALID', 422, 'The returned PDF holds no signature.');
  const signerGhii = await ctx.storage.getGHII(s.signer);
  const verifiedName = (await readVerifiedName(ctx.storage, s.signer))?.name ?? null;
  const binding = walletNameBinding(newest.signer?.name, verifiedName, signerGhii?.displayName);
  if (!binding.matches && binding.basis === 'verified') {
    await refuse('NAME_MISMATCH', 'The name in the signing certificate is not the name the signer\'s identity verification recorded.', signed,
      `The name in the signing certificate (${newest.signer?.name ?? 'none'}) is not the name the account's identity verification recorded (${verifiedName}).`);
    throw new DocsignError('NAME_MISMATCH', 422, 'The name in the wallet\'s certificate is not the name your identity verification recorded for this account, so nothing was sealed. Sign in your own wallet.');
  }
  if (!binding.matches) {
    await refuse('NAME_MISMATCH', 'The name in the signing certificate is not the name on the signer\'s account.', signed,
      `The name in the signing certificate (${newest.signer?.name ?? 'none'}) is not the name on the account (${signerGhii?.displayName ?? 'none'}).`);
    throw new DocsignError('NAME_MISMATCH', 422, 'The name in the wallet\'s certificate is not the name on your account, so nothing was sealed. Set your display name to the name on your identity document, then sign again.');
  }

  // Again before the signed PDF is stored (see stillOpen above).
  await stillOpen();
  const signedSha = documentHash(signed);
  const base = s.name.replace(/\.pdf$/i, '').replace(/[^\p{L}\p{N}._ -]+/gu, '_').slice(0, 120) || 'document';
  const key = `docsign/${s.requestId}/${base}-signed-${signedSha.slice(0, 8)}.pdf`;
  let stored: StorageFileWriteResult;
  try {
    stored = await storeForSigner(ctx, s, key, signed);
  } catch (err) {
    if (!(err instanceof CopyLabelError)) throw err;
    await refuse(err.code, 'The signed PDF cannot carry the classification of the document it is made from, so it was not stored and nothing was signed.', undefined, err.message);
    throw new DocsignError(err.code, 403, err.message);
  }
  if (!stored.ok) {
    await refuse(stored.code, `The signed PDF could not be stored in your files: ${stored.message}`);
    throw new DocsignError(stored.code, stored.status, stored.message);
  }
  const wallet: WalletEvidence = {
    protocol: 'eudi-rqes-document-retrieval/1', clientId: clientIdOf(ctx, credential(ctx).client), signatureQualifier: 'eu_eidas_qes',
    input: { sha256: s.sha256, size: original.length },
    signed: { sha256: signedSha, size: signed.length, owner: s.signer, key },
    certificate: {
      subject: newest.signer?.subject ?? newest.signer?.name ?? 'unknown', issuer: newest.issuer?.name ?? null,
      serialNumber: newest.certificate?.serialNumber ?? null, sha256: newest.certificate?.sha256 ?? null,
    },
    validation: {
      verdict: newest.verdict, level: newest.level, reasons: newest.reasons, trustSource: newest.trust.source,
      test: newest.test,
    },
    nameMatches: sameName(newest.signer?.name, signerGhii?.displayName),
    nameBasis: binding.basis,
    ...(walletCaveats(newest, binding.basis).length ? { caveats: walletCaveats(newest, binding.basis) } : {}),
  };
  try {
    await recordWalletSignature(ctx, s.requestId, s.signer, s.sha256, wallet, `${base}-signed.pdf`, s.account);
  } catch (err) {
    // The request moved on between the check above and the seal: the stored PDF is no signature's,
    // so it goes. When the request names this file, the signature is stored and the PDF is its proof.
    if (!await sealedHere(ctx, s, key)) {
      await takeBackPdf(ctx, s, key);
      throw err;
    }
    logger.warn('docsign: a wallet signature was stored, and the write reported an error', { request: s.requestId, error: String(err) });
  }
  finish('signed', null);
  logger.info('docsign: a wallet signature was recorded', { request: s.requestId, session: s.id.slice(0, 8), verdict: newest.verdict, trust: newest.trust.source });
}

/** Does the request hold this signer's wallet signature on the file at `key`. */
async function sealedHere(ctx: DocsignCtx, s: WalletSession, key: string): Promise<boolean> {
  try {
    return (await loadRequest(ctx, s.requestId)).signatures[s.signer]?.wallet?.signed.key === key;
  } catch (err) {
    if (err instanceof DocsignError) return false; // the request is gone, so nothing names the file
    throw err;
  }
}
