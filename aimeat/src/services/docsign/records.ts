/**
 * @file src/services/docsign/records.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT document signing: a signing request names a document by its SHA-256 and the
 *   people or agents who sign it (1 to 10); each signs as the identity they are, with a passkey, a
 *   registered key or their authenticated session; the node seals every signature. Anyone who holds
 *   the document can look up who signed it by its hash, without an account.
 *
 *   ONE IMPLEMENTATION. The REST routes (routes/docsign.ts) and the MCP tools (mcp/docsign.ts) call
 *   these functions with the caller; nothing about who may do what is decided outside this file.
 *
 *   WHO MAY DO WHAT.
 *   - Create: a party, or an agent or app acting for a person who is a party (an assistant prepares
 *     the request; the person signs). Parties are identities of this node that exist.
 *   - Read a request: its parties, its creator, and a person whose agent is a party.
 *   - Sign: only as yourself, and only as a listed party. A person signs with a passkey from an app
 *     or with their session on the node's own pages; an app can never use the session method,
 *     because a press inside an app is not proof the person pressed it. An agent signs as itself.
 *     A person may also sign in an EU Digital Identity Wallet; an agent or app acting for them may
 *     start that, because the act itself happens in the person's own wallet.
 *   - Look up by hash: anyone. It shows the signatures given, never who has yet to sign.
 *
 *   STORAGE. Records sit in the reserved `sys:docsign` namespace, which no principal-writable path
 *   reaches (services/attestation/attestation.ts gives the reasoning): request-store.ts holds the keys, the
 *   indexes and changeRequest, which writes a request only on the version it was read at. Every check
 *   that allows a change stands inside the change, because it runs again when another process wrote
 *   the request meanwhile. The public lookup by hash is public-lookup.ts.
 * @structure createRequest · storeRequest · getRequest · listRequests · cancelRequest · deleteRequest ·
 *   beginPasskeySignature · signRequest · sealInto · storeSignature · walletSigner ·
 *   checkWalletSignature · recordWalletSignature · signedDocument · nextPdfToSign · readRequestRecord ·
 *   (from request-types.ts, public-lookup.ts and verify-signatures.ts) DocSignRecord · DocsignError ·
 *   findByHash · publicView · verifyRecordSignatures
 * @usage const rec = await createRequest(ctx, caller, { title, document, parties });
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   2026-12-24 — A request's time is taken before its maker and its parties are looked up, and a party
 *     whose account is not the one looked up gets no notice: whoever takes the name of an erased party
 *     meanwhile neither reads the request nor signs it (security review portion 51, change-prover).
 *   2026-12-24 — A notice names an ecosystem app by its owner's name and its own, never by its whole
 *     identity, and an erased maker's request tells nobody (security review portion 51).
 *   2026-12-23 — The account is read before the caller is checked, and an absent one is refused; a cancel
 *     and a delete ask too. A request stored beside the erasure of its maker or a party leaves no list and
 *     no notice under the erased name (security review portion 51, change-prover).
 *   2026-12-23 — A signature, a wallet signature and a new request are refused when the account behind them
 *     was erased meanwhile (account-mark.ts; security review portion 51, change-prover).
 *   2026-12-23 — A request is written on the version it was read at (request-store.ts changeRequest),
 *     so a signature and a cancellation of two processes never undo each other (F-1d7874b712); a
 *     signer for a company meets its rule again when signing (F-355c2a178c); a person has at most
 *     docsign.max_open_requests open requests (F-a04381efb3); a deleted request takes every PDF the
 *     node refused and kept for it (C6). The types, the storage part and the public lookup moved to
 *     siblings (max-file-lines). Security review portion 51.
 *   2026-12-05 — emailIdentity and maskEmailSigner moved to email-party.ts unchanged and are exported from here as before (max-file-lines).
 *   2026-12-05 — A party may be an email address with no account here (`kind: 'email'`, identity `email:<address>`), who accepts through a one-time link (method `link`, email-link.ts): CreateInput.emailParties, DocSignRecord.links and .subject, DocSignature.link; storeRequest, loadRequest, withRequestLock and sealInto are exported for email-link.ts; the public lookup shows such a signer's address masked (NextGen 2026-12 #10).
 *   2026-12-05 — A request may name a company its parties sign for (CreateInput.company, DocSignRecord.company): the signers are on the company's confirmed list of signatories and meet its rule when the request is made, and each is on the list again when signing; the sealed statement and the public lookup name the company (company-signing.ts; NextGen 2026-12 #17).
 *   2026-11-28 — refuseVisitor asks caller.anonymous, the caller field that combines the kind and the identity test it wrote by hand (secaudit2026nov26).
 *   2026-11-16 — Without a signing app address, a party's notice opens the notifications page and its text gives a sentence to say to the AI (notiftext.docsign_request_ai).
 *   2026-11-08 — A party's read of a request's stored file asks the labels a data package version keeps, so a party outside one of them gets no PDF from the node, as GET /v1/pub answers it 404 (secaudit2026nov08b round 15b).
 *   2026-10-27 — A request made before the caller's account existed is not the caller's: getRequest answers 404 and listRequests leaves it out, so the next holder of an erased account name (or an agent of the same name under it) neither reads nor signs what named the earlier holder (secaudit2026oct26, party-identity-bound-by-reusable-account-name).
 *   2026-10-25 -- A wallet signature's statement carries the certificate's subject and issuer, and the checks and the public lookup show them (secaudit2026oct22, lead 3924).
 *   2026-10-25 -- A wallet signature's caveats (WalletEvidence.caveats) are sealed into its statement, and the checks and the public lookup carry them (secaudit2026oct22, lead 3895).
 *   2026-10-25 -- verifyRecordSignatures and SignatureCheck moved unchanged to verify-signatures.ts (max-file-lines); exported from here as before.
 *   2026-10-25 — A wallet signature from an EU reference-wallet test certificate is sealed with test: true, and the signature checks and the public lookup carry `test` (secaudit2026oct22, records.ts:test-anchor-wallet-signature-sealed-without-test-mark).
 *   2026-10-24 — refuseVisitor also refuses the shared anonymous principal by identity (isAnonymousPrincipal), so the token POST /v1/auth/anonymous mints no longer creates, signs or starts a signature on a request (secaudit2026oct22, caller-context.ts:kindOf:anonymous-by-flag-only:docsign-refuseVisitor).
 *   2026-10-24 — readRequestRecord: the stored request for the node's own work, so a data processing agreement reads its signatures (plan doc-mvmr4i2wdk0p, D3.1).
 *   2026-10-19 — addToIndex and removeFromIndex change the index on its version (updateRecord): withLock is per request and per process (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   2026-10-15 — signRequest takes the credential origin: method "session" is refused for an owner-level personal access token, which is a program and not the person at the node's page (feature-list audit #37).
 *   v1.0.0 — 2026-10-09 — Initial (wish-virallisen-dokumentin-allekirjoitus-ja-allekirjoituksen-tark).
 *   v1.1.0 — 2026-10-10 — Wallet signatures: the sealing step is shared (sealInto), a request keeps
 *     the newest wallet-signed PDF's place and hash, and any party reads that PDF
 *     (wish-allekirjoitus-eudi-lompakolla).
 *   v1.2.0 — 2026-10-10 — A request made from a stored file remembers where it is
 *     (document.source), so a wallet signature starts without the file being sent again
 *     (nextPdfToSign); requestFile is the one read of a party's file for another party.
 *   v1.3.0 — 2026-10-10 — walletLastAttempt: why the last wallet answer was refused, kept on the
 *     request (noteWalletAttempt), because a session's own error is gone with the session.
 *   v1.4.0 — 2026-10-10 — deleteRequest: a request nobody signed can be deleted by its creator,
 *     with the files the node stored for it (Jouni: cancelled tests were left in the list for good).
 *   v1.4.1 — 2026-10-10 — checkWalletSignature: the wallet checks before the signed PDF is stored
 *     (secaudit 2026-10-10 I14); the signed PDF's hash is indexed after the seal succeeds (I15).
 */
import { randomUUID, randomBytes, createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { madeAfter, recordIssuedAt } from '../../auth/credential-age.js';
import { localAccountOf, ownerGhiiOf, parseGEAI } from '../../utils/gaii.js';
import { verify as verifyEd25519 } from '../../auth/keypair.js';
import { beginSigning, finishSigning } from '../passkeys/passkeys.js';
import { notify } from '../notify.js';
import { removeStorageFile } from '../stored-files/write.js';
import { readerFor } from '../classification/reader.js';
import { storedFileShownTo } from '../datapackage-record/source-labels.js';
import { logger } from '../../utils/logger.js';
import { UNCHANGED } from '../record-cas.js';
import {
  canonicalJson, intentChallenge, keyMessage, evidenceHash, sealStatement,
  type SignIntent, type SealedStatement, type SignMethod, type Assurance,
} from './statement.js';
import { verifyRecordSignatures } from './internal/verify-signatures.js';
import { companySigningFor, signatureRefusal, CompanySigningRefusal } from './internal/company-signing.js';
import { emailIdentity, maskEmailSigner } from './email-party.js';
import {
  type DocSignRecord, type PasskeyEvidence, type KeyEvidence, type WalletEvidence, type LinkEvidence,
} from './internal/request-types.js';
import { DocsignError, type DocsignCtx } from '../docsign-record/errors.js';
import {
  NS, reqKey, hashKey, partyKey, addToIndex, removeFromIndex, readIndex, createRequestRecord, readRequest, loadRequest, changeRequest, takeOpenPlace, purgeRequest,
  identitiesOf, listKeysOf, takeBackEntries,
} from './internal/request-store.js';
import { accountMark, requireAccount, isSameAccount, assertSameAccount } from './internal/account-mark.js';
import { noteSigned, forgetSigned } from './public-lookup.js';

const MAX_PARTIES = 10;
const INTENT_TTL_MS = 5 * 60_000;

export { DocsignError, loadRequest, changeRequest };
export type { DocsignCtx };
export type {
  DocSignRecord, DocSignature, PasskeyEvidence, KeyEvidence, WalletEvidence, LinkEvidence, SigningLink,
} from './internal/request-types.js';

// ── identities ──

async function displayNameOf(storage: Storage, identity: string): Promise<string | null> {
  if (identity.includes('#')) {
    const agent = await storage.getAgent(identity);
    // The agent's own name is the part before '#': `bot#alice@node` is the agent `bot`.
    return agent ? (agent as { displayName?: string }).displayName ?? identity.slice(0, identity.indexOf('#')) : null;
  }
  const ghii = await storage.getGHII(identity);
  return ghii ? (ghii.displayName || ghii.username) : null;
}

async function assuranceOf(storage: Storage, caller: CallerContext, userVerified: boolean | null): Promise<Assurance> {
  const kind = caller.kind === 'agent' ? 'agent' : caller.kind === 'ecosystem' ? 'ecosystem' : 'person';
  const ghii = kind === 'person' ? await storage.getGHII(caller.principal) : null;
  return { verificationLevel: ghii?.verificationLevel ?? 0, userVerified, principalKind: kind };
}

function local(config: AimeatConfig, identity: string): boolean {
  return identity.endsWith(`@${config.nodeId}`);
}

/** A person's agents are theirs: `x#alice@node` belongs to `alice@node`. */
function ownsAgent(ghii: string, identity: string): boolean {
  return identity.includes('#') && identity.slice(identity.indexOf('#') + 1) === ghii;
}

function canRead(rec: DocSignRecord, caller: CallerContext): boolean {
  const ids = rec.parties.map((p) => p.identity);
  return ids.includes(caller.principal) || rec.createdBy === caller.principal
    || ids.includes(caller.ownerGhii) || (caller.inPerson && ids.some((p) => ownsAgent(caller.ownerGhii, p)));
}

/**
 * When the account the caller acts for was made, or null when it is not an account of this node.
 * A request made before that time named an earlier holder of the account name: a name is released
 * at erasure, and the parties are stored by name (secaudit2026oct26,
 * party-identity-bound-by-reusable-account-name; the madeAfter rule of auth/credential-age.ts).
 */
async function accountMadeAt(storage: Storage, caller: CallerContext): Promise<string | null> {
  const name = localAccountOf(caller.ownerGhii);
  return name ? (await storage.getOwner(name))?.createdAt ?? null : null;
}

/** True when the request was made before the caller's account existed, so it is not theirs. */
export function predatesAccount(rec: DocSignRecord, accountCreatedAt: string | null): boolean {
  return madeAfter(accountCreatedAt, recordIssuedAt(rec.createdAt));
}

// The shared anonymous principal is asked by identity: the token POST /v1/auth/anonymous mints
// carries no anonymous claim, so its kind is 'agent' and the kind check alone does not see it.
// caller.anonymous answers both (services/caller-context.ts).
function refuseVisitor(caller: CallerContext): void {
  if (caller.visitor || caller.anonymous) {
    throw new DocsignError('FORBIDDEN', 403, 'Sign in on this server to create or sign a request.');
  }
}

// ── requests ──

export interface CreateInput {
  title: string;
  message?: string | null;
  document: { sha256: string; name: string; size: number; mediaType?: string | null; source?: { owner: string; key: string } };
  parties: string[];
  /** Parties with no account here: each accepts through a one-time link mailed to the address (email-link.ts). */
  emailParties?: { email: string; name?: string | null }[];
  subject?: { kind: string; id: string };
  /** The company that `signers` (default: the person the caller acts for) sign in the name of. */
  company?: { id: string; signers?: string[] };
}

/** A company-signing refusal as this service's own error. */
async function companyChecked<T>(check: () => Promise<T>): Promise<T> {
  try { return await check(); } catch (err) {
    if (err instanceof CompanySigningRefusal) throw new DocsignError(err.code, err.status, err.message);
    throw err;
  }
}

export { emailIdentity, maskEmailSigner };

export async function createRequest(ctx: DocsignCtx, caller: CallerContext, input: CreateInput): Promise<DocSignRecord> {
  refuseVisitor(caller);
  // Before the first account is read: a name registered after this was not the party looked up below, so the
  // request is older than its account, and it is neither told, nor shown, nor signed by that account.
  const askedAt = new Date().toISOString();
  // Read before every check below (account-mark.ts): what is stored in the end is stored for this account.
  const account = await requireAccount(ctx.storage, caller.principal);
  const sha = input.document.sha256.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new DocsignError('INVALID_INPUT', 400, 'document.sha256 must be the 64-character hex SHA-256 of the file.');
  const parties = [...new Set(input.parties.map((p) => p.trim()).filter(Boolean))];
  if (parties.length < 1 || parties.length + (input.emailParties?.length ?? 0) > MAX_PARTIES) throw new DocsignError('INVALID_INPUT', 400, `A request names 1 to ${MAX_PARTIES} parties.`);
  if (!parties.includes(caller.principal) && !parties.includes(caller.ownerGhii)) {
    throw new DocsignError('NOT_A_PARTY', 403, 'You can create a request only when you, or the person you act for, are one of the parties.');
  }
  const named: { identity: string; name: string | null }[] = [];
  const partyMarks = new Map<string, string | null>();
  for (const p of parties) {
    if (!local(ctx.config, p)) throw new DocsignError('INVALID_INPUT', 400, `${p} is not an identity on this node. Parties are people (name@${ctx.config.nodeId}) or agents (agent#name@${ctx.config.nodeId}) here.`);
    partyMarks.set(p, await accountMark(ctx.storage, p));
    const name = await displayNameOf(ctx.storage, p);
    if (name === null) throw new DocsignError('PARTY_NOT_FOUND', 404, `No one is registered as ${p}.`);
    named.push({ identity: p, name });
  }
  // A request in a company's name: the signers are on its confirmed list and meet its rule, checked before anything is written.
  const company = input.company ? await companyChecked(() => companySigningFor(ctx.storage, caller, input.company!, parties)) : undefined;
  const id = newRequestId();
  await takeOpenPlace(ctx, caller.ownerGhii, id);
  return storeRequest(ctx, caller.principal, caller.principal !== caller.ownerGhii, input, sha, named, { askedAt, account, partyMarks, company, id });
}

/** What storeRequest's caller has read or decided before it: the time, the account marks (account-mark.ts), the company, the id. */
export interface RequestMaking {
  /** When the request was asked for, taken before the first account was read: the request's `createdAt`. */
  askedAt: string;
  /** The maker's mark, read before the maker was checked. */
  account: string;
  /** Each party's mark, read before the party was looked up. */
  partyMarks?: ReadonlyMap<string, string | null>;
  company?: NonNullable<DocSignRecord['company']>;
  id?: string;
}

const newRequestId = (): string => `ds-${randomUUID()}`;

/**
 * Store a new request and tell its parties. createRequest calls it after its checks (the company
 * a request is signed for and the person's number of open requests among them); email-link.ts calls it
 * for a request whose only party is an email address (a customer accepting a quote), which the quote's
 * own records bound.
 */
export async function storeRequest(
  ctx: DocsignCtx, createdBy: string, indexCreator: boolean, input: CreateInput, sha: string, named: DocSignRecord['parties'],
  { askedAt, account, partyMarks, company, id = newRequestId() }: RequestMaking,
): Promise<DocSignRecord> {
  for (const e of input.emailParties ?? []) {
    const identity = emailIdentity(e.email);
    if (!named.some((p) => p.identity === identity)) named.push({ identity, name: e.name?.trim().slice(0, 140) || null, kind: 'email' });
  }
  const rec: DocSignRecord = {
    v: 1, id, state: 'open',
    title: input.title.trim().slice(0, 200) || input.document.name,
    message: input.message?.trim().slice(0, 2000) || null,
    document: {
      sha256: sha, name: input.document.name.trim().slice(0, 255), size: Math.max(0, Math.floor(input.document.size)), mediaType: input.document.mediaType ?? null,
      ...(input.document.source ? { source: input.document.source } : {}),
    },
    parties: named, signatures: {}, createdBy, createdAt: askedAt,
    completedAt: null, cancelledAt: null,
    ...(input.subject ? { subject: input.subject } : {}),
    ...(company ? { company } : {}),
  };
  await createRequestRecord(ctx.storage, rec);
  await addToIndex(ctx.storage, hashKey(sha), rec.id, createdBy);
  // An email party has no account that lists requests, so it gets no party index; the creator always does.
  for (const p of named) if (p.kind !== 'email') await addToIndex(ctx.storage, partyKey(p.identity), rec.id, createdBy);
  if (indexCreator || !named.some((p) => p.identity === createdBy)) await addToIndex(ctx.storage, partyKey(createdBy), rec.id, createdBy);
  // The maker's account erased while this wrote: the erasure did not see the request, so it goes here.
  try {
    await assertSameAccount(ctx.storage, createdBy, account);
  } catch (err) {
    try {
      await removeUnsigned(ctx, rec.id, createdBy);
      await purgeRequest(ctx.storage, rec.id);
    } catch (gone) {
      // The erasure's own sweep took it first, or a party has signed it already and it stays.
      if (!(gone instanceof DocsignError)) throw gone;
      logger.info('docsign: a request made beside the erasure of its maker was not removed here', { request: rec.id, code: gone.code });
    }
    // The open place taken before this, and the lists the writes above made again, for every identity of
    // the maker's account the request names: the person and an agent of theirs can both be parties.
    const maker = ownerGhiiOf(createdBy);
    await takeBackEntries(ctx.storage, listKeysOf(maker, identitiesOf(rec, maker)), rec.id);
    throw err;
  }
  // A party erased meanwhile: the request stays its maker's, as one made before the erasure does, the list
  // the write above made again for the party goes, and nobody who took the name since is told.
  const gone = new Set<string>();
  for (const [party, mark] of partyMarks ?? []) {
    if (await isSameAccount(ctx.storage, party, mark)) continue;
    gone.add(party);
    await takeBackEntries(ctx.storage, [partyKey(party)], rec.id);
  }
  await tellParties(ctx, rec, createdBy, gone);
  return rec;
}

/**
 * Who asks, in the words of a notice, or null when the account is gone. The notice stays in another
 * person's inbox after an erasure of the maker, so it holds a name and never the whole identity: an
 * ecosystem app is named by its owner's name and its own.
 */
async function askerName(storage: Storage, from: string): Promise<string | null> {
  const eco = parseGEAI(from);
  if (!eco) return displayNameOf(storage, from);
  const owner = await displayNameOf(storage, ownerGhiiOf(from));
  return owner && `${owner} (${eco.app})`;
}

/** Each person who has to sign, other than the one who asked and those whose account is `gone`, gets a notification. */
async function tellParties(ctx: DocsignCtx, rec: DocSignRecord, from: string, gone: ReadonlySet<string>): Promise<void> {
  const fromName = await askerName(ctx.storage, from);
  // Erased since the request was stored, and the request with the account: there is nothing to sign.
  if (fromName === null) return;
  for (const p of rec.parties) {
    if (p.identity === from || p.identity.includes('#') || p.kind === 'email' || gone.has(p.identity)) continue;
    try {
      const vars = { from: fromName, title: rec.title, document: rec.document.name };
      // Without a signing app the notice opens the notifications page and gives a sentence to copy to the AI.
      // Only the account the request names: a name erased meanwhile, or taken by somebody since, gets no notice.
      const accountSince = rec.createdAt;
      await notify(ctx.storage, p.identity, ctx.config.docsignAppUrl
        ? {
          accountSince, wordsBy: from, type: 'docsign_request',
          title: `${fromName} asks you to sign: ${rec.title}`,
          body: `Document ${rec.document.name}. Open the signing request, or ask your AI to show it to you. (${rec.id})`,
          link: `${ctx.config.docsignAppUrl}/?request=${encodeURIComponent(rec.id)}`,
          i18n: { key: 'docsign_request', vars },
        }
        : {
          accountSince, wordsBy: from, type: 'docsign_request',
          title: `${fromName} asks you to sign: ${rec.title}`,
          body: `Document ${rec.document.name}. To see it, say this to your AI: "Show me the signing request ${rec.id}."`,
          link: '/v1/profile?tab=notifications',
          i18n: { key: 'docsign_request_ai', vars: { ...vars, id: rec.id } },
        });
    } catch (err) {
      logger.warn('docsign: a party could not be notified', { request: rec.id, error: String(err) });
    }
  }
}

/**
 * A request as stored, for the node's own work that keeps a document of its own beside a request:
 * the data processing agreements read which parties have signed (compliance-agreements-sign.ts).
 * Never handed to a caller as it is; the caller's own door decides what of it they see.
 */
export async function readRequestRecord(ctx: DocsignCtx, id: string): Promise<DocSignRecord | null> {
  return readRequest(ctx.storage, id);
}

export async function getRequest(ctx: DocsignCtx, caller: CallerContext, id: string): Promise<DocSignRecord> {
  const rec = await loadRequest(ctx, id);
  // Answered as absent, so an id is not a way to learn that a request exists.
  if (!canRead(rec, caller) || predatesAccount(rec, await accountMadeAt(ctx.storage, caller))) {
    throw new DocsignError('NOT_FOUND', 404, 'No such signing request.');
  }
  return rec;
}

export async function listRequests(
  ctx: DocsignCtx, caller: CallerContext, opts: { state?: 'open' | 'complete' | 'cancelled' | 'waiting-for-me'; limit?: number } = {},
): Promise<DocSignRecord[]> {
  const keys = new Set([partyKey(caller.principal), partyKey(caller.ownerGhii)]);
  const ids = new Set<string>();
  for (const k of keys) for (const id of (await readIndex(ctx.storage, k)).ids) ids.add(id);
  const out: DocSignRecord[] = [];
  const accountCreatedAt = await accountMadeAt(ctx.storage, caller);
  for (const id of ids) {
    const rec = await readRequest(ctx.storage, id);
    if (!rec || !canRead(rec, caller) || predatesAccount(rec, accountCreatedAt)) continue;
    if (opts.state === 'waiting-for-me') {
      if (rec.state !== 'open' || rec.signatures[caller.principal] || !rec.parties.some((p) => p.identity === caller.principal)) continue;
    } else if (opts.state && rec.state !== opts.state) continue;
    out.push(rec);
  }
  out.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  return out.slice(0, Math.min(opts.limit ?? 50, 200));
}

export async function cancelRequest(ctx: DocsignCtx, caller: CallerContext, id: string): Promise<DocSignRecord> {
  const account = await accountMark(ctx.storage, caller.principal);
  creatorOnly(await getRequest(ctx, caller, id), caller, 'cancel');
  const rec = await changeRequest(ctx, id, async (r) => {
    await assertSameAccount(ctx.storage, caller.principal, account);
    if (r.state !== 'open') throw new DocsignError('NOT_OPEN', 409, `The request is ${r.state}.`);
    r.state = 'cancelled';
    r.cancelledAt = new Date().toISOString();
    return r;
  });
  await forgetSigned(ctx.storage, rec);
  return rec;
}

function creatorOnly(rec: DocSignRecord, caller: CallerContext, act: 'cancel' | 'delete'): void {
  if (rec.createdBy !== caller.principal && !(rec.createdBy.includes('#') && ownsAgent(caller.principal, rec.createdBy))) {
    throw new DocsignError('FORBIDDEN', 403, `Only whoever created the request can ${act} it.`);
  }
}

/** Where the node keeps the PDFs it refused from a wallet for one request (eudi.ts), in each signer's files. */
export const rejectedPrefix = (id: string): string => `docsign/${id}/rejected-`;

/**
 * Delete a request nobody has signed: a draft, a mistake, a test. Its creator only, as for cancel.
 * A request that carries a signature is a record of something that happened and is never deleted;
 * cancel it instead. With the request go the files the node stored FOR it in a party's files
 * (the PDF kept for wallet signing, every PDF a wallet returned and the node refused), unless another
 * request of the same document still uses the same stored PDF.
 */
export async function deleteRequest(ctx: DocsignCtx, caller: CallerContext, id: string): Promise<{ id: string; files_removed: number }> {
  const account = await accountMark(ctx.storage, caller.principal);
  creatorOnly(await getRequest(ctx, caller, id), caller, 'delete');
  await assertSameAccount(ctx.storage, caller.principal, account);
  return removeUnsigned(ctx, id, caller.principal);
}

/** deleteRequest without the question of who asks: the caller has answered it (account erasure is the other one). */
export async function removeUnsigned(ctx: DocsignCtx, id: string, by: string): Promise<{ id: string; files_removed: number }> {
  // Closed first, on its version: nobody can sign it any more while its files and index entries go.
  const rec = await changeRequest(ctx, id, (r) => {
    if (Object.keys(r.signatures).length) {
      throw new DocsignError('HAS_SIGNATURES', 409, 'Someone has signed this request, so it is a record and stays. Cancel it instead.');
    }
    if (r.state === 'cancelled') return UNCHANGED;
    r.state = 'cancelled';
    r.cancelledAt = new Date().toISOString();
    return r;
  });
  const files: { owner: string; key: string }[] = [];
  const src = rec.document.source;
  if (src?.key.startsWith('docsign/')) {
    let shared = false;
    for (const other of (await readIndex(ctx.storage, hashKey(rec.document.sha256))).ids) {
      if (other === id) continue;
      const o = (await readRequest(ctx.storage, other))?.document.source;
      if (o?.owner === src.owner && o.key === src.key) { shared = true; break; }
    }
    if (!shared) files.push(src);
  }
  for (const p of rec.parties) {
    if (p.kind === 'email') continue;
    const kept = await ctx.storage.listStorageFilesPage(p.identity, { prefix: rejectedPrefix(id), limit: 1000 });
    files.push(...kept.map((f) => ({ owner: p.identity, key: f.key })));
  }
  let removed = 0;
  for (const f of files) {
    const out = await removeStorageFile({ storage: ctx.storage, config: ctx.config }, f.owner, f.key);
    if (out.ok) removed++;
  }
  await removeFromIndex(ctx.storage, hashKey(rec.document.sha256), id);
  for (const p of new Set([...rec.parties.map((x) => x.identity), rec.createdBy])) await removeFromIndex(ctx.storage, partyKey(p), id);
  await ctx.storage.deleteMemory(NS, reqKey(id), by);
  return { id, files_removed: removed };
}

// ── signing ──

const pendingIntents = new Map<string, { intent: SignIntent; expires: number }>();

function partyCheck(rec: DocSignRecord, caller: CallerContext): void {
  partyCheckFor(rec, caller.principal);
}

function partyCheckFor(rec: DocSignRecord, signer: string): void {
  if (rec.state !== 'open') throw new DocsignError('NOT_OPEN', 409, `The request is ${rec.state}; nothing can be signed.`);
  if (!rec.parties.some((p) => p.identity === signer)) {
    throw new DocsignError('NOT_A_PARTY', 403, `You sign as ${signer}, which is not a party to this request. A person signs for themselves; an agent signs as itself.`);
  }
  if (rec.signatures[signer]) throw new DocsignError('ALREADY_SIGNED', 409, 'You have already signed this request.');
}

/** Start a passkey signature: the options for navigator.credentials.get(), bound to this document and signer. */
export async function beginPasskeySignature(ctx: DocsignCtx, caller: CallerContext, id: string): Promise<{ ceremony_id: string; options: unknown; intent: SignIntent }> {
  refuseVisitor(caller);
  const rec = await getRequest(ctx, caller, id);
  partyCheck(rec, caller);
  if (caller.principal.includes('#') || caller.kind === 'agent' || caller.kind === 'ecosystem') {
    throw new DocsignError('METHOD_NOT_ALLOWED', 400, 'A passkey belongs to a person. An agent signs with its key or its session.');
  }
  const intent: SignIntent = { type: 'aimeat-docsign-intent/v1', request: rec.id, document: rec.document.sha256, signer: caller.principal, nonce: randomBytes(16).toString('hex') };
  const begun = await beginSigning(ctx.config, ctx.storage, caller.owner, intentChallenge(intent));
  if (!begun.ok) throw new DocsignError(begun.code, begun.status, begun.message);
  const now = Date.now();
  for (const [k, v] of pendingIntents) if (v.expires < now) pendingIntents.delete(k);
  pendingIntents.set(begun.data.ceremony_id, { intent, expires: now + INTENT_TTL_MS });
  return { ...begun.data, intent };
}

export interface SignInput {
  method: SignMethod;
  /** passkey: the ceremony beginPasskeySignature returned, and the browser's answer. */
  ceremony_id?: string;
  response?: Record<string, unknown>;
  /** key: base64 Ed25519 signature over keyMessage(request, sha256, signer). */
  signature?: string;
}

/**
 * How the caller's credential was made, where that decides a method. `via: 'pat'` is set where a
 * personal access token is resolved (auth/middleware.ts, the PAT-backed refresh in routes/auth.ts).
 */
export interface SignCredential { via?: string }

export async function signRequest(ctx: DocsignCtx, caller: CallerContext, id: string, input: SignInput, credential: SignCredential = {}): Promise<DocSignRecord> {
  refuseVisitor(caller);
  const account = await requireAccount(ctx.storage, caller.principal);
  const rec = await getRequest(ctx, caller, id);
  partyCheck(rec, caller);
  let passkey: PasskeyEvidence | undefined;
  let key: KeyEvidence | undefined;
  let userVerified: boolean | null = null;

  if (input.method === 'passkey') {
    const pending = input.ceremony_id ? pendingIntents.get(input.ceremony_id) : undefined;
    if (input.ceremony_id) pendingIntents.delete(input.ceremony_id);
    if (!pending || pending.intent.request !== rec.id || pending.intent.signer !== caller.principal) {
      throw new DocsignError('PASSKEY_CHALLENGE_EXPIRED', 400, 'That signing ceremony is not open any more. Start again.');
    }
    const done = await finishSigning(ctx.config, ctx.storage, { ceremonyId: input.ceremony_id!, owner: caller.owner, response: (input.response ?? {}) as never });
    if (!done.ok) throw new DocsignError(done.code, done.status, done.message);
    userVerified = true;
    passkey = {
      credentialId: done.data.passkey.id, publicKey: done.data.passkey.publicKey, origin: done.data.origin,
      intent: pending.intent, assertion: input.response ?? {},
    };
  } else if (input.method === 'key') {
    const publicKey = await registeredKey(ctx.storage, caller.principal);
    if (!publicKey) throw new DocsignError('NO_KEY', 409, 'You have no registered signing key on this node. Use a passkey or your session.');
    const message = keyMessage(rec.id, rec.document.sha256, caller.principal);
    if (!input.signature || !(await verifyEd25519(publicKey, message, input.signature))) {
      throw new DocsignError('BAD_SIGNATURE', 422, `The signature does not verify. Sign the exact string "${message}" with your registered Ed25519 key.`);
    }
    key = { publicKey, signature: input.signature, message };
  } else if (input.method === 'session') {
    // A press inside an app is not proof that the person pressed it: an app signs with a passkey.
    if (caller.kind === 'app') throw new DocsignError('METHOD_NOT_ALLOWED', 400, 'From an app, a person signs with a passkey.');
    if (caller.kind === 'owner' && !caller.inPerson) throw new DocsignError('METHOD_NOT_ALLOWED', 400, 'Sign in person, or use a passkey.');
    // An owner-level personal access token is a program the person made, not the person at this
    // node's page, so its press proves no more than an app's does (decision "Document signing:
    // memory scopes, passkey for people", 2026-10-09; feature-list audit #37).
    if (caller.kind === 'owner' && credential.via === 'pat') {
      throw new DocsignError('METHOD_NOT_ALLOWED', 400,
        'A personal access token is a program acting for you, so it cannot sign with your session. Sign with a passkey, or press Sign on the request while signed in to this server.');
    }
  } else {
    throw new DocsignError('INVALID_INPUT', 400, 'method is passkey, key or session.');
  }

  // The evidence above names the request and its document, which never change, and is checked once (a
  // passkey ceremony works once). Whether this party may still sign is asked again on every attempt.
  const assurance = await assuranceOf(ctx.storage, caller, userVerified);
  return storeSignature(ctx, id, async (now) => {
    partyCheck(now, caller);
    await assertSameAccount(ctx.storage, caller.principal, account);
    return sealInto(ctx, now, caller.principal, input.method, { passkey, key }, assurance);
  });
}

/**
 * Write one signature into a request (changeRequest: `sign` runs again when somebody else wrote it
 * meanwhile), then list the request under the hashes that find it.
 */
export async function storeSignature(ctx: DocsignCtx, id: string, sign: (rec: DocSignRecord) => Promise<DocSignRecord>): Promise<DocSignRecord> {
  const rec = await changeRequest(ctx, id, sign);
  try {
    await noteSigned(ctx.storage, rec);
  } catch (err) {
    // The signature is given and stored, so the answer is not a failure. The next signature lists the request again.
    logger.error('docsign: a signed request could not be listed for the lookup by hash', { request: id, error: String(err) });
  }
  return rec;
}

/** Seal one signer's statement into the request. The caller writes it, through storeSignature. */
export async function sealInto(
  ctx: DocsignCtx, rec: DocSignRecord, signer: string, method: SignMethod,
  ev: { passkey?: PasskeyEvidence; key?: KeyEvidence; wallet?: WalletEvidence; link?: LinkEvidence }, assurance: Assurance,
): Promise<DocSignRecord> {
  const nodeKey = await ctx.storage.getNodeKey();
  if (!nodeKey) throw new DocsignError('NODE_KEY_MISSING', 503, 'This node has no signing key yet.');
  // A party who signs for a company is on its confirmed list now, and the company's signers meet its
  // rule now, not only when the request was made.
  const forCompany = rec.company?.signers.includes(signer) ? rec.company : undefined;
  if (forCompany) {
    const refusal = await signatureRefusal(ctx.storage, forCompany, signer, Object.keys(rec.signatures));
    if (refusal) throw new DocsignError(refusal.code, refusal.status, refusal.message);
  }
  const statement: SealedStatement = {
    type: 'aimeat-docsign/v1', node: ctx.config.nodeId, request: rec.id, title: rec.title,
    document: { sha256: rec.document.sha256, name: rec.document.name, size: rec.document.size },
    signer, signerName: rec.parties.find((p) => p.identity === signer)?.name ?? null,
    signedAt: new Date().toISOString(), method, assurance,
    evidence: evidenceHash(ev.passkey ?? ev.key ?? ev.wallet ?? ev.link ?? null),
    // A test-anchored wallet signature says so in what the node seals, so the checks and the public
    // lookup can say it too. Every other statement has no such field.
    ...(ev.wallet?.validation.test ? { test: true as const } : {}),
    // What the node could not establish is sealed with the signature it qualifies (secaudit2026oct22).
    ...(ev.wallet?.caveats?.length ? { caveats: ev.wallet.caveats } : {}),
    // Whose certificate the node matched with the signer, so the seal and the lookup name it (lead 3924).
    ...(ev.wallet ? { certificate: { subject: ev.wallet.certificate.subject, issuer: ev.wallet.certificate.issuer } } : {}),
    // The company this signer signs for, sealed with the signature (company-signing.ts).
    ...(forCompany ? { forCompany: { name: forCompany.name, businessId: forCompany.businessId } } : {}),
  };
  const seal = await sealStatement(statement, nodeKey);
  rec.signatures[signer] = {
    statement, seal, ...(ev.passkey ? { passkey: ev.passkey } : {}), ...(ev.key ? { key: ev.key } : {}), ...(ev.wallet ? { wallet: ev.wallet } : {}), ...(ev.link ? { link: ev.link } : {}),
  };
  if (rec.parties.every((p) => rec.signatures[p.identity])) {
    rec.state = 'complete';
    rec.completedAt = statement.signedAt;
  }
  return rec;
}

// ── wallet signatures (services/docsign/eudi.ts holds the protocol) ──

/**
 * Who signs when `caller` starts a wallet signature on request `id`, and which PDF the wallet must
 * be given. A wallet belongs to a person: a person signs as themselves, and an agent or an app
 * acting for a person starts it for that person, who then confirms in their own wallet. `account` is
 * the signer's mark (account-mark.ts), read before the checks.
 */
export async function walletSigner(
  ctx: DocsignCtx, caller: CallerContext, id: string,
): Promise<{ rec: DocSignRecord; signer: string; account: string; expectedSha256: string }> {
  refuseVisitor(caller);
  const signer = caller.kind === 'agent' || caller.kind === 'ecosystem' || caller.kind === 'app' ? caller.ownerGhii : caller.principal;
  const account = await requireAccount(ctx.storage, signer);
  const rec = await getRequest(ctx, caller, id);
  if (signer.includes('#')) throw new DocsignError('METHOD_NOT_ALLOWED', 400, 'A wallet belongs to a person; an agent signs with its key or its session.');
  partyCheckFor(rec, signer);
  return { rec, signer, account, expectedSha256: rec.walletDocument?.sha256 ?? rec.document.sha256 };
}

/**
 * Seal a wallet signature, once the wallet's PDF has been checked and stored. Refused when the
 * request moved on meanwhile: it closed, this signer signed some other way, or another wallet
 * signature changed which PDF is the latest. With `account` (account-mark.ts, read when the session
 * started) also when the signer's account is not that one any more.
 */
export async function recordWalletSignature(
  ctx: DocsignCtx, id: string, signer: string, inputSha256: string, wallet: WalletEvidence, name: string, account?: string,
): Promise<DocSignRecord> {
  const ghii = await ctx.storage.getGHII(signer);
  const assurance: Assurance = { verificationLevel: ghii?.verificationLevel ?? 0, userVerified: true, principalKind: 'person' };
  // storeSignature lists the signed PDF's hash too, and only once the signature is stored: a seal that
  // throws (no node key, a storage error) left the hash pointing at a request that holds no such
  // signature (secaudit 2026-10-10 I15).
  return storeSignature(ctx, id, async (rec) => {
    walletStillOpen(rec, signer, inputSha256);
    if (account !== undefined) await assertSameAccount(ctx.storage, signer, account);
    rec.walletDocument = { sha256: wallet.signed.sha256, size: wallet.signed.size, owner: wallet.signed.owner, key: wallet.signed.key, name };
    delete rec.walletLastAttempt;
    return sealInto(ctx, rec, signer, 'eudi-wallet', { wallet }, assurance);
  });
}

/** The checks recordWalletSignature makes, as a throw: the request is open, the signer is a party
 *  who has not signed, and the wallet was given the request's latest PDF. */
function walletStillOpen(rec: DocSignRecord, signer: string, inputSha256: string): void {
  partyCheckFor(rec, signer);
  if ((rec.walletDocument?.sha256 ?? rec.document.sha256) !== inputSha256) {
    throw new DocsignError('CONFLICT', 409, 'Someone else signed this request with a wallet meanwhile. Start again with the latest signed PDF.');
  }
}

/**
 * The same checks before the wallet's PDF is stored (services/docsign/eudi.ts), so an answer for a
 * request that was cancelled, signed or moved on meanwhile writes nothing to the signer's files and
 * charges nothing to their quota (secaudit 2026-10-10 I14). recordWalletSignature checks again
 * inside the change that writes the signature, for the race that remains.
 */
export async function checkWalletSignature(ctx: DocsignCtx, id: string, signer: string, inputSha256: string): Promise<void> {
  walletStillOpen(await loadRequest(ctx, id), signer, inputSha256);
}

/**
 * Remember where a party stored the request's own document, for a request that was made from a
 * hash alone: the next wallet signature then starts without the file being sent again. Only the
 * first place is kept, and only for the bytes the request names. `account` is the mark of `source.owner`.
 */
export async function noteDocumentSource(ctx: DocsignCtx, id: string, source: { owner: string; key: string }, account: string): Promise<void> {
  await changeRequest(ctx, id, async (rec) => {
    await assertSameAccount(ctx.storage, source.owner, account);
    if (rec.document.source) return UNCHANGED;
    rec.document.source = source;
    return rec;
  });
}

/**
 * Note on the request why a wallet's answer was refused (services/docsign/eudi.ts). Every party reads it.
 * With `account`, the signer's mark from the session's start, nothing is noted about an erased account.
 */
export async function noteWalletAttempt(
  ctx: DocsignCtx, id: string, attempt: NonNullable<DocSignRecord['walletLastAttempt']>, account?: string,
): Promise<void> {
  await changeRequest(ctx, id, async (rec) => {
    if (account !== undefined) await assertSameAccount(ctx.storage, attempt.signer, account);
    rec.walletLastAttempt = attempt;
    return rec;
  });
}

/**
 * A file a party stored for this request, read for another party: the signed PDF a wallet returned
 * (in the signer's files) or the request's own document (in the creator's files). Reading it here
 * is the request's own purpose, shared with the parties who agreed to sign the same document. A
 * classification label the owner put on the file still decides, through the same reader GET
 * /v1/storage/{key} uses, and so do the labels a data package version keeps when the file is one of its
 * files (as GET /v1/pub asks). A file whose bytes no longer have the recorded hash is not it.
 */
async function requestFile(ctx: DocsignCtx, caller: CallerContext, owner: string, key: string, sha256: string): Promise<Buffer | null> {
  const meta = await ctx.storage.getStorageFileMeta(owner, key);
  const shown = meta ? await storedFileShownTo(ctx, readerFor(ctx, caller.auth), owner, key, meta) : undefined;
  const file = shown ? await ctx.storage.getStorageFile(owner, key) : null;
  return file && documentHash(file.data) === sha256 ? file.data : null;
}

/** The newest wallet-signed PDF of a request, for any party who may read the request. */
export async function signedDocument(ctx: DocsignCtx, caller: CallerContext, id: string): Promise<{ data: Buffer; name: string; sha256: string }> {
  const rec = await getRequest(ctx, caller, id);
  const doc = rec.walletDocument;
  if (!doc) throw new DocsignError('NOT_FOUND', 404, 'Nobody has signed this request with a wallet yet, so there is no signed PDF.');
  const data = await requestFile(ctx, caller, doc.owner, doc.key, doc.sha256);
  if (!data) throw new DocsignError('GONE', 410, 'The signed PDF is no longer in the signer\'s files. Ask them for a copy; its hash still finds this request.');
  return { data, name: doc.name, sha256: doc.sha256 };
}

/**
 * The PDF a wallet signs next, when this node holds it: the newest wallet-signed PDF, or else the
 * request's document when it was created from a stored file. Null when neither is here (the
 * request was made from a hash alone), and the caller then sends the file.
 */
export async function nextPdfToSign(ctx: DocsignCtx, caller: CallerContext, id: string): Promise<{ data: Buffer; name: string } | null> {
  const rec = await getRequest(ctx, caller, id);
  if (rec.walletDocument) {
    const data = await requestFile(ctx, caller, rec.walletDocument.owner, rec.walletDocument.key, rec.walletDocument.sha256);
    return data ? { data, name: rec.walletDocument.name } : null;
  }
  const src = rec.document.source;
  if (!src) return null;
  const data = await requestFile(ctx, caller, src.owner, src.key, rec.document.sha256);
  return data ? { data, name: rec.document.name } : null;
}

async function registeredKey(storage: Storage, identity: string): Promise<string | null> {
  if (identity.includes('#')) return (await storage.getAgent(identity))?.publicKey ?? null;
  const ghii = await storage.getGHII(identity);
  return ghii ? (await storage.getOwner(ghii.username))?.publicKey ?? null : null;
}

// ── verification: services/docsign/internal/verify-signatures.ts (moved 2026-10-25, max-file-lines) ──

export { verifyRecordSignatures };
export type { SignatureCheck } from './internal/verify-signatures.js';

// ── public lookup: services/docsign/public-lookup.ts (moved 2026-12-23, max-file-lines) ──

export { publicView, findByHash, lookupWithNodeKey } from './public-lookup.js';
export type { PublicSignature, PublicRequestView } from './public-lookup.js';

/** The SHA-256 of a file, as the request and the lookup name it. */
export const documentHash = (bytes: Buffer): string => createHash('sha256').update(bytes).digest('hex');

export { canonicalJson };
