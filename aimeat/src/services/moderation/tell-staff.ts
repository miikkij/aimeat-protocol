/**
 * @file src/services/moderation/tell-staff.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report arrived: tell the people who decide it. The operators hear through the operator
 *   alert `content_reported`, on the channel they chose for it, and each moderator gets a notification.
 *
 *   ONCE AN HOUR AT MOST, for the whole node: the notice says that reports wait, and the reports are read in
 *   one list, so the second one within the hour needs no notice of its own. Only on a node that takes
 *   reports without an account (moderation.public_reports); elsewhere nothing was sent and nothing is.
 * @structure tellStaffOfReport()
 * @usage void tellStaffOfReport({ storage, config });
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial (consumer accounts phase 5, row 6).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { accountLimiter } from '../account/limits.js';
import { emitChange } from '../event-bus.js';
import { raiseOperatorAlert } from '../notifications/operator-alerts.js';
import { notify } from '../notify.js';

const HOUR_MS = 3_600_000;
/** One notice an hour for the node: the count is keyed on one word, not on who reported. */
const noticePace = accountLimiter('limit:report-notice', { windowMs: HOUR_MS, max: 1 }, () => 'told already', () => 'node');

/** The most moderators one notice reaches. */
const MODERATORS_MAX = 50;

/** Tell the operators and the moderators that a report waits. Never throws: the report is stored already. */
export async function tellStaffOfReport(deps: { storage: Storage; config: AimeatConfig }): Promise<void> {
    const { storage, config } = deps;
    if (!config.publicReports) return;
    try {
        if (!(await noticePace('node')).ok) return;
        const notice = {
            type: 'content_reported',
            title: 'Somebody reported content on this server',
            body: 'The report waits for your decision. Ask your AI to show the reports that wait.',
            i18n: { key: 'content_reported', vars: {} },
        };
        await raiseOperatorAlert(deps, 'content_reported', notice);
        for (const name of await storage.listOperatorNames({ limit: MODERATORS_MAX, role: 'moderator' })) {
            const ghii = `${name}@${config.nodeId}`;
            await notify(storage, ghii, notice);
            emitChange('notifications', ghii);
        }
    } catch (err) {
        logger.warn('moderation: nobody could be told of a new report', { error: String(err) });
    }
}
