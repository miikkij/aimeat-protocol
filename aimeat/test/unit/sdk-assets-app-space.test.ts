/**
 * @file test/unit/sdk-assets-app-space.test.ts
 * @description AIMEAT.assets uses the app's own space (AIMEAT.appSpace) when the page has one, and
 *   every app without one loads exactly as before.
 *
 *   save() writes the manifest to the space key `assets` and upload() stores a file at
 *   `assets/<kind>/<file>` when the page names an app id and the signed-in person writes the space.
 *   A 401 or 403 from the space falls back to the old path: the publisher's public memory key
 *   `<app>.assets` and the publisher's storage. load() reads the space key first, then the
 *   publisher's public key, then the caller's own key, then the inline manifest.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-assets-app-space.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-25 — A file with a visibility other than public never goes to the space (security review portion 57).
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-09 — Initial (app space phase 5, item 5).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

const APP_ID = 'app_0193a6f0-0000-7000-8000-000000000001';

const IN_SPACE = {
  spec: 'aimeat.assets.manifest/v1', app: 'ridge', version: 7,
  images: { hero: { file: 'https://node.test/v1/apps/' + APP_ID + '/space/files/assets/images/hero.png' } },
};
const IN_MEMORY = {
  spec: 'aimeat.assets.manifest/v1', app: 'ridge', version: 3, base: '/v1/pub/alice%40node/ridge/',
  images: { hero: { file: 'hero.png' } },
};

let calls: string[] = [];
let session: unknown = null;
let spaceId: string | null = APP_ID;
let spaceValue: unknown = null;
let spaceGetError: string | null = null;
let spaceWriteError: string | null = null;
let publicValue: unknown = IN_MEMORY;
let probeStatus = 404;
let probeCode = 'NOT_FOUND';

const coded = (code: string) => Object.assign(new Error('refused ' + code), { code });

beforeEach(() => {
  calls = [];
  session = { jwt: 'alice-token' };
  spaceId = APP_ID;
  spaceValue = null;
  spaceGetError = null;
  spaceWriteError = null;
  publicValue = IN_MEMORY;
  probeStatus = 404;
  probeCode = 'NOT_FOUND';
  const g = globalThis as any;
  g.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://ridge.apps.node.test/' };
  g.document = {
    querySelector: () => null,
    getElementById: (id: string) => (id === 'aimeat-app-ref'
      ? { textContent: JSON.stringify({ owner: 'alice', app_id: 'ridge.html', stable_id: APP_ID }) } : null),
  };
  g.window = { location: g.location };
  g.fetch = async (url: string, init?: RequestInit) => {
    calls.push(`fetch ${url}${init && (init.headers as any)?.Authorization ? ' with-token' : ''}`);
    return {
      status: probeStatus, ok: probeStatus < 400,
      headers: { get: () => 'application/json' },
      json: async () => ({ ok: false, error: { code: probeCode } }),
    };
  };
  g.window.AIMEAT = {
    auth: { getSession: () => session },
    data: {
      getPublic: async (owner: string, key: string) => { calls.push(`getPublic ${owner} ${key}`); return publicValue; },
      get: async (key: string) => { calls.push(`get ${key}`); return null; },
      set: async (key: string, _v: unknown, o: any) => { calls.push(`data.set ${key} ${o && o.visibility}`); return { key }; },
    },
    storage: {
      upload: async (_f: unknown, o: any) => {
        calls.push(`storage.upload ${o.key}`);
        return { key: o.key, owner_gaii: 'alice@node', size: 4, versioned_url: '/v1/pub/alice%40node/' + o.key + '?v=1' };
      },
    },
    appSpace: {
      id: () => spaceId,
      get: async (key: string) => { calls.push(`space.get ${key}`); if (spaceGetError) throw coded(spaceGetError); return spaceValue; },
      set: async (key: string) => { calls.push(`space.set ${key}`); if (spaceWriteError) throw coded(spaceWriteError); return { version: 2 }; },
      upload: async (p: string, blob: Blob) => {
        calls.push(`space.upload ${p} ${blob.size}`);
        if (spaceWriteError) throw coded(spaceWriteError);
        return { path: p };
      },
      fileUrl: (p: string) => 'https://node.test/v1/apps/' + APP_ID + '/space/files/' + p,
    },
  };
});

async function lib(spec: Record<string, unknown> = {}) {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const mod = await import('../../src/static/sdk-libs/assets/library.js');
  return mod.library({ app: 'ridge', ...spec } as never) as any;
}

async function upload(file: unknown, opts: Record<string, unknown>) {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const mod = await import('../../src/static/sdk-libs/assets/upload.js');
  return mod.upload(file as never, opts as never) as any;
}

describe('save() and upload() use the app space when the page has one and the person writes it', () => {
  it('save() writes the manifest to the space key "assets", not to the person\'s memory', async () => {
    const l = await lib();
    l.add('images', 'hero', { file: 'hero.png' });
    const out = await l.save();
    expect(calls).toContain('space.set assets');
    expect(calls.some(c => c.startsWith('data.set'))).toBe(false);
    expect(out.where).toBe('space');
    expect(out.key).toBe('assets');
    expect(out.version).toBe(2);
  });

  it('save() says which parts the data map must declare public when a signed-out read is refused', async () => {
    probeStatus = 401;
    probeCode = 'AUTH_REQUIRED';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const out = await (await lib()).save();
    expect(out.public).toEqual({ keys: false, files: false });
    expect(out.declare).toEqual([
      { kind: 'keys', prefix: 'assets', audience: 'public' },
      { kind: 'files', prefix: 'assets/', audience: 'public' },
    ]);
    expect(String(warn.mock.calls[0]?.[0])).toMatch(/space\.parts/);
    // The probe is a plain read with no token: what a signed-out player gets.
    expect(calls.filter(c => c.startsWith('fetch ')).every(c => !c.endsWith('with-token'))).toBe(true);
    warn.mockRestore();
  });

  it('save() answers the parts as public, with nothing to declare, when the signed-out read is allowed', async () => {
    const out = await (await lib()).save();
    expect(out.public).toEqual({ keys: true, files: true });
    expect(out.declare).toBeUndefined();
  });

  it('upload() keeps a private file out of the space, whose assets folder everybody reads', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const put = await upload(new Blob(['save'], { type: 'image/png' }), { app: 'ridge', key: 'save.png', kind: 'images', visibility: 'private' });
    expect(calls.filter(c => c.includes('upload'))).toEqual(['storage.upload ' + put.key]);
    expect(warn.mock.calls.flat().join(' ')).toContain('stored as private');
    warn.mockRestore();
    calls = [];
    await upload(new Blob(['hero'], { type: 'image/png' }), { app: 'ridge', key: 'hero.png', kind: 'images', visibility: 'public' });
    expect(calls.filter(c => c.includes('upload'))).toEqual(['space.upload assets/images/hero.png 4']);
  });

  it('save() falls back to the public memory key on 403 from the space', async () => {
    spaceWriteError = 'FORBIDDEN';
    await (await lib()).save();
    expect(calls).toContain('space.set assets');
    expect(calls).toContain('data.set ridge.assets public');
  });

  it('save() falls back on 401 too, and a refusal that is not about the right to write is thrown', async () => {
    spaceWriteError = 'AUTH_REQUIRED';
    await (await lib()).save();
    expect(calls).toContain('data.set ridge.assets public');
    calls = [];
    spaceWriteError = 'QUOTA_EXCEEDED';
    await expect((await lib()).save()).rejects.toThrow(/QUOTA_EXCEEDED/);
    expect(calls.some(c => c.startsWith('data.set'))).toBe(false);
  });

  it('upload() stores the file in the space at assets/<kind>/<file> and answers the space address', async () => {
    const put = await upload(new Blob(['abcd'], { type: 'image/png' }), { app: 'ridge', kind: 'images' });
    expect(put.key).toMatch(/^assets\/images\/file-\d+$/);
    expect(calls).toContain('space.upload ' + put.key + ' 4');
    expect(put.url.startsWith('https://node.test/v1/apps/' + APP_ID + '/space/files/assets/images/')).toBe(true);
    expect(put.url).toMatch(/\?v=/);
    expect(put.bytes).toBe(4);
    expect(calls.some(c => c.startsWith('storage.upload'))).toBe(false);
  });

  it('upload() keeps a File\'s name and takes base64 text as bytes', async () => {
    const named = Object.assign(new Blob(['abcd'], { type: 'image/png' }), { name: 'hero.png' });
    const put = await upload(named, { app: 'ridge', kind: 'images' });
    expect(put.key).toBe('assets/images/hero.png');
    const text = await upload('AAAA', { app: 'ridge', kind: 'data', key: 'campaign.json', mime_type: 'application/json' });
    expect(text.key).toBe('assets/data/campaign.json');
    expect(calls).toContain('space.upload assets/data/campaign.json 3');
  });

  it('upload() falls back to the publisher\'s storage on 403 from the space', async () => {
    spaceWriteError = 'FORBIDDEN';
    const named = Object.assign(new Blob(['abcd'], { type: 'image/png' }), { name: 'hero.png' });
    const put = await upload(named, { app: 'ridge', kind: 'images' });
    expect(calls).toEqual(['space.upload assets/images/hero.png 4', 'storage.upload ridge/images/hero.png']);
    expect(put.url).toBe('/v1/pub/alice%40node/ridge/images/hero.png?v=1');
  });
});

describe('load() reads the space first and falls through in order', () => {
  it('the space key "assets" wins, and nothing else is read', async () => {
    spaceValue = IN_SPACE;
    const m = await (await lib()).load();
    expect(calls).toEqual(['space.get assets']);
    expect(m.version).toBe(7);
  });

  it('a space without the key falls to the publisher\'s public key', async () => {
    const m = await (await lib()).load();
    expect(calls).toEqual(['space.get assets', 'getPublic alice ridge.assets']);
    expect(m.version).toBe(3);
  });

  it('a space part that is not public falls through without a warning', async () => {
    session = null;
    spaceGetError = 'AUTH_REQUIRED';
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const m = await (await lib()).load();
    expect(calls).toEqual(['space.get assets', 'getPublic alice ridge.assets']);
    expect(m.version).toBe(3);
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('no space record and no public record: the caller\'s own key, then the inline manifest', async () => {
    publicValue = null;
    const m = await (await lib({ manifest: { app: 'ridge', images: { coin: 'coin.png' } } })).load();
    expect(calls).toEqual(['space.get assets', 'getPublic alice ridge.assets', 'get ridge.assets']);
    expect(m.images.coin).toBeTruthy();
  });
});

describe('a page without an app space behaves exactly as before', () => {
  it('no app id: load, save and upload never touch the space', async () => {
    spaceId = null;
    const l = await lib();
    await l.load();
    await l.save();
    await upload(Object.assign(new Blob(['abcd']), { name: 'hero.png' }), { app: 'ridge', kind: 'images' });
    expect(calls).toEqual(['getPublic alice ridge.assets', 'data.set ridge.assets public', 'storage.upload ridge/images/hero.png']);
  });

  it('no AIMEAT.appSpace on the page: the same', async () => {
    delete (globalThis as any).window.AIMEAT.appSpace;
    const l = await lib();
    await l.load();
    await l.save();
    expect(calls).toEqual(['getPublic alice ridge.assets', 'data.set ridge.assets public']);
  });

  it('signed out: save() and upload() do not try the space', async () => {
    session = null;
    await expect((await lib()).save()).resolves.toBeTruthy();
    expect(calls.some(c => c.startsWith('space.set'))).toBe(false);
  });
});
