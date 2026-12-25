/**
 * @file test/unit/sdk-picture.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat-picture (src/static/sdk-libs/picture/): a picture picked or taken, made
 *   smaller, encoded again through a canvas so no location data is left, and stored through
 *   aimeat-storage. The browser parts (createImageBitmap, the canvas, the file field, the storage
 *   library) are stubs that record their calls, so each case proves what the library asked of them:
 *   the size drawn, the steps tried, the type chosen and the exact bytes sent to storage.
 * @usage cd aimeat && pnpm exec vitest run test/unit/sdk-picture.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-25 — A photo the browser cannot read is not stored as public (security review
 *     portion 57, decisions).
 *   v1.1.0 — 2026-12-25 — store() given a picture shrink() did not make: encoded again, or stored as it
 *     is where that would lose it or where the app asks for it (security review portion 57).
 *   v1.0.0 — 2026-12-20 — Initial (wish-kirjasto-kuvan-ottoon-pienennykseen-ja-tallennukseen).
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { installGlobals } from './phaser-stub.mjs';

/** The browser globals the stub DOM (installGlobals) puts in place; the test program has no DOM lib. */
declare const window: any;

// The library is plain JavaScript with no declaration files, so its modules are loaded by a path
// the compiler does not resolve.
const LIB = '../../src/static/sdk-libs/';

let restore: any;
let doc: any;
let S: any;
let ST: any;
let PK: any;
let TK: any;
let PV: any;

/** One encode the canvas stub was asked for. */
type Attempt = { width: number; height: number; type: string; quality: number; blob: Blob };

/** The canvas stub's record and settings for one case. */
type CanvasRig = {
  draws: any[][];
  fills: number;
  attempts: Attempt[];
  /** The byte size toBlob answers for a canvas size, type and quality. */
  sizeOf: (w: number, h: number, type: string, q: number) => number;
  /** The alpha value every pixel getImageData answers. */
  alpha: number;
};

let rig: CanvasRig;

/** A canvas whose drawImage records its arguments and whose toBlob answers a Blob of a set size. */
function makeCanvas() {
  const canvas: any = { width: 300, height: 150 };
  const ctx: any = {
    fillStyle: '',
    imageSmoothingEnabled: false,
    imageSmoothingQuality: 'low',
    clearRect() {},
    fillRect() { rig.fills++; },
    drawImage(...args: any[]) { rig.draws.push(args); },
    getImageData(_x: number, _y: number, w: number, h: number) {
      const data = new Uint8ClampedArray(w * h * 4);
      for (let i = 3; i < data.length; i += 4) data[i] = rig.alpha;
      return { data };
    },
  };
  canvas.getContext = (kind: string) => (kind === '2d' ? ctx : null);
  canvas.toBlob = (cb: (b: Blob | null) => void, type: string, quality: number) => {
    const blob = new Blob([new Uint8Array(rig.sizeOf(canvas.width, canvas.height, type, quality))], { type });
    rig.attempts.push({ width: canvas.width, height: canvas.height, type, quality, blob });
    setTimeout(() => cb(blob), 0);
  };
  return canvas;
}

/** A decoded picture of the given size; the options of each decode are recorded. */
function decodes(width: number, height: number) {
  const calls: any[] = [];
  const bitmap = { width, height, closed: false, close() { this.closed = true; } };
  (globalThis as any).createImageBitmap = vi.fn(async (file: any, opts: any) => { calls.push([file, opts]); return bitmap; });
  return { calls, bitmap };
}

/** A file of a type, with some bytes standing for the original (EXIF and all). */
function fileOf(type: string, name = 'photo') {
  return new File([new Uint8Array(5000).fill(7)], name, { type });
}

/** aimeat-storage stand-in: upload records what it got and answers as the presigned PUT does. */
function storageStub() {
  const uploads: Array<{ data: any; opts: any }> = [];
  window.AIMEAT.storage = {
    uploads,
    async upload(data: any, opts: any) {
      uploads.push({ data, opts });
      return { key: opts.key, size: data.size, mime_type: opts.mime_type, embed_url: 'http://localhost:40050/v1/pub/alice@stub-node/' + opts.key, versioned_url: 'http://localhost:40050/v1/pub/alice@stub-node/' + opts.key + '?v=1' };
    },
    publicUrl: (k: string) => 'http://localhost:40050/v1/storage/' + k,
  };
  return uploads;
}

beforeAll(async () => {
  restore = installGlobals({ motion: 'less' });
  doc = restore.document;
  const realCreate = doc.createElement.bind(doc);
  doc.createElement = (tag: string) => (String(tag).toLowerCase() === 'canvas' ? makeCanvas() : realCreate(tag));
  S = await import(LIB + 'picture/shrink.js');
  ST = await import(LIB + 'picture/store.js');
  PK = await import(LIB + 'picture/pick.js');
  TK = await import(LIB + 'picture/take.js');
  PV = await import(LIB + 'picture/preview.js');
  await import(LIB + 'picture/index.js');
});
afterAll(() => { delete (globalThis as any).createImageBitmap; restore(); });
afterEach(() => { vi.restoreAllMocks(); window.AIMEAT.storage = undefined; window.AIMEAT.id = undefined; });

function freshRig(over: Partial<CanvasRig> = {}) {
  rig = { draws: [], fills: 0, attempts: [], sizeOf: () => 1000, alpha: 255, ...over };
}

describe('AIMEAT.picture namespace', () => {
  it('attaches with its version and the six calls', () => {
    const p = window.AIMEAT.picture;
    expect(p.version).toBe('1.0.0');
    for (const k of ['pick', 'shrink', 'store', 'take', 'preview', 'revoke']) expect(typeof p[k]).toBe('function');
  });
});

describe('shrink', () => {
  it('holds the long side to maxSide with the aspect kept, decoding with the orientation applied', async () => {
    freshRig();
    const { calls, bitmap } = decodes(4000, 3000);
    const r = await S.shrink(fileOf('image/jpeg'), { maxSide: 1600 });
    expect(calls[0][1]).toEqual({ imageOrientation: 'from-image' });
    const last = rig.draws[rig.draws.length - 1];
    expect(last).toEqual([bitmap, 0, 0, 1600, 1200]);
    expect(r).toMatchObject({ width: 1600, height: 1200, type: 'image/jpeg', scaled: true, original: { width: 4000, height: 3000, bytes: 5000, type: 'image/jpeg' } });
    expect(bitmap.closed).toBe(true);
  });

  it('holds a portrait picture by its height', async () => {
    freshRig();
    decodes(3000, 4500);
    const r = await S.shrink(fileOf('image/jpeg'), { maxSide: 1200 });
    expect([r.width, r.height]).toEqual([800, 1200]);
  });

  it('never makes a small picture larger, and still encodes it again', async () => {
    freshRig();
    decodes(640, 480);
    const file = fileOf('image/jpeg');
    const r = await S.shrink(file);
    expect([r.width, r.height, r.scaled]).toEqual([640, 480, false]);
    expect(rig.attempts.length).toBe(1);
    expect(r.blob).toBe(rig.attempts[0].blob);
    expect(r.blob).not.toBe(file);
  });

  it('lowers the quality first, then the side by 0.8, until the blob fits', async () => {
    // bytes = pixels x quality: 1600x1200 is too large at every quality; 1280x960 fits at 0.65.
    freshRig({ sizeOf: (w, h, _t, q) => Math.round(w * h * q) });
    decodes(4000, 3000);
    const r = await S.shrink(fileOf('image/jpeg'), { maxSide: 1600, maxBytes: Math.round(1280 * 960 * 0.65) });
    expect(rig.attempts.map(a => [a.width, a.quality])).toEqual([
      [1600, 0.85], [1600, 0.75], [1600, 0.65], [1600, 0.55],
      [1280, 0.85], [1280, 0.75], [1280, 0.65],
    ]);
    expect([r.width, r.height]).toEqual([1280, 960]);
    expect(r.bytes).toBeLessThanOrEqual(Math.round(1280 * 960 * 0.65));
    expect(r.blob).toBe(rig.attempts[rig.attempts.length - 1].blob);
  });

  it('stops before a side under 320 px and answers the smallest attempt', async () => {
    freshRig({ sizeOf: () => 2_000_000 - rig.attempts.length });
    decodes(500, 400);
    const r = await S.shrink(fileOf('image/jpeg'), { maxBytes: 10 });
    const sides = [...new Set(rig.attempts.map(a => a.width))];
    expect(sides).toEqual([500, 400, 320]);
    expect(Math.min(...sides)).toBeGreaterThanOrEqual(320);
    expect(r.blob).toBe(rig.attempts[rig.attempts.length - 1].blob);
  });

  it('keeps a png with transparency as png, with one attempt per side', async () => {
    freshRig({ alpha: 0 });
    decodes(800, 600);
    const r = await S.shrink(fileOf('image/png'));
    expect(r.type).toBe('image/png');
    expect(rig.attempts.every(a => a.type === 'image/png')).toBe(true);
    expect(rig.fills).toBe(0);
  });

  it('turns an opaque png and a jpeg photo into jpeg on a white background', async () => {
    freshRig({ alpha: 255 });
    decodes(800, 600);
    expect((await S.shrink(fileOf('image/png'))).type).toBe('image/jpeg');
    expect(rig.fills).toBeGreaterThan(0);
    freshRig({ alpha: 0 });
    decodes(800, 600);
    expect((await S.shrink(fileOf('image/jpeg'))).type).toBe('image/jpeg');
  });

  it('encodes to the type the caller asks', async () => {
    freshRig();
    decodes(800, 600);
    const r = await S.shrink(fileOf('image/jpeg'), { type: 'image/webp', quality: 0.7 });
    expect(r.type).toBe('image/webp');
    expect(rig.attempts[0]).toMatchObject({ type: 'image/webp', quality: 0.7 });
  });

  it('refuses a file that is not a picture with NOT_AN_IMAGE', async () => {
    freshRig();
    decodes(10, 10);
    await expect(S.shrink(new File(['hello'], 'a.txt', { type: 'text/plain' }))).rejects.toMatchObject({ code: 'NOT_AN_IMAGE' });
    await expect(S.shrink('not a blob')).rejects.toMatchObject({ code: 'NOT_AN_IMAGE' });
  });

  it('answers DECODE_FAILED when the browser cannot decode the picture', async () => {
    freshRig();
    (globalThis as any).createImageBitmap = vi.fn(async () => { throw new Error('broken'); });
    const OldImage = (globalThis as any).Image;
    (globalThis as any).Image = class { onerror: any; set src(_v: string) { setTimeout(() => this.onerror(), 0); } };
    try {
      await expect(S.shrink(fileOf('image/jpeg'))).rejects.toMatchObject({ code: 'DECODE_FAILED' });
    } finally {
      (globalThis as any).Image = OldImage;
    }
  });
});

describe('store', () => {
  it('throws STORAGE_NOT_LOADED naming the library when aimeat-storage is missing', async () => {
    const err = await ST.store(new Blob(['x'], { type: 'image/jpeg' })).catch((e: any) => e);
    expect(err.code).toBe('STORAGE_NOT_LOADED');
    expect(err.message).toContain('/v1/libs/aimeat-storage.js');
  });

  it('stores under pictures/<date>/<uuid>.jpg, private, and answers key, url and bytes', async () => {
    const uploads = storageStub();
    const blob = new Blob([new Uint8Array(1234)], { type: 'image/jpeg' });
    const s = await ST.store(blob);
    expect(uploads[0].data).toBe(blob);
    expect(uploads[0].opts.visibility).toBe('private');
    expect(s.key).toMatch(/^pictures\/\d{4}-\d{2}-\d{2}\/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jpg$/);
    const d = new Date();
    const day = d.getFullYear() + '-' + String(d.getMonth() + 1).padStart(2, '0') + '-' + String(d.getDate()).padStart(2, '0');
    expect(s.key.split('/')[1]).toBe(day);
    expect(s).toMatchObject({ bytes: 1234, url: expect.stringContaining('?v=1') });
  });

  it('takes the id from AIMEAT.id(), the extension from the type, and a name in place of the id', async () => {
    storageStub();
    window.AIMEAT.id = () => 'abc123';
    expect((await ST.store(new Blob(['x'], { type: 'image/webp' }))).key).toMatch(/^pictures\/\d{4}-\d{2}-\d{2}\/abc123\.webp$/);
    expect((await ST.store(new Blob(['x'], { type: 'image/png' }), { name: 'My receipt.HEIC' })).key).toMatch(/\/My-receipt\.png$/);
    expect((await ST.store(new Blob(['x'], { type: 'image/png' }), { key: 'own/k.png', visibility: 'public' })).key).toBe('own/k.png');
    expect(window.AIMEAT.storage.uploads[2].opts.visibility).toBe('public');
  });
});

describe('store with a picture that shrink() did not make', () => {
  /** A file that starts with the given bytes and names a place after them. */
  const starting = (bytes: number[], type: string) => new File([new Uint8Array(bytes), 'Exif GPS 60.17 24.94'], 'p', { type });
  const ascii = (s: string) => [...s].map((c) => c.charCodeAt(0));
  /** The first bytes of a still picture of each type. */
  const SIGNATURE: Record<string, number[]> = {
    'image/jpeg': [0xff, 0xd8, 0xff, 0xe1], 'image/png': [0x89, ...ascii('PNG'), 13, 10, 26, 10],
    'image/webp': [...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBPVP8 ')], 'image/heic': [0, 0, 0, 24, ...ascii('ftypheic')],
  };
  /** A photo of 5000 bytes, labelled as its bytes say or with another label. */
  const photoOf = (type: string, label = type) => new File([new Uint8Array(SIGNATURE[type]), new Uint8Array(5000 - SIGNATURE[type].length)], 'p', { type: label });
  /** A browser that reads the picture neither as a bitmap nor in an img element, which answers error. */
  const undecodable = () => {
    (globalThis as any).createImageBitmap = vi.fn(async () => { throw new Error('cannot decode'); });
    (globalThis as any).Image = class { onerror: any; set src(_v: string) { setTimeout(() => this.onerror(), 0); } };
  };
  let image: any;
  beforeEach(() => { image = (globalThis as any).Image; });
  afterEach(() => { (globalThis as any).Image = image; });

  it('encodes a picked photo again before it is stored, at its own pixel size', async () => {
    freshRig({ sizeOf: () => 4321 });
    const { calls } = decodes(4000, 3000);
    const uploads = storageStub();
    const photo = photoOf('image/jpeg');
    const s = await ST.store(photo, { visibility: 'public' });
    expect(calls).toHaveLength(1);
    expect(uploads[0].data).toBe(rig.attempts[0].blob);
    expect(uploads[0].data).not.toBe(photo);
    expect(uploads[0].opts).toMatchObject({ visibility: 'public', mime_type: 'image/jpeg' });
    expect(rig.attempts.map((a) => [a.width, a.height])).toEqual([[4000, 3000]]);
    expect(s).toMatchObject({ bytes: 4321, encoded: true });
  });

  it('keeps the type, so a key with its extension still names the file right', async () => {
    freshRig({ alpha: 255 });
    decodes(800, 600);
    const uploads = storageStub();
    for (const type of ['image/png', 'image/webp', 'image/jpeg']) await ST.store(photoOf(type), { key: 'k' });
    expect(uploads.map((u) => u.opts.mime_type)).toEqual(['image/png', 'image/webp', 'image/jpeg']);
    expect(rig.attempts).toHaveLength(3);
  });

  it('encodes a photo with a wrong or missing label too', async () => {
    freshRig();
    decodes(800, 600);
    const uploads = storageStub();
    for (const label of ['application/octet-stream', '']) {
      const s = await ST.store(photoOf('image/jpeg', label));
      expect(s.encoded).toBe(true);
      expect(s.key).toMatch(/\.jpg$/);
    }
    expect(uploads.map((u) => u.opts.mime_type)).toEqual(['image/jpeg', 'image/jpeg']);
  });

  it('holds a very large picture to 4096 pixels, which every browser can draw', async () => {
    freshRig();
    decodes(8192, 6144);
    storageStub();
    await ST.store(photoOf('image/jpeg'));
    expect(rig.attempts.map((a) => [a.width, a.height])).toEqual([[4096, 3072]]);
  });

  it('sends the blob of shrink() as it is, given alone or as the whole result', async () => {
    freshRig();
    decodes(800, 600);
    const uploads = storageStub();
    const r = await S.shrink(fileOf('image/jpeg'));
    const whole = await ST.store(r);
    const alone = await ST.store(r.blob);
    expect(uploads.map((u) => u.data)).toEqual([r.blob, r.blob]);
    expect(rig.attempts).toHaveLength(1);
    expect(whole).toMatchObject({ width: 800, height: 600, encoded: true });
    expect(alone.encoded).toBe(true);
  });

  it('answers the size it stored when a result carries another blob', async () => {
    freshRig();
    decodes(8192, 6144);
    storageStub();
    expect(await ST.store({ blob: photoOf('image/jpeg'), width: 8192, height: 6144 })).toMatchObject({ width: 4096, height: 3072 });
  });

  it('keepOriginal stores the original bytes, and the answer says so', async () => {
    freshRig();
    const { calls } = decodes(800, 600);
    const uploads = storageStub();
    const photo = photoOf('image/jpeg');
    expect((await ST.store(photo, { keepOriginal: true })).encoded).toBe(false);
    expect(uploads[0].data).toBe(photo);
    expect(calls).toHaveLength(0);
  });

  it('stores a drawing and a moving picture as they are, so nothing of them is lost', async () => {
    freshRig();
    const { calls } = decodes(800, 600);
    const uploads = storageStub();
    const files = [
      new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'logo.svg', { type: 'image/svg+xml' }),
      fileOf('image/gif'),
      starting([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBPVP8X'), 10, 0, 0, 0, 0x02], 'image/webp'),
      starting([0x89, ...ascii('PNG'), 13, 10, 26, 10, 0, 0, 0, 1, ...ascii('IHDR'), 1, 0, 0, 0, 0, 0, 0, 0, 8, ...ascii('acTL'), 0, 0, 0, 0], 'image/png'),
      starting([0, 0, 0, 24, ...ascii('ftypavis')], 'image/avif'),
    ];
    for (const f of files) expect((await ST.store(f)).encoded).toBe(false);
    expect(uploads.map((u) => u.data)).toEqual(files);
    for (const [i, f] of files.entries()) expect(uploads[i].data).toBe(f);
    expect(calls).toHaveLength(0);
  });

  it('a still webp and a still png are encoded again', async () => {
    freshRig();
    decodes(800, 600);
    storageStub();
    const webp = starting([...ascii('RIFF'), 0, 0, 0, 0, ...ascii('WEBPVP8X'), 10, 0, 0, 0, 0x08], 'image/webp');
    const png = starting([0x89, ...ascii('PNG'), 13, 10, 26, 10, 0, 0, 0, 0, ...ascii('IDAT'), 0, 0, 0, 0, 0, 0, 0, 8, ...ascii('acTL')], 'image/png');
    expect((await ST.store(webp)).encoded).toBe(true);
    expect((await ST.store(png)).encoded).toBe(true);
  });

  it('stores what the browser cannot read as it is, and says so in the answer and the console', async () => {
    freshRig();
    undecodable();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const uploads = storageStub();
    const heic = photoOf('image/heic');
    expect(await ST.store(heic)).toMatchObject({ bytes: 5000, encoded: false });
    expect(uploads[0].data).toBe(heic);
    expect(warn.mock.calls[0][0]).toContain('location');
  });

  it('refuses to store a photo the browser cannot read as public, and names the two ways on', async () => {
    freshRig();
    undecodable();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const uploads = storageStub();
    for (const type of ['image/heic', 'image/jpeg']) {
      const err = await ST.store(photoOf(type), { visibility: 'public' }).catch((e: any) => e);
      expect(err, type).toBeInstanceOf(Error);
      expect(err.code).toBe('DECODE_FAILED');
      expect(err.message).toContain("visibility: 'private'");
      expect(err.message).toContain('keepOriginal: true');
    }
    expect(uploads).toHaveLength(0);
    expect(warn).not.toHaveBeenCalled();
  });

  it('stores such a photo as private, and as public when the app keeps the original', async () => {
    freshRig();
    undecodable();
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    const uploads = storageStub();
    const heic = photoOf('image/heic');
    for (const o of [undefined, { visibility: 'private' }, { visibility: 'public', keepOriginal: true }]) {
      expect((await ST.store(heic, o as any)).encoded).toBe(false);
    }
    expect(uploads.map((u) => [u.data === heic, u.opts.visibility])).toEqual([[true, 'private'], [true, 'private'], [true, 'public']]);
  });

  it('stores a drawing and a file that is no picture as public as before', async () => {
    freshRig();
    undecodable();
    const uploads = storageStub();
    const files = [new File(['<svg xmlns="http://www.w3.org/2000/svg"/>'], 'logo.svg', { type: 'image/svg+xml' }), fileOf('image/gif'), fileOf('application/pdf')];
    for (const f of files) expect((await ST.store(f, { visibility: 'public' })).encoded).toBe(false);
    expect(uploads.map((u) => u.opts.visibility)).toEqual(['public', 'public', 'public']);
  });

  it('stores a file that is no picture as it is', async () => {
    freshRig();
    const { calls } = decodes(800, 600);
    const uploads = storageStub();
    const pdf = fileOf('application/pdf');
    expect((await ST.store(pdf)).encoded).toBe(false);
    expect(uploads[0].data).toBe(pdf);
    expect(calls).toHaveLength(0);
  });

  it('stores nothing when a readable photo cannot be encoded', async () => {
    freshRig();
    decodes(800, 600);
    const uploads = storageStub();
    const create = doc.createElement;
    vi.spyOn(doc, 'createElement').mockImplementation((tag: any) => {
      const node = create(tag);
      if (tag === 'canvas') node.toBlob = (cb: (b: null) => void) => cb(null);
      return node;
    });
    await expect(ST.store(photoOf('image/jpeg'))).rejects.toMatchObject({ code: 'ENCODE_FAILED' });
    expect(uploads).toHaveLength(0);
  });
});

describe('pick and take', () => {
  /** Make the next file field answer a file (or a cancel) when it is clicked. */
  function fieldAnswers(file: File | null) {
    const fields: any[] = [];
    const create = doc.createElement;
    vi.spyOn(doc, 'createElement').mockImplementation((tag: any) => {
      const node = create(tag);
      if (String(tag).toLowerCase() === 'input') {
        fields.push(node);
        node.click = function () {
          setTimeout(() => {
            if (file) { this.files = [file]; this.dispatchEvent({ type: 'change' }); } else this.dispatchEvent({ type: 'cancel' });
          }, 0);
        };
      }
      return node;
    });
    return fields;
  }

  it('opens an image field with the rear camera and answers null on cancel', async () => {
    const fields = fieldAnswers(null);
    expect(await PK.pick({ camera: true })).toBe(null);
    expect(fields[0].accept).toBe('image/*');
    expect(fields[0].getAttribute('capture')).toBe('environment');
    expect(fields[0].parentNode).toBeFalsy();
  });

  it('stores the canvas output, never the original file', async () => {
    freshRig({ sizeOf: () => 4321 });
    decodes(4000, 3000);
    const uploads = storageStub();
    const original = fileOf('image/jpeg');
    fieldAnswers(original);
    const r = await TK.take({ camera: true, maxSide: 1600 });
    expect(uploads.length).toBe(1);
    expect(uploads[0].data).toBe(rig.attempts[rig.attempts.length - 1].blob);
    expect(uploads[0].data).not.toBe(original);
    expect(uploads[0].data.size).toBe(4321);
    expect(r).toMatchObject({ width: 1600, height: 1200, bytes: 4321, type: 'image/jpeg', original: { width: 4000, bytes: 5000 } });
  });

  it('with store: false sends nothing and answers a preview URL', async () => {
    freshRig();
    decodes(800, 600);
    const uploads = storageStub();
    fieldAnswers(fileOf('image/jpeg'));
    const r = await TK.take({ store: false });
    expect(uploads.length).toBe(0);
    expect(typeof r.preview).toBe('string');
    expect(r.preview.startsWith('blob:')).toBe(true);
    PV.revoke(r.preview);
  });

  it('answers null from take when the person cancels', async () => {
    const uploads = storageStub();
    fieldAnswers(null);
    expect(await TK.take()).toBe(null);
    expect(uploads.length).toBe(0);
  });
});
