/**
 * @file src/utils/uri-decode.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Percent-decoding that answers instead of throwing. decodeURIComponent throws on a
 *   stray `%` or an escape that is not UTF-8, and every caller then needed a catch that turned the
 *   failure into "nothing here", which is the shape the no-silent-catch rule refuses. Here a string
 *   that is not well-formed percent-encoding is null, decided before anything is decoded, and bytes
 *   that are not UTF-8 decode to U+FFFD: a name that never matches anything stored.
 *
 *   A ROUTE PARAMETER. Express 5 has decoded it once. Many routes decoded it again, which threw a
 *   URIError (500) on a value that holds a `%`. Clients that encode a key twice are served through
 *   that second decode, so routeText keeps it where it gives a text, and answers the parameter as
 *   Express gave it where it does not.
 * @structure decodeUriSegment(s) → string | null · routeText(param) → string
 * @usage const key = decodeUriSegment(seg); if (key === null) return notFound();
 *   const key = routeText(req.params.key);
 * @version-history
 *   2026-12-30 — routeText: a route parameter with a `%` in it is a text, never a 500 (security review portion 98).
 *   v1.0.0 — 2026-10-16 — Initial (the page frame's file references and a shared page's image).
 */

const WELL_FORMED = /^(?:[^%]|%[0-9A-Fa-f]{2})*$/;
const encoder = new TextEncoder();
const decoder = new TextDecoder('utf-8', { fatal: false });

/**
 * A route parameter as text. Decoded once more where that gives a text; a value that is no
 * percent-encoding (`100%`), or whose second decoding would hold a NUL or bytes that are no text,
 * stays as Express gave it.
 */
export function routeText(param: string | string[] | undefined): string {
    const raw = Array.isArray(param) ? param.join('/') : param ?? '';
    if (!raw.includes('%')) return raw;
    const again = decodeUriSegment(raw);
    return again === null || again.includes('\0') || again.includes('\ufffd') ? raw : again;
}

/** One URI component decoded, or null when it is not well-formed percent-encoding. */
export function decodeUriSegment(s: string): string | null {
    if (typeof s !== 'string' || !WELL_FORMED.test(s)) return null;
    if (!s.includes('%')) return s;
    const bytes: number[] = [];
    for (let i = 0; i < s.length;) {
        if (s[i] === '%') { bytes.push(parseInt(s.slice(i + 1, i + 3), 16)); i += 3; continue; }
        const ch = String.fromCodePoint(s.codePointAt(i)!);
        for (const b of encoder.encode(ch)) bytes.push(b);
        i += ch.length;
    }
    return decoder.decode(new Uint8Array(bytes));
}
