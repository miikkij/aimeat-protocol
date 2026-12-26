/**
 * @file test/unit/docsign-weak-digest.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description SHA-1 is named wherever a signature rests on it: in the signature algorithm and not
 *   only the content digest, in a timestamp's signature or imprint (F-9bc6f69cd7), and in the PDF
 *   signature type that signs a SHA-1 of the document (F-8b98b30b7a). Security review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-weak-digest.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { constants, createHash, sign, X509Certificate } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { verifySignature } from '../../src/services/docsign/internal/cms-verify.js';
import { validateCmsFile, validatePdf, type SignatureReport } from '../../src/services/docsign/validate.js';
import { plainPdf } from '../fixtures/docsign/pdf-sign.js';
import { appendDocTimestamp, appendField } from '../fixtures/docsign/signed-updates.js';
import { buildCmsX, timestampToken, type CmsOpts } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const HOUR = 3600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const text = Buffer.from('A contract.\n');
const long = { validity: { notBefore: ago(400 * 24), notAfter: new Date(Date.now() + 400 * 24 * HOUR) } };
const alice = w.issue(w.root, 'Alice Example');
const clock = w.tsa(w.root, 'Clock', long);
const file = async (who: Party, opts: CmsOpts): Promise<SignatureReport> =>
  (await validateCmsFile(w.config(), buildCmsX(text, who.cert, who.key, [w.root.cert], opts), text)).signatures[0]!;
const stamped = (hours: number, o: { sha1Imprint?: boolean; sha1Signature?: boolean }): CmsOpts =>
  ({ timestamp: (sig) => timestampToken(sig, clock.cert, clock.key, [w.root.cert], ago(hours), o) });
const codes = (s: SignatureReport): string[] => s.reasons;

describe('SHA-1 in the signature algorithm (F-9bc6f69cd7)', () => {
  it('a SHA-256 digest signed with sha1WithRSA is weak, and one signed with SHA-256 is not', async () => {
    const weak = await file(alice, { sha1Signature: true });
    expect([weak.verdict, codes(weak)]).toEqual(['indeterminate', ['WEAK_DIGEST']]);
    expect(weak.integrity).toMatchObject({ contentIntact: true, signatureValid: true, digestAlgorithm: 'sha256', algorithm: 'rsa-sha1' });
    expect((await file(alice, {})).verdict).toBe('valid');
  });

  it('RSA-PSS without parameters is SHA-1 by default, and the check says which hash it used', () => {
    const signature = sign('sha1', text, { key: alice.key, padding: constants.RSA_PKCS1_PSS_PADDING, saltLength: 20 });
    expect(verifySignature(new X509Certificate(alice.cert), '1.2.840.113549.1.1.10', null, '2.16.840.1.101.3.4.2.1', text, signature))
      .toMatchObject({ ok: true, digest: 'sha1' });
  });
});

describe('SHA-1 in a timestamp (F-9bc6f69cd7)', () => {
  const expired = { validity: { notBefore: ago(100 * 24), notAfter: ago(10 * 24) } };
  const bob = w.issue(w.root, 'Bob Example', expired);

  it.each([{ sha1Signature: true }, { sha1Imprint: true }])('%o: named, and the time is not proven', async (o) => {
    const now = await file(alice, stamped(1, o));
    expect([now.verdict, codes(now)]).toEqual(['valid', ['TIMESTAMP_WEAK_DIGEST']]);
    const later = await file(bob, stamped(15 * 24, o));
    expect(later.verdict).toBe('indeterminate');
    expect(codes(later)).toEqual(expect.arrayContaining(['CERT_EXPIRED_NO_PROOF', 'TIMESTAMP_WEAK_DIGEST']));
    expect((await file(bob, stamped(15 * 24, {}))).verdict).toBe('valid');
  });

  it('a document timestamp made with SHA-1 is not "valid", and proves nothing about the signature under it', async () => {
    const signed = appendField(plainPdf('Stamped'), { subFilter: 'ETSI.CAdES.detached', contents: (b) => buildCmsX(b, bob.cert, bob.key, [w.root.cert], { noSigningTime: true }) });
    const check = async (o: { sha1Imprint?: boolean }) => (await validatePdf(w.config(), appendDocTimestamp(signed, clock, [w.root], ago(15 * 24), o))).signatures;
    const [weakSignature, weakStamp] = await check({ sha1Imprint: true });
    expect([weakStamp!.kind, weakStamp!.verdict, codes(weakStamp!)]).toEqual(['document-timestamp', 'indeterminate', ['TIMESTAMP_WEAK_DIGEST']]);
    expect(weakSignature!.verdict).not.toBe('valid');
    expect((await check({})).map((s) => s.verdict)).toEqual(['valid', 'valid']);
  });
});

describe('a PDF signature of the type adbe.pkcs7.sha1 (F-8b98b30b7a)', () => {
  const of = (change: (sha1: Buffer) => Buffer) => appendField(plainPdf('Old type'), {
    subFilter: 'adbe.pkcs7.sha1',
    contents: (b) => buildCmsX(change(createHash('sha1').update(b).digest()), alice.cert, alice.key, [w.root.cert], { attached: true }),
  });

  it('is intact and weak, whatever digest the CMS states', async () => {
    const s = (await validatePdf(w.config(), of((h) => h))).signatures[0]!;
    expect([s.verdict, codes(s)]).toEqual(['indeterminate', ['WEAK_DIGEST']]);
    expect(s.integrity).toMatchObject({ contentIntact: true, signatureValid: true, digestAlgorithm: 'sha256' });
  });

  it('with another document\'s SHA-1 it is a changed document', async () => {
    const s = (await validatePdf(w.config(), of(() => Buffer.alloc(20, 7)))).signatures[0]!;
    expect(s.verdict).toBe('invalid');
    expect(codes(s)).toContain('DIGEST_MISMATCH');
  });
});
