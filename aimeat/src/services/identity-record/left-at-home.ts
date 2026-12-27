/**
 * @file left-at-home.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a person's move left at the old home, as it is stored.
 * @structure LeftAtHome
 * @usage import { LeftAtHome } from '../identity-record/left-at-home.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from identity-record/move-left.ts unchanged (folder boundaries, phase 4).
 */
import { type LeftServices } from '../connections/left-at-home.js';

export interface LeftAtHome extends LeftServices {
  /** The node where they are: the old home. */
  node_id: string;
  /** The names of the home computers that can no longer act in the account there. The person may allow each again. */
  home_computers_ended: string[];
  /** The same in one text, for an AI that reads the answer. */
  note: string;
}
