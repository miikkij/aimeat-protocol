/**
 * @file src/services/agent/face-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The memory key of an app's agent face (./face.ts). In a file of its own, because the
 *   transfer of an app needs the key alone, and the face's other imports run the app's extension, whose
 *   imports lead back to the transfer.
 * @structure agentFaceKey(filename)
 * @usage const key = agentFaceKey('shop.html');   // apps.shop.html.agentface
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved unchanged from services/app/agent-face.ts.
 */

/** The memory key an app's agent face lives under (PUBLIC record, app owner's GHII) —
 *  same identifier family as the WebMCP tool manifest `apps.{filename}.tools`. */
export const agentFaceKey = (filename: string): string => `apps.${filename}.agentface`;
