/**
 * @file test/unit/docsign-large-attached.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How large a document a signature file may carry inside it is decided by docsign.max_mb and
 *   by nothing else: the decoder's own limits do not turn a signed file into one without signatures. A
 *   file with more elements than the decoder reads is refused as too complex, and a file that is no
 *   signature has none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-large-attached.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { describe, expect, it } from 'vitest';
import { validateCmsFile } from '../../src/services/docsign/validate.js';
import { validateDocument } from '../../src/services/docsign/validate-input.js';
import { docsignMaxBytes } from '../../src/config/docsign.js';
import { buildCmsX } from '../fixtures/docsign/trust-fixtures.js';
import { der, takeApart } from '../fixtures/docsign/cms-forms.js';
import { useOwnAnchor } from '../fixtures/docsign/own-anchor.js';

const w = useOwnAnchor();
const alice = w.issue(w.root, 'Alice Example');
const MB = 1024 * 1024;
const DATA = Buffer.from('06092a864886f70d010701', 'hex');
/** A constructed element of indefinite length. */
const ber = (tag: number, ...content: Buffer[]): Buffer => Buffer.concat([Buffer.from([tag, 0x80]), ...content, Buffer.alloc(2)]);

/** A signature file that carries `text`: in one piece, or in pieces of `piece` bytes with every length left open. */
function attached(text: Buffer, piece?: number): Buffer {
  const p = takeApart(buildCmsX(text, alice.cert, alice.key, [w.root.cert]));
  const pieces: Buffer[] = [];
  for (let i = 0; piece && i < text.length; i += piece) pieces.push(der(0x04, text.subarray(i, i + piece)));
  const wrap = piece ? ber : der;
  const content = piece ? ber(0x24, Buffer.concat(pieces)) : der(0x04, text);
  return wrap(0x30, p.contentType, wrap(0xa0, wrap(0x30, p.head[0]!, p.head[1]!, wrap(0x30, DATA, wrap(0xa0, content)), der(0xa0, ...p.certificates), der(0x31, ...p.signers))));
}
const contract = (size: number): Buffer => Buffer.alloc(size, 'A contract. ');
/** A SEQUENCE of 300 000 NULLs, more elements than the decoder reads. */
const manyElements = der(0x30, Buffer.alloc(600_000, Buffer.from([0x05, 0x00])));
/** The check as the route and the MCP tool run it, for a file sent by itself. */
const sent = async (content: Buffer, config = w.config()) => {
  const storage = new Proxy({}, { get: () => async () => [] });
  return (await validateDocument({ storage, config } as never, null, { content })).report;
};

describe('a document carried inside its signature file', () => {
  it.each([['in one piece', undefined], ['in pieces', 1000]])('of 17 MB, %s: valid', async (_, piece) => {
    const r = await sent(attached(contract(17 * MB), piece));
    expect([r.verdict, r.document.size]).toEqual(['valid', 17 * MB]);
  }, 60_000);

  it('as large as the operator allows: valid', async () => {
    const config = w.config({ docsignMaxMb: 60 });
    const file = attached(contract(59 * MB), 1024);
    expect(file.length).toBeLessThan(docsignMaxBytes(config));
    expect((await sent(file, config)).verdict).toBe('valid');
  }, 120_000);

  it('that is encoded like a signature itself: its elements are not the file\'s', async () => {
    expect((await sent(attached(manyElements))).verdict).toBe('valid');
  }, 60_000);

  it('with one byte changed: invalid', async () => {
    const file = attached(contract(17 * MB));
    file[10 * MB] = 0x21;
    const r = await sent(file);
    expect([r.verdict, r.signatures[0]!.reasons]).toEqual(['invalid', ['DIGEST_MISMATCH']]);
  }, 60_000);
});

describe('a file the decoder does not read to its end', () => {
  it('a signature file with more elements than it reads: too complex, never without signatures', async () => {
    const file = attached(contract(300_000), 1);
    await expect(sent(file)).rejects.toMatchObject({ code: 'TOO_COMPLEX' });
    await expect(validateCmsFile(w.config(), file, contract(300_000))).rejects.toMatchObject({ code: 'TOO_COMPLEX' });
  }, 60_000);

  it('a file that is no signature: none, however many elements it has', async () => {
    expect((await sent(manyElements)).verdict).toBe('unsigned');
    expect((await sent(Buffer.from('Just a note.\n'))).verdict).toBe('unsigned');
    expect((await sent(Buffer.from([0x30]))).verdict).toBe('unsigned');
  }, 60_000);
});
