/**
 * @file test/fixtures/docsign/signed-updates.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Appends a signature field of any kind to a PDF as an incremental update: a person's
 *   signature with the CMS options of trust-fixtures.ts, or a document timestamp over the whole file.
 *   The field covers every byte of the result except its own /Contents.
 * @structure FieldForm · appendField · appendDocTimestamp
 * @usage const pdf = appendDocTimestamp(signed, clock, [root], genTime);
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import type { Party } from './own-anchor.js';
import { timestampToken } from './trust-fixtures.js';

export interface FieldForm {
  /** The signature's /Type; `Sig` by default. */
  type?: 'Sig' | 'DocTimeStamp';
  subFilter: string;
  /** The value of /Contents over the bytes the field covers. */
  contents: (signed: Buffer) => Buffer;
  /** /M, the time the signing program wrote; left out by default. */
  claimed?: string;
  /** Bytes between the end of `original` and the field's own object. */
  before?: Buffer;
  /** Text after the field's own object. */
  after?: string;
  /** The signature dictionary's object number; 90 by default. A file with several signatures gives each its own. */
  object?: number;
  /** The bytes reserved for /Contents; 16 kB by default. */
  slot?: number;
}

export function appendField(original: Buffer, f: FieldForm): Buffer {
  const slot = f.slot ?? 16384;
  const placeholder = `<${'0'.repeat(slot * 2)}>`;
  const entries = `/Type /${f.type ?? 'Sig'} /Filter /Adobe.PPKLite /SubFilter /${f.subFilter}${f.claimed ? ` /M (${f.claimed})` : ''}`;
  const start = Buffer.concat([original, f.before ?? Buffer.alloc(0)]);
  const pdf = Buffer.concat([start, Buffer.from(`\n${f.object ?? 90} 0 obj\n<< ${entries} /ByteRange [0 0000000000 0000000000 0000000000] /Contents ${placeholder} >>\nendobj\n${f.after ?? ''}%%EOF\n`, 'latin1')]);
  const from = pdf.indexOf(placeholder, start.length);
  const to = from + placeholder.length;
  const ranges = [from, to, pdf.length - to].map((n) => String(n).padStart(10, '0')).join(' ');
  pdf.write(`/ByteRange [0 ${ranges}]`, pdf.indexOf('/ByteRange [', start.length), 'latin1');
  const contents = f.contents(Buffer.concat([pdf.subarray(0, from), pdf.subarray(to)]));
  if (contents.length > slot) throw new Error('signature does not fit the placeholder');
  pdf.write(`<${contents.toString('hex').padEnd(slot * 2, '0')}>`, from, 'latin1');
  return pdf;
}

/** `original` with a document timestamp by `clock` over the whole of it. */
export function appendDocTimestamp(original: Buffer, clock: Party, chain: Party[], genTime: Date, o: Parameters<typeof timestampToken>[5] = {}): Buffer {
  return appendField(original, {
    type: 'DocTimeStamp', subFilter: 'ETSI.RFC3161',
    contents: (signed) => timestampToken(signed, clock.cert, clock.key, chain.map((c) => c.cert), genTime, o),
  });
}
