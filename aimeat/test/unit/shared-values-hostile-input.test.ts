/**
 * @file test/unit/shared-values-hostile-input.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shared helpers under src/utils/ on input that somebody else chose (security review
 *   portion 76): a schema pattern whose choices multiply (F-3661965e20), a field named `__proto__` in the
 *   canonical text and in a merge patch (F-e5c247bab7, F-8424c7f6ed), the example password (F-051767e475),
 *   a formula after another region's list separator (F-69a8b396b6), a client that does not read
 *   (F-e97a99900f), an origin list without a limit (F-fb2ef23bf4) and a body in very small pieces
 *   (F-5776adb125). Each has the ordinary use beside it, which keeps its answer.
 * @usage cd aimeat && pnpm exec vitest run test/unit/shared-values-hostile-input.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 76).
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash, randomBytes } from 'node:crypto';
import http from 'node:http';
import net from 'node:net';
import type { AddressInfo } from 'node:net';
import { regexChoiceFactor } from '../../src/utils/regex-safety.js';
import { validateMemoryWrite, validateValueAgainstSchema } from '../../src/services/schema-validator.js';
import { stableStringify } from '../../src/utils/stable-json.js';
import { applyMergePatch } from '../../src/utils/json-merge-patch.js';
import { validatePasswordStrength } from '../../src/utils/password-validation.js';
import { csvCell } from '../../src/utils/csv-cell.js';
import { originListRefusal } from '../../src/utils/origin-list.js';
import { setCorsList } from '../../src/services/node-admin/cors-overview.js';
import { readBodyCapped, readBodyPrefix } from '../../src/utils/read-capped.js';
import { serveStoredFile } from '../../src/utils/http-range.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import { sameJson } from '../helpers/same-json.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { cpuMs } from '../helpers/thread-cpu.js';

// A turn of its own for each test, as each request has (services/schema-pattern.ts turn budget).
beforeEach(() => new Promise<void>((r) => setImmediate(r)));

describe('a schema pattern whose choices multiply does not hold the thread (F-3661965e20)', () => {
  const check = (pattern: string, v: string) => validateValueAgainstSchema({ v }, { type: 'object', properties: { v: { type: 'string', pattern } } });

  it('ATTACK: many overlapping alternatives in a row, and one in an open repeat', () => {
    for (const [pattern, value] of [
      [`^${'(?:a|[ab])'.repeat(26)}$`, `${'a'.repeat(26)}!`],
      ['^(?:\\.(?:a|[ab]))+$', `${'.a'.repeat(26)}!`],
    ]) {
      const ms = cpuMs(() => check(pattern, value));
      expect([pattern.slice(0, 30), ms < 600]).toEqual([pattern.slice(0, 30), true]);
    }
  }, 300_000);

  it('USE KEPT: ordinary patterns run as they did, and a hostile one still checks an ordinary value', () => {
    for (const p of ['^(?:item|image)-[0-9]+$', '^\\d{4}-\\d{2}-\\d{2}$', '^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$', '^#[0-9a-fA-F]{6}$', '^[a-z]{2}(?:-[A-Z]{2})?$']) {
      expect([p, regexChoiceFactor(p, 'u')]).toEqual([p, 1]);
    }
    expect(check('^(?:\\.(?:a|[ab]))+$', '.a.b').ok).toBe(true);
    expect(check('^(?:\\.(?:a|[ab]))+$', '.a.c').ok).toBe(false);
  });
});

describe('a field named __proto__ is a field (F-e5c247bab7, F-8424c7f6ed)', () => {
  const parsed = (text: string): unknown => JSON.parse(text);

  it('ATTACK: the canonical text holds it, so a value with it differs from one without', () => {
    expect(stableStringify(parsed('{"text":"hi","__proto__":{"text":"new"}}'))).not.toBe(stableStringify({ text: 'hi' }));
    expect(stableStringify(parsed('{"a":[{"b":1,"__proto__":2}]}'))).toBe('{"a":[{"__proto__":2,"b":1}]}');
  });

  it('USE KEPT: the text of every other value is the same, so a stored digest still matches', () => {
    const value = { b: [3, { z: null, a: 'ä' }], a: { 10: 1, 2: 'x' }, constructor: 'c', u: undefined, t: true };
    expect(stableStringify(value)).toBe('{"a":{"2":"x","10":1},"b":[3,{"a":"ä","z":null}],"constructor":"c","t":true}');
    expect([stableStringify(null), stableStringify('x'), stableStringify([])]).toEqual(['null', '"x"', '[]']);
  });

  it('ATTACK: a patch with it does not pass a schema lock without the required field', async () => {
    const lock = { findApplicableSchema: async () => ({ keyPattern: 'notes.x', schemaMode: 'open', schemaJson: { type: 'object', required: ['title'], properties: { title: { type: 'string' } } } }), listAllMemory: async () => ({ items: [], total: 0 }) } as unknown as Storage;
    const merged = applyMergePatch({}, parsed('{"__proto__":{"title":"x"}}'));
    expect(sameJson(merged, parsed('{"__proto__":{"title":"x"}}'))).toBe(true);
    expect((await validateMemoryWrite('notes.x.1', merged, lock)).valid).toBe(false);
    expect((await validateMemoryWrite('notes.x.1', applyMergePatch({}, { title: 'x' }), lock)).valid).toBe(true);
  });

  it('a patch merges into it and removes it like any field, and never reads a member of every object', () => {
    const both = applyMergePatch(parsed('{"__proto__":{"a":1},"k":1}'), parsed('{"__proto__":{"b":2}}'));
    expect(sameJson(both, parsed('{"__proto__":{"a":1,"b":2},"k":1}'))).toBe(true);
    expect(sameJson(applyMergePatch(both, parsed('{"__proto__":null}')), { k: 1 })).toBe(true);
    expect(applyMergePatch({ a: { b: 1, c: 2 }, d: 1 }, { a: { b: null, e: [1] }, d: 'x' })).toEqual({ a: { c: 2, e: [1] }, d: 'x' });
    expect(({} as Record<string, unknown>).title).toBeUndefined();
  });
});

describe('the example password (F-051767e475)', () => {
  it('ATTACK: is too common, however it is written', () => {
    expect(validatePasswordStrength('TestAdminPw123!')).toBe('Password is too common');
    expect(validatePasswordStrength('testAdminPW123!')).toBe('Password is too common');
  });
  it('USE KEPT: another password is taken', () => {
    expect(validatePasswordStrength('Harbour-Lamp-42')).toBeNull();
  });
});

describe('a formula after the list separator of another region (F-69a8b396b6)', () => {
  it('ATTACK: is text in a comma file and in a semicolon file', () => {
    expect(csvCell('x;=HYPERLINK(B1)')).toBe("x;'=HYPERLINK(B1)");
    expect(csvCell('x;"=A1"')).toBe('"x;\'""=A1"""');
    expect(csvCell('x,=A1', { separator: ';' })).toBe("x,'=A1");
    expect(csvCell('x\t@SUM(A1)')).toBe("x\t'@SUM(A1)");
    expect(csvCell("x;-2+cmd|'x'!A0")).toBe("x;'-2+cmd|'x'!A0");
    expect(csvCell('x\n=A1')).toBe('"x\n\'=A1"');
  });

  it('ATTACK: the browser\'s own writer has the same rule', async () => {
    const noop = (): void => {};
    Object.assign(globalThis, {
      addEventListener: noop, removeEventListener: noop, dispatchEvent: () => true,
      localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
      document: { documentElement: { lang: '', getAttribute: () => null }, querySelector: () => null },
    });
    (globalThis as unknown as { window: unknown }).window = globalThis;
    // @ts-expect-error a browser module under public/ with no declaration file
    const { toCsvBlob } = await import('../../public/js/utils.js') as { toCsvBlob: (headers: string[], rows: unknown[][]) => Blob };
    const text = await toCsvBlob(['h'], [['x;=HYPERLINK(B1)'], ['\t=1'], ['call;+358 40 123'], ['a,=b']]).text();
    expect(text.split('\r\n').slice(1, 5)).toEqual(['"x;\'=HYPERLINK(B1)"', '"\'\t=1"', '"call;+358 40 123"', '"a,=b"']);
  });

  it('USE KEPT: numbers and ordinary text are written as before', () => {
    const same = ['1;-5', 'call;+358 40 123', 'hi;@bob', 'a;b', 'a; b = c', 'if a;b=1', 'x -y (z)'];
    for (const v of same) expect(csvCell(v)).toBe(v);
    expect(csvCell('list:\n- one (1)\n- two')).toBe('"list:\n- one (1)\n- two"');
    expect(csvCell('-12,50', { separator: ';' })).toBe('-12,50');
    expect(csvCell('1,5 kg,-3', { separator: ';' })).toBe('1,5 kg,-3');
    expect(csvCell('a,=b')).toBe('"a,=b"');
  });
});

describe('an origin list has a limit (F-fb2ef23bf4)', () => {
  const list = (n: number) => Array.from({ length: n }, (_, i) => `https://app${i}.example.com`);

  it('ATTACK: too many origins and an origin that is too long are refused with the limit', () => {
    expect(originListRefusal(list(301))).toMatch(/at most 300 origins, and this list has 301/);
    expect(originListRefusal([`https://${'a'.repeat(300)}.example`])).toMatch(/at most 300 characters/);
  });

  it('USE KEPT: 300 origins, null and * are taken, and a wrong value has its old answer', () => {
    for (const ok of [list(300), null, ['*'], []]) expect(originListRefusal(ok)).toBeNull();
    expect(originListRefusal('x')).toBe('allowed_origins must be an array of origin URLs or null to inherit');
    expect(originListRefusal(['ftp://x'])).toBe("Invalid origin: ftp://x. Must be an http(s) URL or '*'");
  });

  it('the operator\'s write has the same limit, and a list stored before it can be made shorter', async () => {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const config = { nodeId: 'unit-node', corsAllowedOrigins: [] } as unknown as AimeatConfig;
    const at = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: at } as never);
    await storage.createGHII({ ghii: 'alice@unit-node', nodeId: 'unit-node', ownerName: 'alice', username: 'alice', displayName: 'alice', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    const set = (origins: unknown) => setCorsList(storage, config, 'alice@unit-node', 'alice@unit-node', origins);
    expect(await set(list(301))).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    await storage.updateGHII('alice@unit-node', { allowedOrigins: list(400) } as never);
    expect((await set(list(399))).ok).toBe(true);
    expect((await set(list(400))).ok).toBe(false);
    expect((await set(null)).ok).toBe(true);
  });
});

describe('a body in very small pieces (F-5776adb125)', () => {
  /** `n` bytes, one per piece; the reader keeps what it needs of each. */
  const drip = (n: number) => {
    let i = 0;
    return new Response(new ReadableStream<Uint8Array>({
      pull(c) { if (i >= n) c.close(); else for (let k = 0; k < 1000 && i < n; k++) c.enqueue(new Uint8Array([i++ % 251])); },
    }));
  };

  it('ATTACK: costs memory for its bytes, and not for its pieces', async () => {
    const n = 1_000_000;
    const count = () => process.memoryUsage().arrayBuffers + process.memoryUsage().heapUsed;
    let peak = 0;
    const before = count();
    const watch = setInterval(() => { peak = Math.max(peak, count() - before); }, 5);
    let seen = 0;
    const source = drip(n).body!.getReader();
    // The pieces are made here one by one, so what stays in memory is what the reader keeps.
    const body = await readBodyCapped({ body: { getReader: () => ({
      read: async () => { if (++seen % 20_000 === 0) await new Promise((r) => setTimeout(r, 6)); return source.read(); },
      cancel: async () => {},
    }) } } as unknown as Response, 4 * 1024 * 1024);
    clearInterval(watch);
    expect(body?.length).toBe(n);
    expect([body![0], body![250], body![251], body![n - 1]]).toEqual([0, 250, 0, (n - 1) % 251]);
    expect(peak).toBeLessThan(120 * 1024 * 1024);
  }, 120_000);

  it('USE KEPT: the same bytes for every size of piece, at the cap and past it', async () => {
    const data = randomBytes(100_000);
    const pieces = (size: number) => new Response(new ReadableStream<Uint8Array>({
      start(c) { for (let at = 0; at < data.length; at += size) c.enqueue(new Uint8Array(data.subarray(at, at + size))); c.close(); },
    }));
    for (const size of [7, 16_384, 100_000]) {
      expect((await readBodyCapped(pieces(size), 100_000))?.equals(data)).toBe(true);
      expect(await readBodyCapped(pieces(size), 99_999)).toBeNull();
      expect((await readBodyPrefix(pieces(size), 50_001)).equals(data.subarray(0, 50_001))).toBe(true);
      expect((await readBodyPrefix(pieces(size), 200_000)).equals(data)).toBe(true);
    }
    expect((await readBodyCapped(new Response(''), 10))?.length).toBe(0);
  });
});

describe('a client that does not read a stored file (F-e97a99900f)', () => {
  const BIG = randomBytes(24 * 1024 * 1024);
  const SMALL = BIG.subarray(0, 4 * 1024 * 1024);
  const sha = (b: Buffer) => createHash('sha1').update(b).digest('hex');
  let server: http.Server;
  let port = 0;
  beforeAll(async () => {
    server = http.createServer((req, res) => {
      const data = req.url === '/small' ? SMALL : BIG;
      const r = res as unknown as http.ServerResponse & { status: (code: number) => unknown };
      r.status = (code) => { res.statusCode = code; return res; };
      void serveStoredFile(r as never, { key: 'film.mp4', mimeType: 'video/mp4', size: data.length, utf8Verified: false },
        req.headers.range, { range: async (s, n) => data.subarray(s, s + n), all: async () => data }, { stalledReaderMs: 700 });
    });
    await new Promise<void>((done) => server.listen(0, '127.0.0.1', done));
    port = (server.address() as AddressInfo).port;
  });
  afterAll(() => new Promise<void>((done) => { server.closeAllConnections(); server.close(() => done()); }));

  /** A connection that asks for the path and reads as `onData` says; answers whether the server closed it. */
  const ask = (path: string, waitMs: number, read: (s: net.Socket) => void) => new Promise<{ closed: boolean; got: number }>((done) => {
    let got = 0;
    const s = net.connect(port, '127.0.0.1', () => { s.write(`GET ${path} HTTP/1.1\r\nHost: x\r\n\r\n`); read(s); });
    server.once('connection', (peer) => {
      const end = setTimeout(() => { s.destroy(); done({ closed: false, got }); }, waitMs);
      peer.once('close', () => { clearTimeout(end); s.destroy(); done({ closed: true, got }); });
    });
    s.on('data', (d) => { got += d.length; });
    s.on('error', () => { /* the server closed it */ });
  });

  it('ATTACK: is disconnected, for a file of many slices and for one of a single slice', async () => {
    for (const path of ['/big', '/small']) {
      expect([path, (await ask(path, 6000, (s) => { s.pause(); })).closed]).toEqual([path, true]);
    }
  }, 30_000);

  it('USE KEPT: a client that takes a little at a time gets the whole file', async () => {
    const body = await new Promise<Buffer>((done, fail) => {
      http.get({ port, host: '127.0.0.1', path: '/small' }, (res) => {
        const parts: Buffer[] = [];
        res.on('data', (d: Buffer) => { parts.push(d); if (parts.length % 12 === 0) { res.pause(); setTimeout(() => res.resume(), 150); } });
        res.on('end', () => done(Buffer.concat(parts)));
        res.on('error', fail);
      }).on('error', fail);
    });
    expect(sha(body)).toBe(sha(SMALL));
  }, 60_000);
});
