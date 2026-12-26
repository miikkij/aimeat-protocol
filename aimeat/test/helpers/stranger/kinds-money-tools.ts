/**
 * @file test/helpers/stranger/kinds-money-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The names of the catalog's tools that a list of kinds takes. The check counts a tool as
 *   asked when a kind has arguments for it, and the suite asks it only when the agent is offered it: the
 *   suite of area "money" compares the two, so a permission its agent lacks fails instead of skipping.
 * @structure namedToolsOf
 * @usage const missing = namedToolsOf(moneyKinds).filter((name) => !offered.has(name));
 * @version-history
 *   2026-12-26 -- Initial (consumer accounts phase 3).
 */
import { CLI_FALLBACK_TOOL_DEFINITIONS } from '../../../src/tool-catalog/definitions.js';
import type { Kind } from './kind.js';
import { PAPER_WORLD } from './world.js';

/** Every tool of the catalog that one of `kinds` has arguments for. */
export function namedToolsOf(kinds: Kind[]): string[] {
    return CLI_FALLBACK_TOOL_DEFINITIONS
        .filter((t) => kinds.some((k) => k.args(PAPER_WORLD, t.input as Record<string, unknown>, 'x', t.name) !== null))
        .map((t) => t.name);
}
