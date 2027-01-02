/**
 * @file src/services/core-jobs/job-seeding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Seeds the core scheduled-job records (with cron expressions) into storage at startup:
 *   a missing job is created, a job nobody changed follows this build's name and cron, and a job an
 *   operator moved or switched off keeps that (services/seed/stamped-seed.ts). Feature-gated jobs are
 *   seeded per config (consent, personal nodes, verification nonce cleanup).
 *
 * @structure
 *   - CoreJobDef: shape of a seeded job (id, name, coreHandler, cron)
 *   - seedCoreScheduledJobs(config, storage): builds the job list and brings each job into step
 *   - coreJobSeedContent(job): the fields the seed owns and compares
 *
 * @version-history
 *   2027-01-02 — core:consent-audit-prune is seeded on every node: refused reads are audited with the
 *     consent layer off too, and nothing deleted those rows there.
 *   2027-01-02 — Seed core:session-prune (nightly, 03:31): sessions that ended more than 30 days ago.
 *   2026-12-25 — Seed core:publish-waiting (every ten minutes): posts that wait or that nobody finished.
 *   2026-12-25 — Seed core:compliance-report-prune (nightly, 03:33; security review, item 52.3; Jouni, 2026-12-24).
 *   2026-12-24 — Seed core:reuse-daily (daily, 06:35).
 *   2026-12-23 — The two jobs that send mail are seeded on every node, because the operator may set the mail
 *     server while the node runs; each does nothing while mail is off (security review portion 50, C3).
 *   2026-12-22 — Seed core:capability-log-prune (nightly, 03:28): the capability call log past its retention.
 *   2026-12-23 — Seed core:compliance-report-mail (daily 05:45): the compliance report by email.
 *   2026-12-23 — Seed core:app-error-retention (daily 04:37; wish-appivirheiden-kuittaus-yll-pit-j-n-listalta).
 *   2026-12-24 — Seed core:team-start-weekly (Mondays 08:35): the weekly start message of a team that has it on.
 *   2026-12-20 — Seed core:app-version-retention (daily 04:23; wish-sovellusten-versiohistorian-s-ilytys).
 *   2026-12-15 — Seed core:federation-work-outbox (every minute) and core:federation-work-settlement (daily, 02:35) (federation phase 5.4).
 *   2026-12-11 — Seed core:publish-history-prune (nightly, 03:25): finished publish attempts past their retention.
 *   2026-12-08 — Seed core:app-space-unused (Sundays 04:29): the app spaces nobody read in 12 months.
 *   2026-12-08 — Seed core:legal-hold-sweep (daily 05:47) and core:app-custody-reminder (Mondays 08:13).
 *   2026-12-05 — Seed core:company-booking-retention (hourly at :37).
 *   2026-12-01 — Seed core:app-domains-sweep (every ten minutes).
 *   2026-11-21 — Seeded through seedStamped: a cron changed here reaches every node whose job nobody
 *     changed. Until now seeding was create-if-absent, so a changed cron did nothing to an existing node.
 *   2026-11-20 — Seed core:report-subscriptions (every 15 minutes): the due report subscriptions.
 *   2026-11-20 — Seed core:value-fold (03:45): the value signals' old day counts become week counts.
 *   2026-11-19 — Seed core:kyc-lists (05:10) and core:kyc-daily (06:20): customer due diligence.
 *   2026-11-14 — Seed core:team-weekly (Fridays 14:05): the team's week to its leads.
 *   2026-11-14 — Seed core:help-sweep (hourly at :23) and core:help-report (daily 04:30): Ask someone who knows.
 *   2026-11-04 — Seed core:outbox-sweep (every minute): stored webhook and mail retries resumed (codebase analysis 2026-11-03, HA 1.5).
 *   2026-11-01 — Seed core:datapackage-freshness (hourly at :47): owners of stale data packages are told once (plan D6.2).
 *   2026-10-28 — Seed core:compliance-ask-makers (daily 08:15): the makers of AI apps with EU AI Act questions open are asked.
 *   2026-10-25 — Seed core:held-label-release (daily 05:41; secaudit2026oct22, app-label-recycled-after-delete).
 *   2026-10-29 — Seed core:file-store-sweep (daily 03:37).
 *   2026-10-25 — Seed core:mcp-client-cleanup (daily 04:53; secaudit2026oct22, dcr-unbounded-client-records).
 *   2026-10-25 — Seed core:internet-opening-sweep (hourly at :12).
 *   2026-10-18 — Seed core:subscription-renewals (daily 05:19; Comicland v3 A-5).
 *   2026-10-15 — Seed core:gate-expiry (every 10 minutes; feature-list audit #59) and
 *     core:intake-thread-retention (hourly at :50; feature-list audit #64).
 *   v1.13.0 — 2026-10-09 — Seed core:nonce-cleanup on every node, not only with FTN or EUDIW on
 *     (secrets audit 2026-10-09, chapter 2).
 *   v1.12.0 — 2026-10-09 — Seed core:device-auth-cleanup (every 5 minutes).
 *   v1.11.0 — 2026-10-08 — Seed core:behaviour-fixer (weekly, Monday 06:17): the on-page behaviour fixing agent.
 *   v1.10.0 — 2026-10-08 — Seed core:ucp-upkeep (every 5 minutes): UCP order webhooks tried again.
 *   v1.9.0 — 2026-10-02 — Seed core:package-peer-cleanup (daily, 05:29): unused packages-only peers removed.
 *   v1.8.0 — 2026-10-02 — Seed core:package-renewals (daily, 05:13): automatic renewals of the package
 *     update services this node sold (package-renewals.ts).
 *   v1.7.0 — 2026-09-30 — Seed core:classification-audit-prune (nightly, 03:35) on every node; the
 *     prune had run inside core:consent-audit-prune, which exists only with consent on.
 *   v1.6.0 — 2026-09-29 — Seed core:classification-queue (hourly, :25): the Content Classifier's queue
 *     (TARGET-082 V3).
 *   v1.5.0 — 2026-09-28 — Seed core:package-upstream-check (daily, 04:41): installed packages brought up
 *     to what their source node serves.
 *   v1.4.0 — 2026-09-28 — Seed core:ai-catalog-refresh (daily, 04:17; refreshes when due, System 2 V4).
 *   v1.3.0 — 2026-09-25 — Seed core:usage-visit-retention (nightly, 03:40): the privacy notice's
 *     thirteen months for a visit record that names an account.
 *   v1.2.0 — 2026-09-19 — Seed core:ai-decision-prune (nightly, 03:20; TARGET-080).
 *   v1.1.0 — 2026-08-14 — Seed core:usage-rollup (every 5 min) and core:usage-archive (nightly).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { seedStamped } from '../seed/stamped-seed.js';

interface CoreJobDef {
  id: string;
  name: string;
  coreHandler: string;
  cron: string;
}

/**
 * Seed core scheduled jobs into storage (idempotent -- only creates if not already present).
 */
export async function seedCoreScheduledJobs(config: AimeatConfig, storage: Storage): Promise<void> {
  const jobs: CoreJobDef[] = [
    { id: 'core:daily-allowance', name: 'Daily Allowance', coreHandler: 'daily-allowance', cron: '0 0 * * *' },
    { id: 'core:work-timeout', name: 'Work Timeout Expiry', coreHandler: 'work-timeout', cron: '* * * * *' },
    { id: 'core:memory-ttl-cleanup', name: 'Memory TTL Cleanup', coreHandler: 'memory-ttl-cleanup', cron: '*/5 * * * *' },
    { id: 'core:board-post-ttl-cleanup', name: 'Board Post TTL Cleanup', coreHandler: 'board-post-ttl-cleanup', cron: '*/10 * * * *' },
    { id: 'core:dispute-timeout', name: 'Dispute Auto-Escalation', coreHandler: 'dispute-timeout', cron: '0 * * * *' },
    // Work between two servers (federation phase 5.4): moves the other server did not take, sent again every
    // minute while one waits; and the daily settlement with each other server at 02:35.
    { id: 'core:federation-work-outbox', name: 'Federation Work Outbox', coreHandler: 'federation-work-outbox', cron: '* * * * *' },
    { id: 'core:federation-work-settlement', name: 'Federation Work Settlement', coreHandler: 'federation-work-settlement', cron: '35 2 * * *' },
    { id: 'core:execution-log-prune', name: 'Execution Log Prune', coreHandler: 'execution-log-prune', cron: '0 3 * * *' },
    // The AI-job day logs, pruned to the retention window. 03:10, after the execution-log prune.
    { id: 'core:ai-job-log-prune', name: 'AI Job Log Prune', coreHandler: 'ai-job-log-prune', cron: '10 3 * * *' },
    // Decision records past AIMEAT_DECIDE_RETENTION_DAYS (TARGET-080). 03:20, after the two above.
    { id: 'core:ai-decision-prune', name: 'AI Decision Prune', coreHandler: 'ai-decision-prune', cron: '20 3 * * *' },
    // Finished publish attempts past AIMEAT_CONNECT_PUBLISH_HISTORY_RETENTION_DAYS. 03:25, after the three above.
    { id: 'core:publish-history-prune', name: 'Publish History Prune', coreHandler: 'publish-history-prune', cron: '25 3 * * *' },
    // Posts through connections that wait, or that a stopped node left in the middle (connections/waiting-job.ts).
    // Every ten minutes at :04; a node with none reads two indexed queries and stops.
    { id: 'core:publish-waiting', name: 'Posts That Wait', coreHandler: 'publish-waiting', cron: '4,14,24,34,44,54 * * * *' },
    // Capability call log lines past AIMEAT_CAPABILITY_LOG_RETENTION_DAYS. 03:28, after the four above.
    { id: 'core:capability-log-prune', name: 'Capability Call Log Prune', coreHandler: 'capability-log-prune', cron: '28 3 * * *' },
    // Sessions that ended more than 30 days ago (services/sign-in/session-prune.ts). 03:31.
    { id: 'core:session-prune', name: 'Ended Session Prune', coreHandler: 'session-prune', cron: '31 3 * * *' },
    // Stored compliance reports past AIMEAT_COMPLIANCE_REPORT_RETENTION_DAYS. 03:33, after the six above.
    { id: 'core:compliance-report-prune', name: 'Compliance Report Prune', coreHandler: 'compliance-report-prune', cron: '33 3 * * *' },
    { id: 'core:designbook-aging', name: 'Design Book Aging', coreHandler: 'designbook-aging', cron: '0 5 * * *' },
    // Customer due diligence (services/kyc/jobs.ts): the sanctions lists at 05:10, reviews and purge at 06:20.
    { id: 'core:kyc-lists', name: 'KYC Sanctions Lists', coreHandler: 'kyc-lists', cron: '10 5 * * *' },
    { id: 'core:kyc-daily', name: 'KYC Reviews and Retention', coreHandler: 'kyc-daily', cron: '20 6 * * *' },
    // Daily at 04:17; the handler refreshes only when AIMEAT_AI_CATALOG_REFRESH says it is due.
    { id: 'core:ai-catalog-refresh', name: 'AI Model Catalogue Refresh', coreHandler: 'ai-catalog-refresh', cron: '17 4 * * *' },
    // Installed packages brought up to what their source node serves now (package-upstream-refresh.ts).
    // Daily at 04:41; the handler does nothing while package federation is off.
    { id: 'core:package-upstream-check', name: 'Package Update Check', coreHandler: 'package-upstream-check', cron: '41 4 * * *' },
    // Automatic renewals of the package update services this node sold (package-renewals.ts). Daily at
    // 05:13; three days before a date, once per period; nothing to do on a node that sells nothing.
    { id: 'core:package-renewals', name: 'Package Automatic Renewals', coreHandler: 'package-renewals', cron: '13 5 * * *' },
    // Subscriptions to an extension's plans renewed on the kept card (commerce/subscriptions.ts). Daily
    // at 05:19; three days before the end, once per period; nothing to do on a node that sells none.
    { id: 'core:subscription-renewals', name: 'Subscription Renewals', coreHandler: 'subscription-renewals', cron: '19 5 * * *' },
    // Packages-only peers nothing uses any more (no grant, nobody's seller, 30 days old) removed
    // (package-peer-limits.ts). Daily at 05:29; nothing to do on a node that is no repository.
    { id: 'core:package-peer-cleanup', name: 'Package Peer Cleanup', coreHandler: 'package-peer-cleanup', cron: '29 5 * * *' },
    // Mark still-pending email invitations expired once their TTL passes (lazy checks also enforce this).
    { id: 'core:invitation-expiry', name: 'Invitation Expiry', coreHandler: 'invitation-expiry', cron: '*/10 * * * *' },
    // Gate approvals past their deadline (a member's suggested workspace change: 30 days) expired
    // even when nobody opens the list or the decision.
    { id: 'core:gate-expiry', name: 'Gate Approval Expiry', coreHandler: 'gate-expiry', cron: '*/10 * * * *' },
    // Visitor conversations of public intake forms deleted on the retention date the form promised.
    // Hourly at :50; a node with no intake form reads one indexed query and stops.
    { id: 'core:intake-thread-retention', name: 'Intake Conversation Retention', coreHandler: 'intake-thread-retention', cron: '50 * * * *' },
    // A company's bookings past their retention time: the booker's name and email removed, declined
    // and cancelled ones removed. Hourly at :37; a node with no booking reads one prefix and stops.
    { id: 'core:company-booking-retention', name: 'Company Booking Retention', coreHandler: 'company-booking-retention', cron: '37 * * * *' },
    // Operator storage-growth telemetry: capture a per-table row-count snapshot every hour.
    { id: 'core:storage-stats-snapshot', name: 'Storage Stats Snapshot', coreHandler: 'storage-stats-snapshot', cron: '0 * * * *' },
    // The compliance report for the month that just ended. 04:00 on the first, after the nightly
    // usage rollup and archive at 03:xx, so the month it reports on is fully folded before it reads.
    { id: 'core:compliance-report-monthly', name: 'Monthly Compliance Report', coreHandler: 'compliance-report-monthly', cron: '0 4 1 * *' },
    // The compliance report by email to the addresses the operator chose (compliance-report/report-mail.ts):
    // weekly on Mondays, monthly on the first. Every day at 05:45, so a report a stopped node missed
    // leaves the next morning; a node with no address reads one record and stops.
    { id: 'core:compliance-report-mail', name: 'Compliance Report by Email', coreHandler: 'compliance-report-mail', cron: '45 5 * * *' },
    // Ask someone who knows: the hourly round at :23 (reroute, deadlines, expiry, stale kept answers),
    // and the report job daily at 04:30, which makes the figures when a week or a month has ended.
    { id: 'core:help-sweep', name: 'Ask Someone Who Knows: Hourly Round', coreHandler: 'help-sweep', cron: '23 * * * *' },
    { id: 'core:help-report', name: 'Ask Someone Who Knows: Report', coreHandler: 'help-report', cron: '30 4 * * *' },
    // The makers of apps that use AI with EU AI Act questions open get one message with a ready prompt.
    // Daily at 08:15, in working hours; the same app is asked again only after a fortnight.
    { id: 'core:compliance-ask-makers', name: 'Ask App Makers for AI Act Answers', coreHandler: 'compliance-ask-makers', cron: '15 8 * * *' },
    // Data packages whose producer missed three promised runs; each owner is told once per stale spell
    // (datapackage/freshness-sweep.ts). Hourly at :47; a node with no scheduled package reads one scan.
    { id: 'core:datapackage-freshness', name: 'Data Package Freshness', coreHandler: 'datapackage-freshness', cron: '47 * * * *' },
    // Shared material (reuse/watches.ts): folders of computers away for a month go, and saved searches
    // ask the open data catalogues once a day. 06:35; a node with neither reads two scans and stops.
    { id: 'core:reuse-daily', name: 'Shared Material: Daily Round', coreHandler: 'reuse-daily', cron: '35 6 * * *' },
    // Unpaid invoices past their due date get their payment reminder proposal (payment-reminders/job.ts).
    // Daily at 07:40, before working hours; a node with no overdue invoice reads one query and stops.
    { id: 'core:payment-reminders', name: 'Payment Reminders', coreHandler: 'payment-reminders', cron: '40 7 * * *' },
  ];

  if (config.consentEnabled) {
    jobs.push({ id: 'core:consent-expiry', name: 'Consent Expiry', coreHandler: 'consent-expiry', cron: '*/10 * * * *' });
  }
  // Prune consent-audit entries past the retention window (config.consentAuditRetentionDays). Daily at
  // 03:30, on every node: a refused read is audited with the consent layer off too.
  jobs.push({ id: 'core:consent-audit-prune', name: 'Consent Audit Prune', coreHandler: 'consent-audit-prune', cron: '30 3 * * *' });

  if (config.personalNodesEnabled) {
    jobs.push({ id: 'core:mailbox-cleanup', name: 'Mailbox Cleanup', coreHandler: 'mailbox-cleanup', cron: '*/10 * * * *' });
  }

  // Onboarding rescue: hourly pass over day-old accounts with no MCP session (UX-remake v3, P3).
  jobs.push({ id: 'core:mcp-onboarding-rescue', name: 'MCP Onboarding Rescue', coreHandler: 'mcp-onboarding-rescue', cron: '15 * * * *' });
  // Once a day is the most this may ever run: the work is a fortnight-scale comparison, and a
  // more frequent pass buys nothing while multiplying the chance of a mistake reaching an inbox.
  // A changed cron reaches every node whose job nobody changed (seedStamped below).
  jobs.push({ id: 'core:inactivity-nudge', name: 'Inactivity Nudge', coreHandler: 'inactivity-nudge', cron: '40 9 * * *' });

  jobs.push({ id: 'core:capability-aggregation', name: 'Capability Aggregation', coreHandler: 'capability-aggregation', cron: '*/5 * * * *' });

  // Every node, not only with FTN or EUDIW on: every outside sign-in round lives in that table.
  jobs.push({ id: 'core:nonce-cleanup', name: 'Verification Nonce Cleanup', coreHandler: 'nonce-cleanup', cron: '*/5 * * * *' });

  // Expired device authorizations and the agent credentials an approved one holds -- every 5 minutes
  jobs.push({ id: 'core:device-auth-cleanup', name: 'Device Authorization Cleanup', coreHandler: 'device-auth-cleanup', cron: '*/5 * * * *' });
  // MCP client registrations no sign-in used, past mcp.unused_client_days (mcp-client-cleanup.ts). Daily at 04:53.
  jobs.push({ id: 'core:mcp-client-cleanup', name: 'MCP Client Registration Cleanup', coreHandler: 'mcp-client-cleanup', cron: '53 4 * * *' });
  // The objects in a file store that no stored file names (file-store/file-store-sweep.ts). Daily at 03:37.
  jobs.push({ id: 'core:file-store-sweep', name: 'File Store Sweep', coreHandler: 'file-store-sweep', cron: '37 3 * * *' });
  // The own addresses of removed apps, held and then released (held-app-labels.ts). Daily at 05:41.
  jobs.push({ id: 'core:held-label-release', name: 'Held App Address Release', coreHandler: 'held-label-release', cron: '41 5 * * *' });
  // The published versions of every app past apps.version_keep or apps.version_max_age_days (app/version-retention.ts). Daily at 04:23.
  jobs.push({ id: 'core:app-version-retention', name: 'App Version Retention', coreHandler: 'app-version-retention', cron: '23 4 * * *' });
  // The page errors of apps not seen for 30 days (app/error-review.ts). Daily at 04:37.
  jobs.push({ id: 'core:app-error-retention', name: 'App Error Retention', coreHandler: 'app-error-retention', cron: '37 4 * * *' });
  // The legal hold's records past their retention (app/transfer/sweeps.ts). Daily at 05:47.
  jobs.push({ id: 'core:legal-hold-sweep', name: 'Legal Hold Sweep', coreHandler: 'legal-hold-sweep', cron: '47 5 * * *' });
  // The apps in operator custody, named to every operator (app/transfer/sweeps.ts). Mondays at 08:13.
  jobs.push({ id: 'core:app-custody-reminder', name: 'App Custody Reminder', coreHandler: 'app-custody-reminder', cron: '13 8 * * 1' });
  // The app spaces nobody read in 12 months, marked and their people told once (app-space/unused-sweep.ts). Sundays at 04:29.
  jobs.push({ id: 'core:app-space-unused', name: 'App Space Unused', coreHandler: 'app-space-unused', cron: '29 4 * * 0' });

  // Agent task stall detection (Phase 1) -- runs every 5 minutes
  jobs.push({ id: 'core:task-stall-detection', name: 'Task Stall Detection', coreHandler: 'task-stall-detection', cron: '*/5 * * * *' });

  // Living Documents -- unattended pulse of due instances (per-instance charter cadence gates actual work)
  jobs.push({ id: 'core:living-pulse', name: 'Living Document Pulse', coreHandler: 'living-pulse', cron: '*/5 * * * *' });

  // Usage telemetry. The fold every 5 minutes is what makes the serving layer's staleness a number
  // we can state (`computed_through`) rather than a shrug; the archive sweep runs nightly, off-peak,
  // because it moves rows in bulk. A changed cron here reaches every node whose job nobody changed.
  jobs.push({ id: 'core:usage-rollup', name: 'Usage Rollup', coreHandler: 'usage-rollup', cron: '*/5 * * * *' });
  jobs.push({ id: 'core:usage-archive', name: 'Usage Archive Sweep', coreHandler: 'usage-archive', cron: '20 3 * * *' });
  // The privacy notice's thirteen months for a visit record that names an account. Nightly at 03:40,
  // after the archive sweep, so a row it folds is already where it will stay.
  jobs.push({ id: 'core:usage-visit-retention', name: 'Usage Visit Retention', coreHandler: 'usage-visit-retention', cron: '40 3 * * *' });
  // UCP order webhooks that did not reach the platform yet, tried again when their wait is over.
  // Every 5 minutes; a node with nothing waiting reads one key prefix and stops.
  jobs.push({ id: 'core:ucp-upkeep', name: 'UCP Order Webhook Retry', coreHandler: 'ucp-upkeep', cron: '*/5 * * * *' });
  // The fixing agent of on-page behaviour (AI visibility, layer D), weekly on Monday at 06:17. A node
  // where no owner switched it on reads one key prefix and stops.
  jobs.push({ id: 'core:behaviour-fixer', name: 'Behaviour Fixing Agent', coreHandler: 'behaviour-fixer', cron: '17 6 * * 1' });
  // The visibility answer test (services/visibility/answer-test.ts), daily at 05:23: it runs once a
  // month per owner who switched it on, on the first day that owner has no result for the month. A
  // node where the operator left it off, or where no owner switched it on, reads one key prefix and stops.
  jobs.push({ id: 'core:visibility-answer-test', name: 'Visibility Answer Test', coreHandler: 'visibility-answer-test', cron: '23 5 * * *' });
  // The team's week to its leads (services/team/weekly-report.ts), Fridays at 14:05.
  jobs.push({ id: 'core:team-weekly', name: 'Team Weekly Report', coreHandler: 'team-weekly', cron: '5 14 * * 5' });
  // The weekly start message (services/team/start-message.ts), Mondays at 08:35: sent only in a team
  // whose lead turned it on.
  jobs.push({ id: 'core:team-start-weekly', name: 'Team Start Message', coreHandler: 'team-start-weekly', cron: '35 8 * * 1' });
  // The value signals' day rows past 400 days become week rows (services/value/fold.ts), nightly at 03:45.
  jobs.push({ id: 'core:value-fold', name: 'Value Signals Fold', coreHandler: 'value-fold', cron: '45 3 * * *' });
  // The report subscriptions (services/reports/subscriptions.ts), every 15 minutes at :07, :22, :37, :52.
  jobs.push({ id: 'core:report-subscriptions', name: 'Report Subscriptions', coreHandler: 'report-subscriptions', cron: '7,22,37,52 * * * *' });
  // The Content Classifier's queue (TARGET-082 V3), hourly at :25. Seeded on every node, because an
  // operator may turn classification on later; the handler reads
  // nothing while AIMEAT_CLASSIFICATION is off.
  jobs.push({ id: 'core:classification-queue', name: 'Classification Queue', coreHandler: 'classification-queue', cron: '25 * * * *' });
  // The classification audit log and the exceptions list past the retention in the node's
  // classification policy. Nightly at 03:35, on every node: until 2026-09-30 it ran inside
  // core:consent-audit-prune, which was seeded only with consent on then.
  jobs.push({ id: 'core:classification-audit-prune', name: 'Classification Audit Prune', coreHandler: 'classification-audit-prune', cron: '35 3 * * *' });
  // Apps open to the internet on a closed node (services/internet-opening/): an opening past its end
  // closes, its owner is reminded a week before, a request nobody decided lapses. Hourly at :12, on
  // every node; a node with no opening reads one key prefix and stops.
  jobs.push({ id: 'core:internet-opening-sweep', name: 'Internet Opening Sweep', coreHandler: 'internet-opening-sweep', cron: '12 * * * *' });
  // Apps' own addresses (services/app-domains/sweep.ts): the DNS checks that are due, the 7- and 30-day
  // rules and the certificate task's health. Every ten minutes, on every node; a node with no address
  // reads one empty table and stops.
  jobs.push({ id: 'core:app-domains-sweep', name: 'App Domains Sweep', coreHandler: 'app-domains-sweep', cron: '*/10 * * * *' });
  // Webhook and mail retries kept in the stored outbox (services/webhook/outbox.ts) whose process stopped or
  // died: every minute, claimed per fire, on every node; a node with nothing waiting reads one prefix.
  jobs.push({ id: 'core:outbox-sweep', name: 'Outbox Retry Sweep', coreHandler: 'outbox-sweep', cron: '* * * * *' });

  for (const def of jobs) {
    // The part of the job the seed owns. An operator's cron or switch-off is a change to it, and is
    // kept; a job nobody changed follows this build's cron (services/seed/stamped-seed.ts).
    const action = await seedStamped(storage, {
      store: 'core-job',
      name: def.id,
      shipped: coreJobSeedContent({ ...def, enabled: true }),
      read: async () => {
        const existing = await storage.getScheduledJob(def.id);
        return existing ? { content: coreJobSeedContent(existing) } : null;
      },
      write: async (shipped, act) => {
        const now = new Date().toISOString();
        if (act === 'update') {
          await storage.updateScheduledJob(def.id, { ...shipped, updatedAt: now });
          return;
        }
        await storage.createScheduledJob({
          id: def.id,
          type: 'core',
          ...shipped,
          createdBy: `system@${config.nodeId}`,
          createdAt: now,
          updatedAt: now,
        });
      },
    });
    if (action === 'create' || action === 'update') {
      logger.info(`${action === 'create' ? 'Seeded' : 'Brought up to this build'} core scheduled job: ${def.id} (${def.cron})`);
    }
  }
}

/** The fields of a core job the seed writes and compares: an edit to any of them is the operator's. */
export function coreJobSeedContent(job: { name: string; coreHandler?: string; cron: string; enabled?: boolean }): {
  name: string; coreHandler: string; cron: string; enabled: boolean;
} {
  return { name: job.name, coreHandler: job.coreHandler ?? '', cron: job.cron, enabled: job.enabled !== false };
}
