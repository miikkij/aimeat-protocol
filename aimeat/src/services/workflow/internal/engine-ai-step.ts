/**
 * @file src/services/workflow/internal/engine-ai-step.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The `ai` step: run a prompt on the OWNER'S OWN model, here on the node, and land the
 *   answer in their namespace. Extracted from engine-steps.ts to satisfy max-file-lines; a pure move.
 * @structure dispatchAiStep(deps, ownerGhii, run, step, action, onPushTerminal)
 * @usage  imported by engine-steps.ts dispatchStep() for `action.kind === 'ai'`
 * @version-history
 *   2026-12-28 — The step's inputs are read for the models its call may use, and the call is held to them
 *     (ai-record/models-of-call.ts; security review portion 89).
 *   2026-12-24 — An input held for its content risk marks is left out: the prompt and the step name it
 *     (AnswerInfo.heldInputs), and a held prompt_key ends the step with CONTENT_HELD (ai-inputs/inputs.ts).
 *   2026-12-09 — In a run whose cost cap is never passed the call is sent with the output limit its upper bound
 *     counted (WorkflowRunStep.boundTokens, call-bound.ts); JSON_RETRIES is exported for that bound (review of L5).
 *   v1.0.0 — 2026-08-28 — A step that only turns text into text needed an agent, because there was
 *     no other kind of step. That cost a round trip through another repository and a fleet restart
 *     for every change to a sentence of prompt.
 *   v1.1.0 — 2026-08-28 — input_keys. The first version shipped a prompt telling the model to READ
 *     three memory records, which it cannot do: it has no tools, only the string we send. It
 *     invented a whole product rather than reading the job, and every field was plausible. What an
 *     agent had for free, this step has to be handed.
 *   v1.2.0 — 2026-08-30 — input_keys honours keyPrefix, which result_to_key here and from_key on the
 *     datapackage step always did. Two fields with the same job disagreed, so a sandbox run read the
 *     LIVE keys while writing prefixed ones: the fan-out steps greened (signal evaluation is
 *     prefix-aware), and the step assembling their answers read the previous live run's data and
 *     said nothing. Reachable only through POST /v1/workflows/:id/run with target=sandbox, which is
 *     also the run a person makes when they are trying something out.
 *   v1.3.0 — 2026-09-09 — An empty answer is red, not a green step holding ''. The transport retries
 *     and then throws (openrouter.ts); a JSON step that got prose is the same failure one layer up
 *     and is asked again the same bounded number of times. `reasoning` on the action reaches the
 *     provider as given, and `uncapped` keeps the owner's max_tokens preference off this step,
 *     which is what "NO TOKEN CAP" below had claimed and the completion service had not honoured.
 *   v1.4.0 — 2026-09-25 — The step adds up what its model calls cost, as the node recorded each one,
 *     and hands the sum to onPushTerminal whether it ends green or red, for the run's cost cap
 *     (WorkflowDef.maxCostUsd). A call the provider answered is spent even when the step fails.
 *   v1.4.1 — 2026-09-26 — The owner's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 *   v1.5.0 — 2026-09-26 — The step tells onPushTerminal which attempt its model call was made for, so
 *     what that call holds of the run's cost cap goes when it answers (secaudit 2026-09, A6-11).
 *   v1.6.0 — 2026-09-26 — The step reports its outcome to the engine through reportOutcome
 *     (engine-answer.ts): only a failure of the step's own work fails the attempt, and an error inside
 *     the engine while it takes the answer in is logged as the engine's (secaudit 2026-09, R4).
 *   v1.7.0 — 2026-09-26 — The write of the answer to result_to_key is passed to the engine with the
 *     answer (ResultWrite, engine-answer.ts), and the engine makes it only while the step still waits
 *     for an answer (secaudit 2026-09, R4).
 *   v1.8.0 — 2026-09-28 — System 2 plan, V5: `op`. 'image' calls generateForOwner with the assembled
 *     prompt and writes { storage_key, url, mime_type, model }; 'transcribe' calls transcribeForOwner
 *     on the file at audio_key in the owner's storage and writes the transcript, or
 *     { text, language, seconds, model } with `json`. `provider` reaches every call. Each op's cost
 *     counts toward the run's cost cap as a text call's does.
 *   v1.9.0 — 2026-09-28 — `role` reaches every call, as `provider` does: the AI role the step runs as.
 *   v1.10.0 — 2026-09-29 — prompt_key, input_keys and audio_key are read through the one loader of
 *     what a model reads (services/ai-inputs.ts), with the node's classification reader (TARGET-082).
 *   v1.11.0 — 2026-10-05 — Every model call runs as the principal the run acts for (ai-caller.ts):
 *     an agent's cap and the owner's rules for that agent or app apply (secaudit 2026-10, AI-3).
 *   v1.12.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     A step's image and transcribe calls pass `limit: 'exempt'`: a run is the node's own work, and
 *     a fan-out of thirty steps must not hit a per-minute request limit.
 *   v1.13.0 — 2026-10-08 — The answer written to result_to_key carries the provenance record the model
 *     call minted (aiProvenanceId), for every op, as an AI job's result does.
 *   v1.14.0 — 2026-10-22 — A result_to_key that names an `organism.*` key is written through the shared
 *     memory write as the run's principal, so the organism namespace rule applies; the owner's own keys
 *     are written as before (step-write.ts; secaudit 2026-10, r66).
 *   v1.15.0 — 2026-10-27 — The step reads its inputs with the reader of the principal the run acts for,
 *     so an agent's clearance and a label's audience apply as on the agent's own read; the owner's run
 *     reads as before (run-reader.ts; secaudit2026oct26, step-reads-use-system-reader-not-run-principal).
 *   v1.15.1 — 2026-11-08 — The audio file of op 'transcribe' asks the labels a data package version keeps
 *     of a package file (services/ai-inputs/inputs.ts readAiFile; secaudit2026nov08b round 15b).
 *   v1.16.0 — 2026-12-05 — A workspace workflow's ai step runs on the AI account of the member the step
 *     names, reads its inputs from the workspace and writes its result as a workspace record in that
 *     member's name (team-data.ts). A text call only: the save refuses the other ops there.
 *   v1.17.0 — 2026-12-08 — The answer tells the engine which model and provider answered and the
 *     provenance record, and a failure its reason, code AI_STEP_FAILED (workflow pipelines plan, L2); an
 *     error that quotes the prompt is kept as a sentence that says so, never with the prompt.
 *   v1.18.0 — 2026-12-08 — The call is named by run-cost.ts callIdOf, so a call of a loop's earlier round never
 *     answers for this one (security review of L3, finding 3).
 *   v1.18.1 — 2026-12-22 — The JSON of an answer is found by llm-strip.ts jsonIn, in linear time.
 *   v1.18.2 — 2026-12-22 — A transcription refuses a recording over the node's limit by its stored size,
 *     before the bytes are loaded (security review portion 31, F-6e0370d5a2).
 *   v1.18.3 — 2026-12-22 — No JSON retry for a payer whose account is gone (security review portion 31).
 *   v1.18.4 — 2026-12-22 — A step waits for the payer's calls in flight when only they hold the daily
 *     budget (ai/budget-hold.ts inBudgetTurn; security review portion 31).
 *   v1.18.5 — 2026-12-22 — A call that waited, and a JSON retry, are sent only while the run still waits for
 *     them (step-work.ts), and a waiting transcription keeps no recording in memory (security review
 *     portion 31, round 5).
 */
import type { StepDeps, OnPushTerminal } from './engine-steps.js';
import type { WorkflowRun, WorkflowStep } from '../../../models/workflow-schemas.js';
import { completeForOwner } from '../../ai/completion.js';
import { modelsOfAiCall } from '../../ai/call-models.js';
import { generateForOwner } from '../../ai/image.js';
import { transcribeForOwner } from '../../ai/transcription.js';
import { aiOpOf, aiOpRefusal } from '../../ai-record/op.js';
import { template } from '../../workflow-authority/engine-util.js';
import { reportOutcome, type ResultWrite } from './engine-answer.js';
import { failureOf, type AnswerInfo } from './step-outcome.js';
import { logger } from '../../../utils/logger.js';
import { readAiRecords, readAiFile, AiInputHeldError, HELD_LEFT_OUT } from '../../ai-inputs/inputs.js';
import { assertStoredAudioSize } from '../../ai-inputs/call-files.js';
import { runReader } from './run-reader.js';
import { withAiContentRank } from '../../classification/ai-use-rank.js';
import { workflowAiCaller } from './ai-caller.js';
import type { AiCallerContext } from '../../ai/caller-context.js';
import { watchAccount } from '../../ai/account-watch.js';
import { inBudgetTurn, mustGoOn } from '../../ai/budget-hold.js';
import { stepWork } from './step-work.js';
import { writeStepValue } from '../step-write.js';
import { writeTeamStepValue, resolveTeamKey } from './team-data.js';
import { doerOwnerOf } from './team-doer.js';
import { systemReader } from '../../classification/reader.js';
import { localAccountName } from '../../../utils/gaii.js';
import { callIdOf } from '../run-cost.js';
import { jsonIn } from '../../ai/llm-strip.js';

/**
 * Run a prompt on the owner's own model and land the answer in their namespace.
 *
 * Modelled on dispatchExtensionStep and finishing through the same onPushTerminal path, so an ai
 * step is green or red for the same reason every other step is: its success_signal, asked of what
 * it actually wrote. `completeForOwner` is the same call the `llm` signal judge already makes, so
 * the key, the budget and the provenance are the owner's, resolved the one way they are everywhere.
 *
 * NO TOKEN CAP is passed. This project forbids one (scripts/check-no-max-tokens.ts): a cap
 * truncates a long generation silently, and a long generation is the whole point of this step.
 * `uncapped: true` makes the completion service honour that against the owner's own preference too.
 * The one exception: in a run whose cost cap is never passed (a paid loop or fan-out, a tree of
 * sub-workflows) the call is sent with the output limit its upper bound counted, which is the model's
 * own catalogue limit, so the cap holds without cutting what the model could write (call-bound.ts).
 */
/** A JSON step that got prose is asked again this many times before it is red. Same bound as the transport's empty-answer retry. */
export const JSON_RETRIES = 2;
export function dispatchAiStep(
  deps: StepDeps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep,
  action: Extract<NonNullable<WorkflowStep['action']>, { kind: 'ai' }>,
  onPushTerminal: OnPushTerminal,
  /** The branch of a fan-out step this call is for. */
  branch?: number,
): void {
  // The step has a holder of its own for the classification rank of what it gives the model, which
  // the usage event records (classification/ai-use-rank.ts).
  withAiContentRank(() => dispatchAiStepNow(deps, ownerGhii, run, step, action, onPushTerminal, branch));
}

function dispatchAiStepNow(
  deps: StepDeps, ownerGhii: string, run: WorkflowRun, step: WorkflowStep,
  action: Extract<NonNullable<WorkflowStep['action']>, { kind: 'ai' }>,
  onPushTerminal: OnPushTerminal, branch: number | undefined,
): void {
  const { workflowId, runId } = run;
  const stepId = step.id;
  // The attempt this call is made for. What the call holds of the run's cost cap goes when it answers.
  // Its call id: the attempt, past the calls of a round before still open (run-cost.ts callIdOf).
  const attempt = callIdOf(run.steps[stepId]);
  // The output limit the step's upper bound counted, in a run whose cap is never passed (call-bound.ts).
  const boundTokens = run.steps[stepId]?.boundTokens;
  // What this step's model calls cost, as the node recorded each: the run's cost cap adds it up. A
  // JSON retry is a second call, and a step that fails after the provider answered has still spent.
  let spentUsd = 0;
  const addSpend = (cost: unknown): void => {
    if (typeof cost === 'number' && Number.isFinite(cost) && cost > 0) spentUsd += cost;
  };
  // The model and provider that answered the node's own call, and its provenance record: the run log
  // records them for the step (step-outcome.ts noteAnswer, run-log.ts). The last call that answered wins.
  const info: AnswerInfo = {};
  // The prompt as sent: a failure whose error quotes it is not kept in words (no prompt text on the run).
  let sent = '';
  const failureWithoutPrompt = (err: unknown) => {
    const f = failureOf('AI_STEP_FAILED', err);
    const quoted = sent && (f.message.includes(sent) || (sent.length >= 40 && f.message.includes(sent.slice(0, 40))));
    return quoted ? { code: f.code, message: 'The model call failed, and its error quoted the prompt, so the error is in the node log only.' } : f;
  };
  const answeredBy = (r: { model?: string; route?: { answeredBy?: { provider?: string; model?: string } | null }; provenance?: { id?: string } }): void => {
    const model = r.route?.answeredBy?.model ?? r.model;
    const provider = r.route?.answeredBy?.provider ?? action.provider;
    if (model) info.model = model;
    if (provider) info.provider = provider;
    if (r.provenance?.id) info.provenanceId = r.provenance.id;
  };
  const appId = `workflow:${workflowId}`;
  // A step runs with no caller present: the classification reader of the principal the run acts for
  // (run-reader.ts), the node's own for the owner's run and the agent's for an agent's run, whose
  // useForAi refuses content a model may not read and names the agent's clearance (TARGET-082;
  // secaudit2026oct26).
  // A workspace workflow's ai step runs on the AI account of the member the step names, who allowed
  // it (team-doer.ts asked before this dispatch): that member's settings choose the model and that
  // member's allowance or key pays. The run itself stays with the member who published (`ownerGhii`).
  const team = run.defSnapshot?.scope;
  const doer = team ? doerOwnerOf(run, step) : undefined;
  const payerGhii = doer ? `${doer}@${deps.config.nodeId}` : ownerGhii;
  // Asked before a JSON retry and before a call that waited for the daily budget: a step whose payer
  // was erased, or whose stored run no longer waits for this call, asks no more.
  const work = stepWork(deps.storage, ownerGhii, run, stepId, attempt, watchAccount(deps.storage, payerGhii), branch);
  const reader = team ? systemReader(deps, payerGhii) : runReader(deps, run, ownerGhii);
  // Who the step's model calls run as: the principal the run acts for (ai-caller.ts), so the owner's
  // rules for that agent or app apply. Read once, when the first call needs it. A workspace
  // workflow's call is the consenting member's own.
  let whoP: Promise<AiCallerContext> | null = null;
  const who = async () => {
    if (team) return { caller: 'owner' as const };
    const w = await (whoP ??= workflowAiCaller(deps.storage, run));
    return { caller: w.caller, ...(w.agent ? { agent: w.agent } : {}), ...(w.verifiedApp ? { verifiedApp: w.verifiedApp } : {}) };
  };
  // What chooses the step's model, in its call and in the plan its inputs are read for.
  const choice = {
    ...(action.model ? { model: action.model } : {}), ...(action.provider ? { provider: action.provider } : {}),
    ...(action.role ? { role: action.role } : {}), appId,
  };
  // A workspace workflow's inputs are workspace records, read from whichever member holds each.
  const located = async (keys: Array<{ key: string }>): Promise<Array<{ key: string; namespace?: string }>> => {
    if (!team) return keys;
    return Promise.all(keys.map(async k => {
      const rec = await resolveTeamKey(deps.storage, k.key);
      return rec ? { key: rec.key, namespace: rec.ownerGaii } : { key: k.key, namespace: payerGhii };
    }));
  };

  // The write of the step's answer to result_to_key. The engine makes it, and only while the step
  // still waits for the answer: once the step has ended, a later answer writes nothing (engine.ts
  // onPushTerminal). No result_to_key, no write: the step's own success_signal decides.
  // `provenanceId`: the record the model call minted while the node watched it answer, CARRIED onto
  // the written answer as ai-jobs/service.ts does, so the record survives into the memory row.
  const landValue = (value: unknown, provenanceId?: string): ResultWrite | undefined => {
    if (!action.result_to_key) return undefined;
    const key = (run.keyPrefix ?? '') + template(action.result_to_key, run.vars);
    // An `organism.*` key goes through the shared memory write as the run's principal, so the
    // organism namespace rule applies; the owner's own keys are written as before (step-write.ts).
    // A workspace workflow's result is a workspace record, written as the member whose AI produced it.
    if (team) {
      return () => writeTeamStepValue(deps, team, { owner: doer ?? localAccountName(ownerGhii) },
        { key: template(action.result_to_key!, run.vars), value, pipeline: `workflow:${team.id}/${stepId}`, ...(provenanceId ? { provenanceId } : {}) });
    }
    return () => writeStepValue(deps, ownerGhii, run, {
      key, value, visibility: 'owner', tags: ['workflow-ai-result'],
      ...(provenanceId ? { provenanceId } : {}),
      authorisingScope: 'ai:use', pipeline: `workflow:${workflowId}/${stepId}`,
    });
  };

  // op 'transcribe': the audio file at audio_key, in the owner's own storage, becomes text. No
  // prompt. A storage key, so the run's keyPrefix (a memory-key prefix) does not apply to it.
  const transcribe = async (): Promise<ResultWrite | undefined> => {
    const audioKey = template(action.audio_key ?? '', run.vars);
    // A recording over the node's limit is refused by its stored size, before it is loaded.
    await assertStoredAudioSize(deps, ownerGhii, audioKey);
    const caller = await who();
    const r = await inBudgetTurn(work, async () => {
      const models = modelsOfAiCall(deps.storage, deps.config, ownerGhii, { op: 'transcribe', ...choice, ...caller });
      // The one loader of what a model reads (services/ai-inputs/inputs.ts). Read for each attempt, so a call
      // that waits for the budget keeps no recording in memory.
      const file = await readAiFile(deps, reader, ownerGhii, audioKey, { capability: 'transcription', models });
      if (!file) throw new Error(`audio_key "${audioKey}" is not a file in the owner's storage`);
      return transcribeForOwner(deps.storage, deps.config, ownerGhii, {
        audio: { data: file.data, mime: file.mimeType || 'application/octet-stream', filename: audioKey.split('/').pop() || 'audio' },
        ...(action.language ? { language: action.language } : {}),
        ...choice, ...caller, models, limit: 'exempt',
      });
    });
    addSpend(r.usage.costUsd);
    answeredBy(r);
    return landValue(action.json
      ? { text: r.text, language: r.language ?? null, seconds: r.seconds, model: r.model }
      : r.text, r.provenance?.id);
  };

  const fire = async (): Promise<ResultWrite | undefined> => {
    // The fields go with the op. The save refuses any other combination (workflow-ai-step.ts); a
    // definition stored before that rule is held to it here, and fails the step with the reason.
    const refusal = aiOpRefusal(action);
    if (refusal) throw new Error(refusal);
    const op = aiOpOf(action.op);
    if (op === 'transcribe') return transcribe();
    // The records are read for the models of the call they go to: a picture on the owner's account, a text on the payer's.
    const caller = await who();
    const models = op === 'image'
      ? modelsOfAiCall(deps.storage, deps.config, ownerGhii, { op, ...choice, ...caller })
      : modelsOfAiCall(deps.storage, deps.config, payerGhii, { ...choice, ...caller });
    const use = { capability: 'text', models };

    // The prompt comes from a record when one is named, so changing it is a memory write. The
    // record's own text is templated too: a prompt that names {ref} means the same thing here as a
    // key that does.
    let prompt = action.prompt ? template(action.prompt, run.vars) : '';
    if (action.prompt_key) {
      const key = template(action.prompt_key, run.vars);
      const [rec] = await readAiRecords(deps, reader, payerGhii, await located([{ key }]), use);
      if (rec?.held) throw new AiInputHeldError(key);
      const val = rec?.value as unknown;
      const fromRecord = typeof val === 'string' ? val : (val && typeof val === 'object' && typeof (val as { prompt?: unknown }).prompt === 'string'
        ? (val as { prompt: string }).prompt : '');
      if (!fromRecord) throw new Error(`prompt_key "${key}" holds no prompt text`);
      prompt = template(fromRecord, run.vars);
    }
    if (!prompt) throw new Error('an ai step needs prompt or prompt_key');

    // An agent could go and read what it needed. This model cannot: the prompt string is everything
    // it will ever see. So the records the step names are read HERE and appended, labelled by key.
    // A missing record is said out loud in the prompt rather than left as a silence the model fills
    // in with an invention, which is exactly what it did when the reading was only asked for.
    if (action.input_keys?.length) {
      // keyPrefix, for the same reason the datapackage step's from_key honours it: these name what
      // an EARLIER STEP WROTE, and in a sandbox run that lives behind the run's prefix. Without it
      // a trial read the live keys instead, the producing step still greened (signal evaluation
      // has always been prefix-aware, eval-context.ts), and the assembling step answered
      // confidently from the previous run's data. Green and wrong is the worst shape available.
      const keys = action.input_keys.map(raw => ({ key: (run.keyPrefix ?? '') + template(raw, run.vars) }));
      const read = await readAiRecords(deps, reader, payerGhii, await located(keys), use);
      const heldInputs = keys.filter((_, i) => read[i]!.held).map(k => k.key);
      if (heldInputs.length) info.heldInputs = heldInputs;
      const parts = read.map(({ key, value, held }, i) =>
        held ? `### ${keys[i]!.key}\n${HELD_LEFT_OUT}` : value !== undefined
          ? `### ${key}\n${typeof value === 'string' ? value : JSON.stringify(value, null, 2)}`
          : `### ${key}\n(no such record — do not invent its contents)`);
      prompt += `\n\n---\nINPUT DATA. This is the whole of what you have been given; anything not\nstated here is unknown, and unknown is reported, never filled in.\n\n${parts.join('\n\n')}\n`;
    }
    sent = prompt;

    // op 'image': one picture from the assembled prompt, stored in the owner's storage (private);
    // the answer is the record that names it. The service builds the URL, once.
    if (op === 'image') {
      const r = await inBudgetTurn(work, () => generateForOwner(deps.storage, deps.config, ownerGhii, {
        prompt,
        ...(action.size ? { size: action.size } : {}),
        ...choice, ...caller, models, limit: 'exempt',
      }));
      addSpend(r.usage.costUsd);
      answeredBy(r);
      return landValue({ storage_key: r.storageKey, url: r.fetchUrl, mime_type: r.mime, model: r.model }, r.provenance?.id);
    }

    // An empty answer never reaches here: the transport asks again and then throws with the
    // provider's finish_reason, and that throw is this step's red. `reasoning` goes to the provider
    // as the action wrote it; `uncapped` keeps the owner's max_tokens preference off this call.
    const ask = async () => {
      const answer = await inBudgetTurn(work, () => completeForOwner(deps.storage, deps.config, payerGhii, {
        prompt,
        ...(action.reasoning ? { reasoning: action.reasoning } : {}),
        uncapped: true,
        // In a run whose cap is never passed the call is sent with the output limit its upper bound counted (call-bound.ts).
        ...(boundTokens ? { maxTokens: boundTokens } : {}),
        ...choice, ...caller, models,
      }));
      addSpend(answer.usage?.costUsd);
      answeredBy(answer);
      return answer;
    };
    let r = await ask();

    if (!action.result_to_key) return undefined;
    // Parsed when the step asks for JSON, so a malformed answer fails HERE rather than becoming a
    // string that every downstream reader has to re-parse and none of them validates.
    let value: unknown = r.content;
    if (action.json) {
      // Prose where JSON was asked for is the empty answer's sibling: the model produced something,
      // and none of it is usable. Asked again, bounded, then red with the count.
      let m = jsonIn(r.content);
      for (let attempt = 1; !m && attempt <= JSON_RETRIES; attempt++) {
        logger.warn(`workflow ${workflowId} run ${runId}: ai step "${stepId}" asked for json and got none; attempt ${attempt + 1} of ${JSON_RETRIES + 1}`);
        await mustGoOn(work);
        r = await ask();
        m = jsonIn(r.content);
      }
      if (!m) throw new Error(`ai step asked for json and the answer contained none, ${JSON_RETRIES + 1} attempts`);
      value = JSON.parse(m);
    }
    return landValue(value, r.provenance?.id);
  };

  reportOutcome(fire(),
    write => onPushTerminal(ownerGhii, workflowId, runId, stepId, true, spentUsd, attempt, write, info),
    err => {
      logger.warn(`workflow ${workflowId} run ${runId}: ai step "${stepId}" failed`, { error: String(err) });
      return onPushTerminal(ownerGhii, workflowId, runId, stepId, false, spentUsd, attempt, undefined, { ...info, failure: failureWithoutPrompt(err) });
    },
    `workflow ${workflowId} run ${runId}: ai step "${stepId}"`);
}
