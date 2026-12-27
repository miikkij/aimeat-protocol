/**
 * @file artifact-finding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape of one finding the node makes about an app's bytes.
 * @structure AppArtifactFinding
 * @usage import { AppArtifactFinding } from '../app-record/artifact-finding.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from app/artifact-lint.ts unchanged (folder boundaries, phase 4).
 */

/**
 * One finding, shaped so an agent can act on it without prose parsing: a curated pitfall id, the
 * URL that explains it in full, and a message written for whoever built the app.
 */
export interface AppArtifactFinding {
  /** A curated appdev-pitfall id — GET /v1/appdev/pitfalls/{pitfall} has the full entry. */
  pitfall: string;
  severity: 'critical' | 'warn';
  message: string;
  /** Where the full entry lives. Node-relative, like every other link in a publish response. */
  url: string;
}
