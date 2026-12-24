/**
 * @file test/unit/docsign-test-authority.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A signature or a timestamp under a test authority of the EU reference wallet says so in
 *   one field, `test`, on each entry of the report, and such an authority proves no time. Security
 *   review portion 51 (coherence item C4).
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-test-authority.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it, vi } from 'vitest';
import type { Party } from '../fixtures/docsign/own-anchor.js';

/** The reference wallet's roots are public certificates whose keys nobody here has, so one made here stands for them. */
const test = vi.hoisted(() => ({ root: null as unknown as Party }));
vi.mock('../../src/data/eudi-test-roots.js', async () => {
  const { name, newRsa } = await import('../fixtures/docsign/pdf-sign.js');
  const { makeCertX } = await import('../fixtures/docsign/trust-fixtures.js');
  const k = newRsa();
  const n = name('Test Wallet CA', 'Example Test');
  const cert = makeCertX({ subject: n, issuer: n, publicKey: k.publicKey, signer: k.privateKey, ca: true, serial: Buffer.from([0x21]) });
  test.root = { cert, key: k.privateKey, cn: 'Test Wallet CA', name: n };
  return { EUDI_TEST_ROOTS_B64: [cert.toString('base64')] };
});

const { validateCmsFile, validatePdf } = await import('../../src/services/docsign/validate.js');
const { plainPdf } = await import('../fixtures/docsign/pdf-sign.js');
const { buildCmsX, timestampToken } = await import('../fixtures/docsign/trust-fixtures.js');
const { appendDocTimestamp, appendField } = await import('../fixtures/docsign/signed-updates.js');
const { useOwnAnchor } = await import('../fixtures/docsign/own-anchor.js');

const w = useOwnAnchor();
const config = w.config({ docsignEudiTestRoots: true });
const HOUR = 3600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const long = { validity: { notBefore: ago(400 * 24), notAfter: new Date(Date.now() + 400 * 24 * HOUR) } };
const text = Buffer.from('A contract.\n');

const alice = w.issue(w.root, 'Alice Example');
const tester = w.issue(test.root, 'Test Person');
const testClock = w.tsa(test.root, 'Test Clock', long);
const pdf = (who: Party, root: Party) => appendField(plainPdf('Test'), { subFilter: 'ETSI.CAdES.detached', contents: (b) => buildCmsX(b, who.cert, who.key, [root.cert]) });

describe('a report says which of its signatures are tests (C4)', () => {
  it('a signature under a test authority: test, valid as a test, and the same trust fields as before', async () => {
    const s = (await validatePdf(config, pdf(tester, test.root))).signatures[0]!;
    expect(s).toMatchObject({ test: true, verdict: 'valid', level: 'unknown', reasons: ['TEST_TRUST_ANCHOR'], trust: { trusted: true, source: 'eudi-test-anchor' } });
  });

  it('a signature under a real anchor, a CMS file, and a field that cannot be read: not a test', async () => {
    expect((await validatePdf(config, pdf(alice, w.root))).signatures[0]).toMatchObject({ test: false, verdict: 'valid', trust: { source: 'operator-anchor' } });
    const cms = buildCmsX(text, alice.cert, alice.key, [w.root.cert]);
    expect((await validateCmsFile(config, cms, text)).signatures[0]!.test).toBe(false);
    const broken = Buffer.concat([plainPdf('Broken'), Buffer.from('\n90 0 obj\n<< /Type /Sig /SubFilter /ETSI.CAdES.detached /ByteRange [0 10 99999999 10] /Contents <00> >>\nendobj\n')]);
    expect((await validatePdf(config, broken)).signatures[0]).toMatchObject({ test: false, verdict: 'invalid' });
  });

  it('a document timestamp by a test authority: a test, with the source that says so', async () => {
    const [, stamp] = (await validatePdf(config, appendDocTimestamp(pdf(alice, w.root), testClock, [test.root], ago(1)))).signatures;
    expect(stamp).toMatchObject({ kind: 'document-timestamp', test: true, verdict: 'valid', level: 'unknown', reasons: ['TEST_TRUST_ANCHOR'], trust: { source: 'eudi-test-anchor' } });
    expect(stamp!.summary).toMatch(/valid as a test/);
  });
});

describe('a test authority proves no time (C4)', () => {
  const bob = w.issue(w.root, 'Bob Example', { validity: { notBefore: ago(100 * 24), notAfter: ago(10 * 24) } });
  const expired = (timestamp?: (sig: Buffer) => Buffer) => appendField(plainPdf('Expired'), {
    subFilter: 'ETSI.CAdES.detached', contents: (b) => buildCmsX(b, bob.cert, bob.key, [w.root.cert], { noSigningTime: true, timestamp }),
  });

  it('its timestamp on a signature with an expired certificate', async () => {
    const s = (await validatePdf(config, expired((sig) => timestampToken(sig, testClock.cert, testClock.key, [test.root.cert], ago(15 * 24))))).signatures[0]!;
    expect(s.verdict).toBe('indeterminate');
    expect(s.reasons).toEqual(expect.arrayContaining(['CERT_EXPIRED_NO_PROOF', 'TIMESTAMP_UNTRUSTED']));
    expect(s.test).toBe(false);
  });

  it('its document timestamp over that signature', async () => {
    const s = (await validatePdf(config, appendDocTimestamp(expired(), testClock, [test.root], ago(15 * 24)))).signatures[0]!;
    expect(s.verdict).not.toBe('valid');
    expect(s.signedAt.source).not.toBe('timestamp');
  });
});
