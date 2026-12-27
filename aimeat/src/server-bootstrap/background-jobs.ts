/**
 * @file src/server-bootstrap/background-jobs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Everything the node starts running for itself once the routes are mounted: the
 *   scheduler and its seeded jobs, the workflow engine's watchdog, genesis sync, cache cleanup,
 *   catalogue/memory sync, the cross-node message retry, and the tracked-response registry.
 *
 *   WHY IT IS NOT IN routes-loader.ts. None of this mounts a route. It sat there because it had to
 *   run after the routers and that file was where the wiring already was, and it grew until the
 *   file hit the 800-line ceiling and the next route could not be added without moving something.
 *   This is that move: the code is unchanged, the order is unchanged, only its home is different.
 *
 *   ORDER IS LOAD-BEARING IN ONE PLACE. The extension-schedule backfill is awaited BEFORE
 *   scheduler.start(), because the first thing start() does is fire every @activate job on the
 *   node, and a job stored before its owner scope was stamped refuses at run time. Everything else
 *   here is independent and fire-and-forget.
 * @structure BackgroundJobDeps · startBackgroundJobs(deps)
 * @usage
 *   import { startBackgroundJobs } from './background-jobs.js';
 *   startBackgroundJobs({ config, storage, peers, scheduler, workflowEngine, webhookDispatcher,
 *                         pushService, emailService });
 * @version-history
 *   v1.0.0 — 2026-08-22 — Pure extraction from routes-loader.ts (which was at the line ceiling).
 *   v1.1.0 — 2026-09-03 — Boot backfills the dependency map and the kept component versions.
 *   v1.2.0 — 2026-09-26 — The memory-write listener of the tracked responses runs as this node
 *     (runAsNode, utils/gaii.ts), so it reacts as this node when another node in the same process
 *     writes. What this file starts already runs as this node: createServer runs all of it inside
 *     runAsNode. One node per process in production, so nothing there changes.
 *   v1.3.0 — 2026-11-04 — Boot resumes the stored outbox's webhook and mail retries (services/webhook/outbox.ts;
 *     codebase analysis 2026-11-03, HA 1.5).
 *   v1.4.0 — 2026-11-04 — The tracked-response listener returns for a write another process made, so
 *     one write is evaluated once (event-bus.ts origin rule; codebase analysis 2026-11-03, HA stage 2, e2-bus).
 *   v1.5.0 — 2026-11-04 — Boot starts this process's lease first (services/process-lease.ts; codebase analysis
 *     2026-11-03, item HA 2.5).
 *   v1.6.0 — 2026-11-21 — The core scheduled jobs' seeding counts in the boot seeding's settled signal
 *     (boot-seed-lock.ts trackBootSeed), which GET /v1/build answers and the E2E runner waits for, and
 *     scheduler.start() waits for it, so the jobs it loads are this build's.
 *   v1.7.0 — 2026-12-22 — A memory-write listener for a crew runtime's run rollup sends the owner's
 *     tool-limit notice (services/crews/tool-limit-notice.ts).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { PeerInfo } from '../services/federation.js';
import type { Scheduler } from '../services/scheduler.js';
import type { WorkflowEngine } from '../services/workflow/engine.js';
import type { AiJobService } from '../services/ai-jobs/index.js';
import type { createWebhookDispatcher } from '../services/webhook-dispatcher.js';
import type { createPushService } from '../services/notifications/push.js';
import type { createEmailService } from '../services/email.js';
import { logger } from '../utils/logger.js';
import { runAsNode } from '../utils/gaii.js';
import { createGenesisSyncService } from '../services/genesis/sync.js';
import { startCacheCleanupJob } from '../services/federation-sync/cache-cleanup.js';
import { startSyncScheduler } from '../services/federation-sync/sync-scheduler.js';
import { startMessageRetryJob } from '../services/message-delivery/delivery.js';
import { startTrackedResponseReconciler, evaluateTrackedKey } from '../services/message/tracked-response.js';
import { rebuildTrackRegistry, isTracked } from '../services/message/track-registry.js';
import { onMemoryWrittenEvent, isRemoteEvent } from '../services/event-bus.js';
import { isRunStatsKey, tellToolLimitReached } from '../services/crews/tool-limit-notice.js';
import { seedCoreScheduledJobs } from '../services/core-jobs/job-seeding.js';
import { backfillExtensionJobOwnerScope } from '../services/extension/schedules.js';
import { backfillDependencyMap } from '../services/dependency-map.js';
import { backfillComponentVersions } from '../services/component-address/versions.js';
import { resumeOutbox } from '../services/webhook/outbox.js';
import { startProcessLease } from '../services/process-lease.js';
import { trackBootSeed } from './boot-seed-lock.js';

export interface BackgroundJobDeps {
  config: AimeatConfig;
  storage: Storage;
  peers: Map<string, PeerInfo>;
  scheduler: Scheduler;
  workflowEngine: WorkflowEngine;
  aiJobService: AiJobService;
  webhookDispatcher: ReturnType<typeof createWebhookDispatcher>;
  pushService: ReturnType<typeof createPushService>;
  emailService: ReturnType<typeof createEmailService>;
}

/** Start the node's own recurring work. Called from mountRoutes() after the routers are up. */
export function startBackgroundJobs(deps: BackgroundJobDeps): void {
  const {
    config, storage, peers, scheduler, workflowEngine, aiJobService,
    webhookDispatcher, pushService, emailService,
  } = deps;

  // This process's lease (services/process-lease.ts): first, so every claim below names a process
  // the others can see alive. The claims wait for its first write.
  startProcessLease(storage, config)
    .catch(err => logger.error('Process lease failed to start', { error: String(err) }));

  // Seed core scheduled jobs (services/core-jobs/job-seeding.ts). Counted in the boot seeding's settled signal,
  // and waited for by scheduler.start() below, which loads the jobs once: a job created or brought up
  // to this build's cron after that load would run on the old cron until the next start.
  const coreJobsSeeded = trackBootSeed(seedCoreScheduledJobs(config, storage).catch(err =>
    logger.error('Failed to seed core scheduled jobs', { error: String(err) })), 'core scheduled jobs');

  // Wire dispatch + notification deps for ai/agent_task schedules before start.
  scheduler.setWebhookDispatcher(webhookDispatcher);
  scheduler.setPushService(pushService);

  // Wire the workflow engine's deps + start its watchdog (advances in-flight runs after restart).
  workflowEngine.setWebhookDispatcher(webhookDispatcher);
  workflowEngine.setPushService(pushService);
  workflowEngine.setEmailService(emailService);
  workflowEngine.start().catch(err => logger.error('WorkflowEngine start failed', { error: String(err) }));

  // AI jobs outlive the process that started them. Anything left `running` has no worker any more
  // and would sit "running" for ever in every view, so it is failed with a named reason; anything
  // left `queued` never started and goes back into the pool. Same shape, same reason, as the
  // workflow engine's resumeInflight() one line above.
  aiJobService.reconcileAfterRestart()
    .catch(err => logger.error('AI job restart reconciliation failed', { error: String(err) }));

  // Webhook and mail retries the previous process kept in the stored outbox (services/webhook/outbox.ts):
  // resumed now rather than at the first minute of core:outbox-sweep. Each is claimed on its version.
  resumeOutbox(storage, config.nodeId)
    .catch(err => logger.error('Outbox resume failed', { error: String(err) }));

  // Start the scheduler (loads enabled jobs from storage). The backfill runs FIRST and is awaited:
  // an extension job stored before its owner scope was stamped refuses at run time, and the first
  // thing start() does is fire every @activate job on the node.
  backfillExtensionJobOwnerScope(config, storage)
    .catch(err => logger.error('Extension job owner-scope backfill failed', { error: String(err) }))
    .then(() => coreJobsSeeded)
    .then(() => scheduler.start())
    .catch(err => logger.error('Scheduler start failed', { error: String(err) }));

  // The dependency map: scan every app and cortex the map has never seen. Once per source, so a
  // steady node does nothing here; a node that predates the map reads its apps once, in the
  // background, and the lists say "used by" from then on.
  backfillDependencyMap(storage)
    .catch(err => logger.error('Dependency map backfill failed', { error: String(err) }));
  // Kept versions the same way: an extension or cortex installed before versions were kept gets
  // its current version snapshotted once, so a pinned address answers for everything on the node.
  backfillComponentVersions(storage)
    .catch(err => logger.error('Component version backfill failed', { error: String(err) }));

  // Genesis Sync Scheduler (Phase 3.4)
  const genesisSyncService = createGenesisSyncService(config, storage);
  if (genesisSyncService) {
    genesisSyncService.start();
  }

  // Cache Cleanup Scheduler (G.1) — prunes expired federated/replica/genesis memory entries hourly
  startCacheCleanupJob(config, storage);

  // Sync Scheduler (B.4) — coordinates catalogue sync + memory replication based on syncMode
  startSyncScheduler(config, storage, peers);

  // Direct-message federation retry — re-attempts queued cross-node messages (DECISION #6)
  startMessageRetryJob(config, storage, peers);

  // Memory Contracts — Tracked Responses: rebuild the reactive watched-key registry from live
  // contracts, react to writes on watched keys (event-driven), and run the safety-net reconciler.
  rebuildTrackRegistry(storage).catch(err => logger.error('Track registry rebuild failed', { error: String(err) }));
  // The bus calls a listener as whoever emitted the event, which in a process that serves more than
  // one node can be another node, so this one runs as THIS node, and so does the evaluation it starts.
  // A production process serves one node, so nothing there changes.
  // It starts work, so it runs for this process's writes only: the process that wrote evaluates, once
  // (services/event-bus.ts, the origin rule).
  onMemoryWrittenEvent(evt => runAsNode(config.nodeId, () => {
    if (isRemoteEvent(evt)) return;
    if (!isTracked(evt.key)) return;   // O(1) gate — only watched keys do any work
    evaluateTrackedKey({ config, storage, peers }, evt.key)
      .catch(err => logger.warn('tracked-response reactive evaluate failed', { error: String(err) }));
  }));
  startTrackedResponseReconciler(config, storage, peers);

  // A crew runtime's run rollup: tell the owner the first time a tool limit of their definition
  // refused a call (services/crews/tool-limit-notice.ts). This process's writes only, as above.
  onMemoryWrittenEvent(evt => runAsNode(config.nodeId, () => {
    if (isRemoteEvent(evt) || !isRunStatsKey(evt.key)) return;
    tellToolLimitReached({ storage, config }, evt.ownerGaii, evt.key)
      .catch(err => logger.warn('tool limit notice failed', { agent: evt.ownerGaii, error: String(err) }));
  }));
}
