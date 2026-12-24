/**
 * @file test/unit/docsign-later-signatures.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A later signature explains the update it was added with only when it verifies: intact,
 *   and made with the key in its certificate. When none of the later signatures does, an earlier
 *   signature or document timestamp reports the update as changed content. Security review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-later-signatures.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { validatePdf, type SignatureReport } from '../../src/services/docsign/validate.js';
import { plainPdf } from '../fixtures/docsign/pdf-sign.js';
import { buildCmsX } from '../fixtures/docsign/trust-fixtures.js';
import { appendDocTimestamp, appendField } from '../fixtures/docsign/signed-updates.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const alice = w.issue(w.root, 'Alice Example');
const bob = w.issue(w.root, 'Bob Example');
const stranger = w.own('Stranger');
const clock = w.tsa(w.root, 'Clock');

const signs = (who: Party, base: Buffer, change: (cms: Buffer) => Buffer = (c) => c): Buffer =>
  appendField(base, { subFilter: 'ETSI.CAdES.detached', contents: (b) => change(buildCmsX(b, who.cert, who.key, who === stranger ? [] : [w.root.cert])) });
/** The signature value is the last element of the CMS. */
const damaged = (cms: Buffer): Buffer => { const c = Buffer.from(cms); c[c.length - 1]! ^= 1; return c; };
const check = async (pdf: Buffer): Promise<SignatureReport[]> => (await validatePdf(w.config(), pdf)).signatures;
const CHANGED = { reasons: ['CONTENT_ADDED_AFTER_SIGNING'], verdict: 'indeterminate', coverage: { otherContentAdded: true, laterSignatures: 1 } };
const ORDINARY = { reasons: ['NOT_WHOLE_FILE'], verdict: 'valid', coverage: { otherContentAdded: false, laterSignatures: 1 } };

describe('the later signature that explains an update', () => {
  const first = signs(alice, plainPdf('A contract'));

  it('verifies: the first signature stays valid', async () => {
    expect((await check(signs(bob, first)))[0]).toMatchObject(ORDINARY);
    expect((await check(appendDocTimestamp(first, clock, [w.root], new Date())))[0]).toMatchObject(ORDINARY);
  });

  it('is intact but made by somebody unknown: the first signature stays valid, the later one is open', async () => {
    const [one, two] = await check(signs(stranger, first));
    expect(one).toMatchObject(ORDINARY);
    expect(two!.verdict).toBe('indeterminate');
  });

  it('does not verify: the update is changed content', async () => {
    const [one, two] = await check(signs(bob, first, damaged));
    expect(two).toMatchObject({ verdict: 'invalid', integrity: { signatureValid: false } });
    expect(one).toMatchObject(CHANGED);
  });

  it('is not a signature at all: the update is changed content', async () => {
    const [one] = await check(appendField(first, { subFilter: 'ETSI.CAdES.detached', contents: () => Buffer.from([0x30, 0x03, 0x02, 0x01, 0x01]) }));
    expect(one).toMatchObject(CHANGED);
  });

  it('is a document timestamp over other bytes: the update is changed content', async () => {
    const [, stamp] = await check(appendDocTimestamp(first, clock, [w.root], new Date()));
    expect(stamp!.verdict).toBe('valid');
    const pdf = appendField(first, { type: 'DocTimeStamp', subFilter: 'ETSI.RFC3161', contents: () => buildCmsX(Buffer.from('x'), clock.cert, clock.key, [w.root.cert]) });
    expect((await check(pdf))[0]).toMatchObject(CHANGED);
  });

  it('an earlier document timestamp is judged the same way', async () => {
    const stamped = appendDocTimestamp(plainPdf('A contract'), clock, [w.root], new Date());
    expect((await check(signs(bob, stamped)))[0]).toMatchObject({ ...ORDINARY, kind: 'document-timestamp', reasons: [] });
    expect((await check(signs(bob, stamped, damaged)))[0]).toMatchObject({ ...CHANGED, kind: 'document-timestamp' });
  });

  it('one of two later signatures verifies: that one explains it', async () => {
    expect((await check(signs(bob, signs(bob, first, damaged))))[0]).toMatchObject({ reasons: ['NOT_WHOLE_FILE'], verdict: 'valid' });
  });
});
