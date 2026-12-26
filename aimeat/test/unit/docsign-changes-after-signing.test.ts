/**
 * @file test/unit/docsign-changes-after-signing.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An update after a signature is ordinary only when every object it changes was read and is
 *   a known ordinary change (services/docsign/pdf-changes.ts; security review portion 51:
 *   F-20163eccbe, F-e4dbb67e65, F-9477fbe880, F-442f5b2846). Each finding has the changes that must be
 *   reported (CONTENT_ADDED_AFTER_SIGNING, never valid) and the ordinary updates that keep their answer
 *   (NOT_WHOLE_FILE): a second signature with its own field, a filled empty signature field, a form the
 *   first signature allows to be filled, validation data.
 *   The changes read NOT_WHOLE_FILE before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-changes-after-signing.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { deflateSync } from 'node:zlib';
import { extractPdfSignatures } from '../../src/services/docsign/internal/pdf-extract.js';
import { validatePdf } from '../../src/services/docsign/validate.js';
import { _setTrustListFetcher } from '../../src/services/docsign/internal/trust-list.js';
import { docsignDefaults } from '../../src/config/docsign.js';
import type { AimeatConfig } from '../../src/config.js';
import { document, objectStream, offsetOf, pngUp, signOver, stream, withStreamUpdate, withUpdate, type Obj } from '../fixtures/docsign/pdf-update.js';

beforeAll(() => { _setTrustListFetcher(async () => { throw new Error('offline in unit tests'); }); });

const look = (text: string): Buffer => stream('/Type /XObject /Subtype /Form /BBox [0 0 200 20]', `BT /F1 12 Tf 2 4 Td (${text}) Tj ET`);
const text = (t: string): Buffer => stream('', `BT /F1 14 Tf 72 760 Td (${t}) Tj ET`);
const CATALOG = (more = '', fields = '10 0 R 11 0 R') => `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields}] /SigFlags 3 >>${more} >>`;
const PAGE = (contents = 4, annots = '10 0 R 11 0 R') => `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents ${contents} 0 R /Resources << /Font << /F1 6 0 R >> >> /Annots [${annots}] >>`;
const SUM = (value = '(100)', ap = 12) => `<< /Type /Annot /Subtype /Widget /FT /Tx /T (sum) /V ${value} /Rect [72 600 272 620] /P 3 0 R /AP << /N ${ap} 0 R >> >>`;
const EMPTY = '<< /Type /Annot /Subtype /Widget /FT /Sig /T (Buyer) /Rect [72 40 272 90] /P 3 0 R >>';
/** The second signer's own field: a small widget that names the signature written as object 90. */
const OWN = (rect = '[300 40 500 90]') => `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Second) /Rect ${rect} /P 3 0 R /V 90 0 R /AP << /N 93 0 R >> /F 4 >>`;

/** A one-page contract with a text field `sum` and an empty signature field. */
const objects = (catalog = CATALOG()): Obj[] => [
  [1, catalog], [2, '<< /Type /Pages /Kids [3 0 R] /Count 1 >>'], [3, PAGE()], [4, text('Price 100 euros')],
  [6, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'], [10, SUM()], [11, EMPTY], [12, look('100')],
];
let contract: Buffer;
beforeAll(() => { contract = signOver(document(objects())); });

/** The first signature's classification and what its report says. */
async function first(pdf: Buffer) {
  const [sig] = extractPdfSignatures(pdf);
  const report = (await validatePdf({ ...docsignDefaults(), docsignOnlineChecks: false } as AimeatConfig, pdf)).signatures[0]!;
  return { appended: sig!.appended!, reasons: report.reasons, verdict: report.verdict };
}
async function expectChange(pdf: Buffer, laterSignatures: number) {
  const r = await first(pdf);
  expect(r.appended).toMatchObject({ laterSignatures, otherChanges: true });
  expect(r.reasons).toContain('CONTENT_ADDED_AFTER_SIGNING');
  expect(r.reasons).not.toContain('NOT_WHOLE_FILE');
  expect(r.verdict).not.toBe('valid');
}
async function expectOrdinary(pdf: Buffer, laterSignatures: number) {
  const r = await first(pdf);
  expect(r.appended).toMatchObject({ laterSignatures, otherChanges: false });
  expect(r.reasons).toContain('NOT_WHOLE_FILE');
  expect(r.reasons).not.toContain('CONTENT_ADDED_AFTER_SIGNING');
}
/** Both forms of one update: alone, and with a real later signature after it. */
const bothWays = async (update: Buffer) => { await expectChange(update, 0); await expectChange(signOver(update), 1); };

describe('F-20163eccbe: an update that only points at other bytes', () => {
  it('a cross-reference row that chooses the unused second definition of the page content', async () => {
    const base = signOver(document(objects(), [[4, text('Price 900 euros')]]));
    await bothWays(withUpdate(base, [], { rows: [[4, offsetOf(base, 4, 1)]] }));
  });

  it('the same choice in a cross-reference stream', async () => {
    const base = signOver(document(objects(), [[4, text('Price 900 euros')]]));
    await bothWays(withStreamUpdate(base, [], { rows: [[4, offsetOf(base, 4, 1)]] }));
  });

  it('a trailer that names another Catalog of the signed bytes', async () => {
    const base = signOver(document(objects(), [[50, '<< /Type /Catalog /Pages 51 0 R >>'], [51, '<< /Type /Pages /Kids [52 0 R] /Count 1 >>'], [52, PAGE(53, '')], [53, text('Price 900 euros')]]));
    await bothWays(withUpdate(base, [], { root: 50, rows: [50, 51, 52, 53].map((n): [number, number] => [n, offsetOf(base, n)]) }));
  });

  it('a startxref alone, to a section that was in the signed bytes', async () => {
    const plain = document([...objects(), [60, stream('', 'x'.repeat(400))]], [[4, text('Price 900 euros')]]);
    const names = (n: number, nth = 0) => `${n} 1\n${String(offsetOf(plain, n, nth)).padStart(10, '0')} 00000 n \n`;
    const hidden = `xref\n${[1, 2, 3, 6, 10, 11, 12].map((n) => names(n)).join('')}${names(4, 1)}trailer\n<< /Size 100 /Root 1 0 R >>\n`;
    const at = plain.indexOf('x'.repeat(400));
    plain.write(hidden, at, 'latin1');
    const update = Buffer.concat([signOver(plain), Buffer.from(`startxref\n${at}\n%%EOF\n`, 'latin1')]);
    await expectChange(update, 0);
  });

  it('a cross-reference row that names a place where no object could be read', async () => {
    const raw = Buffer.from(`4 0 %x\nobj\n<< /Length 9 >>\nstream\nBT ET    \nendstream\nendobj\n`, 'latin1');
    await bothWays(withUpdate(Buffer.concat([contract, raw]), [], { rows: [[4, contract.length]] }));
  });

  it('a cross-reference row that frees the page content', async () => {
    const pdf = withUpdate(contract, [], { rows: [[4, 0]] });
    await bothWays(Buffer.from(pdf.toString('latin1').replace(/(4 1\n0{10} 00000) n/, '$1 f'), 'latin1'));
  });

  it('usage: a cross-reference section that names the signed places again is ordinary', async () => {
    const rows = [1, 2, 3, 4, 6, 10, 11, 12].map((n): [number, number] => [n, offsetOf(contract, n)]);
    await expectOrdinary(withUpdate(contract, [], { rows }), 0);
    await expectOrdinary(signOver(withUpdate(contract, [], { rows })), 1);
  });

  it('usage: a line break added after the end of the file is ordinary', async () => {
    await expectOrdinary(Buffer.concat([contract, Buffer.from('\r\n')]), 0);
  });
});

/** The signed page, pointed at new content, inside an object stream of the given form. */
const packedPage = (filter: string, encode: (b: Buffer) => Buffer): Obj[] => [[70, objectStream([[3, PAGE(71)]], filter, encode)], [71, text('Price 900 euros')]];
const PREDICTOR = '/Filter /FlateDecode /DecodeParms << /Predictor 12 /Columns 5 >>';
const predicted = (b: Buffer) => deflateSync(pngUp(b, 5));

describe('F-e4dbb67e65: an object stream that is hard to read, beside a later signature', () => {
  it('a page in a stream with a predictor', () => expectChange(signOver(withUpdate(contract, packedPage(PREDICTOR, predicted))), 1));
  it('a page in a stream with two filters', () => expectChange(signOver(withUpdate(contract, packedPage('/Filter [/FlateDecode /FlateDecode]', (b) => deflateSync(deflateSync(b))))), 1));
  it('a stream with a filter that is not read here', () => expectChange(signOver(withUpdate(contract, packedPage('/Filter /LZWDecode', (b) => b))), 1));

  it.each([
    ['a predictor', PREDICTOR, predicted],
    ['a filter array with null parameters', '/Filter [/FlateDecode] /DecodeParms [null]', deflateSync],
  ])('usage: the second signature\'s own field in a stream with %s is ordinary', async (_, filter, encode) => {
    await expectOrdinary(signOver(withUpdate(contract, [
      [70, objectStream([[1, CATALOG('', '10 0 R 11 0 R 91 0 R')], [3, PAGE(4, '10 0 R 11 0 R 91 0 R')], [91, OWN()]], filter, encode as (b: Buffer) => Buffer)],
      [93, look('Bob Second')],
    ])), 1);
  });
});

describe('F-9477fbe880: a signed DSS that names what a page shows', () => {
  const DSS = (certs: string, more = '') => `<< /Type /DSS /Certs [${certs}]${more} >>`;
  const withDss = (dss: string) => signOver(document([...objects(CATALOG(' /DSS 20 0 R')), [20, dss], [21, stream('', 'certificate')]]));

  it('the page content, named as a certificate', async () => {
    const base = withDss(DSS('21 0 R 4 0 R'));
    await bothWays(withUpdate(base, [[20, DSS('21 0 R')], [4, text('Price 900 euros')]]));
  });
  it('the page and its content, named as validation data of a signature', async () => {
    const base = withDss(DSS('21 0 R', ' /VRI << /AB 3 0 R /CD << /Cert [4 0 R] >> >>'));
    await bothWays(withUpdate(base, [[20, DSS('21 0 R')], [4, text('Price 900 euros')]]));
  });
  it('usage: validation data that only the DSS names may be written again', async () => {
    const base = withDss(DSS('21 0 R', ' /VRI << /AB << /Cert [21 0 R] >> >>'));
    const update = withUpdate(base, [[20, DSS('21 0 R 22 0 R')], [21, stream('', 'certificate again')], [22, stream('', 'another')]]);
    await expectOrdinary(update, 0);
    await expectOrdinary(signOver(update), 1);
  });
});

describe('F-442f5b2846: what a later signature does not explain', () => {
  const changedBy = (update: Obj[], base = contract) => expectChange(signOver(withUpdate(base, update)), 1);

  it('a changed form value', () => changedBy([[10, SUM('(900)', 13)], [13, look('900')]]));
  it('a value written in the hex form with the same characters', () => {
    const base = signOver(document(objects().map((o): Obj => (o[0] === 10 ? [10, SUM('(3930)')] : o))));
    return changedBy([[10, SUM('<3930>')]], base);
  });
  it('the look of a field, in the stream it is drawn with', () => changedBy([[12, look('900')]]));
  it('fields that are drawn again from their values', () => changedBy([[1, CATALOG().replace('/SigFlags 3', '/SigFlags 3 /NeedAppearances true')]]));
  it('a new widget over the page that is not the signature\'s own', () => changedBy([
    [3, PAGE(4, '10 0 R 11 0 R 91 0 R')], [91, '<< /Type /Annot /Subtype /Widget /FT /Tx /T (cover) /Rect [0 0 595 842] /P 3 0 R /AP << /N 93 0 R >> >>'], [93, look('Price 900')],
  ]));
  it('the signature\'s own widget, drawn over the whole page', () => changedBy([
    [1, CATALOG('', '10 0 R 11 0 R 91 0 R')], [3, PAGE(4, '10 0 R 11 0 R 91 0 R')], [91, OWN('[0 0 595 842]')], [93, look('Price 900')],
  ]));
  it('an annotation in an object stream', () => changedBy([
    [70, objectStream([[3, PAGE(4, '10 0 R 11 0 R 91 0 R')], [91, '<< /Type /Annot /Subtype /FreeText /Rect [72 740 400 780] /Contents (Price 900) >>']])],
  ]));
  it('an annotation whose name is written with an escape', () => changedBy([
    [3, PAGE(4, '10 0 R 11 0 R 91 0 R')], [91, '<< /Type /Ann#6ft /Subtype /Free#54ext /Rect [72 740 400 780] /Contents (Price 900) >>'],
  ]));
  it('an object the signed page named before it existed', () => {
    const base = signOver(document(objects().map((o): Obj => (o[0] === 3 ? [3, PAGE(4, '10 0 R 11 0 R 77 0 R')] : o))));
    return changedBy([[77, '<< /Subtype /Widget /FT /Btn /Rect [0 0 595 842] /AP << /N 93 0 R >> >>'], [93, look('Price 900')]], base);
  });
  it('page content that is also written as a signature field', () => {
    const both = (t: string, more = '') => stream(`/FT /Sig /T (Third)${more}`, `BT /F1 14 Tf 72 760 Td (${t}) Tj ET`);
    const base = signOver(document(objects().map((o): Obj => (o[0] === 4 ? [4, both('Price 100')] : o))));
    return changedBy([[4, both('Price 900', ' /V 90 0 R')]], base);
  });
  it('a field that is also the page\'s list of pictures', () => {
    const page = PAGE().replace('/Resources <<', '/Resources << /XObject 11 0 R');
    const base = signOver(document(objects().map((o): Obj => (o[0] === 3 ? [3, page] : o))));
    return changedBy([[11, EMPTY.replace(' >>', ' /V 90 0 R /F 93 0 R >>')], [93, look('Price 900')]], base);
  });
  it('a rewrite in a document whose signed page could not be read', () => {
    const base = signOver(document(objects().map((o): Obj => (o[0] === 3 ? [3, PAGE().replace('/Annots', '/Zz } /Annots')] : o))));
    return changedBy([[4, text('Price 900 euros')]], base);
  });
  it('the characters of a /ByteRange are not a later signature', async () => {
    const pdf = withUpdate(contract, [[10, SUM('(900)', 13)], [13, look('900')], [80, '(/ByteRange [0 10 20 30])']]);
    await expectChange(pdf, 0);
  });
  it('the update names the later signature that explains it, so the caller can ask for its verdict', () => {
    const sigs = extractPdfSignatures(signOver(contract));
    expect(sigs[0]!.appended!.laterByteRanges).toEqual([sigs[1]!.byteRange]);
  });
});

describe('F-442f5b2846 usage: what a second signer may do', () => {
  const REFERENCE = (method: string, params: string) => `/Reference [<< /Type /SigRef /TransformMethod /${method} /TransformParams << /Type /TransformParams ${params} >> >>]`;
  const filled: Obj[] = [[10, SUM('(250)', 13)], [13, look('250')]];
  const states = (reference: string) => signOver(document(objects()), reference);

  it('add a small visible field of its own', () => expectOrdinary(signOver(withUpdate(contract, [
    [1, CATALOG('', '10 0 R 11 0 R 91 0 R')], [3, PAGE(4, '10 0 R 11 0 R 91 0 R')], [91, OWN()], [93, look('Bob Second')],
  ])), 1));
  it('add its field in an update with a cross-reference stream, with document information and metadata', () => expectOrdinary(signOver(withStreamUpdate(contract, [
    [1, CATALOG(' /Metadata 81 0 R', '10 0 R 11 0 R 91 0 R')], [3, PAGE(4, '10 0 R 11 0 R 91 0 R')], [91, OWN()], [93, look('Bob Second')],
    [80, '<< /Producer (Signing program) >>'], [81, stream('/Type /Metadata /Subtype /XML', '<x:xmpmeta/>')],
  ], { trailer: '/Info 80 0 R' })), 1));
  it('state in its own signature what may change after it', () => expectOrdinary(signOver(contract, REFERENCE('FieldMDP', '/Action /All')), 1));
  it('sign the empty signature field the document has', () => expectOrdinary(signOver(withUpdate(contract, [
    [11, EMPTY.replace(' >>', ' /V 90 0 R /AP << /N 93 0 R >> >>')], [93, look('Bob Second')],
  ])), 1));
  it('fill the form when the first signature allows it (DocMDP level 2)', () => expectOrdinary(signOver(withUpdate(states(REFERENCE('DocMDP', '/P 2 /V /1.2')), filled)), 1));
  it('fill a field that the first signature leaves open (FieldMDP)', () => expectOrdinary(signOver(withUpdate(states(REFERENCE('FieldMDP', '/Action /Include /Fields [(date)]')), filled)), 1));

  it('not when the first signature locks the field (FieldMDP Include, Exclude and All)', async () => {
    for (const params of ['/Action /Include /Fields [(sum)]', '/Action /Exclude /Fields [(date)]', '/Action /All']) {
      await expectChange(signOver(withUpdate(states(REFERENCE('FieldMDP', params)), filled)), 1);
    }
  });
  it('not when the first signature allows no changes (DocMDP level 1)', () => expectChange(signOver(withUpdate(states(REFERENCE('DocMDP', '/P 1 /V /1.2')), filled)), 1));
  it('not when only the update itself says so', () => expectChange(signOver(withUpdate(contract, filled), REFERENCE('DocMDP', '/P 2 /V /1.2')), 1));
});
