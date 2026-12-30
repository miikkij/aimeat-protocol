/**
 * @file test/unit/pdf-budget-two-definitions.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PDF decode budget (pdf-budget.ts) and an object the file defines more than once. A PDF
 *   reader takes the definition the file's cross-reference names, usually the last, and the scan took the
 *   first, so a stream whose filter or length is such an object was counted with another filter or length
 *   than pdf.js decodes it with. Such a document is unmeasured, which reads its text under the time and
 *   memory limits of pdf-bounded.ts; no PDF is refused for it. The same holds for a filter object the file
 *   keeps in an object stream, or defines in a form the scan does not read, and for a dictionary key
 *   written with a name escape. Each fixture is checked against pdf.js small, and against a 1 MB budget big.
 * @usage cd aimeat && pnpm exec vitest run test/unit/pdf-budget-two-definitions.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial.
 */
import { deflateSync } from 'node:zlib';
import { describe, expect, it } from 'vitest';
import { extractText } from 'unpdf';
import { extractFileText } from '../../src/services/file-text/index.js';
import { pdfDecodeMeasure } from '../../src/services/file-text/pdf-budget.js';

const MB = 1024 * 1024;
const BIG = 8 * MB;
const TEXT = 'BT /F1 12 Tf 10 100 Td (Hello hidden) Tj ET\n';
const FONT = '<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>';
const flate = (n: number) => deflateSync(Buffer.concat([Buffer.from(TEXT, 'latin1'), Buffer.alloc(n, 0x20)]));

/** Run-length data: the text and a comment holding `endstream` as they are, then `n` spaces in runs. */
function runLength(n: number): { data: Buffer; early: number } {
  const plain = Buffer.from(`${TEXT}% \nendstream\n`, 'latin1');
  const head = Buffer.concat([Buffer.from([plain.length - 1]), plain]);
  const runs = Buffer.alloc(Math.ceil(n / 128) * 2);
  for (let i = 0; i < runs.length; i += 2) { runs[i] = 257 - 128; runs[i + 1] = 0x20; }
  return { data: Buffer.concat([head, runs, Buffer.from([128])]), early: 1 + TEXT.length + 2 };
}

type Obj = [number, Buffer | string];
const PAGES: Obj[] = [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents 4 0 R /Resources ${FONT} >>`],
];
const stream = (dict: string, data: Buffer): Buffer => Buffer.concat([Buffer.from(`${dict}\nstream\n`, 'latin1'), data, Buffer.from('\nendstream', 'latin1')]);
const content = (keys: string, data: Buffer): Obj => [4, stream(`<< ${keys} >>`, data)];

/** The objects in order, with the header text `heading` gives, and the offset of each number's LAST definition. */
function body(objects: Obj[], heading = (n: number) => `${n} 0 obj\n`): { bytes: Buffer; offsets: Map<number, number> } {
  const parts = [Buffer.from('%PDF-1.5\n', 'latin1')];
  const offsets = new Map<number, number>();
  let len = parts[0]!.length;
  for (const [n, value] of objects) {
    offsets.set(n, len);
    const part = Buffer.concat([Buffer.from(heading(n), 'latin1'), Buffer.from(value as string, 'latin1'), Buffer.from('\nendobj\n', 'latin1')]);
    parts.push(part);
    len += part.length;
  }
  return { bytes: Buffer.concat(parts), offsets };
}

/** A PDF whose cross-reference table names the last definition of each object. */
function withTable(objects: Obj[], heading?: (n: number) => string): Buffer {
  const { bytes, offsets } = body(objects, heading);
  const size = Math.max(...offsets.keys()) + 1;
  let table = `xref\n0 ${size}\n0000000000 65535 f \n`;
  for (let i = 1; i < size; i++) table += offsets.has(i) ? `${String(offsets.get(i)).padStart(10, '0')} 00000 n \n` : '0000000000 65535 f \n';
  return Buffer.concat([bytes, Buffer.from(`${table}trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${bytes.length}\n%%EOF\n`, 'latin1')]);
}

/** A PDF whose cross-reference stream names object 5 as `packed`, kept in object stream 6, whatever `objects` say of it. */
function withObjectStream(objects: Obj[], packed: string): Buffer {
  const inside = `5 0 ${packed}`;
  const { bytes, offsets } = body([...PAGES, ...objects, [6, stream(`<< /Type /ObjStm /N 1 /First 4 /Length ${inside.length} >>`, Buffer.from(inside, 'latin1'))]]);
  const row = (type: number, a: number, b: number) => { const r = Buffer.alloc(6); r[0] = type; r.writeUInt32BE(a, 1); r[5] = b; return r; };
  const rows = [row(0, 0, 0), ...[1, 2, 3, 4].map(i => row(1, offsets.get(i)!, 0)), row(2, 6, 0), row(1, offsets.get(6)!, 0), row(1, bytes.length, 0)];
  const table = Buffer.concat(rows);
  return Buffer.concat([bytes, Buffer.from('7 0 obj\n', 'latin1'), stream(`<< /Type /XRef /Size 8 /W [1 4 1] /Root 1 0 R /Length ${table.length} >>`, table), Buffer.from(`\nendobj\nstartxref\n${bytes.length}\n%%EOF\n`, 'latin1')]);
}

const forms: Array<[string, (n: number) => Buffer]> = [
  ['a filter object defined twice, with another filter first', (n) => { const d = flate(n); return withTable([...PAGES, [5, '/Crypt'], content(`/Length ${d.length} /Filter 5 0 R`, d), [5, '/FlateDecode']]); }],
  ['a filter object defined twice, inside a filter array', (n) => { const d = flate(n); return withTable([...PAGES, [5, '/Crypt'], content(`/Length ${d.length} /Filter [5 0 R]`, d), [5, '/FlateDecode']]); }],
  ['a filter object whose second definition has a comment in its header', (n) => {
    const d = flate(n);
    let fives = 0;
    return withTable([...PAGES, [5, '/Crypt'], content(`/Length ${d.length} /Filter 5 0 R`, d), [5, '/FlateDecode']], i => (i === 5 && ++fives === 2 ? '5 0 % again\nobj\n' : `${i} 0 obj\n`));
  }],
  ['a filter object defined plainly and in an object stream', (n) => { const d = flate(n); return withObjectStream([[5, '/Crypt'], content(`/Length ${d.length} /Filter 5 0 R`, d)], '/FlateDecode'); }],
  ['a length object in an object stream, of data that holds `endstream`', (n) => { const r = runLength(n); return withObjectStream([content('/Length 5 0 R /Filter /RunLengthDecode', r.data)], String(r.data.length)); }],
  ['a length object defined twice, with an earlier end first', (n) => { const r = runLength(n); return withTable([...PAGES, [5, String(r.early)], content('/Length 5 0 R /Filter /RunLengthDecode', r.data), [5, String(r.data.length)]]); }],
  ['a dictionary with both /F and /Filter', (n) => { const d = flate(n); return withTable([...PAGES, content(`/Length ${d.length} /F /FlateDecode /Filter /Crypt`, d)]); }],
  ['a dictionary with /Filter twice', (n) => { const d = flate(n); return withTable([...PAGES, content(`/Length ${d.length} /Filter /Crypt /Filter /FlateDecode`, d)]); }],
  ['a filter key written with a name escape', (n) => { const d = flate(n); return withTable([...PAGES, content(`/Length ${d.length} /F#69lter /FlateDecode`, d)]); }],
];

describe('a stream whose filter or length the file defines in more than one way', () => {
  it.each(forms)('%s: pdf.js reads the text', async (_name, make) => {
    expect((await extractText(new Uint8Array(make(16)), { mergePages: true })).text).toContain('Hello hidden');
  });

  it.each(forms)('FAILURE: %s: 8 MB is not within a 1 MB budget', async (_name, make) => {
    const pdf = make(BIG);
    expect(pdf.length).toBeLessThan(MB);
    expect((await pdfDecodeMeasure(pdf, MB)).verdict).not.toBe('within');
  }, 60_000);

  it.each(forms)('USE KEPT: %s: the file\'s text is still read', async (_name, make) => {
    const read = await extractFileText(make(16), 'application/pdf', 'twice.pdf');
    expect(JSON.stringify(read)).toContain('Hello hidden');
  }, 60_000);
});

describe('USE KEPT: files defined in the ordinary way are measured as before', () => {
  const data = flate(64 * 1024);
  const within: Array<[string, Buffer]> = [
    ['an indirect filter defined once', withTable([...PAGES, content(`/Length ${data.length} /Filter 5 0 R`, data), [5, '/FlateDecode']])],
    ['a filter object saved twice with the same value', withTable([...PAGES, [5, '/FlateDecode'], content(`/Length ${data.length} /Filter 5 0 R`, data), [5, '/FlateDecode']])],
    // What an editor that appends its changes writes: the old stream, its length, and both again.
    ['a file changed by an appended update', withTable([...PAGES, content('/Length 5 0 R /Filter /FlateDecode', flate(16)), [5, String(flate(16).length)], content('/Length 5 0 R /Filter /FlateDecode', data), [5, String(data.length)]])],
    ['an indirect length in a file with an object stream', withTable([...PAGES, content('/Length 5 0 R /Filter /FlateDecode', data), [5, String(data.length)], [6, stream('<< /Type /ObjStm /N 1 /First 4 /Length 16 >>', Buffer.from('9 0 /FlateDecode', 'latin1'))]])],
  ];
  it.each(within)('%s is within the budget', async (_name, pdf) => {
    expect(await pdfDecodeMeasure(pdf, MB)).toEqual({ verdict: 'within' });
  });

  it('20000 definitions of one length, read by 5000 streams, are measured in one pass', async () => {
    const parts = ['%PDF-1.4\n'];
    for (let i = 0; i < 20_000; i++) parts.push(`5 0 obj\n${i}\nendobj\n`);
    for (let i = 0; i < 5000; i++) parts.push(`${i + 10} 0 obj\n<< /Length 5 0 R >>\nstream\nx\nendstream\nendobj\n`);
    const started = process.cpuUsage().user;
    await pdfDecodeMeasure(Buffer.from(parts.join(''), 'latin1'), MB);
    expect((process.cpuUsage().user - started) / 1000).toBeLessThan(3000);
  }, 60_000);
});
