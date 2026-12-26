/**
 * @file test/unit/provenance-embed-pdf-linear.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Marking a PDF with its provenance (services/provenance-embed/internal/pdf.ts markPdf) reads an
 *   information dictionary of unclosed string values in linear time (secaudit 2026-12, portion 24, the
 *   rest of F-943ecf5717).
 *
 *   withoutKey took the old `/Subject`, `/Keywords` and the node's own keys out of the file's /Info with
 *   `/<Key>\s*(…|\((?:\\.|[^\\)])*\)|…)/g`. A string value that never closes reads to the end of the
 *   dictionary before the next `/Subject` is tried, so a dictionary of `/Subject(` repeats cost the
 *   square of its size. The PDF is a file in the caller's own storage (10 MB by default,
 *   AIMEAT_STORAGE_MAX_FILE_SIZE_MB), and markPdf runs on the node's event loop
 *   (POST /v1/provenance/embed, MCP aimeat_provenance_embed). The bound is the thread CPU time
 *   (test/helpers/thread-cpu.ts). FIRST FAIL: 128 kB took seconds before the change (the first `it`).
 * @usage cd aimeat && pnpm exec vitest run test/unit/provenance-embed-pdf-linear.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 24).
 */
import { describe, expect, it } from 'vitest';
import { markPdf, withoutKey } from '../../src/services/provenance-embed/internal/pdf.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const KB = 1024;
const CEILING_MS = 300;
const rep = (unit: string, bytes: number): string => unit.repeat(Math.ceil(bytes / unit.length)).slice(0, bytes);

/** A PDF whose /Info body is `info`, with a classic xref section and trailer at its end. */
function pdfWithInfo(info: string): Buffer {
  let text = '%PDF-1.4\n';
  text += `1 0 obj\n<< ${info} >>\nendobj\n2 0 obj\n<< /Type /Catalog >>\nendobj\n`;
  const xref = text.length;
  text += 'xref\n0 3\n0000000000 65535 f \ntrailer\n<< /Size 3 /Root 2 0 R /Info 1 0 R >>\n';
  text += `startxref\n${xref}\n%%EOF\n`;
  return Buffer.from(text, 'latin1');
}
const facts = { xmp: '<x:xmpmeta/>', subject: 'Made with AI.', keywords: 'AI-generated', digitalSourceType: 'trainedAlgorithmicMedia', recordUrls: ['https://node.test/v1/provenance/prov_1'] };

describe('markPdf reads an /Info of unclosed string values in linear time', () => {
  it('128 kB of `/Subject(` repeats', () => {
    const pdf = pdfWithInfo(rep('/Subject(', 128 * KB));
    const ms = cpuMs(() => markPdf(pdf, facts));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);

  it('128 kB of `/Keywords(\\` repeats', () => {
    const pdf = pdfWithInfo(rep('/Keywords(\\', 128 * KB));
    const ms = cpuMs(() => markPdf(pdf, facts));
    expect(ms).toBeLessThan(CEILING_MS);
  }, 120_000);

  it('the marked PDF keeps the other entries and replaces the old subject', () => {
    const out = markPdf(pdfWithInfo('/Title (Alice\\) story) /Subject (old one) /Author <FEFF0041>'), facts).toString('latin1');
    const added = out.slice(out.lastIndexOf('%%EOF', out.length - 8));
    expect(added).toContain('/Title (Alice\\) story)');
    expect(added).toContain('/Author <FEFF0041>');
    expect(added).not.toContain('(old one)');
    expect(added).toContain('/Subject <FEFF');
  });
});

/** The pattern the scanner replaces, kept as the reference it must agree with. */
const oldWithoutKey = (dict: string, key: string): string =>
  dict.replace(new RegExp(`/${key}\\s*(\\d+\\s+\\d+\\s+R|<[0-9A-Fa-f\\s]*>|\\((?:\\\\.|[^\\\\)])*\\)|/[^\\s/<>\\[\\]()]+)`, 'g'), '');

describe('withoutKey gives what the old pattern gave', () => {
  it('on dictionaries with every kind of value, closed and unclosed', () => {
    const samples = [
      '/Title (x) /Subject (a\\)b) /Keywords <41 42> /Producer /Name',
      '/Subject 12 0 R /Subject(unclosed /Subject 3 0 R',
      '/Subject(\\\n) /Subject(\\',
      '/SubjectX (y) /Subject/Foo/Bar /Subject\n\t(z)',
      '/Subject 1 2 /Subject < 4 1 > /Subject <4G>',
      '',
    ];
    for (const s of samples) for (const k of ['Subject', 'Keywords']) expect(withoutKey(s, k), JSON.stringify(s)).toBe(oldWithoutKey(s, k));
  });

  it('on 20 000 random dictionaries over the characters that matter', () => {
    const alphabet = ['/Subject', '/S', '(', ')', '\\', '\n', ' ', '1', '0', 'R', '<', '>', 'A', '/', '[', 'x'];
    let seed = 777;
    const next = (): number => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed; };
    for (let k = 0; k < 20_000; k++) {
      const len = next() % 20;
      let s = '';
      for (let j = 0; j < len; j++) s += alphabet[next() % alphabet.length];
      expect(withoutKey(s, 'Subject'), JSON.stringify(s)).toBe(oldWithoutKey(s, 'Subject'));
    }
  });
});
