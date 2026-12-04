/**
 * @file test/unit/catalogue-pictures.test.ts
 * @description The app catalogue's pictures served from this node (services/packages/catalogue/
 *   catalogue-pictures.ts): only an address the repository's catalogue names, only a raster picture
 *   by its type and its bytes, at most 5 MB, kept a day, a refusal kept a minute.
 * @usage pnpm exec vitest run test/unit/catalogue-pictures.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-04 — The repository mock answers the signed listing too (fetchPrivateListing): the
 *     setup no longer matched the code once a private package's pictures were served. A private entry's picture.
 *   v1.0.0 — 2026-12-04 — Initial (the app page of the app catalogue).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

const ENTRY = {
    group_id: 'lattice::member', name: 'lattice', version: 'v1', published_at: '', changelog: '', description: '', category: '',
    parts: [], price: null,
    catalog: {
        name: { en: 'Lattice' }, summary: { en: 'Sheets' }, audience: ['person'], requires: [],
        screenshots: [
            { src: 'https://pics.example/a.png', form: 'desktop' },
            { src: 'https://pics.example/b.svg', form: 'phone' },
            { src: 'http://pics.example/c.png', form: 'phone' },
        ],
    },
};

/** A private package the repository serves this node: listed in its signed listing, not the public catalogue. */
const PRIVATE = {
    ...ENTRY, group_id: 'pilot::author', distribution: { source: 'distributed', updates_until: null },
    catalog: { ...ENTRY.catalog, screenshots: [{ src: 'https://pics.example/pilot.png', form: 'desktop' }] },
};

vi.mock('../../src/services/packages/catalogue/default-repository.js', () => ({
    fetchCatalogue: vi.fn(async () => ({ ok: true, repository: { url: 'https://repo.example', nodeId: 'r', publicKey: 'k' }, entries: [ENTRY] })),
    fetchPrivateListing: vi.fn(async () => ({ ok: true, entries: [PRIVATE] })),
}));

const { cataloguePicture, forgetPictures, sniffPicture, PICTURE_MAX_BYTES } = await import('../../src/services/packages/catalogue/catalogue-pictures.js');

const deps = { storage: {} as Storage, config: { federationTimeoutMs: 1000 } as AimeatConfig };
const PNG = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(32)]);
const answer = (body: Buffer | string, type: string, status = 200) => new Response(body, { status, headers: { 'content-type': type } });

describe('catalogue pictures', () => {
    beforeEach(() => forgetPictures());

    it('serves a PNG the catalogue names and fetches it once in a day', async () => {
        const fetcher = vi.fn(async () => answer(PNG, 'image/png'));
        const first = await cataloguePicture(deps, 'lattice::member', 0, { now: 1000, fetcher });
        expect(first.ok && first.type).toBe('image/png');
        expect(fetcher).toHaveBeenCalledWith('https://pics.example/a.png', expect.anything());
        const again = await cataloguePicture(deps, 'lattice::member', 0, { now: 1000 + 60 * 60_000, fetcher });
        expect(again.ok).toBe(true);
        expect(fetcher).toHaveBeenCalledTimes(1);
        await cataloguePicture(deps, 'lattice::member', 0, { now: 1000 + 25 * 60 * 60_000, fetcher });
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('refuses an SVG, and bytes that are no picture under a picture type', async () => {
        const svg = await cataloguePicture(deps, 'lattice::member', 1, { fetcher: async () => answer('<svg onload="x()"/>', 'image/svg+xml') });
        expect(!svg.ok && svg.code).toBe('PICTURE_NOT_IMAGE');
        forgetPictures();
        const lie = await cataloguePicture(deps, 'lattice::member', 0, { fetcher: async () => answer('<svg onload="x()"/>', 'image/png') });
        expect(!lie.ok && lie.code).toBe('PICTURE_NOT_IMAGE');
    });

    it('refuses a picture over the limit', async () => {
        const big = Buffer.concat([PNG, Buffer.alloc(PICTURE_MAX_BYTES)]);
        const r = await cataloguePicture(deps, 'lattice::member', 0, { fetcher: async () => answer(big, 'image/png') });
        expect(!r.ok && r.code).toBe('PICTURE_TOO_LARGE');
    });

    it('serves the picture of a private package the signed listing names', async () => {
        const fetcher = vi.fn(async () => answer(PNG, 'image/png'));
        const r = await cataloguePicture(deps, 'pilot::author', 0, { fetcher });
        expect(r.ok).toBe(true);
        expect(fetcher).toHaveBeenCalledWith('https://pics.example/pilot.png', expect.anything());
    });

    it('fetches nothing for an entry or a number the catalogue does not name, or an address that is not https', async () => {
        const fetcher = vi.fn(async () => answer(PNG, 'image/png'));
        for (const [g, n] of [['ghost::x', 0], ['lattice::member', 7], ['lattice::member', 2]] as const) {
            const r = await cataloguePicture(deps, g, n, { fetcher });
            expect(!r.ok && r.status).toBe(404);
        }
        expect(fetcher).not.toHaveBeenCalled();
    });

    it('keeps a refusal a minute, then asks again', async () => {
        const fetcher = vi.fn(async () => answer('gone', 'text/plain', 503));
        const r = await cataloguePicture(deps, 'lattice::member', 0, { now: 0, fetcher });
        expect(!r.ok && r.code).toBe('PICTURE_UNREACHABLE');
        await cataloguePicture(deps, 'lattice::member', 0, { now: 30_000, fetcher });
        expect(fetcher).toHaveBeenCalledTimes(1);
        await cataloguePicture(deps, 'lattice::member', 0, { now: 61_000, fetcher });
        expect(fetcher).toHaveBeenCalledTimes(2);
    });

    it('knows the five raster types by their first bytes', () => {
        expect(sniffPicture(PNG)).toBe('image/png');
        expect(sniffPicture(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe('image/jpeg');
        expect(sniffPicture(Buffer.from('RIFF\0\0\0\0WEBPVP8 ', 'latin1'))).toBe('image/webp');
        expect(sniffPicture(Buffer.from('GIF89a', 'latin1'))).toBe('image/gif');
        expect(sniffPicture(Buffer.from('\0\0\0\x1cftypavif', 'latin1'))).toBe('image/avif');
        expect(sniffPicture(Buffer.from('<?xml version="1.0"?><svg/>'))).toBeNull();
    });
});
