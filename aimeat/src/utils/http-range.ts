/**
 * @file src/utils/http-range.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description HTTP byte-range parsing for the stored-file download paths, in one place.
 *
 *   WHAT WAS WRONG. Three download handlers each carried the same four lines, and those four lines
 *   were `/bytes=(\d+)-(\d*)/`. That regex does not match `bytes=-8` — the SUFFIX range, which is
 *   exactly the request a Parquet reader makes first, because the footer is at the end of the file.
 *   A client asking for the last eight bytes got status 200 and the whole file, with no header
 *   anywhere saying the request had not been honoured. That is a silent fallback: the reader
 *   believes it is streaming and is in fact downloading everything, once per range it asks for.
 *   The fourth path, `GET /v1/pub`, never looked at `Range` at all.
 *
 *   And no path ever sent `Accept-Ranges`. A client cannot discover range support by guessing, so
 *   DuckDB, pandas and every HTTP range reader concluded the node does not do ranges — correctly,
 *   from the evidence they had.
 *
 *   THE RULES THIS ENCODES, and why each one is what it is:
 *
 *   - `bytes=N-M`, `bytes=N-` and `bytes=-N` all parse. `M` past the end clamps to the last byte,
 *     which RFC 9110 §14.1.2 requires; `-N` larger than the file means the whole file, same clause.
 *   - A range unit that is NOT `bytes` is IGNORED and the full representation is sent. RFC 9110
 *     §14.2 says MUST on this, and it is not a covering fallback: `Accept-Ranges: bytes` on the
 *     same response has already told the client which unit this server speaks.
 *   - A `bytes=` header that does not parse, or that starts past the end of the file, is
 *     UNSATISFIABLE. That answers 416 with a `Content-Range` of `bytes STAR/size`, never a 200. This is
 *     the case the old regex covered up.
 *   - A MULTI-range request (`bytes=0-9, 20-29`) is refused with 416 rather than served as one
 *     coalesced span or silently reduced to its first range. A `multipart/byteranges` body is not
 *     implemented here, and answering a two-range request with one range's bytes, under a status
 *     code that claims the request was honoured, is the same class of defect this file exists to
 *     remove. No stored-file client on this node sends one.
 * @structure parseRangeHeader() — the verdict · sendPartialContent() / setAcceptRanges() /
 *   rangeNotSatisfiable() — the three response shapes a door needs · storedFileVersion() /
 *   storedFileEtag() / versionedAddress() — the per-write token behind the ETag and an upload
 *   answer's `?v=` · serveStoredFile() — all of it,
 *   plus the read, in the one order that does not load a file to send part of it or to answer 304
 * @usage
 *   const file = await storage.getStorageFileMeta(gaii, key);      // no bytes yet
 *   if (!file) { …404… }
 *   res.setHeader('Cache-Control', 'public, max-age=300');          // this door's own headers first
 *   const served = await serveStoredFile(res, file, req.headers.range, {
 *       range: (start, length) => storage.readStorageFileRange(gaii, key, start, length),
 *       all: () => storage.getStorageFile(gaii, key).then(f => f?.data ?? null),
 *   }, { headOnly: req.method === 'HEAD', conditionals: req.headers });
 *   if (!served) { …404… }                                         // it vanished mid-request
 * @version-history
 *   v1.6.0 -- 2026-12-26 -- A client that takes nothing of a file for STALLED_READER_MS is disconnected, and
 *     a body goes to the socket in small pieces, so a slow client is told from one that does not read
 *     (security review portion 76).
 *   v1.5.0 -- 2026-12-14 -- The file descriptor may carry `contentSecurityPolicy`, which every response
 *     of serveStoredFile sends in place of the default: the app space route keeps its sandbox policy.
 *   v1.4.0 -- 2026-10-31 -- A reader may offer `direct`, a signed address in the file's object store:
 *     serveStoredFile answers a GET for a file of DIRECT_DOWNLOAD_MIN_BYTES or more with a 302 there,
 *     after the 304 check, so the node sends none of its bytes
 *     (wish-suuret-tiedostot-virtaavat-aimeat-io-n-l-pi-ilman-koko-tiedo).
 *   v1.3.0 -- 2026-10-10 -- serveStoredFile() sends a body longer than STORED_FILE_SLICE_BYTES a slice
 *     at a time, for a range and for a full download, and stops reading when the client is gone. An
 *     open-ended range (`bytes=0-`, a video element's first request) was one read of the rest of the
 *     file: the whole file in memory per request, and from 256 MB up on Postgres the end of the
 *     process.
 *   v1.2.0 -- 2026-09-13 -- Revalidation. Every stored-file response carries a strong ETag built from
 *     the write time and size (storedFileVersion), If-None-Match and If-Modified-Since are answered
 *     304 before anything is read, and If-Range that no longer names the file sends the whole file.
 *     A re-upload to the same key was served stale for up to five minutes with nothing to revalidate
 *     against (appdev pitfall pub-file-cache-stale-assets).
 *   v1.1.0 -- 2026-08-15 -- TARGET-063: serveStoredFile(), so a range is read as a range. The four
 *     doors each carried the same three-line dance and each began by loading the whole file.
 *   v1.0.0 -- 2026-08-15 -- TARGET-063 A1: extracted from the three copies in routes/storage-files.ts,
 *     with suffix ranges, 416 and Accept-Ranges added. GET /v1/pub gains range support for the first
 *     time; it is the door a program reading a data package from its permanent address knocks at.
 */
import type { Response } from 'express';
import { setStoredFileHeaders } from './file-download-headers.js';
import { needsUtf8Verdict } from './app-content-type.js';
import { logger } from './logger.js';

/** What a `Range` header means for one representation of a known size. */
export type RangeVerdict =
    /** No usable range: absent header, or a unit this server does not speak. Send the whole thing, 200. */
    | { kind: 'full' }
    /** Inclusive byte offsets into the representation. Send 206. */
    | { kind: 'partial'; start: number; end: number }
    /** The header named `bytes` and could not be honoured. Send 416 — never 200. */
    | { kind: 'unsatisfiable'; reason: string };

/**
 * Decide what a `Range` header asks for.
 *
 * `size` is the complete length of the representation. A zero-length file makes every byte range
 * unsatisfiable, which is what RFC 9110 §15.5.17 describes and what a client needs to hear rather
 * than a 200 with no bytes and a status that says it was a partial answer.
 */
export function parseRangeHeader(header: string | undefined | null, size: number): RangeVerdict {
    const raw = (header ?? '').trim();
    if (!raw) return { kind: 'full' };

    // A unit we do not speak. RFC 9110 §14.2: ignore it and answer with the full representation.
    // `Accept-Ranges: bytes` is on that same response, so the client is not left guessing.
    if (!/^bytes\s*=/i.test(raw)) return { kind: 'full' };

    const spec = raw.slice(raw.indexOf('=') + 1).trim();
    if (spec.includes(',')) {
        return {
            kind: 'unsatisfiable',
            reason: 'This server serves one byte range per request. A multipart/byteranges response is '
                + 'not implemented, and answering part of what was asked under a success status would '
                + 'hide that. Ask for one range at a time.',
        };
    }

    // suffix-byte-range-spec: "-N" — the LAST N bytes. The shape a Parquet reader opens with.
    const suffix = /^-(\d+)$/.exec(spec);
    if (suffix) {
        const wanted = parseInt(suffix[1], 10);
        if (!Number.isFinite(wanted) || wanted <= 0 || size === 0) {
            return { kind: 'unsatisfiable', reason: `suffix range "${spec}" against a ${size}-byte representation` };
        }
        // Asking for more than there is means the whole thing (RFC 9110 §14.1.2), not an error.
        return { kind: 'partial', start: Math.max(0, size - wanted), end: size - 1 };
    }

    // int-byte-range-spec: "N-" or "N-M".
    const explicit = /^(\d+)-(\d*)$/.exec(spec);
    if (!explicit) {
        return { kind: 'unsatisfiable', reason: `unparseable byte range "${spec}"` };
    }
    const start = parseInt(explicit[1], 10);
    // An absent last-byte-pos means "to the end"; one past the end clamps to the last byte.
    const end = explicit[2] === '' ? size - 1 : Math.min(parseInt(explicit[2], 10), size - 1);
    if (!Number.isFinite(start) || size === 0 || start >= size || end < start) {
        return { kind: 'unsatisfiable', reason: `byte range "${spec}" against a ${size}-byte representation` };
    }
    return { kind: 'partial', start, end };
}

/**
 * Announce range support. Belongs on EVERY response that carries (or describes) stored bytes,
 * including the 200 and the HEAD: a client decides whether to range-read from this header, and a
 * server that answers ranges without advertising them is a server nothing ranges against.
 */
export function setAcceptRanges(res: Response): void {
    res.setHeader('Accept-Ranges', 'bytes');
}

/**
 * 416 with the one header that makes it actionable: a `Content-Range` of `bytes STAR/size` tells the
 * client how long the representation actually is, so its next request can be a valid one.
 *
 * Deliberately NOT the envelope. This is a byte-serving path, the caller may be a database engine
 * rather than a browser, and the status plus Content-Range is the whole message.
 */
export function rangeNotSatisfiable(res: Response, size: number, reason: string): void {
    res.status(416);
    setAcceptRanges(res);
    res.setHeader('Content-Range', `bytes */${size}`);
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.end(`416 Range Not Satisfiable: ${reason}\n`);
}

/**
 * 206 with the slice.
 *
 * `chunk` is the slice and `file` describes the WHOLE representation, which is the distinction the
 * Content-Range header itself makes. `setStoredFileHeaders` follows the same rule: it takes the
 * file's stored UTF-8 verdict when there is one, so this response names the same content type the
 * full GET does. Sniffing the slice would not — a multi-byte character straddling the boundary
 * fails a decode that the whole file passes.
 */
export async function sendPartialContent(
    res: Response,
    file: { key: string; mimeType: string; size: number; data?: Buffer; utf8Verified?: boolean; downloadName?: string; contentSecurityPolicy?: string },
    range: { start: number; end: number },
    chunk: Buffer,
): Promise<void> {
    res.status(206);
    setStoredFileHeaders(res, file);
    setAcceptRanges(res);
    res.setHeader('Content-Range', `bytes ${range.start}-${range.end}/${file.size}`);
    res.setHeader('Content-Length', chunk.length);
    await endWith(res, chunk);
}

/**
 * Does naming this file's content type still require reading it?
 *
 * Only for a row written before the UTF-8 verdict was recorded, and only for a type whose served
 * form the verdict would change. Everything written since answers from metadata alone, and this
 * shrinks to nothing as old rows are rewritten.
 */
export function needsBytesForType(file: { mimeType: string; utf8Verified?: boolean }): boolean {
    return file.utf8Verified === undefined && needsUtf8Verdict(file.mimeType);
}

/**
 * The version of one stored write, as a short URL-safe token: the write time in milliseconds and the
 * size, both in base 36. Null when the record carries no write time.
 *
 * Every write stamps a new `createdAt` (services/stored-files/write.ts, and both providers overwrite
 * it on conflict), so the token changes each time a key is written again, and it is read from
 * metadata alone. Two uses: the strong ETag below, and the `?v=` an upload answer puts on the file's
 * address so a re-upload is a different URL to every cache (GET /v1/pub ignores the query).
 */
export function storedFileVersion(file: { size: number; createdAt?: string }): string | null {
    if (!file.createdAt) return null;
    const at = Date.parse(file.createdAt);
    if (Number.isNaN(at)) return null;
    return `${at.toString(36)}-${file.size.toString(36)}`;
}

/** The strong ETag of one stored write, quoted, or null when the record carries no write time. */
export function storedFileEtag(file: { size: number; createdAt?: string }): string | null {
    const version = storedFileVersion(file);
    return version ? `"${version}"` : null;
}

/**
 * A file's address with `v=<storedFileVersion>` added to its query, for an upload answer to hand
 * out. The address stays the one the file is served at: GET /v1/pub reads the path and ignores the
 * query. What changes is the cache key, so a page that switches to the new address after a
 * re-upload gets the new bytes at once rather than when the old copy's max-age runs out.
 */
export function versionedAddress(url: string, file: { size: number; createdAt?: string }): string {
    const version = storedFileVersion(file);
    return version ? `${url}${url.includes('?') ? '&' : '?'}v=${version}` : url;
}

/** The request headers a conditional answer reads. `req.headers` fits as it is. */
export interface ConditionalHeaders {
    'if-none-match'?: string;
    'if-modified-since'?: string;
    'if-range'?: string;
}

/** The entity tags in an If-None-Match or If-Range value, each without its `W/` prefix. */
function entityTags(value: string): string[] {
    return [...value.matchAll(/(?:W\/)?("[^"]*")/g)].map(m => m[1]);
}

/**
 * RFC 9110 §13.2.2 steps 3 and 4 for a GET or HEAD: may this request be answered 304?
 *
 * If-None-Match is decided first and, when present, If-Modified-Since is not consulted at all. The
 * comparison is WEAK, so a `W/` form of our tag matches: a proxy that compresses the response weakens
 * the tag it forwards, and the browser sends that form back. If-Modified-Since compares at whole
 * seconds, which is the resolution of an HTTP-date, and an unparseable date is ignored.
 */
function notModified(headers: ConditionalHeaders, etag: string | null, modifiedMs: number | null): boolean {
    const inm = headers['if-none-match'];
    if (typeof inm === 'string' && inm.trim()) {
        if (inm.trim() === '*') return true;
        return etag !== null && entityTags(inm).includes(etag);
    }
    const ims = headers['if-modified-since'];
    if (typeof ims === 'string' && ims.trim() && modifiedMs !== null) {
        const since = Date.parse(ims);
        if (Number.isNaN(since)) return false;
        return Math.floor(modifiedMs / 1000) * 1000 <= since;
    }
    return false;
}

/**
 * RFC 9110 §13.1.5: does an If-Range still name this representation? An entity tag must match
 * STRONGLY, and a date must equal Last-Modified exactly. Anything else means the file changed since
 * the client's earlier ranges, and the answer is the whole new file, never a slice of it.
 */
function ifRangeHolds(value: string, etag: string | null, lastModified: string | null): boolean {
    const v = value.trim();
    if (v.startsWith('"') || v.startsWith('W/')) return etag !== null && v === etag;
    return lastModified !== null && Date.parse(v) === Date.parse(lastModified);
}

/** How a door gets at the bytes it is about to serve. Both halves come from the storage layer, and
 *  a range read never touches the rest of the file. */
export interface StoredFileReader {
    /** `length` bytes from byte offset `start`. Null only if the file has disappeared. */
    range(start: number, length: number): Promise<Buffer | null>;
    /** The whole representation. Null only if the file has disappeared. */
    all(): Promise<Buffer | null>;
    /** A signed address the bytes can be read from straight out of their object store, or null when the
     *  file is in the database or the store cannot sign one. Asked only for a large file. */
    direct?(): Promise<string | null>;
}

/**
 * From this size a stored file kept in an object store is answered with a redirect to a signed address
 * in the store: the node sends no bytes and holds none. Smaller files are sent by the node as before,
 * so an app that fetch()es a picture across origins keeps working on a store without a CORS rule.
 */
export const DIRECT_DOWNLOAD_MIN_BYTES = 64 * 1024 * 1024;

/** How long the signed read address of a redirected download works. A client follows it at once;
 *  a resumed download asks the node again and gets a fresh one. */
export const DIRECT_DOWNLOAD_TTL_SECONDS = 15 * 60;

/**
 * The most of a stored file one response holds in memory at a time.
 *
 * A body longer than this is read and written a slice at a time, each slice waiting for the socket
 * to take the one before it. Two requests made that necessary, and both are ordinary:
 * `Range: bytes=0-`, the first thing a `<video>` element asks, which is open-ended and so names the
 * rest of the file; and a plain download. Each was ONE read of everything asked for. On a 160 MB
 * file that was 4.4 s before the first byte and the whole file in memory per request; at 256 MB and
 * over, on Postgres, it ended the process (storage/providers/postgres-kysely/methods/files.ts,
 * BYTEA_SLICE_BYTES). Measured 2026-10-10.
 *
 * 4 MB is a few seconds of video at any bitrate a browser plays, so a seek that abandons the
 * response has cost one read, and it is one round trip to the database per 4 MB of a download.
 */
export const STORED_FILE_SLICE_BYTES = 4 * 1024 * 1024;

/**
 * How long a client may take nothing of a file it asked for before the connection is closed. The node
 * holds the bytes that wait for it, so a client that never reads would hold them for good. Every piece
 * the client takes starts the time again, so a slow connection is never cut; a paused player asks for
 * the rest with a new range. A reverse proxy in front has a limit of its own, often 60 seconds.
 */
export const STALLED_READER_MS = 2 * 60 * 1000;

/** The most written to the socket in one call, so that a slow client is seen to take something. */
const WRITE_PIECE_BYTES = 256 * 1024;

/** Write `data` a piece at a time, each waiting for the one before it. False when the client is gone. */
async function writePieces(res: Response, data: Buffer): Promise<boolean> {
    for (let at = 0; at < data.length; at += WRITE_PIECE_BYTES) {
        if (res.destroyed || res.writableEnded) return false;
        if (!res.write(data.subarray(at, at + WRITE_PIECE_BYTES))) await drained(res);
    }
    return !(res.destroyed || res.writableEnded);
}

/** Send `data` as the whole body and end the response. The headers are already set. */
async function endWith(res: Response, data: Buffer): Promise<void> {
    if (data.length <= WRITE_PIECE_BYTES) { res.end(data); return; }
    if (await writePieces(res, data)) res.end();
}

/** Resolves when the socket has taken what was written, or has gone away. */
function drained(res: Response): Promise<void> {
    return new Promise((resolve) => {
        const done = (): void => { res.off('drain', done); res.off('close', done); resolve(); };
        res.once('drain', done);
        res.once('close', done);
    });
}

/**
 * Send `length` bytes of a stored file starting at `start`, a slice at a time. The status and the
 * headers are already set, and `first` is the slice that was read before they were.
 *
 * It stops reading the moment the client is gone: a video element abandons a response on every
 * seek, and reading the rest of a film for nobody is the cost this function exists to remove.
 * When the file disappears or a read fails mid-way, the connection is destroyed. The headers have
 * promised `length` bytes, so ending the response normally would hand the client a short body
 * presented as complete.
 */
async function sendSlices(res: Response, read: StoredFileReader, start: number, length: number, first: Buffer): Promise<void> {
    let sent = 0;
    let chunk: Buffer | null = first;
    try {
        while (chunk && chunk.length > 0) {
            const part: Buffer = chunk.length > length - sent ? chunk.subarray(0, length - sent) : chunk;
            if (!await writePieces(res, part)) return;
            sent += part.length;
            if (sent >= length) { res.end(); return; }
            chunk = await read.range(start + sent, Math.min(STORED_FILE_SLICE_BYTES, length - sent));
        }
    } catch (err) {
        // The transfer cannot be completed, and the client must see that: fall through to destroy.
        logger.warn('serveStoredFile: a read failed after the response had started', { sent, length, error: String(err) });
    }
    res.destroy();
}

/**
 * Serve one stored file, honouring `Range`, from METADATA plus a reader.
 *
 * WHY THE READER IS A CALLBACK AND NOT A BUFFER. Every door here used to load the entire file and
 * then decide what part of it to send, which meant an eight-byte suffix request — the first thing a
 * Parquet reader asks for — read 25 MB out of the database to answer it. Measured on Postgres:
 * 181 ms that way, 3 ms as a database-side substring, and the gap widens with the file. Taking the
 * reader rather than the bytes is what lets the decision come BEFORE the read.
 *
 * The caller sets its own caching and CORS headers first; they differ per door and these do not.
 * Returns false when the file vanished between the metadata read and the bytes, and sends nothing —
 * the caller owns the 404 because only it knows which shape of "not found" that door tells.
 */
export async function serveStoredFile(
    res: Response,
    file: { key: string; mimeType: string; size: number; utf8Verified?: boolean; createdAt?: string; downloadName?: string; contentSecurityPolicy?: string },
    rangeHeader: string | undefined,
    read: StoredFileReader,
    opts: { headOnly?: boolean; conditionals?: ConditionalHeaders; stalledReaderMs?: number } = {},
): Promise<boolean> {
    // Asked just before a body goes out. The HTTP server closes a connection whose time runs out, and
    // sets its own keep-alive time again when the response is finished.
    const limitStall = (): void => { res.socket?.setTimeout(opts.stalledReaderMs ?? STALLED_READER_MS); };
    // Validators, on every representation of the file. A ranged reader keeps one of these between
    // requests to know the bytes did not move under it, and DuckDB reads Last-Modified straight off
    // the probe. They cost nothing: the write time and the size are already in the metadata.
    let lastModified: string | null = null;
    let modifiedMs: number | null = null;
    if (file.createdAt) {
        const at = new Date(file.createdAt);
        if (!Number.isNaN(at.getTime())) {
            lastModified = at.toUTCString();
            modifiedMs = at.getTime();
            res.setHeader('Last-Modified', lastModified);
        }
    }
    // THE ETAG IS WHAT MAKES A SHORT max-age SAFE. A re-upload replaces the row under the same key,
    // and GET /v1/pub answers with five minutes of freshness: with only Last-Modified, a browser
    // holding the old response had no cheap way to learn the bytes changed, and an app iterating on
    // an asset looked at the old picture and concluded its fix had failed (appdev pitfall
    // pub-file-cache-stale-assets). Strong, because a new write is a new createdAt.
    const etag = storedFileEtag(file);
    if (etag) res.setHeader('ETag', etag);
    // A route's own policy goes on the 304 and the 416 too, which answer before setStoredFileHeaders:
    // a browser copies a 304's headers onto the copy it cached, so the page policy would replace it.
    if (file.contentSecurityPolicy) res.setHeader('Content-Security-Policy', file.contentSecurityPolicy);

    // A conditional request that still holds is answered before anything is read, the legacy
    // charset read included, and before Range: RFC 9110 §13.2.2 evaluates the preconditions first,
    // and a 304 ignores the range. The caller's own headers (Cache-Control, CORS) are already set.
    const conditionals = opts.conditionals ?? {};
    if (notModified(conditionals, etag, modifiedMs)) {
        res.status(304);
        res.end();
        return true;
    }
    // A large file in an object store: the caller follows a short-lived signed address and reads the
    // bytes, ranges included, from the store itself. Asked after the caller's authorization decision,
    // which every door makes before calling here. Never cached: the address expires.
    if (!opts.headOnly && read.direct && file.size >= DIRECT_DOWNLOAD_MIN_BYTES) {
        const url = await read.direct();
        if (url) {
            res.status(302);
            res.setHeader('Location', url);
            res.setHeader('Cache-Control', 'private, no-store');
            res.end();
            return true;
        }
    }
    // ONE decision, made before anything is sent: can this file's content type be named without its
    // bytes? With a stored verdict, yes, and nothing outside the requested range is ever read. For a
    // file written before the verdict existed the charset still lives in the content, so the whole
    // file is read — the same cost as before this change, paid only by rows that predate it, and
    // gone the next time each one is written.
    //
    // Getting this wrong is not a slow response but a false one. An earlier draft passed the
    // metadata record straight through, and its `data` is an EMPTY buffer: the sniffer decoded zero
    // bytes, found them valid UTF-8, and stamped `charset=utf-8` on a range reply. On a genuinely
    // cp1252 file that declares an encoding the file does not have, over a GET of the same file that
    // correctly declares nothing.
    const whole = needsBytesForType(file) ? await read.all() : null;
    if (needsBytesForType(file) && !whole) return false;
    const described = whole ? { ...file, data: whole } : file;

    // If-Range that no longer names this file turns the range request into a plain GET.
    const ifRange = conditionals['if-range'];
    const rangeStillApplies = !(typeof ifRange === 'string' && ifRange.trim())
        || ifRangeHolds(ifRange, etag, lastModified);
    const verdict = parseRangeHeader(rangeStillApplies ? rangeHeader : undefined, file.size);

    // A HEAD answers out of the metadata and reads nothing more. Express auto-handles HEAD through
    // the GET handler, so /v1/pub was loading the entire file and discarding the body: 114 ms
    // measured, for a 10 MB file, to send zero bytes.
    //
    // IT STILL HONOURS `Range`, and that is not pedantry about RFC 9110's "same headers a GET would
    // send". A HEAD carrying `Range: bytes=0-` is how a client ASKS whether this server does ranges,
    // and DuckDB-Wasm's own words for the answer are `if (contentLength !== null && status == 206)`.
    // An earlier version of this function short-circuited before reading the Range header, so that
    // probe got 200 and the full length. DuckDB read it as "no ranges here" and downloaded an 8.45 MB
    // Parquet file in one request to answer a two-column aggregate — and with full reads disabled it
    // refused to open the file at all. A fast HEAD that lies about ranges is worse than a slow one.
    if (opts.headOnly) {
        if (verdict.kind === 'unsatisfiable') { rangeNotSatisfiable(res, file.size, verdict.reason); return true; }
        setStoredFileHeaders(res, described);
        setAcceptRanges(res);
        if (verdict.kind === 'partial') {
            res.status(206);
            res.setHeader('Content-Range', `bytes ${verdict.start}-${verdict.end}/${file.size}`);
            res.setHeader('Content-Length', verdict.end - verdict.start + 1);
        } else {
            res.setHeader('Content-Length', file.size);
        }
        res.end();
        return true;
    }
    if (verdict.kind === 'unsatisfiable') { rangeNotSatisfiable(res, file.size, verdict.reason); return true; }
    if (verdict.kind === 'partial') {
        const length = verdict.end - verdict.start + 1;
        // A range longer than one slice goes out a slice at a time. The first slice is read BEFORE
        // the status line, so "the file has gone" is still the caller's 404 and not a broken 206.
        if (!whole && length > STORED_FILE_SLICE_BYTES) {
            const first = await read.range(verdict.start, STORED_FILE_SLICE_BYTES);
            if (!first) return false;
            res.status(206);
            setStoredFileHeaders(res, described);
            setAcceptRanges(res);
            res.setHeader('Content-Range', `bytes ${verdict.start}-${verdict.end}/${file.size}`);
            res.setHeader('Content-Length', length);
            limitStall();
            await sendSlices(res, read, verdict.start, length, first);
            return true;
        }
        // When the file is already in hand there is nothing to gain from asking the database for a
        // slice of it, so the second read is skipped rather than repeated.
        const chunk = whole
            ? whole.subarray(verdict.start, verdict.end + 1)
            : await read.range(verdict.start, length);
        if (!chunk) return false;
        limitStall();
        await sendPartialContent(res, described, verdict, chunk);
        return true;
    }
    // The whole representation, larger than one slice: the same slices, from byte 0. `whole` is null
    // here exactly when the content type could be named from the metadata, so nothing needs the
    // bytes before they are sent.
    if (!whole && file.size > STORED_FILE_SLICE_BYTES) {
        const first = await read.range(0, STORED_FILE_SLICE_BYTES);
        if (!first) return false;
        setStoredFileHeaders(res, described);
        setAcceptRanges(res);
        res.setHeader('Content-Length', file.size);
        limitStall();
        await sendSlices(res, read, 0, file.size, first);
        return true;
    }
    const data = whole ?? await read.all();
    if (!data) return false;
    setStoredFileHeaders(res, { ...described, data });
    setAcceptRanges(res);
    res.setHeader('Content-Length', file.size);
    limitStall();
    await endWith(res, data);
    return true;
}
