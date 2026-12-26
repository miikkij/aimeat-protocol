/**
 * @file test/helpers/page-text.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reads a page or a served document as text, for the suites that check what a crawler or an agent gets.
 * @structure
 *   - text(): status, content type and body of one path
 *   - locs(): every address in a sitemap
 * @usage
 *   import { locs, text } from './helpers/page-text.js';
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved unchanged out of its suite, which passed the line limit.
 */
import { BASE } from './harness.js';

export async function text(path: string, headers: Record<string, string> = {}) {
    const res = await fetch(`${BASE}${path}`, { headers });
    return { status: res.status, ct: res.headers.get('content-type') ?? '', body: await res.text() };
}

/** Every <loc> in a sitemap, in document order. */
export function locs(xml: string): string[] {
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1]);
}
