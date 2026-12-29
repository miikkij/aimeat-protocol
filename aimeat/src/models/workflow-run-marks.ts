/**
 * @file src/models/workflow-run-marks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The small records a workflow run keeps about what it has already said: one event line
 *   for a workspace workflow's members, the mark of what the event lines have said, why a step
 *   failed, and the mark of what the run's log has said. Types only.
 * @structure WorkflowRunEvent · WorkflowRunJournalMark · WorkflowStepFailure · WorkflowRunLogMark
 * @usage import type { WorkflowRunLogMark } from './workflow-schemas.js';   // re-exported there
 * @version-history
 *   v1.0.0 -- 2026-12-19 -- Moved out of workflow-schemas.ts unchanged, to keep that file inside the
 *     800-line limit.
 */

/** One line of what happened in a run of a workspace workflow, for its members to read. */
export interface WorkflowRunEvent { at: string; what: string; step?: string; who?: string; note?: string }

/** What a run's event lines have said so far: its status and, per step, the state and the two marks
 *  a line is written for without a state change (a question moved on, why a step waits for its doer). */
export interface WorkflowRunJournalMark {
  status: string;
  steps: Record<string, { state: string; human?: { escalatedAt?: string }; waitingDoer?: { reason?: string } }>;
}

/** Why a step failed: a code a caller can test, a short message with no secrets or prompt text, when, and the attempt. */
export interface WorkflowStepFailure {
  code: string; message: string; at: string; attempt?: number;
  /** A sub-workflow step's failure: the child run it names (an id the message's redaction would cut). */
  childRun?: string;
}

/**
 * What a run's log (services/workflow/internal/run-log.ts) has said so far: the last line's number and hash, the
 * run's status and reruns, and per step what a line is written for when it changes.
 */
export interface WorkflowRunLogMark {
  seq: number; hash: string; status: string; reruns: number;
  steps: Record<string, { state: string; attempt: number; tasks?: string; asked?: string; answered?: string; escalated?: string; waiting?: string; away?: string; branches?: string; children?: string }>;
  /** Each loop's round and status as the log last said them. */
  loops?: Record<string, { round: number; status: string }>;
  /** The cost guards as the log last said them: the 80 % notice given, and how many raises of the cap. */
  cost?: { warned?: boolean; raises?: number };
}
