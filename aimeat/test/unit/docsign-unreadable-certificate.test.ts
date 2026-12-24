/**
 * @file test/unit/docsign-unreadable-certificate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A certificate the node cannot read answers none of the trust questions, so whatever it
 *   signed is never called valid: a signature, a signature's timestamp and a document timestamp each
 *   say that the certificate could not be read. The certificates here state a validity date with month
 *   13, which leaves their key usable and everything else about them undecided. A keyUsage extension
 *   that cannot be read, or names no signing use, is not an absent one.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import type { KeyObject } from 'node:crypto';
import { validateCmsFile, validatePdf } from '../../src/services/docsign/validate.js';
import { buildCmsX, timestampToken } from '../fixtures/docsign/trust-fixtures.js';
import { putTogether, takeApart } from '../fixtures/docsign/cms-forms.js';
import { appendDocTimestamp, appendField } from '../fixtures/docsign/signed-updates.js';
import { plainPdf } from '../fixtures/docsign/pdf-sign.js';
import { useOwnAnchor } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const UTC_TIME = Buffer.from([0x17, 0x0d]);

/** The certificate with month 13 in its notAfter. */
function withBadDate(cert: Buffer): Buffer {
  const out = Buffer.from(cert);
  const notBefore = out.indexOf(UTC_TIME);
  out.write('13', out.indexOf(UTC_TIME, notBefore + 1) + 4, 'latin1');
  return out;
}
/** The CMS with `cert` as it is: the builders encode a certificate again, and its date with it. */
const carrying = (cms: Buffer, cert: Buffer): Buffer => putTogether({ ...takeApart(cms), certificates: [cert] });

const nobody = w.own('Erin Nobody');
const unreadable = withBadDate(nobody.cert);
const signedBy = (content: Buffer, key: KeyObject): Buffer => carrying(buildCmsX(content, unreadable, key, []), unreadable);
const stampedBy = (content: Buffer): Buffer => carrying(timestampToken(content, unreadable, nobody.key, [], new Date()), unreadable);

const alice = w.issue(w.root, 'Alice Example');

describe('a signer certificate that cannot be read', () => {
  it.each([['online', true], ['offline', false]])('leaves a signature file undecided (%s)', async (_, online) => {
    const r = await validateCmsFile(w.config(), signedBy(text, nobody.key), text, { online });
    expect(r.verdict).toBe('indeterminate');
    expect(r.signatures[0]!.reasons).toEqual(['SIGNER_CERT_UNREADABLE']);
    expect(r.signatures[0]).toMatchObject({ signer: null, certificate: null, level: 'unknown', trust: { trusted: false } });
    expect(r.signatures[0]!.integrity).toMatchObject({ contentIntact: true, signatureValid: true });
    expect(r.signatures[0]!.summary).toContain('could not be read');
  });

  it('leaves a signed PDF undecided', async () => {
    const pdf = appendField(plainPdf('Contract'), { subFilter: 'ETSI.CAdES.detached', contents: (s) => signedBy(s, nobody.key) });
    const r = await validatePdf(w.config(), pdf);
    expect([r.verdict, r.signatures[0]!.reasons]).toEqual(['indeterminate', ['SIGNER_CERT_UNREADABLE']]);
  });

  it('is not a reason to call a changed document undecided', async () => {
    const r = await validateCmsFile(w.config(), signedBy(text, nobody.key), Buffer.from('Another contract.\n'));
    expect(r.verdict).toBe('invalid');
  });
});

describe('a timestamp authority certificate that cannot be read', () => {
  it('leaves a document timestamp undecided', async () => {
    const pdf = appendField(plainPdf('Contract'), { type: 'DocTimeStamp', subFilter: 'ETSI.RFC3161', contents: stampedBy });
    const r = await validatePdf(w.config(), pdf);
    expect([r.verdict, r.signatures[0]!.reasons]).toEqual(['indeterminate', ['TIMESTAMP_CERT_UNREADABLE']]);
  });

  it('proves no time for a signature, and the report says why', async () => {
    const r = await validateCmsFile(w.config(), buildCmsX(text, alice.cert, alice.key, [w.root.cert], { timestamp: stampedBy }), text);
    expect(r.signatures[0]).toMatchObject({ verdict: 'valid', reasons: ['TIMESTAMP_CERT_UNREADABLE', 'TIMESTAMP_UNTRUSTED'], signedAt: { source: 'timestamp', timestampAuthority: null } });
  });
});

describe('a keyUsage extension that allows no signing', () => {
  const KEY_USAGE = Buffer.from('0603551d0f', 'hex');
  /** Alice's certificate names a use; the byte that holds the uses is the last of the extension. */
  const withUses = (change: (cert: Buffer, valueAt: number) => void): Buffer => {
    const p = w.issue(w.root, 'Carol Example');
    const cert = Buffer.from(p.cert);
    const at = cert.indexOf(KEY_USAGE);
    expect(at).toBeGreaterThan(0);
    change(cert, cert.indexOf(Buffer.from([0x03, 0x02]), at));
    return carrying(buildCmsX(text, cert, p.key, []), cert);
  };
  it('names no use this node knows: the certificate is not meant for signing', async () => {
    const r = await validateCmsFile(w.config(), withUses((cert, at) => { cert[at + 3] = 0; }), text);
    expect(r.signatures[0]!.reasons).toContain('KEY_USAGE');
  });
  it('cannot be read: what the certificate allows is undecided', async () => {
    const r = await validateCmsFile(w.config(), withUses((cert, at) => { cert[at] = 0x04; }), text);
    expect(r.signatures[0]!.reasons).toContain('CERT_LIMIT_NOT_READ');
    expect(r.signatures[0]!.reasons).not.toContain('KEY_USAGE');
  });
});

describe('certificates that can be read', () => {
  it('a signature with a document timestamp over it stays valid', async () => {
    const clock = w.tsa(w.root, 'Example Clock');
    const signed = appendField(plainPdf('Contract'), { subFilter: 'ETSI.CAdES.detached', contents: (s) => buildCmsX(s, alice.cert, alice.key, [w.root.cert]) });
    const r = await validatePdf(w.config(), appendDocTimestamp(signed, clock, [w.root], new Date()));
    expect(r.signatures.map((s) => s.verdict)).toEqual(['valid', 'valid']);
  });
});
