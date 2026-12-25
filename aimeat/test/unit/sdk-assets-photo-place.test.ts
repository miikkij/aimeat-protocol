/**
 * @file test/unit/sdk-assets-photo-place.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description AIMEAT.assets.upload() stores a file as it is given. When that file is a photo that holds
 *   the place where it was taken, and everybody can read what was stored, the console says so once and
 *   names the call that stores a photo without its place. A private file, a photo with no place and a
 *   file that cannot be read say nothing, and no reading of a file makes an upload fail.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-assets-photo-place.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial (security review portion 57, decisions).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
const big = (n: number, size: number) => Array.from({ length: size }, (_, i) => (n >>> (8 * (size - 1 - i))) & 255);
/** A JPEG segment: its mark, its length and its content. */
const segment = (mark: number, body: number[]) => [0xff, mark, ...big(body.length + 2, 2), ...body];
const jpeg = (...segments: number[][]) => new Uint8Array([0xff, 0xd8, ...segments.flat(), 0xff, 0xda, 0, 2, 1, 2, 3, 0xff, 0xd9]);

type Rational = [number, number];
const HELSINKI = { lat: [[60, 1], [10, 1], [12, 1]] as Rational[], lon: [[24, 1], [56, 1], [30, 1]] as Rational[] };
/** An Exif segment, whose GPS part (when there is one) holds the given latitude and longitude. */
function exif(place: { lat?: Rational[]; lon?: Rational[] } | null, little = false): number[] {
  const num = (n: number, size: number) => (little ? big(n, size).reverse() : big(n, size));
  const entry = (tag: number, type: number, count: number, value: number) => [...num(tag, 2), ...num(type, 2), ...num(count, 4), ...num(value, 4)];
  const parts = [[2, place?.lat], [4, place?.lon]].filter(([, v]) => v) as Array<[number, Rational[]]>;
  const gpsAt = 8 + 2 + 12 + 4, valuesAt = gpsAt + 2 + parts.length * 12 + 4;
  const gps = place ? [...num(parts.length, 2), ...parts.flatMap(([tag, v], i) => entry(tag, 5, v.length, valuesAt + i * 24)), ...num(0, 4), ...parts.flatMap(([, v]) => v.flatMap(([a, b]) => [...num(a, 4), ...num(b, 4)]))] : [];
  const tiff = [...ascii(little ? 'II' : 'MM'), ...num(42, 2), ...num(8, 4), ...num(1, 2), ...(place ? entry(0x8825, 4, 1, gpsAt) : entry(0x0112, 3, 1, 1)), ...num(0, 4), ...gps];
  return segment(0xe1, [...ascii('Exif'), 0, 0, ...tiff]);
}
const xmp = (inside: string) => segment(0xe1, [...ascii('http://ns.adobe.com/xap/1.0/'), 0, ...ascii(`<x:xmpmeta><rdf:Description ${inside}</x:xmpmeta>`)]);
const file = (bytes: Uint8Array<ArrayBuffer>, name = 'cottage.jpg', type = 'image/jpeg') => new File([bytes], name, { type });
const PHOTO = jpeg(exif(HELSINKI));

let sent: Array<{ where: string; data: unknown }>;
let stored: string | undefined;
let warned: string[];

beforeEach(() => {
  const g = globalThis as any;
  sent = []; stored = 'public'; warned = [];
  g.location = { protocol: 'https:', origin: 'https://node.test', href: 'https://node.test/' };
  g.document = { querySelector: () => null, getElementById: () => null };
  g.window = { location: g.location, AIMEAT: {
    storage: { upload: async (data: unknown, o: any) => { sent.push({ where: 'storage', data }); return { key: o.key, size: 9, visibility: stored, versioned_url: '/v1/pub/alice%40node/' + o.key + '?v=1' }; } },
  } };
  vi.spyOn(console, 'warn').mockImplementation((...a: unknown[]) => { warned.push(a.join(' ')); });
});
afterEach(() => { vi.restoreAllMocks(); });

async function upload(data: unknown, opts: Record<string, unknown> = {}) {
  // @ts-expect-error a served library's ESM source, JSDoc-typed, with no declaration file
  const mod = await import('../../src/static/sdk-libs/assets/upload.js');
  return mod.upload(data as never, opts as never) as any;
}
/** What the console said about a place while the file was uploaded as public. */
async function said(data: unknown, opts: Record<string, unknown> = { visibility: 'public' }) {
  warned = [];
  await upload(data, opts);
  return warned.filter((w) => w.includes('picture.store'));
}

describe('a photo that holds the place where it was taken', () => {
  it('is stored as it is, and the console names the file, the place and the call that removes it', async () => {
    const photo = file(PHOTO);
    const put = await upload(photo, { app: 'ridge', visibility: 'public' });
    expect(sent).toEqual([{ where: 'storage', data: photo }]);
    expect(sent[0].data).toBe(photo);
    expect(put.url).toContain('cottage.jpg');
    expect(warned).toHaveLength(1);
    expect(warned[0]).toContain('"cottage.jpg"');
    expect(warned[0]).toMatch(/place where it was taken/);
    expect(warned[0]).toContain('AIMEAT.picture.store()');
  });

  it('is found in Exif of both byte orders, in XMP, behind other parts, and in base64 text', async () => {
    const at = 'exif:GPSLatitude="60,10.2N" exif:GPSLongitude="24,56.5E"/>';
    const el = '><exif:GPSLatitude>60,10.2N</exif:GPSLatitude><exif:GPSLongitude>24,56.5E</exif:GPSLongitude></rdf:Description>';
    const colours = segment(0xe2, new Array(60000).fill(7));
    for (const bytes of [jpeg(exif(HELSINKI, true)), jpeg(xmp(at)), jpeg(xmp(el)), jpeg(segment(0xe0, ascii('JFIF')), colours, colours, exif(HELSINKI))]) {
      expect(await said(file(bytes))).toHaveLength(1);
    }
    const text = Buffer.from(PHOTO).toString('base64');
    expect(await said(text, { key: 'k.jpg', visibility: 'public' })).toHaveLength(1);
    expect(await said('data:image/jpeg;base64,' + text, { key: 'k.jpg', visibility: 'public' })).toHaveLength(1);
  });

  it('is said when the node chose public itself, and when the file went to the app\'s own space', async () => {
    expect(await said(file(PHOTO), {})).toHaveLength(1);
    const A = (globalThis as any).window.AIMEAT;
    A.auth = { getSession: () => ({ jwt: 'x' }) };
    A.appSpace = { id: () => 'app_1', fileUrl: (p: string) => 'https://node.test/' + p, upload: async (_p: string, data: unknown) => { sent.push({ where: 'space', data }); return {}; } };
    expect(await said(file(PHOTO), {})).toHaveLength(1);
    expect(sent.map((s) => s.where)).toEqual(['storage', 'space']);
  });

  it('is not said of a file that not everybody can read', async () => {
    stored = 'private';
    expect(await said(file(PHOTO), { visibility: 'private' })).toEqual([]);
    stored = 'members';
    expect(await said(file(PHOTO), {})).toEqual([]);
    stored = undefined;
    expect(await said(file(PHOTO), { visibility: 'private' })).toEqual([]);
  });
});

describe('a file with no place in it', () => {
  it('says nothing, also when the camera left the place empty', async () => {
    const zero = [[0, 1], [0, 1], [0, 1]] as Rational[], none = [[0, 0], [0, 0], [0, 0]] as Rational[];
    for (const bytes of [jpeg(), jpeg(exif(null)), jpeg(exif({})), jpeg(exif({ lat: HELSINKI.lat })), jpeg(exif({ lat: zero, lon: zero })), jpeg(exif({ lat: none, lon: none })),
      jpeg(xmp('exif:GPSLatitudeRef="N" exif:GPSLatitude="" exif:GPSLongitude=""/>'))]) {
      expect(await said(file(bytes))).toEqual([]);
    }
    expect(await said(file(new Uint8Array(ascii('exif:GPSLatitude="1" exif:GPSLongitude="2"')), 'notes.txt', 'text/plain'))).toEqual([]);
  });

  it('is still found on the equator', async () => {
    expect(await said(file(jpeg(exif({ lat: [[0, 1], [0, 1], [0, 1]], lon: HELSINKI.lon }))))).toHaveLength(1);
  });
});

describe('a file that cannot be read', () => {
  it('is uploaded all the same, wherever it is cut or broken', async () => {
    for (let n = 0; n < PHOTO.length; n += 3) expect((await upload(file(PHOTO.slice(0, n)), { visibility: 'public' })).key).toContain('cottage.jpg');
    const wild = Uint8Array.from(PHOTO); wild.fill(0xff, 14);
    expect((await upload(file(wild), { visibility: 'public' })).key).toContain('cottage.jpg');
    const broken = { name: 'b.jpg', type: 'image/jpeg', size: 9, slice() { throw new Error('gone'); } };
    expect((await upload(broken, { visibility: 'public' })).key).toBe('b.jpg');
    expect((await upload('not base64 !', { key: 'k.jpg', visibility: 'public' })).key).toBe('k.jpg');
  });

  it('has only its first part read, however large it is', async () => {
    const asked: Array<[number, number]> = [];
    const huge = { name: 'huge.jpg', type: 'image/jpeg', size: 5e9, slice(a: number, b: number) { asked.push([a, b]); return new Blob([PHOTO]); } };
    expect(await said(huge)).toHaveLength(1);
    expect(asked).toHaveLength(1);
    expect(asked[0][1] - asked[0][0]).toBeLessThanOrEqual(1024 * 1024);
  });
});
