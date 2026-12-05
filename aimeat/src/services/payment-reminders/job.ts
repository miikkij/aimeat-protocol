/**
 * @file src/services/payment-reminders/job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The core job `core:payment-reminders` (services/core-jobs.ts, daily): finds the
 *   owners who have an unpaid invoice past its due date, one node-wide read
 *   (storage.listInvoicesPastDue), and brings each owner's reminder record up to date
 *   (./reminders.ts ensureReminders). That makes the proposal an overdue invoice is due, tells the
 *   owner, and with the owner's `autoSend` setting on mails it. Running the job twice makes no
 *   second proposal: the owner's record holds one entry per invoice.
 *
 *   A node with no overdue invoice reads one indexed query and stops. One owner's failure is logged
 *   and the job goes on with the next.
 * @structure runPaymentReminderJob(storage, config)
 * @usage scheduler.registerCoreHandler('payment-reminders', () => runPaymentReminderJob(storage, config));
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12 #10).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { todayIso } from '../finance/invoice-service.js';
import { ensureReminders } from './reminders.js';
import { logger } from '../../utils/logger.js';

/** The most past-due invoices one run reads; the oldest due dates come first. */
const SCAN_LIMIT = 5000;

export async function runPaymentReminderJob(storage: Storage, config: AimeatConfig): Promise<{ owners: number; proposed: number; sent: number }> {
  const pastDue = await storage.listInvoicesPastDue(todayIso(), SCAN_LIMIT);
  const owners = [...new Set(pastDue.map((inv) => inv.ownerGhii))];
  let proposed = 0;
  let sent = 0;
  for (const ownerGhii of owners) {
    try {
      const out = await ensureReminders({ config, storage }, ownerGhii);
      proposed += out.proposed.length;
      sent += out.sent.length;
    } catch (err) {
      logger.warn('payment-reminders: one owner failed', { owner: ownerGhii, error: String(err) });
    }
  }
  if (proposed || sent) logger.info('payment-reminders: run finished', { owners: owners.length, proposed, sent });
  return { owners: owners.length, proposed, sent };
}
