/**
 * @file test/unit/docsign-signature-widgets.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the fields of later signatures may draw on a page an earlier signature covers. The
 *   fields of one page are judged together, whoever signed them and however many there are, by the
 *   rectangle the file shows after the update, against a third of the page as a reader shows it. The
 *   ordinary cases keep the first signature valid: a counter-signature with a visible field, two
 *   signers, initials on every page, a page of signature blocks, an invisible field whatever its flags.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { validatePdf } from '../../src/services/docsign/validate.js';
import { document, stream, withUpdate, type Obj } from '../fixtures/docsign/pdf-update.js';
import { appendField } from '../fixtures/docsign/signed-updates.js';
import { buildCmsX } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const alice = w.issue(w.root, 'Alice Example');
const bob = w.issue(w.root, 'Bob Example');
const carol = w.issue(w.root, 'Carol Example');

/** A page of the test document: its object number, its box entries and the annotations the signed version lists. */
interface Page { num: 3 | 8; boxes: string; annots: string }
const A4 = '/MediaBox [0 0 595 842]';
const look = stream('/Type /XObject /Subtype /Form /BBox [0 0 595 842] /Resources << /Font << /F1 5 0 R >> >>', '1 g 0 0 595 842 re f 0 g BT /F1 14 Tf 72 700 Td (Signed) Tj ET');
const pageObject = (p: Page, more = ''): string => `<< /Type /Page /Parent 2 0 R ${p.boxes} /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> /Annots [${`${p.annots} ${more}`.trim()}] >>`;
const catalog = (fields: string, form = ''): string => `<< /Type /Catalog /Pages 2 0 R /AcroForm << /Fields [${fields}] /SigFlags 3 ${form} >> >>`;

/** Fields added by one later signature: a rectangle on a page, as the text of /Rect. */
interface Added { page?: 3 | 8; rect: string; flags?: number }
interface Later { by: Party; fields?: Added[]; objects?: Obj[]; form?: string }

interface World { boxes?: string; pagesNode?: string; signedForm?: string; objects?: Obj[]; prepared?: [num: number, rect: string][] }

/** A two-page contract Alice signed, then the later signatures, each an update of its own. */
function signedInTurn(later: Later[], world: World = {}): Buffer {
  const prepared = (world.prepared ?? []).map(([n]) => `${n} 0 R`).join(' ');
  const pages: Page[] = [{ num: 3, boxes: world.boxes ?? A4, annots: prepared }, { num: 8, boxes: world.boxes ?? A4, annots: '' }];
  const sign = (pdf: Buffer, by: Party, object: number) => appendField(pdf, { subFilter: 'ETSI.CAdES.detached', object, contents: (s) => buildCmsX(s, by.cert, by.key, [w.root.cert]) });
  let pdf = sign(document([
    [1, catalog(prepared, world.signedForm)], [2, `<< /Type /Pages /Kids [3 0 R 8 0 R] /Count 2 ${world.pagesNode ?? ''} >>`],
    ...pages.map((p): Obj => [p.num, pageObject(p)]), [4, stream('', 'BT /F1 14 Tf 72 760 Td (The price is 900 euros) Tj ET')],
    [5, '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>'], ...(world.objects ?? []),
    ...(world.prepared ?? []).map(([n, rect]): Obj => [n, `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Field${n}) /P 3 0 R /F 4 /Rect ${rect} >>`]),
  ]), alice, 90);
  const annots: Record<number, string> = { 3: '', 8: '' };
  let fields = prepared;
  let next = 200; // above the signatures, which are 90, 91, …
  later.forEach((l, i) => {
    const own: Obj[] = [];
    const parent = next++;
    const kids = (l.fields ?? []).map((f) => {
      const num = next++;
      own.push([num, `<< /Type /Annot /Subtype /Widget /Parent ${parent} 0 R /P ${f.page ?? 3} 0 R /F ${f.flags ?? 4} /Rect ${f.rect} /AP << /N 40 0 R >> >>`]);
      annots[f.page ?? 3] += ` ${num} 0 R`;
      return `${num} 0 R`;
    });
    if (kids.length) {
      own.push([parent, `<< /FT /Sig /T (Signature${i + 2}) /V ${91 + i} 0 R /Kids [${kids.join(' ')}] >>`]);
      fields += ` ${parent} 0 R`;
    }
    pdf = withUpdate(pdf, [[1, catalog(fields.trim(), l.form ?? world.signedForm)], ...pages.map((p): Obj => [p.num, pageObject(p, annots[p.num])]), ...own, [40, look], ...(l.objects ?? [])]);
    pdf = sign(pdf, l.by, 91 + i);
  });
  return pdf;
}

async function reports(later: Later[], world?: World) {
  return (await validatePdf(w.config(), signedInTurn(later, world))).signatures;
}
async function expectChanged(later: Later[], world?: World) {
  const [first] = await reports(later, world);
  expect(first).toMatchObject({ signer: { name: 'Alice Example' }, verdict: 'indeterminate' });
  expect(first!.reasons).toContain('CONTENT_ADDED_AFTER_SIGNING');
}
async function expectAllValid(later: Later[], world?: World) {
  const all = await reports(later, world);
  expect(all.map((s) => [s.signer?.name, s.verdict, s.reasons.filter((r) => r !== 'NOT_WHOLE_FILE')])).toEqual([alice, ...later.map((l) => l.by)].map((p) => [p.cn, 'valid', []]));
}
const strips = ['[0 0 595 280]', '[0 280 595 560]', '[0 560 595 840]'];

describe('fields of later signatures that together cover the page are changed content', () => {
  it('three fields of one signature, each under a third', () => expectChanged([{ by: bob, fields: strips.map((rect) => ({ rect })) }]));
  it('one such field in each of three signatures', () => expectChanged(strips.map((rect) => ({ by: bob, fields: [{ rect }] }))));
  it('a rectangle the update writes in an object the signed version holds small', () => expectChanged(
    [{ by: bob, fields: [{ rect: '50 0 R' }], objects: [[50, '[0 0 595 842]']] }], { objects: [[50, '[72 72 272 122]']] }));
  it('a field small beside the paper and large beside the part of it a reader shows', () => expectChanged(
    [{ by: bob, fields: [{ rect: '[50 50 350 250]' }] }], { pagesNode: '/CropBox [40 40 360 260]' }));
  it('a field that keeps its size on the screen while the page is drawn smaller', () => expectChanged([{ by: bob, fields: [{ rect: '[72 72 272 122]', flags: 4 + 8 }] }]));
  it('empty fields of the signed version, filled one by one until the page is covered', () => {
    const filled = strips.map((rect, i): Later => ({ by: bob, objects: [[60 + i, `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Field${60 + i}) /P 3 0 R /F 4 /Rect ${rect} /V ${91 + i} 0 R /AP << /N 40 0 R >> >>`]] }));
    return expectChanged(filled, { prepared: strips.map((rect, i) => [60 + i, rect]) });
  });
});

it('form resources the update writes in an object the signed version holds are changed content', () => {
  const fonts = (n: number) => `<< /Font << /F1 ${n} 0 R >> >>`;
  return expectChanged([{ by: bob, form: '/DR 50 0 R', objects: [[50, fonts(51)], [51, '<< /Type /Font /Subtype /Type1 /BaseFont /Symbol >>']] }],
    { signedForm: `/DR ${fonts(5)}`, objects: [[50, fonts(5)]] });
});

describe('ordinary later signatures leave the first one valid', () => {
  const block = (n: number): string => { const [x, y] = [40 + (n % 2) * 270, 20 + Math.floor(n / 2) * 60]; return `[${x} ${y} ${x + 200} ${y + 50}]`; };
  it.each([['print and locked', 4 + 128], ['no zoom', 4 + 8]])('an invisible counter-signature, flags %s', (_, flags) => expectAllValid([{ by: bob, fields: [{ rect: '[0 0 0 0]', flags }] }]));
  it('a counter-signature with a visible field', () => expectAllValid([{ by: bob, fields: [{ rect: block(0) }] }]));
  it('the same with its rectangle in an object of its own', () => expectAllValid([{ by: bob, fields: [{ rect: '50 0 R' }], objects: [[50, block(0)]] }]));
  it('two signers with a field each', () => expectAllValid([{ by: bob, fields: [{ rect: block(0) }] }, { by: carol, fields: [{ rect: block(1) }] }]));
  it('initials on every page', () => expectAllValid([bob, carol].map((by, i): Later => ({
    by, fields: ([3, 8] as const).map((page) => ({ page, rect: `[${500 - i * 60} 20 ${550 - i * 60} 45]` })),
  }))));
  it('sixteen signature blocks of 200 by 50 points on one A4 page', () => expectAllValid(Array.from({ length: 16 }, (_, i): Later => ({ by: i % 2 ? carol : bob, fields: [{ rect: block(i) }] }))), 60_000);
  it('a prepared empty field that the second person signs', () => expectAllValid(
    [{ by: bob, objects: [[60, `<< /Type /Annot /Subtype /Widget /FT /Sig /T (Field60) /P 3 0 R /F 4 /Rect ${block(0)} /V 91 0 R /AP << /N 40 0 R >> >>`]] }], { prepared: [[60, block(0)]] }));
});
