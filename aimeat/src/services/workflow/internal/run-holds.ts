/**
 * @file src/services/workflow/internal/run-holds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one list of what each field of a stored run holds of its owner's records, which the
 *   passes that serve a run read (run-redaction.ts, store.ts withheldFor).
 *
 *   WHY ONE LIST. The passes named the fields they redact and served the rest as stored. A field added
 *   later (`whenObserved`, `human.answer`, a loop's `prints`, a child run's variables) was in none of them,
 *   so it was served to a caller that may not read the records it copied (security review portion 39,
 *   F-b27ee3f947, F-5fe89d8597). Each table names every field of its type, so a new field does not compile
 *   and test/unit/workflow-run-redaction-fields.test.ts fails until somebody says what it holds.
 *
 *   The words:
 *     open         states, times, ids, money, and what the caller reads elsewhere (the definition).
 *     observation  a tree of what a check read: values and the judge's words. Redacted leaf by leaf, and for
 *                  the classification label too.
 *     keys         record keys, which hold a list's item when the key template does.
 *     content      text or values copied out of the records or given by a person. A pass has code for it.
 * @structure Holds · RUN_STEP_HOLDS · RUN_HOLDS · RUN_LOOP_HOLDS · OBSERVED_FIELDS · KEY_FIELDS
 * @usage for (const f of OBSERVED_FIELDS) if (step[f] !== undefined) ...
 * @version-history
 *   v1.0.2 — 2026-12-30 — tasksToEnd.
 *   v1.0.1 — 2026-12-24 — heldInputs.
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { WorkflowRun, WorkflowRunStep, WorkflowRunLoop } from '../../../models/workflow-schemas.js';

export type Holds = 'open' | 'observation' | 'keys' | 'content';

export const RUN_STEP_HOLDS = {
  state: 'open', attempt: 'open', taskIds: 'open',
  inputObserved: 'observation', outputObserved: 'observation', whenObserved: 'observation',
  reads: 'keys', writes: 'keys', previousWrites: 'keys', heldInputs: 'keys',
  startedAt: 'open', endedAt: 'open', notBefore: 'open', progress: 'open',
  // The question's text (a list's item can be in it), the person's answer, and why an earlier one was refused.
  human: 'content',
  reportedCostUsd: 'open', callModel: 'open', callBase: 'open', doer: 'open', waitingDoer: 'open', waitingComputer: 'open', computerBackAt: 'open', computerWaitFrom: 'open', tasksToEnd: 'open', startCounted: 'open',
  costUsd: 'open', attemptMaxUsd: 'open', estimateUsd: 'open', openCalls: 'open',
  // The items of the list, and what each branch's failure quotes.
  branches: 'content',
  skipReason: 'open',
  // The message can quote what the step's work read or wrote.
  failure: 'content',
  child: 'open', upperBoundUsd: 'open', boundTokens: 'open',
  // A verdict by a digest of the question, the record's key and its version, never of the record's value.
  judged: 'open',
  model: 'open', provenanceId: 'open',
} as const satisfies Record<keyof WorkflowRunStep, Holds>;

export const RUN_HOLDS = {
  runId: 'open', workflowId: 'open', defSnapshot: 'open', defVersion: 'open', resolved: 'open',
  // A child run started for a list's item holds the item in the variables its parent filled.
  vars: 'content',
  mode: 'open', keyPrefix: 'open', status: 'open', reason: 'open', costCap: 'open', signalCostUsd: 'open',
  costGuard: 'open', reportedCostUsd: 'open', refusal: 'open', principal: 'open',
  // Each step's own fields: RUN_STEP_HOLDS.
  steps: 'content',
  aiCaller: 'open', inspections: 'open', notifiedFinish: 'open', opsReported: 'open', reruns: 'open',
  startedBy: 'open', events: 'open', journaled: 'open', logged: 'open',
  // Each loop's own fields: RUN_LOOP_HOLDS.
  loops: 'content',
  parent: 'open', treeCost: 'open', fnChain: 'open', treeLedger: 'open', startedAt: 'open', endedAt: 'open',
} as const satisfies Record<keyof WorkflowRun, Holds>;

export const RUN_LOOP_HOLDS = {
  round: 'open', status: 'open', count: 'open', extra: 'open', total: 'open', endReason: 'open', held: 'open', asking: 'open',
  // An unkeyed sha256 of an output confirms a guessed value, as the run log's output fingerprint does.
  prints: 'content',
} as const satisfies Record<keyof WorkflowRunLoop, Holds>;

const stepFieldsThatHold = <K extends Holds>(holds: K) =>
  (Object.keys(RUN_STEP_HOLDS) as Array<keyof typeof RUN_STEP_HOLDS>).filter(f => RUN_STEP_HOLDS[f] === holds);

/** The step fields that hold what a check read. */
export const OBSERVED_FIELDS = stepFieldsThatHold('observation') as ReadonlyArray<'inputObserved' | 'outputObserved' | 'whenObserved'>;
/** The step fields that hold record keys. */
export const KEY_FIELDS = stepFieldsThatHold('keys') as ReadonlyArray<'reads' | 'writes' | 'previousWrites'>;
