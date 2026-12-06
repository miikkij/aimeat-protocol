/**
 * @file src/services/usage/calls-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one read of raw usage rows (one row per call): the stored rows and the ones still
 *   in this process's write buffer, each once, newest first. The operator's raw drill
 *   (GET /v1/admin/usage/calls), the account's trail (services/place-trail.ts) and the gateway views
 *   (services/mcp-client/gateway-view.ts) all read through it, so a call made seconds ago is in every
 *   one of them and no reader keeps a merge of its own.
 *
 *   The audit row of an operator's read of other people's calls is written here too
 *   (recordOperatorCallsRead), so the raw drill and the gateway view record the same thing.
 * @structure readUsageCalls · recordOperatorCallsRead
 * @usage const rows = await readUsageCalls(storage, { ownerGhii, surface: 'mcp-remote', limit: 31 });
 * @version-history
 *   v1.0.0 — 2026-12-06 — Initial: the merge of stored and buffered rows that four readers each kept.
 */
import type { Storage, UsageCallFilter, UsageCallRecord } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { pendingUsageCalls, recordUsageCall } from './usage-buffer.js';

/** The rows the filter names, stored and buffered, each once, newest first, at most `filter.limit`. */
export async function readUsageCalls(storage: Storage, filter: UsageCallFilter): Promise<UsageCallRecord[]> {
  const stored = await storage.listUsageCalls(filter);
  const seen = new Set(stored.map((r) => r.id));
  const rows = [...pendingUsageCalls(filter).filter((r) => !seen.has(r.id)), ...stored]
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return typeof filter.limit === 'number' && filter.limit > 0 ? rows.slice(0, filter.limit) : rows;
}

/**
 * The audit row of an operator reading other people's calls: who read (`actor`, the operator in
 * person or the operator's agent), whose (`inspected`, or every account), how many rows came back.
 */
export function recordOperatorCallsRead(actor: string, read: { inspected?: string; returned: number; from?: string; to?: string }): void {
  recordUsageCall({
    ownerGhii: ownerGhiiOf(actor),
    actorGaii: actor,
    actorKind: 'operator',
    surface: 'operator',
    coordinate: 'usage.calls',
    counterpartyGhii: read.inspected ?? '',
    outcome: 'ok',
    meta: { inspected: read.inspected ?? '(all owners)', returned: read.returned, from: read.from, to: read.to },
  });
}
