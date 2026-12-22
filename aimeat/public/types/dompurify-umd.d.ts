/**
 * @file dompurify-umd.d.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Type stub for the vendored UMD build public/lib/dompurify@3.5.2/purify.min.js, which
 *   js/editor-html-sanitizer.js imports for its side effect (it sets globalThis.DOMPurify). The
 *   browser loads the real file; tsconfig.frontend.json maps that specifier here so `tsc --noEmit`
 *   does not type-check the minified bundle. The factory is typed loosely on purpose.
 * @version-history
 *   v1.0.2 — 2026-12-22 — The vendored file is DOMPurify 3.5.2.
 *   v1.0.1 — 2026-12-11 — The vendored file is DOMPurify 3.5.1.
 *   v1.0.0 — 2026-11-01 — Initial (secaudit2026oct31w2 round 10b).
 */

/* eslint-disable @typescript-eslint/no-explicit-any */

declare global {
  var DOMPurify: any;
}

export {};
