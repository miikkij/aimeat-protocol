/**
 * @file src/services/docsign/internal/crl.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads what a certificate revocation list (RFC 5280 section 5) says about one
 *   certificate. A CA's list can hold a million serial numbers. A full ASN.1 tree of that is too large
 *   to build (ber.ts refuses one of that size, and rightly), so the list is walked as tag, length and
 *   value: the names and times at its start, each entry's serial number, and the extensions at its end.
 *
 *   The walk is work the certificate's own address decides the size of. It draws on the check's budget,
 *   lets other requests run between blocks of entries, and runs once per list and certificate within a
 *   check.
 * @structure CrlAnswer · readCrl
 * @usage const a = await readCrl(der, cert, issuer);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Moved from revocation.ts. The walk allocates nothing per entry, pauses and is
 *     kept for the check (F-be45cec609); a list must be issued in the issuer's name, and one that says it
 *     is a part of the whole, or carries a critical extension this node cannot read, says "good" only
 *     where that part covers the certificate (F-59641540b8; security review portion 51). The elements
 *     around the entries are read one at a time up to the number the structure has (`inside`), and
 *     what the list decides the count of draws on the check's budget. A date that cannot be read leaves
 *     a revoked certificate revoked.
 */
import { randomUUID } from 'node:crypto';
import { AlgorithmIdentifier, Name } from '@peculiar/asn1-x509';
import { logger } from '../../../utils/logger.js';
import { breathe, checkMemo, spendWork } from './check-budget.js';
import { readAs, timeOf } from './ber.js';
import { verifySignature } from './cms-verify.js';
import { nameParts, type CertInfo } from './x509-info.js';
import { certNames, isoOrNull, reasonOf, type RevocationResult } from './revocation-answer.js';

export interface CrlAnswer {
  result: RevocationResult | null;
  /** Why the list gave no answer. */
  note?: string;
  thisUpdate?: Date;
  nextUpdate?: Date | null;
}

interface Tlv { tag: number; start: number; header: number; end: number }

function tlv(buf: Buffer, at: number): Tlv {
  const tag = buf[at]!;
  let len = buf[at + 1]!;
  let header = 2;
  if (len & 0x80) {
    const n = len & 0x7f;
    if (n === 0 || n > 4) throw new Error('unsupported length');
    len = 0;
    for (let i = 0; i < n; i++) len = len * 256 + buf[at + 2 + i]!;
    header += n;
  }
  const end = at + header + len;
  if (!(end <= buf.length)) throw new Error('truncated');
  return { tag, start: at, header, end };
}

const content = (buf: Buffer, t: Tlv): Buffer => buf.subarray(t.start + t.header, t.end);

/**
 * The elements inside `t`, of which the structure allows `most`. The list decides how many there are, so
 * the reading stops at the first one too many, and each one read draws on the check's budget.
 */
function inside(buf: Buffer, t: Tlv, most: number): Tlv[] {
  const out: Tlv[] = [];
  for (let at = t.start + t.header; at < t.end;) {
    if (out.length === most) throw new Error('more elements than the structure has');
    spendWork(1);
    const e = tlv(buf, at);
    out.push(e);
    at = e.end;
  }
  return out;
}
/** Extensions of a list or an entry, and names of a distribution point, this reader goes through. A real list has a handful. */
const MAX_LISTED = 64;
/** A distribution point's name longer than this is not looked for in the certificate. */
const MAX_NAME_BYTES = 4_096;

const derTime = (buf: Buffer, t: Tlv): Date => timeOf(t.tag, content(buf, t));

const isTime = (tag: number) => tag === 0x17 || tag === 0x18;

/** Encoded: id-ce-cRLReasons 2.5.29.21, issuingDistributionPoint 2.5.29.28. */
const REASON_CODE = Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x15]);
const DISTRIBUTION_POINT = Buffer.from([0x06, 0x03, 0x55, 0x1d, 0x1c]);

/** The extensions in the SEQUENCE at `list`: the encoded OID, critical or not, and the value's content. */
function extensions(buf: Buffer, list: Tlv): { oid: Buffer; critical: boolean; value: Buffer }[] {
  return inside(buf, list, MAX_LISTED).map((e) => {
    const [oid, ...rest] = inside(buf, e, 3); // extnID, critical (optional), extnValue
    const critical = rest[0]?.tag === 0x01 && buf[rest[0].end - 1] !== 0;
    return { oid: buf.subarray(oid!.start, oid!.end), critical, value: content(buf, rest[rest.length - 1]!) };
  });
}

/** The reasonCode among a CRL entry's extensions, which start at `at`. */
function entryReason(buf: Buffer, at: number, end: number): number | undefined {
  if (at >= end) return undefined;
  try {
    const value = extensions(buf, tlv(buf, at)).find((x) => x.oid.equals(REASON_CODE))?.value;
    return value?.length === 3 && value[0] === 0x0a ? value[2] : undefined;
  } catch (err) {
    // The entry says revoked whatever its extensions hold; with no reason the strictest reading applies.
    logger.info('docsign: the reason in a CRL entry could not be read', { error: String(err) });
    return undefined;
  }
}

/** An indirect list names certificates of several issuers, so a serial number on it is not this one's by itself. */
const INDIRECT = 'the CRL lists certificates of several issuers';

/**
 * Why the list may be silent about `cert` although it is revoked, from the list's own extensions; null
 * when it answers for every certificate of its issuer, this one included. RFC 5280 section 5.2: a list
 * with a critical extension the reader does not know must not be used to say good. The one it does know
 * says which part of the certificates the list is about (section 5.2.5).
 */
function silentAbout(list: { oid: Buffer; critical: boolean; value: Buffer }[], cert: CertInfo): string | null {
  for (const x of list) {
    if (!x.oid.equals(DISTRIBUTION_POINT)) {
      if (x.critical) return 'the CRL has a critical extension this node cannot read';
      continue;
    }
    for (const field of inside(x.value, tlv(x.value, 0), 6)) {
      // A flag is one byte and the reasons are three at most; a longer value is taken as set.
      const set = field.tag !== 0xa0 && (field.end - field.start > 8 || content(x.value, field).some((b) => b !== 0));
      if (field.tag === 0xa0) {
        // The part's names stand in the certificate's cRLDistributionPoints in the same encoding.
        const names = inside(x.value, field, 1).filter((n) => n.tag === 0xa0).flatMap((n) => inside(x.value, n, MAX_LISTED));
        const inCertificate = (n: Tlv): boolean => {
          spendWork(cert.der.length / 1_000);
          return n.end - n.start <= MAX_NAME_BYTES && cert.der.includes(x.value.subarray(n.start, n.end));
        };
        if (!names.some(inCertificate)) return 'the CRL is another part of the issuer\'s list';
      } else if (set && field.tag === 0x84) {
        return INDIRECT;
      } else if (set && !(field.tag === 0x81 && !cert.isCa) && !(field.tag === 0x82 && cert.isCa)) {
        return 'the CRL is about other certificates, or about some revocation reasons only';
      }
    }
  }
  return null;
}

/** The CRL's issuer is the certificate's issuer: the same encoding, or the same name in another encoding. */
function namesIssuer(crlIssuer: Buffer, cert: CertInfo, issuer: CertInfo): boolean {
  if (crlIssuer.equals(certNames(cert).issuer) || crlIssuer.equals(certNames(issuer).subject)) return true;
  const plain = (s: string) => s.normalize('NFKC').replace(/\s+/g, ' ').trim().toLowerCase();
  if (crlIssuer.length > MAX_NAME_BYTES) return false;
  spendWork(crlIssuer.length);
  return plain(nameParts(readAs(crlIssuer, Name)).text) === plain(issuer.subject.text);
}

/** Entries walked between two looks at the budget. */
const BLOCK_ENTRIES = 20_000;
/** What passing one entry costs, measured: the shortest entries, six million in 24 MB, take a third of a second. */
const ENTRY_STEPS = 0.07;

/** The entry of `serial` in the SEQUENCE at `list`, or null. Nothing is allocated for the others. */
async function findEntry(buf: Buffer, list: Tlv, serial: Buffer): Promise<{ date: Tlv; end: number } | null> {
  let at = list.start + list.header;
  while (at < list.end) {
    let n = 0;
    for (; n < BLOCK_ENTRIES && at < list.end; n++) {
      // An entry and its serial number are short: one length byte each. Anything else goes the long way.
      const long = buf[at + 1]! >= 0x80 || buf[at + 3]! >= 0x80;
      const entry = long ? tlv(buf, at) : null;
      const sn = entry ? tlv(buf, entry.start + entry.header) : null;
      const end = entry ? entry.end : at + 2 + buf[at + 1]!;
      let start = sn ? sn.start + sn.header : at + 4;
      const stop = sn ? sn.end : at + 4 + buf[at + 3]!;
      if (!(stop <= end && end <= list.end)) throw new Error('truncated');
      while (start < stop && buf[start] === 0) start++;
      if (stop - start === serial.length && buf.compare(serial, 0, serial.length, start, stop) === 0) return { date: tlv(buf, stop), end };
      at = end;
    }
    spendWork(n * ENTRY_STEPS);
    await breathe();
  }
  return null;
}

/** Is `cert` on the list `der`, signed by `issuer`? One answer per list and certificate within a check. */
export function readCrl(der: Buffer, cert: CertInfo, issuer: CertInfo): Promise<CrlAnswer> {
  return checkMemo(`crl:${listId(der)}:${cert.sha256}:${issuer.sha256}`, () => walk(der, cert, issuer));
}

/** A name for a list held in memory: hashing one again for each question would be the work the memo saves. */
const ids = new WeakMap<Buffer, string>();
function listId(der: Buffer): string {
  const id = ids.get(der) ?? randomUUID();
  ids.set(der, id);
  return id;
}

async function walk(der: Buffer, cert: CertInfo, issuer: CertInfo): Promise<CrlAnswer> {
  try {
    const [tbs, sigAlg, sigBits] = inside(der, tlv(der, 0), 3);
    // RSASSA-PSS states its parameters in some fifty bytes, the others in none.
    if (sigAlg!.end - sigAlg!.start > MAX_NAME_BYTES) return { result: null, note: 'CRL unreadable' };
    spendWork(sigAlg!.end - sigAlg!.start);
    const alg = readAs(der.subarray(sigAlg!.start, sigAlg!.end), AlgorithmIdentifier);
    const signature = content(der, sigBits!).subarray(1); // skip the unused-bits byte
    const signed = checkMemo(`crl-signature:${listId(der)}:${issuer.sha256}`, () =>
      verifySignature(issuer.x509, alg.algorithm, alg.parameters, alg.algorithm, der.subarray(tbs!.start, tbs!.end), signature).ok);
    if (!signed) return { result: null, note: 'CRL signature does not verify with the issuer' };

    // version (optional), signature algorithm, issuer, thisUpdate, nextUpdate (optional), entries (optional), [0] extensions
    const fields = inside(der, tbs!, 7);
    if (fields[0]?.tag === 0x02) fields.shift();
    const [, name, first, ...rest] = fields;
    if (!name || !first) return { result: null, note: 'CRL unreadable' };
    if (!namesIssuer(der.subarray(name.start, name.end), cert, issuer)) return { result: null, note: 'the CRL is from another issuer' };
    const thisUpdate = derTime(der, first);
    const nextUpdate = rest[0] && isTime(rest[0].tag) ? derTime(der, rest.shift()!) : null;
    const entries = rest[0]?.tag === 0x30 ? rest.shift()! : null;
    const wrapped = rest[0]?.tag === 0xa0 ? inside(der, rest[0], 1)[0] : undefined;

    const silent = wrapped ? silentAbout(extensions(der, wrapped), cert) : null;
    const entry = entries && silent !== INDIRECT && await findEntry(der, entries, certNames(cert).serial);
    const reason = entry ? reasonOf(entryReason(der, entry.date.end, entry.end)) : {};
    const producedAt = isoOrNull(thisUpdate);
    if (entry && reason.reason !== 'removeFromCRL') {
      // Revoked whatever the date says; without a date the strictest reading applies.
      return { result: { status: 'revoked', source: 'crl', revokedAt: isoOrNull(derTime(der, entry.date)), ...reason, producedAt, notes: [] }, thisUpdate, nextUpdate };
    }
    if (silent) return { result: null, note: silent, thisUpdate, nextUpdate };
    return { result: { status: 'good', source: 'crl', revokedAt: null, producedAt, notes: [] }, thisUpdate, nextUpdate };
  } catch (err) {
    logger.info('docsign: a revocation list could not be read', { error: String(err) });
    return { result: null, note: 'CRL unreadable' };
  }
}
