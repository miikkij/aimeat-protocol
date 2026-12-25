/**
 * @file src/services/workflow/engine-resume.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The boot re-sync of in-flight workflow runs. Moved unchanged out of engine.ts
 *   (WorkflowEngine.resumeInflight) on 2026-10-20 to stay under max-file-lines; the engine method
 *   keeps its doc comment and calls this.
 * @structure ResumeDeps · resumeRuns(deps)
 * @usage await resumeRuns({ storage, nodeId, readActiveRuns, withLock, persist, onTaskTerminal });
 * @version-history
 *   v1.5.0 -- 2026-12-25 -- A task that ended while the node was down also ends a branch that went on after its step was green.
 *   v1.4.0 -- 2026-12-09 -- A run with a sub-workflow step settles a child that ended while the node was down (L5);
 *     a run whose calls ended with the process gives their holds in its tree's spend record back (tree-ledger.ts).
 *   v1.3.0 -- 2026-12-08 -- A fan-out step's ended tasks are each handed to onTaskTerminal, one branch each (L4).
 *   v1.2.0 -- 2026-12-08 -- A run is read through run-store.ts readRun (the run table, or a memory key not
 *     moved yet).
 *   v1.1.0 -- 2026-11-04 -- The open model calls are cleared only when no other node process runs
 *     (ResumeDeps.othersAlive): a starting process cleared the live calls of the other one (codebase
 *     analysis 2026-11-03, item HA 2.6).
 *   v1.0.0 — 2026-10-20 — Moved from engine.ts, unchanged (max-file-lines).
 */
import type { Storage, AgentTaskRecord } from '../../storage/interface.js';
import { isTerminalTaskStatus } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { readRun } from './run-store.js';
import { clearOpenCalls } from './run-cost.js';
import { treeRelease } from './tree-ledger.js';
import { waitsForTasks } from './engine-fanout.js';
import type { WorkflowRun } from '../../models/workflow-schemas.js';

/**
 * What the re-sync needs of the engine: its storage, the active-run index, its run lock, its save and
 * its task-terminal advance. The index reader is handed over rather than imported, as in
 * engine-triggers.ts: lifecycle.ts reaches the scheduler, which reaches the engine.
 */
export interface ResumeDeps {
  storage: Storage;
  nodeId: string;
  readActiveRuns: (storage: Storage, nodeId: string) => Promise<Array<{ ownerGhii: string; workflowId: string; runId: string }>>;
  withLock: (runId: string, fn: () => Promise<void>) => Promise<void>;
  persist: (ownerGhii: string, run: WorkflowRun) => Promise<void>;
  onTaskTerminal: (task: AgentTaskRecord, outcome: 'done' | 'failed' | 'declined') => Promise<void>;
  /** Whether another node process runs beside this one (services/process-lease.ts). Its model calls
   *  are open for real, so their marks stay; the watchdog ends such a step by its answer or its timeout. */
  othersAlive?: () => Promise<boolean>;
  /** A run with sub-workflow steps: settle a child that ended while the node was down, under the run's lock (engine-child.ts). */
  settleChildren?: (ownerGhii: string, workflowId: string, runId: string) => Promise<void>;
}

/** The body of WorkflowEngine.resumeInflight; its doc comment in engine.ts says what it does and why. */
export async function resumeRuns(deps: ResumeDeps): Promise<void> {
  const active = await deps.readActiveRuns(deps.storage, deps.nodeId);
  if (!active.length) return;
  logger.info(`WorkflowEngine: re-syncing ${active.length} in-flight run(s) after restart`);
  const clearCalls = !(await deps.othersAlive?.());
  for (const a of active) {
    try {
      if (clearCalls) await deps.withLock(a.runId, async () => {
        const held = await readRun(deps.storage, a.ownerGhii, a.workflowId, a.runId);
        if (held && clearOpenCalls(held)) await deps.persist(a.ownerGhii, held);
        // Its calls ended with the process, so its holds in its tree's spend record go back too (tree-ledger.ts).
        if (held) await treeRelease(deps.storage, a.ownerGhii, held);
      });
      const run = await readRun(deps.storage, a.ownerGhii, a.workflowId, a.runId);
      if (!run) continue;
      if (run.defSnapshot.steps.some(s => s.action?.kind === 'workflow')) await deps.settleChildren?.(a.ownerGhii, a.workflowId, a.runId);
      for (const [, rs] of Object.entries(run.steps)) {
        if (!waitsForTasks(rs)) continue;
        for (const tid of rs.taskIds ?? []) {
          const task = await deps.storage.getAgentTask(tid);
          if (task && isTerminalTaskStatus(task.status)) {
            await deps.onTaskTerminal(task, task.status as 'done' | 'failed' | 'declined'); // advances the run (re-checks all step tasks)
            // A fan-out step judges each branch by its own tasks, so every ended task is handed on.
            if (!rs.branches) break;
          }
        }
      }
    } catch (err) {
      logger.error('resumeInflight re-sync failed', { runId: a.runId, error: String(err) });
    }
  }
}
