/**
 * @file src/services/usage/calls-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one read of raw usage rows (one row per call): the stored rows and the ones still
 *   in this process's write buffer, each once, newest first. The operator's raw drill
 *   (GET /v1/admin/usage/calls), the account's trail (services/activity/place-trail.ts) and the gateway views
 *   (services/mcp-client/gateway-view.ts) all read through it, so a call made seconds ago is in every
 *   one of them and no reader keeps a merge of its own.
 *
 *   The audit row of an operator's read of other people's calls is written here too
 *   (recordOperatorCallsRead), so the raw drill and the gateway view record the same thing.
 * @structure readUsageCalls · recordOperatorCallsRead · recordOperatorSummaryRead
 * @usage const rows = await readUsageCalls(storage, { ownerGhii, surface: 'mcp-remote', limit: 31 });
 * @version-history
 *   v1.2.0 — 2026-12-23 — A call being written from the buffer to the store is in the read
 *     (usage-buffer.ts readWithWaitingCalls, security review portion 49).
 *   v1.1.0 — 2026-12-23 — recordOperatorSummaryRead(): the same row for one person's usage report
 *     (security review portion 45, F-1639105c76).
 *   v1.0.0 — 2026-12-06 — Initial: the merge of stored and buffered rows that four readers each kept.
 */
import type { Storage, UsageCallFilter, UsageCallRecord } from '../../storage/interface.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { readWithWaitingCalls, recordUsageCall } from './usage-buffer.js';

/** The rows the filter names, stored and buffered, each once, newest first, at most `filter.limit`. */
export async function readUsageCalls(storage: Storage, filter: UsageCallFilter): Promise<UsageCallRecord[]> {
  const { stored, waiting } = await readWithWaitingCalls(filter, () => storage.listUsageCalls(filter));
  const seen = new Set(stored.map((r) => r.id));
  const rows = [...waiting.filter((r) => !seen.has(r.id)), ...stored]
    .sort((a, b) => (a.ts < b.ts ? 1 : a.ts > b.ts ? -1 : 0));
  return typeof filter.limit === 'number' && filter.limit > 0 ? rows.slice(0, filter.limit) : rows;
}

/**
 * The audit row of an operator reading other people's calls: who read (`actor`, the operator in
 * person or the operator's agent), whose (`inspected`, or every account), how many rows came back.
 */
export function recordOperatorCallsRead(actor: string, read: { inspected?: string; returned: number; from?: string; to?: string }): void {
  const { inspected, ...meta } = read;
  recordUsageRead(actor, 'usage.calls', inspected, meta);
}

/** The audit row of an operator reading one person's usage report: whose, which report, which days. */
export function recordOperatorSummaryRead(actor: string, read: { inspected: string; report: string; from: string; to: string }): void {
  const { inspected, ...meta } = read;
  recordUsageRead(actor, 'usage.summary', inspected, meta);
}

function recordUsageRead(actor: string, coordinate: string, inspected: string | undefined, meta: Record<string, unknown>): void {
  recordUsageCall({
    ownerGhii: ownerGhiiOf(actor),
    actorGaii: actor,
    actorKind: 'operator',
    surface: 'operator',
    coordinate,
    counterpartyGhii: inspected ?? '',
    outcome: 'ok',
    meta: { inspected: inspected ?? '(all owners)', ...meta },
  });
}
