/**
 * @file test/unit/docsign-pdf-work-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading one PDF does work bounded by one budget per document (security review portion
 *   51: F-222ea45a4a, F-d7188d6aa7, F-37aa7625f5, F-2bb45ee210). POST /v1/docsign/validate is public
 *   and reads a file on the node's event loop, so the time of a small file must stay small whatever its
 *   structure repeats: object-stream entries that share one offset, a long run of digits, page nodes
 *   that share one /Kids list, a signed page compared with many rewrites of it, a trailer of /ID[. The
 *   bound is thread CPU time; each case took many seconds before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-pdf-work-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { extractPdfSignatures } from '../../src/services/docsign/internal/pdf-extract.js';
import { markPdf } from '../../src/services/provenance-embed/internal/pdf.js';
import { signOver, stream, withUpdate, type Obj } from '../fixtures/docsign/pdf-update.js';
import { cpuMs } from '../helpers/thread-cpu.js';

const signed = readFileSync(join(__dirname, '..', 'fixtures', 'docsign', 'signed.pdf'));
/** Far above what a bounded read takes on an idle machine, far below what the old code took. */
const CEILING_MS = 2500;

/** Reads the signatures; a file past the budget is refused with TOO_COMPLEX, never called ordinary. */
function read(pdf: Buffer): { ms: number; ordinary: boolean; code: string | null } {
  let ordinary = false;
  let code: string | null = null;
  const ms = cpuMs(() => {
    try { ordinary = extractPdfSignatures(pdf)[0]!.appended?.otherChanges === false; } catch (err) { code = (err as { code?: string }).code ?? String(err); }
  });
  return { ms, ordinary, code };
}

describe('one budget per document', () => {
  it('F-222ea45a4a: object-stream entries that share one offset are not parsed once each', () => {
    const entries = 4000;
    const header = Array.from({ length: entries }, (_, i) => `${1000 + i} 0`).join(' ') + ' ';
    const body = `[${'1 '.repeat(100_000)}]`;
    const packed = stream(`/Type /ObjStm /N ${entries} /First ${header.length} /Filter /FlateDecode`, deflateSync(Buffer.from(header + body, 'latin1')));
    const r = read(withUpdate(signed, [[30, packed]]));
    expect(r.ordinary).toBe(false);
    expect(r.ms).toBeLessThan(CEILING_MS);
  }, 180_000);

  it('F-d7188d6aa7: a long run of digits that is not a number is read in linear time', () => {
    const r = read(withUpdate(signed, [[30, `[${'1'.repeat(120_000)}x]`]]));
    expect(r.ordinary).toBe(false);
    expect(r.ms).toBeLessThan(CEILING_MS);
  }, 180_000);

  it('F-37aa7625f5: page nodes that share one /Kids list are visited once', () => {
    const nodes = 3000;
    const kids = Array.from({ length: nodes }, (_, i) => `${1000 + i} 0 R`).join(' ');
    const base = signOver(withUpdate(signed, [
      [2, '<< /Type /Pages /Kids 999 0 R /Count 1 >>'], [999, `[3 0 R ${kids}]`],
      [3, '<< /Type /Page /Parent 2 0 R /Annots 42 0 R >>'], [42, '[5 0 R]'],
      ...Array.from({ length: nodes }, (_, i): Obj => [1000 + i, '<< /Type /Pages /Kids 999 0 R >>']),
    ]));
    const pdf = signOver(withUpdate(base, [[42, '[5 0 R]']]));
    let second: ReturnType<typeof extractPdfSignatures>[number] | undefined;
    const ms = cpuMs(() => { second = extractPdfSignatures(pdf)[1]; });
    // Nothing changed but a later signature, so the answer stays ordinary.
    expect(second!.appended).toMatchObject({ laterSignatures: 1, otherChanges: false });
    expect(ms).toBeLessThan(CEILING_MS);
  }, 180_000);

  it('F-37aa7625f5: the signed page is not written out again for each rewrite of it', () => {
    const base = signOver(withUpdate(signed, [[3, `<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Zz [${'<< /A 1 >> '.repeat(60_000)}] >>`]]));
    const again: Obj[] = Array.from({ length: 400 }, () => [3, '<< /Type /Page /Parent 2 0 R /Contents 4 0 R /Zz [] >>']);
    const pdf = signOver(withUpdate(base, again));
    let changed: boolean | undefined;
    const ms = cpuMs(() => { changed = extractPdfSignatures(pdf)[1]!.appended!.otherChanges; });
    expect(changed).toBe(true);
    expect(ms).toBeLessThan(CEILING_MS);
  }, 180_000);

  it('a document past the budget is refused as too complex to check', () => {
    // A small file: each stream inflates to a large body of one-character values.
    const packed = stream('/Type /ObjStm /N 1 /First 7 /Filter /FlateDecode', deflateSync(Buffer.from(`1000 0 [${'1 '.repeat(15_000_000)}]`, 'latin1')));
    const r = read(withUpdate(signed, [[30, packed]]));
    expect(r.code).toBe('TOO_COMPLEX');
  }, 180_000);

  it('a document of ordinary size keeps its answer: 20 000 objects and a later signature', () => {
    const many: Obj[] = Array.from({ length: 20_000 }, (_, i) => [1000 + i, `<< /Kind /Row /Next ${1001 + i} 0 R /Text (row ${i}) >>`]);
    const r = read(signOver(signOver(withUpdate(signed, many))));
    expect(r.code).toBeNull();
    expect(r.ordinary).toBe(true);
  }, 180_000);
});

const facts = { xmp: '<x:xmpmeta/>', subject: 'Made with AI.', keywords: 'AI-generated', digitalSourceType: 'trainedAlgorithmicMedia', recordUrls: ['https://node.test/v1/provenance/prov_1'] };

/** A PDF whose trailer holds `entries`. */
function pdfWithTrailer(entries: string): Buffer {
  const text = '%PDF-1.4\n2 0 obj\n<< /Type /Catalog >>\nendobj\n';
  return Buffer.from(`${text}xref\n0 1\n0000000000 65535 f \ntrailer\n<< /Size 3 /Root 2 0 R ${entries} >>\nstartxref\n${text.length}\n%%EOF\n`, 'latin1');
}

describe('markPdf reads the trailer /ID in linear time (F-2bb45ee210)', () => {
  it('a trailer of /ID[ with no closing bracket', () => {
    const pdf = pdfWithTrailer('/ID['.repeat(75_000));
    expect(cpuMs(() => markPdf(pdf, facts))).toBeLessThan(CEILING_MS);
  }, 180_000);

  it('the /ID of an ordinary trailer is kept, a bracket inside its strings too', () => {
    const last = (entries: string) => markPdf(pdfWithTrailer(entries), facts).toString('latin1').split('trailer').at(-1)!;
    expect(last('/ID [<41AA> <42BB>]')).toContain('/ID [<41AA> <42BB>]');
    expect(last('/ID[(a]b) (c)] /Extra 1')).toContain('/ID [(a]b) (c)]');
    expect(last('/Extra 1')).not.toContain('/ID');
  });
});
