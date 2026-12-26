/**
 * @file src/services/owner-export/internal/export-list.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A list of a data export section read in pages. The JSON writer (json-stream.ts) streams
 *   it as an array an element at a time, the ZIP job as NDJSON lines, so no consumer holds the whole
 *   list. Its own module so the section files beside account-sections.ts can make one without an
 *   import cycle; account-sections.ts re-exports it under the name every caller already uses.
 * @structure ExportList
 * @usage new ExportList(() => pages(storage, ghii))
 * @version-history
 *   v1.0.0 — 2026-12-13 — Moved out of account-sections.ts, unchanged (the erasure-store sections use it).
 */

/** A list read in pages: the JSON writer streams it as an array, the ZIP job as NDJSON lines. */
export class ExportList {
  constructor(readonly items: () => AsyncIterable<unknown>) {}
}
