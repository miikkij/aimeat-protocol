/**
 * @file src/services/docsign/ber.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one place where document signing decodes ASN.1 (BER and DER) that came from a file or
 *   from a server: a signature, a certificate, an OCSP response, a timestamp, a name. The decoder
 *   (asn1js) builds an object for nearly every byte of an object identifier, so one very long identifier
 *   uses all memory of the process. So the bytes are walked first, as tag, length and value:
 *
 *   - `damaged`: the elements do not fit into each other (a length past the element around it, an open
 *     length without its end, a form the type does not have). It is not decoded.
 *   - `too-much`: whole as far as it was read, and past what a real one holds (elements, depth, the
 *     bytes of one value). An OCTET STRING and a BIT STRING may be as large as the input.
 *
 *   The content of an OCTET STRING or a BIT STRING is not decoded as elements of its own, here or when a
 *   structure is read from the tree, so an attached document may hold any bytes.
 * @structure Block · readBer · berRoot · asType · readAs
 * @usage const read = readBer(cms); if ('fault' in read) …; const name = readAs(der, Name);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import * as asn1js from 'asn1js';
import { AsnParser } from '@peculiar/asn1-schema';
import { logger } from '../../utils/logger.js';

/** A decoded element, as asn1js gives it. */
export type Block = asn1js.AsnType & {
  idBlock: { tagClass: number; tagNumber: number; isConstructed: boolean };
  valueBlock: { value?: Block[] };
  valueBeforeDecodeView: Uint8Array;
};
export type BerFault = 'damaged' | 'too-much';

/**
 * Elements in one input. asn1js stops at 10 000 by default, which a signature carrying a revocation list
 * passes.
 */
const MAX_ELEMENTS = 250_000;
/** Elements around an element. */
const MAX_DEPTH = 100;
/** The bytes of all object identifiers of one input. */
const MAX_ALL_OID_BYTES = 200_000;

/** Tag numbers of the universal types. */
const BIT_STRING = 3, OCTET_STRING = 4, OID = 6, EXTERNAL = 8, EMBEDDED = 11, RELATIVE_OID = 13, SEQUENCE = 16, SET = 17;
/** The universal types whose content is elements, always or by choice. No other occurs in that form. */
const HOLDS_ELEMENTS = [SEQUENCE, SET, OCTET_STRING, BIT_STRING, EXTERNAL, EMBEDDED];

/** The most bytes one value of a universal type may have: far more than a real one, and few enough to convert. */
function mostBytes(type: number): number {
  switch (type) {
    case BIT_STRING: case OCTET_STRING: return Infinity;
    case 1: case 5: return 16; // BOOLEAN, NULL
    case OID: case RELATIVE_OID: return 256;
    case 14: case 23: case 24: case 31: case 32: case 33: case 34: return 64; // times
    case 12: case 18: case 19: case 20: case 21: case 22: case 25: case 26: case 27: case 28: case 29: case 30: return 32_768; // texts
    default: return 1_024; // INTEGER (a DSA prime has 384), ENUMERATED and the rest
  }
}
/** The same for a value whose type only the schema knows ([n] IMPLICIT): it may be converted as any type. */
const MOST_IMPLICIT_BYTES = 8_192;
/** GeneralName's registeredID, the one implicit object identifier in the structures read here. */
const REGISTERED_ID = 8;

/** Walk the first element of `b` and everything in it. `forSchema`: its [n] IMPLICIT values will be converted. */
function faultOf(b: Uint8Array, forSchema: boolean): BerFault | null {
  // The open elements: where each ends, and whether its length is open.
  const ends: number[] = [];
  const open: boolean[] = [];
  const close = () => { ends.pop(); open.pop(); };
  let elements = 0;
  let oidBytes = 0;
  let at = 0;
  for (;;) {
    while (ends.length && !open[ends.length - 1] && at === ends[ends.length - 1]) close();
    if (!ends.length && elements) return null;
    const bound = ends.length ? ends[ends.length - 1]! : b.length;
    if (at + 2 > bound) return 'damaged';
    if (++elements > MAX_ELEMENTS) return 'too-much';
    const tag = b[at++]!;
    if (open[ends.length - 1] && tag === 0 && b[at] === 0) { close(); at++; continue; }
    let number = tag & 0x1f;
    if (number === 0x1f) {
      number = 0;
      for (let n = 0; ; n++) {
        if (n === 4 || at >= bound) return 'damaged';
        const more = b[at++]!;
        number = number * 128 + (more & 0x7f);
        if (more < 0x80) break;
      }
    }
    if (at >= bound) return 'damaged';
    const constructed = (tag & 0x20) !== 0;
    const universal = tag < 0x40;
    let length = b[at++]!;
    const openLength = length === 0x80;
    if (length > 0x80) {
      const n = length & 0x7f;
      if (n > 8 || at + n > bound) return 'damaged';
      length = 0;
      for (let i = 0; i < n; i++) length = length * 256 + b[at++]!;
    }
    if (openLength ? !constructed : length > bound - at) return 'damaged';
    if (universal && (constructed ? !HOLDS_ELEMENTS.includes(number) : number === SEQUENCE || number === SET || (number === 0 && length))) return 'damaged';
    if (constructed) {
      if (ends.length >= MAX_DEPTH) return 'too-much';
      ends.push(openLength ? bound : at + length);
      open.push(openLength);
      continue;
    }
    if (length > (universal ? mostBytes(number) : forSchema ? MOST_IMPLICIT_BYTES : Infinity)) return 'too-much';
    if (universal ? number === OID || number === RELATIVE_OID : forSchema && number === REGISTERED_ID) {
      oidBytes += length;
      if ((!universal && length > mostBytes(OID)) || oidBytes > MAX_ALL_OID_BYTES) return 'too-much';
    }
    at += length;
  }
}

/** The first element of `input`, decoded with everything in it. What follows that element is not read. */
export function readBer(input: Uint8Array | ArrayBuffer, forSchema = false): { root: Block } | { fault: BerFault } {
  const bytes = input instanceof ArrayBuffer ? new Uint8Array(input) : input;
  const fault = faultOf(bytes, forSchema);
  if (fault) return { fault };
  try {
    const parsed = asn1js.fromBER(bytes, { maxNodes: MAX_ELEMENTS + 1, maxDepth: MAX_DEPTH + 1, parseEmbedded: false });
    if (parsed.offset === -1 || parsed.result.error) return { fault: 'damaged' };
    return { root: parsed.result as unknown as Block };
  } catch (err) {
    logger.info('docsign: a value in an ASN.1 structure could not be decoded', { error: String(err) });
    return { fault: 'damaged' };
  }
}

/** The same for a reader that answers an unreadable input by throwing. */
export function berRoot(input: Uint8Array | ArrayBuffer, forSchema = false): Block {
  const read = readBer(input, forSchema);
  if ('fault' in read) throw new Error(`ASN.1 ${read.fault === 'damaged' ? 'damaged' : 'larger than a real one'}`);
  return read.root;
}

/** An element that readBer or berRoot decoded, as `type`. */
export const asType = <T>(root: Block, type: new () => T): T => AsnParser.fromASN(root, type, { berOptions: { parseEmbedded: false } }) as T;

/** `input` as `type`. Throws when it is not one. */
export const readAs = <T>(input: Uint8Array | ArrayBuffer, type: new () => T): T => asType(berRoot(input, true), type);
