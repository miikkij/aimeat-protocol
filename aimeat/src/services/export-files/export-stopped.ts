/**
 * @file export-stopped.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The error that stops an export job when the person cancelled it.
 * @structure ExportStopped
 * @usage import { ExportStopped } from '../export-files/export-stopped.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from owner-export/build.ts unchanged (folder boundaries, phase 4).
 */

export class ExportStopped extends Error {
  constructor(readonly reason: 'cancelled' | 'disk_full', message: string) { super(message); }
}
