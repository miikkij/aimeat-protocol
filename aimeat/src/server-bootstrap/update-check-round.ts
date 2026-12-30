/**
 * @file src/server-bootstrap/update-check-round.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a newer AIMEAT is published is asked when the node starts and once a day after
 *   that (services/node/update-check.ts), so an operator who opens a page sees the answer at once, and
 *   a server nobody opens in a browser says it in its log. With node.update_check off a round asks
 *   nobody; the setting is read at each round, so switching it needs no restart.
 *
 *   Each process of a node asks for itself, because each keeps its own answer. The day's report is sent
 *   by one of them (services/node/install-report-daily.ts).
 *
 *   Each process takes a random delay of at most half an hour once, and its daily rounds run that much later,
 *   so servers that were started together do not all ask at one moment again.
 * @structure UPDATE_CHECK_ROUND_MS · updateCheckRound(storage, config) · startUpdateCheckRounds(storage, config)
 * @usage startUpdateCheckRounds(storage, config);   // in the listen callback, index-start.ts
 * @version-history
 *   v1.0.1 — 2026-12-30 — The daily rounds have a random delay (security review portion 97).
 *   v1.0.0 — 2026-12-29 — Initial (node 5.0.0).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { checkAndReport } from '../services/node/update-view.js';
import { asksRegistry, tellsWhom } from '../services/node/update-check.js';
import { logger } from '../utils/logger.js';

export const UPDATE_CHECK_ROUND_MS = 24 * 60 * 60 * 1000;
/** The longest delay of a daily round. With it a round still renews the kept answer before that is a day and an hour old. */
const SPREAD_MS = 30 * 60 * 1000;

/** One round: ask, and log a newer version. Never throws; a failed check has logged its reason. */
export async function updateCheckRound(storage: Storage, config: AimeatConfig): Promise<void> {
  try {
    if (!config.updateCheck) return;
    const s = await checkAndReport(storage, config);
    if (s.updateAvailable) logger.info(`AIMEAT ${s.latest} is published; this node runs ${s.current}. An operator sees the steps in the page header.`);
  } catch (err) {
    logger.warn('node-update-check: the round failed', { error: String(err) });
  }
}

/** The round at start and every day. The timer keeps no process alive. */
export function startUpdateCheckRounds(storage: Storage, config: AimeatConfig): NodeJS.Timeout {
  if (config.updateCheck && !asksRegistry(config)) {
    logger.info(!tellsWhom(config)
      ? `New versions are asked from ${config.updateCheckNode}, at start and once a day. This node tells it nothing.`
      : `New versions are asked from ${config.updateCheckNode}, at start and once a day. The check says how this node is set up${config.updateCheckReport === 'usage' ? ' and which AIMEAT tools are used' : ''}, with no names and no content; AIMEAT_UPDATE_CHECK_REPORT=off sends nothing.`);
  }
  void updateCheckRound(storage, config);
  const delay = Math.random() * SPREAD_MS;
  // process-local: each process asks on its own; the day record lets one of them send the report.
  const timer = setInterval(() => { setTimeout(() => { void updateCheckRound(storage, config); }, delay).unref(); }, UPDATE_CHECK_ROUND_MS);
  timer.unref();
  return timer;
}
