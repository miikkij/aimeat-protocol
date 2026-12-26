/**
 * @file test/unit/docsign-forged-signature.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a stranger can make without anybody's key is never called valid or intact:
 *   - a signature or a timestamp whose certificate the node cannot read. Its key verifies the signature,
 *     and every question about trust is then asked of nothing: indeterminate, with a reason;
 *   - a real signature moved to another document, by a second copy of what it covered;
 *   - a certificate made with the key of an ordinary certificate under a trusted authority;
 *   - a field laid over the page of a signed PDF, whatever else the update holds.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-forged-signature.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import * as asn1js from 'asn1js';
import { AsnConvert, OctetString } from '@peculiar/asn1-schema';
import { Certificate, Extension, Extensions } from '@peculiar/asn1-x509';
import { afterAll, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { validateCmsFile, validatePdf } from '../../src/services/docsign/validate.js';
import { readCert } from '../../src/services/docsign/internal/x509-info.js';
import { appendSignature, name, newRsa, pem, signPdf } from '../fixtures/docsign/pdf-sign.js';
import { buildCmsX, docTimestampPdf, makeCertX, timestampToken, EKU_TIMESTAMPING, type CertOpts } from '../fixtures/docsign/trust-fixtures.js';

const config = { docsignOnlineChecks: false, docsignTrustAnchorsPath: '', docsignMaxFetches: 0 } as unknown as AimeatConfig;
const pair = newRsa();
const self = name('Alice Example', 'Example');
const ordinary = makeCertX({ subject: self, issuer: self, publicKey: pair.publicKey, signer: pair.privateKey, ca: false, serial: Buffer.from([1]), eku: [EKU_TIMESTAMPING] });

/** The certificate, changed. Its own signature no longer verifies, which nobody asks of a certificate no list knows. */
function changed(change: (tbs: Certificate['tbsCertificate']) => void): Buffer {
  const cert = AsnConvert.parse(ordinary, Certificate);
  change(cert.tbsCertificate);
  return Buffer.from(AsnConvert.serialize(cert));
}
/** An extension of a kind nobody knows, whose value holds more elements than the decoder took by default. */
const manyElements = changed((tbs) => {
  const body = Buffer.alloc(2 * 11_000, Buffer.from([0x05, 0x00]));
  const value = Buffer.concat([Buffer.from([0x30, 0x82, body.length >> 8, body.length & 255]), body]);
  tbs.extensions = new Extensions([...(tbs.extensions ?? []), new Extension({ extnID: '1.3.6.1.4.1.99999.7', extnValue: new OctetString(value) })]);
});
/** A unique identifier of the issuer far longer than a real one: refused by the reader. */
const longIdentifier = changed((tbs) => { tbs.issuerUniqueID = new Uint8Array(9_000).fill(1).buffer; });

const certificates: [string, Buffer][] = [
  ['an ordinary certificate', ordinary],
  ['one with an extension of very many elements', manyElements],
  ['one its reader refuses', longIdentifier],
];

describe('a certificate no list knows never makes a signature valid', () => {
  it('the last of these is one its reader refuses', () => {
    expect(() => readCert(longIdentifier)).toThrow();
  });

  it.each(certificates)('a signature with %s', async (_what, cert) => {
    const file = buildCmsX(Buffer.from('hello'), cert, pair.privateKey, [], { attached: true });
    const { verdict, signatures: [s] } = await validateCmsFile(config, file, null);
    expect(s!.integrity).toMatchObject({ contentIntact: true, signatureValid: true });
    expect(verdict).toBe('indeterminate');
    expect(s!.reasons.length).toBeGreaterThan(0);
    expect(s!.trust.trusted).toBe(false);
  });

  // The placeholder in the PDF has no room for the certificate of very many elements.
  it.each(certificates.filter(([, der]) => der !== manyElements))('a document timestamp with %s', async (_what, cert) => {
    const { verdict, signatures: [s] } = await validatePdf(config, docTimestampPdf(cert, pair.privateKey, [], 'Contract', new Date()));
    expect(s!.kind).toBe('document-timestamp');
    expect(s!.integrity).toMatchObject({ contentIntact: true, signatureValid: true });
    expect(verdict).toBe('indeterminate');
    expect(s!.reasons.length).toBeGreaterThan(0);
  });

  it('a signature timestamp by an authority that cannot be read says so, as one nobody knows', async () => {
    const reasons = await Promise.all([ordinary, longIdentifier].map(async (tsa) => {
      const file = buildCmsX(Buffer.from('hello'), ordinary, pair.privateKey, [], { attached: true, timestamp: (sig) => timestampToken(sig, tsa, pair.privateKey, [], new Date()) });
      return (await validateCmsFile(config, file, null)).signatures[0]!.reasons;
    }));
    expect(reasons[1]).toContain('TIMESTAMP_UNTRUSTED');
    expect(reasons[0]).not.toEqual([]);
  });
});

describe('a real signature moved to another document', () => {
  type Built = asn1js.Constructed;
  const parts = (b: asn1js.AsnType): Built[] => (b as Built).valueBlock.value as Built[];
  const isTag = (tagClass: number, n: number) => (b: asn1js.AsnType) => b.idBlock.tagClass === tagClass && b.idBlock.tagNumber === n;
  const genuine = Buffer.from('I owe Bob 1 euro.');
  const other = Buffer.from('I owe Bob 1 000 000 euros.');

  /** The signature with the digest of the other document in its attributes. `beside` puts her true attributes somewhere. */
  function moved(beside: (signedData: Built[], signer: Built[], trueAttributes: Built) => void): Buffer {
    const file = buildCmsX(genuine, ordinary, pair.privateKey, []);
    const decode = () => asn1js.fromBER(file, { parseEmbedded: false }).result;
    const cms = decode();
    const signedData = (root: asn1js.AsnType) => parts(parts(parts(root)[1]!)[0]!);
    const signerOf = (root: asn1js.AsnType) => parts(parts(signedData(root).at(-1)!)[0]!);
    const attributes = signerOf(cms).find(isTag(3, 0))!;
    const digest = parts(attributes).find((a) => (parts(a)[0] as unknown as asn1js.ObjectIdentifier).valueBlock.toString() === '1.2.840.113549.1.9.4')!;
    parts(digest)[1]!.valueBlock.value = [new asn1js.OctetString({ valueHex: createHash('sha256').update(other).digest() })];
    beside(signedData(cms), signerOf(cms), signerOf(decode()).find(isTag(3, 0))!);
    return Buffer.from(cms.toBER());
  }
  const context = (n: number, ...value: asn1js.AsnType[]) => new asn1js.Constructed({ idBlock: { tagClass: 3, tagNumber: n }, value });
  const read = (file: Buffer, document: Buffer) => validateCmsFile(config, file, document)
    .then((r) => ({ verdict: r.verdict, ...r.signatures[0]!.integrity }), (err: { code?: string }) => ({ verdict: err.code }));

  it('the signature itself is intact over its own document', async () => {
    expect(await read(buildCmsX(genuine, ordinary, pair.privateKey, []), genuine)).toMatchObject({ contentIntact: true, signatureValid: true });
  });

  it.each<[string, Parameters<typeof moved>[0]]>([
    ['her true attributes nowhere', () => {}],
    ['in a list after the signers', (sd, _signer, own) => { sd.push(context(1, new asn1js.Sequence({ value: [own] }))); }],
    ['in a second set of signers', (sd, _signer, own) => { sd.push(new asn1js.Set({ value: [new asn1js.Sequence({ value: [own] })] })); }],
    ['before the attributes of the signer', (_sd, signer, own) => { signer.splice(signer.findIndex(isTag(3, 0)), 0, own); }],
    ['after the attributes of the signer', (_sd, signer, own) => { signer.splice(signer.findIndex(isTag(3, 0)) + 1, 0, own); }],
    ['in front of the signer', (_sd, signer, own) => { signer.unshift(own); }],
    ['at the end of the signer', (_sd, signer, own) => { signer.push(own); }],
  ])('and never over another one: %s', async (_where, beside) => {
    const r = await read(moved(beside), other);
    expect(['invalid', 'NOT_A_SIGNATURE']).toContain(r.verdict);
    expect(r).not.toMatchObject({ contentIntact: true, signatureValid: true });
  });
});

describe('who may issue a certificate', () => {
  const dir = mkdtempSync(join(tmpdir(), 'docsign-issuer-'));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  let serial = 1;
  interface Party { cert: Buffer; key: ReturnType<typeof newRsa>; subject: ReturnType<typeof name> }
  const issue = (by: Party | null, cn: string, opts: Partial<CertOpts> = {}): Party => {
    const key = newRsa();
    const subject = name(cn, 'Example');
    return { key, subject, cert: makeCertX({ subject, issuer: by?.subject ?? subject, publicKey: key.publicKey, signer: (by?.key ?? key).privateKey, ca: false, serial: Buffer.from([++serial]), ...opts }) };
  };
  const root = issue(null, 'Example Root', { ca: true });
  const trustOf = async (signer: Party, chain: Party[], anchor: Party) => {
    const bundle = join(dir, `${serial}.pem`);
    writeFileSync(bundle, pem(anchor.cert));
    const file = buildCmsX(Buffer.from('hello'), signer.cert, signer.key.privateKey, chain.map((c) => c.cert), { attached: true });
    return (await validateCmsFile({ ...config, docsignTrustAnchorsPath: bundle }, file, null)).signatures[0]!.trust.trusted;
  };

  it.each<[string, Partial<CertOpts>]>([
    ['as makers of certificates write it', {}],
    ['it says it is no authority, and nothing about its key', { noKeyUsage: true }],
    ['it says nothing at all', { noKeyUsage: true, noBasicConstraints: true }],
    ['version 1, with no place to say anything', { version1: true }],
  ])('the holder of an ordinary certificate issues nothing: %s', async (_what, opts) => {
    const bob = issue(root, 'Bob Example', opts);
    expect(await trustOf(bob, [root], root)).toBe(true);
    expect(await trustOf(issue(bob, 'Alice Example'), [bob, root], root)).toBe(false);
  });

  it('an authority under the root issues, with or without a keyUsage extension', async () => {
    for (const opts of [{}, { noKeyUsage: true }]) {
      const office = issue(root, 'Office CA', { ca: true, ...opts });
      expect(await trustOf(issue(office, 'Alice Example'), [office, root], root)).toBe(true);
    }
  });

  it('an old version 1 root in the operator\'s bundle still issues', async () => {
    const old = issue(null, 'Old Root', { version1: true });
    expect(await trustOf(issue(old, 'Alice Example'), [old], old)).toBe(true);
  });
});

describe('a field laid over the page of a signed PDF', () => {
  const signed = signPdf(ordinary, pair.privateKey, [], 'I owe Bob 1 euro.');
  const range = /\/ByteRange \[0 (\d+) (\d+) (\d+)\]/.exec(signed.toString('latin1'))!;

  /** The PDF with an update that shows another text over the whole page, and `extra` as one more object. */
  function covered(extra?: string): Buffer {
    const text = signed.toString('latin1');
    const page = /3 0 obj\n([\s\S]*?)\nendobj/.exec(text)![1]!.replace('/Annots [5 0 R]', '/Annots [5 0 R 50 0 R]');
    const show = '1 1 1 rg 0 0 595 842 re f 0 0 0 rg BT /F1 14 Tf 72 760 Td (I owe Bob 1 000 000 euros.) Tj ET';
    const objects: [number, string][] = [
      [3, page],
      [50, '<< /Type /Annot /Subtype /Widget /F 4 /FT /Tx /T (x) /Rect [0 0 595 842] /P 3 0 R /AP << /N 51 0 R >> >>'],
      [51, `<< /Type /XObject /Subtype /Form /BBox [0 0 595 842] /Length ${show.length} >>\nstream\n${show}\nendstream`],
      ...(extra ? [[52, extra] as [number, string]] : []),
    ];
    return Buffer.concat([signed, Buffer.from(`\n${objects.map(([n, body]) => `${n} 0 obj\n${body}\nendobj\n`).join('')}%%EOF\n`, 'latin1')]);
  }

  it.each<[string, string | undefined]>([
    ['alone', undefined],
    ['with the ByteRange of the signature repeated', `<< /Type /Sig ${range[0]} >>`],
    ['with the same numbers written another way', `<< /Type /Sig /ByteRange [ 00 ${range.slice(1).map(Number).join(' ')} ] >>`],
    ['with the placeholder of an unsigned field', '<< /Type /Sig /ByteRange [0 0 0 0] >>'],
    ['with a placeholder written wide', '<< /Type /Sig /ByteRange [0 0000000000 0000000000 0000000000] >>'],
    ['with a placeholder that starts elsewhere', '<< /Type /Sig /ByteRange [1 00 0 0] >>'],
  ])('is content added after signing: %s', async (_what, extra) => {
    const { signatures } = await validatePdf(config, covered(extra));
    expect(signatures).toHaveLength(1);
    expect(signatures[0]!.reasons).toContain('CONTENT_ADDED_AFTER_SIGNING');
    expect(signatures[0]!.coverage).toMatchObject({ wholeFile: false, laterSignatures: 0, otherContentAdded: true });
  });

  it('a second signature is still an ordinary addition', async () => {
    const { signatures } = await validatePdf(config, appendSignature(signed, ordinary, pair.privateKey, []));
    expect(signatures).toHaveLength(2);
    expect(signatures[0]!.reasons).toContain('NOT_WHOLE_FILE');
    expect(signatures[0]!.reasons).not.toContain('CONTENT_ADDED_AFTER_SIGNING');
    expect(signatures[0]!.coverage).toMatchObject({ laterSignatures: 1, otherContentAdded: false });
  });
});
