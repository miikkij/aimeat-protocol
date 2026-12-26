/**
 * @file app-obfuscate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Obfuscate an app's inline <script> blocks at serve time (the `obfuscate`
 *   protection flag). Uses javascript-obfuscator with a CONSERVATIVE preset — mangled
 *   identifiers + string-array encoding, but NO control-flow flattening / dead-code
 *   injection / self-defending (those have a high breakage risk on arbitrary app code).
 *   External `<script src>`, ES `module` scripts, and non-JS `<script type>` blocks are
 *   left untouched; any block that fails to obfuscate is served as-is. Obfuscation must
 *   never break an app. HONEST LIMIT: this raises reverse-engineering cost; it cannot
 *   make client code secret (the browser still runs it).
 * @structure OBFUSCATOR_OPTIONS · MAX_OBFUSCATED_BLOCKS · obfuscateInlineScripts(html, obfuscate) —
 *   obfuscate inline JS, return the new HTML · obfuscatableScripts(html) — the texts it would obfuscate
 * @usage utils/app-protect.ts
 * @version-history
 *   v1.1.0 — 2026-12-26 — The caller may give the obfuscated texts, so a served page gets them from
 *     services/isolation/script-obfuscator.ts and the node's own thread runs no obfuscation (security
 *     review portion 77, F-2a536986e0).
 *   v1.0.1 — 2026-12-11 — The blocks are read by utils/html-blocks.ts scriptElements, in linear time,
 *     and at most MAX_OBFUSCATED_BLOCKS are obfuscated (secaudit2026nov23 round 1).
 *   v1.0.0 — 2026-07-07 — Initial (Phase 3 copy-protection).
 */
import JavaScriptObfuscator from 'javascript-obfuscator';
import { scriptElements } from './html-blocks.js';
import { logger } from './logger.js';

export const OBFUSCATOR_OPTIONS = {
  compact: true,
  identifierNamesGenerator: 'hexadecimal' as const,
  stringArray: true,
  stringArrayThreshold: 0.75,
  stringArrayEncoding: ['base64'] as ['base64'],
  numbersToExpressions: true,
  simplify: true,
  transformObjectKeys: false,
  // Deliberately OFF — high breakage risk on arbitrary third-party app code.
  controlFlowFlattening: false,
  deadCodeInjection: false,
  selfDefending: false,
};

/**
 * The most inline blocks one page gets obfuscated; the blocks after it are served as written. A real
 * app has a handful; a page of 20 000 one-line scripts held the event loop for 8 seconds on its first
 * serve, because each block is a separate obfuscator run (secaudit2026nov23 round 1).
 */
export const MAX_OBFUSCATED_BLOCKS = 100;

/** One script obfuscated here and now, or null when the obfuscator cannot parse it. */
function obfuscateHere(code: string): string | null {
  try {
    return JavaScriptObfuscator.obfuscate(code, OBFUSCATOR_OPTIONS).getObfuscatedCode();
  } catch (err) {
    // A block the obfuscator cannot parse is served as written: obfuscation must never break the app.
    logger.debug('app-obfuscate: a script block was served unobfuscated', { error: String(err) });
    return null;
  }
}

/** The texts of the scripts obfuscateInlineScripts would obfuscate in this page, in page order. */
export function obfuscatableScripts(html: string): string[] {
  const out: string[] = [];
  obfuscateInlineScripts(html, (code) => { out.push(code); return null; });
  return out;
}

/**
 * Obfuscate the inline JS `<script>` blocks in the HTML, at most MAX_OBFUSCATED_BLOCKS of them. Skips external (src),
 * ES-module, and non-JS scripts; a block `obfuscate` answers null for is served unchanged.
 */
export function obfuscateInlineScripts(html: string, obfuscate: (code: string) => string | null = obfuscateHere): string {
  // One forward scan (utils/html-blocks.ts): the expression this replaces took about 4 s on a
  // 352 kB page of unclosed tags, at serve time (secaudit2026nov23 round 1).
  let out = '';
  let at = 0;
  let done = 0;
  for (const { start, end, attrs, body: code } of scriptElements(html)) {
    const match = html.slice(start, end);
    out += html.slice(at, start);
    at = end;
    if (done >= MAX_OBFUSCATED_BLOCKS) { out += match; continue; }
    if (/\bsrc\s*=/i.test(attrs)) { out += match; continue; }   // external script — nothing inline to obfuscate
    // Only plain JavaScript blocks; leave module / application/json / text/html templates alone.
    if (/\btype\s*=/i.test(attrs) && !/\btype\s*=\s*["']?(text\/javascript|application\/javascript)["']?/i.test(attrs)) { out += match; continue; }
    if (!code.trim()) { out += match; continue; }
    done += 1;
    const obfuscated = obfuscate(code);
    out += obfuscated === null ? match : `<script${attrs}>${obfuscated}</script>`;
  }
  return out + html.slice(at);
}
