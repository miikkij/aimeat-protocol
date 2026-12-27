/**
 * @file part-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts an account export has, by name.
 * @structure EXPORT_PARTS · ExportPartId · PartSize
 * @usage import { EXPORT_PARTS } from '../export-files/part-names.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from owner-export/parts.ts unchanged (folder boundaries, phase 4).
 */

export const EXPORT_PARTS = ['memories', 'ai_provenance', 'app_code', 'files', 'files_own_store'] as const;

export type ExportPartId = (typeof EXPORT_PARTS)[number];

export interface PartSize { count: number; bytes: number }
