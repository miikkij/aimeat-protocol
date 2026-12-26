/**
 * @file test/unit/docsign-long-identifier.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Signature data with one object identifier far longer than a real one is answered at once.
 *   The decoder makes an object for nearly each byte of one, so such a file took seconds and then all
 *   memory of the process. Tried where the bytes of a stranger reach the decoder: a signature file, the
 *   signature in a PDF, a value in a certificate, and a revocation answer the signature carries; and in
 *   structures whose parts do not fit into each other, which the decoder reads on anyway. Real files, attached documents of any content included, are read as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-long-identifier.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createHash } from 'node:crypto';
import * as asn1js from 'asn1js';
import { AsnConvert, OctetString } from '@peculiar/asn1-schema';
import { Certificate, Extension, Extensions } from '@peculiar/asn1-x509';
import { describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { validateCmsFile, validatePdf } from '../../src/services/docsign/validate.js';
import { readCert } from '../../src/services/docsign/internal/x509-info.js';
import { checkRevocation } from '../../src/services/docsign/internal/revocation.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';
import { name, newRsa, unsignedPdf } from '../fixtures/docsign/pdf-sign.js';
import { buildCmsX, makeCertX } from '../fixtures/docsign/trust-fixtures.js';

const config = { docsignOnlineChecks: false, docsignTrustAnchorsPath: '', docsignMaxFetches: 0 } as unknown as AimeatConfig;
const el = (tag: number, ...content: Buffer[]): Buffer => {
  const body = Buffer.concat(content);
  const n = body.length;
  return Buffer.concat([Buffer.from([tag, 0x84, n >>> 24, (n >>> 16) & 255, (n >>> 8) & 255, n & 255]), body]);
};
/** Small enough to end on the old code, and far past what the limit on CPU time allows there. */
const LONG = el(0x06, Buffer.alloc(1024 * 1024, 0x01));
const SIGNED_DATA = Buffer.from('06092a864886f70d010702', 'hex');
const hostile: [string, Buffer][] = [
  ['as an element', el(0x30, SIGNED_DATA, LONG)],
  ['inside a string', el(0x30, SIGNED_DATA, el(0xa0, el(0x30, el(0x04, LONG))))],
  ['inside a bit string', el(0x30, SIGNED_DATA, el(0x03, Buffer.from([0]), LONG))],
  ['under an open length', Buffer.concat([Buffer.from([0x30, 0x80]), SIGNED_DATA, LONG, Buffer.from([0, 0])])],
  ['longer than the element around it', Buffer.concat([Buffer.from([0x30, SIGNED_DATA.length + 6]), SIGNED_DATA, LONG])],
  ['behind an end mark that has a length', el(0x30, SIGNED_DATA, el(0x00, LONG))],
  ['after many empty elements of open length', el(0x30, SIGNED_DATA, ...Array.from({ length: 215 }, () => Buffer.from([0x30, 0x80, 0, 0])), el(0x30, LONG))],
  ['many of an ordinary size', el(0x30, SIGNED_DATA, ...Array.from({ length: 7_000 }, () => el(0x06, Buffer.alloc(150, 0x01))))],
];
const MOST_CPU_MS = 600;

const ca = newRsa();
const caName = name('Example Root', 'Example');
const root = makeCertX({ subject: caName, issuer: caName, publicKey: ca.publicKey, signer: ca.privateKey, ca: true, serial: Buffer.from([1]) });
const pair = newRsa();
const alice = makeCertX({ subject: name('Alice Example', 'Example'), issuer: caName, publicKey: pair.publicKey, signer: ca.privateKey, ca: false, serial: Buffer.from([2]) });

/** What `run` answered or refused with, and the CPU time it took. */
async function answered<T>(run: () => Promise<T>): Promise<{ value?: T; code?: string; cpu: number }> {
  const out: { value?: T; code?: string; cpu: number } = { cpu: 0 };
  out.cpu = await cpuMsAsync(async () => {
    try { out.value = await run(); } catch (err) { out.code = (err as { code?: string }).code ?? String(err); }
  });
  return out;
}

describe('an object identifier far longer than a real one', () => {
  it.each(hostile)('in a signature file, %s', async (_where, file) => {
    const r = await answered(() => validateCmsFile(config, file, null));
    expect(['NOT_A_SIGNATURE', 'TOO_COMPLEX']).toContain(r.code);
    expect(r.cpu).toBeLessThan(MOST_CPU_MS);
  });

  it('in the signature of a PDF', async () => {
    const cms = hostile[0]![1];
    const { pdf, contentsAt } = unsignedPdf(cms.length, 'Contract');
    pdf.write(cms.toString('hex'), contentsAt + 1, 'latin1');
    const ranges = `/ByteRange [0 ${[contentsAt, contentsAt + cms.length * 2 + 2, pdf.length - contentsAt - cms.length * 2 - 2].map((n) => String(n).padStart(10, '0')).join(' ')}]`;
    pdf.write(ranges, pdf.indexOf('/ByteRange ['), 'latin1');
    // What reading a PDF of this size costs without the signature data is not the question here.
    const plain = Buffer.from(pdf);
    plain.write('00', contentsAt + 1, 'latin1');
    const without = await answered(() => validatePdf(config, plain));
    const r = await answered(() => validatePdf(config, pdf));
    expect(r.value?.verdict ?? r.code).not.toBe('valid');
    expect(r.cpu - without.cpu).toBeLessThan(MOST_CPU_MS);
  });

  // A registered identifier in an address has a tag of its own; 9f 08 is the same tag in its long form.
  const inAddress = (tag: Buffer) => el(0x30, el(0x30, Buffer.from('06082b06010505073001', 'hex'), Buffer.concat([tag, LONG.subarray(1)])));
  it.each<[string, string, Buffer]>([
    ['a statement', '1.3.6.1.5.5.7.1.3', el(0x30, el(0x30, LONG))],
    ['an address', '1.3.6.1.5.5.7.1.1', inAddress(Buffer.from([0x88]))],
    ['an address, its tag in the long form', '1.3.6.1.5.5.7.1.1', inAddress(Buffer.from([0x9f, 0x08]))],
  ])('in an extension of a certificate, as %s', async (_what, extnID, value) => {
    const cert = AsnConvert.parse(alice, Certificate);
    cert.tbsCertificate.extensions = new Extensions([...(cert.tbsCertificate.extensions ?? []),
      new Extension({ extnID, extnValue: new OctetString(value) })]);
    const der = Buffer.from(AsnConvert.serialize(cert));
    const r = await answered(async () => readCert(der));
    expect(r.value?.subject.commonName).toBe('Alice Example');
    expect(r.value?.qc.compliance).toBe(false);
    expect(r.value?.ocspUrls).toEqual([]);
    expect(r.cpu).toBeLessThan(MOST_CPU_MS);
  });

  it('in a revocation answer the signature carries', async () => {
    const r = await answered(() => checkRevocation(readCert(alice), readCert(root), { embeddedOcsp: [el(0x30, LONG)], online: false }));
    expect(r.value?.status).not.toBe('good');
    expect(r.code).toBeUndefined();
    expect(r.cpu).toBeLessThan(MOST_CPU_MS);
  });
});

describe('a certificate of another kind beside the signer', () => {
  it('an attribute certificate with a long registered identifier in its holder', async () => {
    const issuer = Buffer.from(AsnConvert.serialize(caName));
    const algorithm = Buffer.from('300d06092a864886f70d01010b0500', 'hex');
    const one = Buffer.from([0x02, 0x01, 0x01]);
    const at = Buffer.concat([Buffer.from([0x18, 0x0f]), Buffer.from('20270101000000Z')]);
    const info = el(0x30, one, el(0x30, el(0xa1, Buffer.concat([Buffer.from([0x88]), LONG.subarray(1)]))), el(0xa0, el(0x30, el(0xa4, issuer))),
      algorithm, one, el(0x30, at, at), el(0x30, el(0x30, Buffer.from('0603550448', 'hex'), el(0x31, one))));
    const other = el(0xa2, info, algorithm, el(0x03, Buffer.alloc(33)));
    // A signature whose set of certificates is alice's, the root's and this one.
    const whole = asn1js.fromBER(buildCmsX(Buffer.from('hello'), alice, pair.privateKey, [root], { attached: true })).result as asn1js.Sequence;
    const [contentType, body] = whole.valueBlock.value as asn1js.Constructed[];
    const parts: Buffer[] = (body!.valueBlock.value[0] as asn1js.Sequence).valueBlock.value.map((b) => Buffer.from(b.toBER()));
    const certificates = parts.findIndex((b) => b[0] === 0xa0);
    parts[certificates] = el(0xa0, alice, root, other);
    const file = el(0x30, Buffer.from(contentType!.toBER()), el(0xa0, el(0x30, ...parts)));
    const r = await answered(() => validateCmsFile(config, file, null));
    expect(r.value?.signatures[0]!.integrity).toMatchObject({ contentIntact: true, signatureValid: true });
    expect(r.cpu).toBeLessThan(MOST_CPU_MS);
  });
});

describe('real signature files are read as before', () => {
  const signed = (content: Buffer) => buildCmsX(content, alice, pair.privateKey, [root], { attached: true });
  const read = async (file: Buffer) => (await validateCmsFile(config, file, null)).signatures[0]!.integrity;

  it('an attached document may hold any bytes', async () => {
    const bytes = (seed: number, size: number) => Buffer.concat(Array.from({ length: size / 32 }, (_, i) => createHash('sha256').update(`${seed}.${i}`).digest()));
    const documents = [
      Buffer.from('0 is the first character of this text.\n'.repeat(4_000)),
      Buffer.from('%PDF-1.7\n'.padEnd(200_000, 'x')),
      Buffer.from('<?xml version="1.0"?><a/>'.padEnd(100_000, ' ')),
      ...Array.from({ length: 60 }, (_, seed) => bytes(seed, 65_536)),
    ];
    for (const d of documents) expect(await read(signed(d))).toMatchObject({ contentIntact: true, signatureValid: true });
  });

  it.each<[string, Buffer]>([
    ['a long list of certificates', el(0x30, ...Array.from({ length: 2_000 }, () => alice))],
    ['a record with a value of its own type', el(0x30, el(0x88, Buffer.alloc(1024, 7)))],
    ['a very long identifier', LONG],
  ])('an attached document of elements: %s', async (_what, document) => {
    const file = signed(document);
    const r = await answered(() => read(file));
    expect(r.value).toMatchObject({ contentIntact: true, signatureValid: true });
    expect(r.cpu).toBeLessThan(MOST_CPU_MS);
  });
});
