/**
 * @file src/services/core-jobs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Defines and registers the node's built-in scheduled job handlers on the Scheduler —
 *   pure async functions (no setInterval) for daily allowance, work/dispute timeouts, TTL cleanups,
 *   consent expiry/prune, capability aggregation, task-stall detection, and the living-document pulse.
 *
 * @structure
 *   - registerCoreHandler(scheduler, config, storage): wires each core handler by name (feature-gated by config)
 *   - runDailyAllowanceJob / runWorkTimeoutJob / runMemoryTtlCleanupJob / runDisputeTimeoutJob / ...: the handlers
 *
 * @version-history
 *   2026-12-23 — tidyStoredFiles also removes the facts of items that are not stored any more
 *     (services/content/leftovers.ts; security review portion 41, F-d52d69b5cf).
 *   2026-12-23 — file-store-sweep also removes the kept refused uploads that no incident names
 *     (services/security-incident.ts sweepIncidentFiles; security review portion 45, F-e48f789b31).
 *   2026-12-23 — The notice that a timed-out dispute waits for a ruling is in the operator's language
 *     (services/disputes/timeout-notice.ts).
 *   2026-12-23 — app-error-retention: page errors of apps not seen for 30 days (services/app/error-review.ts).
 *   2026-12-22 — invitation-expiry also opens an invitation whose accept did not finish, and deletes a
 *     registration invitation nobody accepted a week after it expired (security review portion 37).
 *   2026-12-20 — app-version-retention: the published versions of every app past the operator's keep
 *     count or age limit are removed (services/app/version-retention.ts).
 *   2026-12-22 — capability-log-prune: the capability call log past its retention (services/capabilities/log-prune.ts).
 *   2026-12-23 — compliance-report-mail: the compliance report by email (services/compliance/report-mail.ts).
 *   2026-12-15 — federation-work-outbox and federation-work-settlement: moves of work between two servers sent again, and the
 *     daily settlement with each other server (federation phase 5.4).
 *   2026-12-15 — The dispute timeout leaves a copy of another server's dispute to that server, and resolves a
 *     dispute of work from another server's agent through that server (resolveAcross; federation phase 5.3, V9).
 *   2026-12-14 — intake-thread-retention passes the node config, so a conversation past its keeping
 *     time also leaves the section index of a document space (secaudit 2026-12, portion 9, C2).
 *   2026-12-13 — gate-expiry also settles the expired grouped requests for changes to public items and
 *     removes held files no request waits for (services/publish-requests/public-update.ts).
 *   2026-12-11 — publish-history-prune: finished publish attempts past their retention (services/connections/publish-prune.ts).
 *   2026-12-08 — app-space-unused: the app spaces nobody read in 12 months (services/app-space/unused-sweep.ts).
 *   2026-12-08 — legal-hold-sweep and app-custody-reminder (services/app/transfer/sweeps.ts).
 *   2026-12-05 — payment-reminders: overdue invoices get their reminder proposal (services/payment-reminders/job.ts).
 *   2026-12-05 — company-booking-retention: past bookings lose the booker's name and email, declined
 *     and cancelled ones are removed (services/company-public/retention.ts).
 *   2026-12-05 — mcp-client-cleanup also runs the upkeep of the inventory of AI tools
 *     (services/ai-tools-inventory/sweep.ts): the agents' stated programs are folded in, and a row not
 *     seen for a year is removed.
 *   2026-12-01 — app-domains-sweep: apps' own addresses (services/app-domains/sweep.ts).
 *   2026-11-20 — report-subscriptions: the due report subscriptions are built and sent (services/reports/).
 *   2026-11-20 — value-fold: the value signals' old day counts become week counts (services/value/fold.ts).
 *   2026-11-19 — kyc-lists and kyc-daily: customer due diligence (services/kyc/jobs.ts).
 *   2026-11-16 — The notice of a timed-out dispute that waits for a ruling opens that dispute on the admin Work page.
 *   2026-11-14 — team-weekly: the team's week to its leads (services/team/weekly-report.ts).
 *   2026-11-14 — help-sweep and help-report: the hourly round and the report job of Ask someone who knows.
 *   2026-11-08 — tidyStoredFiles, once a minute after start and before the daily file store sweep: the
 *     content class fingerprint loop's leftovers are removed, then every file a store does not take is
 *     moved to the database (wish-a-file-store-says-what-it-is-for-so-small-files-stay-in-post).
 *   2026-11-04 — compactMemoryTotals called without a presence check: it is required on Storage
 *     (codebase analysis 2026-11-03, item D-e).
 *   2026-11-04 — memory-ttl-cleanup also folds the kept memory totals (storage.compactMemoryTotals;
 *     codebase analysis 2026-11-03, item C3).
 *   2026-11-04 — outbox-sweep: webhook and mail retries kept in the stored outbox are resumed (services/outbox.ts;
 *     codebase analysis 2026-11-03, HA 1.5).
 *   2026-11-01 — datapackage-freshness: the owners of data packages that turned stale are told once
 *     (services/datapackage/freshness-sweep.ts; plan doc-mvwxcas3dom3, D6.2).
 *   2026-10-28 — compliance-ask-makers: the makers of apps that use AI and leave the EU AI Act
 *     questions open get a message (services/compliance-ask-makers.ts).
 *   2026-10-25 — held-label-release: the own addresses of removed apps are held, then released after
 *     apps.held_label_days and past apps.held_labels_per_owner (services/held-app-labels.ts;
 *     secaudit2026oct22, app-label-recycled-after-delete).
 *   2026-10-29 — file-store-sweep: the objects in a file store that no stored file names are removed
 *     daily (services/file-store/file-store-sweep.ts).
 *   2026-10-25 — mcp-client-cleanup: MCP client registrations no sign-in used are deleted after
 *     mcp.unused_client_days (services/mcp-client-cleanup.ts; secaudit2026oct22, dcr-unbounded-client-records).
 *   2026-10-25 — The work expiry and the dispute timeout move the status with one conditional UPDATE
 *     (storage.transitionWorkStatus, transitionDisputeStatus) before any morsel moves, so a concurrent
 *     deliver, ruling or resolution moves the escrow or the refund once; runWorkTimeoutJob is exported
 *     for its test (secaudit2026oct22, work-status-transition-without-cas, dispute-resolution-without-cas).
 *   2026-10-25 — internet-opening-sweep: apps open to the internet on a closed node close at their end
 *     date, owners are reminded, lapsed requests settle (services/internet-opening/opening-version.ts).
 *   2026-10-22 — The 30-day dispute timeout takes back the toll delivery paid the provider
 *     (takeBackFromProvider, disputedAmount), as every interactive resolution does, and leaves the
 *     dispute escalated when the provider cannot cover it; it had refunded the whole escrow from
 *     nowhere (secaudit2026oct22). runDisputeTimeoutJob is exported for its unit test. A dispute left
 *     escalated that way gets one audit entry and one notification to every operator
 *     (tellOperatorsTimeoutWaits), so it does not wait unseen.
 *   2026-10-20 — installContentIntake: the content class pipeline listens for stored files and memory
 *     writes (services/content/intake.ts; wish-sis-ll-n-purku-luokittelu-ja-owl).
 *   2026-10-16 — memory-ttl-cleanup is one provider DELETE over every owner (storage.deleteExpiredMemory);
 *     it removed nothing on PostgreSQL and skipped every row not owned by an agent (QA audit D4-01, E4-01).
 *   2026-10-16 — The work timeout and the dispute timeout write the refund and the status that stops a
 *     repeat in one transaction, after reading the status again (QA audit E6-03).
 *   2026-10-15 — The work timeout and the dispute timeout store the provider's recomputed trust score (refreshTrustScore) (feature-list audit #144).
 *   2026-10-15 — gate-expiry: overdue gate approvals expired on a clock; startGateExpiryJob was
 *     written and never started (feature-list audit #59). intake-thread-retention: visitor
 *     conversations deleted on their retention date (feature-list audit #64).
 *   2026-10-15 — The daily allowance credits each person once, with a ledger row (runDailyAllowance); it
 *     credited once per agent (feature-list audit 135).
 *   v1.15.0 — 2026-10-09 — nonce-cleanup is registered on every node, not only with FTN or EUDIW on:
 *     an abandoned connection or MCP sign-in round is swept too (secrets audit 2026-10-09, chapter 2).
 *   v1.14.0 — 2026-10-09 — device-auth-cleanup: expired device authorizations are deleted on a clock
 *     (secrets audit 2026-10-09, finding 1.3).
 *   v1.13.0 — 2026-10-08 — behaviour-fixer: the weekly fixing agent of on-page behaviour (layer D).
 *   v1.12.0 — 2026-10-08 — ucp-upkeep: the UCP order webhooks that wait for another try.
 *   v1.11.0 — 2026-09-30 — classification-audit-prune is its own handler, registered on every node.
 *     It ran inside consent-audit-prune, which exists only with consent on, so a node with consent
 *     off never pruned the classification audit log or the exceptions list.
 *   v1.10.0 — 2026-09-30 — The classification audit prune also prunes the exceptions list's month
 *     records past the same retention, keeping any month with a person's exception in force.
 *   v1.9.0 — 2026-09-29 — classification-queue: the Content Classifier's queue, hourly, and the write
 *     hook's classifier set at boot (TARGET-082 V3).
 *   v1.8.0 — 2026-09-29 — consent-audit-prune also prunes the classification audit log past the
 *     retention in the node's classification policy (TARGET-082 V4).
 *   v1.7.0 — 2026-09-28 — ai-catalog-refresh: the model catalogue from its public sources, when due.
 *   v1.6.0 — 2026-09-25 — usage-visit-retention: an app open older than thirteen months keeps its
 *     count and loses the visitor's account, as the privacy notice says.
 *   v1.5.0 — 2026-09-19 — ai-decision-prune: decision records past their retention window (TARGET-080).
 *   v1.4.0 — 2026-09-13 — The work-expiry webhook goes through fireWebhook() like the two route
 *     paths, instead of a third hand-rolled fetch. work.callbackUrl is caller-supplied, so it
 *     needs safeFetch and its redirect re-validation; the copy here had neither that, nor the
 *     retry, nor the delivery log. Found reviewing the outbound-fetch backlog.
 *   v1.3.0 — 2026-08-17 — Memory trace: the memory-TTL sweep reads the meta projection, and the
 *     board-post TTL sweep is one cross-board DELETE (it used to page 10,000 full posts per board
 *     for a side-effect delete only SQLite performed — Postgres never pruned).
 *   v1.2.0 — 2026-08-14 — Register the usage-rollup fold and the usage-archive sweep
 *     (docs/internal/telemetria/02-design.md).
 *   v1.1.0 — 2026-07-16 — Register the workspace-version-compaction handler (retention P2; not
 *     seeded as a scheduled job — one-shot via the admin maintenance route, schedulable by operators).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { Scheduler } from './scheduler.js';
import { logger } from '../utils/logger.js';
import { installWriteClassifier, runClassificationQueueJob } from './classification-queue-job.js';
import { installContentIntake } from './content/intake.js';
import { refreshTrustScore } from './trust.js';
import { claimedBefore } from './invitation/use.js';
import { setIntermediationConfig } from './data-intermediation/gate.js';

/**
 * Register all core job handlers on the scheduler.
 */
export function registerCoreHandlers(
  scheduler: Scheduler,
  config: AimeatConfig,
  storage: Storage,
): void {
  scheduler.registerCoreHandler('daily-allowance', () => runDailyAllowanceJob(config, storage));
  scheduler.registerCoreHandler('work-timeout', () => runWorkTimeoutJob(config, storage));
  scheduler.registerCoreHandler('memory-ttl-cleanup', () => runMemoryTtlCleanupJob(storage));
  scheduler.registerCoreHandler('board-post-ttl-cleanup', () => runBoardPostTtlCleanupJob(storage));
  scheduler.registerCoreHandler('dispute-timeout', () => runDisputeTimeoutJob(config, storage));
  // Moves of work between two servers that the other server did not take, sent again (federation phase 5.4).
  scheduler.registerCoreHandler('federation-work-outbox', async () => {
    const { runWorkOutbox } = await import('./federation/work/outbox.js');
    await runWorkOutbox({ storage, config });
  });
  // The daily settlement of work between two servers, and the money statement at a period's end (federation phase 5.4).
  scheduler.registerCoreHandler('federation-work-settlement', async () => {
    const { runWorkSettlement } = await import('./federation/work/settlement.js');
    await runWorkSettlement({ storage, config });
  });
  scheduler.registerCoreHandler('execution-log-prune', () => runExecutionLogPruneJob(config, storage));
  // The Design Book's nightly fade: published parts nobody has adopted within the window turn
  // `aging` (one adopt lifts them back). Dynamic import like the other heavy handlers.
  scheduler.registerCoreHandler('designbook-aging', async () => {
    const { runDesignBookAgingJob } = await import('./design-book/lifecycle.js');
    await runDesignBookAgingJob(storage, config);
  });
  scheduler.registerCoreHandler('invitation-expiry', () => runInvitationExpiryJob(storage));
  // Gate approvals past their deadline, among them a member's suggested workspace change (30 days):
  // marked rejected and the member told. The list and decision routes expire lazily as well; this
  // scheduled job is what expires an approval nobody opens (feature-list audit #59).
  scheduler.registerCoreHandler('gate-expiry', async () => {
    const { expireOverdueApprovals } = await import('./gate-expiry.js');
    const expired = await expireOverdueApprovals(storage, new Date().toISOString());
    if (expired > 0) logger.info(`Gate expiry: ${expired} overdue approval(s) expired`);
    // The new content of public items an agent or app changed, held for the owner: an expired request
    // is settled and its held files removed (services/publish-requests/public-update.ts). Its own
    // failure is logged and leaves the approval expiry above done.
    try {
      const { sweepPublicUpdates } = await import('./publish-requests/public-update.js');
      const held = await sweepPublicUpdates({ storage, config });
      if (held > 0) logger.info(`Gate expiry: ${held} held file(s) of changes to public items removed`);
    } catch (err) {
      logger.warn('Gate expiry: the sweep of held changes to public items failed; it runs again next time', { error: String(err) });
    }
  });
  // Visitor conversations of public intake forms past the retention date the form promised: the
  // thread and its messages are deleted, whatever state the form is in (feature-list audit #64).
  scheduler.registerCoreHandler('intake-thread-retention', async () => {
    const { runIntakeThreadRetention } = await import('./intake/thread-retention.js');
    const removed = await runIntakeThreadRetention(storage, config.nodeId, Date.now(), config);
    if (removed > 0) logger.info(`Intake thread retention: ${removed} visitor conversation(s) deleted`);
  });
  // A company's bookings past their retention time: the booker's name and email are removed and the
  // row is archived, and a declined or cancelled booking is removed (services/company-public/retention.ts).
  scheduler.registerCoreHandler('company-booking-retention', async () => {
    const { runCompanyBookingRetention } = await import('./company-public/retention.js');
    const done = await runCompanyBookingRetention({ storage, config });
    if (done.contacts > 0) logger.info(`Company booking retention: ${done.contacts} contact(s) removed, ${done.archived} booking(s) archived, ${done.removed} removed`);
  });
  // The model catalogue (System 2 plan V4): the job runs daily and refreshes when the operator's
  // cadence (AIMEAT_AI_CATALOG_REFRESH: weekly, daily, off) says it is due. Dynamic import like the
  // other heavy handlers.
  scheduler.registerCoreHandler('ai-catalog-refresh', async () => {
    const { refreshCatalog, refreshDue } = await import('./ai/catalog/refresh.js');
    const { catalogMeta } = await import('./ai/catalog/store.js');
    if (refreshDue(config, catalogMeta())) await refreshCatalog(storage, config);
  });
  if (config.consentEnabled) {
    scheduler.registerCoreHandler('consent-expiry', () => runConsentExpiryJob(storage));
    scheduler.registerCoreHandler('consent-audit-prune', () => runConsentAuditPruneJob(config, storage));
  }
  // The classification audit log and the exceptions list age on every node, consent on or off.
  scheduler.registerCoreHandler('classification-audit-prune', () => runClassificationAuditPruneJob(config, storage));
  // Webhook and mail retries kept in the stored outbox whose holder stopped or died: resumed here,
  // each one claimed on its version so only one process sends it (services/outbox.ts).
  scheduler.registerCoreHandler('outbox-sweep', async () => {
    const { resumeOutbox } = await import('./outbox.js');
    await resumeOutbox(storage, config.nodeId);
  });
  // Apps open to the internet on a closed node: end dates, reminders, lapsed requests.
  scheduler.registerCoreHandler('internet-opening-sweep', async () => {
    const { sweepOpenings } = await import('./internet-opening/opening-version.js');
    const out = await sweepOpenings({ storage, config });
    if (out.closed || out.reminded || out.lapsed) logger.info('Internet opening sweep', out);
  });
  // Apps' own addresses: the DNS checks that are due, the 7- and 30-day rules, the certificate task's health.
  scheduler.registerCoreHandler('app-domains-sweep', async () => {
    const { sweepAppDomains } = await import('./app-domains/sweep.js');
    const out = await sweepAppDomains({ storage, config });
    if (out.suspended || out.removed || out.ended) logger.info('App domains sweep', out);
  });
  if (config.personalNodesEnabled) {
    scheduler.registerCoreHandler('mailbox-cleanup', () => runMailboxCleanupJob(storage));
  }
  // Usage telemetry. The fold turns raw calls into the precomputed rows every dashboard reads; the
  // archive enforces the 90-day hot window. Both are dynamic imports for the same reason the other
  // heavy handlers are: a node that never schedules them never loads them.
  scheduler.registerCoreHandler('usage-rollup', async () => {
    const { runUsageRollup } = await import('./usage/rollup-engine.js');
    await runUsageRollup(storage);
  });
  scheduler.registerCoreHandler('usage-archive', async () => {
    const { runUsageArchiveJob } = await import('./usage/archive-job.js');
    await runUsageArchiveJob(storage);
  });
  // The privacy notice's thirteen months: an app open older than that keeps its count and loses the
  // visitor's account, in the hot table, the archive and the rollups. Visit records only.
  scheduler.registerCoreHandler('usage-visit-retention', async () => {
    const { runVisitRetentionJob } = await import('./usage/visit-retention.js');
    await runVisitRetentionJob(storage);
  });
  // The order webhooks of the UCP guest checkout that did not reach the platform yet: each is tried
  // again when its wait is over. Dynamic import: a node nobody buys from never loads it.
  scheduler.registerCoreHandler('ucp-upkeep', async () => {
    const { runUcpUpkeep } = await import('../commerce/ucp-guest-checkout.js');
    await runUcpUpkeep(storage, config);
  });
  // The fixing agent of on-page behaviour (AI visibility, layer D), for the owners who switched it
  // on: findings and a corrected draft per app, never a publish. Dynamic import for the same reason.
  scheduler.registerCoreHandler('behaviour-fixer', async () => {
    const { runWeeklyBehaviourFixer } = await import('./visibility/behaviour-fixer.js');
    await runWeeklyBehaviourFixer(storage, config);
  });
  // The visibility answer test, for the owners who switched it on and have no result for this month
  // yet: AI answer services are asked about the owner's company on the owner's own AI balance. A node
  // where the operator left it off returns at once. Dynamic import for the same reason.
  scheduler.registerCoreHandler('visibility-answer-test', async () => {
    const { runMonthlyAnswerTests } = await import('./visibility/answer-test.js');
    await runMonthlyAnswerTests(storage, config);
  });
  // The team's week to its leads, in each lead's language (team setup T8). A node with no team reads
  // two organism lists and stops.
  scheduler.registerCoreHandler('team-weekly', async () => {
    const { runTeamWeeklyReports } = await import('./team/weekly-report.js');
    await runTeamWeeklyReports(storage, config);
  });
  // The report subscriptions that are due (services/reports/subscriptions.ts). A node with none reads
  // one key prefix and stops.
  scheduler.registerCoreHandler('report-subscriptions', async () => {
    const { runReportSubscriptions } = await import('./reports/subscriptions.js');
    await runReportSubscriptions(storage, config);
  });
  // The value signals' day counts past their window become week counts (services/value/fold.ts).
  scheduler.registerCoreHandler('value-fold', async () => {
    const { runValueFold } = await import('./value/fold.js');
    await runValueFold(storage);
  });

  // The operator's monthly compliance report, built from the month that ended and stored under
  // compliance.report.<YYYY-MM>. Dynamic import for the same reason as the two above: a node whose
  // operator never looks at this never loads it.
  scheduler.registerCoreHandler('compliance-report-monthly', async () => {
    const { runComplianceMonthlyReport } = await import('./compliance/monthly-job.js');
    await runComplianceMonthlyReport(config, storage);
  });
  // The same report by email, to the addresses the operator chose, each weekly or monthly.
  scheduler.registerCoreHandler('compliance-report-mail', async () => {
    const { runReportMail } = await import('./compliance/report-mail.js');
    await runReportMail({ storage, config });
  });

  // Ask someone who knows: the hourly round (a helper who did not answer is skipped, deadlines,
  // expiry, kept answers going stale, closed questions leaving) and the daily check for a report
  // whose period ended. Both stop at once on a node with the feature off.
  scheduler.registerCoreHandler('help-sweep', async () => {
    const { runHelpSweep } = await import('./help/sweep.js');
    await runHelpSweep({ storage, config });
  });
  scheduler.registerCoreHandler('help-report', async () => {
    const { runHelpReportJob } = await import('./help/report.js');
    await runHelpReportJob({ storage, config });
  });

  // Unpaid invoices past their due date get one payment reminder proposal each, and the owner is told
  // (services/payment-reminders/job.ts). A node with no overdue invoice reads one query and stops.
  scheduler.registerCoreHandler('payment-reminders', async () => {
    const { runPaymentReminderJob } = await import('./payment-reminders/job.js');
    await runPaymentReminderJob(storage, config);
  });

  // Data packages whose producer missed three promised runs: each owner is told once per stale spell
  // (services/datapackage/freshness-sweep.ts, plan doc-mvwxcas3dom3 D6.2).
  scheduler.registerCoreHandler('datapackage-freshness', async () => {
    const { sweepStalePackages } = await import('./datapackage/freshness-sweep.js');
    await sweepStalePackages(storage, config);
  });

  // The makers of apps that use AI and have left the EU AI Act questions open get a message with a
  // ready prompt, at most once per app per fortnight (compliance-ask-makers.ts).
  scheduler.registerCoreHandler('compliance-ask-makers', async () => {
    const { askMakersForAiAct } = await import('./compliance/ask-makers.js');
    await askMakersForAiAct(storage, config);
    // The same daily run asks the owner of an app whose trial has ended whether it goes into use
    // (compliance/trial-job.ts), at most once per app per fortnight.
    const { askOwnersAboutExpiredTrials } = await import('./compliance/trial-job.js');
    await askOwnersAboutExpiredTrials(storage, config);
  });

  // The AI-job day logs. A finished job folds into ai.jobs.log.<day> and its live key is deleted;
  // this is what stops the day records themselves accumulating for ever. Without it the fold would
  // trade one ceiling problem for a slower one.
  scheduler.registerCoreHandler('ai-job-log-prune', async () => {
    const { runAiJobLogPrune } = await import('./ai-jobs/prune-job.js');
    await runAiJobLogPrune(config, storage);
  });

  // The Content Classifier (TARGET-082 V3). The write hook gets its classifier here, at boot, and
  // not through its own import, which would close an import cycle (services/classify-on-write.ts).
  // The queue job works through items that waited for the day's caps, or that a scan queued. Both
  // do nothing while classification is off.
  installWriteClassifier();
  scheduler.registerCoreHandler('classification-queue', async () => { await runClassificationQueueJob(config, storage); });

  // The content class pipeline on arrival (wish-sis-ll-n-purku-luokittelu-ja-owl): stored files and
  // memory writes are inspected under each owner's settings. Installed here for the same import-cycle
  // reason as the write classifier above; does nothing while content classes are off.
  installContentIntake({ storage, config });

  // The data intermediation listing gate reads the running config on code paths that carry none (the
  // EXCHANGE projection from memory write hooks). Installed here at boot for the same reason as above.
  setIntermediationConfig(config);

  // Customer due diligence (services/kyc/jobs.ts): the sanctions lists and a re-screen when one
  // changed; reviews due and the retention purge (AMLR art. 26, 77).
  scheduler.registerCoreHandler('kyc-lists', async () => {
    const { runKycLists } = await import('./kyc/jobs.js');
    await runKycLists(storage, config);
  });
  scheduler.registerCoreHandler('kyc-daily', async () => {
    const { runKycDaily } = await import('./kyc/jobs.js');
    await runKycDaily(storage, config);
  });

  // Decision records past their retention window (TARGET-080). One indexed delete across owners.
  scheduler.registerCoreHandler('ai-decision-prune', async () => {
    const { runDecisionPrune } = await import('./decide/prune-job.js');
    await runDecisionPrune(config, storage);
  });

  // Finished publish attempts of outbound connections past their retention window, with their
  // metric samples (connections.publish_history_retention_days).
  scheduler.registerCoreHandler('publish-history-prune', async () => {
    const { runPublishHistoryPrune } = await import('./connections/publish-prune.js');
    await runPublishHistoryPrune(config, storage);
  });

  // Lines of the capability call log past features.capability_log_retention_days.
  scheduler.registerCoreHandler('capability-log-prune', async () => {
    const { runCapabilityLogPrune } = await import('./capabilities/log-prune.js');
    await runCapabilityLogPrune(config, storage);
  });

  scheduler.registerCoreHandler('capability-aggregation', async () => {
    const { runCapabilityAggregation } = await import('./capabilities/aggregator.js');
    await runCapabilityAggregation(config, storage);
  });
  // Run once at startup (non-blocking)
  import('./capabilities/aggregator.js')
    .then(m => m.runCapabilityAggregation(config, storage))
    .catch(err => logger.error('Startup capability aggregation failed', { error: String(err) }));
  // Every node: connection and MCP sign-in rounds, social and SSO sign-ins and the two-step sign-in
  // ticket write the same table, and an abandoned round must not stay for ever. It ran only with FTN
  // or EUDIW on until 2026-10-09 (secrets audit 2026-10-09, chapter 2).
  scheduler.registerCoreHandler('nonce-cleanup', () => runNonceCleanupJob(storage));
  // Expired device authorizations, whatever their status. An approved row holds the new agent's
  // private key and token until it is deleted; this runs on a clock so a row nobody polls again does
  // not wait for the next device-authorize call (secrets audit 2026-10-09, finding 1.3).
  scheduler.registerCoreHandler('device-auth-cleanup', async () => {
    const n = await storage.cleanupExpiredDeviceAuth();
    if (n > 0) logger.info(`[device-auth-cleanup] removed ${n} expired device authorization(s)`);
  });
  // MCP client registrations no sign-in used, past mcp.unused_client_days (services/mcp-client/cleanup.ts).
  scheduler.registerCoreHandler('mcp-client-cleanup', async () => {
    const { runMcpClientCleanup } = await import('./mcp-client/cleanup.js');
    await runMcpClientCleanup(storage, config);
    // The inventory of AI tools keeps the programs those registrations named; its own upkeep runs
    // on the same clock (services/ai-tools-inventory/sweep.ts).
    const { runAiToolsInventorySweep } = await import('./ai-tools-inventory/sweep.js');
    await runAiToolsInventorySweep({ storage, config });
  });
  // The objects in a file store that no stored file names: an erased account's, or a failed removal's
  // (services/file-store/file-store-sweep.ts).
  scheduler.registerCoreHandler('file-store-sweep', async () => {
    await tidyStoredFiles(config, storage);
    // The refused uploads whose incident was never written (services/security-incident.ts).
    const { sweepIncidentFiles } = await import('./security-incident.js');
    await sweepIncidentFiles(storage, config).catch(err => logger.warn('The kept files no incident names were not swept', { error: String(err) }));
    const { sweepFileStores } = await import('./file-store/file-store-sweep.js');
    await sweepFileStores({ storage, config });
  });
  // Once at startup (non-blocking), a minute after the node is up, so an operator runs nothing.
  setTimeout(() => {
    tidyStoredFiles(config, storage).catch(err => logger.error('Startup stored-file tidy failed', { error: String(err) }));
  }, 60_000).unref();
  // The own addresses of removed apps: held for their owner, released by age and the per-owner limit
  // (services/held-app-labels.ts).
  scheduler.registerCoreHandler('held-label-release', async () => {
    const { sweepHeldAppLabels } = await import('./held-app-labels.js');
    await sweepHeldAppLabels(storage, config);
  });
  // The published versions of every app past apps.version_keep or apps.version_max_age_days
  // (services/app/version-retention.ts).
  scheduler.registerCoreHandler('app-version-retention', async () => {
    const { sweepAppVersions } = await import('./app/version-retention.js');
    await sweepAppVersions(storage, config);
  });
  // The page errors of every app that nobody has met for 30 days (services/app/error-review.ts).
  scheduler.registerCoreHandler('app-error-retention', async () => {
    const { sweepOldAppErrors } = await import('./app/error-review.js');
    await sweepOldAppErrors(storage);
  });
  // The legal hold forgets a record when its retention ends, and the operators are reminded of the
  // apps in operator custody (services/app/transfer/sweeps.ts, app space phase 3).
  scheduler.registerCoreHandler('legal-hold-sweep', async () => {
    const { sweepLegalHold } = await import('./app/transfer/sweeps.js');
    await sweepLegalHold(storage, config);
  });
  scheduler.registerCoreHandler('app-custody-reminder', async () => {
    const { remindAppsInCustody } = await import('./app/transfer/sweeps.js');
    await remindAppsInCustody(storage, config);
  });
  // An app space nobody read in 12 months is marked and its people told once (spec §13).
  scheduler.registerCoreHandler('app-space-unused', async () => {
    const { markUnusedSpaces } = await import('./app-space/unused-sweep.js');
    await markUnusedSpaces(storage, config);
  });
  // Agent task stall detection + agent connectivity checks
  scheduler.registerCoreHandler('task-stall-detection', async () => {
    const { detectStalledTasks, detectAgentStallConditions } = await import('./task/stall-detector.js');
    await detectStalledTasks(storage, config);
    await detectAgentStallConditions(storage);
  });
  // Living Documents — unattended self-fulfilled pulse of due instances
  scheduler.registerCoreHandler('living-pulse', async () => {
    const { scanAllDue } = await import('./living/pulse.js');
    await scanAllDue(storage, config, scheduler.getNotifyServices());
  });
  // Workspace version-history compaction: applies the retention window (AIMEAT_WS_MAX_VERSIONS /
  // manifest maxVersions) to EXISTING `.version.N` bloat. The publish path prunes incrementally;
  // this handler exists for the one-shot cleanup (admin maintenance route) or an operator-scheduled
  // sweep. Append-only spaces + workspaces without a readable manifest are never touched.
  scheduler.registerCoreHandler('workspace-version-compaction', async () => {
    const { compactWorkspaceVersions } = await import('./workspace/versions.js');
    await compactWorkspaceVersions(storage, config);
  });
  // Onboarding funnel rescue: one email to a day-old account with a verified email and no MCP
  // session yet (UX-remake v3, P3). The handler no-ops when the email service is disabled.
  scheduler.registerCoreHandler('mcp-onboarding-rescue', async () => {
    const { runMcpOnboardingRescueJob } = await import('./onboarding/funnel.js');
    await runMcpOnboardingRescueJob(config, storage);
  });
  // One friendly email to an account nobody has been seen on for a fortnight, with a prompt in it.
  // No-ops unless AIMEAT_INACTIVITY_NUDGE is on — unsolicited mail is never a deploy side effect.
  scheduler.registerCoreHandler('inactivity-nudge', async () => {
    const { runInactivityNudgeJob } = await import('./inactivity-nudge.js');
    await runInactivityNudgeJob(config, storage);
  });
  // Operator storage-growth telemetry: hourly per-table row-count snapshot (admin DB tab).
  scheduler.registerCoreHandler('storage-stats-snapshot', () => runStorageStatsSnapshotJob(storage));
  // Seed one snapshot at startup so the tab is never empty on a fresh boot (non-blocking).
  runStorageStatsSnapshotJob(storage).catch(err => logger.error('Startup storage-stats snapshot failed', { error: String(err) }));
}

/**
 * The content class pipeline's loop leftovers first, with the facts of items that are not stored any more
 * (services/content/leftovers.ts), then every file a
 * store holds and would not take now back to the database (services/file-store/file-store-return.ts):
 * in this order, so a leftover is removed rather than moved first.
 */
export async function tidyStoredFiles(config: AimeatConfig, storage: Storage): Promise<void> {
  const { removeFingerprintLoopLeftovers, pruneFactsOfGoneItems } = await import('./content/leftovers.js');
  await removeFingerprintLoopLeftovers({ storage, config });
  await pruneFactsOfGoneItems({ storage, config });
  const { returnUntakenFiles } = await import('./file-store/file-store-return.js');
  await returnUntakenFiles({ storage, config });
}

/** Capture one storage-size snapshot (per-table row counts + total) and prune snapshots older than 30 days. */
export async function runStorageStatsSnapshotJob(storage: Storage): Promise<void> {
  const counts = await storage.getTableRowCounts();
  const totalRows = Object.values(counts).reduce((a, b) => a + b, 0);
  const now = new Date().toISOString();
  await storage.saveStorageStatsSnapshot({ id: `storagestats-${now}`, capturedAt: now, counts, totalRows });
  const cutoff = new Date(); cutoff.setDate(cutoff.getDate() - 30);   // keep ~30 days of hourly snapshots
  await storage.pruneStorageStatsSnapshots(cutoff.toISOString());
  logger.info(`Storage-stats snapshot captured: ${Object.keys(counts).length} tables, ${totalRows} rows`);
}

// ── Core Job Handlers (pure async, no setInterval) ─────────────────

async function runDailyAllowanceJob(config: AimeatConfig, storage: Storage): Promise<void> {
  // Once per person, with a ledger row; it credited once per agent (feature-list audit 135).
  const { runDailyAllowance } = await import('./daily-allowance.js');
  const out = await runDailyAllowance(storage, config);
  logger.info(`Daily allowance credited to ${out.people} people, ${out.credited} morsels in all`);
}

export async function runWorkTimeoutJob(config: AimeatConfig, storage: Storage): Promise<void> {
  const allWork = await storage.listAllWork();
  const now = Date.now();
  for (const work of allWork) {
    if (['pending', 'accepted', 'in_progress'].includes(work.status)) {
      if (new Date(work.ttlExpiresAt).getTime() < now) {
        const { returnEscrow } = await import('./morsel.js');
        // The refund and the status that stops a second refund in ONE transaction, with the status
        // read again inside it: written apart, a failing status write refunded the requester again
        // on every round of this job (QA audit E6-03).
        // The status moves to expired in one conditional UPDATE before the refund, so a deliver or
        // a reject at the same moment pays or returns the escrow once (secaudit2026oct22).
        const expired = await storage.transaction(async () => {
          if (!await storage.transitionWorkStatus(work.trackingCode, ['pending', 'accepted', 'in_progress'], 'expired', new Date().toISOString())) return false;
          await returnEscrow(storage, work);
          return true;
        });
        if (!expired) continue;
        // An expiry counts against the provider's score (feature-list audit #144).
        await refreshTrustScore(storage, work.providerGaii);

        if (work.callbackUrl) {
          // THE SAME WEBHOOK THE ROUTES FIRE, through the same function. work.callbackUrl is
          // whatever the principal that created the work item put in `callback_url`, so it is
          // caller-supplied and belongs behind safeFetch, which re-validates every redirect hop:
          // an allowed host can 3xx-bounce to loopback or to a cloud metadata address, and this
          // job runs on the node's own timer with nobody watching. fireWebhook already does that,
          // and it also retries with backoff and records the delivery in the webhook log that the
          // admin surface reads. The hand-rolled copy that stood here did none of the three.
          const { fireWebhook } = await import('./work/lifecycle.js');
          fireWebhook(work.callbackUrl, {
            event: 'work.expired',
            tracking_code: work.trackingCode,
            status: 'expired',
            timestamp: new Date().toISOString(),
          }, config.webhookMaxRetries);
        }

        logger.info(`Work ${work.trackingCode} expired (TTL exceeded)`);
      }
    }
  }
}

async function runMemoryTtlCleanupJob(storage: Storage): Promise<void> {
  // ONE STATEMENT, EVERY OWNER (QA audit D4-01, E4-01). This job walked storage.listAgents() and
  // deleted what listMemoryMeta returned as expired. On PostgreSQL listMemoryMeta had already dropped
  // the expired rows, so nothing was ever deleted there, and on both backends a person's own TTL
  // records (one notification per row, 90 days) were outside the walk. The provider now deletes by
  // TTL in SQL, as pruneExpiredBoardPosts does for board posts.
  const removed = await storage.deleteExpiredMemory(new Date().toISOString());
  if (removed > 0) logger.info(`Memory TTL sweep removed ${removed} expired record(s)`);
  // The kept memory totals fold each owner's delta rows into one, so reading a total stays a read of
  // one row per owner (PostgreSQL; SQLite keeps one row already). No total changes (item C3).
  await storage.compactMemoryTotals();
}

async function runBoardPostTtlCleanupJob(storage: Storage): Promise<void> {
  // Memory trace 2026-08-17 (+145 MB/run): this used to load up to 10,000 full posts per board
  // through listPosts for its lazy side-effect delete — which only SQLite had, so on Postgres the
  // job read everything and removed nothing. One cross-board DELETE does the actual work.
  const removed = await storage.pruneExpiredBoardPosts(new Date().toISOString());
  if (removed > 0) logger.info(`Board-post TTL cleanup: removed ${removed} expired posts`);
}

/**
 * A timed-out dispute whose provider cannot cover the take-back stays escalated for the operator's
 * ruling. The first round that finds it so writes one audit entry and tells every operator once, so
 * the dispute does not wait unseen; later rounds see the entry and stay silent.
 */
async function tellOperatorsTimeoutWaits(config: AimeatConfig, storage: Storage, disputeId: string, amount: number): Promise<void> {
  const log = await storage.getDisputeAuditLog(disputeId);
  if (log.some((e) => e.event === 'timeout_waiting_operator')) return;
  const prevHash = log.length > 0 ? log[log.length - 1].hash : '0';
  const { createHash } = await import('node:crypto');
  const timestamp = new Date().toISOString();
  const entryData = JSON.stringify({ event: 'timeout_waiting_operator', actor: 'system', timestamp });
  await storage.addDisputeAuditEntry(disputeId, {
    sequence: log.length + 1,
    event: 'timeout_waiting_operator',
    actor: 'system',
    timestamp,
    data: { reason: 'Timed out after 30 days; the provider balance does not cover the refund', amount },
    hash: createHash('sha256').update(prevHash + entryData).digest('hex'),
    previousHash: prevHash,
  });
  logger.warn(`Dispute ${disputeId} timed out but the provider cannot cover ${amount} morsels; it waits for an operator ruling`);

  const { listOperatorGhiis } = await import('./operators.js');
  const { sendLocalizedNotice } = await import('./notifications/localized-notice.js');
  const { DISPUTE_TIMEOUT_NOTICE } = await import('./disputes/timeout-notice.js');
  // The Work page opens this dispute's ruling dialog (work-tab.disputes.js reads ?dispute=).
  const link = `/v1/admin?tab=work&dispute=${encodeURIComponent(disputeId)}`;
  for (const ghii of await listOperatorGhiis(storage, config)) {
    await sendLocalizedNotice(storage, ghii, { type: 'dispute_timeout_waiting', link }, DISPUTE_TIMEOUT_NOTICE, { dispute: disputeId, amount });
  }
}

export async function runDisputeTimeoutJob(config: AimeatConfig, storage: Storage): Promise<void> {
  const now = Date.now();
  const SEVEN_DAYS = 7 * 24 * 3_600_000;
  const THIRTY_DAYS = 30 * 24 * 3_600_000;

  const allWork = await storage.listAllWork();
  for (const work of allWork) {
    if (work.status !== 'disputed' && work.status !== 'contested' && work.status !== 'escalated') continue;
    // A copy of a dispute another server holds: that server's clock and operator decide (federation phase 5.3, V9).
    if (work.federation?.side === 'provider') continue;

    const dispute = await storage.getDisputeByTrackingCode(work.trackingCode);
    if (!dispute) continue;

    const disputeAge = now - new Date(dispute.createdAt).getTime();

    if ((dispute.status === 'open' || dispute.status === 'contested') && disputeAge > SEVEN_DAYS) {
      // Moved on its status, so a dispute resolved since the read is never escalated again and then
      // resolved a second time by the 30-day branch (secaudit2026oct22).
      if (!await storage.transitionDisputeStatus(dispute.id, ['open', 'contested'], 'escalated', new Date().toISOString())) continue;

      const log = await storage.getDisputeAuditLog(dispute.id);
      const prevHash = log.length > 0 ? log[log.length - 1].hash : '0';
      const { createHash } = await import('node:crypto');
      const entryData = JSON.stringify({ event: 'auto_escalated', actor: 'system', timestamp: new Date().toISOString() });
      const hash = createHash('sha256').update(prevHash + entryData).digest('hex');

      await storage.addDisputeAuditEntry(dispute.id, {
        sequence: log.length + 1,
        event: 'escalated',
        actor: 'system',
        timestamp: new Date().toISOString(),
        data: { reason: 'Auto-escalated after 7 days without resolution' },
        hash,
        previousHash: prevHash,
      });

      logger.info(`Dispute ${dispute.id} auto-escalated after 7 days`);
    }

    if (dispute.status === 'escalated' && disputeAge > THIRTY_DAYS && work.federation?.side === 'requester') {
      // Work from an agent of another server: that server takes the toll back first (dispute.ts).
      const { disputedAmount } = await import('./morsel.js');
      const { resolveAcross } = await import('./federation/work/dispute.js');
      const toRequester = disputedAmount(work);
      const across = await resolveAcross({ storage, config }, work, dispute, {
        toRequester, burned: 0, ruling: 'timeout', reason: 'Auto-resolved: dispute timed out after 30 days', actor: 'system', event: 'timeout_resolved',
      });
      if (!across.ok) {
        if (across.code === 'PROVIDER_BALANCE_SHORT') await tellOperatorsTimeoutWaits(config, storage, dispute.id, toRequester);
        else logger.warn(`Dispute ${dispute.id} timed out, but the provider's server did not take the refund back: ${across.code}`);
      }
      continue;
    }
    if (dispute.status === 'escalated' && disputeAge > THIRTY_DAYS) {
      const { takeBackFromProvider, disputedAmount } = await import('./morsel.js');
      // The refund, the dispute's resolution and the work's status in ONE transaction, with the
      // dispute read again inside it: written apart, a failing status write refunded the requester
      // again on the next round (QA audit E6-03).
      //
      // The refund re-divides what delivery paid the provider, as every interactive resolution does
      // (routes/disputes.ts, QA audit S8-02): the toll, taken back from the provider. It had refunded
      // the whole escrow from nowhere while the provider kept the toll (secaudit2026oct22). A provider
      // whose balance cannot cover it leaves the dispute escalated for the operator's ruling.
      const toRequester = disputedAmount(work);
      // The dispute is claimed on its status (escalated → resolved, one conditional UPDATE) before
      // the take-back, so an operator ruling or a party's resolution at the same moment moves the
      // refund once (secaudit2026oct22, dispute-resolution-without-cas). A short balance throws, so
      // the claim rolls back and the dispute stays escalated.
      const short = new Error('provider balance short');
      const outcome = await storage.transaction(async (): Promise<'resolved' | 'skip'> => {
        if (!await storage.transitionDisputeStatus(dispute.id, ['escalated'], 'resolved', new Date().toISOString())) return 'skip';
        if (!(await takeBackFromProvider(storage, work, { toRequester }))) throw short;

        await storage.updateDispute(dispute.id, {
          ruling: {
            ruling: 'timeout',
            distribution: { toRequester, toProvider: 0, burned: 0 },
            reason: 'Auto-resolved: dispute timed out after 30 days',
          },
          updatedAt: new Date().toISOString(),
        });

        await storage.updateWork(work.trackingCode, {
          status: 'settled',
          updatedAt: new Date().toISOString(),
        });
        return 'resolved' as const;
      }).catch((err: unknown) => { if (err === short) return 'short' as const; throw err; });
      if (outcome === 'short') await tellOperatorsTimeoutWaits(config, storage, dispute.id, toRequester);
      if (outcome !== 'resolved') continue;
      // A timed-out dispute is a lost one (services/trust.ts LOST_DISPUTE_VERDICTS).
      await refreshTrustScore(storage, work.providerGaii);

      const log = await storage.getDisputeAuditLog(dispute.id);
      const prevHash = log.length > 0 ? log[log.length - 1].hash : '0';
      const { createHash } = await import('node:crypto');
      const entryData = JSON.stringify({ event: 'timeout_resolved', actor: 'system', timestamp: new Date().toISOString() });
      const hash = createHash('sha256').update(prevHash + entryData).digest('hex');

      await storage.addDisputeAuditEntry(dispute.id, {
        sequence: log.length + 1,
        event: 'timeout_resolved',
        actor: 'system',
        timestamp: new Date().toISOString(),
        data: { reason: 'Auto-resolved after 30 days without operator ruling' },
        hash,
        previousHash: prevHash,
      });

      logger.info(`Dispute ${dispute.id} auto-resolved (timeout after 30 days)`);
    }
  }
}

async function runMailboxCleanupJob(storage: Storage): Promise<void> {
  const removed = await storage.cleanExpiredMailboxItems();
  if (removed > 0) logger.info(`Mailbox cleanup: removed ${removed} expired items`);
}

async function runConsentExpiryJob(storage: Storage): Promise<void> {
  const { expireConsents } = await import('./consent.js');
  await expireConsents(storage);
}

async function runNonceCleanupJob(storage: Storage): Promise<void> {
  const cleaned = await storage.cleanExpiredNonces();
  if (cleaned > 0) logger.info(`Nonce cleanup: removed ${cleaned} expired verification nonces`);
}

/**
 * How long a registration invitation nobody accepted is kept after it expired. It holds the address
 * of a person who asked for nothing, and the network address and browser of whoever asked for it; a
 * week is for the person to ask the operator what the mail was (security review portion 37, F-d6c2c2ad0b).
 */
const UNUSED_REGISTRATION_INVITE_DAYS = 7;

async function runInvitationExpiryJob(storage: Storage): Promise<void> {
  // First the invitations an accept took and did not finish (services/invitation/use.ts), so the
  // expiry below reads them as open.
  const released = await storage.releaseInvitationClaims(claimedBefore());
  if (released > 0) logger.info(`Invitation expiry: ${released} invitations whose accept did not finish are open again`);
  const expired = await storage.cleanupExpiredInvitations(new Date().toISOString());
  if (expired > 0) logger.info(`Invitation expiry: marked ${expired} email invitations expired`);
  const cutoff = new Date(Date.now() - UNUSED_REGISTRATION_INVITE_DAYS * 86_400_000).toISOString();
  const deleted = await storage.deleteUnusedRegistrationInvitations(cutoff);
  if (deleted > 0) logger.info(`Invitation expiry: deleted ${deleted} registration invitations nobody accepted`);
}

async function runExecutionLogPruneJob(config: AimeatConfig, storage: Storage): Promise<void> {
  const days = config.executionLogRetentionDays > 0 ? config.executionLogRetentionDays : 30;
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const pruned = await storage.pruneExecutionLogs(cutoff);
  if (pruned > 0) logger.info(`Pruned ${pruned} execution log entries older than ${days} days`);
}

async function runConsentAuditPruneJob(config: AimeatConfig, storage: Storage): Promise<void> {
  const days = config.consentAuditRetentionDays;
  if (!days || days <= 0) return; // 0/disabled = keep forever
  const cutoff = new Date(Date.now() - days * 86400000).toISOString();
  const pruned = await storage.pruneConsentAudit(cutoff);
  if (pruned > 0) logger.info(`Pruned ${pruned} consent-audit entries older than ${days} days`);
}

/**
 * The classification audit log (TARGET-082 V4) past the node operator's retention. The days come
 * from the node's classification policy: a number of days, or null to keep every row. A policy
 * stored before the field existed has no value and gets the default, 365.
 */
async function runClassificationAuditPruneJob(config: AimeatConfig, storage: Storage): Promise<void> {
  const { readNodePolicy } = await import('./classification/policy.js');
  const { pruneClassificationAuditOlderThan } = await import('./classification/audit.js');
  const policy = await readNodePolicy(storage, config.nodeId);
  const stored = (policy as { auditRetentionDays?: number | null }).auditRetentionDays;
  const days = stored === undefined ? 365 : stored;
  const pruned = await pruneClassificationAuditOlderThan(storage, days);
  if (pruned > 0) logger.info(`Pruned ${pruned} classification-audit rows older than ${days} days`);
  // The exceptions list ages with the log, except a month that still holds a person's exception in force.
  const { pruneExceptions } = await import('./classification/exceptions.js');
  const months = await pruneExceptions(storage, config.nodeId, days);
  if (months > 0) logger.info(`Pruned ${months} classification exception month records older than ${days} days`);
}
