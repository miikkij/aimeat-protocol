/**
 * @file src/services/ledger/budget-alerts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Threshold alerting for the usage ledger (LEDGER / TARGET-017). Evaluates an
 *   owner's live daily LLM spend against their budget and, when it first crosses the warn
 *   (≥80%) or over (≥100%) threshold on a given UTC day, emits ONE `budget_alert`
 *   notification — carrying the biggest-consumer breakdown — into the owner's notification
 *   inbox (which M-ROOM's ATTN band reads) via notify() + the `notifications` SSE domain.
 *
 *   Dedup is per-day, per-threshold: a small state record `budget-alerts.<date>` in the account's
 *   service namespace (services/service-records.ts) records which thresholds already fired so repeated
 *   calls don't spam. It was in the owner's own namespace, where the agent whose spending the alert
 *   tells about could write the mark before the alert was due, and the owner was told nothing. V1 alerts, never
 *   hard-stops (that is a separate operator decision, see the LEDGER spec).
 * @structure
 *   - evaluateBudgetAlerts(storage, ownerGhii) -- evaluate + fire once per threshold per day
 * @usage
 *   import { evaluateBudgetAlerts } from './budget-alerts.js';
 * @version-history
 *   2026-12-23 -- The day's mark is in the account's service namespace, where no agent writes (security
 *     review portion 43, F-57a7df3f29). A mark of the old place is not read: on the day of the update an
 *     alert that already went out can come once more. Old marks end with their own TTL.
 *   2026-11-15 -- The alert opens the AI page, where the daily budget is (wish-ilmoitus-vie-jonnekin-ja-sen-tekstin-voi-kopioida).
 *   2026-11-14 -- notify() passes i18n so the notification is written in its recipient's language
 *     (notiftext.budget_alert, budget_alert_top).
 *   2026-10-18 -- The threshold is marked fired with updateRecord (on the version read) before the
 *     alert is sent, and unmarked again when the send fails.
 *   v1.0.0 -- 2026-07-11 -- Initial creation for LEDGER TARGET-017
 */

import type { Storage } from '../../storage/interface.js';
import { getOwnerBudgetStatus } from './budget.js';
import { notify } from '../notify.js';
import { emitChange } from '../event-bus.js';
import { logger } from '../../utils/logger.js';
import { serviceRecords } from '../service-records.js';
import { opsEvent } from '../node-admin/ops-events.js';

interface AlertState { fired: number[]; updatedAt: string }

/** Another usage event marked the level first, so there is nothing to write and nothing to send. */
class AlreadyFired extends Error {}

/**
 * Evaluate one owner's budget status now and emit a budget alert if a threshold was newly
 * crossed today. Best-effort and idempotent within a day. No-op when no budget is set
 * (dailyBudgetUsd ≤ 0) or spend is still under the warn threshold.
 */
export async function evaluateBudgetAlerts(storage: Storage, ownerGhii: string): Promise<void> {
  const status = await getOwnerBudgetStatus(storage, ownerGhii);
  if (status.dailyBudgetUsd <= 0 || status.level === 'ok') return;

  // Which threshold level are we at? over (100%) supersedes warn (80%).
  const crossed = status.level === 'over' ? 100 : 80;

  const alerts = serviceRecords<AlertState>(storage, 'budget-alerts.', {
    parse: (v) => (Array.isArray((v as AlertState | null)?.fired) ? v as AlertState : null),
  });
  // Crossing 'over' implies 'warn' too — mark both so we don't later also fire the warn.
  const marks = crossed === 100 ? [80, 100] : [80];
  const stateOpts = { ttlHours: 24 * 3 }; // self-clears a few days after the day it covers
  if ((await alerts.get(ownerGhii, status.date))?.fired.includes(crossed)) return; // alerted at this level today

  // The level is marked fired BEFORE the alert is sent, on the version that was read: of two usage
  // events at once, one marks it and sends, and the other finds it marked and writes nothing.
  let firedBefore: number[] = [];
  try {
    await alerts.update(ownerGhii, status.date, (cur) => {
      firedBefore = cur?.fired ?? [];
      if (firedBefore.includes(crossed)) throw new AlreadyFired();
      return { fired: [...new Set([...firedBefore, ...marks])], updatedAt: new Date().toISOString() };
    }, stateOpts);
  } catch (err) {
    if (err instanceof AlreadyFired) return;
    throw err;
  }

  const pct = crossed === 100 ? '100%' : '80%';
  // For a monitoring that takes the kind `ops`: the account and the level, never who spent it.
  opsEvent('budget_alert', crossed === 100 ? 'exhausted' : 'warning', ownerGhii, { percent: crossed, spent_usd: Number(status.spentUsd.toFixed(4)), budget_usd: status.dailyBudgetUsd });
  const top = status.topConsumers
    .map(c => `${c.agentGaii} $${c.costUsd.toFixed(4)}`)
    .join(', ');

  try {
    await notify(storage, ownerGhii, {
      type: 'budget_alert',
      title: `AI budget ${pct} used ($${status.spentUsd.toFixed(4)} / $${status.dailyBudgetUsd})`,
      body: `Today's LLM spend reached ${pct} of the daily budget.`
        + (top ? ` Top consumers: ${top}.` : ''),
      // The daily AI budget and its top consumers are on the AI models page (profile/ai/page.js), not on Agents.
      link: '/v1/profile?tab=ai',
      i18n: {
        key: top ? 'budget_alert_top' : 'budget_alert',
        vars: { pct, spent: status.spentUsd.toFixed(4), budget: status.dailyBudgetUsd, top },
      },
    });
  } catch (err) {
    // The alert did not go out, so the level is unmarked again and the next usage event tries again.
    await alerts.update(ownerGhii, status.date,
      cur => ({ fired: (cur?.fired ?? []).filter(n => firedBefore.includes(n) || !marks.includes(n)), updatedAt: new Date().toISOString() }),
      stateOpts).catch((undo: unknown) => logger.warn('ledger: budget alert mark not undone', { ownerGhii, error: String(undo) }));
    throw err;
  }
  emitChange('notifications', ownerGhii);

  logger.info('ledger: budget alert fired', { ownerGhii, level: status.level, crossed });
}
