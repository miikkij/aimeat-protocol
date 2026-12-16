/**
 * @file test/unit/sdk-assets-library-public.test.ts
 * @description AIMEAT.assets.library() gives every player the publisher's manifest, and the
 *   manifest has a place for the game's own JSON data.
 *
 *   load() used to read with AIMEAT.data.get(), which throws for a player who is signed out and
 *   reads the PLAYER's own key for one who is signed in, so every player but the publisher got the
 *   inline manifest or an empty library. It now reads the publisher's public record first, the
 *   owner coming from the #aimeat-app-ref block the node writes into a served page. A published game
 *   had put 1.4 MB of campaign JSON into its page because the manifest had no kind for it; `data`
 *   is that kind, and toPack() hands it to Phaser as json.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-assets-library-public.test.ts
 * @version-history
 *   v1.0.1 — 2026-12-16 — Types follow the current code (check:test-types back to its baseline).
 *   v1.0.0 — 2026-12-08 — Initial (wish-pelien-sis-lt-kaikille-assets-luettelo-pelidata-tulostaulu-y).
 */
import { describe, it, expect, beforeEach } from 'vitest';

const PUBLISHED = {
  spec: 'aimeat.assets.manifest/v1', app: 'ridge', version: 3, base: '/v1/pub/alice%40node/ridge/',
  images: { hero: { file: 'hero.png' } },
  data: { campaign: { file: 'data/campaign.json' } },
  texts: { en: { start: 'Press start' } },
};

let calls: string[] = [];
let session: unknown = null;
let refBlock: string | null = null;

beforeEach(() => {
  calls = [];
  session = null;
  refBlock = JSON.stringify({ owner: 'alice', app_id: 'ridge.html' });
  const g = globalThis as any;
  g.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://ridge.apps.node.test/' };
  g.document = {
    querySelector: () => null,
    getElementById: (id: string) => (id === 'aimeat-app-ref' && refBlock !== null ? { textContent: refBlock } : null),
  };
  g.window = { location: g.location };
  g.window.AIMEAT = {
    auth: { getSession: () => session },
    data: {
      getPublic: async (owner: string, key: string) => { calls.push(`getPublic ${owner} ${key}`); return owner === 'alice' ? PUBLISHED : null; },
      get: async (key: string) => {
        calls.push(`get ${key}`);
        if (!session) throw new Error('Not logged in. Call AIMEAT.auth.login() first.');
        return null;
      },
    },
  };
});

async function lib(spec: Record<string, unknown> = {}) {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const mod = await import('../../src/static/sdk-libs/assets/library.js');
  return mod.library({ app: 'ridge', ...spec } as never) as any;
}

describe('every player reads the publisher\'s manifest', () => {
  it('a player who is signed out gets it, with no read that needs a session', async () => {
    const l = await lib();
    const m = await l.load();
    expect(calls).toEqual(['getPublic alice ridge.assets']);
    expect(m.version).toBe(3);
    expect(l.url('hero')).toContain('/v1/pub/alice%40node/ridge/hero.png');
  });

  it('a signed-in player who is not the publisher gets the publisher\'s, not an empty one of their own', async () => {
    session = { jwt: 'bob-token' };
    const m = await (await lib()).load();
    expect(calls[0]).toBe('getPublic alice ridge.assets');
    expect(m.images.hero).toBeTruthy();
  });

  it('the owner named in the spec wins over the page', async () => {
    const l = await lib({ owner: 'carol' });
    expect(l.owner).toBe('carol');
    await l.load();
    expect(calls[0]).toBe('getPublic carol ridge.assets');
  });

  it('before the first save, the publisher reads their own record; with nothing anywhere, the inline manifest', async () => {
    refBlock = null;
    session = { jwt: 'alice-token' };
    const l = await lib({ manifest: { app: 'ridge', images: { coin: 'coin.png' } } });
    const m = await l.load();
    expect(calls).toEqual(['get ridge.assets']);
    expect(m.images.coin).toBeTruthy();
  });
});

describe('the game\'s own data', () => {
  it('is a kind of its own, handed to Phaser as json', async () => {
    const l = await lib();
    await l.load();
    expect(l.list('data').map((r: any) => r.key)).toEqual(['campaign']);
    expect(l.toPack().json.campaign).toContain('/v1/pub/alice%40node/ridge/data/campaign.json');
  });

  it('json(name) fetches and parses one file for a page without Phaser', async () => {
    const asked: string[] = [];
    (globalThis as any).fetch = async (url: string) => { asked.push(url); return { ok: true, status: 200, json: async () => ({ chapters: 12 }) }; };
    const l = await lib();
    await l.load();
    expect(await l.json('campaign')).toEqual({ chapters: 12 });
    expect(asked[0]).toContain('data/campaign.json');
    await expect(l.json('nothing')).rejects.toThrow(/no data entry/);
  });

  it('refuses the JSON itself as a data: address, and reads a record written before the kind existed', async () => {
    // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
    const mod = await import('../../src/static/sdk-libs/assets/manifest.js');
    expect(() => mod.manifest({ app: 'ridge', data: { campaign: 'data:application/json;base64,e30=' } } as never)).toThrow(/data: URI/);
    const old = mod.manifest({ app: 'ridge', images: { hero: 'hero.png' } } as never) as any;
    expect(old.data).toEqual({});
    expect(mod.KINDS).toContain('data');
  });
});
