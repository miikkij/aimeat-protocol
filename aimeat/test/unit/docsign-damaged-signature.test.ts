/**
 * @file test/unit/docsign-damaged-signature.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Signature data that is damaged is a signature that could not be read: invalid, with the
 *   reason, and never a file without signatures. In a PDF it is that one signature's answer, and the
 *   others are still checked. A file that is no signature stays without one.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-damaged-signature.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { validateCmsFile, validatePdf, type ValidationReport } from '../../src/services/docsign/validate.js';
import { validateDocument } from '../../src/services/docsign/validate-input.js';
import { der, parts, putTogether, signerFields, takeApart } from '../fixtures/docsign/cms-forms.js';
import { plainPdf } from '../fixtures/docsign/pdf-sign.js';
import { appendField } from '../fixtures/docsign/signed-updates.js';
import { buildCmsX } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const alice = w.issue(w.root, 'Alice Example');
const bob = w.issue(w.root, 'Bob Example');
const attached = buildCmsX(text, bob.cert, bob.key, [w.root.cert], { attached: true });

const answers = (r: ValidationReport) => [r.verdict, ...r.signatures.map((s) => [s.verdict, s.reasons])];
const UNREADABLE = ['invalid', ['CMS_UNPARSABLE']];
/** The check as the route and the MCP tool run it, for a file sent by itself. */
const sent = async (content: Buffer) => {
  const storage = new Proxy({}, { get: () => async () => [] });
  return answers((await validateDocument({ storage, config: w.config() } as never, null, { content })).report);
};

/** Ways a signature in a PDF is damaged. The space kept for it there is filled with zeros to its end. */
const damages: [string, (cms: Buffer) => Buffer][] = [
  ['states more bytes than its space has', (c) => Buffer.concat([Buffer.from([0x30, 0x83, 0x7f, 0xff, 0xff]), c.subarray(4)])],
  ['is cut in half', (c) => c.subarray(0, c.length >> 1)],
  ['has a length changed inside it', (c) => { const at = c.indexOf(w.root.cert); const b = Buffer.from(c); b[at + 2]! += 1; return b; }],
];

describe('one damaged signature in a PDF', () => {
  const field = (pdf: Buffer, who: Party, change = (c: Buffer) => c): Buffer => appendField(pdf, {
    subFilter: 'ETSI.CAdES.detached', contents: (s) => change(buildCmsX(s, who.cert, who.key, [w.root.cert])),
  });
  const first = field(plainPdf('Contract'), alice);

  it.each(damages)('that %s is invalid, and the other one has its own answer', async (_, damage) => {
    const r = await validatePdf(w.config(), field(first, bob, damage));
    // What was added after the first one is no signature anybody can read, so it is content.
    expect(answers(r)).toEqual(['invalid', ['indeterminate', ['CONTENT_ADDED_AFTER_SIGNING']], UNREADABLE]);
    expect(r.signatures[0]).toMatchObject({ signer: { commonName: 'Alice Example' }, integrity: { contentIntact: true, signatureValid: true } });
  });

  it('and two that are whole are both valid', async () => {
    const r = await validatePdf(w.config(), field(first, bob));
    expect(answers(r)).toEqual(['valid', ['valid', ['NOT_WHOLE_FILE']], ['valid', []]]);
  });
});

describe('a signature file whose data cannot be read', () => {
  /** The file with the signer's record changed. */
  const record = (change: (fields: Buffer[]) => Buffer[]) => (): Buffer => {
    const p = takeApart(attached);
    return putTogether({ ...p, signers: [der(0x30, ...change(signerFields(p.signers[0]!)))] });
  };
  it.each<[string, () => Buffer]>([
    ['an element too many in the signer record', record((f) => [...f, der(0x05)])],
    ['no signature value', record((f) => f.slice(0, 5))],
    ['a signature value of another type', record((f) => [...f.slice(0, 5), der(0x03, Buffer.from([0]), f[5]!.subarray(4))])],
    ['a signed attribute that is no attribute', record((f) => [...f.slice(0, 3), der(0xa0, ...parts(f[3]!), der(0x05)), ...f.slice(4)])],
    ['a version of another type', record((f) => [der(0x04, Buffer.from([1])), ...f.slice(1)])],
    ['one byte missing', () => attached.subarray(0, -1)],
    ['its second half missing', () => attached.subarray(0, attached.length >> 1)],
  ])('%s: invalid, and not a file without signatures', async (_, make) => {
    expect(await sent(make())).toEqual(['invalid', UNREADABLE]);
  });

  it('sent with the document it signs: the same', async () => {
    const detached = buildCmsX(text, bob.cert, bob.key, [w.root.cert]);
    expect(answers(await validateCmsFile(w.config(), detached.subarray(0, -10), text))).toEqual(['invalid', UNREADABLE]);
    expect(answers(await validateCmsFile(w.config(), detached, text))).toEqual(['valid', ['valid', []]]);
  });

  it('one of two signers\' records: the other signer is still checked', async () => {
    const [a, b] = [alice, bob].map((p) => takeApart(buildCmsX(text, p.cert, p.key, [w.root.cert], { attached: true })));
    const two = (second: Buffer) => putTogether({ ...a!, certificates: [...a!.certificates, ...b!.certificates], signers: [a!.signers[0]!, second] });
    const cut = der(0x30, ...signerFields(b!.signers[0]!).slice(0, 5));
    const r = await validateCmsFile(w.config(), two(cut), null);
    expect(r.signatures.map((s) => [s.integrity.signatureValid, s.reasons.includes('CMS_UNPARSABLE')])).toEqual([[true, false], [false, true]]);
    expect(r.verdict).toBe('invalid');
    const whole = await validateCmsFile(w.config(), two(b!.signers[0]!), null);
    expect(whole.signatures.map((s) => s.integrity.signatureValid)).toEqual([true, true]);
  });

  it('the whole file is valid, and what follows its end is not read', async () => {
    expect(await sent(attached)).toEqual(['valid', ['valid', []]]);
    expect(await sent(Buffer.concat([attached, Buffer.alloc(200)]))).toEqual(['valid', ['valid', []]]);
  });
});

describe('a file that is no signature', () => {
  it.each<[string, Buffer]>([
    ['a note', Buffer.from('0 is a digit, and this is a note.\n')],
    ['a certificate', alice.cert],
    ['half a certificate', alice.cert.subarray(0, alice.cert.length >> 1)],
    ['a structure of another kind', der(0x30, Buffer.from('06092a864886f70d010701', 'hex').subarray(0, 8))],
  ])('%s: has none', async (_, file) => {
    expect(await sent(file)).toEqual(['unsigned']);
  });
});
