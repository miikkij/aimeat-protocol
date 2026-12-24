/**
 * @file test/fixtures/docsign/pdf-update.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Builders for the tests that ask what an incremental update after a signature changes:
 *   a stream object, an object stream (its filter and decode parameters chosen by the test), a base
 *   document, one update with a cross-reference section and trailer the test may set, and a real later
 *   signature with a field of its own. The signatures are made with pdf-sign.ts.
 * @structure Obj · stream · objectStream · pngUp · document · withUpdate · withStreamUpdate · secondSigner · signOver · offsetOf
 * @usage const pdf = signOver(withUpdate(base, [[3, page]]));
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { deflateSync } from 'node:zlib';
import { appendSignature, makeCert, name, newRsa } from './pdf-sign.js';

export type Obj = [number, string | Buffer];

/** A stream object's text: its dictionary entries and its data. */
export function stream(entries: string, data: Buffer | string): Buffer {
  const bytes = Buffer.isBuffer(data) ? data : Buffer.from(data, 'latin1');
  return Buffer.concat([Buffer.from(`<< ${entries} /Length ${bytes.length} >>\nstream\n`, 'latin1'), bytes, Buffer.from('\nendstream', 'latin1')]);
}

/** `data` in rows of `columns` bytes, each with the PNG "Up" predictor (ISO 32000-1 7.4.4.4). */
export function pngUp(data: Buffer, columns: number): Buffer {
  const rows = Math.ceil(data.length / columns);
  const padded = Buffer.alloc(rows * columns, 0x20);
  data.copy(padded);
  const out = Buffer.alloc(rows * (columns + 1));
  for (let r = 0; r < rows; r++) {
    out[r * (columns + 1)] = 2;
    for (let c = 0; c < columns; c++) {
      const up = r ? padded[(r - 1) * columns + c]! : 0;
      out[r * (columns + 1) + 1 + c] = (padded[r * columns + c]! - up) & 0xff;
    }
  }
  return out;
}

/** An object stream (ISO 32000-1 7.5.7) holding `objects`; the filter entries and encoding are the test's. */
export function objectStream(objects: [number, string][], filter = '/Filter /FlateDecode', encode: (b: Buffer) => Buffer = deflateSync): Buffer {
  let header = '';
  let body = '';
  for (const [num, text] of objects) { header += `${num} ${body.length} `; body += `${text}\n`; }
  return stream(`/Type /ObjStm /N ${objects.length} /First ${header.length} ${filter}`, encode(Buffer.from(header + body, 'latin1')));
}

function written(at: number, objects: Obj[]): { parts: Buffer[]; end: number; offsets: [number, number][] } {
  const parts: Buffer[] = [];
  const offsets: [number, number][] = [];
  for (const [num, body] of objects) {
    const chunk = Buffer.concat([Buffer.from(`${num} 0 obj\n`, 'latin1'), Buffer.isBuffer(body) ? body : Buffer.from(body, 'latin1'), Buffer.from('\nendobj\n', 'latin1')]);
    offsets.push([num, at]);
    parts.push(chunk);
    at += chunk.length;
  }
  return { parts, end: at, offsets };
}

const table = (rows: [number, number][], trailer: string, at: number): Buffer => Buffer.from(
  `xref\n${rows.map(([n, o]) => `${n} 1\n${String(o).padStart(10, '0')} 00000 n \n`).join('')}trailer\n<< ${trailer} >>\nstartxref\n${at}\n%%EOF\n`, 'latin1');

/** A PDF of `objects`; `unused` are written in the file and left out of its cross-reference table. */
export function document(objects: Obj[], unused: Obj[] = []): Buffer {
  const head = Buffer.from('%PDF-1.7\n%\xe2\xe3\xcf\xd3\n', 'latin1');
  const a = written(head.length, objects);
  const b = written(a.end, unused);
  return Buffer.concat([head, ...a.parts, ...b.parts, table(a.offsets, '/Size 100 /Root 1 0 R', b.end)]);
}

export interface UpdateOptions {
  /** The trailer's root object (1 by default). */
  root?: number;
  /** Further cross-reference rows: object number and byte offset. */
  rows?: [number, number][];
  /** Trailer entries beside /Size, /Root and /Prev. */
  trailer?: string;
}

/** `base` with one incremental update: the objects, a cross-reference section and a trailer. */
export function withUpdate(base: Buffer, objects: Obj[], opts: UpdateOptions = {}): Buffer {
  const prev = Number([...base.toString('latin1').matchAll(/startxref\s+(\d+)/g)].at(-1)![1]);
  const w = written(base.length, objects);
  const size = Math.max(100, ...objects.map(([n]) => n + 1));
  const trailer = `/Size ${size} /Root ${opts.root ?? 1} 0 R /Prev ${prev}${opts.trailer ? ` ${opts.trailer}` : ''}`;
  return Buffer.concat([base, ...w.parts, table([...w.offsets, ...(opts.rows ?? [])], trailer, w.end)]);
}

/** The same update with a cross-reference stream (object 98) in place of the table, its rows in the PNG "Up" form. */
export function withStreamUpdate(base: Buffer, objects: Obj[], opts: UpdateOptions = {}): Buffer {
  const prev = Number([...base.toString('latin1').matchAll(/startxref\s+(\d+)/g)].at(-1)![1]);
  const w = written(base.length, objects);
  const rows = [...w.offsets, ...(opts.rows ?? []), [98, w.end] as [number, number]];
  const data = Buffer.alloc(rows.length * 7);
  rows.forEach(([, at], i) => { data[i * 7] = 1; data.writeUInt32BE(at, i * 7 + 1); });
  const section = stream(`/Type /XRef /Size 100 /W [1 4 2] /Index [${rows.map(([n]) => `${n} 1`).join(' ')}] /Root ${opts.root ?? 1} 0 R /Prev ${prev}${opts.trailer ? ` ${opts.trailer}` : ''} /Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 7 >>`, deflateSync(pngUp(data, 7)));
  return Buffer.concat([base, ...w.parts, Buffer.from('98 0 obj\n'), section, Buffer.from(`\nendobj\nstartxref\n${w.end}\n%%EOF\n`)]);
}

/** Where the definition of object `num` starts, the `nth` of them. */
export function offsetOf(pdf: Buffer, num: number, nth = 0): number {
  let at = -1;
  for (let i = 0; i <= nth; i++) at = pdf.indexOf(`\n${num} 0 obj`, at + 1);
  return at + 1;
}

let cached: { cert: Buffer; key: ReturnType<typeof newRsa>['privateKey']; chain: Buffer[] } | null = null;

/** A second signer with a test CA of its own, made once per test file. */
export function secondSigner() {
  if (cached) return cached;
  const ca = newRsa();
  const key = newRsa();
  const caName = name('Second Test CA', 'AIMEAT Test');
  const caCert = makeCert({ subject: caName, issuer: caName, publicKey: ca.publicKey, signer: ca.privateKey, ca: true, serial: 41 });
  const cert = makeCert({ subject: name('Bob Second', 'AIMEAT Test'), issuer: caName, publicKey: key.publicKey, signer: ca.privateKey, ca: false, serial: 42 });
  cached = { cert, key: key.privateKey, chain: [caCert] };
  return cached;
}

/** `pdf` with a real signature over the whole of it, written as object 90 with `entries` in its dictionary. */
export function signOver(pdf: Buffer, entries = ''): Buffer {
  const s = secondSigner();
  return appendSignature(pdf, s.cert, s.key, s.chain, entries);
}
