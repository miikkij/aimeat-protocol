/**
 * @file src/tool-catalog/organism-arguments.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The input names a catalog tool uses for an organism id and for the account whose data it
 *   reads, with no node service behind them, so the connector MCP reads them too. The organism agent gate
 *   (mcp/organism-agent-gate.ts) and the others' text notice (mcp/others-text-notice.ts) ask here.
 * @structure ORGANISM_ARGUMENTS · ACCOUNT_ARGUMENTS · organismNamed(input) · accountNamed(input)
 * @usage const id = organismNamed(input);
 * @version-history
 *   v1.0.0 — 2026-12-25 — Initial: ORGANISM_ARGUMENTS moved from mcp/organism-agent-gate.ts.
 */

/** Every top-level input name a catalog tool uses for an organism id. */
export const ORGANISM_ARGUMENTS: readonly string[] = ['organism_id', 'organism'];

/** The input names a read uses for the account whose data it reads; left out, it reads the caller's own. */
export const ACCOUNT_ARGUMENTS: readonly string[] = ['owner', 'app_owner'];

function firstNamed(input: unknown, names: readonly string[]): string | null {
  if (!input || typeof input !== 'object') return null;
  const named = input as Record<string, unknown>;
  return names.map(k => named[k]).find((v): v is string => typeof v === 'string' && !!v) ?? null;
}

/** The first organism id a call's input names, or null. */
export const organismNamed = (input: unknown): string | null => firstNamed(input, ORGANISM_ARGUMENTS);

/** The account a call's input names as the one whose data it reads, or null. */
export const accountNamed = (input: unknown): string | null => firstNamed(input, ACCOUNT_ARGUMENTS);
