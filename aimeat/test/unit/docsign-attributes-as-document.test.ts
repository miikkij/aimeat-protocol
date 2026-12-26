/**
 * @file test/unit/docsign-attributes-as-document.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A signer signs a set of attributes that names the document. The same signature shown
 *   without that set, with the set itself as the document, is not their signature of a document. A
 *   signature made directly over a document, with no attributes, is valid as before, whatever the
 *   document holds that is not such a set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-attributes-as-document.test.ts
 * @version-history
 *   v1.1.1 — 2026-12-24 — The cost of a large document is compared with a walk of its headers, not with a time.
 *   v1.1.0 — 2026-12-24 — Attributes whose values are damaged, large or of open length; large documents.
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 51).
 */
import { createSign } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { validateCmsFile } from '../../src/services/docsign/validate.js';
import { outlineAt } from '../../src/services/docsign/internal/ber.js';
import { cpuMs, cpuMsAsync } from '../helpers/thread-cpu.js';
import { der, parts, putTogether, signerFields, takeApart } from '../fixtures/docsign/cms-forms.js';
import { useOwnAnchor } from '../fixtures/docsign/own-anchor.js';
import { buildCmsX } from '../fixtures/docsign/trust-fixtures.js';

const w = useOwnAnchor();
const alice = w.issue(w.root, 'Alice Example');
const contract = Buffer.from('I owe Bob 1 euro.\n');
const cmsOf = (content: Buffer, attached: boolean) => buildCmsX(content, alice.cert, alice.key, [w.root.cert], { attached });

/** The signature file with the attributes the signer signed left out of the record, and `signature` as its value when given. */
function bare(cms: Buffer, signature?: Buffer): Buffer {
  const p = takeApart(cms);
  const f = signerFields(p.signers[0]!);
  return putTogether({ ...p, signers: [der(0x30, ...f.slice(0, 3), f[4]!, signature ? der(0x04, signature) : f[5]!)] });
}
/** What Alice signs of `content`: her attributes, as the SET the signature is over. */
const attributesOf = (cms: Buffer): Buffer => der(0x31, ...parts(signerFields(takeApart(cms).signers[0]!)[3]!));
/** A signature Alice makes directly over `content`. */
const direct = (content: Buffer, attached = false): Buffer => bare(cmsOf(content, attached), createSign('sha256').update(content).sign(alice.key));
const check = async (cms: Buffer, content: Buffer | null) => {
  const { verdict, signatures: [s] } = await validateCmsFile(w.config(), cms, content);
  return { verdict, reasons: s!.reasons, contentIntact: s!.integrity.contentIntact, signatureValid: s!.integrity.signatureValid };
};
const VALID = { verdict: 'valid', reasons: [], contentIntact: true, signatureValid: true };

describe('the attributes of a signature shown as a document', () => {
  const signed = cmsOf(contract, false);
  const document = attributesOf(signed);
  const REFUSED = { verdict: 'invalid', reasons: ['NO_MESSAGE_DIGEST'], contentIntact: false, signatureValid: false };

  it('beside the signature: not signed by her', async () => {
    expect(await check(bare(signed), document)).toEqual(REFUSED);
  });
  it('inside the signature file: the same', async () => {
    const f = signerFields(takeApart(signed).signers[0]!);
    expect(await check(bare(cmsOf(document, true), f[5]!.subarray(-256)), null)).toEqual(REFUSED);
  });
  it('and her signature with its attributes is valid for the document it names', async () => {
    expect(await check(signed, contract)).toEqual(VALID);
  });
  it('a set like it that somebody signs as a document, with attributes of its own: valid', async () => {
    expect(await check(cmsOf(document, false), document)).toEqual(VALID);
  });
});

describe('whatever the values of her attributes hold', () => {
  const OTHER = Buffer.from('06032a0304', 'hex');
  const helsinki = der(0x0c, Buffer.from('Helsinki'));
  /** Her signature over her attributes and one more with `value`, shown without them, and the attributes as a document. */
  function shown(value: Buffer, set = (attributes: Buffer[]) => der(0x31, ...attributes)) {
    const cms = cmsOf(contract, false);
    const document = set([...parts(signerFields(takeApart(cms).signers[0]!)[3]!), der(0x30, OTHER, der(0x31, value))]);
    return { cms: bare(cms, createSign('sha256').update(document).sign(alice.key)), document };
  }
  const open = (tag: number, ...content: Buffer[]) => Buffer.concat([Buffer.from([tag, 0x80]), ...content, Buffer.alloc(2)]);
  it.each<[string, Buffer]>([
    ['a text in parts', der(0x2c, helsinki)],
    ['a CHARACTER STRING', der(0x3d, der(0xa0, der(0x80)), der(0x81, Buffer.from('Helsinki')))],
    ['a large text', der(0x0c, Buffer.alloc(40_000, 0x41))],
    ['a date that is none', der(0x17, Buffer.from('xxxx'))],
    ['a sequence', der(0x30, helsinki)],
    ['bytes that are no element', Buffer.from('0c7f41', 'hex')],
    ['a hundred and fifty elements around each other', Array.from({ length: 150 }).reduce<Buffer>((b) => der(0x30, b), helsinki)],
  ])('%s: not signed by her', async (_, value) => {
    const { cms, document } = shown(value);
    expect(await check(cms, document)).toMatchObject({ verdict: 'invalid', reasons: ['NO_MESSAGE_DIGEST'], signatureValid: false });
  });
  it('lengths left open, around the set and in it: the same', async () => {
    const { cms, document } = shown(open(0x30, helsinki), (a) => open(0x31, ...a.map((x) => open(0x30, ...parts(x)))));
    expect(await check(cms, document)).toMatchObject({ verdict: 'invalid', reasons: ['NO_MESSAGE_DIGEST'] });
  });
});

describe('a large document that begins with the byte of a set', () => {
  const MB = 1024 * 1024;
  const name = Buffer.from('300306012a', 'hex');
  const names = der(0x31, Buffer.alloc(8 * MB * name.length, name));
  /** One walk over the headers of eight million names on this machine: the look reads two headers of each. */
  const walk = (): void => {
    const set = outlineAt(names, 0, names.length)!;
    for (let at = set.from; at < set.to;) at = outlineAt(names, at, set.to)!.end;
  };
  it.each<[string, Buffer]>([
    ['a text', Buffer.alloc(40 * MB, '1. The parties agree.\n')],
    ['a set of forty million bytes', der(0x31, der(0x04, Buffer.alloc(40 * MB)))],
    ['an open length and no end', Buffer.concat([Buffer.from('3180', 'hex'), Buffer.alloc(40 * MB, 0x05)])],
    ['a set of eight million names', names],
  ])('%s: valid, and the look at it is cheap', async (_, content) => {
    const cms = direct(content);
    const other = Buffer.concat([Buffer.from([0x30]), content.subarray(1)]);
    const plain = await cpuMsAsync(async () => { await check(cms, other); });
    const ms = await cpuMsAsync(async () => { expect(await check(cms, content)).toEqual(VALID); });
    expect(ms - plain).toBeLessThan(10 * cpuMs(walk));
  });
});

describe('a signature made directly over a document', () => {
  const COMMON_NAME = Buffer.from('0603550403', 'hex');
  it.each<[string, Buffer]>([
    ['a text', contract],
    ['a text that begins with the byte of a set', Buffer.from('1. The parties agree.\n'.repeat(5_000))],
    ['a set of numbers', der(0x31, der(0x02, Buffer.from([1])), der(0x02, Buffer.from([2])))],
    ['a set of attributes of another kind', der(0x31, der(0x30, COMMON_NAME, der(0x31, der(0x0c, Buffer.from('Alice')))))],
    ['a set of attributes with a text after it', Buffer.concat([attributesOf(cmsOf(contract, false)), Buffer.from('.')])],
    ['a certificate', alice.cert],
  ])('%s: valid, beside the signature and inside it', async (_, content) => {
    expect(await check(direct(content), content)).toEqual(VALID);
    expect(await check(direct(content, true), null)).toEqual(VALID);
  });
  it('another document than the signed one: invalid', async () => {
    expect(await check(direct(contract), Buffer.from('I owe Bob 2 euros.\n'))).toMatchObject({ verdict: 'invalid', reasons: ['SIGNATURE_INVALID'] });
  });
});
