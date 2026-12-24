/**
 * @file test/unit/docsign-chain-rules.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What each certificate between the signer and the trust anchor must say (RFC 5280
 *   section 6.1): an issuer is a certification authority that may sign certificates and stands within
 *   the path length of the ones above it (F-376050b7b4), a critical limit the node cannot read leaves
 *   the answer open (F-b0da9f35dd), and an authority was in force and not revoked when the signature
 *   was made, as was the authority of a timestamp (F-6ff1293737). The anchor itself is trusted by the
 *   operator's bundle or the EU list, so nothing is asked of it. Security review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-chain-rules.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { validateCmsFile, validatePdf, type SignatureReport } from '../../src/services/docsign/validate.js';
import { der } from '../fixtures/docsign/cms-forms.js';
import { buildCmsX, docTimestampPdf, EKU_TIMESTAMPING, timestampToken, type CmsOpts } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';
import type { AimeatConfig } from '../../src/config.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');

/** The report of a file `who` signed, with `chain` carried beside the signer's certificate. */
async function signedBy(who: Party, chain: Party[], opts: CmsOpts = {}, config: AimeatConfig = w.config()): Promise<SignatureReport> {
  const cms = buildCmsX(text, who.cert, who.key, chain.map((c) => c.cert), opts);
  return (await validateCmsFile(config, cms, text)).signatures[0]!;
}

describe('an issuer is a certification authority (F-376050b7b4)', () => {
  it.each([
    ['basicConstraints says cA false', { noKeyUsage: true }],
    ['no basicConstraints and no keyUsage', { noKeyUsage: true, noBasicConstraints: true }],
    ['version 1, no extensions at all', { version1: true }],
  ])('a person\'s own certificate issues nothing: %s', async (_, opts) => {
    const bob = w.issue(w.root, 'Bob Example', { answers: false, ...opts });
    const made = w.issue(bob, 'Alice Example');
    const s = await signedBy(made, [bob, w.root]);
    expect(s.trust).toMatchObject({ trusted: false, source: null });
    expect(s.verdict).toBe('indeterminate');
  });

  it('an authority with path length 0 has no authority below it', async () => {
    const top = w.authority(w.root, 'Limited CA', { pathLen: 0 });
    const below = w.authority(top, 'Extra CA');
    expect((await signedBy(w.issue(below, 'Carol Example'), [below, top, w.root])).trust.trusted).toBe(false);
    expect((await signedBy(w.issue(top, 'Dave Example'), [top, w.root])).verdict).toBe('valid');
  });

  it('a chain through an authority stays valid, with or without a keyUsage extension', async () => {
    const ca = w.authority(w.root, 'Office CA');
    expect((await signedBy(w.issue(ca, 'Alice Example'), [ca, w.root])).verdict).toBe('valid');
    const plain = w.authority(w.root, 'Plain CA', { noKeyUsage: true });
    expect((await signedBy(w.issue(plain, 'Alice Two'), [plain, w.root])).verdict).toBe('valid');
  });

  it('a version 1 root the operator put in the bundle still issues', async () => {
    const old = w.own('Old Root', { version1: true });
    const s = await signedBy(w.issue(old, 'Erin Example'), [old], {}, w.config({ docsignTrustAnchorsPath: w.bundle(old) }));
    expect(s.trust).toMatchObject({ trusted: true, source: 'operator-anchor' });
    expect(s.verdict).toBe('valid');
  });
});

describe('a critical extension the node cannot read (F-b0da9f35dd)', () => {
  const NAME_CONSTRAINTS = '2.5.29.30';
  const onlyExampleCom = der(0x30, der(0xa0, der(0x30, der(0x82, Buffer.from('example.com')))));

  it('on an authority of the chain: the answer stays open, and says why', async () => {
    const ca = w.authority(w.root, 'Limited Names CA', { extensions: [{ id: NAME_CONSTRAINTS, critical: true, value: onlyExampleCom }] });
    const s = await signedBy(w.issue(ca, 'Alice Example'), [ca, w.root]);
    expect(s.reasons).toContain('CERT_LIMIT_NOT_READ');
    expect(s.verdict).toBe('indeterminate');
  });

  it('on the signer: unknown, or known and malformed', async () => {
    const unknown = w.issue(w.root, 'Bob Example', { extensions: [{ id: '1.3.6.1.4.1.99999.7', critical: true, value: der(0x05) }] });
    expect((await signedBy(unknown, [w.root])).reasons).toContain('CERT_LIMIT_NOT_READ');
    const malformed = w.issue(w.root, 'Carol Example', { extensions: [{ id: '2.5.29.32', critical: true, value: Buffer.from('0201', 'hex') }] });
    expect((await signedBy(malformed, [w.root])).reasons).toContain('CERT_LIMIT_NOT_READ');
  });

  it('not critical, or one that states only names: valid as before', async () => {
    const note = w.issue(w.root, 'Dave Example', { extensions: [{ id: '1.3.6.1.4.1.99999.7', critical: false, value: der(0x05) }] });
    expect((await signedBy(note, [w.root])).verdict).toBe('valid');
    const names = w.issue(w.root, 'Erin Example', { extensions: [{ id: '2.5.29.17', critical: true, value: der(0x30, der(0x81, Buffer.from('erin@example.com'))) }] });
    expect((await signedBy(names, [w.root])).verdict).toBe('valid');
  });

  it('a limit on the anchor itself is the trust list\'s or the operator\'s matter', async () => {
    const root = w.own('Limited Root', { ca: true, extensions: [{ id: NAME_CONSTRAINTS, critical: true, value: onlyExampleCom }] });
    const s = await signedBy(w.issue(root, 'Alice Example'), [root], {}, w.config({ docsignTrustAnchorsPath: w.bundle(root) }));
    expect(s.verdict).toBe('valid');
  });
});

const HOUR = 3600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);

describe('the authorities of the chain were in force and not revoked (F-6ff1293737)', () => {
  it('an authority that was revoked before the signing: not valid', async () => {
    const ca = w.authority(w.root, 'Revoked CA');
    w.ocsp(ca, w.root, { revokedAt: ago(5) });
    const s = await signedBy(w.issue(ca, 'Alice Example'), [ca, w.root]);
    expect(s.reasons).toContain('ISSUER_REVOKED');
    expect(s.verdict).toBe('indeterminate');
  });

  it('an authority whose certificate has expired: not valid', async () => {
    const ca = w.authority(w.root, 'Expired CA', { validity: { notBefore: ago(400 * 24), notAfter: ago(30 * 24) } });
    const s = await signedBy(w.issue(ca, 'Bob Example'), [ca, w.root]);
    expect(s.reasons).toContain('ISSUER_NOT_IN_FORCE');
    expect(s.verdict).toBe('indeterminate');
  });

  it('an authority whose revocation cannot be asked: the answer says it is not known', async () => {
    const ca = w.authority(w.root, 'Silent CA', { answers: false });
    const s = await signedBy(w.issue(ca, 'Carol Example'), [ca, w.root]);
    expect(s.revocation.status).toBe('good');
    expect(s.reasons).toContain('ISSUER_REVOCATION_UNKNOWN');
    expect(s.verdict).toBe('indeterminate');
  });

  it('an authority revoked after the time a timestamp proves: the signature stays valid', async () => {
    const ca = w.authority(w.root, 'Later Revoked CA');
    w.ocsp(ca, w.root, { revokedAt: ago(1) });
    const clock = w.tsa(w.root, 'Clock One');
    const s = await signedBy(w.issue(ca, 'Dave Example'), [ca, w.root], { timestamp: (sig) => timestampToken(sig, clock.cert, clock.key, [w.root.cert], ago(3)) });
    expect(s.verdict).toBe('valid');
  });

  /** A signer revoked an hour ago, with a timestamp by `clock` from three hours ago. */
  async function stampedBy(clock: Party, chain: Party[]): Promise<SignatureReport> {
    const erin = w.issue(w.root, 'Erin Example');
    w.ocsp(erin, w.root, { revokedAt: ago(1) });
    return signedBy(erin, [w.root], { timestamp: (sig) => timestampToken(sig, clock.cert, clock.key, chain.map((c) => c.cert), ago(3)) });
  }

  it('a timestamp authority that is not revoked proves the time', async () => {
    const s = await stampedBy(w.tsa(w.root, 'Clock Two'), [w.root]);
    expect(s.reasons).toEqual(['REVOKED_AFTER_SIGNING']);
    expect(s.verdict).toBe('valid');
  });

  it('a revoked timestamp authority does not, whenever it was revoked', async () => {
    const clock = w.tsa(w.root, 'Clock Three');
    for (const revokedAt of [ago(10), ago(2)]) {
      w.ocsp(clock, w.root, { revokedAt });
      const s = await stampedBy(clock, [w.root]);
      expect(s.reasons).toContain('TIMESTAMP_AUTHORITY_REVOKED');
      expect(s.reasons).not.toContain('REVOKED_AFTER_SIGNING');
      expect(s.verdict).not.toBe('valid');
    }
  });

  it('one revoked because its key was replaced or taken out of use proves the times before that', async () => {
    const clock = w.tsa(w.root, 'Clock Four');
    w.ocsp(clock, w.root, { revokedAt: ago(2), reason: 4 });
    expect((await stampedBy(clock, [w.root])).verdict).toBe('valid');
    w.ocsp(clock, w.root, { revokedAt: ago(4), reason: 4 });
    expect((await stampedBy(clock, [w.root])).verdict).not.toBe('valid');
  });

  it('a revocation list says the reason as well', async () => {
    const clock = w.crlSigner(w.root, 'Clock Eight', { eku: [EKU_TIMESTAMPING] });
    w.crlOf(clock, w.root, [{ cert: clock.cert, at: ago(2), reason: 4 }]);
    expect((await stampedBy(clock, [w.root])).verdict).toBe('valid');
    const other = w.crlSigner(w.root, 'Clock Nine', { eku: [EKU_TIMESTAMPING] });
    w.crlOf(other, w.root, [{ cert: other.cert, at: ago(2), reason: 1 }]);
    expect((await stampedBy(other, [w.root])).reasons).toContain('TIMESTAMP_AUTHORITY_REVOKED');
  });

  it('a revoked authority above the timestamp authority: the time is not proven', async () => {
    const ca = w.authority(w.root, 'Clock CA');
    w.ocsp(ca, w.root, { revokedAt: ago(10) });
    expect((await stampedBy(w.tsa(ca, 'Clock Five'), [ca, w.root])).reasons).toContain('TIMESTAMP_AUTHORITY_REVOKED');
  });

  it('a timestamp whose authority cannot be asked is a stated time: a certificate still in force is judged as before', async () => {
    const clock = w.tsa(w.root, 'Clock Six', { answers: false });
    expect((await stampedBy(clock, [w.root])).reasons).toContain('TIMESTAMP_REVOCATION_UNKNOWN');
    const s = await signedBy(w.issue(w.root, 'Frank Example'), [w.root], { timestamp: (sig) => timestampToken(sig, clock.cert, clock.key, [w.root.cert], ago(3)) });
    expect(s.verdict).toBe('valid');
  });

  it('a document timestamp reports its authority\'s revocation', async () => {
    const clock = w.tsa(w.root, 'Clock Seven');
    const pdf = docTimestampPdf(clock.cert, clock.key, [w.root.cert], 'Stamped', ago(3));
    const good = (await validatePdf(w.config(), pdf)).signatures[0]!;
    expect([good.verdict, good.revocation.status]).toEqual(['valid', 'good']);
    w.ocsp(clock, w.root, { revokedAt: ago(2) });
    const revoked = (await validatePdf(w.config(), pdf)).signatures[0]!;
    expect([revoked.verdict, revoked.revocation.status]).toEqual(['indeterminate', 'revoked']);
    expect(revoked.reasons).toContain('TIMESTAMP_AUTHORITY_REVOKED');
  });
});
