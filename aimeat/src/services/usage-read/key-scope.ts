/**
 * @file src/services/usage-read/key-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whose key paid for a usage row, and who says so.
 *
 *   The node knows which key a call was paid with only when it made the call. An agent also reports
 *   calls it made elsewhere (telemetry), and names a key in the report. The node's own key never
 *   leaves the node, so a reported call was not made on it, and the operator's figure for that key
 *   counted money nobody had spent (security review portion 31).
 *
 *   SO THE DAILY ROW OF A REPORTED CALL HAS A SCOPE OF ITS OWN, `node-reported`. The operator's
 *   readers ask for `node` and get what the node paid. The owner's readers ask statedKeyScope() and get
 *   the key the agent named, as before. The raw event is unchanged: it holds the reported key and
 *   `source: 'telemetry'`, which already tells the two apart.
 *
 *   THE MONTH'S BILL ASKS billedKeyScope(): only a call the node made itself is billable.
 * @structure TELEMETRY_SOURCE · dailyKeyScope · statedKeyScope · billedKeyScope
 * @usage
 *   apiKeyScope: dailyKeyScope(event)       // the daily row's key (metering.ts)
 *   statedKeyScope(row.apiKeyScope)          // 'node' | 'own', for the owner's own usage split
 *   billedKeyScope(row)                      // 'node' | 'own', for the month's bill
 * @version-history
 *   v1.1.0 — 2026-12-24 — billedKeyScope: a reported call is never billable (Jouni, 2026-12-24).
 *   v1.0.1 — 2026-12-24 — The mark itself is storage/reported-node-scope.ts, which the storage reads use too.
 *   v1.0.0 — 2026-12-22 — Initial (security review portion 31).
 */
import { REPORTED_NODE_SCOPE } from '../../storage/reported-node-scope.js';

/** The `source` of a call an agent reported, which the node did not make. */
export const TELEMETRY_SOURCE = 'telemetry';

/** The scope a usage event is counted under in the daily table. */
export function dailyKeyScope(event: { apiKeyScope: string; source: string }): string {
  return event.apiKeyScope === 'node' && event.source === TELEMETRY_SOURCE ? REPORTED_NODE_SCOPE : event.apiKeyScope;
}

/** The scope a daily row's calls were stated under: what the node recorded, or what the agent reported. */
export function statedKeyScope(scope: string): string {
  return scope === REPORTED_NODE_SCOPE ? 'node' : scope;
}

/**
 * The side of the month's bill a daily row is on. `node`, the billable side, is only for calls the node
 * made itself on its own key. A reported call is `own`, whoever reported it, an agent or the account
 * holder in person: the node did not see the call and cannot check it (Jouni, 2026-12-24).
 */
export function billedKeyScope(row: { apiKeyScope: string; reported?: true }): string {
  return row.reported || row.apiKeyScope === REPORTED_NODE_SCOPE ? 'own' : row.apiKeyScope;
}
