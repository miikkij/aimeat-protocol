/**
 * @file src/services/payment-reminders/job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The core job `core:payment-reminders` (services/core-jobs/core-jobs.ts, daily): finds the
 *   owners who have an unpaid invoice past its due date (storage.listOwnersWithInvoicesPastDue, in
 *   pages, so every owner is served whatever the others have), and brings each owner's reminder record
 *   up to date (./reminders.ts ensureReminders). That makes the proposal an overdue invoice is due, tells
 *   the owner, and with the owner's `autoSend` setting on mails it, and tries again a mail that did not
 *   go out on an earlier day. Running the job twice makes no second proposal: the owner's record holds
 *   one entry per invoice.
 *
 *   A node with no overdue invoice reads one query and stops. One owner's failure is logged
 *   and the job goes on with the next.
 * @structure runPaymentReminderJob(storage, config)
 * @usage scheduler.registerCoreHandler('payment-reminders', () => runPaymentReminderJob(storage, config));
 * @version-history
 *   v1.1.0 — 2026-12-23 — Reads the owners, not the oldest 5000 invoices of the node, which left out every
 *     owner behind one with many old invoices (security review portion 43, F-d0a81bc7a9).
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { todayIso } from '../finance/invoice-service.js';
import { ensureReminders } from './reminders.js';
import { logger } from '../../utils/logger.js';

/** How many owners one read takes. */
const OWNER_PAGE = 500;

export async function runPaymentReminderJob(storage: Storage, config: AimeatConfig): Promise<{ owners: number; proposed: number; sent: number }> {
  const today = todayIso();
  let owners = 0;
  let proposed = 0;
  let sent = 0;
  for (let after: string | undefined; ;) {
    const page = await storage.listOwnersWithInvoicesPastDue(today, { limit: OWNER_PAGE, ...(after ? { after } : {}) });
    for (const ownerGhii of page) {
      try {
        const out = await ensureReminders({ config, storage }, ownerGhii);
        proposed += out.proposed.length;
        sent += out.sent.length;
      } catch (err) {
        logger.warn('payment-reminders: one owner failed', { owner: ownerGhii, error: String(err) });
      }
    }
    owners += page.length;
    if (page.length < OWNER_PAGE) break;
    after = page.at(-1);
  }
  if (proposed || sent) logger.info('payment-reminders: run finished', { owners, proposed, sent });
  return { owners, proposed, sent };
}
