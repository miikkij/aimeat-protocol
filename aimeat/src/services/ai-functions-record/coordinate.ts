/**
 * @file src/services/ai-functions-record/coordinate.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The exchange coordinate of a sold AI function. The sale (./sale.ts) finds the buyer's
 *   contract by it and the exchange lists the function under it
 *   (services/exchange/internal/projection-ai-function.ts), so both build it here. In a file of its own with no
 *   import, because the exchange took it from the sale, which imports the exchange.
 * @structure functionCoordinate(ownerName, name)
 * @usage const { ext, action } = functionCoordinate('alice', 'summarise');
 * @version-history
 *   v1.0.0 — 2026-12-25 — Moved unchanged from services/ai-functions/internal/sale.ts.
 */

/** The metered coordinate of a sold function: `aifn:<owner>/<name>` and the action `run`. */
export function functionCoordinate(ownerName: string, name: string): { ext: string; action: string } {
  return { ext: `aifn:${ownerName}/${name}`, action: 'run' };
}
