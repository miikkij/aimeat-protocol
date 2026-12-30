/**
 * @file src/middleware/packed-body-limit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The size a packed JSON body (Content-Encoding) may have once it is unpacked.
 *
 *   The body limits are about the unpacked size, and the body is read before anybody is signed in.
 *   A body packs to a thousandth of its size when it repeats one thing, so a request of a few
 *   kilobytes made the node read and check megabytes. JSON a client has to send packs to a fifth or
 *   a tenth; twenty times the packed size leaves room for all of it, and 1 MB is allowed always.
 * @structure packedBodyLimit(headers, limit)
 * @usage express.json({ limit: packedBodyLimit(req.headers, limit) })
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98).
 */
import type { IncomingHttpHeaders } from 'node:http';

const ALWAYS = 1024 * 1024;
const TIMES_PACKED = 20;

/** `limit` in bytes for a plain body; for a packed one at most 20 times its packed size, or 1 MB. */
export function packedBodyLimit(headers: IncomingHttpHeaders, limit: number): number {
    if (/^(?:identity)?$/i.test(String(headers['content-encoding'] ?? '').trim())) return limit;
    // Without a Content-Length (a chunked request) the packed size is not known beforehand.
    const packed = Number(headers['content-length'] ?? 0);
    return Math.min(limit, Math.max(ALWAYS, Number.isFinite(packed) ? packed * TIMES_PACKED : 0));
}
