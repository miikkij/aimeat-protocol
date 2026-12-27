/**
 * @file bundled-cortex-names.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names of the cortexes the node ships.
 * @structure bundledCortexNames
 * @usage import { bundledCortexNames } from '../component-address/bundled-cortex-names.js';
 * @version-history
 *   v1.0.0 — 2026-12-27 — Moved from cortex/seeder.ts unchanged (folder boundaries, phase 4).
 */
import { readdirSync } from 'node:fs';
import { logger } from '../../utils/logger.js';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = dirname(fileURLToPath(import.meta.url));

/** The cortex names this node ships: one per manifest in public/cortex-bundled. Read once. */
export function bundledCortexNames(): Set<string> {
  if (!shipped) {
    try { shipped = new Set(readdirSync(BUNDLED_DIR).filter(f => f.endsWith('.yaml')).map(f => f.replace(/\.yaml$/, ''))); }
    catch (err) {
      // A node without the folder ships no cortex, so no name is reserved; the seeder warns too.
      logger.warn('Bundled cortex directory not readable, no shipped names reserved', { dir: BUNDLED_DIR, error: String(err) });
      shipped = new Set();
    }
  }
  return shipped;
}

export const BUNDLED_DIR = join(__dirname, '..', '..', '..', 'public', 'cortex-bundled');

let shipped: Set<string> | null = null;
