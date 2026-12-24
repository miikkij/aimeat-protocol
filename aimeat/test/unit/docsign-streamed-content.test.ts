/**
 * @file test/unit/docsign-streamed-content.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A signature file that carries its document in pieces, the BER form a program writes when
 *   it signs a stream: the pieces are one document, whose hash the signature is compared with and the
 *   report names. The same file with a piece changed or left out is not intact, and one whose pieces
 *   are something else is not read. Security review portion 51.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-streamed-content.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validateCmsFile, type ValidationReport } from '../../src/services/docsign/validate.js';
import { der, parts, signerFields, takeApart } from '../fixtures/docsign/cms-forms.js';
import { buildCmsX, timestampToken } from '../fixtures/docsign/trust-fixtures.js';
import { useOwnAnchor } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const text = Buffer.from('A contract between two parties.\n'.repeat(400));
const DATA = Buffer.from('06092a864886f70d010701', 'hex');
/** A constructed element of indefinite length. */
const ber = (tag: number, ...content: Buffer[]): Buffer => Buffer.concat([Buffer.from([tag, 0x80]), ...content, Buffer.alloc(2)]);
const sliced = (b: Buffer, size: number): Buffer[] => Array.from({ length: Math.ceil(b.length / size) }, (_, i) => der(0x04, b.subarray(i * size, (i + 1) * size)));

const alice = w.issue(w.root, 'Alice Example');
const clock = w.tsa(w.root, 'Clock');
const made = takeApart(buildCmsX(text, alice.cert, alice.key, [w.root.cert], {
  timestamp: (v) => timestampToken(v, clock.cert, clock.key, [w.root.cert], new Date()),
}));
const [version, digests] = made.head as [Buffer, Buffer];

/** The signature file with `content` as its OCTET STRING, every outer length left open. */
const streamed = (content: Buffer, signer = made.signers[0]!): Buffer =>
  ber(0x30, made.contentType, ber(0xa0, ber(0x30, version, digests, ber(0x30, DATA, ber(0xa0, content)), der(0xa0, ...made.certificates), der(0x31, signer))));
const check = (cms: Buffer): Promise<ValidationReport> => validateCmsFile(w.config(), cms, null);

describe('a document carried in pieces', () => {
  const whole = { verdict: 'valid', document: { size: text.length, sha256: createHash('sha256').update(text).digest('hex') } };
  const pieces = sliced(text, 1000);

  it('in one piece, as most programs write it: valid', async () => {
    expect(await check(streamed(der(0x04, text)))).toMatchObject(whole);
  });

  it('in pieces, with the length left open: valid, and the report names the document the pieces make', async () => {
    const r = await check(streamed(ber(0x24, ...pieces)));
    expect(r).toMatchObject(whole);
    expect(r.signatures[0]!.integrity).toMatchObject({ contentIntact: true, signatureValid: true });
    expect(r.signatures[0]!.signedAt.source).toBe('timestamp');
  });

  it('in pieces, with the length stated: valid', async () => {
    expect(await check(streamed(der(0x24, ...pieces)))).toMatchObject(whole);
  });

  it('in pieces of pieces, an empty one among them: valid', async () => {
    const nested = ber(0x24, pieces[0]!, der(0x04), ber(0x24, pieces[1]!, der(0x24, ...pieces.slice(2, 5))), ...pieces.slice(5));
    expect(await check(streamed(nested))).toMatchObject(whole);
  });

  it('a signature value in pieces is the same signature', async () => {
    const fields = signerFields(made.signers[0]!);
    const at = fields.findIndex((f) => f[0] === 0x04);
    const value = fields[at]!.subarray(fields[at]!.length - 256);
    const signer = der(0x30, ...fields.slice(0, at), ber(0x24, ...sliced(value, 100)), ...fields.slice(at + 1));
    expect(await check(streamed(ber(0x24, ...pieces), signer))).toMatchObject(whole);
  });
});

describe('what the pieces do not make up is still found', () => {
  const pieces = sliced(text, 1000);
  it.each<[string, Buffer[]]>([
    ['one piece changed', [der(0x04, Buffer.alloc(1000, 0x41)), ...pieces.slice(1)]],
    ['one piece left out', pieces.slice(1)],
    ['two pieces in the other order', [pieces[12]!, ...pieces.slice(1, 12), pieces[0]!]],
  ])('%s: the document is not the signed one', async (_, content) => {
    const r = await check(streamed(ber(0x24, ...content)));
    expect(r.verdict).toBe('invalid');
    expect(r.signatures[0]!.reasons).toContain('DIGEST_MISMATCH');
  });

  it('a piece that is no OCTET STRING: a signature that cannot be read', async () => {
    const r = await check(streamed(ber(0x24, pieces[0]!, der(0x0c, parts(der(0x30, pieces[1]!))[0]!))));
    expect([r.verdict, r.signatures.map((s) => s.reasons)]).toEqual(['invalid', [['CMS_UNPARSABLE']]]);
  });
});
