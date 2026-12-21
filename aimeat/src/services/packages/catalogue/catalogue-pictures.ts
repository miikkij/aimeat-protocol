/**
 * @file services/packages/catalogue/catalogue-pictures.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The pictures of the app catalogue, served from this node's own origin (aimeat-apps
 *   catalogue/sovelluskatalogi-suunnitelma.md, B3, the app page). A catalogue entry names its
 *   screenshots as https addresses on other servers, and the SPA's Content-Security-Policy allows
 *   images from this origin only (img-src 'self' data: blob:). So the node fetches the picture, keeps
 *   it, and serves the bytes itself; the policy stays as it is.
 *
 *   ONLY WHAT THE CATALOGUE NAMES. The caller gives a package group id and the picture's number, never
 *   an address: the address is read from the catalogue of the repository this node's settings name,
 *   whose card was checked against the configured key (default-repository.ts). So this is no open
 *   proxy, and every fetch goes through safeFetch (no private address, every redirect re-checked).
 *
 *   ONLY A RASTER PICTURE. PNG, JPEG, WebP, GIF and AVIF, by the answer's type and by the first bytes.
 *   SVG is refused: it is a document that can carry script.
 *
 *   KEPT A DAY, at most 64 MB in all, the least recently used first out; a refusal is kept a minute, so
 *   a picture that does not load costs the repository's server one request a minute, not one per view.
 *
 *   A PRIVATE ENTRY'S PICTURE NEEDS ITS KEY. The route is open, because an <img> sends no session. A
 *   private package the repository distributes to this node is listed only to a signed-in caller (GET
 *   /v1/package-catalogue), which gives each such entry its `picture_key`, and the Get apps page puts it
 *   in the address (`&k=`). Without the right key a private entry answers the 404 an unknown group
 *   answers, so the route no longer tells a visitor which private packages this node holds.
 *
 *   ONE FETCH PER ADDRESS. Requests that miss the kept copy at the same moment wait for one fetch.
 * @structure cataloguePicture(deps, groupId, n, opts) · forgetPictures()
 * @usage const pic = await cataloguePicture({ storage, config }, groupId, 0, { key: req.query.k });
 * @version-history
 *   2026-12-21 — A private entry's pictures need its picture key (default-repository.ts pictureKeyOf),
 *     else 404 NOT_FOUND as for an unknown group (F-3e097f08ec); concurrent misses of one address share
 *     one fetch (F-3dd10b9487). Both security review portion 29.
 *   v1.1.0 — 2026-12-04 — A private package distributed to this AIMEAT: its pictures by the addresses
 *     the repository's signed listing names (wish-private-packages-distributed-to-aimeat-groups-seen-in-get-ap).
 *   v1.0.0 — 2026-12-04 — Initial (the app page, wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { safeFetch } from '../../../utils/url-validator.js';
import { readBodyCapped } from '../../../utils/read-capped.js';
import { fetchCatalogue, fetchPrivateListing, pictureKeyOf } from './default-repository.js';
import { timingSafeEqual } from 'node:crypto';

export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
const CACHE_MAX_BYTES = 64 * 1024 * 1024;
const HIT_TTL_MS = 24 * 60 * 60_000;
const MISS_TTL_MS = 60_000;

const TYPES = ['image/png', 'image/jpeg', 'image/webp', 'image/gif', 'image/avif'] as const;
type PictureType = (typeof TYPES)[number];

export type Picture = { ok: true; type: PictureType; bytes: Buffer } | { ok: false; status: number; code: string; message: string };

type Kept = { at: number; pic: Picture };
// process-local: a second process fetches a picture once more and keeps its own copy; the bytes are the same.
const kept = new Map<string, Kept>();
// process-local: the size of this process's copies above; a second process counts its own.
let keptBytes = 0;
// process-local: the fetch running now per address, so misses at the same moment wait for one; a second process runs its own.
const inflight = new Map<string, Promise<Picture>>();

/** Whether `given` is the picture key of `groupId`, compared in constant time. */
async function keyFits(deps: { storage: Storage; config: AimeatConfig }, groupId: string, given: string | undefined): Promise<boolean> {
    if (!given) return false;
    const want = Buffer.from(await pictureKeyOf(deps, groupId));
    const got = Buffer.from(given);
    return got.length === want.length && timingSafeEqual(got, want);
}

/** The picture's type by its first bytes, or null when they are none of the five. */
export function sniffPicture(b: Buffer): PictureType | null {
    if (b.length >= 8 && b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
    if (b.length >= 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
    if (b.length >= 12 && b.toString('latin1', 0, 4) === 'RIFF' && b.toString('latin1', 8, 12) === 'WEBP') return 'image/webp';
    if (b.length >= 6 && /^GIF8[79]a$/.test(b.toString('latin1', 0, 6))) return 'image/gif';
    if (b.length >= 12 && b.toString('latin1', 4, 8) === 'ftyp' && /^avi[fs]$/.test(b.toString('latin1', 8, 12))) return 'image/avif';
    return null;
}

function keep(url: string, pic: Picture, now: number): void {
    const old = kept.get(url);
    if (old) { kept.delete(url); if (old.pic.ok) keptBytes -= old.pic.bytes.length; }
    kept.set(url, { at: now, pic });
    if (pic.ok) keptBytes += pic.bytes.length;
    // The Map keeps insertion order and a hit is put back at the end, so the first key is the least
    // recently used one.
    for (const [k, v] of kept) {
        if (keptBytes <= CACHE_MAX_BYTES) break;
        kept.delete(k);
        if (v.pic.ok) keptBytes -= v.pic.bytes.length;
    }
}

const refusal = (status: number, code: string, message: string): Picture => ({ ok: false, status, code, message });

/** Fetch one picture from its address: a raster picture of at most PICTURE_MAX_BYTES, or why not. */
async function fetchPicture(url: string, timeoutMs: number, fetcher: typeof safeFetch): Promise<Picture> {
    let res: Response;
    try {
        res = await fetcher(url, { signal: AbortSignal.timeout(timeoutMs), headers: { Accept: TYPES.join(', ') } });
    } catch (err) {
        return refusal(502, 'PICTURE_UNREACHABLE', `The picture's server did not answer (${String(err).slice(0, 160)}).`);
    }
    if (!res.ok) {
        await readBodyCapped(res, 64 * 1024);   // the status is the answer; the body is only released
        return refusal(502, 'PICTURE_UNREACHABLE', `The picture's server answered ${res.status}.`);
    }
    const declared = (res.headers.get('content-type') ?? '').split(';')[0]!.trim().toLowerCase();
    if (!(TYPES as readonly string[]).includes(declared)) {
        await readBodyCapped(res, 64 * 1024);
        return refusal(502, 'PICTURE_NOT_IMAGE', `The address answered ${declared || 'no type'}, which is not a PNG, JPEG, WebP, GIF or AVIF picture.`);
    }
    const bytes = await readBodyCapped(res, PICTURE_MAX_BYTES);
    if (!bytes) return refusal(502, 'PICTURE_TOO_LARGE', `The picture is larger than ${PICTURE_MAX_BYTES / 1024 / 1024} MB.`);
    const type = sniffPicture(bytes);
    if (!type) return refusal(502, 'PICTURE_NOT_IMAGE', 'The answer says it is a picture, and its bytes are not one.');
    return { ok: true, type, bytes };
}

/**
 * The `n`th screenshot of the catalogue entry `groupId`, from the repository this node's settings name.
 * `fetcher` is for tests; every other caller uses safeFetch.
 */
export async function cataloguePicture(
    deps: { storage: Storage; config: AimeatConfig }, groupId: string, n: number,
    /**
     * `keyed`: the caller may not see the private listing (the open route): a private entry answers
     * only to its `key`. Without it the caller is one that may (the service's own readers).
     */
    opts: { now?: number; fetcher?: typeof safeFetch; key?: string; keyed?: boolean } = {},
): Promise<Picture> {
    const read = await fetchCatalogue(deps, opts.now === undefined ? {} : { now: opts.now });
    if (!read.ok) return read;
    const notFound = refusal(404, 'NOT_FOUND', `The repository's catalogue has no package ${groupId}.`);
    // A private package distributed to this AIMEAT shows its pictures the same way: the address is the
    // one the repository's signed listing names, an https address its author published elsewhere. Only
    // with the key the signed-in listing gave (the file header); the listing is not read without one.
    const pub = read.entries.find(e => e.group_id === groupId);
    let entry = pub;
    if (!pub) {
        if (opts.keyed && !(await keyFits(deps, groupId, opts.key))) return notFound;
        const priv = await fetchPrivateListing(deps, read.repository, opts.now === undefined ? {} : { now: opts.now });
        entry = priv.ok ? priv.entries.find(e => e.group_id === groupId) : undefined;
    }
    if (!entry) return notFound;
    const shot = Number.isInteger(n) && n >= 0 ? entry.catalog?.screenshots?.[n] : undefined;
    // The address is the catalogue's, and an address that is not https is not served (the
    // repository's own parser admits only https; this holds for a repository that runs other code).
    if (!shot || typeof shot.src !== 'string' || !shot.src.startsWith('https://')) {
        return refusal(404, 'NOT_FOUND', `The package ${groupId} has no picture ${n}.`);
    }
    const now = opts.now ?? Date.now();
    const hit = kept.get(shot.src);
    if (hit && now - hit.at < (hit.pic.ok ? HIT_TTL_MS : MISS_TTL_MS)) {
        kept.delete(shot.src); kept.set(shot.src, hit);   // the most recently used goes last
        return hit.pic;
    }
    // One fetch per address at a time: a request that misses while another fetches waits for that one.
    const running = inflight.get(shot.src);
    if (running) return running;
    const src = shot.src;
    const fetching = fetchPicture(src, deps.config.federationTimeoutMs ?? 10_000, opts.fetcher ?? safeFetch)
        .then(pic => { keep(src, pic, now); return pic; })
        .finally(() => { inflight.delete(src); });
    inflight.set(src, fetching);
    return fetching;
}

/** Forget every kept picture. For tests. */
export function forgetPictures(): void {
    kept.clear();
    inflight.clear();
    keptBytes = 0;
}
