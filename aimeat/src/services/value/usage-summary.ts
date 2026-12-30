/**
 * @file src/services/value/usage-summary.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's usage report read, with its argument handling, in one place: GET
 *   /v1/admin/usage/summary and the MCP tool aimeat_admin_usage both call readUsageSummary(), so a
 *   report name, a day, a default window or an owner name is read the same way whichever interface
 *   asked. The caller gates on the operator role before it calls this; nothing here checks it.
 * @structure UsageSummaryInput · UsageSummaryResult · readUsageSummary(storage, config, actor, input)
 * @usage
 *   const r = await readUsageSummary(storage, config, principal, { report: 'tool', from, to });
 *   if (!r.ok) return res.status(400).json(error(config.nodeId, r.code, r.message));
 * @version-history
 *   2026-12-30 — Takes the config in place of the node id: the value report asks the workspace gate with it.
 *   2026-12-23 — A report about one person writes the operator's audit row, on REST and MCP alike
 *     (security review portion 45, F-1639105c76).
 *   2026-11-20 — report value (the node's value report) and rhythm (use per feature and its rhythm); both node-wide only.
 *   v1.0.0 — 2026-11-14 — Initial: moved out of routes/admin/usage.ts so aimeat_admin_usage reads the
 *     same reports with the same validation.
 */
import { readValueReport, type ValueReport } from './report.js';
import { readUsageRhythm, type UsageRhythm } from './usage-rhythm.js';
import { readDataReport, type DataReport } from './data-report.js';
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { readUsageReport, UnknownReportError, dayNDaysAgo, type UsageReport } from '../usage/usage-read.js';
import { recordOperatorSummaryRead } from '../usage/calls-read.js';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** The parameters as the caller has them: query strings from the route, typed values from MCP. */
export interface UsageSummaryInput {
  /** A NODE_REPORTS name, or an OWNER_REPORTS name with `owner`. Defaults to `day`. */
  report?: string;
  /** A bare account name or a full GHII. Absent or empty: the node-wide report. */
  owner?: string;
  /** Inclusive days, YYYY-MM-DD. Default: 30 days ago and today. */
  from?: string;
  to?: string;
  /** `hour` asks for the hour grain; anything else is the day grain. */
  grain?: string;
  /** `false` (or the string `'false'`) leaves the per-bucket series out. */
  series?: boolean | string;
  /** The most groups to return; the report clamps it to 1..2000. */
  limit?: number | string;
}

export type UsageSummaryResult =
  | { ok: true; data: UsageReport | ValueReport | UsageRhythm | DataReport }
  | { ok: false; code: 'INVALID_INPUT'; message: string };

/**
 * Read one operator usage report. A bad day or an unknown report name is INVALID_INPUT. `actor` is the
 * exact principal that asked: a report about one person writes the audit row the raw calls write.
 */
export async function readUsageSummary(
  storage: Storage, config: AimeatConfig, actor: string, input: UsageSummaryInput,
): Promise<UsageSummaryResult> {
  const { nodeId } = config;
  const report = input.report ?? 'day';
  const owner = input.owner ? input.owner : null;
  const from = input.from ?? dayNDaysAgo(30);
  const to = input.to ?? dayNDaysAgo(0);
  if (!ISO_DAY.test(from) || !ISO_DAY.test(to)) {
    return { ok: false, code: 'INVALID_INPUT', message: 'from and to must be YYYY-MM-DD' };
  }
  const grain = input.grain === 'hour' ? 'hour' : 'day';

  // The value report and the rhythm are the node's, counted per feature and never per person: a
  // person's own value report is theirs to read (GET /v1/usage/summary), not the operator's.
  if (report === 'value' || report === 'rhythm' || report === 'data') {
    if (owner) return { ok: false, code: 'INVALID_INPUT', message: `The ${report} report is node-wide here; a person reads their own with aimeat_usage_report.` };
    if (report === 'rhythm') return { ok: true, data: await readUsageRhythm(storage, { from, to }) };
    if (report === 'data') return { ok: true, data: await readDataReport(storage, nodeId, { kind: 'node' }, { from, to }) };
    return { ok: true, data: await readValueReport({ storage, config }, { kind: 'node' }, { from, to }) };
  }

  // A bare owner name and a full GHII both work; the operator types whichever they have.
  const ownerGhii = owner ? (owner.includes('@') ? owner : `${owner}@${nodeId}`) : undefined;
  try {
    const data = await readUsageReport(storage, {
      report,
      scope: owner ? 'owner' : 'node',
      ownerGhii,
      from, to, grain,
      series: input.series !== false && input.series !== 'false',
      limit: Number(input.limit) || undefined,
    });
    if (ownerGhii) recordOperatorSummaryRead(actor, { inspected: ownerGhii, report, from, to });
    return { ok: true, data };
  } catch (err) {
    if (err instanceof UnknownReportError) return { ok: false, code: 'INVALID_INPUT', message: err.message };
    throw err;
  }
}
