/**
 * @file test/unit/docsign-signing-time.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which time a signature is judged at. A document timestamp proves the time of the bytes
 *   it covers and of nothing else in the file (F-85ecdfaf2b), and it stands in for a signature's own
 *   timestamp that proves nothing. The status of a trusted service is read at a proven time, and
 *   without one at the time of the check as well (F-94875b2270). Security review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-signing-time.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { validatePdf, type SignatureReport } from '../../src/services/docsign/validate.js';
import { plainPdf } from '../fixtures/docsign/pdf-sign.js';
import { buildCmsX, timestampToken } from '../fixtures/docsign/trust-fixtures.js';
import { appendDocTimestamp, appendField } from '../fixtures/docsign/signed-updates.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const HOUR = 3600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const pdfTime = (d: Date) => `D:${d.toISOString().replace(/[-:T]/g, '').slice(0, 14)}Z`;
/** In force from 100 days ago until 10 days ago. */
const expired = { validity: { notBefore: ago(100 * 24), notAfter: ago(10 * 24) } };
const longLived = { validity: { notBefore: ago(400 * 24), notAfter: new Date(Date.now() + 400 * 24 * HOUR) } };
const chain = [w.root];

const signed = (who: Party, base: Buffer, o: { claimed?: Date; timestamp?: (sig: Buffer) => Buffer; before?: Buffer; after?: string; under?: Party } = {}): Buffer =>
  appendField(base, {
    subFilter: 'ETSI.CAdES.detached', before: o.before, after: o.after, claimed: o.claimed && pdfTime(o.claimed),
    contents: (bytes) => buildCmsX(bytes, who.cert, who.key, [(o.under ?? w.root).cert], { noSigningTime: true, timestamp: o.timestamp }),
  });
const signature = async (pdf: Buffer): Promise<SignatureReport> => (await validatePdf(w.config(), pdf)).signatures.find((s) => s.kind === 'signature')!;

describe('a document timestamp proves the time of what it covers (F-85ecdfaf2b)', () => {
  const clock = w.tsa(w.root, 'Clock', longLived);
  const alice = w.issue(w.root, 'Alice Example', expired);

  it('a timestamp over the signature proves it was there: a certificate that has expired since is no obstacle', async () => {
    const when = ago(15 * 24);
    const s = await signature(appendDocTimestamp(signed(alice, plainPdf('Covered'), { claimed: ago(20 * 24) }), clock, chain, when));
    expect(s.reasons).toEqual(['NOT_WHOLE_FILE']);
    expect([s.verdict, s.signedAt.source]).toEqual(['valid', 'timestamp']);
    expect(Math.abs(Date.parse(s.signedAt.time!) - when.getTime())).toBeLessThan(2000);
  });

  it('one that covers only what was in the file before the signature proves nothing about it', async () => {
    const old = plainPdf('Only the old part is stamped');
    const token = timestampToken(old, clock.cert, clock.key, chain.map((c) => c.cert), ago(15 * 24));
    const contents = Buffer.from(`<${token.toString('hex')}>`, 'latin1');
    // The timestamp's dictionary stands after the signature; its ranges end where the old file did.
    const after = `91 0 obj\n<< /Type /DocTimeStamp /Filter /Adobe.PPKLite /SubFilter /ETSI.RFC3161 /ByteRange [0 ${old.length} ${old.length + contents.length} 0] >>\nendobj\n`;
    const pdf = signed(alice, old, { claimed: ago(20 * 24), before: contents, after });
    const all = (await validatePdf(w.config(), pdf)).signatures;
    const stamp = all.find((s) => s.kind === 'document-timestamp')!;
    expect(stamp.integrity).toMatchObject({ contentIntact: true, signatureValid: true });
    const s = all.find((x) => x.kind === 'signature')!;
    expect(s.signedAt.source).toBe('claimed');
    expect(s.reasons).toContain('CERT_EXPIRED_NO_PROOF');
    expect(s.verdict).toBe('indeterminate');
  });
});

describe('the status of the trusted service, and the time it is read at (F-94875b2270)', () => {
  const ca = w.own('Example Qualified CA', { ca: true, ...longLived });
  const clock = w.tsa(ca, 'Listed Clock', longLived);
  const alice = w.issue(ca, 'Alice Listed', { ...longLived, qc: { sscd: true, type: 'esign' } });
  const day = (days: number) => ago(days * 24).toISOString().slice(0, 19) + 'Z';
  const granted = { status: 'granted', from: '2020-01-01T00:00:00Z' };
  const config = w.config({ docsignTrustAnchorsPath: '' });
  const check = async (pdf: Buffer): Promise<SignatureReport> => (await validatePdf(config, pdf)).signatures[0]!;
  const caService = (...periods: { status: string; from: string }[]) => ({ type: 'CA/QC', name: ca.cn, cert: ca.cert, periods });

  it('withdrawn since the time the signer states, and nothing proves that time: not trusted', async () => {
    w.listed(caService({ status: 'withdrawn', from: day(10) }, granted));
    const s = await check(signed(alice, plainPdf('Stated'), { under: ca, claimed: ago(20 * 24) }));
    expect(s.reasons).toContain('SERVICE_NOT_GRANTED_NO_PROOF');
    expect([s.verdict, s.trust.trusted, s.trust.source, s.level]).toEqual(['indeterminate', false, null, 'unknown']);
  });

  it('a timestamp proves the time: the status it had then counts', async () => {
    w.listed(caService({ status: 'withdrawn', from: day(10) }, granted), { type: 'TSA/QTST', name: clock.cn, cert: clock.cert, periods: [granted] });
    const pdf = signed(alice, plainPdf('Proven'), { under: ca, timestamp: (sig) => timestampToken(sig, clock.cert, clock.key, [ca.cert], ago(20 * 24)) });
    const s = await check(pdf);
    expect([s.verdict, s.trust.source, s.level, s.trust.service?.statusAtSigning]).toEqual(['valid', 'eu-trusted-list', 'qualified', 'granted']);
  });

  it('granted at both times: a stated time is enough', async () => {
    w.listed(caService(granted));
    const s = await check(signed(alice, plainPdf('Granted'), { under: ca, claimed: ago(20 * 24) }));
    expect([s.verdict, s.level]).toEqual(['valid', 'qualified']);
    w.listed();
  });
});

describe('a signature whose own timestamp proves no time, under a later document timestamp', () => {
  const clock = w.tsa(w.root, 'Archive Clock', longLived);
  const silent = w.tsa(w.root, 'Silent Clock', { ...longLived, answers: false });
  const own = (hours: number) => (sig: Buffer) => timestampToken(sig, silent.cert, silent.key, chain.map((c) => c.cert), ago(hours));

  it('the document timestamp proves it: a revocation after that is no obstacle', async () => {
    const bob = w.issue(w.root, 'Bob Example');
    w.ocsp(bob, w.root, { revokedAt: ago(1) });
    const s = await signature(appendDocTimestamp(signed(bob, plainPdf('Two clocks'), { timestamp: own(5) }), clock, chain, ago(3)));
    expect(s.reasons).toContain('REVOKED_AFTER_SIGNING');
    expect([s.verdict, s.signedAt.timestampAuthority]).toEqual(['valid', null]);
  });

  it('it is the latest time the signature can have, so it never makes an open answer a refusal', async () => {
    const carol = w.issue(w.root, 'Carol Example', expired);
    const late = await signature(appendDocTimestamp(signed(carol, plainPdf('Stamped late'), { timestamp: own(20 * 24) }), clock, chain, ago(2)));
    expect([late.verdict, late.reasons.includes('CERT_EXPIRED_NO_PROOF')]).toEqual(['indeterminate', true]);
    const dave = w.issue(w.root, 'Dave Example');
    w.ocsp(dave, w.root, { revokedAt: ago(4) });
    const between = await signature(appendDocTimestamp(signed(dave, plainPdf('Revoked between'), { timestamp: own(5) }), clock, chain, ago(3)));
    expect([between.verdict, between.reasons.includes('REVOKED_NO_PROOF_OF_TIME')]).toEqual(['indeterminate', true]);
  });
});
