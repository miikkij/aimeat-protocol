/**
 * @file test/unit/docsign-signer-record.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One signer record is chosen once: the digest of the document, the signed attributes,
 *   the certificate and the signature value are read from it and from the bytes the signature covers
 *   (security review portion 51, F-4cb41b29a6). A SignedData whose elements are not the ones RFC 5652
 *   names, in its order, is not read. A file with more than one signer is judged signer by signer, and
 *   a timestamp token has exactly one (RFC 3161 section 2.4.2).
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-signer-record.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { validateCmsFile, validatePdf } from '../../src/services/docsign/validate.js';
import { verifyCms, verifyTimestampToken } from '../../src/services/docsign/internal/cms-verify.js';
import { readCert } from '../../src/services/docsign/internal/x509-info.js';
import { der, putTogether, signerFields, takeApart, withKeyIdSigner, withMessageDigest, type CmsParts } from '../fixtures/docsign/cms-forms.js';
import { buildCmsX, signPdfAs, timestampToken } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest();
const signed = Buffer.from('Alice signed this text.\n');
const other = Buffer.from('Alice never saw this text.\n');
const alice = w.issue(w.root, 'Alice Example');
const bob = w.issue(w.root, 'Bob Example');
const tsa = w.tsa(w.root, 'Example TSA');
const byAlice = buildCmsX(signed, alice.cert, alice.key, [w.root.cert]);

describe('the signature and the document digest come from one signer record', () => {
  const p = takeApart(byAlice);
  const forged = withMessageDigest(p.signers[0]!, sha256(other));
  const forms: [string, Partial<CmsParts>][] = [
    ['two SETs of signer records', { tail: [der(0x31, forged), der(0x31, p.signers[0]!)] }],
    ['the same in the other order', { tail: [der(0x31, p.signers[0]!), der(0x31, forged)] }],
    ['a further element after the signer records', { tail: [der(0x31, forged), der(0xa1, p.signers[0]!)] }],
    ['two [0] elements in one record', { signers: [der(0x30, ...signerFields(forged).slice(0, 4), signerFields(p.signers[0]!)[3]!, ...signerFields(forged).slice(4))] }],
    ['the changed record alone', { signers: [forged] }],
  ];
  it.each(forms)('%s: another document is never reported as signed by Alice', async (_, form) => {
    const cms = putTogether({ ...p, ...form });
    const check = verifyCms(cms, other);
    expect(check.integrity && check.signatureValid).toBe(false);
    const report = await validateCmsFile(w.config(), cms, other).catch((e: { code?: string }) => e.code);
    expect(report === 'NOT_A_SIGNATURE' || (report as { verdict: string }).verdict === 'invalid').toBe(true);
  });

  it('a timestamp token in the same form proves no time', () => {
    const real = takeApart(timestampToken(signed, tsa.cert, tsa.key, [w.root.cert], new Date('2026-01-01T00:00:00Z')));
    const later = takeApart(timestampToken(other, tsa.cert, tsa.key, [w.root.cert], new Date('2020-01-01T00:00:00Z')));
    const content = parts0(later.head[2]!);
    const mixed = withMessageDigest(real.signers[0]!, sha256(content));
    const token = putTogether({ ...real, head: later.head, tail: [der(0x31, mixed), der(0x31, real.signers[0]!)] });
    expect(verifyTimestampToken(token, other).signatureValid).toBe(false);
  });
});

/** The TSTInfo bytes inside an EncapsulatedContentInfo. */
function parts0(encap: Buffer): Buffer {
  const at = encap.lastIndexOf(Buffer.from([0x30]), encap.indexOf(Buffer.from('020101', 'hex')));
  return encap.subarray(at);
}

describe('more than one signer', () => {
  const both = (second: Buffer) => {
    const a = takeApart(byAlice);
    const b = takeApart(second);
    return putTogether({ ...a, certificates: [...a.certificates, b.certificates[0]!], signers: [a.signers[0]!, b.signers[0]!] });
  };

  it('two people signed the same file: each has an entry of their own, and the file is valid', async () => {
    const r = await validateCmsFile(w.config(), both(buildCmsX(signed, bob.cert, bob.key, [w.root.cert])), signed);
    expect(r.signatures.map((s) => [s.signer?.name, s.verdict])).toEqual([['Alice Example', 'valid'], ['Bob Example', 'valid']]);
    expect(r.signatures.every((s) => s.reasons.includes('MULTIPLE_SIGNERS'))).toBe(true);
    expect(r.verdict).toBe('valid');
  });

  it('the second record is over another file: its entry is invalid, and so is the answer for the file', async () => {
    const r = await validateCmsFile(w.config(), both(buildCmsX(other, bob.cert, bob.key, [w.root.cert])), signed);
    expect(r.signatures.map((s) => s.verdict)).toEqual(['valid', 'invalid']);
    expect(r.signatures[1]!.reasons).toContain('DIGEST_MISMATCH');
    expect(r.verdict).toBe('invalid');
  });

  it('a timestamp token with two signer records does not verify', () => {
    const when = new Date(Date.now() - 60_000);
    const one = takeApart(timestampToken(signed, tsa.cert, tsa.key, [w.root.cert], when));
    expect(verifyTimestampToken(putTogether(one), signed).signatureValid).toBe(true);
    const two = putTogether({ ...one, signers: [one.signers[0]!, one.signers[0]!] });
    expect(verifyTimestampToken(two, signed).signatureValid).toBe(false);
  });
});

describe('uses that stay as they were', () => {
  it('a PDF, a detached file and one with its CRLs after the certificates are valid', async () => {
    const pdf = signPdfAs('ETSI.CAdES.detached', alice.cert, alice.key, [w.root.cert], 'Contract');
    expect((await validatePdf(w.config(), pdf)).verdict).toBe('valid');
    expect((await validateCmsFile(w.config(), byAlice, signed)).verdict).toBe('valid');
    const p = takeApart(byAlice);
    const withCrls = putTogether({ ...p, tail: [der(0xa1), der(0x31, ...p.signers)] });
    expect((await validateCmsFile(w.config(), withCrls, signed)).verdict).toBe('valid');
  });

  it('a signer named by the subject key identifier is found and verifies', async () => {
    const keyId = sha256(alice.cert).subarray(0, 20);
    const carol = w.issue(w.root, 'Carol Example', { extensions: [{ id: '2.5.29.14', critical: false, value: der(0x04, keyId) }] });
    expect(readCert(carol.cert).subjectKeyId).toBe(keyId.toString('hex'));
    const p = takeApart(buildCmsX(signed, carol.cert, carol.key, [w.root.cert]));
    const r = await validateCmsFile(w.config(), putTogether({ ...p, signers: [withKeyIdSigner(p.signers[0]!, keyId)] }), signed);
    expect(r.signatures[0]!.signer?.name).toBe('Carol Example');
    expect(r.verdict).toBe('valid');
  });
});
