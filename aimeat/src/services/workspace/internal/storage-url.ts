/**
 * @file src/services/workspace/internal/storage-url.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The stored files a document names in its text, for the export that packs them and the
 *   import that names them again. Both read the addresses with the one pattern and the one decoder
 *   here, so the import finds every key the export packed.
 * @structure STORAGE_URL_RE · storageKeyOfUrl(part)
 * @usage for (const m of markdown.matchAll(STORAGE_URL_RE)) keys.add(storageKeyOfUrl(m[1]));
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial: the pattern export.ts and import.ts each had (security review portion 98, V1-7).
 */

/** An address of a stored file: /v1/storage/<key> or /v1/pub/<ghii>/<key>. The group is the key as written. */
export const STORAGE_URL_RE = /\/v1\/(?:storage|pub\/[^/)\s]+)\/([^\s)\]"'>]+)/g;

/**
 * The storage key an address names. A text with a per cent sign that codes nothing (`50%_off.png`) is
 * the key as it is written: decodeURIComponent throws on it.
 */
export function storageKeyOfUrl(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    // The text is the answer: a person wrote the address, and no record is lost.
    return part;
  }
}
