/**
 * @file test/unit/docsign-unreadable-dates.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A date that is no date spoils itself and nothing around it. Revocation data a signature
 *   carries and that cannot be used leaves a good signature good, because the certificate's own address
 *   is asked; a certificate its authority says is revoked is revoked, whatever the date says. The dates
 *   that can be written in more than one way read as the same moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-unreadable-dates.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { berRoot, timeOf } from '../../src/services/docsign/internal/ber.js';
import { validateCmsFile } from '../../src/services/docsign/validate.js';
import { der, parts, putTogether, signerFields, takeApart } from '../fixtures/docsign/cms-forms.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';
import { buildCmsX, crl, ocspResponse } from '../fixtures/docsign/trust-fixtures.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const bob = w.issue(w.root, 'Bob Example');
const NO_DATE = der(0x18, Buffer.from('xxxx1223101010Z'));
const YESTERDAY = new Date(Date.now() - 86_400_000);

/** The DER with every date in it replaced. */
const withoutDates = (b: Buffer): Buffer => {
  if (b[0] === 0x17 || b[0] === 0x18) return NO_DATE;
  return b[0]! & 0x20 ? der(b[0]!, ...parts(b).map(withoutDates)) : b;
};
/** The basic response inside an OCSP response, and an OCSP response around one. */
const basicOf = (response: Buffer): Buffer => {
  const octets = parts(parts(parts(response)[1]!)[0]!)[1]!;
  return octets.subarray(octets[1]! < 0x80 ? 2 : 2 + (octets[1]! & 0x7f));
};
const around = (basic: Buffer): Buffer => der(0x30, der(0x0a, Buffer.from([0])), der(0xa0, der(0x30, Buffer.from('06092b0601050507300101', 'hex'), der(0x04, basic))));

describe('revocation data the signature carries, with dates that are none', () => {
  /** Bob's file with an unsigned adbe-revocationInfoArchival attribute: [0] lists, [1] OCSP responses. */
  const carrying = async (field: 0xa0 | 0xa1, data: Buffer) => {
    const p = takeApart(buildCmsX(text, bob.cert, bob.key, [w.root.cert], { attached: true }));
    const attribute = der(0x30, Buffer.from('06092a864886f72f010108', 'hex'), der(0x31, der(0x30, der(field, der(0x30, data)))));
    const signer = der(0x30, ...signerFields(p.signers[0]!).slice(0, 6), der(0xa1, attribute));
    return (await validateCmsFile(w.config(), putTogether({ ...p, signers: [signer] }), null)).signatures[0]!;
  };
  const list = crl(w.root.cert, w.root.key, []);
  const response = ocspResponse(bob.cert, w.root.cert, w.root.key, {});
  it.each<[string, 0xa0 | 0xa1, Buffer]>([
    ['a list', 0xa0, withoutDates(list)],
    ['an OCSP response', 0xa1, around(withoutDates(basicOf(response)))],
    ['an OCSP response without its wrapper', 0xa1, withoutDates(basicOf(response))],
  ])('%s: the signature is valid, and the responder was asked', async (_, field, data) => {
    expect(await carrying(field, data)).toMatchObject({ verdict: 'valid', reasons: [], revocation: { status: 'good', source: 'ocsp' } });
  });
  it.each<[string, 0xa0 | 0xa1, Buffer]>([['a list', 0xa0, list], ['an OCSP response', 0xa1, response]])('%s as it was made: valid', async (_, field, data) => {
    expect(await carrying(field, data)).toMatchObject({ verdict: 'valid', reasons: [] });
  });
  it('an OCSP response that says revoked still counts', async () => {
    const revoked = ocspResponse(bob.cert, w.root.cert, w.root.key, { revokedAt: YESTERDAY });
    expect(await carrying(0xa1, revoked)).toMatchObject({ verdict: 'invalid', revocation: { status: 'revoked', source: 'embedded-ocsp' } });
  });
});

describe('a fetched answer that says revoked', () => {
  /** What Dan's responder answers: revoked, with `date` as the time of it, signed by the authority. */
  async function answered(who: Party, date?: Buffer) {
    const [tbs, algorithm] = parts(basicOf(ocspResponse(who.cert, w.root.cert, w.root.key, { revokedAt: YESTERDAY })));
    // certStatus revoked is [1] { revocationTime, … }
    const change = (b: Buffer): Buffer => {
      if (date && b[0] === 0xa1 && parts(b)[0]?.[0] === 0x18) return der(0xa1, date, ...parts(b).slice(1));
      return b[0]! & 0x20 ? der(b[0]!, ...parts(b).map(change)) : b;
    };
    const made = change(tbs!);
    expect(made.equals(tbs!)).toBe(!date);
    const signature = der(0x03, Buffer.from([0]), createSign('sha256').update(made).sign(w.root.key));
    const at = [...w.files.keys()].find((u) => u.endsWith(`/ocsp/${who.cn.toLowerCase().replace(' ', '-')}`))!;
    w.files.set(at, around(der(0x30, made, algorithm!, signature)));
    return (await validateCmsFile(w.config(), buildCmsX(text, who.cert, who.key, [w.root.cert]), text)).signatures[0]!;
  }
  it('on a date that is none: revoked, and no date is stated', async () => {
    expect(await answered(w.issue(w.root, 'Dan Example'), NO_DATE)).toMatchObject({ verdict: 'invalid', revocation: { status: 'revoked', revokedAt: null } });
  });
  it('on a date: revoked, on that date', async () => {
    const s = await answered(w.issue(w.root, 'Eve Example'));
    expect([s.revocation.status, s.revocation.revokedAt]).toEqual(['revoked', YESTERDAY.toISOString()]);
  });
});

describe('the ways a date is written', () => {
  const [UTC, GENERAL] = [0x17, 0x18];
  it.each<[string, number, string]>([
    ['261223101010Z', UTC, '2026-12-23T10:10:10.000Z'],
    ['500101000000Z', UTC, '1950-01-01T00:00:00.000Z'],
    ['2612231010Z', UTC, '2026-12-23T10:10:00.000Z'],
    ['261223121010+0200', UTC, '2026-12-23T10:10:10.000Z'],
    ['20261223101010Z', GENERAL, '2026-12-23T10:10:10.000Z'],
    ['20261223101010.25Z', GENERAL, '2026-12-23T10:10:10.250Z'],
    ['20261223101010.123456Z', GENERAL, '2026-12-23T10:10:10.123Z'],
    ['20261223051010-0500', GENERAL, '2026-12-23T10:10:10.000Z'],
    ['202612231010Z', GENERAL, '2026-12-23T10:10:00.000Z'],
    ['20240229000000Z', GENERAL, '2024-02-29T00:00:00.000Z'],
    ['99991231235959Z', GENERAL, '9999-12-31T23:59:59.000Z'],
  ])('%s', (written, tag, moment) => {
    expect(timeOf(tag, Buffer.from(written)).toISOString()).toBe(moment);
    // And the same as an element of a structure, which keeps the bytes it was written in.
    const bytes = der(tag, Buffer.from(written));
    const inside = berRoot(der(0x30, der(0x05), bytes)).valueBlock.value![1]!;
    expect((inside as unknown as { toDate(): Date }).toDate().toISOString()).toBe(moment);
    expect(Buffer.from(inside.valueBeforeDecodeView).equals(bytes)).toBe(true);
  });
  it.each<[string, number]>([
    ['261323101010Z', UTC], ['260230101010Z', UTC], ['261223251010Z', UTC], ['xx1223101010Z', UTC], ['', UTC],
    ['20261323101010Z', GENERAL], ['20230229000000Z', GENERAL], ['xxxx1223101010Z', GENERAL], ['2026', GENERAL], ['', GENERAL],
  ])('%s is no date, and what stands beside it is read', (written, tag) => {
    expect(timeOf(tag, Buffer.from(written)).getTime()).toBeNaN();
    const [date, beside] = berRoot(der(0x30, der(tag, Buffer.from(written)), der(0x02, Buffer.from([7])))).valueBlock.value!;
    expect((date as unknown as { toDate(): Date }).toDate().getTime()).toBeNaN();
    expect(beside!.idBlock.tagNumber).toBe(2);
  });
});
