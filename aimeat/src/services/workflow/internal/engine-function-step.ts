/**
 * @file src/services/workflow/internal/engine-function-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workflow `function` step: call one AI function by its id and write its output to
 *   the step's result_to_key, as the `ai` step writes its answer (models/workflow-function-step.ts).
 *
 *   AS THE RUN'S PRINCIPAL, on that principal's AI: the starter of a manual run, the saver of a
 *   triggered one (ai-caller.ts, dispatch-authority.ts). The step costs work:request and ai:use,
 *   asked before it is dispatched (step-authority.ts), so the function's own ai:use rule is already
 *   answered. The function must be one the principal may run (ai-functions/job.ts reachableFunction).
 *
 *   THE VERSION is the one the step was saved with; inside an AI function's workflow body the
 *   function's lock wins, and the call must be one the function declares (ai-functions/chain.ts,
 *   carried on run.fnChain). A sandbox run of a top-level workflow runs the function as a dry run.
 *
 *   Its cost goes onto the step for the run's cost cap, as an ai step's does (run-cost.ts spendsAi).
 * @structure dispatchFunctionStep
 * @version-history
 *   v1.1.6 — 2026-12-28 — input_key is read for the models the function's prompt may use, and the run is held to
 *     them (ai-functions/run.ts modelsOfFunctionRun; security review portion 89).
 *   v1.1.5 — 2026-12-24 — An input_key held for its content risk marks ends the step with CONTENT_HELD (ai-inputs/inputs.ts).
 *   v1.1.4 — 2026-12-23 — A function that fails after paid model calls reports what they cost (security review portion 39, F-f169b188ee).
 *   v1.1.3 — 2026-12-22 — A run in the owner's name with only some words calls the function with those words (security review portion 33, C2).
 *   v1.1.2 — 2026-12-22 — A call that waited is sent only while the run still waits for it (step-work.ts; security review portion 31, round 5).
 *   v1.1.1 — 2026-12-22 — The function's model call waits for the payer's calls in flight when only they hold the daily budget (`unattended`; security review portion 31).
 *   v1.1.0 — 2026-12-12 — A workspace workflow's function step: the named member's AI, the binding to this workspace workflow, a workspace record (phase 3).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import type { StepDeps, OnPushTerminal } from './engine-steps.js';
import type { WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import type { WorkflowFunctionStepAction } from '../../../models/workflow-function-step.js';
import { template } from '../../workflow-authority/engine-util.js';
import { reportOutcome, type ResultWrite } from './engine-answer.js';
import { failureOf, type AnswerInfo } from './step-outcome.js';
import { logger } from '../../../utils/logger.js';
import { workflowAiCaller } from './ai-caller.js';
import { writeStepValue } from '../step-write.js';
import { callIdOf } from '../run-cost.js';
import { stepCallEnded } from './step-work.js';
import { principalCaller } from '../../caller-facts.js';
import { reachableFunction } from '../../ai-functions/job.js';
import { runAiFunction, modelsOfFunctionRun, FunctionRunError, type FunctionCaller, type RunOptions } from '../../ai-functions/run.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { chainFromRef, topChain } from '../../ai-functions/chain.js';
import { readAiRecords, AiInputHeldError } from '../../ai-inputs/inputs.js';
import { runReader } from './run-reader.js';
import { doerOwnerOf } from './team-doer.js';
import { writeTeamStepValue } from './team-data.js';
import { localAccountName } from '../../../utils/gaii.js';

/** An input object whose strings are templated with the run's variables, at every depth. */
function templated(value: unknown, vars: Record<string, string>): unknown {
  if (typeof value === 'string') return template(value, vars);
  if (Array.isArray(value)) return value.map(v => templated(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, templated(v, vars)]));
  return value;
}

/** Whose call it is: the run's principal, or the holder for an owner's or an app's run. */
function principalOf(run: WorkflowRun, ownerGhii: string): string {
  const p = run.principal;
  return !p || p.kind === 'owner' || p.kind === 'app' ? ownerGhii : p.id;
}

export function dispatchFunctionStep(
  deps: StepDeps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep,
  action: WorkflowFunctionStepAction, onPushTerminal: OnPushTerminal,
  /** The branch of a fan-out step this call is for. */
  branch?: number,
): void {
  const { workflowId, runId } = run;
  const stepId = step.id;
  const attempt = callIdOf(run.steps[stepId]);
  const info: AnswerInfo = {};
  let spentUsd = 0;
  /** What the function has spent so far, once it runs. */
  let spent = (): number => 0;

  // A workspace workflow's function step (phase 3) runs on the AI account of the member the step names,
  // who allowed it (team-doer.ts asked before this dispatch), through the binding of the function to
  // this workspace workflow; its result is a workspace record written as that member.
  const team = run.defSnapshot?.scope;
  const doer = team ? doerOwnerOf(run, step) : undefined;
  const landValue = (value: unknown, provenanceId?: string): ResultWrite | undefined => {
    if (!action.result_to_key) return undefined;
    if (team) {
      return () => writeTeamStepValue(deps, team, { owner: doer ?? localAccountName(ownerGhii) },
        { key: template(action.result_to_key!, run.vars), value, pipeline: `workflow:${team.id}/${stepId}`, ...(provenanceId ? { provenanceId } : {}) });
    }
    const key = (run.keyPrefix ?? '') + template(action.result_to_key, run.vars);
    return () => writeStepValue(deps, ownerGhii, run, {
      key, value, visibility: 'owner', tags: ['workflow-function-result'],
      ...(provenanceId ? { provenanceId } : {}),
      authorisingScope: 'ai:use', pipeline: `workflow:${workflowId}/${stepId}`,
    });
  };

  // input_key goes to the function's model, so it is read as the ai step reads its input_keys: through
  // the one loader of what a model reads (ai-inputs/inputs.ts), with the classification reader of the principal
  // the run acts for (run-reader.ts), which refuses a record its clearance or label hides and masks a
  // credential (secaudit2026oct26, the same rule for the new step kind).
  const inputOf = async (inputKey: string, models: ModelsOfCall | undefined): Promise<unknown> => {
    const key = (run.keyPrefix ?? '') + template(inputKey, run.vars);
    const [rec] = await readAiRecords(deps, runReader(deps, run, ownerGhii), ownerGhii, [{ key }], { capability: 'text', models });
    if (rec?.held) {
      const refused = new AiInputHeldError(key);
      throw new FunctionRunError(refused.code, refused.status, refused.message);
    }
    if (!rec || rec.value === undefined) throw new FunctionRunError('INPUT_SHAPE', 400, `input_key ${key} holds no record`);
    if (typeof rec.value !== 'string') return rec.value;
    try {
      return JSON.parse(rec.value);
    } catch (err) {
      throw new FunctionRunError('INPUT_SHAPE', 400, `input_key ${key} holds text that is not a JSON object (${String(err).slice(0, 80)})`);
    }
  };

  const fire = async (): Promise<ResultWrite | undefined> => {
    if (team && !doer) throw new FunctionRunError('NO_DOER', 400, 'A function step of a workspace workflow names the member whose AI runs it (by.owner).');
    const memberGhii = doer ? `${doer}@${deps.config.nodeId}` : undefined;
    const principal = memberGhii ?? principalOf(run, ownerGhii);
    const ai = team ? { caller: 'owner' as const } : await (async () => {
      const w = await workflowAiCaller(deps.storage, run);
      return { caller: w.caller, ...(w.agent ? { agent: w.agent } : {}), ...(w.verifiedApp ? { verifiedApp: w.verifiedApp } : {}) };
    })();
    const rec = await reachableFunction(deps.storage, principal, action.function,
      team ? { workflow: { organism: team.organism, ws: team.ws, id: team.id } } : {});
    // The chain counts every model call as it is paid (ai-functions/chain.ts addSpend), so the step reads its cost
    // there when the function fails too: two paid answers that miss the output schema cost what they cost.
    const chain = run.fnChain ? chainFromRef(run.fnChain) : topChain(run.mode === 'full-sandbox' ? { dryRun: true } : {});
    const spentBefore = chain.spent.usd;
    spent = () => chain.spent.usd - spentBefore;
    const session = { principal, ownerGhii: memberGhii ?? ownerGhii, payer: principalCaller(principal).payer, visitor: false, anonymous: false };
    // A run in the owner's name with only some words (a function that runs as its owner) keeps them here.
    const narrow = !team && run.principal?.kind === 'owner' && run.principal.scopes ? { narrow: run.principal.scopes } : {};
    const caller: FunctionCaller = { session, ai, aiAllowed: true, appId: `workflow:${workflowId}`, ...narrow };
    const asked: RunOptions = { ...(action.version ? { version: action.version } : {}), chain };
    const models = action.input_key ? modelsOfFunctionRun(deps, caller, rec, asked) : undefined;
    const input = action.input_key ? await inputOf(action.input_key, models) : templated(action.input ?? {}, run.vars);
    const out = await runAiFunction(deps, caller, rec, input, {
      ...asked, ...(models ? { models } : {}),
      // The run's cost cap holds its paid steps; the account's AI call limit is not taken per step.
      limit: 'exempt',
      // A model call that waits for the daily budget is sent only while the stored run still waits for it.
      whenHeld: { how: 'wait', ended: () => stepCallEnded(deps.storage, ownerGhii, run, stepId, attempt, branch) },
    });
    spentUsd = out.costUsd;
    info.model = out.model;
    if (out.provenanceId) info.provenanceId = out.provenanceId;
    return landValue(out.output, out.provenanceId);
  };

  reportOutcome(fire(),
    write => onPushTerminal(ownerGhii, workflowId, runId, stepId, true, spentUsd, attempt, write, info),
    err => {
      logger.warn(`workflow ${workflowId} run ${runId}: function step "${stepId}" failed`, { error: String(err) });
      const failure = err instanceof FunctionRunError ? { code: err.code, message: err.message } : failureOf('FUNCTION_STEP_FAILED', err);
      return onPushTerminal(ownerGhii, workflowId, runId, stepId, false, spent(), attempt, undefined, { ...info, failure });
    },
    `workflow ${workflowId} run ${runId}: function step "${stepId}"`);
}
