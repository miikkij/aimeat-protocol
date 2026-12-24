/**
 * @file test/unit/docsign-qualification.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the rules of a trusted service (the Qualifications extension) make of a signature
 *   when one of them uses a criterion this node does not evaluate. Such a rule may say the
 *   certificate is not qualified, holds no device, or is for something else: the level is then not
 *   known, and the report says so. A rule that is decided without the unread criterion counts as it is
 *   written, and one that would raise the level stays without effect (F-206ca0e4f7). Security review
 *   portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-qualification.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { afterAll, describe, expect, it } from 'vitest';
import { validateCmsFile } from '../../src/services/docsign/validate.js';
import { buildCmsX } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const ca = w.own('Example Qualified CA', { ca: true });
/** A qualified certificate on a device that says it is for signatures; one on no device; one that says no purpose; an ordinary one. */
const alice = w.issue(ca, 'Alice Example', { qc: { sscd: true, type: 'esign' } });
const bob = w.issue(ca, 'Bob Example', { qc: { sscd: false, type: 'esign' } });
const carol = w.issue(ca, 'Carol Example', { qc: { sscd: true } });
const dave = w.issue(ca, 'Dave Example');

/** Every signer's certificate has the nonRepudiation bit, so MATCHES holds and FAILS does not. */
const bit = (value: boolean) => `<KeyUsage><KeyUsageBit name="nonRepudiation">${value}</KeyUsageBit></KeyUsage>`;
const [MATCHES, FAILS] = [bit(true), bit(false)];
/** A criterion on the names of the holder, which this node does not evaluate. */
const UNREAD = '<otherCriteriaList><CertSubjectDNAttribute><AttributeOID><Identifier>2.5.4.10</Identifier></AttributeOID></CertSubjectDNAttribute></otherCriteriaList>';
const rule = (qualifier: string, criteria: string, assert = 'all') =>
  `<QualificationElement><Qualifiers><Qualifier uri="http://uri.etsi.org/TrstSvc/TrustedList/SvcInfoExt/${qualifier}"/></Qualifiers><CriteriaList assert="${assert}">${criteria}</CriteriaList></QualificationElement>`;

async function reading(who: Party, ...rules: string[]): Promise<[level: string, undecided: boolean, verdict: string]> {
  w.listed({ type: 'CA/QC', name: ca.cn, cert: ca.cert, periods: [{ status: 'granted', from: '2020-01-01T00:00:00Z', qualifications: rules.join('') }] });
  const s = (await validateCmsFile(w.config({ docsignTrustAnchorsPath: '' }), buildCmsX(text, who.cert, who.key, [ca.cert]), text)).signatures[0]!;
  return [s.level, s.reasons.some((r) => (r as string) === 'QUALIFICATION_UNDECIDED'), s.verdict];
}
afterAll(() => w.listed());

const UNKNOWN = ['unknown', true, 'valid'];

describe('a trusted-list rule with a criterion this node does not evaluate (F-206ca0e4f7)', () => {
  it('without rules, and with rules it reads: as before', async () => {
    expect(await reading(alice)).toEqual(['qualified', false, 'valid']);
    expect(await reading(alice, rule('NotQualified', MATCHES))).toEqual(['advanced', false, 'valid']);
    expect(await reading(alice, rule('QCNoQSCD', MATCHES))).toEqual(['advanced-qc', false, 'valid']);
    expect(await reading(alice, rule('NotQualified', FAILS))).toEqual(['qualified', false, 'valid']);
  });

  it('it may say the certificate is not qualified: the level is not known', async () => {
    expect(await reading(alice, rule('NotQualified', UNREAD))).toEqual(UNKNOWN);
    expect(await reading(alice, rule('NotQualified', MATCHES + UNREAD))).toEqual(UNKNOWN);
    expect(await reading(alice, rule('NotQualified', FAILS + UNREAD, 'atLeastOne'))).toEqual(UNKNOWN);
    expect(await reading(alice, rule('NotQualified', FAILS + UNREAD, 'none'))).toEqual(UNKNOWN);
  });

  it('it may say there is no device: not known where a device is claimed', async () => {
    expect(await reading(alice, rule('QCNoQSCD', UNREAD))).toEqual(UNKNOWN);
    expect(await reading(alice, rule('QCNoSSCD', UNREAD))).toEqual(UNKNOWN);
    expect(await reading(bob, rule('QCNoQSCD', UNREAD))).toEqual(['advanced-qc', false, 'valid']);
  });

  it('it may say what the certificate is for: not known where the certificate does not say', async () => {
    expect(await reading(carol, rule('QCForESeal', UNREAD))).toEqual(UNKNOWN);
    expect(await reading(alice, rule('QCForESeal', UNREAD))).toEqual(['qualified', false, 'valid']);
  });

  it('the criteria it does read decide the rule: it applies, or it does not', async () => {
    expect(await reading(alice, rule('NotQualified', FAILS + UNREAD))).toEqual(['qualified', false, 'valid']);
    expect(await reading(alice, rule('NotQualified', MATCHES + UNREAD, 'atLeastOne'))).toEqual(['advanced', false, 'valid']);
    expect(await reading(alice, rule('NotQualified', MATCHES + UNREAD, 'none'))).toEqual(['qualified', false, 'valid']);
  });

  it('a rule that would raise the level has no effect, and the level stays known', async () => {
    expect(await reading(dave, rule('QCStatement', UNREAD))).toEqual(['advanced', false, 'valid']);
    expect(await reading(bob, rule('QCWithQSCD', UNREAD))).toEqual(['advanced-qc', false, 'valid']);
    expect(await reading(dave, rule('NotQualified', UNREAD))).toEqual(['advanced', false, 'valid']);
  });
});
