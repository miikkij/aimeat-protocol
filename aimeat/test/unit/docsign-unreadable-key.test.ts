/**
 * @file test/unit/docsign-unreadable-key.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A certificate can read while the key in it does not: its curve is one this node does not
 *   know. What such a key signed was not checked, so it is neither valid nor invalid, and the rest of
 *   the document is still checked: as a signer, as a timestamp authority, and as the responder of a
 *   revocation answer the file carries. The same for the other values a check reads from the file: a
 *   signer record, a date in the signature data, a date in a revocation list.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-unreadable-key.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createSign, generateKeyPairSync, X509Certificate, type KeyObject } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validateCmsFile, validatePdf } from '../../src/services/docsign/validate.js';
import { validateDocument } from '../../src/services/docsign/validate-input.js';
import { buildCmsX, EKU_TIMESTAMPING, makeCertX, ocspResponse, timestampToken } from '../fixtures/docsign/trust-fixtures.js';
import { appendField } from '../fixtures/docsign/signed-updates.js';
import { plainPdf } from '../fixtures/docsign/pdf-sign.js';
import { der, parts, putTogether, signerFields, takeApart } from '../fixtures/docsign/cms-forms.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const pair = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
/** FRP256v1 (1.2.250.1.223.101.256.1), a curve in use that OpenSSL has no name for. */
const FRP256V1 = Buffer.from('060a2a817a01815f65820001', 'hex');
const unknownCurve = (() => {
  const [algorithm, bits] = parts(pair.publicKey.export({ type: 'spki', format: 'der' }));
  const spki = der(0x30, der(0x30, parts(algorithm!)[0]!, FRP256V1), bits!);
  return { export: () => spki } as unknown as KeyObject;
})();
let serial = 0;
const issued = (cn: string, publicKey: KeyObject, eku?: string[]): Buffer => makeCertX({
  subject: w.own(cn).name, issuer: w.root.name, publicKey, signer: w.root.key, ca: false, serial: Buffer.from([0x33, ++serial]), eku,
});
const erin = issued('Erin Example', unknownCurve);
const clock = issued('Example Clock', unknownCurve, [EKU_TIMESTAMPING]);
const responder = issued('Example Responder', unknownCurve, ['1.3.6.1.5.5.7.3.9']);
const bob = w.issue(w.root, 'Bob Example');

const signedByErin = (content: Buffer, attached = false): Buffer => buildCmsX(content, erin, pair.privateKey, [w.root.cert], { attached });
const stampedBy = (cert: Buffer, key: KeyObject) => (v: Buffer): Buffer => timestampToken(v, cert, key, [w.root.cert], new Date());
const answer = async (r: ReturnType<typeof validatePdf>) => { const { verdict, signatures: [s] } = await r; return [verdict, s!.reasons]; };
/** The check as the route and the MCP tool run it, for a file sent by itself. */
const sent = async (content: Buffer) => {
  const storage = new Proxy({}, { get: () => async () => [] });
  return (await validateDocument({ storage, config: w.config() } as never, null, { content })).report;
};

it('the certificates here read, and the key in them does not', () => {
  const x = new X509Certificate(erin);
  expect(x.subject).toContain('Erin');
  expect(() => x.publicKey).toThrow();
});

describe('a signer whose key cannot be read', () => {
  it('leaves a signed PDF undecided, and the report says why', async () => {
    const pdf = appendField(plainPdf('Contract'), { subFilter: 'ETSI.CAdES.detached', contents: (s) => signedByErin(s) });
    const r = await validatePdf(w.config(), pdf);
    expect(r.verdict).toBe('indeterminate');
    expect(r.signatures[0]!.reasons).toContain('SIGNER_CERT_UNREADABLE');
    expect(r.signatures[0]!.reasons).not.toContain('SIGNATURE_INVALID');
    expect(r.signatures[0]!.integrity).toMatchObject({ contentIntact: true, signatureValid: false });
    expect(r.signatures[0]!.summary).toContain('could not be read');
  });
  it('leaves an attached signature file undecided, and never without signatures', async () => {
    const r = await sent(signedByErin(text, true));
    expect([r.verdict, r.signatures.length]).toEqual(['indeterminate', 1]);
  });
  it('a changed document is still a changed document', async () => {
    const r = await validateCmsFile(w.config(), signedByErin(text), Buffer.from('Another contract.\n'));
    expect(r.verdict).toBe('invalid');
    expect(r.signatures[0]!.reasons).toContain('DIGEST_MISMATCH');
  });
  it('the same key under the name of its own curve is read and checked', async () => {
    const carol = issued('Carol Example', pair.publicKey);
    expect(await answer(validateCmsFile(w.config(), buildCmsX(text, carol, pair.privateKey, [w.root.cert]), text))).toEqual(['indeterminate', ['REVOCATION_UNKNOWN']]);
  });
});

describe('a timestamp that could not be checked', () => {
  const stamped = (contents: (s: Buffer) => Buffer): Buffer => appendField(plainPdf('Contract'), { type: 'DocTimeStamp', subFilter: 'ETSI.RFC3161', contents });
  const good = w.tsa(w.root, 'Good Clock');

  it('on the document, by an authority whose key cannot be read: undecided', async () => {
    expect(await answer(validatePdf(w.config(), stamped(stampedBy(clock, pair.privateKey))))).toEqual(['indeterminate', ['TIMESTAMP_CERT_UNREADABLE']]);
  });
  it('on the document, without the certificate of its authority: undecided', async () => {
    const bare = (v: Buffer): Buffer => putTogether({ ...takeApart(stampedBy(good.cert, good.key)(v)), certificates: [w.root.cert] });
    expect(await answer(validatePdf(w.config(), stamped(bare)))).toEqual(['indeterminate', ['SIGNER_CERT_MISSING']]);
  });
  it('on the document, over other bytes: invalid, whoever made it', async () => {
    for (const [cert, key] of [[clock, pair.privateKey], [good.cert, good.key]] as const) {
      expect(await answer(validatePdf(w.config(), stamped(() => stampedBy(cert, key)(text))))).toEqual(['invalid', ['DIGEST_MISMATCH']]);
    }
  });
  it('on the document, with a signature that does not verify: invalid', async () => {
    expect((await answer(validatePdf(w.config(), stamped(stampedBy(good.cert, bob.key)))))[0]).toBe('invalid');
  });
  it('on a signature: it proves no time', async () => {
    const r = await validateCmsFile(w.config(), buildCmsX(text, bob.cert, bob.key, [w.root.cert], { timestamp: stampedBy(clock, pair.privateKey) }), text);
    expect(r.signatures[0]).toMatchObject({ verdict: 'indeterminate', reasons: ['TIMESTAMP_CERT_UNREADABLE'], signedAt: { source: 'claimed' } });
  });
  it('one that can be checked is valid', async () => {
    expect(await answer(validatePdf(w.config(), stamped(stampedBy(good.cert, good.key))))).toEqual(['valid', []]);
  });
});

describe('a revocation answer the file carries that cannot be used', () => {
  const carrying = (by: Party, ocsp: Buffer[]) => validateCmsFile(w.config(), buildCmsX(text, by.cert, by.key, [w.root.cert], { unsignedOcsp: ocsp }), text);
  const unread = ocspResponse(bob.cert, w.root.cert, w.root.key, { responder: { cert: responder, key: pair.privateKey } });

  it('is left out, and the responder is asked', async () => {
    const r = await carrying(bob, [unread]);
    expect(r.signatures[0]).toMatchObject({ verdict: 'valid', reasons: [], revocation: { status: 'good', source: 'ocsp' } });
  });
  it('and the one beside it that says revoked still counts', async () => {
    const revoked = ocspResponse(bob.cert, w.root.cert, w.root.key, { revokedAt: new Date(Date.now() - 86_400_000) });
    const r = await carrying(bob, [unread, revoked]);
    expect(r.signatures[0]).toMatchObject({ verdict: 'invalid', revocation: { status: 'revoked', source: 'embedded-ocsp' } });
  });
});

describe('a date or a record that cannot be read', () => {
  /** `list` with the element at `path` of what the CA signed replaced, signed again. */
  function crlWith(who: Party, change: (fields: Buffer[]) => void): void {
    const at = [...w.files.keys()].find((u) => u.includes('/crl/') && u.endsWith(who.cn.toLowerCase().replace(' ', '-')))!;
    const [tbs, algorithm] = parts(w.files.get(at)!);
    const fields = parts(tbs!);
    change(fields);
    const made = der(0x30, ...fields);
    w.files.set(at, der(0x30, made, algorithm!, der(0x03, Buffer.from([0]), createSign('sha256').update(made).sign(w.root.key))));
  }
  const NO_DATE = der(0x17, Buffer.from('xx1223101010Z'));
  const signed = (by: Party) => validateCmsFile(w.config(), buildCmsX(text, by.cert, by.key, [w.root.cert]), text);
  // version, signature algorithm, issuer, thisUpdate, nextUpdate, entries

  it('in a revocation list that says nothing against the certificate: not good, and not known', async () => {
    const dave = w.crlSigner(w.root, 'Dave Example');
    w.crlOf(dave, w.root, []);
    crlWith(dave, (f) => { f[4] = NO_DATE; });
    const s = (await signed(dave)).signatures[0]!;
    expect([s.verdict, s.reasons, s.revocation.status]).toEqual(['indeterminate', ['REVOCATION_UNKNOWN'], 'unknown']);
    expect(s.revocation.notes.join(' ')).toContain('a date that cannot be read');
  });
  it('of the revocation itself: revoked all the same', async () => {
    const frank = w.crlSigner(w.root, 'Frank Example');
    w.crlOf(frank, w.root, [{ cert: frank.cert, at: new Date() }]);
    crlWith(frank, (f) => { const [number] = parts(parts(f[5]!)[0]!); f[5] = der(0x30, der(0x30, number!, NO_DATE)); });
    const s = (await signed(frank)).signatures[0]!;
    expect([s.verdict, s.revocation]).toMatchObject(['invalid', { status: 'revoked', revokedAt: null }]);
  });
  it('a list with its dates in order answers', async () => {
    const grace = w.crlSigner(w.root, 'Grace Example');
    w.crlOf(grace, w.root, []);
    crlWith(grace, () => undefined);
    expect((await signed(grace)).verdict).toBe('valid');
  });

  /** The attached file with the first attribute the signer states given the value `value`. */
  function withAttribute(value: Buffer): Buffer {
    const p = takeApart(buildCmsX(text, bob.cert, bob.key, [w.root.cert], { attached: true }));
    const f = signerFields(p.signers[0]!);
    const attributes = parts(f[3]!);
    const changed = attributes.map((a, i) => (i === 0 ? der(0x30, parts(a)[0]!, der(0x31, value)) : a));
    return putTogether({ ...p, signers: [der(0x30, ...f.slice(0, 3), der(0xa0, ...changed), ...f.slice(4))] });
  }
  it('put into the attributes the signer signed: the rest is read, and they are not what was signed', async () => {
    const r = await sent(withAttribute(der(0x18, Buffer.from('xxxx1223101010Z'))));
    expect([r.verdict, r.signatures.map((s) => s.reasons)]).toEqual(['invalid', [['SIGNATURE_INVALID']]]);
  });
  it('a signer record that is no signer record any more: the same', async () => {
    const p = takeApart(buildCmsX(text, bob.cert, bob.key, [w.root.cert], { attached: true }));
    const f = signerFields(p.signers[0]!);
    const MESSAGE_DIGEST = Buffer.from('06092a864886f70d010904', 'hex');
    const attributes = parts(f[3]!).map((a) => (parts(a)[0]!.equals(MESSAGE_DIGEST) ? der(0x30, MESSAGE_DIGEST, der(0x31, der(0x05))) : a));
    const r = await sent(putTogether({ ...p, signers: [der(0x30, ...f.slice(0, 3), der(0xa0, ...attributes), ...f.slice(4))] }));
    expect(r.verdict).toBe('invalid');
    expect(r.signatures).toHaveLength(1);
  });
  it('a file that is no signature has none', async () => {
    expect((await sent(text)).verdict).toBe('unsigned');
    expect((await sent(der(0x30, der(0x18, Buffer.from('xxxx1223101010Z'))))).verdict).toBe('unsigned');
  });
});
