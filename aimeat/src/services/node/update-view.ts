/**
 * @file src/services/node/update-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The version check with what it tells and what it is told, for its callers: the operator's
 *   read (GET /v1/admin/node-update and aimeat_admin_node_update), the round at start and once a day
 *   (server-bootstrap/update-check-round.ts), and the answer to another node's report
 *   (POST /v1/releases/check).
 * @structure nodeUpdateView(storage, config, opts) · checkAndReport(storage, config) · answerReport(storage, config, body)
 * @usage res.json(success(config.nodeId, await nodeUpdateView(storage, config, { refresh })));
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (Jouni, 2026-12-29; node 5.0.0).
 */
import type { AimeatConfig } from '../../config.js';
import type { ReportLevel } from '../../config/update-check.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { parseReport, type InstallReport } from './install-report.js';
import { claimDailyReport, lastReport } from './install-report-daily.js';
import { countReport, countsReports } from './install-tally.js';
import { detectInstall, getNodeUpdateStatus, latestReleaseView, tellsWhom, type LatestReleaseView, type NodeUpdateStatus } from './update-check.js';

/** So many reports are being counted at most; one that comes on top of them is answered and not counted. */
const COUNTING_MAX = 100;
// process-local: each process limits its own work.
let counting = 0;

export interface NodeUpdateView extends NodeUpdateStatus {
  /** What this node tells about itself with the check, and the setting that decides it. */
  report: {
    level: ReportLevel;
    /** The node that is told, or null when nobody is. */
    to: string | null;
    /** The last daily report, word for word. */
    last: { at: string; report: InstallReport } | null;
    setting: 'node.update_check_report';
  };
}

export async function nodeUpdateView(storage: Storage, config: AimeatConfig, opts: { refresh?: boolean } = {}): Promise<NodeUpdateView> {
  const status = await getNodeUpdateStatus(config, opts);
  return { ...status, report: { level: config.updateCheckReport, to: tellsWhom(config), last: await lastReport(storage, config), setting: 'node.update_check_report' } };
}

/** Ask now, with today's report when it has not been sent yet. A report that did not arrive is sent at the next round. */
export async function checkAndReport(storage: Storage, config: AimeatConfig): Promise<NodeUpdateStatus> {
  const daily = tellsWhom(config) ? await claimDailyReport(storage, config, detectInstall().method).catch((err: unknown) => {
    logger.warn('node-update-check: today\'s report could not be made; asking without it', { error: String(err) });
    return null;
  }) : null;
  const status = await getNodeUpdateStatus(config, { refresh: true, report: daily?.report });
  // A node that answered has the report, also when it could not name a version.
  if (status.error && !status.sourceRunning) await daily?.undo();
  return status;
}

/**
 * Another node's report: count it when it is that node's first of the day, and answer the newest version,
 * the version this node runs and what it recommends. Null when the body names no version.
 */
export async function answerReport(storage: Storage, config: AimeatConfig, body: unknown): Promise<LatestReleaseView | null> {
  const report = parseReport(body);
  if (!report) return null;
  // The answer does not wait for the count: many reports write one record, and the node that asks gives up after 8 s.
  if (countsReports(config) && counting < COUNTING_MAX) {
    counting++;
    void countReport(storage, config, report)
      .catch((err: unknown) => logger.warn('node-update-check: a report was not counted', { error: String(err) }))
      .finally(() => { counting--; });
  }
  return latestReleaseView(config, { report });
}
