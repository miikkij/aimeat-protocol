/**
 * @file test/unit/docsign-ber-limits.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What document signing decodes of a file or an answer is decided before it is decoded: how
 *   many elements, how deep, and how large one value of each type may be. Too much is refused at the cost
 *   of a look, whichever type it is, and damaged is told from too much. What real files hold is far
 *   inside the limits: a revocation list of a hundred thousand entries carried in a signature, a long
 *   name, a hundred signers, a document in pieces.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-ber-limits.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { berRoot, openCertificate, readBer } from '../../src/services/docsign/internal/ber.js';
import { readCert } from '../../src/services/docsign/internal/x509-info.js';
import { validateCmsFile } from '../../src/services/docsign/validate.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';
import { der, parts, putTogether, signerFields, takeApart } from '../fixtures/docsign/cms-forms.js';
import { useOwnAnchor } from '../fixtures/docsign/own-anchor.js';
import { buildCmsX, crl } from '../fixtures/docsign/trust-fixtures.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const alice = w.issue(w.root, 'Alice Example');
const MB = 1024 * 1024;
const SIGNED_DATA = Buffer.from('06092a864886f70d010702', 'hex');
const faultOf = (b: Buffer, forSchema = false) => { const r = readBer(b, forSchema); return 'fault' in r ? r.fault : 'read'; };
/** `item` as often as it fits into `bytes`. */
const often = (item: Buffer, bytes: number): Buffer => Buffer.alloc(Math.floor(bytes / item.length) * item.length, item);

describe('one value of many bytes', () => {
  // tag, the largest that is read, one that is not
  it.each<[string, number, number]>([
    ['BOOLEAN', 0x01, 16], ['INTEGER', 0x02, 1024], ['OBJECT IDENTIFIER', 0x06, 256], ['REAL', 0x09, 1024], ['ENUMERATED', 0x0a, 1024],
    ['UTF8String', 0x0c, 32_768], ['RELATIVE-OID', 0x0d, 256], ['PrintableString', 0x13, 32_768], ['UTCTime', 0x17, 64],
    ['GeneralizedTime', 0x18, 64], ['UniversalString', 0x1c, 32_768], ['BMPString', 0x1e, 32_768],
  ])('%s: read up to its limit, and refused past it', (_, tag, most) => {
    const value = (n: number) => der(0x30, der(tag, Buffer.alloc(n, 1)));
    expect(faultOf(value(most))).toBe('read');
    expect(faultOf(value(most + 1))).toBe('too-much');
  });
  it.each<[string, number]>([['OCTET STRING', 0x04], ['BIT STRING', 0x03]])('%s: as large as the file', (_, tag) => {
    expect(faultOf(der(0x30, der(tag, Buffer.alloc(30 * MB))))).toBe('read');
  });
  it('a value whose type only the schema knows is limited where the schema is applied', () => {
    const value = der(0x30, der(0x80, Buffer.alloc(9_000, 1)));
    expect([faultOf(value), faultOf(value, true)]).toEqual(['read', 'too-much']);
  });

  /** A signature file whose one value is `mb` megabytes long, in the place of its content type or of its signers' serial number. */
  const holding = (value: Buffer) => der(0x30, SIGNED_DATA, der(0xa0, value));
  it.each<[string, number]>([['an OBJECT IDENTIFIER', 0x06], ['a RELATIVE-OID', 0x0d]])('%s of a megabyte in a signature file is refused without the cost of decoding it', async (_, tag) => {
    const file = holding(der(tag, Buffer.alloc(MB, 1)));
    // Decoded, it takes more than a second and most of a gigabyte; the look at it takes no measurable time.
    const ms = await cpuMsAsync(() => expect(validateCmsFile(w.config(), file, null)).rejects.toMatchObject({ code: 'TOO_COMPLEX' }));
    expect(ms).toBeLessThan(400);
  });
  it('in a certificate the file carries: that certificate is not the signer\'s, and the signature is still checked', async () => {
    const p = takeApart(buildCmsX(text, alice.cert, alice.key, [w.root.cert], { attached: true }));
    const other = der(0x30, der(0x30, der(0x06, Buffer.alloc(MB, 1))));
    let verdict = '';
    const ms = await cpuMsAsync(async () => { verdict = (await validateCmsFile(w.config(), putTogether({ ...p, certificates: [other, ...p.certificates] }), null)).verdict; });
    expect(verdict).toBe('valid');
    expect(ms).toBeLessThan(400);
    expect(() => openCertificate(other)).toThrow('larger than a real one');
  });
});

describe('many elements, and deep ones', () => {
  it.each<[string, Buffer]>([
    ['NULLs', der(0x05)], ['object identifiers', der(0x06, Buffer.alloc(200, 1))], ['dates that are none', der(0x18, Buffer.from('xxxx1223101010Z'))],
    ['empty sequences', der(0x30)], ['one-byte pieces', der(0x04, Buffer.from([1]))],
  ])('a megabyte of %s: refused', (_, item) => {
    expect(faultOf(der(0x30, often(item, MB)))).toBe('too-much');
  });
  it('a hundred deep is read, and deeper is refused, whether the lengths are stated or left open', () => {
    const nested = (n: number) => { let b = der(0x05); for (let i = 0; i < n; i++) b = der(0x30, b); return b; };
    expect([faultOf(nested(100)), faultOf(nested(101))]).toEqual(['read', 'too-much']);
    expect(faultOf(Buffer.alloc(MB, Buffer.from([0x30, 0x80])))).toBe('too-much');
  });
});

describe('damaged is told from too much', () => {
  const open = (tag: number, ...content: Buffer[]) => Buffer.concat([Buffer.from([tag, 0x80]), ...content, Buffer.alloc(2)]);
  const hex = (s: string) => Buffer.from(s, 'hex');
  it.each<[string, Buffer]>([
    ['nothing', Buffer.alloc(0)],
    ['a tag alone', hex('30')],
    ['a length past the end', hex('3005020101')],
    ['a length past the element around it', hex('3003020201010500')],
    ['a length of eight bytes', hex('3088ffffffffffffffff')],
    ['a length of more bytes than there are', hex('30ff0101')],
    ['an open length without its end', hex('3080020101')],
    ['an open length in a value', hex('300402800000')],
    ['a tag number without its end', hex('30033fffff')],
    ['an INTEGER that holds elements', hex('30052203020101')],
    ['a SEQUENCE that holds none', hex('30021000')],
  ])('%s: damaged', (_, bytes) => { expect(faultOf(bytes)).toBe('damaged'); });
  it('lengths left open are read, one inside the other, and what follows the end is not', () => {
    const inner = open(0x30, der(0x02, Buffer.from([5])));
    const root = berRoot(Buffer.concat([open(0x30, inner, der(0x05)), Buffer.from('more')]));
    const [first, second] = root.valueBlock.value!;
    expect([first!.idBlock.tagNumber, second!.idBlock.tagNumber]).toEqual([16, 5]);
    expect(Buffer.from(first!.valueBeforeDecodeView).equals(inner)).toBe(true);
  });
});

describe('what real files hold', () => {
  it('a revocation list of a hundred thousand entries, carried in the signature, in either place', async () => {
    const [tbs, algorithm] = parts(crl(w.root.cert, w.root.key, [{ cert: w.root.cert, at: new Date() }]));
    const fields = parts(tbs!);
    const at = fields.length - 1 - [...fields].reverse().findIndex((f) => f[0] === 0x30);
    const entry = (n: number) => der(0x30, der(0x02, Buffer.from([0x70, 0, n >> 16, (n >> 8) & 255, n & 255])), der(0x17, Buffer.from('261201101010Z')));
    const made = der(0x30, ...fields.slice(0, at), der(0x30, ...Array.from({ length: 100_000 }, (_, n) => entry(n))), ...fields.slice(at + 1));
    const list = der(0x30, made, algorithm!, der(0x03, Buffer.from([0]), createSign('sha256').update(made).sign(w.root.key)));
    const p = takeApart(buildCmsX(text, alice.cert, alice.key, [w.root.cert], { attached: true }));
    const attribute = der(0x30, Buffer.from('06092a864886f72f010108', 'hex'), der(0x31, der(0x30, der(0xa0, der(0x30, list)))));
    const files = [
      putTogether({ ...p, tail: [der(0xa1, list), der(0x31, ...p.signers)] }),
      putTogether({ ...p, signers: [der(0x30, ...signerFields(p.signers[0]!).slice(0, 6), der(0xa1, attribute))] }),
    ];
    for (const file of files) {
      expect((await validateCmsFile(w.config(), file, null)).verdict).toBe('valid');
    }
    // And the same list from the address a certificate names.
    const dave = w.crlSigner(w.root, 'Dave Example');
    w.crlOf(dave, w.root, []);
    w.files.set([...w.files.keys()].find((u) => u.endsWith('/crl/dave-example'))!, list);
    const [s] = (await validateCmsFile(w.config(), buildCmsX(text, dave.cert, dave.key, [w.root.cert]), text)).signatures;
    expect(s).toMatchObject({ verdict: 'valid', revocation: { status: 'good', source: 'crl' } });
  }, 60_000);

  it('names of thousands of characters', async () => {
    const long = w.issue(w.root, `Bob ${'Example '.repeat(1000)}End`, { answers: false });
    expect(readCert(long.cert).subject.commonName).toHaveLength(8007);
    const r = await validateCmsFile(w.config(), buildCmsX(text, long.cert, long.key, [w.root.cert]), text);
    expect(r.signatures[0]!.integrity).toMatchObject({ contentIntact: true, signatureValid: true });
  });

  it('a hundred signers, each with their certificate', async () => {
    const signed = Array.from({ length: 100 }, (_, i) => (i % 2 ? alice : w.root)).map((p) => takeApart(buildCmsX(text, p.cert, p.key, [], { attached: true })));
    const file = putTogether({ ...signed[0]!, certificates: signed.flatMap((p) => p.certificates), signers: signed.flatMap((p) => p.signers) });
    expect(faultOf(file)).toBe('read');
  });

  it('a document of 25 MB in pieces of 500 bytes', () => {
    expect(faultOf(der(0x30, der(0x24, often(der(0x04, Buffer.alloc(500, 0x61)), 25 * MB))))).toBe('read');
  });
});
