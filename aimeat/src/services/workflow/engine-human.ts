/**
 * @file src/services/workflow/engine-human.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Human-input step completion helpers — answer validation against the PINNED question
 *   and answer application (memory write + step green). Pure of engine state: the engine calls these
 *   under the run lock (onHumanAnswer / the sweep's on_timeout='default' path) and ticks afterwards.
 *   Extracted from engine.ts to satisfy max-file-lines.
 * @usage import { validateHumanAnswer, applyHumanAnswer } from './engine-human.js';
 * @version-history
 *   2026-12-23 — An answer marks the reviewed record only while it holds the content the question was about; the
 *     answer counts either way and the person is told (review-ask.ts; security review portion 39, F-a9a850d003).
 *   2026-12-08 — An answer that could not be written, and a question nobody answered in time, put their reason on
 *     the step (WorkflowRunStep.failure, step-outcome.ts); the refusal's code is kept, e.g. SCHEMA_VALIDATION_FAILED
 *     (workflow pipelines plan, landing L2).
 *   2026-12-05 — An escalation may name a group: askees is given the config, for the group's workspace read.
 *   2026-12-05 — Workspace workflows: an answer is written as a workspace record in the name of the member who
 *     answered (team-data.ts), the reviewed record is read from the workspace, and a question with `escalate`
 *     goes to the people it names as well, once, before its timeout.
 *   2026-11-04 — No plain setMemory for a storage without setMemoryIfVersion: it is required on
 *     Storage (codebase analysis 2026-11-03, item D-e).
 *   v1.5.0 — 2026-10-22 — An answer_to_key that names an `organism.*` key is written through the shared
 *     memory write, as the owner when the owner answered in person and otherwise as the run's
 *     principal, so the organism namespace rule applies (step-write.ts; secaudit 2026-10, r66). A
 *     refused write keeps the answer pinned in the run and turns the step output-red; the engine tells
 *     the owner as for any failed step. The owner's own keys are written as before.
 *   v1.4.1 — 2026-10-19 — The review stamp is attached on the reviewed record's version
 *     (setMemoryIfVersion); a record changed after the read keeps its new value and no stamp
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.4.0 — 2026-10-08 — A review re-stamp keeps the prior record's level and method instead of
 *     forcing ai-generated (aiprov D16).
 *   v1.3.1 — 2026-09-27 — applyHumanAnswer throws on a step id that is not an own key of run.steps,
 *     so `__proto__` cannot make its writes land on Object.prototype (CodeQL
 *     js/prototype-polluting-assignment).
 *   v1.3.0 — 2026-09-26 — HUMAN_TIMEOUT_MIN_DEFAULT and sweepHumanStep, the watchdog's on_timeout
 *     policy for a waiting human-input step, moved here from engine.ts unchanged (max-file-lines).
 *     engine.ts exports the constant as before.
 *   v1.2.0 — 2026-08-15 — The upgrade requires a PERSON, which the paragraph guarding it always
 *     said and the code never asked. An agent could call aimeat_workflow_answer on the step holding
 *     its own draft and the node stamped that content 'editorial-control' with the note "reviewed
 *     by <the agent>", turning the public disclosure label from "no human editorial review" into
 *     the reviewed wording with nobody having read the bytes. `byIsHuman` is set by the door that
 *     knows the principal class and absent everywhere else, so agents keep answering and stop
 *     upgrading. E2E test-quality audit finding A18.
 *   v1.1.0 — 2026-08-01 — TARGET-058 Phase 4: a human-input step that names `reviews_key` re-stamps
 *     the reviewed content with humanInvolvement 'editorial-control'. This is the ONLY place in
 *     the engine that may upgrade that field, and a watchdog timeout default never does — nobody
 *     read anything on that path. Takes `config` for the node id / label posture.
 *   v1.0.0 — 2026-07-16 — Initial: validateHumanAnswer + applyHumanAnswer (human-input steps).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { stampAutonomousOutput } from '../ai-provenance/provenance.js';
import { template } from '../workflow-authority/engine-util.js';
import { failDownstream } from './internal/engine-readiness.js';
import type { WorkflowRun, WorkflowStep, WorkflowHumanQuestion } from '../../models/workflow-schemas.js';
import { logger } from '../../utils/logger.js';
import { writeStepValue, StepWriteRefused } from './step-write.js';
import { writeTeamStepValue } from './internal/team-data.js';
import { reviewedRecord, stillAskedAbout, notMarkedAsReviewed } from './internal/review-ask.js';
import { askees, tellAskees, pushRunEvent } from './internal/team-doer.js';
import { localAccountName } from '../../utils/gaii.js';
import { setFailure } from './internal/step-outcome.js';

/** Default wait for a human-input step's answer — humans sleep; 24h, not the agent-step 60 min. */
export const HUMAN_TIMEOUT_MIN_DEFAULT = 1440;

export interface HumanAnswerValue {
  picks: string[];
  pick: string;
  other?: string;
  by: string;
  /**
   * Was the answerer a PERSON? Absent means no, deliberately: the upgrade below is the one thing in
   * the engine that can turn "no human editorial review" into "reviewed by a person", so a caller
   * has to say so on purpose. `by` alone cannot answer it — an agent's GAII and a human's GHII are
   * both just strings here, and inferring humanness from their shape would break the moment a new
   * principal class arrives.
   */
  byIsHuman?: boolean;
  /** A workspace workflow's answer: the account of the member who answered, in whose name it is written. */
  owner?: string;
  /** When that member's agent answered: the agent's current scopes, which its write is made with. */
  scopes?: readonly string[];
}

/**
 * Validate an incoming answer against the question PINNED at ask time (not the current def — a
 * mid-run def edit can't change what was answered). Returns an error string, or null when valid.
 */
export function validateHumanAnswer(q: WorkflowHumanQuestion, answer: { picks: string[]; other?: string }): string | null {
  const ids = new Set(q.options.map(o => o.id));
  for (const p of answer.picks) if (!ids.has(p)) return `unknown option id "${p}"`;
  if (!q.multiSelect && answer.picks.length > 1) return 'this question accepts a single pick';
  if (answer.other !== undefined && q.allowOther === false) return 'free-text "other" is not allowed for this question';
  if (answer.picks.length === 0 && !answer.other) return 'pick at least one option (or provide "other")';
  return null;
}

/**
 * Record a human answer on a parked step: pin it into the run, write the answer JSON to the step's
 * answer_to_key (templated + keyPrefix'd — sandbox runs never clobber prod keys), and green the
 * step. Caller holds the run lock and ticks/persists afterwards.
 */
export async function applyHumanAnswer(
  storage: Storage, config: AimeatConfig, ownerGhii: string, run: WorkflowRun, stepId: string, ans: HumanAnswerValue,
): Promise<void> {
  // The step id arrives from the answer route and the MCP tool. Only an own key of run.steps is a
  // step: `__proto__` would otherwise resolve to Object.prototype and the writes below would land there.
  if (!Object.hasOwn(run.steps, stepId)) throw new Error(`step "${stepId}" is not a step of run "${run.runId}"`);
  const rs = run.steps[stepId];
  const step = run.defSnapshot.steps.find(s => s.id === stepId);
  const action = step?.action?.kind === 'human-input' ? step.action : undefined;
  const now = new Date().toISOString();
  const scope = run.defSnapshot.scope;
  const { scopes: answererScopes, ...kept } = ans;
  rs.human = { ...rs.human!, answeredAt: now, answer: kept };
  if (action?.answer_to_key && scope) {
    // A workspace workflow's answer is a workspace record, written and published as the member who
    // answered (team-data.ts): the workspace's own write rule, agent policy and versions apply. An
    // answer the watchdog gave by the timeout's default is written as the member who published.
    const key = template(action.answer_to_key, run.vars);
    const owner = ans.owner ?? localAccountName(ownerGhii);
    try {
      await writeTeamStepValue({ storage, config }, scope, {
        owner, ...(ans.owner && ans.byIsHuman !== true && ans.by.includes('#') ? { agent: { gaii: ans.by, scopes: answererScopes ?? [] } } : {}),
      }, { key, value: { ...kept, answeredAt: now }, pipeline: `workflow:${scope.id}/${stepId}` });
    } catch (err) {
      if (!(err instanceof StepWriteRefused)) throw err;
      logger.warn(`workflow ${run.workflowId} run ${run.runId}: the answer of step "${stepId}" was not written`, { code: err.code, error: err.message });
      // The members read the run, so the reason the workspace gave is on it.
      pushRunEvent(run, { at: now, what: 'write-refused', step: stepId, who: owner, note: `${err.code}: ${err.message}`.slice(0, 400) });
      rs.state = 'output-red'; rs.endedAt = now;
      setFailure(rs, { code: err.code, message: `The answer was not written: ${err.message}` }, now);
      failDownstream(run, stepId);
      return;
    }
    rs.writes = [...new Set([...rs.writes, key])];
  } else if (action?.answer_to_key) {
    const key = (run.keyPrefix ?? '') + template(action.answer_to_key, run.vars);
    // An `organism.*` key goes through the shared memory write and the organism namespace rule
    // (step-write.ts): an owner who may not write that workspace does not change what its members
    // read (secaudit 2026-10, r66). The owner's own keys are written as before. A refusal keeps the
    // person's answer pinned in the run above, and the step goes red with the reason in the log.
    try {
      await writeStepValue({ storage, config }, ownerGhii, run, {
        key, value: { ...ans, answeredAt: now }, visibility: 'private', tags: ['workflow-human-answer'],
        authorisingScope: 'workflow:write', pipeline: `workflow:${run.defSnapshot.id}/${stepId}`,
        answeredInPerson: ans.byIsHuman === true,
      });
    } catch (err) {
      if (!(err instanceof StepWriteRefused)) throw err;
      logger.warn(`workflow ${run.workflowId} run ${run.runId}: the answer of step "${stepId}" was not written`, { code: err.code, error: err.message });
      rs.state = 'output-red'; rs.endedAt = now;
      // On the run record too, where its reader and the run log see why (step-outcome.ts).
      setFailure(rs, { code: err.code, message: `The answer was not written: ${err.message}` }, now);
      failDownstream(run, stepId);
      return;
    }
    rs.writes = [...new Set([...rs.writes, key])];
  }

  // ── TARGET-058: the ONE place in the engine that may upgrade humanInvolvement ──
  //
  // ONLY A STEP WHERE A PERSON READS THE SUBSTANCE AND CAN REJECT IT UPGRADES humanInvolvement.
  // Clicking publish is not that step. A workflow human-input step that reviews substance MAY
  // upgrade it. Nothing else may.
  //
  // `reviews_key` is how a step says it is that kind of step: it names the content that was put in
  // front of the person. A step that asks "publish now?" without naming what was read sets nothing
  // here and the reviewed content keeps whatever record it already had.
  //
  // A TIMEOUT DEFAULT IS NOT REVIEW. When the watchdog synthesises an answer (`by: 'timeout-default'`)
  // nobody read anything, and upgrading on that path would manufacture editorial control out of
  // silence — which is the precise failure this whole design exists to prevent.
  //
  // AND NEITHER IS AN AGENT ANSWERING ITS OWN STEP. The paragraph above says "a person reads the
  // substance", and until 2026-08-15 nothing enforced the person: the very agent whose draft was
  // parked for review called aimeat_workflow_answer on it and the node stamped that content
  // `humanInvolvement: 'editorial-control'` with the note "reviewed by <the agent>", flipping the
  // public disclosure label from "no human editorial review" to the reviewed wording with nobody
  // having seen the bytes. That is a false statement about provenance, which is the one thing this
  // record exists to make true. `byIsHuman` is set by the door that knows the principal class; the
  // agent surface and the watchdog leave it unset, so both keep answering and neither upgrades.
  if (action?.reviews_key && ans.by && ans.by !== 'timeout-default' && ans.byIsHuman === true) {
    // Only the content the question was about: what was written after it was asked was not put in front of
    // the person by this question (review-ask.ts). The answer above stands either way.
    const { key: reviewedKey, record: reviewed } = await reviewedRecord(storage, ownerGhii, run, action.reviews_key);
    const person = { personGhii: scope && ans.owner ? `${ans.owner}@${config.nodeId}` : ownerGhii };
    if (!stillAskedAbout(rs.human, reviewed)) {
      // A node that keeps no provenance marks nothing, so there is nothing to tell.
      if (config.aiProvenance !== false) await notMarkedAsReviewed(storage, person, run, stepId, reviewedKey);
    } else if (reviewed) {
      // Re-stamped rather than edited: a provenance record is an append-only statement about a set
      // of bytes, so "a person has now reviewed this" is a NEW statement about the same bytes. The
      // review changes who looked, not how the bytes were made, so the level and method are the prior
      // record's (aiprov D16): forcing `ai-generated` turned a person's own text, or an assisted
      // one, into a model's the moment somebody reviewed it.
      const prior = reviewed.aiProvenanceId ? await storage.getAiProvenance(reviewed.aiProvenanceId) : undefined;
      const provenanceId = await stampAutonomousOutput(storage, {
        principal: scope ? reviewed.ownerGaii : ownerGhii,
        content: typeof reviewed.value === 'string' ? reviewed.value : JSON.stringify(reviewed.value ?? null),
        level: prior?.record.level ?? 'ai-generated',
        ...(prior?.record.method ? { method: prior.record.method } : {}),
        pipeline: `workflow:${run.defSnapshot.id}/${stepId}`,
        reviewedBy: { who: ans.by, step: stepId },
        surface: { visibility: reviewed.visibility, humanAudience: true },
        labelPolicy: config.aiLabelPublic,
        nodeId: config.nodeId,
        baseUrl: config.baseUrl,
        enabled: config.aiProvenance,
      });
      // Attached only on the version that was read: the record is about the bytes the person saw, so
      // a write that changed them meanwhile is kept and is not stamped as reviewed.
      const stamped = provenanceId
        && await storage.setMemoryIfVersion({ ...reviewed, key: reviewed.key, aiProvenanceId: provenanceId, updatedAt: now }, reviewed.version);
      if (stamped) {
        rs.writes = [...new Set([...rs.writes, reviewedKey])];
      } else if (provenanceId) {
        await notMarkedAsReviewed(storage, person, run, stepId, reviewedKey);
      }
    }
  }
  rs.state = 'green'; rs.endedAt = now;
}

/**
 * The watchdog's turn for a human-input step that waits for its answer: once timeout_min (default
 * HUMAN_TIMEOUT_MIN_DEFAULT) has passed since the question was asked, the step's on_timeout policy
 * applies (fail | skip | default). `onTimedOut` is the engine's alert for a failed step. Returns
 * whether the step changed. The caller holds the run lock, has checked that the step waits with its
 * question asked, and saves the run afterwards.
 */
export async function sweepHumanStep(
  storage: Storage, config: AimeatConfig, ownerGhii: string, r: WorkflowRun, step: WorkflowStep,
  now: number, nowIso: string, onTimedOut: () => Promise<void>,
): Promise<boolean> {
  const rs = r.steps[step.id];
  const action = step.action?.kind === 'human-input' ? step.action : undefined;
  const deadline = new Date(rs.human!.askedAt).getTime() + (step.timeout_min ?? HUMAN_TIMEOUT_MIN_DEFAULT) * 60_000;
  // A workspace workflow's question moves on once, before its timeout: the people `escalate.to`
  // names may answer it too from then on, and the one first asked still may.
  const scope = r.defSnapshot.scope;
  if (scope && action?.escalate && !rs.human!.escalatedAt && now < deadline
      && now >= new Date(rs.human!.askedAt).getTime() + action.escalate.after_min * 60_000) {
    const more = (await askees({ storage, config }, scope, action.escalate.to)).filter(name => !(rs.human!.to ?? []).includes(name));
    if (more.length > 0) {
      rs.human = { ...rs.human!, escalatedAt: nowIso, escalatedFrom: [...(rs.human!.to ?? [])], to: [...(rs.human!.to ?? []), ...more] };
      await tellAskees(storage, config.nodeId, r, step, rs.human, more, 'escalated');
      return true;
    }
  }
  if (now < deadline) return false;
  const policy = action?.on_timeout ?? 'fail';
  if (policy === 'default' && action?.default_option) {
    await applyHumanAnswer(storage, config, ownerGhii, r, step.id, {
      picks: [action.default_option], pick: action.default_option, by: 'timeout-default',
    });
  } else if (policy === 'skip') {
    rs.state = 'skipped'; rs.endedAt = nowIso;
  } else {
    rs.state = 'timed-out'; rs.endedAt = nowIso;
    setFailure(rs, { code: 'TIMED_OUT', message: `Nobody answered the question within ${step.timeout_min ?? HUMAN_TIMEOUT_MIN_DEFAULT} minutes.` }, nowIso);
    failDownstream(r, step.id);
    await onTimedOut();
  }
  return true;
}
