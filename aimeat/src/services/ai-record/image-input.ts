/**
 * @file image-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A picture a model works from, as its caller read it.
 * @structure ImageInput
 * @usage import { ImageInput } from '../ai-record/image-input.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from ai-inputs/call-files.ts unchanged (folder boundaries, phase 4).
 */

/** One input picture of an image call, read: its bytes and the format sniffed from them. */
export interface ImageInput {
  data: Buffer;
  mime: string;
}
