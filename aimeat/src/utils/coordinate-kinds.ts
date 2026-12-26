/**
 * @file src/utils/coordinate-kinds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The coordinate prefix of each sellable surface that names its seller:
 *   `apptool:{owner}/{appId}`, `agentwork:{owner}/{agent}`, `aifn:{owner}/{name}`, `datapkg:{owner}/{name}`.
 *   Whose product a coordinate names is decided in services/metered/coordinate.ts; the storage reads the
 *   same prefixes when an erasure takes the seller's name out of them (storage/erased-seller-names.ts).
 * @structure COORDINATE_KINDS · CoordinateKind
 * @usage import { COORDINATE_KINDS } from '../utils/coordinate-kinds.js';
 * @version-history
 *   v1.0.0 — 2026-12-26 — Moved unchanged from services/metered/coordinate.ts.
 */

/** The coordinate prefix of each sellable surface that names its seller. */
export const COORDINATE_KINDS = {
  'app-tool': 'apptool:',
  'agent-work': 'agentwork:',
  'ai-function': 'aifn:',
  datapackage: 'datapkg:',
} as const;

export type CoordinateKind = keyof typeof COORDINATE_KINDS;
