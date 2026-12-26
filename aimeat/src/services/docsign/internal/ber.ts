/**
 * @file src/services/docsign/internal/ber.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one place where document signing decodes ASN.1 (BER and DER) that came from a file or
 *   from a server: a signature, a certificate, an OCSP response, a timestamp, a name. The decoder
 *   (asn1js) builds an object for every element, and for every byte of an object identifier; it throws
 *   on a date that is none, and takes a stated length for a limit. So the bytes are walked first, as
 *   tag, length and value, and the walk decides:
 *
 *   - `damaged`: the elements do not fit into each other (a length past the bytes there, an open length
 *     without its end, a form the type does not have). The input is not what it says it is.
 *   - `too-much`: whole as far as it was read, and past what a real one holds (elements, depth, the
 *     bytes of one value, of all object identifiers, of all texts). An OCTET STRING and a BIT STRING may
 *     be as large as the input.
 *   - otherwise it is decoded, and every element keeps the exact bytes it was written in
 *     (valueBeforeDecodeView), which is what signatures are over.
 *
 *   WHAT IS READ ON ITS OWN IS NOT DECODED TWICE. A decoded element takes one to three kilobytes. A caller
 *   names the elements it takes only the bytes of (StandsAlone: a certificate in a signature, a revocation
 *   list, an attribute's value); they are walked, and decoded when their own reader asks. So a signature
 *   that carries a revocation list of any size is a small tree, and the limit on elements can be low.
 *
 *   A TIME THAT IS NO DATE IS AN INVALID DATE. It does not stop the reading of what stands around it: a
 *   certificate that was revoked is revoked whatever its date says. Every reader of a time asks
 *   isoOrNull (revocation-answer.ts) or compares, and an Invalid Date compares as false.
 *
 *   The walk has one frame per open element and looks at each byte of the structure once.
 * @structure Block · StandsAlone · readBer · berRoot · readAs · openCertificate · timeOf · outlineAt
 * @usage const read = readBer(cms); if ('fault' in read) …; const name = readAs(der, Name);
 * @version-history
 *   v1.1.0 — 2026-12-24 — All texts of one input have one limit (MAX_TEXT_BYTES): a file of 70 MB and more
 *     of BMPString ended a process with a heap of 2 GB. outlineAt reads an element by its header alone.
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51, fourth round).
 */
import { X509Certificate } from 'node:crypto';
import * as asn1js from 'asn1js';
import { AsnParser } from '@peculiar/asn1-schema';
import { logger } from '../../../utils/logger.js';
import { spendWork } from './check-budget.js';

/** A decoded element, as asn1js gives it. */
export type Block = asn1js.AsnType & {
  idBlock: { tagClass: number; tagNumber: number; isConstructed: boolean };
  valueBlock: { value?: Block[] };
  valueBeforeDecodeView: Uint8Array;
};
export type BerFault = 'damaged' | 'too-much';

/** Elements looked at in one input. A revocation list with a million entries has three million. */
const MAX_WALKED = 5_000_000;
/**
 * Elements decoded of one input: a signature of a hundred people has some thousands, and a document
 * carried in pieces of 500 bytes or more fits at any size.
 */
const maxDecoded = (bytes: number): number => 20_000 + bytes / 500;
/** Elements around an element. */
const MAX_DEPTH = 100;
/** The bytes of all object identifiers decoded of one input: the decoder makes an object of nearly each. */
const MAX_OID_BYTES = 50_000;

/**
 * The bytes of all texts decoded of one input. The decoder keeps a text as a string built one character at
 * a time, or with a warning per character: measured, 25 to 35 bytes of heap for each byte of a BMPString, a
 * UniversalString, or a UTF8String that is none, so this many take some 70 MB. A signature of a hundred
 * people has some hundred kilobytes of texts. The other types that have a limit per value need none in
 * total: 98 MB of them, as many as maxDecoded allows, take 0.3 to 1 GB with the file, and end in an answer.
 */
const MAX_TEXT_BYTES = 2 * 1024 * 1024;

/** Tag numbers of the universal types. */
const BIT_STRING = 3, OCTET_STRING = 4, OID = 6, EXTERNAL = 8, EMBEDDED = 11, RELATIVE_OID = 13, SEQUENCE = 16, SET = 17, UTC_TIME = 23, GENERALIZED_TIME = 24;
/** The universal types whose content is elements, always or by choice. No other occurs in that form. */
const HOLDS_ELEMENTS = [SEQUENCE, SET, OCTET_STRING, BIT_STRING, EXTERNAL, EMBEDDED];

/** UTF8String, and NumericString to BMPString without the two times. */
const isText = (type: number): boolean => type === 12 || (type >= 18 && type <= 30 && type !== UTC_TIME && type !== GENERALIZED_TIME);

/** The most bytes one value of a universal type may have: far more than a real one, and few enough to convert. */
function mostBytes(type: number): number {
  if (isText(type)) return 32_768;
  switch (type) {
    case BIT_STRING: case OCTET_STRING: return Infinity;
    case 1: case 5: return 16; // BOOLEAN, NULL
    case OID: case RELATIVE_OID: return 256;
    case 14: case UTC_TIME: case GENERALIZED_TIME: case 31: case 32: case 33: case 34: return 64; // times
    default: return 1_024; // INTEGER (a DSA prime has 384), ENUMERATED and the rest
  }
}
/** The same for a value whose type only the schema knows ([n] IMPLICIT): it may be converted as any type, and counts as a text. */
const MOST_IMPLICIT_BYTES = 8_192;
/** GeneralName's registeredID, the one implicit object identifier in the structures read here. */
const REGISTERED_ID = 8;

const NO_DATE = new Date(NaN);
const UTC_RE = /^(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)(\d\d)?()(Z|[+-]\d{4})?$/;
const GENERALIZED_RE = /^(\d{4})(\d\d)(\d\d)(\d\d)(?:(\d\d)(\d\d)?)?(?:[.,](\d+))?(Z|[+-]\d\d(?:\d\d)?)?$/;

/** The date a UTCTime (0x17) or a GeneralizedTime (0x18) states; an Invalid Date when it states none. Without a zone it is UTC. */
export function timeOf(tag: number, content: Uint8Array): Date {
  const m = content.length > 64 ? null : (tag === 0x17 ? UTC_RE : GENERALIZED_RE).exec(Buffer.from(content).toString('latin1'));
  if (!m) return NO_DATE;
  const [y, mo, d, h, mi = 0, s = 0] = m.slice(1, 7).map((x) => (x === undefined ? undefined : Number(x))) as [number, number, number, number, number?, number?];
  if (mo < 1 || mo > 12 || h > 23 || mi > 59 || s > 60) return NO_DATE;
  const day = new Date(0);
  day.setUTCFullYear(tag === 0x17 ? y + (y < 50 ? 2000 : 1900) : y, mo - 1, d);
  if (day.getUTCDate() !== d) return NO_DATE;
  const part = m[7] ? Number(`0.${m[7]}`) * (m[6] ? 1_000 : m[5] ? 60_000 : 3_600_000) : 0;
  const zone = m[8] && m[8] !== 'Z' ? (m[8][0] === '-' ? -1 : 1) * (Number(m[8].slice(1, 3)) * 60 + Number(m[8].slice(3) || 0)) : 0;
  return new Date(day.getTime() + ((h * 60 + mi - zone) * 60 + s) * 1_000 + Math.floor(part));
}

/** The form RFC 5280 requires, which the decoder reads by itself. */
const isPlainTime = (tag: number, content: Uint8Array): boolean =>
  (tag === 0x17 ? /^\d{12}Z$/ : /^\d{14}(?:\.\d{1,3})?Z$/).test(Buffer.from(content).toString('latin1'));

/** Tag and length of one element: its first tag byte, its tag number, where its content begins, and how long that is unless the length is open. */
interface Header { tag: number; number: number; from: number; length: number; openLength: boolean }
const newHeader = (): Header => ({ tag: 0, number: 0, from: 0, length: 0, openLength: false });

/** Read the header at `at` into `h`, for an element that ends by `bound`. False when it is damaged. */
function readHeader(b: Uint8Array, at: number, bound: number, h: Header): boolean {
  if (at + 2 > bound) return false;
  const tag = b[at++]!;
  let number = tag & 0x1f;
  if (number === 0x1f) {
    number = 0;
    for (let n = 0; ; n++) {
      if (n === 4 || at >= bound) return false;
      const more = b[at++]!;
      number = number * 128 + (more & 0x7f);
      if (more < 0x80) break;
    }
  }
  if (at >= bound) return false;
  let length = b[at++]!;
  const openLength = length === 0x80;
  if (length > 0x80) {
    const n = length & 0x7f;
    if (n > 8 || at + n > bound) return false;
    length = 0;
    for (let i = 0; i < n; i++) length = length * 256 + b[at++]!;
  }
  h.tag = tag; h.number = number; h.from = at; h.length = length; h.openLength = openLength;
  return openLength ? (tag & 0x20) !== 0 : length <= bound - at;
}

/** Where an element's content stands, and where the element after it begins. */
export interface Outline { tag: number; from: number; to: number; end: number }

/**
 * The element at `at` that ends by `bound`, by its header alone: nothing is decoded, and what it holds is
 * not judged. With an open length the headers inside are passed over to its end. Null when there is none.
 */
export function outlineAt(b: Uint8Array, at: number, bound: number): Outline | null {
  const h = newHeader();
  if (!readHeader(b, at, bound, h)) return null;
  const { tag, from } = h;
  if (!h.openLength) return { tag, from, to: from + h.length, end: from + h.length };
  let next = from;
  for (let open = 1; ;) {
    if (b[next] === 0 && b[next + 1] === 0 && next + 2 <= bound) {
      next += 2;
      if (--open === 0) return { tag, from, to: next - 2, end: next };
    } else if (!readHeader(b, next, bound, h)) {
      return null;
    } else if (h.openLength) {
      next = h.from;
      open++;
    } else {
      next = h.from + h.length;
    }
  }
}

/**
 * Is the element at `path` one the caller takes only the bytes of? The path is the tags from the outermost
 * element to this one. Asked of elements that hold others; one with an open length is decoded all the same.
 */
export type StandsAlone = (path: readonly number[]) => boolean;

/** An element the decoder is given as an OCTET STRING: one that stands alone, or a time, with the date it states. */
interface Hidden { at: number; tag: number; date?: Date }
interface Walked { walked: number; decoded: number; oidBytes: number; hidden: Hidden[]; fault?: BerFault }

/** Walk the first element of `b` and everything in it. `forSchema`: its [n] IMPLICIT values will be converted. */
function walk(b: Uint8Array, forSchema: boolean, standsAlone?: StandsAlone): Walked {
  const out: Walked = { walked: 0, decoded: 0, oidBytes: 0, hidden: [] };
  const stop = (fault: BerFault): Walked => ({ ...out, fault });
  const most = maxDecoded(b.length);
  // The open elements: the tag of each, where it ends, and for an open length where it must have ended.
  const path: number[] = [];
  const ends: number[] = [];
  const open: boolean[] = [];
  const close = () => { path.pop(); ends.pop(); open.pop(); };
  // How many elements are open around the one that stands alone, while the walk is inside it.
  let alone = Infinity;
  const h = newHeader();
  let textBytes = 0;
  let at = 0;
  for (;;) {
    while (ends.length && !open[ends.length - 1] && at === ends[ends.length - 1]) close();
    if (!ends.length && out.walked) return out;
    if (ends.length <= alone) alone = Infinity;
    const bound = ends.length ? ends[ends.length - 1]! : b.length;
    if (at + 2 > bound) return stop('damaged');
    if (++out.walked > MAX_WALKED || (alone === Infinity && ++out.decoded > most)) return stop('too-much');
    const start = at;
    if (open[ends.length - 1] && b[at] === 0 && b[at + 1] === 0) { close(); at += 2; continue; }
    if (!readHeader(b, at, bound, h)) return stop('damaged');
    at = h.from;
    const { tag, number, length, openLength } = h;
    const constructed = (tag & 0x20) !== 0;
    const universal = tag < 0x40;
    if (universal && (constructed ? !HOLDS_ELEMENTS.includes(number) : number === SEQUENCE || number === SET || (number === 0 && length))) return stop('damaged');
    if (constructed) {
      if (ends.length >= MAX_DEPTH) return stop('too-much');
      path.push(tag);
      if (alone === Infinity && !openLength && number < 0x1f && standsAlone?.(path)) {
        alone = ends.length;
        out.hidden.push({ at: start, tag });
      }
      ends.push(openLength ? bound : at + length);
      open.push(openLength);
      continue;
    }
    // Inside an element that stands alone only the structure is looked at; its own reader has the limits.
    if (alone < Infinity) { at += length; continue; }
    if (length > (universal ? mostBytes(number) : forSchema ? MOST_IMPLICIT_BYTES : Infinity)) return stop('too-much');
    if (universal ? number === OID || number === RELATIVE_OID : forSchema && number === REGISTERED_ID) {
      out.oidBytes += length;
      if (out.oidBytes > MAX_OID_BYTES) return stop('too-much');
    } else if (tag === 0x17 || tag === 0x18) {
      const content = b.subarray(at, at + length);
      const date = timeOf(tag, content);
      if (!isPlainTime(tag, content) || Number.isNaN(date.getTime())) out.hidden.push({ at: start, tag, date });
    } else if (universal ? isText(number) : forSchema) {
      textBytes += length;
      if (textBytes > MAX_TEXT_BYTES) return stop('too-much');
    }
    at += length;
  }
}

/**
 * What stands in the tree for a hidden element: a time that states its date, which the decoder would throw
 * on or read as another, or an element with its own tag, its bytes, and none of its content.
 */
function shown({ tag, date }: Hidden, decoded: Block): Block {
  if (!date) {
    Object.assign(decoded.idBlock, { tagClass: (tag >> 6) + 1, tagNumber: tag & 0x1f, isConstructed: true });
    return decoded;
  }
  const block = tag === 0x17 ? new asn1js.UTCTime() : new asn1js.GeneralizedTime();
  block.toDate = () => date;
  block.valueBeforeDecodeView = decoded.valueBeforeDecodeView;
  return block as unknown as Block;
}

/** Put what was hidden where it stands in the tree. */
function withHidden(root: Block, hidden: Hidden[]): Block {
  const base = root.valueBeforeDecodeView.byteOffset;
  const own = new Map(hidden.map((h) => [h.at, h]));
  const placed = (b: Block): Block => {
    const h = own.get(b.valueBeforeDecodeView.byteOffset - base);
    return h ? shown(h, b) : b;
  };
  for (const open = [root]; open.length;) {
    const inside = open.pop()!.valueBlock?.value;
    if (!Array.isArray(inside)) continue;
    for (let i = 0; i < inside.length; i++) { inside[i] = placed(inside[i]!); open.push(inside[i]!); }
  }
  return placed(root);
}

/** What the elements and object identifiers cost to decode, above what a certificate has, which its reader counts. */
const NODE_STEPS = 5, OID_BYTE_STEPS = 2, ORDINARY = 1_000;

/**
 * The first element of `input`, decoded with everything in it. What follows that element is not read. The
 * content of an OCTET STRING or a BIT STRING is not decoded as elements of its own.
 */
export function readBer(input: Uint8Array | ArrayBuffer, forSchema = false, standsAlone?: StandsAlone): { root: Block } | { fault: BerFault } {
  let bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  const { walked, decoded, oidBytes, hidden, fault } = walk(bytes, forSchema, standsAlone);
  spendWork(walked / 10);
  if (fault) return { fault };
  spendWork(Math.max(0, decoded - ORDINARY) * NODE_STEPS + Math.max(0, oidBytes - ORDINARY) * OID_BYTE_STEPS);
  // The decoder sees an OCTET STRING where something is hidden. The bytes are put back before anybody reads them.
  if (hidden.length) bytes = Uint8Array.from(bytes);
  for (const h of hidden) bytes[h.at] = OCTET_STRING;
  let parsed: ReturnType<typeof asn1js.fromBER>;
  try {
    // The limits are the walk's.
    parsed = asn1js.fromBER(bytes, { maxNodes: Infinity, maxDepth: MAX_DEPTH + 1, maxContentLength: Infinity, parseEmbedded: false, copyInput: false });
  } catch (err) {
    logger.info('docsign: a value in an ASN.1 structure could not be decoded', { error: String(err) });
    return { fault: 'damaged' };
  }
  for (const h of hidden) bytes[h.at] = h.tag;
  if (parsed.offset === -1 || parsed.result.error) return { fault: 'damaged' };
  const root = parsed.result as unknown as Block;
  return { root: hidden.length ? withHidden(root, hidden) : root };
}

/** The same for a reader that answers an unreadable input by throwing. */
export function berRoot(input: Uint8Array | ArrayBuffer, forSchema = false): Block {
  const read = readBer(input, forSchema);
  if ('fault' in read) throw new Error(`ASN.1 ${read.fault === 'damaged' ? 'damaged' : 'larger than a real one'}`);
  return read.root;
}

type Target<T> = new () => T;

/** An element that berRoot or readBer decoded, as `type`. */
export const asType = <T>(root: Block, type: Target<T>): T => AsnParser.fromASN(root, type, { berOptions: { parseEmbedded: false } }) as T;

/** `input` as `type`. Throws when it is not one. */
export const readAs = <T>(input: Uint8Array | ArrayBuffer, type: Target<T>): T => asType(berRoot(input, true), type);

/** A DER certificate for node:crypto. Throws on bytes that are not one. */
export function openCertificate(der: Buffer): X509Certificate {
  const { fault } = walk(der, false);
  if (fault) throw new Error(`the certificate is ${fault === 'damaged' ? 'damaged' : 'larger than a real one'}`);
  return new X509Certificate(der);
}
