/**
 * @file scheduler.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Internal Scheduler System for AIMEAT — centralized cron-based job scheduler.
 *   Both core services and sandboxed extensions register jobs here.
 *   Supports special @activate trigger: runs on extension activation AND every start of the node
 *   (with several processes on one database, at the start of the process that holds the start-up
 *   lease, process-lease.ts).
 *   Every execution creates an ExecutionLogEntry with timing, result, and memory I/O.
 * @version-history
 *   2026-12-29 — A run-log row names the account the run was for (security review portion 92, I-3).
 *   2026-12-29 — Whether an account's job waits is asked in schedule/extension-job-off.ts (jobWaits). No change in what runs.
 *   2026-12-27 — A schedule waits while its account is read only, as while it is deactivated (account/paused.ts)
 *     (consumer accounts phase 7).
 *   2026-12-29 — A one-shot schedule is turned off and its owner told also when its fire cannot be claimed or
 *     its row read, when the node was down at its time, and when a shutdown cut its run (skipFire,
 *     shutdown; security review portion 92, I-2). fireRow moved to schedule/fire-claim.ts.
 *   2026-12-27 — A one-shot schedule whose time comes during a deactivation or while extensions are off is
 *     turned off with one notice (schedule/failures.ts; security review portion U8).
 *   2026-12-26 — An extension job is skipped while the operator has extensions turned off
 *     (schedule/extension-job-off.ts; security review portion U8).
 *   2026-12-26 — A cron fire and the catch-up of a missed fire claim through one method (claimOrSkip,
 *     schedule/fire-claim.ts): a claim that throws is tried again a limited number of times, and when
 *     none succeeds the fire does not run and is logged as skipped (the owner's decision of 2026-12-26;
 *     security review portion 61a, lead u002).
 *   2026-12-25 — A successful run is counted by one increment in the database (storage incrementScheduledRunCount),
 *     and max_runs is decided on the count it answers, so two processes that run one schedule at once
 *     both count (security review portion 61a, coherence C4). A run-log row of an account's schedule is
 *     stored only while the account stands (accountsNow), so a run that ends during the erasure writes
 *     no row after it (coherence Q2).
 *   2026-12-25 — The write after a run clears the last error and the next fire with null, so PostgreSQL
 *     no longer shows an old error beside a success (security review portion 61a, coherence C3).
 *   2026-12-23 — Security review portion 40. start() arms every row it can and logs the one it cannot
 *     (F-4f0ef45c8c). A cron fire runs the row as it is stored now, and not one that is gone or off
 *     (fireRow; F-c379ac8462). A job counts as running from before it waits for an extension slot, and
 *     that line takes turns between accounts (F-9f564fd609). A cron that names years is armed with the
 *     near ones only (F-bfb4acaaf2). A marked job is read again, so a fire that read its row while the
 *     run before it was in progress does not run it past max_runs (change prover, portion 40).
 *   2026-12-22 — A kind's executor gets the run beside the job (KindRun): what started it and a signal
 *     aborted when the run is over, its time limit included, so a model call that still waits for
 *     budget is not sent afterwards (schedule/fire-work.ts; security review portion 31, round 5).
 *   2026-12-22 — A run whose account was erased meanwhile writes no run-log row and no notice under the
 *     freed name (ai/account-watch.ts; security review portion 31).
 *   2026-12-20 — A process that starts while another live process holds the start-up lease waits, and
 *     runs the @activate jobs when that process stops or dies (claimActivate): a deploy that starts the
 *     new version beside the old one ran no @activate job in the new version.
 *   2026-11-04 — set/getActiveScheduler removed: the running scheduler is nodeContext().scheduler
 *     (services/node-context.ts; codebase analysis 2026-11-03, item D-i).
 *   2026-11-04 — The start-up @activate run is claimed: a process starting while another live process
 *     holds the lease `scheduler.activate` does not run the @activate jobs again; one process runs them
 *     at every start as before (codebase analysis 2026-11-03, item HA 2.7).
 *   2026-10-25 — A fire for a deactivated account is skipped with outcome `stopped` and a run-log line
 *     that names the deactivation; the job is kept and runs again after reactivation
 *     (services/account-deactivated.ts; secaudit2026oct22, owner-deactivation:background-work-keeps-acting).
 *   2026-10-25 — A connections-publish fire asks its maker first (scheduleFireRefusal): a deleted agent,
 *     a revoked app grant or a maker without connections:use does not post (secaudit2026oct22).
 *   2026-10-19 — A one-shot user schedule (max_runs limit 1) that fails is turned off at once with one
 *     bell entry, no retry; autoDisable() clears nextRunAt, so a schedule that is off shows no next
 *     run (wish a-failed-one-shot-schedule-does-not-wait-a-year).
 *   2026-10-18 — taskWake() passes the node's config, for the narrowing of a `*` agent a scheduled
 *     task's start decision made until 2026-10-28; it now serves the maker check at the fire.
 *   2026-10-16 — A failed core job sends the operator the deduplicated fault message; a failed user
 *     schedule tells its owner in the bell and is paused after five failures in a row
 *     (scheduler-failures.ts); a core job whose handler is not registered is skipped with one log
 *     line (QA audit E4-03). Every run has a per-kind time limit that ends it as an error and frees
 *     the job (scheduler-run-limit.ts; QA audit E4-04). At start a fire missed while the node was
 *     down is caught up once (daily-or-longer core jobs) or recorded as missed (user schedules), and
 *     shutdown() stops the crons and waits a bounded time for running jobs (scheduler-catch-up.ts;
 *     QA audit E4-07). The agent_task bodies moved to scheduler-agent-task.ts (max-file-lines).
 *   v2.19.0 — 2026-10-11 — An agent_task run for a stopped agent is skipped, outcome `stopped` (agent-stop-rules.ts).
 *   v2.18.0 — 2026-10-04 — A cron fire is claimed in the database before it runs (scheduler-fire-claim.ts).
 *   v2.17.1 — 2026-10-04 — A declined occurrence no longer blocks the next fire (isTerminalTaskStatus).
 *   v2.17.0 — 2026-10-02 — Both task makers read the start decision (services/agent-task-rules.ts)
 *     instead of `mode === 'task-runner'`, mark the 'started' event of a task they start, and push
 *     with a per-transition delivery id (taskWakeId). JobTrigger, JobRunResult and JobOutcome move to scheduler-types.ts.
 *   v2.16.0 — 2026-09-29 — registerKindExecutor(): boot registers the `refinery` kind's executor, whose
 *     imports reach back here, so this file does not import it.
 *   v2.15.2 — 2026-09-26 — A job's croner name is its id and this node's id. croner refuses a name
 *     the process already holds, so two nodes in one process (the multi-node E2E suites) each schedule
 *     their own copy of a seeded job. The scheduler still finds every job by its id.
 *   v2.15.1 — 2026-09-26 — notifyOwner takes the owner's account name from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v2.15.0 — 2026-09-08 — Both places that materialise an agent task emit task_assigned on the
 *     connector tunnel. The comment above one of them already said "same channels a normally-created
 *     task uses" and that was not true: a webhook subscriber heard about a scheduled task and an
 *     agent holding a socket did not. → pitfalls §58
 *   v2.14.1 — 2026-09-05 — Notifies MCP through mcp/resource-events.ts, the leaf, not mcp/index.ts:
 *     the registry that file assembles imports the workflow engine, which reaches this scheduler,
 *     and the dependency cruiser named the cycle the day feat/ai-jobs was merged.
 *   v2.14.0 — 2026-08-31 — The extension-job semaphore moved to services/process/slot-pool.ts. A pure move:
 *     two slots, FIFO, same acquire/release points. It left because AI jobs need the same primitive
 *     with a different ordering, and a second copy of a concurrency guard is how one of them ends up
 *     with the fix and the other does not.
 *   v2.13.1 — 2026-07-03 — Execution log line shows the human-readable job label (displayName when set,
 *     falling back to name) plus the job type, instead of only the machine name `schedule:<id>`.
 *   v2.13.0 — 2026-07-01 — Light-vs-heavy seam: the tick no longer cheap-authors content (the one-shot
 *     authoring in the now-removed secretary-authoring.ts hallucinated). It now detects STRUCTURAL gaps
 *     (empty/thin workspaces, stale content, off-target KPIs) and proposes grounded Work Briefs a Builder
 *     (a connected big AI via the appdev MCP tools) executes — proposeWorkBriefs in services/
 *     secretary-workbrief.ts (deterministic, no paid call, deduped against open briefs). The cheap
 *     Secretary watches + hands off; it never authors structure/data.
 *   v2.12.0 — 2026-06-30 — Learning loop closes: (A) selectLessons threads the highest-signal reviewed-
 *     decision scores into the tick's briefing/action prompt (repeat what worked, avoid what didn't);
 *     (B) proposeLearnedRule — when a cluster of reviewed decisions scored poorly, the tick asks for ONE
 *     durable operating rule and posts it as a GATED inbox card (brain-rule) the owner approves; never
 *     auto-applied. Source decisions flagged proposalUsed so a cluster doesn't re-propose.
 *   v2.11.0 — 2026-06-30 — Secretary autonomous authoring: a band-gated phase (`author_content`) fills
 *     the active context's EMPTY workspaces — document spaces first, then records — toward the focus
 *     milestone (services/secretary-authoring.ts). act → write + publish · draft/ask → leave drafts ·
 *     off (default) → skip. Metered per workspace, capped by the same per-day morsel budget.
 *   v2.10.0 — 2026-06-28 — Secretary Strategy: the tick reads the active context's optional `strategy`
 *     (current → target + principles/risks + ordered milestones) and steers the briefing toward the
 *     current focus milestone (first not-yet-reached), respecting the principles + flagging risks.
 *   v2.9.0 — 2026-06-28 — Secretary bound triggers: a fired trigger can carry out a BOUND action —
 *     start an Agent Workflow run, or queue + run a specialist task (its prompt) node-side this tick —
 *     instead of only posting a reminder (fireBoundTriggerAction). Gated by the existing spend guards.
 *   v2.8.0 — 2026-06-24 — Secretary P5 (S-C): scheduled extension jobs decrypt `type: secret` config
 *     before the sandbox VM, and an instance-scoped job loads the instance's (decrypted) config so a
 *     cron sync uses the same bring-your-own-key secret a live action would. See extension-secrets.ts.
 *   v2.7.0 — 2026-06-24 — Secretary P1: the `secretary` tick is now a real action loop. Each working
 *     fire runs a cheap "anything to do?" pre-check (skips the paid call when there are no open goals /
 *     due decisions), enforces the soft per-day `dailyMorselBudget` (skip + notify on trip), loads the
 *     active context's open goals + a bounded self-organism slice, asks the model for a STRUCTURED action
 *     list, and routes each action through the context's autonomy bands (act → file a note / append a
 *     feed entry; draft|ask → post an inbox decision card; off|unsupported → drop). Pure routing/guard
 *     math lives in services/secretary-tick.ts. The hard stop-spending guard + review sweep are unchanged.
 *   v2.6.0 — 2026-06-24 — Secretary Phase 5 (learning loop): the `secretary` tick now runs a decision
 *     review sweep (reviewOpenDecisions) before the briefing — scores open decision-log contracts whose
 *     revisitWhen has passed (actual-vs-expected, 0–100) and advances open→reviewed; cost-guarded by
 *     stop-spending. Feed-append extracted to appendFeed().
 *   v2.5.0 — 2026-06-24 — Add the `secretary` kind: the Secretary's autonomous tick (Phase 4) — runs
 *     the active context's brain on the owner's key and appends a briefing to `secretary.feed`;
 *     stop-spending skips the paid call.
 *   v2.5.1 — 2026-06-29 — Secretary tick: pre-flight AI-availability guard — when the owner has no usable
 *     AI key, skip the tick gracefully (like stop-spending/budget) instead of erroring every run once the
 *     "daily check-in always briefs" change removed the idle early-out.
 *   v1.0.0 — 2026-03-01 — Initial implementation with croner
 *   v2.0.0 — 2026-03-15 — Add @activate trigger, execution log, memory access tracking
 *   v2.1.0 — 2026-06-05 — executeJob/triggerNow return a JobOutcome so a manual
 *     "Run now" can report whether a task was created (and why not); agent_task
 *     overlap guard relaxed for manual triggers (only a genuinely running
 *     active/stalled occurrence defers it; archived tasks never block).
 *   v2.2.0 — 2026-06-15 — Add the `eco-capability` kind: invoke a connected ecosystem app's
 *     capability over the connect-tunnel each fire; an offline GEAI is a skip (no hot-loop).
 *   v2.3.0 — 2026-06-15 — Expose a public materialiseAgentTask() (extracted wake fan-out from
 *     executeAgentTaskJob) so the ecosystem-app automation recipe (feature B4) can spawn an agent
 *     task on a data publish without duplicating the dispatch machinery.
 *   v2.4.0 — 2026-06-15 — materialiseAgentTask() accepts an `automation` arg and stamps it onto the
 *     AgentTaskRecord (B5/B6): recipe provenance + organism routing + email/approval toggles.
 */
import { Cron, scheduledJobs } from 'croner';
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../config.js';
import type { Storage, ScheduledJobRecord, ExecutionLogEntry, ScheduleConstraint } from '../storage/interface.js';
import type { EmailService } from './email.js';
import type { PushService } from './notifications/push.js';
import type { createWebhookDispatcher } from './webhook-dispatcher.js';
import { evaluateConstraints, applyAfterRun } from './schedule/constraints.js';
import { emitChange } from './event-bus.js';
import { logger } from '../utils/logger.js';
import { SlotPool } from './process/slot-pool.js';
import { runExtensionJob } from './schedule/extension-job.js';
import { jobWaits } from './schedule/extension-job-off.js';
import { runWorkflowJob, runEcoCapabilityJob } from './schedule/remote-jobs.js';
import { scheduleStorageFileRefusal } from './schedule/file-access.js';
import { scheduleFireRefusal } from './schedule/fire-refusal.js';
import { runAgentTaskJob, materialiseAgentTask as materialiseAgentTaskRecord, type TaskWake } from './schedule/agent-task.js';
import { emitResourceUpdated } from './resource-events.js';
import { scheduledFireAt, claimFire, claimFailedMessage, claimFailedReason, fireRow, lostItsOneRun, CLAIM_RETRY_MS } from './schedule/fire-claim.js';
import { armableCron } from './schedule-record/cron-check.js';
import { takeHeldLease } from './process-lease.js';
import { withRunLimit, runLimitFor, type RUN_LIMIT_MS } from './schedule/run-limit.js';
import { onFailedRun, noteSuccess, tellScheduleOwner, isOneShot, oneShotFailedReason, oneShotSkippedReason, skippedLine } from './schedule/failures.js';
import { missedFire, missedMessage, missedReason, type MissedFire } from './schedule/catch-up.js';
import { watchAccount } from './ai/account-watch.js';
import { accountsNow, AccountGoneError, type AccountsNow } from './account/late-write.js';

declare module './node/context.js' {
  interface NodeContext { readonly scheduler: Scheduler | null }
}

type WebhookDispatcher = ReturnType<typeof createWebhookDispatcher>;

// The node's running Scheduler is `nodeContext().scheduler` (services/node/context.ts), set once during
// service init, so a surface made per request (the MCP server) reaches the live cron.

// The result types live in scheduler-types.ts (max-file-lines); re-exported so importers stay as they are.
import type { JobTrigger, KindRun, JobRunResult, JobOutcome } from './schedule/types.js';
export type { JobTrigger, JobRunResult, JobOutcome } from './schedule/types.js';

export class Scheduler {
  private config: AimeatConfig;
  private storage: Storage;
  private cronJobs = new Map<string, Cron>();
  private coreHandlers = new Map<string, () => Promise<void>>();
  private running = false;
  private emailService?: EmailService;
  private webhookDispatcher?: WebhookDispatcher;
  private pushService?: PushService;
  /** Guards against overlapping fires of the same job (one run at a time); the job, for shutdown(). */
  private executing = new Map<string, ScheduledJobRecord>();
  /** Per-kind run limits that replace RUN_LIMIT_MS (setRunOptions; tests shorten them). */
  private runLimits: Partial<Record<keyof typeof RUN_LIMIT_MS, number>> = {};
  /** Catch-up runs wait this long after start(), so they do not add to the boot's own load. */
  private catchUpDelayMs = 60_000;
  private catchUpTimer?: NodeJS.Timeout;
  /** How often a process that waits for the start-up run asks again (claimActivate; tests shorten it). */
  private activateRetryMs = 2_000;
  /** The wait between two attempts of a fire's claim that threw (schedule/fire-claim.ts; tests shorten it). */
  private claimRetryMs = CLAIM_RETRY_MS;
  private activateWait?: NodeJS.Timeout;
  private activateWaitLogged = false;
  /** Core jobs whose handler is not registered, already logged once in this process. */
  private missingHandlerLogged = new Set<string>();
  /** Failures in a row per job since its last success, as this process saw them (scheduler-failures.ts). */
  private failureStreaks = new Map<string, number>();

  // Boot-memory trace 2026-08-17: a cron tick launched 13 jobs in the same second, several of
  // them extension jobs that each open a QuickJS WASM sandbox (external memory spiked to
  // ~570 MB), and the concurrent peak becomes the process's permanent RSS floor via the native
  // allocator. Extension jobs take one of two slots and queue behind them; core jobs are cheap
  // reads and stay unthrottled. The line takes turns between accounts (executeMarked).
  //
  // The semaphore itself now lives in services/process/slot-pool.ts, unchanged in what it does. It moved
  // because AI jobs need the same primitive with a different ordering, and a private field inside
  // this class could neither be shared nor unit-tested.
  private static readonly EXT_JOB_SLOTS = 2;
  private readonly extJobPool = new SlotPool(Scheduler.EXT_JOB_SLOTS);

  constructor(config: AimeatConfig, storage: Storage, emailService?: EmailService) {
    this.config = config;
    this.storage = storage;
    this.emailService = emailService;
  }

  /** Inject the webhook dispatcher used to wake agents for `agent_task` fires. */
  setWebhookDispatcher(dispatcher: WebhookDispatcher): void {
    this.webhookDispatcher = dispatcher;
  }

  /** Inject the push service used to notify the owner on failed/auto-paused schedules. */
  setPushService(pushService: PushService): void {
    this.pushService = pushService;
  }

  /** Expose the notify services (push + email) for core handlers that send owner alerts. */
  getNotifyServices(): { push?: PushService; email?: EmailService } {
    return { push: this.pushService, email: this.emailService };
  }

  /** Replace the per-kind run limits, the catch-up delay or a retry wait (tests; defaults otherwise). */
  setRunOptions(opts: { runLimits?: Partial<Record<keyof typeof RUN_LIMIT_MS, number>>; catchUpDelayMs?: number; activateRetryMs?: number; claimRetryMs?: number }): void {
    if (opts.activateRetryMs !== undefined) this.activateRetryMs = opts.activateRetryMs;
    if (opts.claimRetryMs !== undefined) this.claimRetryMs = opts.claimRetryMs;
    if (opts.runLimits) this.runLimits = { ...opts.runLimits };
    if (opts.catchUpDelayMs !== undefined) this.catchUpDelayMs = opts.catchUpDelayMs;
  }

  /**
   * Register a core handler function that can be referenced by scheduled jobs.
   * Must be called before start().
   */
  registerCoreHandler(id: string, fn: () => Promise<void>): void {
    this.coreHandlers.set(id, fn);
  }

  /** Register the executor of a schedule kind whose code imports what imports this file (ai, refinery). */
  registerKindExecutor(kind: ScheduledJobRecord['type'], fn: (job: ScheduledJobRecord, run: KindRun) => Promise<JobRunResult>): void {
    this.kindExecutors.set(kind, fn);
  }
  private kindExecutors = new Map<string, (job: ScheduledJobRecord, run: KindRun) => Promise<JobRunResult>>();

  /**
   * Load all enabled jobs from storage and start scheduling them.
   * Also runs @activate jobs for all active extensions.
   */
  async start(): Promise<void> {
    if (this.running) return;
    this.running = true;

    const jobs = await this.storage.listScheduledJobs({ enabled: true });
    const activateJobs: ScheduledJobRecord[] = [];
    const missed: Array<{ id: string; plan: MissedFire }> = [];
    const now = new Date();

    for (const job of jobs) {
      if (job.cron === '@activate') {
        activateJobs.push(job);
        continue;
      }
      // One stored row never stops the rows after it: before 2026-12-23 a row with a time zone the
      // clock does not know ended this loop, and no schedule after it ran on the node.
      try {
        // Read the stored next fire before scheduleJob writes the new one (scheduler-catch-up.ts).
        const plan = missedFire(job, now);
        if (plan) missed.push({ id: job.id, plan });
        this.scheduleJob(job);
      } catch (err) {
        logger.error(`Scheduler could not start job: ${job.id}; the other jobs go on`, { cron: job.cron, timezone: job.timezone, error: String(err) });
      }
    }

    logger.info(`Scheduler started with ${jobs.length} enabled jobs (${activateJobs.length} @activate, ${missed.length} with a missed fire)`);

    // Run @activate jobs sequentially after scheduler is running, in the process that holds the
    // start-up lease (claimActivate).
    void this.claimActivate(activateJobs.length);

    if (missed.length > 0) {
      this.catchUpTimer = setTimeout(() => {
        this.catchUpTimer = undefined;
        this.handleMissedFires(missed).catch(err => logger.error('Scheduler catch-up failed', { error: String(err) }));
      }, this.catchUpDelayMs);
      this.catchUpTimer.unref?.();
    }
  }

  /**
   * Stop all scheduled jobs.
   */
  stop(): void {
    if (this.catchUpTimer) { clearTimeout(this.catchUpTimer); this.catchUpTimer = undefined; }
    if (this.activateWait) { clearTimeout(this.activateWait); this.activateWait = undefined; }
    for (const [id, cron] of this.cronJobs) {
      cron.stop();
      logger.info(`Scheduler stopped job: ${id}`);
    }
    this.cronJobs.clear();
    this.running = false;
    logger.info('Scheduler stopped');
  }

  /**
   * Stop the crons and wait up to `graceMs` for the runs in progress (the node is shutting down).
   * A run still going when the wait ends gets an error row in its run log, so the cut-off run is on
   * record; the job row keeps its stored next fire, which the next start reads (scheduler-catch-up.ts).
   * Returns the ids of the runs that did not finish.
   */
  async shutdown(graceMs = 4000): Promise<string[]> {
    this.stop();
    const until = Date.now() + graceMs;
    while (this.executing.size > 0 && Date.now() < until) await new Promise(r => setTimeout(r, 50));
    const unfinished = [...this.executing.values()];
    for (const job of unfinished) {
      const errorMessage = 'The node shut down while this run was in progress, so it did not finish.';
      await this.writeLog(job, 'cron', 'error', { errorMessage, durationMs: 0, reads: [], writes: [] });
      // Its fire is claimed, so the next start does not see it as missed: turned off now, as a failed run is.
      if (isOneShot(job)) await this.autoDisable(job, oneShotFailedReason(errorMessage), 'failed');
    }
    if (unfinished.length) logger.warn(`Scheduler shutdown: ${unfinished.length} run(s) did not finish`, { jobs: unfinished.map(j => j.id) });
    return unfinished.map(j => j.id);
  }

  /** The fires missed while the node was down: run once or record, each claimed first. */
  private async handleMissedFires(missed: Array<{ id: string; plan: MissedFire }>): Promise<void> {
    for (const { id, plan } of missed) {
      if (!this.running) return;
      // The job as it is now: the owner may have paused or deleted it since start().
      let job: ScheduledJobRecord | null;
      try { job = await this.storage.getScheduledJob(id); } catch (err) {
        logger.warn(`Scheduler catch-up: could not read ${id}; its missed fire is left`, { error: String(err) });
        continue;
      }
      if (!job?.enabled) continue;
      if (!await this.claimOrSkip(job, plan.fireAt)) continue;
      if (plan.action === 'run') {
        logger.info(`Scheduler catch-up: running ${job.id} once for the fire at ${plan.fireAt}`);
        await this.executeJob(job, 'cron').catch(err => logger.error(`Scheduler catch-up run failed: ${job.id}`, { error: String(err) }));
      } else {
        await this.skipFire(job, missedMessage(plan.fireAt), missedReason(plan.fireAt));
      }
    }
  }

  /**
   * Add a new job and start scheduling it if enabled.
   * @activate jobs are stored but not scheduled via cron (they run on demand).
   */
  addJob(record: ScheduledJobRecord): void {
    if (record.enabled && record.cron !== '@activate') {
      this.scheduleJob(record);
    }
  }

  /**
   * Remove a job from the scheduler (does not delete from storage).
   */
  removeJob(id: string): void {
    const existing = this.cronJobs.get(id);
    if (existing) {
      existing.stop();
      this.cronJobs.delete(id);
      logger.info(`Scheduler removed job: ${id}`);
    }
  }

  /**
   * Manually trigger a job immediately, regardless of its cron schedule.
   * Returns the outcome so the caller can tell the owner whether a task was
   * created (and, if not, why).
   */
  async triggerNow(id: string): Promise<JobOutcome> {
    const job = await this.storage.getScheduledJob(id);
    if (!job) throw new Error(`Job "${id}" not found`);
    return this.executeJob(job, 'manual');
  }

  /**
   * Run all @activate jobs for a specific extension (called after activation).
   * Jobs are executed sequentially in storage order.
   */
  async runActivateJobs(extensionName: string): Promise<void> {
    const jobs = await this.storage.listScheduledJobs({ extensionName, enabled: true });
    const activateJobs = jobs.filter(j => j.cron === '@activate');
    if (activateJobs.length === 0) return;

    logger.info(`Running ${activateJobs.length} @activate jobs for extension: ${extensionName}`);
    await this.runActivateJobsList(activateJobs);
  }

  /**
   * Update a job's schedule. Reschedules if enabled, removes if disabled.
   */
  async reschedule(id: string): Promise<void> {
    this.removeJob(id);
    const job = await this.storage.getScheduledJob(id);
    if (job && job.enabled && job.cron !== '@activate') {
      this.scheduleJob(job);
    }
  }

  // ── Private ────────────────────────────────────────────────────

  /**
   * The start-up @activate run, in the process that holds the lease `scheduler.activate`. Once per
   * start of the node: one process always holds it at its start (process-lease.ts), and the lease is
   * taken whether or not there are any jobs, so a process that starts later beside it knows the node
   * is up. A process that starts while another live process holds it does not run them then; it
   * waits, and takes the lease and runs them when that process stops (its stop runs its process lease
   * out) or dies (its lease runs out). That is a deploy with an overlap: the new version starts
   * beside the old one, and the old one stops a little later. Without the wait the new version never
   * ran its @activate jobs. The jobs are read again when the lease is taken, so the run is of the
   * jobs enabled then.
   */
  private async claimActivate(waitingJobs: number, waited = false): Promise<void> {
    try {
      if (!this.running) return;
      // The first claim at start goes ahead on a failed read, as it always has (process-lease.ts). A
      // claim made while waiting does not: another process held the lease a moment ago, so a failed
      // read counts it as still alive, and the next round asks again.
      if (!await takeHeldLease(this.storage, this.config, 'scheduler.activate', waited ? { onError: 'refuse' } : {})) {
        if (!this.activateWaitLogged && waitingJobs > 0) {
          this.activateWaitLogged = true;
          logger.info(`Scheduler: another node process holds the start-up run; this process runs the ${waitingJobs} @activate job(s) when that process stops`);
        }
        this.activateWait = setTimeout(() => { this.activateWait = undefined; void this.claimActivate(waitingJobs, true); }, this.activateRetryMs);
        this.activateWait.unref?.();
        return;
      }
      const jobs = (await this.storage.listScheduledJobs({ enabled: true })).filter(j => j.cron === '@activate');
      if (jobs.length === 0 || !this.running) return;
      if (this.activateWaitLogged) logger.info(`Scheduler: the start-up run is this process's now; running ${jobs.length} @activate job(s)`);
      await this.runActivateJobsList(jobs);
    } catch (err) {
      logger.error('Scheduler @activate jobs failed', { error: String(err) });
    }
  }

  private async runActivateJobsList(jobs: ScheduledJobRecord[]): Promise<void> {
    for (const job of jobs) {
      try {
        await this.executeJob(job, 'activate');
      } catch (err) {
        // Log but don't abort remaining @activate jobs
        logger.error(`@activate job failed: ${job.id}`, { error: String(err) });
      }
    }
  }

  private scheduleJob(job: ScheduledJobRecord): void {
    // Stop any existing cron for this job
    const existing = this.cronJobs.get(job.id);
    if (existing) { existing.stop(); this.cronJobs.delete(job.id); }

    const name = `${job.id}@${this.config.nodeId}`;
    const nameHeld = scheduledJobs.some(c => c.name === name);
    try {
      // The search for the next run is bounded (schedule-record/cron-check.ts).
      const pattern = armableCron(job.cron);
      if (pattern === null) {
        logger.warn(`Scheduler did not arm job: ${job.id}; none of the years its cron names is near`, { cron: job.cron });
        return;
      }
      // Pass IANA timezone through to croner so "every morning" stays correct
      // across DST. Omitted when unset → server-local interpretation (unchanged).
      // The croner name is the job id and this node's id. croner keeps one list of names for the
      // whole process and refuses a name it already holds, and every node seeds its core jobs under
      // the same ids, so in a process that serves more than one node each node schedules its own
      // copy. cronJobs is keyed by the job id, and stop, removeJob, reschedule and the next-run read
      // use that key. A production process serves one node: the name gains a suffix, nothing else.
      const cronOpts: { name: string; timezone?: string } = { name };
      if (job.timezone) cronOpts.timezone = job.timezone;
      // Each fire is claimed in the database first, so a second node process on the same database
      // does not run it again (scheduler-fire-claim.ts), and runs the row as it is stored now (fireRow).
      const { id } = job;
      const core = job.type === 'core' ? job : null;
      const cron = new Cron(pattern, cronOpts, async (self: Cron) => {
        // No pattern time at or before this second: nothing to claim, the fire runs as it always has.
        const fireAt = scheduledFireAt(self);
        if (fireAt && !await this.claimOrSkip(job, fireAt)) return;
        const row = await fireRow(this.storage, id, core, (message, why) => this.skipFire(job, message, why));
        if (row) await this.executeJob(row, 'cron').catch(err => logger.error(`Scheduler could not run job: ${id}`, { error: String(err) }));
      });

      this.cronJobs.set(job.id, cron);

      // Update nextRunAt
      const next = cron.nextRun();
      if (next) {
        this.storage.updateScheduledJob(job.id, {
          nextRunAt: next.toISOString(),
          updatedAt: new Date().toISOString(),
        }).catch(err => logger.error('Failed to update nextRunAt', { jobId: job.id, error: (err as Error).message }));
      }

      logger.info(`Scheduler scheduled job: ${job.id} (${job.cron})`);
    } catch (err) {
      logger.error(`Scheduler failed to parse cron for job: ${job.id}`, {
        cron: job.cron,
        error: (err as Error).message,
      });
      // croner takes the name before it reads the time, so a job that failed here kept its name and a
      // corrected cron or time zone could not be armed before a restart. A name another holder had stays.
      if (!nameHeld) scheduledJobs.find(c => c.name === name)?.stop();
    }
  }

  /**
   * Claim a fire (a cron fire or the catch-up of a missed one) for this process: true when it runs
   * here. A claim another process won answers false. A claim that failed every attempt answers false
   * too and logs the fire as skipped, and the next fire comes at its time (schedule/fire-claim.ts;
   * the owner's decision of 2026-12-26). `job` names the row in the run log.
   */
  private async claimOrSkip(job: ScheduledJobRecord, fireAt: string): Promise<boolean> {
    const claim = await claimFire(this.storage, job.id, fireAt, this.claimRetryMs);
    if (claim === 'failed') await this.skipFire(job, claimFailedMessage(fireAt), claimFailedReason(fireAt));
    return claim === 'claimed';
  }

  /**
   * Log a fire that did not run. A schedule set to run once has then lost its one run, and the cron's
   * next fire can be a year away: it is turned off and its owner is told `why` (schedule/failures.ts).
   */
  private async skipFire(job: ScheduledJobRecord, message: string, why: string): Promise<void> {
    await this.writeLog(job, 'cron', 'skipped', { errorMessage: skippedLine(job, message), durationMs: 0, reads: [], writes: [] });
    if (await lostItsOneRun(this.storage, job)) await this.autoDisable(job, oneShotSkippedReason(why));
  }

  /** Frees the job for its next run, when `job` is the run that holds it. */
  private free(job: ScheduledJobRecord): void {
    if (this.executing.get(job.id) === job) this.executing.delete(job.id);
  }

  private async executeJob(job: ScheduledJobRecord, trigger: JobTrigger): Promise<JobOutcome> {
    // ── A core job whose handler this node did not register (its feature is off, e.g. consent) ──
    // It is not a failure: nothing broke, the feature is turned off. One log line per process, no
    // run-log row, no fault report, so it cannot bury a real failure in the same list. A manual
    // "Run now" is told why.
    if (job.type === 'core' && job.coreHandler && !this.coreHandlers.has(job.coreHandler)) {
      if (!this.missingHandlerLogged.has(job.id)) {
        this.missingHandlerLogged.add(job.id);
        logger.info(`Scheduler: core job ${job.id} is skipped, its handler "${job.coreHandler}" is not active on this node (the feature it serves is turned off)`);
      }
      return { code: 'error', detail: `The handler of this job is not active on this node, because the feature it serves is turned off. Turn the feature on, or disable the job.` };
    }

    // ── The account is deactivated or read only, or the operator turned extensions off: skip, keep the
    //    job (schedule/extension-job-off.ts) ──
    const waits = await jobWaits(this.storage, this.config, job);
    if (waits) {
      const paused = waits.says;
      logger.info(`Scheduler skipped ${job.id}: ${paused}`);
      await this.writeLog(job, trigger, 'skipped', { errorMessage: paused, durationMs: 0, reads: [], writes: [] });
      // Its one time has passed, and the cron's next fire can be a year away (schedule/failures.ts).
      if (trigger === 'cron' && isOneShot(job)) await this.autoDisable(job, oneShotSkippedReason(waits.once));
      return { code: 'stopped', detail: paused };
    }

    // ── Overlap guard: never run two fires of the same job concurrently ──
    if (this.executing.has(job.id)) {
      logger.warn(`Scheduler skipped overlapping fire: ${job.id}`);
      await this.writeLog(job, trigger, 'skipped', { errorMessage: 'previous run still in progress', durationMs: 0, reads: [], writes: [] });
      return { code: 'busy', detail: 'A previous run is still in progress.' };
    }
    // Marked before anything is waited for: a job that waited for an extension slot was not marked, so
    // every fire of it joined the line again (security review portion 40, F-9f564fd609).
    this.executing.set(job.id, job);
    let run = job;
    try {
      // Read again now that no other run of the job can start: the run that ended a moment ago may have
      // counted the last one max_runs allows. A core job has no such limit and keeps its row.
      if (job.type !== 'core') {
        const row = await this.storage.getScheduledJob(job.id);
        if (!row || (trigger === 'cron' && !row.enabled)) return { code: 'stopped', detail: 'The schedule was deleted or turned off before this run started.' };
        run = row;
        this.executing.set(job.id, run);
      }
      return await this.executeMarked(run, trigger);
    } finally {
      this.free(run);
    }
  }

  /** One run of a job that executeJob has marked as running; the mark goes when its row is written. */
  private async executeMarked(job: ScheduledJobRecord, trigger: JobTrigger): Promise<JobOutcome> {
    // ── Pre-fire budget/run guards (opt-in; only when constraints are attached) ──
    if (job.constraints?.length) {
      try {
        const agent = job.agentGaii ? await this.storage.getAgent(job.agentGaii) : null;
        const verdict = await evaluateConstraints(job, { storage: this.storage, config: this.config, ownerGaii: job.ownerScope, agent });
        if (!verdict.allow) {
          logger.info(`Scheduler skipped ${job.id}: ${verdict.reason}`);
          await this.writeLog(job, trigger, 'skipped', { errorMessage: verdict.reason, durationMs: 0, reads: [], writes: [] });
          if (verdict.disable) await this.autoDisable(job, verdict.reason ?? 'constraint reached');
          return { code: 'limited', detail: verdict.reason ?? 'a run limit was reached' };
        }
      } catch (err) {
        logger.error(`Scheduler constraint check failed for ${job.id}`, { error: String(err) });
      }
    }

    // The line for an extension slot takes turns between accounts, so one account's many jobs do not
    // hold back another account's one.
    const lane = job.type === 'extension' ? job.ownerScope ?? `ext:${job.extensionName}` : null;
    if (lane !== null) await this.extJobPool.acquire(lane);

    const startTime = Date.now();
    // Boot-memory trace 2026-08-17 round 3: the boot flood survived the cron gate, so every
    // job now reports its own RSS delta — the completion line names the eaters directly.
    const rssBeforeMb = Math.round(process.memoryUsage.rss() / 1048576);
    logger.info(`Scheduler executing job: ${job.id} (${job.displayName || job.name}) [${job.type}/${trigger}]`);

    let result: ExecutionLogEntry['result'] = 'success';
    let errorMessage: string | undefined;
    let run: JobRunResult = { reads: [], writes: [] };
    // A core job is the node's own and has no account.
    const account = job.type !== 'core' && job.ownerScope ? watchAccount(this.storage, job.ownerScope) : null;
    // The account as the run starts, which its run-log row is stored against (writeLog). A store that
    // cannot answer leaves the row to read the account when it is written.
    const accounts = account ? await accountsNow(this.storage, null, [job.ownerScope!])
      .catch(err => { logger.warn('Scheduler could not read the account of a run', { jobId: job.id, error: String(err) }); return null; }) : null;
    const over = new AbortController();

    try {
      // A run that does not settle within its kind's limit ends here as an error and frees the job;
      // whatever the handler returns later is not recorded (scheduler-run-limit.ts).
      run = await withRunLimit(this.dispatchRun(job, { trigger, signal: over.signal }), runLimitFor(job.type, this.runLimits), `scheduled job ${job.id}`);
    } catch (err) {
      result = 'error';
      errorMessage = err instanceof Error ? err.message : String(err);
    } finally {
      over.abort();
      if (lane !== null) this.extJobPool.release(lane);
    }

    const durationMs = Date.now() - startTime;

    // ── The account was erased while the job ran: its schedules are deleted, and a run-log row, a
    //    notice or a pause would be written under a name somebody else can register ──
    if (await account?.gone()) {
      this.removeJob(job.id);
      this.failureStreaks.delete(job.id);
      logger.info(`Scheduler: the account of job ${job.id} was removed while it ran; nothing is recorded for the run`);
      return { code: 'stopped', detail: 'The account of this schedule was removed while it ran.' };
    }

    // ── Executor declined to act (e.g. an occurrence is still running) ──
    // Treat like the constraint skip: record it in the run log but leave the
    // schedule's last-run state and runCount untouched (nothing actually ran).
    if (run.skipped) {
      logger.info(`Scheduler job skipped: ${job.id} [${trigger}] — ${run.skipReason ?? 'no-op'}`);
      await this.writeLog(job, trigger, 'skipped', { errorMessage: run.skipReason, durationMs, reads: run.reads, writes: run.writes, accounts });
      return { code: run.skipCode ?? 'busy', detail: run.skipReason };
    }

    const cron = this.cronJobs.get(job.id);
    const nextRun = cron?.nextRun();

    // On success, advance runCount + apply post-run constraint state.
    let newRunCount = job.runCount ?? 0;
    let updatedConstraints: ScheduleConstraint[] | undefined;
    if (result === 'success') {
      // One increment in the database, and the run limit below is decided on the count it answers: a
      // count read before the run and written back lost the run of another process that ran the job
      // at the same moment (security review portion 61a, coherence C4). A job with no row keeps its
      // count in this process.
      const counted = await this.storage.incrementScheduledRunCount(job.id)
        .catch(err => { logger.warn('Scheduler could not count a run', { jobId: job.id, error: String(err) }); return null; });
      newRunCount = counted ?? (job.runCount ?? 0) + 1;
      noteSuccess(this.failureStreaks, job.id);
      job.runCount = newRunCount;
      try {
        const agent = job.agentGaii ? await this.storage.getAgent(job.agentGaii) : null;
        updatedConstraints = await applyAfterRun(job, { storage: this.storage, config: this.config, ownerGaii: job.ownerScope, agent });
      } catch (err) { logger.warn('error: non-fatal', { error: String(err) }); }
    }

    // null, not undefined, for a field this run clears (no error, no next fire): the PostgreSQL
    // provider skips an undefined field and kept the old error beside a success, as autoDisable says.
    const cleared = null as unknown as undefined;
    await this.storage.updateScheduledJob(job.id, {
      lastRunAt: new Date().toISOString(),
      lastRunResult: result === 'error' ? 'error' : 'success',
      lastRunError: errorMessage ?? cleared,
      lastRunDurationMs: durationMs,
      nextRunAt: nextRun ? nextRun.toISOString() : cleared,
      ...(updatedConstraints ? { constraints: updatedConstraints } : {}),
      updatedAt: new Date().toISOString(),
    }).catch(err => { logger.warn('error: dont let update failure mask original error', { error: String(err) }); });
    // The run count is stored, so the next run reads it.
    this.free(job);

    // Core jobs run every 1-5 minutes; a successful (usually no-op) tick carries no
    // information and would dominate the execution log. Skip success rows for core jobs —
    // errors are still logged, and the per-job last-run status is persisted on the
    // ScheduledJob record above. User schedules keep full per-run logging.
    if (!(result === 'success' && job.type === 'core')) {
      await this.writeLog(job, trigger, result, {
        errorMessage, durationMs, reads: run.reads, writes: run.writes, taskId: run.taskId, accounts,
      });
    }

    if (result === 'error') {
      logger.error(`Scheduler job failed: ${job.id} (${job.displayName || job.name})`, { error: errorMessage, durationMs, trigger });
      // A one-shot that failed is turned off now, with one bell entry that carries the error: a
      // failed run does not count toward max_runs, so it would otherwise stay on with its next run
      // a year out (scheduler-failures.ts, isOneShot).
      if (isOneShot(job)) {
        await this.autoDisable(job, oneShotFailedReason(errorMessage ?? 'Unknown error'), 'failed');
        return { code: 'error', detail: errorMessage };
      }
      // The operator for a core job, the owner for a user schedule, and a pause after a run of
      // failures (scheduler-failures.ts).
      const { pauseReason } = await onFailedRun({ storage: this.storage, config: this.config }, job, errorMessage ?? 'Unknown error', this.failureStreaks);
      if (pauseReason) await this.autoDisable(job, pauseReason);
      return { code: 'error', detail: errorMessage };
    }

    const rssAfterMb = Math.round(process.memoryUsage.rss() / 1048576);
    logger.info(`Scheduler job completed: ${job.id} (${job.displayName || job.name}, ${durationMs}ms) [${trigger}]`, {
      memoryReads: run.reads.length,
      memoryWrites: run.writes.length,
      rssMb: rssAfterMb,
      rssDeltaMb: rssAfterMb - rssBeforeMb,
    });
    // Stop the cron proactively when a max_runs cap is now reached.
    await this.maybeAutoDisableMaxRuns(job, newRunCount);

    // agent_task that materialised a task → 'created'; otherwise a non-task job ran.
    if (run.taskId) return { code: 'created', taskId: run.taskId };
    return { code: 'ran' };
  }

  /**
   * Write one ExecutionLogEntry (best-effort). A schedule of an account writes it only while that
   * account stands, as it was read when the run started (`accounts`) or now: the erasure deletes the
   * schedule and its run log, and a run that ended meanwhile wrote its row after it (security review
   * portion 61a, coherence Q2).
   */
  private async writeLog(
    job: ScheduledJobRecord, trigger: JobTrigger, result: ExecutionLogEntry['result'],
    opts: { errorMessage?: string; durationMs: number; reads: string[]; writes: string[]; taskId?: string; accounts?: AccountsNow | null },
  ): Promise<void> {
    const entry: ExecutionLogEntry = {
      id: randomUUID(),
      jobId: job.id,
      jobName: job.name,
      // The erasure of the account finds the row by this when the schedule was deleted before it.
      ownerScope: job.type === 'core' ? undefined : job.ownerScope ?? job.createdBy,
      type: job.type,
      extensionName: job.extensionName,
      actionId: job.actionId,
      trigger,
      result,
      errorMessage: opts.errorMessage,
      durationMs: opts.durationMs,
      memoryReads: opts.reads,
      memoryWrites: opts.writes,
      taskId: opts.taskId,
      createdAt: new Date().toISOString(),
    };
    try {
      const accounts = job.type === 'core' || !job.ownerScope ? null : opts.accounts ?? await accountsNow(this.storage, null, [job.ownerScope]);
      await (accounts ? accounts.write(() => this.storage.createExecutionLog(entry)) : this.storage.createExecutionLog(entry));
    } catch (err) {
      if (err instanceof AccountGoneError) logger.info(`Scheduler: the account of job ${job.id} was removed; the run is not logged`);
      else logger.error('Failed to write execution log', { jobId: job.id, error: String(err) });
    }
  }

  /**
   * Disable a schedule (stop the cron, persist enabled:false, clear nextRunAt) and notify the owner.
   * A schedule that is off has no next run: the stored value was croner's next fire, which every
   * list (Schedules page, aimeat_schedule_list, apps) showed as a run that would not happen. Turning
   * it on again schedules it, which writes a fresh nextRunAt.
   */
  private async autoDisable(job: ScheduledJobRecord, reason: string, notice: 'failed' | 'paused' = 'paused'): Promise<void> {
    this.removeJob(job.id);
    job.enabled = false;
    job.nextRunAt = undefined;
    // null, not undefined: the PostgreSQL provider skips an undefined field, and both providers
    // write null for a null one.
    const cleared = { nextRunAt: null as unknown as string | undefined };
    await this.storage.updateScheduledJob(job.id, { enabled: false, ...cleared, updatedAt: new Date().toISOString() }).catch(err => { logger.warn('error: continuing after a suppressed failure', { error: String(err) }); });
    emitChange('scheduler');
    await tellScheduleOwner(this.storage, job, notice, reason)
      .catch(err => { logger.warn('scheduler: the pause notification is best-effort', { error: String(err) }); });
    logger.info(`Scheduler auto-disabled job ${job.id}: ${reason}`);
  }

  /** After a successful run, disable the schedule if a max_runs cap is now reached. */
  private async maybeAutoDisableMaxRuns(job: ScheduledJobRecord, runCount: number): Promise<void> {
    for (const c of job.constraints ?? []) {
      if (!c.enabled || c.type !== 'max_runs') continue;
      const limit = typeof c.params?.limit === 'number' ? c.params.limit : undefined;
      if (limit !== undefined && limit > 0 && runCount >= limit) {
        await this.autoDisable(job, `max_runs reached (${runCount}/${limit})`);
        return;
      }
    }
  }

  /**
   * `agent_task` kind: materialise an AgentTaskRecord into the target agent's
   * queue and wake it via the existing webhook/MCP/SSE fan-out. The schedule is
   * the parent (parentTaskId); offline agents pick it up on reconnect. Body in scheduler-agent-task.ts.
   */
  private async executeAgentTaskJob(job: ScheduledJobRecord, trigger: JobTrigger): Promise<JobRunResult> {
    return runAgentTaskJob(this.storage, this.taskWake(), job, trigger);
  }

  /**
   * Materialise a one-off AgentTaskRecord into an agent's queue and wake it via the same
   * webhook/MCP/SSE fan-out a scheduled `agent_task` uses (feature B4, the ecosystem-app automation
   * recipe). No overlap guard: each call produces a fresh occurrence. Body in scheduler-agent-task.ts.
   */
  async materialiseAgentTask(args: Parameters<typeof materialiseAgentTaskRecord>[2]): Promise<string> {
    return materialiseAgentTaskRecord(this.storage, this.taskWake(), args);
  }

  /** The wake channels of a created task (scheduler-agent-task.ts). */
  private taskWake(): TaskWake {
    return { webhookDispatcher: this.webhookDispatcher, emitResourceUpdated, config: this.config };
  }

  /**
   * `workflow` kind: fire one Agent Workflow run. The schedule is just the trigger; the deterministic
   * engine owns the run loop (dispatch + two-sided signal checks + advance). `input.workflowId`
   * names the workflow; `ownerScope` is the owner GHII it belongs to.
   */
  private async executeWorkflowJob(job: ScheduledJobRecord): Promise<JobRunResult> {
    return runWorkflowJob(job);
  }

  /**
   * `eco-capability` kind: invoke a connected ecosystem app's (GEAI) capability over the
   * connect-tunnel on each fire. `input` is `{ app, capability_id, input? }`; `ownerScope` is the
   * owner GHII whose binding to drive. The invoke frame names whoever made the schedule, asked at
   * the fire (services/schedule/actor.ts), and the ecosystem enforces its OWN ACL on top. When the
   * GEAI is offline at fire time the run is SKIPPED (not an error) so it does not hot-loop — the
   * next scheduled fire retries.
   */
  private async executeEcoCapabilityJob(job: ScheduledJobRecord): Promise<JobRunResult> {
    return runEcoCapabilityJob(this.storage, this.config, job);
  }

  /**
   * `connections-publish` kind: post to one of the owner's own connected accounts.
   *
   * The clock, the one-shot (max_runs), the DST-correct IANA timezone and the run log all come from
   * THIS scheduler — the kind adds only "what to publish". The publish itself takes the same
   * idempotency-gated path a person pressing send takes, so a schedule racing an impatient human
   * produces one post rather than two.
   */
  private async executeConnectionsPublishJob(job: ScheduledJobRecord): Promise<JobRunResult> {
    // The maker is asked at every fire, as the extension and agent_task kinds ask it: a maker that is
    // gone, or one that no longer holds connections:use, does not post. The file check below asks
    // nothing when the post names no file (secaudit2026oct22,
    // scheduler:connections-publish-fires-without-maker-check).
    const makerRefusal = await scheduleFireRefusal(this.storage, job, { nodeId: this.config.nodeId, baseUrl: this.config.baseUrl });
    if (makerRefusal) throw new Error(makerRefusal);
    // A schedule a non-owner made may publish only a file its maker can read. The create and edit
    // doors refuse one it cannot, and this asks again at the fire because a file's visibility can be
    // narrowed after the schedule was saved (services/schedule/file-access.ts; secaudit 2026-10).
    const refusal = await scheduleStorageFileRefusal(this.storage, this.config, job);
    if (refusal) throw new Error(refusal);
    const { runConnectionsPublishJob } = await import('./connections/scheduled-publish-job.js');
    return runConnectionsPublishJob(this.storage, this.config, job);
  }

  /** Run the job's kind. Throws when the kind has no executor. */
  private async dispatchRun(job: ScheduledJobRecord, run: KindRun): Promise<JobRunResult> {
    if (job.type === 'core') {
      await this.executeCoreJob(job);
      return { reads: [], writes: [] };
    }
    if (job.type === 'extension') return this.executeExtensionJob(job);
    // 'ai' is a registered kind (services/schedule/ai-job.ts), not a branch here: it writes its
    // answer through the shared memory write service, which reaches this file, so the executor is
    // handed in at boot the way the refinery's is.
    if (job.type === 'agent_task') return this.executeAgentTaskJob(job, run.trigger);
    if (job.type === 'workflow') return this.executeWorkflowJob(job);
    if (job.type === 'eco-capability') return this.executeEcoCapabilityJob(job);
    if (job.type === 'connections-publish') return this.executeConnectionsPublishJob(job);
    const kindExecutor = this.kindExecutors.get(job.type);
    if (kindExecutor) return kindExecutor(job, run);
    // A kind with no branch used to fall through here and be recorded as a SUCCESSFUL run that
    // did nothing — a scheduled post that never leaves and a green run log saying it did. Caught
    // by the LÄHETIN e2e when a new kind's dispatch was missed; failing loudly is the only way
    // the next added kind cannot repeat it.
    throw new Error(`scheduler has no executor for job type "${job.type}"`);
  }

  private async executeCoreJob(job: ScheduledJobRecord): Promise<void> {
    if (!job.coreHandler) {
      throw new Error(`Core job "${job.id}" has no coreHandler defined`);
    }

    const handler = this.coreHandlers.get(job.coreHandler);
    if (!handler) {
      throw new Error(`Core handler "${job.coreHandler}" not registered`);
    }

    await handler();
  }

  private async executeExtensionJob(job: ScheduledJobRecord): Promise<{ reads: string[]; writes: string[] }> {
    return runExtensionJob(this.storage, this.config, this.emailService, job);
  }
}
