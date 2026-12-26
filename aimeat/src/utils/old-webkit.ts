/**
 * @file src/utils/old-webkit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description lacksImportMaps(userAgent): whether the request comes from a WebKit browser older than
 *   16.4, the first WebKit with import maps. Every node page resolves the bare specifier `preact`
 *   through its import map, so such a browser drew a blank page. spa.html and echat.html load the
 *   import map polyfill (public/lib/es-module-shims@2.js) there, and the polyfill runs each module
 *   through `import()` of a blob: URL. WebKit before 16.4 does not pass the page's nonce to those
 *   imports (measured on Safari 15.6, 2026-12-02), so the page's script-src must allow blob: for
 *   these browsers. Every other browser keeps the policy without blob:.
 *
 *   The User-Agent decides only that one addition. On iOS every browser is WebKit, so the iOS
 *   version decides; on the desktop only Safari is WebKit, and it names its version as Version/x.y.
 *   A string that matches neither, or none at all, answers false.
 * @structure lacksImportMaps(userAgent)
 * @version-history
 *   v1.0.1 — 2026-12-26 — The first 1024 characters are read (security review portion 77, F-5c63f09534).
 *   v1.0.0 — 2026-12-02 — Initial.
 */

const IOS = /\b(?:iPhone|iPad|iPod)\b.*?\bOS (\d+)_(\d+)/;
const DESKTOP_SAFARI = /\bVersion\/(\d+)\.(\d+)(?:\.\d+)?\b.*\bSafari\//;
const NOT_SAFARI = /\b(?:Chrome|Chromium|CriOS|FxiOS|EdgiOS|Edg|OPR|Firefox)\//;

function before16dot4(major: number, minor: number): boolean {
  return major < 16 || (major === 16 && minor < 4);
}

/**
 * How much of a User-Agent is read. A browser names its system and its version in the first 200
 * characters, also inside another app; the header itself may be 16 kB, which the patterns read again
 * from every `iPhone` or `Version/` in it.
 */
const READ_CHARS = 1024;

/** True for a WebKit browser older than 16.4 (no import maps). */
export function lacksImportMaps(header: string | undefined): boolean {
  if (!header) return false;
  const userAgent = header.slice(0, READ_CHARS);
  const ios = IOS.exec(userAgent);
  if (ios) return before16dot4(Number(ios[1]), Number(ios[2]));
  if (NOT_SAFARI.test(userAgent)) return false;
  const safari = DESKTOP_SAFARI.exec(userAgent);
  if (safari) return before16dot4(Number(safari[1]), Number(safari[2]));
  return false;
}
