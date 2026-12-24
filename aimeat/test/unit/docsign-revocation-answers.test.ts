/**
 * @file test/unit/docsign-revocation-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a revocation answer must say before a certificate counts as not revoked. An answer
 *   fetched now is current (thisUpdate and nextUpdate), is about this certificate of this issuer
 *   whatever hash its CertID uses, and is signed by a responder whose certificate is in force
 *   (F-59641540b8). A revocation list is walked once per certificate and check, and the lists kept in memory are bounded by their size (F-be45cec609).
 *   Security review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-revocation-answers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { createSign } from 'node:crypto';
import { validateCmsFile, validatePdf, type SignatureReport } from '../../src/services/docsign/validate.js';
import { der, parts } from '../fixtures/docsign/cms-forms.js';
import { appendSignature, signPdf } from '../fixtures/docsign/pdf-sign.js';
import { buildCmsX, crl, timestampToken, type CmsOpts, type CrlForm, type OcspStatus } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const HOUR = 3600_000;
const ago = (hours: number) => new Date(Date.now() - hours * HOUR);
const OCSP_SIGNING = '1.3.6.1.5.5.7.3.9';

async function signedBy(who: Party, opts: CmsOpts = {}): Promise<SignatureReport> {
  return (await validateCmsFile(w.config(), buildCmsX(text, who.cert, who.key, [w.root.cert], opts), text)).signatures[0]!;
}

describe('an OCSP answer fetched now (F-59641540b8)', () => {
  const alice = w.issue(w.root, 'Alice Example');
  const other = w.own('Other Authority', { ca: true });
  const answer = async (status: OcspStatus): Promise<[string, string]> => {
    w.ocsp(alice, w.root, status);
    const s = await signedBy(alice);
    return [s.verdict, s.revocation.status];
  };
  const GOOD = ['valid', 'good'];
  const OPEN = ['indeterminate', 'unknown'];

  it('good and current: good', async () => {
    expect(await answer({})).toEqual(GOOD);
    expect(await answer({ sha256CertId: true })).toEqual(GOOD);
    expect(await answer({ nextUpdate: null, thisUpdate: ago(24) })).toEqual(GOOD);
  });

  it('its nextUpdate has passed: not known', async () => {
    expect(await answer({ thisUpdate: ago(72), nextUpdate: ago(48) })).toEqual(OPEN);
    expect((await signedBy(alice)).revocation.notes.join(' ')).toMatch(/newer answer was due/);
  });

  it('it states no nextUpdate and is a month old, or is from the future: not known', async () => {
    expect(await answer({ nextUpdate: null, thisUpdate: ago(30 * 24) })).toEqual(OPEN);
    expect(await answer({ thisUpdate: new Date(Date.now() + 2 * HOUR) })).toEqual(OPEN);
  });

  it('it is about the same serial number under another issuer: not known, whatever hash names the issuer', async () => {
    expect(await answer({ namesIssuer: other.cert })).toEqual(OPEN);
    expect(await answer({ namesIssuer: other.cert, sha256CertId: true })).toEqual(OPEN);
  });

  it('the responder\'s certificate has expired: not known; in force: good', async () => {
    const old = w.issue(w.root, 'Old Responder', { eku: [OCSP_SIGNING], answers: false, validity: { notBefore: ago(200 * 24), notAfter: ago(100 * 24) } });
    const current = w.issue(w.root, 'Responder', { eku: [OCSP_SIGNING], answers: false });
    expect(await answer({ responder: old })).toEqual(OPEN);
    expect(await answer({ responder: current })).toEqual(GOOD);
  });

  it('an old answer that says revoked is still revoked', async () => {
    expect((await answer({ thisUpdate: ago(72), nextUpdate: ago(48), revokedAt: ago(80) }))[1]).toBe('revoked');
  });

  it('an old answer made after the time a timestamp proves covers that time', async () => {
    w.ocsp(alice, w.root, { thisUpdate: ago(5), nextUpdate: ago(4) });
    const clock = w.tsa(w.root, 'Clock');
    const s = await signedBy(alice, { timestamp: (sig) => timestampToken(sig, clock.cert, clock.key, [w.root.cert], ago(6)) });
    expect([s.verdict, s.revocation.status]).toEqual(GOOD);
  });
});

describe('a revocation list fetched now (F-59641540b8)', () => {
  const other = w.own('Other Issuer', { ca: true });
  let n = 0;
  /** A list with nobody on it, in the form given; each call has a certificate and an address of its own. */
  const listed = async (form: CrlForm | ((who: Party) => CrlForm)): Promise<[string, string]> => {
    const who = w.crlSigner(w.root, `Bob ${++n}`);
    w.crlOf(who, w.root, [], typeof form === 'function' ? form(who) : form);
    const s = await signedBy(who);
    return [s.verdict, s.revocation.status];
  };
  const GOOD = ['valid', 'good'];
  const OPEN = ['indeterminate', 'unknown'];

  it('current: good', async () => { expect(await listed({})).toEqual(GOOD); });

  it('past its nextUpdate, or from the future: not known', async () => {
    expect(await listed({ thisUpdate: ago(72), nextUpdate: ago(48) })).toEqual(OPEN);
    expect(await listed({ thisUpdate: new Date(Date.now() + 2 * HOUR), nextUpdate: new Date(Date.now() + 9 * HOUR) })).toEqual(OPEN);
  });

  it('issued in another authority\'s name: not known', async () => {
    expect(await listed({ namesIssuer: other.cert })).toEqual(OPEN);
  });

  it('a list that says it is only a part: good when the part is this certificate\'s, otherwise not known', async () => {
    const point = (url: string, ...more: Buffer[]) => ({
      extensions: [{ id: '2.5.29.28', critical: true, value: der(0x30, der(0xa0, der(0xa0, der(0x86, Buffer.from(url, 'latin1')))), ...more) }],
    });
    const own = (who: Party) => point(`http://revocation.test/crl/${encodeURIComponent(who.cn.toLowerCase().replace(/\s+/g, '-'))}`);
    expect(await listed(own)).toEqual(GOOD);
    expect(await listed(point('http://revocation.test/crl/part-7'))).toEqual(OPEN);
    expect(await listed({ extensions: [{ id: '2.5.29.28', critical: true, value: der(0x30, der(0x82, Buffer.from([0xff]))) }] })).toEqual(OPEN); // authorities only
    expect(await listed({ extensions: [{ id: '2.5.29.27', critical: true, value: der(0x02, Buffer.from([1])) }] })).toEqual(OPEN); // changes since list 1
  });

  it('an old list that names the certificate still says revoked', async () => {
    const carol = w.crlSigner(w.root, 'Carol Example');
    w.crlOf(carol, w.root, [{ cert: carol.cert, at: ago(90) }], { thisUpdate: ago(72), nextUpdate: ago(48) });
    expect((await signedBy(carol)).revocation.status).toBe('revoked');
  });
});

/** A current list of `issuer` with `count` entries of about 30 bytes, and last the serial number `last`, when given. */
function longList(issuer: Party, count: number, last?: Buffer): Buffer {
  const [tbs, algorithm] = parts(crl(issuer.cert, issuer.key, []));
  const when = der(0x17, Buffer.from('260101000000Z', 'latin1'));
  const entry = (serial: Buffer) => der(0x30, der(0x02, serial), when);
  const one = entry(Buffer.alloc(9, 0x77));
  const entries = Buffer.alloc(one.length * count);
  for (let i = 0; i < count; i++) { one.copy(entries, i * one.length); entries.writeUInt32BE(i, i * one.length + 6); }
  const fields = parts(tbs!).filter((f, i) => i < 5 || f[0] !== 0x30);
  const made = der(0x30, ...fields, der(0x30, entries, ...(last ? [entry(last)] : [])));
  const signature = createSign('sha256').update(made).sign(issuer.key);
  return der(0x30, made, algorithm!, der(0x03, Buffer.from([0]), signature));
}
const address = (who: Party): string => `http://revocation.test/crl/${encodeURIComponent(who.cn.toLowerCase().replace(/\s+/g, '-'))}`;

describe('a long revocation list (F-be45cec609)', () => {
  beforeEach(() => { w.fetched.length = 0; });

  it('is walked to its last entry', async () => {
    const dave = w.crlSigner(w.root, 'Dave Example', { serial: Buffer.from([0x33, 0x44, 0x55]) });
    w.files.set(address(dave), longList(w.root, 300_000, Buffer.from([0x33, 0x44, 0x55])));
    expect((await signedBy(dave)).revocation).toMatchObject({ status: 'revoked', source: 'crl' });
  }, 60_000);

  it('is walked once for the certificate, however many signatures it made', async () => {
    const erin = w.crlSigner(w.root, 'Erin Example');
    w.files.set(address(erin), longList(w.root, 900_000));
    let pdf = signPdf(erin.cert, erin.key, [w.root.cert], 'Same hand');
    for (let i = 1; i < 40; i++) pdf = appendSignature(pdf, erin.cert, erin.key, [w.root.cert]);
    const ms = await cpuMsAsync(async () => {
      const r = await validatePdf(w.config(), pdf);
      expect(r.signatures.map((s) => s.revocation.status)).toEqual(Array(40).fill('good'));
    });
    expect(ms).toBeLessThan(4000);
  }, 120_000);

  it('lists kept for the next check are bounded by their size together', async () => {
    const list = longList(w.root, 900_000);
    const people = ['Frank', 'Grace', 'Heidi', 'Ivan'].map((n) => w.crlSigner(w.root, `${n} Example`));
    for (const p of people) w.files.set(address(p), Buffer.from(list));
    for (const p of people) expect((await signedBy(p)).revocation.status).toBe('good');
    await signedBy(people[3]!); // the last one is still kept
    expect(w.fetched).toEqual(people.map(address));
    await signedBy(people[0]!); // the first made room for the others
    expect(w.fetched).toEqual([...people.map(address), address(people[0]!)]);
  }, 120_000);
});
