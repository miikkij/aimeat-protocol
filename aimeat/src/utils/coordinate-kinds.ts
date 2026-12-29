/**
 * @file src/utils/coordinate-kinds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The coordinate prefix of each sellable surface that names its seller:
 *   `apptool:{owner}/{appId}`, `agentwork:{owner}/{agent}`, `aifn:{owner}/{name}`, `datapkg:{owner}/{name}`.
 *   Whose product a coordinate names is decided in services/metered/coordinate.ts; the storage reads the
 *   same prefixes when an erasure takes the seller's name out of them (storage/erased-seller-names.ts).
 *   A loaded skill's coordinate names an account in the same place (`skill:{owner}/{name}`) and is no
 *   product, so it stands beside the kinds; what takes an account's name out of a coordinate reads
 *   ACCOUNT_COORDINATES, which holds both.
 * @structure COORDINATE_KINDS · CoordinateKind · SKILL_COORDINATE · ACCOUNT_COORDINATES
 * @usage import { COORDINATE_KINDS } from '../utils/coordinate-kinds.js';
 * @version-history
 *   v1.1.0 — 2026-12-30 — SKILL_COORDINATE and ACCOUNT_COORDINATES.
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

/** The coordinate prefix of a loaded skill (services/skill/load-usage.ts). */
export const SKILL_COORDINATE = 'skill:';

/** Every coordinate prefix that an account's bare name follows. */
export const ACCOUNT_COORDINATES: readonly string[] = [...Object.values(COORDINATE_KINDS), SKILL_COORDINATE];
