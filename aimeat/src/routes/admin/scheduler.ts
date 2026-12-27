/**
 * @file src/routes/admin/scheduler.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator-only routes for managing the scheduled-job engine — list/inspect jobs, manually
 *   trigger a run, enable/disable or change a job's cron, delete jobs, and read execution history. All
 *   routes require an authenticated operator and emit a 'scheduler' change event on mutation.
 *
 * @structure
 *   - adminSchedulerRouter(config, storage, scheduler): builds the Express router
 *   - GET jobs / jobs/:id: list and detail
 *   - POST jobs/:id/trigger: run a job now via scheduler.triggerNow
 *   - PATCH/DELETE jobs/:id: update (enable/cron) with reschedule, or remove
 *   - GET execution-log: scheduled-job execution history
 *
 * @version-history
 *   2026-12-26 — A query parameter given twice, or a number that is none, answers 400 with its name
 *     (security review, decision U3-9).
 *   v1.4.0 — 2026-12-24 — PATCH of the cron and DELETE answer 409 WORKFLOW_TIMER for the timer of a workflow, as the
 *     schedule routes do: the workflow's next save undid both. Pause, resume and trigger are as before.
 *   v1.3.0 — 2026-12-23 — PATCH refuses a cron the scheduler cannot read and an `enabled` that is no boolean, and
 *     a pause clears the next run (security review portion 40, C5). DELETE takes the job's held instruction along (C7).
 *   v1.3.0 — 2026-12-23 — PATCH refuses a cron the scheduler cannot read and an `enabled` that is not
 *     a boolean before the write; the job keeps its time (security review portion 45, F-469ef9da83).
 *   v1.2.0 — 2026-10-25 — secaudit2026oct22: trigger, PATCH and DELETE of another person's job write
 *     the operator trail (recordOperatorAction, area 'schedule'); core jobs and the operator's own write none.
 *   v1.1.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.0.0 — 2026-07-13 — Header added; file pre-dates header standard
 */
import { Router, type Request } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ScheduledJobRecord } from '../../storage/types/organisms-federation.js';
import { recordOperatorAction } from '../../services/operator-record/access-audit.js';
import { resolveIdentity, ownerGhiiOf } from '../../utils/gaii.js';
import type { Scheduler } from '../../services/scheduler.js';

import { cronProblem } from '../../services/schedule-record/cron-check.js';
import { forgetSchedule } from '../../services/schedule/forget.js';
import { workflowTimerRefusal } from '../../services/schedule/workflow-timer.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { numberQuery, singleQuery, wholeQuery } from '../../middleware/single-query.js';
import { emitChange } from '../../services/event-bus.js';
import { logger } from '../../utils/logger.js';

export function adminSchedulerRouter(config: AimeatConfig, storage: Storage, scheduler: Scheduler): Router {
  const router = Router();

  /**
   * The operator trail for an act on a person's job: a line on that person's account feed and a usage
   * row for the operator (services/operator-record/access-audit.ts). The person is the job's ownerScope, or
   * for an extension cron the account that installed the extension. A core job, and a job of the
   * operator's own account, write none (secaudit2026oct22, operator-cross-account-writes).
   */
  const jobTrail = async (req: Request, job: ScheduledJobRecord, action: 'trigger' | 'update' | 'delete'): Promise<void> => {
    let ownerOf = job.ownerScope ?? '';
    if (!ownerOf && job.type === 'extension' && job.extensionName) {
      const ext = await storage.getExtension(job.extensionName).catch((err: unknown) => {
        logger.warn('admin-scheduler: extension unread, the operator trail names no account', { jobId: job.id, error: String(err) });
        return null;
      });
      if (ext?.installedBy) ownerOf = `${ext.installedBy}@${config.nodeId}`;
    }
    if (!ownerOf) return;
    const actorGaii = resolveIdentity(req.auth!, config.nodeId);
    await recordOperatorAction(storage, config, {
      operatorGhii: ownerGhiiOf(actorGaii), actorGaii, ownerOf, area: 'schedule', action,
      subject: job.displayName ?? job.id,
    });
  };

  // ── GET /v1/admin/scheduler/jobs — List all scheduled jobs ────────
  router.get('/v1/admin/scheduler/jobs', requireAuth(), requireOperator(storage), singleQuery(config.nodeId, 'type', 'extensionName'), async (req, res) => {
    try {
      const filter: { type?: string; extensionName?: string; enabled?: boolean } = {};
      if (req.query.type) filter.type = req.query.type as string;
      if (req.query.extensionName) filter.extensionName = req.query.extensionName as string;
      if (req.query.enabled !== undefined) filter.enabled = req.query.enabled === 'true';

      const jobs = await storage.listScheduledJobs(filter);
      res.json(success(config.nodeId, { jobs, total: jobs.length }));
    } catch (err) {
      logger.error('Failed to list scheduled jobs', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to list scheduled jobs'));
    }
  });

  // ── GET /v1/admin/scheduler/jobs/:id — Get job detail ────────────
  router.get('/v1/admin/scheduler/jobs/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    try {
      const id = req.params.id as string;
      const job = await storage.getScheduledJob(id);
      if (!job) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Job "${id}" not found`));
        return;
      }
      res.json(success(config.nodeId, { job }));
    } catch (err) {
      logger.error('Failed to get scheduled job', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to get scheduled job'));
    }
  });

  // ── POST /v1/admin/scheduler/jobs/:id/trigger — Manual trigger ───
  router.post('/v1/admin/scheduler/jobs/:id/trigger', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    try {
      const job = await storage.getScheduledJob(id);
      if (!job) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Job "${id}" not found`));
        return;
      }

      // Written before the run: the operator acted whether or not the job's own run succeeds.
      await jobTrail(req, job, 'trigger');
      await scheduler.triggerNow(id);
      const updated = await storage.getScheduledJob(id);

      res.json(success(config.nodeId, {
        triggered: true,
        job: updated,
      }));
      emitChange('scheduler');
    } catch (err) {
      logger.error('Failed to trigger scheduled job', { jobId: id, error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'TRIGGER_FAILED', `Job execution failed: ${(err as Error).message}`));
    }
  });

  // ── PATCH /v1/admin/scheduler/jobs/:id — Update job (enable/disable, cron) ──
  router.patch('/v1/admin/scheduler/jobs/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    try {
      const job = await storage.getScheduledJob(id);
      if (!job) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Job "${id}" not found`));
        return;
      }

      const { enabled, cron: cronExpr } = (req.body ?? {}) as { enabled?: unknown; cron?: unknown };
      const updates: Partial<ScheduledJobRecord> = { updatedAt: new Date().toISOString() };

      if (enabled !== undefined) {
        if (typeof enabled !== 'boolean') {
          res.status(400).json(error(config.nodeId, 'VALIDATION_ERROR', 'enabled must be true (the job runs at its time) or false (it is paused). The job was not changed.'));
          return;
        }
        updates.enabled = enabled;
        // A paused job has no next run (services/schedule/write.ts updateScheduleRecord).
        if (!enabled) updates.nextRunAt = null as unknown as string | undefined;
      }
      // The clock's own check, as the schedule endpoints ask it: a time the scheduler cannot read left the job
      // on and never running (security review portion 40, C5). The time the job already has is asked nothing.
      if (cronExpr !== undefined && cronExpr !== job.cron) {
        const why = typeof cronExpr === 'string' ? cronProblem(cronExpr, job.timezone) : 'it is not a text';
        if (why) {
          res.status(400).json(error(config.nodeId, 'INVALID_CRON', `cron is invalid: ${why}. The job keeps its time, ${job.cron}.`));
          return;
        }
        const inWorkflow = await workflowTimerRefusal(storage, job);
        if (inWorkflow) { res.status(inWorkflow.status).json(error(config.nodeId, inWorkflow.code, inWorkflow.message)); return; }
        updates.cron = cronExpr as string;
      }

      const updated = await storage.updateScheduledJob(id, updates);
      await scheduler.reschedule(id);
      await jobTrail(req, job, 'update');

      res.json(success(config.nodeId, { job: updated }));
      emitChange('scheduler');
    } catch (err) {
      logger.error('Failed to update scheduled job', { jobId: id, error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to update scheduled job'));
    }
  });

  // ── DELETE /v1/admin/scheduler/jobs/:id — Remove job ─────────────
  router.delete('/v1/admin/scheduler/jobs/:id', requireAuth(), requireOperator(storage), async (req, res) => {
    const id = req.params.id as string;
    try {
      const job = await storage.getScheduledJob(id);
      if (!job) {
        res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Job "${id}" not found`));
        return;
      }

      const inWorkflow = await workflowTimerRefusal(storage, job);
      if (inWorkflow) { res.status(inWorkflow.status).json(error(config.nodeId, inWorkflow.code, inWorkflow.message)); return; }
      scheduler.removeJob(id);
      await storage.deleteScheduledJob(id);
      await forgetSchedule({ storage, config }, job);
      await jobTrail(req, job, 'delete');

      res.json(success(config.nodeId, { deleted: id }));
      emitChange('scheduler');
    } catch (err) {
      logger.error('Failed to delete scheduled job', { jobId: id, error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to delete scheduled job'));
    }
  });

  // ── GET /v1/admin/scheduler/execution-log — List execution history ──
  router.get('/v1/admin/scheduler/execution-log', requireAuth(), requireOperator(storage), singleQuery(config.nodeId, 'jobId', 'extensionName', 'trigger', 'result'), numberQuery(config.nodeId, 'limit', 'offset'), async (req, res) => {
    try {
      const filter: {
        jobId?: string; extensionName?: string; trigger?: string; result?: string;
        limit?: number; offset?: number;
      } = {};
      if (req.query.jobId) filter.jobId = req.query.jobId as string;
      if (req.query.extensionName) filter.extensionName = req.query.extensionName as string;
      if (req.query.trigger) filter.trigger = req.query.trigger as string;
      if (req.query.result) filter.result = req.query.result as string;
      filter.limit = Math.min(wholeQuery(req.query.limit, 50), 200);
      filter.offset = Math.max(0, wholeQuery(req.query.offset, 0));

      const [entries, total] = await Promise.all([
        storage.listExecutionLogs(filter),
        storage.countExecutionLogs({
          jobId: filter.jobId,
          extensionName: filter.extensionName,
          trigger: filter.trigger,
          result: filter.result,
        }),
      ]);

      res.json(success(config.nodeId, { entries, total, limit: filter.limit, offset: filter.offset }));
    } catch (err) {
      logger.error('Failed to list execution logs', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to list execution logs'));
    }
  });

  // ── DELETE /v1/admin/scheduler/execution-log — Prune old entries ────
  router.delete('/v1/admin/scheduler/execution-log', requireAuth(), requireOperator(storage), numberQuery(config.nodeId, 'olderThanDays'), async (req, res) => {
    try {
      const days = wholeQuery(req.query.olderThanDays, 30);
      const cutoff = new Date(Date.now() - days * 86400000).toISOString();
      const pruned = await storage.pruneExecutionLogs(cutoff);
      res.json(success(config.nodeId, { pruned, cutoffDate: cutoff }));
    } catch (err) {
      logger.error('Failed to prune execution logs', { error: (err as Error).message });
      res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', 'Failed to prune execution logs'));
    }
  });

  return router;
}
