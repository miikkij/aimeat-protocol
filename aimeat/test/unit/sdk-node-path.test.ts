/**
 * @file test/unit/sdk-node-path.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A served library sends a request to the path its caller named and to no other: a path
 *   with a `.` or `..` part, which the browser removes before it sends, is refused with an error that
 *   says so, and so is a path that would change the host. A file or a key whose name only holds dots
 *   works as before.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/sdk-node-path.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 55).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { hasDotSegment as serverRule } from '../../src/utils/same-origin-path.js';

const NODE = 'https://node.test';
const APP_ID = 'app_0193a6f0-0000-7000-8000-000000000001';
const SPACE = `${NODE}/v1/apps/${APP_ID}/space`;
const REFUSED = { code: 'INVALID_INPUT' };

/** Every request that left the page, as the browser would send it. */
let sent: string[] = [];
let session: any;

beforeEach(() => {
  vi.resetModules();
  sent = [];
  const answer = { ok: true, data: { value: 1, visibility: 'owner', download_url: 'https://node.test/v1/download/t' } };
  const g = globalThis as any;
  g.location = { protocol: 'https:', origin: NODE, href: NODE + '/', hostname: 'node.test', search: '', hash: '' };
  g.document = {
    querySelector: () => null, addEventListener() {}, documentElement: { lang: 'en' },
    getElementById: (id: string) => (id === 'aimeat-app-ref'
      ? { textContent: JSON.stringify({ owner: 'alice', app_id: 'ridge.html', stable_id: APP_ID }) } : null),
  };
  g.window = { location: g.location, addEventListener() {}, dispatchEvent() {}, document: g.document };
  g.fetch = async (url: string, init?: RequestInit) => {
    sent.push((init?.method || 'GET') + ' ' + new URL(url, NODE).href);
    return new Response(JSON.stringify(answer), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  session = {
    ghii: 'alice@node-1', owner: 'alice', jwt: 'tok',
    fetch: async (path: string, init?: RequestInit) => (await g.fetch(NODE + path, init)).json(),
  };
  g.window.AIMEAT = { auth: { getSession: () => session } };
});

const DOTTED = ['/v1/a/../b', '/v1/a/./b', '/v1/%2e%2e/b', '/v1/.%2E/b', '/v1/a/..', '/v1/a\\..\\b', '/v1/a/.\t./b', '/v1/a/.. '];
const PLAIN = ['/v1/a/my.file.png', '/v1/a/...', '/v1/a/.hidden', '/v1/a?next=../b', '/v1/a#../b'];

describe('a path is sent as it is written, or not at all', () => {
  it('reads a dot part the way the node and its own pages do', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { hasDotSegment } = await import('../../src/static/sdk-libs/_core/node-path.js');
    // @ts-expect-error a browser module the node serves as it is, with no declaration file
    const { hasDotSegment: pageRule } = await import('../../public/js/api.js');
    for (const p of DOTTED) {
      expect(hasDotSegment(p), p).toBe(true);
      expect(serverRule(p), 'server ' + p).toBe(true);
      expect(pageRule(p), 'page ' + p).toBe(true);
    }
    for (const p of PLAIN) {
      expect(hasDotSegment(p), p).toBe(false);
      expect(serverRule(p), 'server ' + p).toBe(false);
      expect(pageRule(p), 'page ' + p).toBe(false);
    }
  });

  it('joins a path to the node, and refuses one that would name another host', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { nodeAddress } = await import('../../src/static/sdk-libs/_core/node-path.js');
    expect(nodeAddress('/v1/a', NODE)).toBe(NODE + '/v1/a');
    expect(nodeAddress('?q=1', NODE)).toBe(NODE + '?q=1');
    expect(nodeAddress('', NODE)).toBe(NODE);
    for (const p of ['@other.test/v1/a', '.other.test/v1/a', ':8443/v1/a', 'v1/a', '\t@other.test/v1/a']) {
      expect(() => nodeAddress(p, NODE), p).toThrow(expect.objectContaining(REFUSED));
    }
  });

  it('on a page whose node address is empty, a path of the page works and another host does not', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { nodeAddress } = await import('../../src/static/sdk-libs/_core/node-path.js');
    expect(nodeAddress('/v1/a', '')).toBe('/v1/a');
    expect(nodeAddress('v1/a', '')).toBe('v1/a');
    for (const p of ['//other.test/v1/a', '/\\other.test/v1/a', 'https://other.test/v1/a', '/\t/other.test/a']) {
      expect(() => nodeAddress(p, ''), p).toThrow(expect.objectContaining(REFUSED));
    }
  });
});

describe('the shared requests', () => {
  for (const name of ['_core/http.js', 'auth/http.js']) {
    it(`${name} sends a plain path with its token, and nothing for a dotted or a foreign one`, async () => {
      const { authApi } = await import(`../../src/static/sdk-libs/${name}`);
      await authApi('/v1/a/my.file.png', 'tok');
      expect(sent).toEqual([`GET ${NODE}/v1/a/my.file.png`]);
      await expect(authApi('/v1/a/../b', 'tok')).rejects.toMatchObject(REFUSED);
      await expect(authApi('@other.test/v1/a', 'tok')).rejects.toMatchObject(REFUSED);
      expect(sent).toHaveLength(1);
    });
  }

  it('publicFetch, which adds the session where the node asks for one, refuses a dotted address', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { publicFetch } = await import('../../src/static/sdk-libs/_core/public-fetch.js');
    expect((await publicFetch(NODE + '/v1/memory/alice/a.b')).status).toBe(200);
    await expect(publicFetch(NODE + '/v1/memory/alice/..')).rejects.toMatchObject(REFUSED);
    expect(sent).toHaveLength(1);
  });
});

describe('the session', () => {
  const part = (o: object) => Buffer.from(JSON.stringify(o)).toString('base64url');
  const jwt = `${part({ alg: 'none' })}.${part({ sub: 'alice', owner: 'alice', roles: ['owner'], exp: Math.floor(Date.now() / 1000) + 3600 })}.sig`;

  async function refusesForeign(s: any) {
    expect((await s.fetch('/v1/memory/a.b')).ok).toBe(true);
    for (const p of ['/v1/ext/../auth/refresh', '/v1/%2e%2e/x', '@other.test/v1/a', '.other.test/v1/a']) {
      await expect(s.fetch(p, { method: 'POST' }), p).rejects.toMatchObject(REFUSED);
    }
    return sent;
  }
  const onlyThePlainOne = [`GET ${NODE}/v1/memory/a.b`];

  it('session.fetch refuses a dotted path and a path to another host, and sends every other', async () => {
    const g = globalThis as any;
    g.localStorage = g.sessionStorage = g.window.localStorage = g.window.sessionStorage = { getItem: () => null, setItem() {}, removeItem() {} };
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { createSession } = await import('../../src/static/sdk-libs/auth/session.js');
    expect(await refusesForeign(createSession({ owner: 'alice', ghii: 'alice@node-1', jwt }))).toEqual(onlyThePlainOne);
  });

  it('so does the session an embedding page hands to an app', async () => {
    vi.doMock('../../src/static/sdk-libs/auth/app-frame.js', () => ({ parentAuth: async () => ({ jwt, nodeUrl: NODE }) }));
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const { parentSession } = await import('../../src/static/sdk-libs/auth/parent-session.js');
    expect(await refusesForeign(await parentSession(10))).toEqual(onlyThePlainOne);
    vi.doUnmock('../../src/static/sdk-libs/auth/app-frame.js');
  });
});

describe('AIMEAT.appSpace', () => {
  const lib = async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/app-space/index.js');
    return (globalThis as any).window.AIMEAT.appSpace;
  };

  it('refuses a file path with a dot part and sends nothing', async () => {
    const space = await lib();
    const path = '../../../../memory/notes';
    await expect(space.removeFile(path)).rejects.toMatchObject(REFUSED);
    await expect(space.upload(path, new Blob(['x']))).rejects.toMatchObject(REFUSED);
    expect(() => space.fileUrl(path)).toThrow(expect.objectContaining(REFUSED));
    expect(() => space.fileUrl('art/./ship.png')).toThrow(/art\/\.\/ship\.png/);
    expect(sent).toEqual([]);
  });

  it('refuses a key, a row space and a row id that are only dots', async () => {
    const space = await lib();
    for (const call of [() => space.get('..'), () => space.set('..', 1), () => space.remove('.'),
      () => space.rows('..').list(), () => space.rows('..').append({ a: 1 }), () => space.rows('scores').remove('..')]) {
      await expect(call()).rejects.toMatchObject(REFUSED);
    }
    expect(sent).toEqual([]);
  });

  it('works as before for a name that holds dots', async () => {
    const space = await lib();
    expect(space.fileUrl('art/ship.v2.png')).toBe(`${SPACE}/files/art/ship.v2.png`);
    await space.removeFile('art/old ship.png');
    await space.get('levels.one');
    await space.rows('scores').remove('row-1');
    expect(sent).toEqual([`DELETE ${SPACE}/files/art/old%20ship.png`, `GET ${SPACE}/keys/levels.one`, `DELETE ${SPACE}/rows/scores/row-1`]);
  });

  it('works as before for a name that holds a percent code, which is no dot part once it is encoded', async () => {
    const space = await lib();
    expect(space.fileUrl('art/%2e%2e')).toBe(`${SPACE}/files/art/%252e%252e`);
  });
});

describe('AIMEAT.storage', () => {
  const lib = async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    await import('../../src/static/sdk-libs/storage/index.js');
    return (globalThis as any).window.AIMEAT.storage;
  };

  it('refuses a key with a dot part and sends nothing', async () => {
    const storage = await lib();
    for (const key of ['photos/../../../auth/me', 'bot#alice@node-1/../../x', '/v1/pub/alice%40node-1/../../auth/me', '/v1/pub/alice%40node-1/%2e%2e/x']) {
      await expect(storage.viewUrl(key), key).rejects.toMatchObject(REFUSED);
    }
    await expect(storage.download('..')).rejects.toMatchObject(REFUSED);
    await expect(storage.metadata('.')).rejects.toMatchObject(REFUSED);
    await expect(storage.delete('..')).rejects.toMatchObject(REFUSED);
    expect(() => storage.publicUrl('..')).toThrow(expect.objectContaining(REFUSED));
    expect(sent).toEqual([]);
  });

  it('works as before for a key that holds dots, and for a picture on another site', async () => {
    const storage = await lib();
    expect(storage.publicUrl('photo.v2.jpg')).toBe(`${NODE}/v1/storage/photo.v2.jpg`);
    expect(await storage.viewUrl('photos/2026/a.jpg')).toBe('https://node.test/v1/download/t');
    expect(await storage.viewUrl('https://pictures.test/a/../b.png')).toBe('https://pictures.test/a/../b.png');
    expect(sent).toEqual([`GET ${NODE}/v1/pub/alice%40node-1/photos/2026/a.jpg?mode=handle`]);
  });
});
