/**
 * @file src/server-bootstrap/process-buffers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The process-level accumulators and listeners a node arms before it mounts a single
 *   route: the webhook dispatcher, the stats collector, the refusal log, the five write buffers and
 *   the cache-invalidation listener.
 *
 *   NONE OF IT MOUNTS A ROUTE, which is why it is not in routes-loader.ts. Pure extraction from
 *   that file, moved unchanged when it reached the 800-line ceiling and the next router could not
 *   be added at all. Same calls, same order, same comments.
 *
 *   ORDER IS PART OF THE CONTRACT. The refusal log is armed before any route exists, because the
 *   first thing a node does on a public address is refuse somebody and those refusals must not be
 *   lost. Callers keep this call ahead of route mounting for the same reason.
 * @structure initProcessBuffers(config, storage) -> { webhookDispatcher, stats } · flushProcessBuffers()
 * @usage
 *   const { webhookDispatcher, stats } = await initProcessBuffers(config, storage);
 *   await flushProcessBuffers(); // at shutdown
 * @version-history
 *   2026-12-29 — flushProcessBuffers writes the notices of followed workspace documents that still wait.
 *   2026-12-25 — configureUsageWatch gets setAgentStopped, which its stop step calls (import cycle), and
 *     content/risk-read.ts is imported here, because no write path reaches it by itself any more.
 *   2026-12-25 — useComponentNaming: the setting extensions.component_names reaches the name resolver.
 *   2026-12-24 — initServiceReadLog and its shutdown flush: the person's feed line when an operator
 *     service's agent reads their entries (security review, item 49.5).
 *   2026-12-19 — startEventTargetsSync, and one last send of the event targets' queues at shutdown
 *     (services/node-admin/event-targets/).
 *   2026-12-17 — configureUsageWatch, and the findings queue written at shutdown (services/usage-watch/).
 *   2026-12-13 — flushProcessBuffers merges the visibility and behaviour counts still waiting for their
 *     ten-second timer, which a stop lost before (review in portions, unit M3, item M3-14).
 *   2026-12-05 — watchAgentLifecycle: agent writes become security events of the kind `agent`.
 *   2026-11-21 — registerRegulatedSource: the content reader learns which content is in a regulated data domain.
 *   2026-11-20 — initValueSignals / shutdownValueSignals: the value signals buffer (services/value/signal-buffer.ts).
 *   2026-11-20 — initStandingUse and its shutdown flush: the owner's feed line when an agent acts
 *     without asking (services/ai-standing/use.ts).
 *   2026-11-19 — startNodeTotalsLive: the watcher that emits `node-totals` when a public counter moves,
 *     stopped at shutdown (feature audit 2026-11-19, 4.6).
 *   2026-11-15 — configureSiem: security events to the organisation's monitoring (team setup T10).
 *   2026-11-04 — The running AI job service is read from nodeContext() (services/node-context.ts) in place of
 *     getActiveAiJobService (codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — The cache listener's rule moves to services/process/cache-invalidation.ts, where a memory
 *     change only its owner reads keeps the `domain:memory` entries computed from records others read
 *     (codebase analysis 2026-11-03, item C4).
 *   2026-11-04 — flushProcessBuffers releases this process's claims in the stored outbox (services/webhook/outbox.ts;
 *     codebase analysis 2026-11-03, item HA 1.5).
 *   2026-11-04 — flushProcessBuffers marks the running AI jobs first, so the next start queues them again
 *     (codebase analysis 2026-11-03, item HA 1.4).
 *   2026-11-01 — startBuildWithYou: the usage listener that opens the build offer, and the status sweep.
 *   2026-10-31 — The refusal listener passes the refused call on (secaudit2026oct31w2 round 10).
 *   2026-10-25 — The usage and tally buffers take their flush intervals from the config, and the usage
 *     settings are bound (services/usage/usage-settings.ts), so the admin Config tab reaches them.
 *   2026-10-17 — initAgentRefusals gets the listener that asks the person when a refusal opens
 *     (services/permission/permission-ask-notice.ts).
 *   2026-10-15 — flushProcessBuffers: the shutdown flush of the write buffers, moved from
 *     index-start.ts, and the agent refusal notes flushed with them (feature-list audit #30).
 *   v1.1.0 — 2026-10-02 — initScopeUse: the record of the permissions each `*` agent uses.
 *   v1.0.0 — 2026-08-27 — Pure extraction from routes-loader.ts (which was at 799 of 800 lines).
 *   v1.0.1 — 2026-09-26 — The owner in the cache tag comes from localAccountName (utils/gaii.ts),
 *     which keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.0.2 — 2026-09-26 — The cache-invalidation listener runs as this node (runAsNode), so the owner
 *     tag is cut for this node when another node in the same process emits. One node per process in
 *     production, so nothing there changes.
 *   v1.1.0 — 2026-09-29 — The classification audit buffer is armed with the others (TARGET-082 V4).
 *   v1.2.0 — 2026-09-30 — The agent refusal notes are armed with the refusal log (services/agent-refusals.ts).
 */
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { createWebhookDispatcher } from '../services/webhook-dispatcher.js';
import { onChangeEvent } from '../services/event-bus.js';
import { dropCachesForChange } from '../services/process/cache-invalidation.js';
import { runAsNode } from '../utils/gaii.js';
import { initStats } from '../services/stats.js';
import { configureAuthAudit } from '../services/security/auth-audit.js';
import { configureSiem } from '../services/siem/siem-export.js';
import { startEventTargetsSync } from '../services/node-admin/event-targets/store.js';
import { startOperatorAlertSources } from '../services/notifications/operator-alert-sources.js';
import { startNodeStateWatch } from '../services/notifications/node-state-watch.js';
import { configureUsageWatch } from '../services/usage-watch/watch.js';
import { startWithheldSync, stopWithheldSync } from '../services/moderation/withheld.js';
import { setAgentStopped } from '../services/agent/stop.js';
import { watchAgentLifecycle } from '../services/agent/lifecycle-events.js';
import { initTelemetryBuffer } from '../services/activity/telemetry-buffer.js';
import { initUsageBuffer } from '../services/usage/usage-buffer.js';
import { bindUsageSettings } from '../services/usage/usage-settings.js';
import { initWriteTallyBuffer } from '../services/value/write-tally-buffer.js';
import { initValueSignals } from '../services/value/signal-buffer.js';
import { initDataCounts } from '../services/value/data-buffer.js';
import { initConsentAuditBuffer } from '../services/consent-audit/audit-buffer.js';
import { initClassificationAudit } from '../services/classification/audit.js';
// Loaded for what it does when it loads: it gives the write paths the question whether an item is held from
// its writer (services/content-risk/risk-echo.ts setHeldFromWriter). Without it a held item that comes back
// without its words is written over the original, and the write paths do not import it themselves.
import '../services/content/risk-read.js';
import { registerRegulatedSource } from '../services/compliance/regulated-ai.js';
import { initAgentRefusals } from '../services/agent-record/refusals.js';
import { sendPermissionAsk } from '../services/permission/permission-ask-notice.js';
import { initScopeUse } from '../services/scope/use.js';
import { initStandingUse } from '../services/ai-standing/use.js';
import { initServiceReadLog } from '../services/operator-services/read-log.js';
import { startBuildWithYou } from '../services/builder/with-you.js';
import { startNodeTotalsLive } from '../services/live/node-totals.js';
import { useComponentNaming } from '../services/component-address/name-context.js';
import { logger } from '../utils/logger.js';

export interface ProcessBuffers {
  webhookDispatcher: ReturnType<typeof createWebhookDispatcher>;
  stats: Awaited<ReturnType<typeof initStats>>;
}

export async function initProcessBuffers(config: AimeatConfig, storage: Storage): Promise<ProcessBuffers> {
  // Webhook dispatcher for agent push notifications
  const webhookDispatcher = createWebhookDispatcher({ config, storage });

  // Statistics collector (with persistence via storage)
  const stats = await initStats(storage);

  // The refusal log. Wired before any route exists, because the first thing a node does on a public
  // address is refuse somebody, and the point of this file is that those refusals are not lost.
  configureAuthAudit(config);
  // How a new extension or cortex is named, read from the live config by the name resolver
  // (services/component-address/name-context.ts).
  useComponentNaming(() => config.extensionComponentNames);
  // The same refusals, and the other security events, to the organisation's monitoring when the
  // operator named a syslog or OTLP target (services/siem/siem-export.ts).
  configureSiem(config);
  // The operator's list of further targets, read now and every five seconds
  // (services/node-admin/event-targets/store.ts).
  startEventTargetsSync(storage, config);
  // The operators' alerts for a recorded incident and a target that stopped taking events
  // (services/notifications/operator-alert-sources.ts), and the node's own state read once a minute
  // (services/notifications/node-state-watch.ts).
  startOperatorAlertSources(storage, config);
  startNodeStateWatch(storage, config);
  // The usage watch: it reads the usage stream and the refusal log above and judges each act; while
  // usage_watch.mode is off it reads nothing (services/usage-watch/watch.ts).
  configureUsageWatch(config, storage, setAgentStopped);
  // The closed accounts and the decided reports whose content the public reads leave out, before the
  // first request comes (services/moderation/withheld.ts).
  await startWithheldSync(storage, config);
  // The life of an agent as events of the kind `agent`, read where every agent write ends
  // (services/agent/lifecycle-events.ts).
  watchAgentLifecycle(storage);

  // In-memory accumulator for high-frequency agent signals (telemetry + heartbeat),
  // flushed to storage on an interval instead of per request.
  initTelemetryBuffer(storage);

  // The one write door for the usage call stream: every measured call, whichever surface it came
  // through, buffers here and flushes on an interval so a request never waits on a metrics write.
  // The flush intervals are read here once (usage.buffer_ms, usage.tally_buffer_ms: they take effect at
  // the next start); the usage windows and batches are read from the bound config on each run.
  bindUsageSettings(config);
  initUsageBuffer(storage, config.usageBufferMs);
  // The write tally starts collecting here. It fills only from now on: the writer was never
  // recorded before this, so there is no history to seed it from.
  initWriteTallyBuffer(storage, config.tallyBufferMs);
  // The value signals ride the same touches: what happened to the records an AI made
  // (services/value/signal-buffer.ts). Same flush interval as the tally.
  initValueSignals(storage, config.tallyBufferMs);
  // And the data counts: what passed through, without the data (services/value/data-buffer.ts).
  initDataCounts(storage, config.tallyBufferMs);
  // Which permissions each `*` agent uses, for the narrowing its owner is offered and for when `*`
  // starts to hold its tasks (services/scope/use.ts). Like the tally, it fills only from now on.
  initScopeUse(storage);
  // The feed line when an agent acts without asking on a permission the person gives by name
  // (services/ai-standing/use.ts).
  initStandingUse(storage, config);
  // The feed line when an operator service's agent reads a person's entries as the owner
  // (services/operator-services/read-log.ts).
  initServiceReadLog(storage, config);
  // "Build it with you": the usage listener that opens the place's one build offer on an outside AI's
  // first MCP call, and the sweep that asks the build queue where the request stands.
  startBuildWithYou(storage, config);
  // The public counters' watcher: emits the live domain `node-totals` when a front-page figure moves,
  // so the front page reads them on the event instead of on a timer (services/live/node-totals.ts).
  startNodeTotalsLive(storage, config);

  // Off-request-path buffer for consent-audit writes (denials + grant/revoke mutations).
  initConsentAuditBuffer(storage);
  // Off-request-path buffer for the classification audit log (TARGET-082 V4): shown, used, refused
  // and changed, merged per reader, item, action and minute.
  initClassificationAudit(storage);
  // Which content a register puts in a regulated data domain, for the content reader's check of what
  // an AI model outside this server gets (services/compliance/regulated-ai.ts). Before any route reads.
  registerRegulatedSource();
  // The agent refusal notes: a scope refusal of an agent goes on its card and its open tasks
  // (services/agent-record/refusals.ts). Armed with the refusal log, before any route can refuse. A newly
  // opened refusal the person can allow with one press asks them in the bell and by email
  // (services/permission/permission-ask-notice.ts).
  initAgentRefusals(storage, (owner, agent, words, call) => sendPermissionAsk({ storage, config }, owner, agent, words, call));

  // Generic read-cache invalidation: translate every mutation (`emitChange(domain, ownerGaii?)`)
  // into cache tag drops. The broad `domain:<d>` tag is the safety net for write paths that don't
  // carry an owner; the owner-scoped tag is the precise drop when they do. Read paths opt in by
  // tagging their cached() entries with these same tags (see services/cache.ts).
  // The bus calls a listener as whoever emitted the event, which in a process that serves more than
  // one node can be another node, so this one runs as THIS node and cuts the owner for it. A
  // production process serves one node, so nothing there changes.
  // A memory change that only its owner reads keeps the broad `domain:memory` entries, which are
  // computed from records other people read (services/process/cache-invalidation.ts; codebase analysis
  // 2026-11-03, item C4).
  onChangeEvent((evt) => runAsNode(config.nodeId, () => dropCachesForChange(evt)));

  return { webhookDispatcher, stats };
}

/**
 * Write what every buffer armed above still holds, at shutdown. One list beside the one that arms
 * them, so a buffer added to initProcessBuffers has its flush next to it. The agent refusal notes
 * were armed and never flushed here, so a refusal inside its one-minute window was lost when the
 * process stopped (feature-list audit #30).
 */
export async function flushProcessBuffers(): Promise<void> {
  // First, so no AI job starts a model call while the buffers flush: the running jobs are marked as
  // stopped by the node, and the next start queues each one again once (services/ai-jobs/internal/restart.ts).
  const { nodeContext } = await import('../services/node/context.js');
  await nodeContext().aiJobs?.markStoppingJobs()
    .catch(err => logger.warn('process-buffers: marking the running AI jobs failed', { error: String(err) }));
  // The webhook and mail retries this process holds in the stored outbox: no further attempt here,
  // and the claims freed so the next start resumes them when due (services/webhook/outbox.ts).
  const { releaseOutbox } = await import('../services/webhook/outbox.js');
  await releaseOutbox()
    .catch(err => logger.warn('process-buffers: releasing the outbox failed', { error: String(err) }));
  const { shutdownTelemetryBuffer } = await import('../services/activity/telemetry-buffer.js');
  await shutdownTelemetryBuffer();
  const { shutdownUsageBuffer } = await import('../services/usage/usage-buffer.js');
  await shutdownUsageBuffer();
  const { stopFindingsFlush } = await import('../services/usage-watch/findings-store.js');
  await stopFindingsFlush();
  const { stopStepsSync } = await import('../services/usage-watch-record/steps-store.js');
  stopStepsSync();
  stopWithheldSync();
  // One last send of what the event targets' queues hold, after the usage buffer above handed its
  // last calls over. A receiver that is down keeps its events only in memory, so they end with the process.
  const { flushSiem } = await import('../services/siem/siem-export.js');
  await flushSiem().catch(err => logger.warn('process-buffers: the last send to the event targets failed', { error: String(err) }));
  const { stopEventTargetsSync } = await import('../services/node-admin/event-targets/store.js');
  stopEventTargetsSync();
  const { stopNodeStateWatch } = await import('../services/notifications/node-state-watch.js');
  stopNodeStateWatch();
  const { shutdownScopeUse } = await import('../services/scope/use.js');
  await shutdownScopeUse();
  const { shutdownStandingUse } = await import('../services/ai-standing/use.js');
  await shutdownStandingUse();
  const { shutdownServiceReadLog } = await import('../services/operator-services/read-log.js');
  await shutdownServiceReadLog();
  // The changes of followed workspace documents whose followers were not told yet.
  const { flushFollowNotices } = await import('../services/workspace-follow/notices.js');
  await flushFollowNotices();
  const { shutdownWriteTallyBuffer } = await import('../services/value/write-tally-buffer.js');
  await shutdownWriteTallyBuffer();
  const { shutdownValueSignals } = await import('../services/value/signal-buffer.js');
  await shutdownValueSignals();
  const { shutdownDataCounts } = await import('../services/value/data-buffer.js');
  await shutdownDataCounts();
  const { shutdownConsentAuditBuffer } = await import('../services/consent-audit/audit-buffer.js');
  await shutdownConsentAuditBuffer();
  const { shutdownClassificationAudit } = await import('../services/classification/audit.js');
  await shutdownClassificationAudit();
  const { flushAgentRefusals } = await import('../services/agent-record/refusals.js');
  await flushAgentRefusals();
  // The visibility and behaviour counts merge on a ten-second timer; without these a stop lost the
  // counts of its last ten seconds (review in portions, unit M3, item M3-14).
  const { flushAllVisibility } = await import('../services/visibility/visibility-counter.js');
  await flushAllVisibility()
    .catch(err => logger.warn('process-buffers: flushing the visibility counts failed', { error: String(err) }));
  const { flushAllBehaviour } = await import('../services/visibility/behaviour-counter.js');
  await flushAllBehaviour()
    .catch(err => logger.warn('process-buffers: flushing the behaviour counts failed', { error: String(err) }));
  const { stopNodeTotalsLive } = await import('../services/live/node-totals.js');
  stopNodeTotalsLive();
}
