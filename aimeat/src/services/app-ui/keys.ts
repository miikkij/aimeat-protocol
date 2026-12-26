/**
 * @file src/services/app-ui/keys.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of an app's stored page layout in its owner's memory.
 * @structure mosaicKey(filename)
 * @usage storage.getMemory(app.ownerGaii, mosaicKey(app.filename))
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved unchanged from service.ts, so closed-record.ts and the service both ask it.
 */

/** The record address, per app file. Stable: later writes and overlays key on it. */
export function mosaicKey(filename: string): string {
  return `atelier.mosaic.${filename}`;
}
