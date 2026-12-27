/**
 * @file compare-versions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Compares two version numbers of the node.
 * @structure compareVersions
 * @usage import { compareVersions } from '../node/compare-versions.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from federation-admin/overview.ts unchanged (folder boundaries, phase 4).
 */

/**
 * Compare two semver-ish strings. Returns -1, 0 or 1. A missing or non-numeric part sorts lowest,
 * which is what "unknown" should do.
 */
export function compareVersions(a: string | null | undefined, b: string | null | undefined): -1 | 0 | 1 {
  const pa = String(a ?? '').split('.').map(n => parseInt(n, 10));
  const pb = String(b ?? '').split('.').map(n => parseInt(n, 10));
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    const x = Number.isFinite(pa[i]) ? (pa[i] as number) : -1;
    const y = Number.isFinite(pb[i]) ? (pb[i] as number) : -1;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}
