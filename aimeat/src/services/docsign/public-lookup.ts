/**
 * @file src/services/docsign/public-lookup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who signed a document, by its SHA-256, for anyone who has the document: no account is
 *   needed. Moved out of records.ts (max-file-lines), which exports every name as before. It shows
 *   the signatures given, never who has yet to sign.
 *
 *   THE INDEX HOLDS SIGNED REQUESTS ONLY. A request joins `docsign.signed.<sha256>` at its first
 *   signature and leaves it when it is cancelled. The older index `docsign.hash.<sha256>` holds every
 *   request made for the document, and the lookup read its newest 50 entries, so 50 unsigned requests
 *   of one account hid the genuine signature. The first read of a document that has only the old
 *   index makes the new one from it, once.
 *
 *   NO ACCOUNT HIDES ANOTHER'S SIGNATURE. One answer shows at most 50 requests, chosen one per
 *   account at a time, the oldest first, and `total` says how many there are.
 *
 *   A SIGNER'S PERSONAL NUMBER IS NOT SHOWN. The subject of a qualified certificate holds it. The
 *   lookup gives the holder's name, organisation and country; the parties of the request read the
 *   whole subject in the request itself.
 * @structure PublicSignature · PublicRequestView · publicCertificate · publicView · noteSigned ·
 *   forgetSigned · findByHash · lookupWithNodeKey
 * @usage const { requests, total } = await findByHash(ctx, sha256);
 * @version-history
 *   v1.1.0 — 2026-12-23 — A request cancelled while its signature was being listed is taken out again, and
 *     `total` leaves out an entry whose request is not signed any more (security review portion 51,
 *     change-prover).
 *   v1.0.0 — 2026-12-23 — Initial: moved from records.ts; the index of signed requests, the choice of
 *     what one answer shows and `total` (F-0da93daa62), and the certificate subject without the
 *     personal number (F-94bd29670d). Security review portion 51.
 */
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import type { SignMethod, Assurance, StatementCaveat } from './statement.js';
import { verifyRecordSignatures } from './internal/verify-signatures.js';
import { maskEmailSigner } from './email-party.js';
import { type DocSignRecord } from './internal/request-types.js';
import { DocsignError, type DocsignCtx } from '../docsign-record/errors.js';
import { NS, accountTag, addToIndex, hashKey, indexOf, newRecord, readIndex, readRequest, removeFromIndex, type RequestIndex } from './internal/request-store.js';

const signedKey = (sha: string): string => `docsign.signed.${sha}`;
/** The most requests one answer shows. */
const MAX_SHOWN = 50;

export interface PublicSignature {
  signer: string;
  signerName: string | null;
  signedAt: string;
  method: SignMethod;
  assurance: Assurance;
  valid: boolean;
  /** A wallet signature from an EU reference-wallet test certificate: a test with no legal effect. */
  test: boolean;
  /** What the node could not establish when it sealed the signature, as sealed; empty when nothing. */
  caveats: StatementCaveat[];
  /**
   * A wallet signature's certificate: the holder's name, organisation and country from the sealed
   * subject, and the issuer. The personal number stays with the parties. Null for other methods and older seals.
   */
  certificate: { subject: string; issuer: string | null } | null;
  /** The company this signer signed for, as sealed; null when they signed for themselves. */
  forCompany: { name: string; businessId: string | null } | null;
}

export interface PublicRequestView {
  id: string;
  title: string;
  state: DocSignRecord['state'];
  document: { sha256: string; name: string; size: number };
  createdAt: string;
  completedAt: string | null;
  partiesTotal: number;
  signatures: PublicSignature[];
}

/** The parts of a certificate subject (x509-info.ts writes `KEY=value, KEY=value`) anyone may read. */
const PUBLIC_SUBJECT_KEYS = new Set(['CN', 'SN', 'G', 'O', 'C']);

/** A certificate's subject without its serial number, also where another part repeats that number. */
export function publicCertificate(cert: { subject: string; issuer: string | null } | null): PublicSignature['certificate'] {
  if (!cert) return null;
  const parts = cert.subject.split(/, (?=[A-Za-z0-9.]+=)/).map((p) => {
    const eq = p.indexOf('=');
    return eq > 0 ? { key: p.slice(0, eq), value: p.slice(eq + 1) } : { key: 'CN', value: p };
  });
  // "PNOFI-010190-123A" (ETSI EN 319 412-1) is repeated in some common names as "010190-123A".
  const numbers = parts.filter((p) => p.key === 'serialNumber')
    .flatMap((p) => [p.value, p.value.replace(/^[A-Z]{3}[A-Z]{2}-/, '')]).filter((n) => n.length >= 4);
  const clean = (v: string) => numbers.reduce((text, n) => text.replaceAll(n, ''), v).replace(/\s+/g, ' ').trim();
  const shown = parts.filter((p) => PUBLIC_SUBJECT_KEYS.has(p.key)).map((p) => ({ key: p.key, value: clean(p.value) })).filter((p) => p.value);
  return { subject: shown.map((p) => `${p.key}=${p.value}`).join(', '), issuer: cert.issuer };
}

export async function publicView(ctx: DocsignCtx, rec: DocSignRecord): Promise<PublicRequestView> {
  const checks = await verifyRecordSignatures(ctx, rec);
  return {
    id: rec.id, title: rec.title, state: rec.state,
    document: { sha256: rec.document.sha256, name: rec.document.name, size: rec.document.size },
    createdAt: rec.createdAt, completedAt: rec.completedAt, partiesTotal: rec.parties.length,
    // An email party's address is personal data: the lookup, open to anyone who holds the file, shows it masked and without the name.
    signatures: checks.map((c) => ({
      signer: maskEmailSigner(c.signer), signerName: c.signer.startsWith('email:') ? null : c.signerName, signedAt: c.signedAt, method: c.method, assurance: c.assurance, valid: c.valid, test: c.test, caveats: c.caveats, certificate: publicCertificate(c.certificate),
      forCompany: rec.signatures[c.signer]?.statement.forCompany ?? null,
    })),
  };
}

// ── the index of signed requests ──

const isShown = (rec: DocSignRecord | null): rec is DocSignRecord =>
  !!rec && rec.state !== 'cancelled' && Object.keys(rec.signatures).length > 0;

/** The hashes that find a request: its document's, and each PDF a wallet returned for it. */
const hashesOf = (rec: DocSignRecord): string[] =>
  [...new Set([rec.document.sha256, ...Object.values(rec.signatures).flatMap((s) => (s.wallet ? [s.wallet.signed.sha256] : []))])];

/** The signed requests of one hash. Made from the older index when only that exists. */
async function signedIndex(storage: Storage, sha: string): Promise<RequestIndex> {
  const rec = await storage.getMemory(NS, signedKey(sha));
  if (rec) return indexOf(rec.value);
  const old = await storage.getMemory(NS, hashKey(sha));
  if (!old) return { ids: [], by: {} };
  const made: RequestIndex = { ids: [], by: {} };
  for (const id of indexOf(old.value).ids) {
    const r = await readRequest(storage, id);
    if (isShown(r)) { made.ids.push(id); made.by[id] = accountTag(r.createdBy); }
  }
  await storage.createMemoryIfAbsent(newRecord(signedKey(sha), made, 'docsign-index'));
  // Read again: a signature given meanwhile may have made the record first.
  return readIndex(storage, signedKey(sha));
}

/**
 * List a request under the hashes that find it, once it has a signature. A cancellation that lands
 * between the signature and this listing has nothing to take out yet, so the request is read once more
 * after the listing and taken out again when it is no longer shown.
 */
export async function noteSigned(storage: Storage, rec: DocSignRecord): Promise<void> {
  if (!isShown(rec)) return;
  for (const sha of hashesOf(rec)) {
    await signedIndex(storage, sha);
    await addToIndex(storage, signedKey(sha), rec.id, rec.createdBy);
  }
  if (!isShown(await readRequest(storage, rec.id))) await forgetSigned(storage, rec);
}

/** Take a cancelled request out of the lookup. */
export async function forgetSigned(storage: Storage, rec: DocSignRecord): Promise<void> {
  if (!Object.keys(rec.signatures).length) return;
  for (const sha of hashesOf(rec)) {
    await signedIndex(storage, sha);
    await removeFromIndex(storage, signedKey(sha), rec.id);
  }
}

/**
 * Which of the listed requests one answer shows, newest first as listed: the oldest of every account,
 * then the second of every account, and so on.
 */
function shownOf({ ids, by }: RequestIndex): string[] {
  const seen = new Map<string, number>();
  const ranked = [...ids].reverse().map((id, age) => {
    const account = by[id] ?? id;
    const turn = seen.get(account) ?? 0;
    seen.set(account, turn + 1);
    return { id, age, turn };
  });
  const chosen = new Set(ranked.sort((a, b) => a.turn - b.turn || a.age - b.age).slice(0, MAX_SHOWN).map((x) => x.id));
  return ids.filter((id) => chosen.has(id));
}

/**
 * The AIMEAT signing requests somebody has signed for a document, by its hash, and how many there
 * are. Cancelled requests and requests nobody has signed are left out: every request the answer could
 * show is read, and an entry of one that is not signed any more is taken off the list and not counted.
 * Past MAX_SHOWN the rest is counted as listed, because reading up to 2000 requests for one answer
 * anybody may ask for costs too much.
 */
export async function findByHash(ctx: DocsignCtx, sha256: string): Promise<{ requests: PublicRequestView[]; total: number }> {
  const sha = sha256.toLowerCase();
  if (!/^[0-9a-f]{64}$/.test(sha)) throw new DocsignError('INVALID_INPUT', 400, 'sha256 must be 64 hex characters.');
  const index = await signedIndex(ctx.storage, sha);
  const requests: PublicRequestView[] = [];
  let stale = 0;
  for (const id of shownOf(index)) {
    const rec = await readRequest(ctx.storage, id);
    if (isShown(rec)) { requests.push(await publicView(ctx, rec)); continue; }
    // A listed request had a signature, and only a cancelled or deleted one has none to show, so the
    // entry never becomes right again.
    stale++;
    try {
      await removeFromIndex(ctx.storage, signedKey(sha), id);
    } catch (err) {
      // The answer is right without it; the next lookup tries again.
      logger.warn('docsign: a request that is not signed any more was not taken off the lookup\'s list', { request: id, error: String(err) });
    }
  }
  return { requests, total: index.ids.length - stale };
}

/** The public lookup with what a third party needs to check the seals without this node: the node's key. */
export async function lookupWithNodeKey(ctx: DocsignCtx, sha256: string): Promise<{
  sha256: string; requests: PublicRequestView[]; total: number; node: { id: string; public_key: string | null; key_url: string };
}> {
  const { requests, total } = await findByHash(ctx, sha256);
  const nodeKey = await ctx.storage.getNodeKey();
  return {
    sha256: sha256.toLowerCase(), requests, total,
    node: { id: ctx.config.nodeId, public_key: nodeKey?.publicKey ?? null, key_url: `${ctx.config.baseUrl}/.well-known/aimeat` },
  };
}
