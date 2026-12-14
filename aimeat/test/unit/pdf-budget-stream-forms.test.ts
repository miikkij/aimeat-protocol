/**
 * @file test/unit/pdf-budget-stream-forms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The PDF decode budget (pdf-budget.ts) finds a stream where pdf.js finds it, counts what
 *   pdf.js decodes, and does the scan in time linear in the file.
 *   STREAM FORMS. pdf.js takes `stream` followed by spaces up to the end of the line, a comment
 *   between the dictionary and `stream`, a stream's length from a valid /Length (not from the first
 *   `endstream`), and an object inside another stream's data, read from its own offset. The budget
 *   skipped the first two, cut the third at an `endstream` placed early in the data, and never saw
 *   the fourth; each passed as measured while pdf.js decoded the whole stream.
 *   LABELS. A page's content stream whose dictionary also says /Subtype /Image or /Type /EmbeddedFile
 *   was skipped as a picture or an attached file; pdf.js decodes it as page content all the same.
 *   What such streams decode to is now measured on its own, and past the budget the document is
 *   unmeasured (read under the limits of pdf-bounded.ts) instead of `within`.
 *   COST. Each indirect filter reference ran a regular expression over the whole file and each stream
 *   re-read 64 kB before it, without yielding; the object headers are now indexed once per file.
 *   Each fixture is checked against pdf.js (unpdf) small, so the test shows that pdf.js reads that
 *   stream, and against a 1 MB budget big. Ordinary files are measured as before.
 * @version-history
 *   v1.0.1 — 2026-12-14 — The time bound reads the thread's CPU time (test/helpers/thread-cpu.ts), not
 *     the wall clock: under the parallel unit run the wall clock counted waiting for a core.
 *   v1.0.0 — 2026-12-13 — Initial: the decode budget's stream detection, the /Subtype and /Type skip,
 *     and the rescans per filter reference.
 */
import { describe, it, expect } from 'vitest';
import { deflateSync, deflateRawSync } from 'node:zlib';
import { extractText } from 'unpdf';
import { pdfDecodeMeasure } from '../../src/services/file-text/pdf-budget.js';
import { threadCpuMs } from '../helpers/thread-cpu.js';

const MB = 1024 * 1024;
const BIG = 8 * MB;
const TEXT = 'BT /F1 12 Tf 10 100 Td (Hello hidden) Tj ET\n';
const content = (n: number) => Buffer.concat([Buffer.from(TEXT, 'latin1'), Buffer.alloc(n, 0x20)]);
const FONT = '<< /Font << /F1 << /Type /Font /Subtype /Type1 /BaseFont /Helvetica >> >> >>';

/**
 * A PDF with a cross-reference table, so pdf.js reads every object from its offset. `objects` are the
 * bodies after `N 0 obj\n`; an object whose body is null is placed by `at` instead (inside another
 * object's data), and its offset is given there.
 */
function build(objects: Array<[number, Buffer | string | null]>, at: Record<number, number> = {}): Buffer {
  const parts: Buffer[] = [];
  const offsets: Record<number, number> = { ...at };
  let len = 0;
  const add = (b: Buffer | string) => { const buf = typeof b === 'string' ? Buffer.from(b, 'latin1') : b; parts.push(buf); len += buf.length; };
  add('%PDF-1.4\n');
  for (const [n, body] of objects) {
    if (body === null) continue;
    offsets[n] = len;
    add(`${n} 0 obj\n`); add(body); add('\nendobj\n');
  }
  const xref = len;
  const size = Math.max(...Object.keys(offsets).map(Number)) + 1;
  add(`xref\n0 ${size}\n0000000000 65535 f \n`);
  for (let i = 1; i < size; i++) add(offsets[i] === undefined ? '0000000000 65535 f \n' : `${String(offsets[i]).padStart(10, '0')} 00000 n \n`);
  add(`trailer\n<< /Size ${size} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF\n`);
  return Buffer.concat(parts);
}

const base = (contents = '4 0 R'): Array<[number, string]> => [
  [1, '<< /Type /Catalog /Pages 2 0 R >>'],
  [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'],
  [3, `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] /Contents ${contents} /Resources ${FONT} >>`],
];

/** A one-page PDF whose content stream (object 4) is `dict`, then `keyword` (the bytes from `>>` to the data), then `data`. */
function page(dict: string, data: Buffer, keyword = '\nstream\n'): Buffer {
  return build([...base(), [4, Buffer.concat([Buffer.from(dict + keyword, 'latin1'), data, Buffer.from('\nendstream', 'latin1')])]]);
}

function adler32(b: Buffer): number {
  let a = 1, s = 0;
  for (let i = 0; i < b.length; i++) { a = (a + b[i]!) % 65521; s = (s + a) % 65521; }
  return ((s << 16) | a) >>> 0;
}

/** A zlib stream that starts with a stored block holding `stored` as it is, then `rest` deflated. */
function zlibWithStored(stored: Buffer, rest: Buffer): Buffer {
  const head = Buffer.from([0x78, 0x01, 0x00, stored.length & 0xff, stored.length >> 8, ~stored.length & 0xff, (~stored.length >> 8) & 0xff]);
  const sum = Buffer.alloc(4);
  sum.writeUInt32BE(adler32(Buffer.concat([stored, rest])));
  return Buffer.concat([head, stored, deflateRawSync(rest), sum]);
}

async function pdfjsText(pdf: Buffer): Promise<string> {
  return (await extractText(new Uint8Array(pdf), { mergePages: true })).text;
}

const flate = (n: number) => deflateSync(content(n));

/** The stream forms pdf.js reads and the budget did not, each with its content of `n` spaces. */
const forms: Array<[string, (n: number) => Buffer]> = [
  ['`stream` followed by spaces before the line end', (n) => { const d = flate(n); return page(`<< /Length ${d.length} /Filter /FlateDecode >>`, d, '\nstream   \n'); }],
  ['a comment between the dictionary and `stream`', (n) => { const d = flate(n); return page(`<< /Length ${d.length} /Filter /FlateDecode >>`, d, ' % a note\nstream\n'); }],
  ['an `endstream` early in the data before a valid /Length', (n) => {
    const d = zlibWithStored(Buffer.from('% endstream\n', 'latin1'), content(n));
    return page(`<< /Length ${d.length} /Filter /FlateDecode >>`, d);
  }],
  ['an object inside another stream\'s data, read from its own offset', (n) => {
    const d = flate(n);
    const inner = Buffer.concat([Buffer.from(`5 0 obj\n<< /Length ${d.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), d, Buffer.from('\nendstream\nendobj\n', 'latin1')]);
    const outer = Buffer.concat([Buffer.from(`<< /Length ${inner.length + 2} >>\nstream\n% `, 'latin1'), inner, Buffer.from('\nendstream', 'latin1')]);
    // Object 4's data starts after `4 0 obj\n` and its dictionary; object 5 sits two bytes into it.
    const offset = '%PDF-1.4\n'.length + base('5 0 R').reduce((sum, [num, body]) => sum + `${num} 0 obj\n`.length + body.length + '\nendobj\n'.length, 0)
      + '4 0 obj\n'.length + `<< /Length ${inner.length + 2} >>\nstream\n% `.length;
    return build([...base('5 0 R'), [4, outer], [5, null]], { 5: offset });
  }],
];

/** A page content stream that names itself a picture or an attached file. */
const labels: Array<[string, string]> = [['/Subtype /Image', '/Subtype /Image /Width 1 /Height 1'], ['/Type /EmbeddedFile', '/Type /EmbeddedFile']];
const labelled = (label: string, n: number) => { const d = flate(n); return page(`<< ${label} /Length ${d.length} /Filter /FlateDecode >>`, d); };

describe('a stream form pdf.js reads is measured', () => {
  it.each(forms)('%s: pdf.js reads its text', async (_name, make) => {
    expect(await pdfjsText(make(16))).toContain('Hello hidden');
  });

  it.each(forms)('%s: 8 MB is not within a 1 MB budget', async (_name, make) => {
    const pdf = make(BIG);
    expect(pdf.length).toBeLessThan(BIG / 8);
    expect((await pdfDecodeMeasure(pdf, MB)).verdict).not.toBe('within');
  }, 60_000);

  it.each(forms.slice(0, 3))('%s: 64 kB is within it', async (_name, make) => {
    expect((await pdfDecodeMeasure(make(64 * 1024), MB)).verdict).toBe('within');
  });

  it('a stream inside another stream\'s data is unmeasured at any size, so its text is read under the limits', async () => {
    const m = await pdfDecodeMeasure(forms[3]![1](64 * 1024), MB);
    expect(m.verdict).toBe('unmeasured');
    expect(m.why).toMatch(/another stream inside its data/);
  });
});

describe('a content stream that declares itself a picture or an attached file', () => {
  it.each(labels)('%s: pdf.js reads it as page content', async (_name, label) => {
    expect(await pdfjsText(labelled(label, 16))).toContain('Hello hidden');
  });

  it.each(labels)('%s: 8 MB is not within a 1 MB budget', async (_name, label) => {
    expect((await pdfDecodeMeasure(labelled(label, BIG), MB)).verdict).not.toBe('within');
  }, 60_000);

  it('an ordinary picture and attached file beside the text stay within the budget', async () => {
    const text = deflateSync(Buffer.from(TEXT, 'latin1'));
    const image = deflateSync(Buffer.alloc(64 * 64, 0x80));
    const file = deflateSync(Buffer.alloc(200 * 1024, 0x41));
    const pdf = build([...base(), [4, Buffer.concat([Buffer.from(`<< /Length ${text.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), text, Buffer.from('\nendstream', 'latin1')])],
      [5, Buffer.concat([Buffer.from(`<< /Type /XObject /Subtype /Image /Width 64 /Height 64 /ColorSpace /DeviceGray /BitsPerComponent 8 /Length ${image.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), image, Buffer.from('\nendstream', 'latin1')])],
      [6, Buffer.concat([Buffer.from(`<< /Type /EmbeddedFile /Length ${file.length} /Filter /FlateDecode >>\nstream\n`, 'latin1'), file, Buffer.from('\nendstream', 'latin1')])]]);
    expect(await pdfDecodeMeasure(pdf, MB)).toEqual({ verdict: 'within' });
    expect(await pdfjsText(pdf)).toContain('Hello hidden');
  });
});

describe('the scan takes time linear in the file', () => {
  /** `n` small streams, each naming a filter object the file does not have. */
  function manyStreams(n: number): Buffer {
    const parts = ['%PDF-1.4\n'];
    for (let i = 0; i < n; i++) parts.push(`${i + 10} 0 obj\n<< /Length 1 /Filter ${i + 100_000} 0 R >>\nstream\nx\nendstream\nendobj\n`);
    parts.push('trailer\n<< >>\n%%EOF\n');
    return Buffer.from(parts.join(''), 'latin1');
  }

  // Before the fix this took about 12 s (5000 streams 1.7 s, 40000 streams 36 s).
  it('20000 streams with as many missing filter objects are measured in under 1.5 s', async () => {
    const pdf = manyStreams(20_000);
    const t = threadCpuMs();
    const m = await pdfDecodeMeasure(pdf, MB);
    expect(threadCpuMs() - t).toBeLessThan(1500);
    expect(m.verdict).toBe('unmeasured');
  }, 300_000);

  it('the scan lets other work run while it goes through many streams', async () => {
    let ran = false;
    setImmediate(() => { ran = true; });
    const ranBefore = await pdfDecodeMeasure(manyStreams(2000), MB).then(() => ran);
    expect(ranBefore).toBe(true);
  }, 300_000);

  it('an indirect filter object and an indirect /Length are still read', async () => {
    const d = flate(BIG);
    const pdf = build([...base(), [4, Buffer.concat([Buffer.from('<< /Length 7 0 R /Filter 6 0 R >>\nstream\n', 'latin1'), d, Buffer.from('\nendstream', 'latin1')])],
      [6, '/FlateDecode'], [7, String(d.length)]]);
    expect(await pdfDecodeMeasure(pdf, MB)).toEqual({ verdict: 'over' });
    expect(await pdfDecodeMeasure(pdf, 16 * MB)).toEqual({ verdict: 'within' });
  });
});
