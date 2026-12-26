/**
 * @file test/unit/content-test-signature.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The facts a node reads from a stored PDF name a signature made with the EU reference
 *   wallet's test certificates as a test, and never call its signer trusted. Security review portion
 *   51 (coherence item C4). A signature whose key cannot be read is not checked, and the facts
 *   say that, never that the signature is wrong; what was checked and is wrong is still named.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-test-signature.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { generateKeyPairSync, type KeyObject } from 'node:crypto';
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

const { readPdfFacts } = await import('../../src/services/content/internal/extract-pdf.js');
const { plainPdf } = await import('../fixtures/docsign/pdf-sign.js');
const { buildCmsX, makeCertX } = await import('../fixtures/docsign/trust-fixtures.js');
const { der, parts } = await import('../fixtures/docsign/cms-forms.js');
const { appendField } = await import('../fixtures/docsign/signed-updates.js');
const { useOwnAnchor } = await import('../fixtures/docsign/own-anchor.js');

const w = useOwnAnchor();
const config = w.config({ docsignEudiTestRoots: true });
const signed = (who: Party, root: Party) => appendField(plainPdf('Contract'), {
  subFilter: 'ETSI.CAdES.detached', contents: (b) => buildCmsX(b, who.cert, who.key, [root.cert]),
});
const factsOf = async (pdf: Buffer) => (await readPdfFacts(config, pdf, { online: true })).facts.signatures;
const signerOf = async (who: Party, root: Party) => (await factsOf(signed(who, root))).signers[0]!;

describe('the signers in the facts of a stored PDF', () => {
  it('a signature by a test wallet is marked as a test and its signer is not trusted', async () => {
    expect(await signerOf(w.issue(test.root, 'Test Person'), test.root))
      .toMatchObject({ name: 'Test Person', test: true, trusted: false, integrity: 'intact' });
  });

  it('a signature under an authority the operator trusts stays trusted and carries no test mark', async () => {
    const signer = await signerOf(w.issue(w.root, 'Alice Example'), w.root);
    expect(signer).toMatchObject({ name: 'Alice Example', trusted: true, integrity: 'intact' });
    expect(signer).not.toHaveProperty('test');
  });

  const DAY = 86_400_000;
  const ended = { notBefore: new Date(Date.now() - 100 * DAY), notAfter: new Date(Date.now() - 10 * DAY) };

  it.each([['', undefined], [', also when its certificate has ended', ended]])('a signature whose key cannot be read is not checked, not wrong%s', async (_, validity) => {
    const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
    const [algorithm, bits] = parts(pair.publicKey.export({ type: 'spki', format: 'der' }));
    const frp256v1 = Buffer.from('060a2a817a01815f65820001', 'hex');
    const spki = der(0x30, der(0x30, parts(algorithm!)[0]!, frp256v1), bits!);
    const cert = makeCertX({
      subject: w.own('Erin Example').name, issuer: w.root.name, publicKey: { export: () => spki } as unknown as KeyObject,
      signer: w.root.key, ca: false, serial: Buffer.from([0x44]), validity,
    });
    const erin = { ...w.own('Erin Example'), cert, key: pair.privateKey };
    expect((await signerOf(erin, w.root)).integrity).toBe('not-checked');
    // What was checked and is wrong is said, whoever signed.
    const changed = signed(erin, w.root);
    changed[changed.indexOf('Contract')] = 0x4b;
    expect((await factsOf(changed)).signers[0]!.integrity).toBe('content-changed');
  });

  it('a certificate that has ended does not make an intact signature anything else', async () => {
    expect((await signerOf(w.issue(w.root, 'Carol Example', { validity: ended }), w.root)).integrity).toBe('intact');
  });

  it('a signature whose data is damaged is named, beside one that is intact', async () => {
    const [alice, bob] = [w.issue(w.root, 'Alice Example'), w.issue(w.root, 'Bob Example')];
    const pdf = appendField(signed(alice, w.root), {
      subFilter: 'ETSI.CAdES.detached', contents: (b) => buildCmsX(b, bob.cert, bob.key, [w.root.cert]).subarray(0, 900),
    });
    const facts = await factsOf(pdf);
    expect([facts.verdict, facts.signers.map((s) => s.integrity)]).toEqual(['invalid', ['intact', 'signature-invalid']]);
  });
});
