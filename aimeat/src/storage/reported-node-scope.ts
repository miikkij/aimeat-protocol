/**
 * @file reported-node-scope.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The key scope a daily usage row gets when an agent REPORTS a call as made on the node's
 *   key. The report is the agent's own word: the node made no such call on its key. So the row keeps a
 *   mark of its own, and the operator's house totals, which count the scope `node` over every owner
 *   (queryUsageDailyAllOwners), leave it out. The account's own reads (queryUsageDaily) give the scope
 *   as it was reported, `node`, so its statement and its groups read as before. The raw event keeps the
 *   claim beside its source `telemetry`.
 * @structure REPORTED_NODE_SCOPE · asReported(row)
 * @usage rows.map(toDaily).map(asReported)
 * @version-history
 *   v1.1.0 — 2026-12-24 — The account's own read marks such a row `reported`, so the monthly bill can tell
 *     it from a call the node made (Jouni, 2026-12-24).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49, F-a279cecaa2).
 */
import type { AgentUsageDailyRecord } from './interface.js';

export const REPORTED_NODE_SCOPE = 'node-reported';

/** A daily row as its own account reads it: a reported node-key call says `node`, and that it was reported. */
export function asReported(row: AgentUsageDailyRecord): AgentUsageDailyRecord {
  return row.apiKeyScope === REPORTED_NODE_SCOPE ? { ...row, apiKeyScope: 'node', reported: true } : row;
}
