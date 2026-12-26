/**
 * @file test/unit/docsign-revocation-list-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a fetched revocation list may cost one signature check. The addresses come from the
 *   file, so the answers are of any size and form: bytes that gave no answer are let go, the ones that
 *   did are kept up to a bound, a list with more elements than the structure has is not taken apart, and
 *   a long walk lets other requests run. The ordinary use stays: one list answers for every signer it
 *   covers and is fetched once.
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 51).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import v8 from 'node:v8';
import vm from 'node:vm';
import { createSign } from 'node:crypto';
import { validateCmsFile } from '../../src/services/docsign/validate.js';
import { _setRevocationFetcher } from '../../src/services/docsign/internal/revocation.js';
import { buildCmsX, crl } from '../fixtures/docsign/trust-fixtures.js';
import { der, parts, putTogether, takeApart } from '../fixtures/docsign/cms-forms.js';
import { useOwnAnchor, type Party } from '../fixtures/docsign/own-anchor.js';
import { cpuMsAsync } from '../helpers/thread-cpu.js';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc') as () => void;
const w = useOwnAnchor();
const text = Buffer.from('A contract.\n');
const MB = 1024 * 1024;
const HOUR = 3600_000;

/** One CMS signed by each of `people`, all certified by the root. */
function signedBy(...people: Party[]): Buffer {
  const each = people.map((p) => takeApart(buildCmsX(text, p.cert, p.key, [w.root.cert])));
  return putTogether({ ...each[0]!, certificates: [w.root.cert, ...new Set(people.map((p) => p.cert))], signers: each.map((e) => e.signers[0]!) });
}
const crowd = (count: number, name: string): Party[] => Array.from({ length: count }, (_, i) => w.crlSigner(w.root, `${name} ${i}`));

let fetched = 0;
/** Every address answers with a list of its own made by `list`; the result is the most memory held at a fetch, in MB. */
async function peakWhile(list: () => Buffer, run: () => Promise<unknown>): Promise<number> {
  let peak = 0;
  gc();
  const before = process.memoryUsage().arrayBuffers;
  _setRevocationFetcher(async () => {
    fetched++;
    gc();
    peak = Math.max(peak, process.memoryUsage().arrayBuffers - before);
    return list();
  });
  await run();
  return peak / MB;
}
beforeEach(() => { fetched = 0; });

describe('the memory one check holds for lists', () => {
  it('answers that are no list are let go', async () => {
    const cms = signedBy(...crowd(20, 'Erin'));
    const peak = await peakWhile(() => Buffer.alloc(8 * MB, 0x20), () => validateCmsFile(w.config(), cms, text));
    expect(fetched).toBe(20);
    expect(peak).toBeLessThan(48);
  }, 120_000);

  it('lists that gave an answer are kept up to a bound', async () => {
    // Out of date, so they are not kept for the next check; each is 8 MB by an extension of its own.
    const large = crl(w.root.cert, w.root.key, [], {
      thisUpdate: new Date(Date.now() - 48 * HOUR), nextUpdate: new Date(Date.now() - 24 * HOUR),
      extensions: [{ id: '1.2.3.4', critical: false, value: Buffer.alloc(8 * MB) }],
    });
    const cms = signedBy(...crowd(14, 'Frank'));
    const peak = await peakWhile(() => Buffer.from(large), async () => {
      const r = await validateCmsFile(w.config(), cms, text);
      expect(r.signatures[13]!.revocation.notes.join()).toMatch(/newer answer was due/);
    });
    expect(fetched).toBe(14);
    expect(peak).toBeLessThan(48);
  }, 120_000);

  it('an address that gives no answer is asked once for each certificate', async () => {
    const [grace] = crowd(1, 'Grace');
    await peakWhile(() => Buffer.from('<html>Service closed</html>'), () => validateCmsFile(w.config(), signedBy(grace!, grace!, grace!), text));
    expect(fetched).toBe(1);
  });

  it('a list out of date answers for everyone it covers and is fetched once', async () => {
    const crlUrl = 'http://revocation.test/crl/shared';
    const [heidi, ivan] = [w.crlSigner(w.root, 'Heidi Example', { crlUrl }), w.crlSigner(w.root, 'Ivan Example', { crlUrl })];
    const list = crl(w.root.cert, w.root.key, [{ cert: ivan.cert, at: new Date(Date.now() - 72 * HOUR) }], { thisUpdate: new Date(Date.now() - 48 * HOUR), nextUpdate: new Date(Date.now() - 24 * HOUR) });
    await peakWhile(() => Buffer.from(list), async () => {
      const r = await validateCmsFile(w.config(), signedBy(heidi, ivan), text);
      expect(r.signatures.map((s) => s.revocation.status)).toEqual(['unknown', 'revoked']);
    });
    expect(fetched).toBe(1);
  });
});

describe('the work a list makes', () => {
  const header = (tag: number, length: number): Buffer => { const b = Buffer.from([tag, 0x84, 0, 0, 0, 0]); b.writeUInt32BE(length, 2); return b; };
  const filled = (one: number[], bytes: number): Buffer => Buffer.alloc(Math.floor(bytes / one.length) * one.length, Buffer.from(one));
  const [judy] = crowd(1, 'Judy');
  /** A list signed by the root with `body` in place of what follows its issuer and dates. */
  function signedList(keep: number, body: Buffer): Buffer {
    const [tbs, algorithm] = parts(crl(w.root.cert, w.root.key, []));
    const inner = Buffer.concat([...parts(tbs!).slice(0, keep), body]);
    const made = Buffer.concat([header(0x30, inner.length), inner]);
    const rest = Buffer.concat([algorithm!, der(0x03, Buffer.from([0]), createSign('sha256').update(made).sign(w.root.key))]);
    return Buffer.concat([header(0x30, made.length + rest.length), made, rest]);
  }
  const NULLS = filled([0x05, 0x00], 20 * MB);

  it.each([
    ['in the list itself', () => Buffer.concat([header(0x30, NULLS.length), NULLS])],
    ['in its signed part', () => signedList(5, NULLS)],
    ['among its extensions', () => signedList(5, Buffer.concat([header(0xa0, NULLS.length + 6), header(0x30, NULLS.length), NULLS]))],
  ])('ten million elements %s are not taken apart', async (_, make) => {
    const list = make();
    _setRevocationFetcher(async () => list);
    const cms = signedBy(judy!);
    let notes: string[] = [];
    const ms = await cpuMsAsync(async () => { notes = (await validateCmsFile(w.config(), cms, text)).signatures[0]!.revocation.notes; });
    expect(notes.join()).toContain('CRL unreadable');
    expect(ms).toBeLessThan(400);
  }, 120_000);

  it('a walk over five million entries lets other work run', async () => {
    const entries = filled([0x30, 0x03, 0x02, 0x01, 0x05], 20 * MB);
    const list = signedList(5, Buffer.concat([header(0x30, entries.length), entries]));
    let turns = 0;
    let walking = true;
    const tick = (): void => { turns++; if (walking) setImmediate(tick); };
    _setRevocationFetcher(async () => { setImmediate(tick); return list; });
    const r = await validateCmsFile(w.config(), signedBy(judy!), text);
    walking = false;
    expect(r.signatures[0]!.revocation.status).toBe('good');
    expect(turns).toBeGreaterThan(4);
  }, 120_000);
});
