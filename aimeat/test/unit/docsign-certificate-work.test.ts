/**
 * @file test/unit/docsign-certificate-work.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a signature check may cost for the certificates, the signer records and the
 *   revocation answers a file carries, whose number the file decides (F-da814b2482). A document past
 *   the budget is refused as TOO_COMPLEX with no verdict, other requests run while a large one is
 *   checked, and a document with far more of each than a real one carries still gets its answer.
 *   Security review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-certificate-work.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { validateCmsFile, validatePdf, ValidationInputError, type ValidationReport } from '../../src/services/docsign/validate.js';
import { der, putTogether, signerFields, takeApart } from '../fixtures/docsign/cms-forms.js';
import { appendSignature, signPdf } from '../fixtures/docsign/pdf-sign.js';
import { buildCmsX, ocspResponse, signPdfAs, timestampToken } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');

/** `count` certificates that differ from `cert` in their serial number, so each has to be read by itself. */
function copies(cert: Buffer, serial: Buffer, count: number): Buffer[] {
  const at = cert.indexOf(serial);
  return Array.from({ length: count }, (_, i) => {
    const c = Buffer.from(cert);
    c.writeUInt16BE(i, at + 1);
    return c;
  });
}

const refusal = async (p: Promise<ValidationReport>): Promise<unknown> => p.then((r) => r.verdict, (e: unknown) => (e instanceof ValidationInputError ? e.code : e));

describe('the work one document may cost (F-da814b2482)', () => {
  const serial = Buffer.from([0x21, 0, 0, 0x33]);
  const alice = w.issue(w.root, 'Alice Example');
  const noise = w.own('Example Authority', { ca: true, serial });
  const withCertificates = (count: number, signer: Party = alice): Buffer => {
    const p = takeApart(buildCmsX(text, signer.cert, signer.key, [w.root.cert]));
    return putTogether({ ...p, certificates: [...p.certificates, ...copies(noise.cert, serial, count)] });
  };

  it('thousands of certificates: refused, with no verdict', async () => {
    expect(await refusal(validateCmsFile(w.config(), withCertificates(2000), text))).toBe('TOO_COMPLEX');
  }, 120_000);

  it('hundreds of signer records: refused', async () => {
    const p = takeApart(buildCmsX(text, alice.cert, alice.key, [w.root.cert]));
    const cms = putTogether({ ...p, signers: Array.from({ length: 400 }, () => p.signers[0]!) });
    expect(await refusal(validateCmsFile(w.config(), cms, text))).toBe('TOO_COMPLEX');
  }, 120_000);

  it('thousands of revocation answers: refused', async () => {
    const other = w.issue(w.root, 'Bob Example');
    const answer = ocspResponse(other.cert, w.root.cert, w.root.key);
    const cms = buildCmsX(text, alice.cert, alice.key, [w.root.cert], { unsignedOcsp: Array.from({ length: 4000 }, () => answer) });
    expect(await refusal(validateCmsFile(w.config(), cms, text))).toBe('TOO_COMPLEX');
  }, 120_000);

  it('a large document lets other work run while it is checked', async () => {
    let turns = 0;
    let done = false;
    const turn = (): void => { if (!done) { turns++; setImmediate(turn); } };
    const running = validateCmsFile(w.config(), withCertificates(300), text, { online: false });
    setImmediate(turn);
    await running;
    done = true;
    expect(turns).toBeGreaterThan(3);
  }, 60_000);

  it('a hundred certificates and forty signers are still an answer', async () => {
    const people = Array.from({ length: 40 }, (_, i) => w.issue(w.root, `Signer ${i}`));
    const each = people.map((p) => takeApart(buildCmsX(text, p.cert, p.key, [w.root.cert])));
    const cms = putTogether({
      ...each[0]!,
      certificates: [w.root.cert, ...people.map((p) => p.cert), ...copies(noise.cert, serial, 60)],
      signers: each.map((e) => e.signers[0]!),
    });
    const r = await validateCmsFile(w.config(), cms, text);
    expect(r.signatures).toHaveLength(40);
    expect(r.verdict).toBe('valid');
  }, 120_000);

  it('a PDF with thirty signatures, each with an authority of its own and a timestamp: each is valid', async () => {
    const clock = w.tsa(w.root, 'Clock');
    const ca = w.authority(w.root, 'Example CA');
    let pdf = signPdfAs('ETSI.CAdES.detached', alice.cert, alice.key, [w.root.cert], 'Many hands',
      (sig) => timestampToken(sig, clock.cert, clock.key, [w.root.cert], new Date()));
    for (let i = 1; i < 30; i++) {
      const p = w.issue(ca, `Party ${i}`);
      pdf = appendSignature(pdf, p.cert, p.key, [ca.cert, w.root.cert]);
    }
    const r = await validatePdf(w.config(), pdf);
    expect(r.signatures).toHaveLength(30);
    expect(r.signatures.map((s) => s.verdict)).toEqual(Array(30).fill('valid'));
  }, 120_000);

  it('the refusal is not lost where a reader takes an unreadable certificate for an absent one', async () => {
    // The signer names a certificate by its key identifier, so finding it reads every certificate.
    const p = takeApart(withCertificates(2000));
    const fields = signerFields(p.signers[0]!);
    const cms = putTogether({ ...p, certificates: p.certificates.slice(1), signers: [der(0x30, fields[0]!, der(0x80, Buffer.alloc(20, 1)), ...fields.slice(2))] });
    expect(await refusal(validateCmsFile(w.config(), cms, text, { online: false }))).toBe('TOO_COMPLEX');
  }, 120_000);
});

describe('one certificate in many places', () => {
  it('a file whose thirty signatures carry the same chain is one chain\'s work', async () => {
    let pdf = signPdf(alice.cert, alice.key, [w.root.cert], 'Same hand');
    for (let i = 1; i < 30; i++) pdf = appendSignature(pdf, alice.cert, alice.key, [w.root.cert]);
    const r = await validatePdf(w.config(), pdf);
    expect(r.signatures.map((s) => s.verdict)).toEqual(Array(30).fill('valid'));
  }, 120_000);

  const alice = w.issue(w.root, 'Alice Again');
});
