/**
 * @file test/unit/docsign-text-memory.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A signature file as large as an operator may allow (docsign.max_mb 100) that is full of
 *   texts is refused, and the process it is checked in lives: each case runs in a process of its own with
 *   a heap of 2 GB. The other types that have a limit per value and none in total end in an answer there
 *   too. Texts of the size real files have are read, up to the limit of all of them together.
 * @usage cd aimeat && pnpm exec vitest run test/unit/docsign-text-memory.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 51).
 */
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { readBer } from '../../src/services/docsign/internal/ber.js';
import { der } from '../fixtures/docsign/cms-forms.js';

const from = (p: string) => JSON.stringify(new URL(p, import.meta.url).href);
/** Checks a signature file of 98 MB whose unsigned attribute holds values of `tag`, `bytes` long each, all of the byte `fill`. */
const child = (tag: number, bytes: number, fill: number) => `
const { validateCmsFile } = await import(${from('../../src/services/docsign/validate.ts')});
const { der, takeApart, putTogether, signerFields } = await import(${from('../fixtures/docsign/cms-forms.ts')});
const { buildCmsX, makeCertX } = await import(${from('../fixtures/docsign/trust-fixtures.ts')});
const { name, newRsa } = await import(${from('../fixtures/docsign/pdf-sign.ts')});
const k = newRsa(), n = name('Alice Example', 'Example');
const cert = makeCertX({ subject: n, issuer: n, publicKey: k.publicKey, signer: k.privateKey, ca: false, serial: Buffer.from([1]) });
const p = takeApart(buildCmsX(Buffer.from('hello'), cert, k.privateKey, [], { attached: true }));
const value = der(${tag}, Buffer.alloc(${bytes}, ${fill}));
const attribute = der(0x30, Buffer.from('06032a0304', 'hex'), der(0x31, Buffer.alloc(Math.floor(98 * 1048576 / value.length) * value.length, value)));
const file = putTogether({ ...p, signers: [der(0x30, ...signerFields(p.signers[0]).slice(0, 6), der(0xa1, attribute))] });
const answer = await validateCmsFile({ docsignOnlineChecks: false, docsignTrustAnchorsPath: '', docsignMaxFetches: 0 }, file, null).then((x) => x.verdict, (e) => e.code);
console.log('ANSWER ' + answer);
`;
const answerOf = (tag: number, bytes: number, fill: number): string | undefined => {
  const r = spawnSync(process.execPath, ['--max-old-space-size=2048', '--import', 'tsx', '--input-type=module', '-e', child(tag, bytes, fill)], { encoding: 'utf8', timeout: 110_000 });
  return /ANSWER (\w+)/.exec(r.stdout)?.[1] ?? /heap out of memory/.exec(r.stderr)?.[0];
};

describe('a signature file of 98 MB, in a process with a heap of 2 GB', () => {
  it.each<[string, number, number]>([
    ['BMPString', 0x1e, 0x41], ['UTF8String that is none', 0x0c, 0xc3], ['UniversalString of characters that do not exist', 0x1c, 0x7f],
  ])('of texts, %s: refused as too much', (_, tag, fill) => {
    expect(answerOf(tag, 32_768, fill)).toBe('TOO_COMPLEX');
  }, 120_000);
  it('of numbers: answered', () => { expect(answerOf(0x02, 1_024, 0x41)).toBe('indeterminate'); }, 120_000);
});

describe('all texts of one input together', () => {
  const KB = 1024;
  const faultOf = (b: Buffer, forSchema = false) => { const r = readBer(b, forSchema); return 'fault' in r ? r.fault : 'read'; };
  const many = (tag: number, bytes: number, n: number) => der(0x30, ...Array.from({ length: n }, () => der(tag, Buffer.alloc(bytes, 0x41))));
  it.each<[string, number]>([['UTF8String', 0x0c], ['PrintableString', 0x13], ['IA5String', 0x16], ['UniversalString', 0x1c], ['BMPString', 0x1e]])('%s: 2 MB are read, and more is refused', (_, tag) => {
    expect(faultOf(many(tag, 32 * KB, 64))).toBe('read');
    expect(faultOf(many(tag, 32 * KB, 65))).toBe('too-much');
  });
  it('texts of different types count together', () => {
    expect(faultOf(der(0x30, many(0x0c, 32 * KB, 33), many(0x1e, 32 * KB, 32)))).toBe('too-much');
  });
  it('a value whose type only the schema knows counts where the schema is applied', () => {
    const names = many(0x86, 8 * KB, 257);
    expect([faultOf(names), faultOf(names, true), faultOf(many(0x86, 8 * KB, 256), true)]).toEqual(['read', 'too-much', 'read']);
  });
  it('numbers, dates and content do not count', () => {
    const date = der(0x17, Buffer.from('261201101010Z'));
    expect(faultOf(der(0x30, many(0x02, KB, 3_000), der(0x30, ...Array.from({ length: 5_000 }, () => date)), der(0x04, Buffer.alloc(30_000 * KB))))).toBe('read');
  });
});
