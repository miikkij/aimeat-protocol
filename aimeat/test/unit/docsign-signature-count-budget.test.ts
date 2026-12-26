/**
 * @file test/unit/docsign-signature-count-budget.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A document with as many signatures as docsign.max_signatures allows gets its answer,
 *   whatever kind of key signed it (F-da814b2482): each signature with a timestamp, and every
 *   revocation answer signed by a responder the authority named for it. The budget follows the
 *   setting. That a document past it is refused is docsign-certificate-work.test.ts's. Security
 *   review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-signature-count-budget.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createPublicKey, generateKeyPairSync } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { extractPdfSignatures } from '../../src/services/docsign/internal/pdf-extract.js';
import { validateCmsFile, validatePdf } from '../../src/services/docsign/validate.js';
import { OID, readCert, verifyCost } from '../../src/services/docsign/internal/x509-info.js';
import { putTogether, takeApart } from '../fixtures/docsign/cms-forms.js';
import { plainPdf } from '../fixtures/docsign/pdf-sign.js';
import { appendField } from '../fixtures/docsign/signed-updates.js';
import { buildCmsX, timestampToken } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const EKU_OCSP = [OID.ekuOcspSigning];

/** An authority under `above` that answers through a responder of its own, and a timestamp service. */
function office(above: Party, cn: string, curve: string) {
  const ca = w.authority(above, cn, { curve });
  const helper = w.issue(ca, `${cn} Responder`, { curve, eku: EKU_OCSP, answers: false });
  const answers = (who: Party): Party => { w.ocsp(who, ca, { responder: { cert: helper.cert, key: helper.key } }); return who; };
  return { ca, answers, clock: answers(w.tsa(ca, `${cn} Clock`, { curve })) };
}

/** A PDF with `count` signatures, each by a person of their own at the office `at(i)` gives. */
function signedBy(count: number, curve: string, at: (i: number) => ReturnType<typeof office>, top: Party): Buffer {
  let pdf = plainPdf('Minutes of the meeting');
  for (let i = 0; i < count; i++) {
    const { ca, answers, clock } = at(i);
    const p = answers(w.issue(ca, `${ca.cn} Shareholder ${i}`, { curve }));
    pdf = appendField(pdf, { object: 200 + i, subFilter: 'ETSI.CAdES.detached', contents: (s) => buildCmsX(s, p.cert, p.key, [ca.cert, top.cert], {
      timestamp: (v) => timestampToken(v, clock.cert, clock.key, [ca.cert, top.cert], new Date()),
    }) });
  }
  return pdf;
}

describe('as many signatures as the setting allows', () => {
  it.each(['prime256v1', 'secp384r1', 'secp521r1'])('fifty signatures with %s keys, each with a timestamp: all valid', async (curve) => {
    const top = w.own(`Top ${curve}`, { ca: true, curve });
    const shared = office(top, `Office ${curve}`, curve);
    const pdf = signedBy(50, curve, () => shared, top);
    const r = await validatePdf(w.config({ docsignTrustAnchorsPath: w.bundle(top) }), pdf);
    expect(r.signatures.map((s) => s.verdict)).toEqual(Array(50).fill('valid'));
  }, 240_000);

  it('fifty signatures where every signer has an authority, a responder and a timestamp service of their own', async () => {
    const curve = 'secp521r1';
    const top = w.own('Top of all', { ca: true, curve });
    const pdf = signedBy(50, curve, (i) => office(top, `Office ${i}`, curve), top);
    const r = await validatePdf(w.config({ docsignTrustAnchorsPath: w.bundle(top), docsignMaxFetches: 0 }), pdf);
    expect(r.signatures.map((s) => s.verdict)).toEqual(Array(50).fill('valid'));
  }, 240_000);

  it('a raised setting: a hundred and twenty signatures get their answer', async () => {
    const curve = 'secp384r1';
    const top = w.own('Top of many', { ca: true, curve });
    const shared = office(top, 'Large Office', curve);
    const pdf = signedBy(120, curve, () => shared, top);
    const r = await validatePdf(w.config({ docsignTrustAnchorsPath: w.bundle(top), docsignMaxSignatures: 150, docsignMaxFetches: 0 }), pdf);
    expect(r.signatures.map((s) => s.verdict)).toEqual(Array(120).fill('valid'));
  }, 300_000);

  it('fifty signatures with room for a revocation list in each: all are read', () => {
    let pdf = plainPdf('Minutes of the meeting');
    for (let i = 0; i < 50; i++) pdf = appendField(pdf, { object: 200 + i, slot: 64 * 1024, subFilter: 'ETSI.CAdES.detached', contents: () => Buffer.from([0x30, 0x03, 0x02, 0x01, i]) });
    const fields = extractPdfSignatures(pdf);
    expect(fields).toHaveLength(50);
    expect(fields.map((f) => f.appended?.otherChanges ?? false)).toEqual(Array(50).fill(false));
  }, 60_000);

  it('a signature file with fifty signers', async () => {
    const curve = 'secp521r1';
    const text = Buffer.from('A contract.\n');
    const top = w.own('Top of a file', { ca: true, curve });
    const { ca, answers, clock } = office(top, 'File Office', curve);
    const people = Array.from({ length: 50 }, (_, i) => answers(w.issue(ca, `File Signer ${i}`, { curve })));
    const each = people.map((p) => takeApart(buildCmsX(text, p.cert, p.key, [ca.cert], {
      timestamp: (v) => timestampToken(v, clock.cert, clock.key, [ca.cert, top.cert], new Date()),
    })));
    const cms = putTogether({ ...each[0]!, certificates: [ca.cert, top.cert, ...people.map((p) => p.cert)], signers: each.map((e) => e.signers[0]!) });
    const r = await validateCmsFile(w.config({ docsignTrustAnchorsPath: w.bundle(top) }), cms, text);
    expect(r.signatures.map((s) => s.verdict)).toEqual(Array(50).fill('valid'));
  }, 240_000);
});

describe('what a verification is charged', () => {
  const cost = (key: ReturnType<typeof generateKeyPairSync>['publicKey']): number => verifyCost(key);
  it('follows the measured order of the keys', () => {
    const ec = (namedCurve: string): number => cost(generateKeyPairSync('ec', { namedCurve }).publicKey);
    const [p256, p384, p521, binary] = ['prime256v1', 'secp384r1', 'secp521r1', 'sect571r1'].map(ec) as [number, number, number, number];
    expect(p256).toBeLessThan(p384);
    expect(p384).toBeLessThan(p521);
    expect(p521).toBeLessThan(binary);
    const rsa = readCert(w.root.cert).x509.publicKey;
    expect(cost(rsa)).toBeLessThan(p384);
    const long = createPublicKey({ key: { ...rsa.export({ format: 'jwk' }), e: Buffer.alloc(200, 0xff).toString('base64url') }, format: 'jwk' });
    expect(cost(long)).toBeGreaterThan(cost(rsa));
  });
});
