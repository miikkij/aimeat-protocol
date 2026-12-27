/**
 * @file src/services/evals/internal/eval-run.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Run a stored eval set (services/evals-record/eval-sets.ts) against what its target is now,
 *   and score it against the run of the revision before.
 *
 *   WHOSE AI ANSWERS. The node calls no model for an eval. The AI that builds with the skill or the
 *   pack and uses it (Claude Code, Codex, any client over MCP or REST) answers the cases and judges
 *   them on its own model and its own account; the node stores the set, hands out the cases with the
 *   exact text of the revision, grades the words, and keeps the score:
 *
 *     skill   startEvalRun opens a run and answers with the cases and the target's text (a skill's
 *     pack    SKILL.md, a pack's aiDoc). The caller answers every case `repeats` times twice: with the
 *             text as its only instructions, and with nothing, so the score says what the text
 *             changes. finishEvalRun takes the answers and the caller's judge verdicts, and scores.
 *     crew    each case is a crew trial on the agent's own runtime and model (services/crews/ops.ts
 *             crewTryStart), the same run aimeat_crew_try makes. When the set has a `judge`
 *             expectation the run waits for the caller's verdicts on the crew's answers; without one
 *             the node scores it at once.
 *
 *   A judge verdict is recorded as the caller's: the failure reads "judge (the caller's verdict)".
 *   The node never spends the account's AI allowance or the node's provider key on an eval
 *   (wish-eval-runs-answered-by-the-caller-s-own-ai-not-by-the-node). The model calls of the first
 *   build went through the node's provider and let an agent pass its owner's per-agent cap
 *   (secaudit2026nov26, eval-run.ts:ask:ai-call-keyed-by-caller-principal-not-payer).
 *
 *   ONE RUN PER SET AT A TIME. A crew run still collecting trials blocks the next start for up to 15
 *   minutes. A run waiting for the caller blocks nothing: a new start closes it as superseded, so a
 *   caller that went away never locks the set. Every change of the run is made on the set's version.
 *
 *   THE RIGHTS ARE ASKED AGAIN BEFORE EACH TRIAL. The trials go on for minutes after the start was
 *   answered. Before each one the run must still be collecting, the agent that started it must still be
 *   connected and hold what the start asked for (mayGoOn), and the function must be one the caller may
 *   run now (reachableFunction, as a job's function is asked at its run). A run that may not go on ends
 *   as failed and says why. The owner in person has no permission to lose.
 * @structure packRevision(version, aiDoc) · resolveTarget · gradeAnswer(answer, expect, verdicts) ·
 *   startEvalRun(deps, caller, target, opts) · finishEvalRun(deps, caller, target, body) ·
 *   mayGoOn(deps, caller, target, runId, words)
 * @version-history
 *   v2.3.0 — 2026-12-23 — A function the operator switched off is not run by an eval, and the trials end
 *     when the agent that started them is removed or loses a permission the start asked for, or when the
 *     run was closed (security review portion 40, F-6f5083b1be, F-a0ebf7a27e).
 *   v2.2.2 — 2026-12-22 — A run whose account is erased asks for no further trial and writes nothing
 *     (ai/account-watch.ts; security review portion 31).
 *   v2.2.1 — 2026-12-12 — gradeAnswer moves unchanged to grade.ts (an import cycle through ai-functions/internal/plan.ts).
 *   v2.2.0 — 2026-12-12 — Kind `function`: each case runs one of the account's AI functions as the
 *     caller, on the caller's own AI, in the background as a crew's trials do; an answer is its output
 *     as JSON, and an input or answer the schemas refuse fails the case with the reason (AI functions
 *     phase 1). The crew and function trials share collectTrials.
 *   v2.1.0 — 2026-11-27 — A skill is read as the caller's session, not as the account holder in
 *     person: an agent gets no SKILL.md its own reading rules hide (secaudit2026nov26).
 *   v2.0.0 — 2026-11-27 — The caller's own AI answers and judges; the node calls no model. A waiting
 *     run is finished with finishEvalRun; a crew with a judge waits for the caller's verdicts.
 *   v1.1.0 — 2026-11-26 — A pack's revision names a hash of its AI text: the served packs have no
 *     version, so every run read as "unversioned" and none was ever compared with the one before.
 *   v1.0.0 — 2026-11-26 — Initial (wish-stored-eval-sets-for-crews-skills-and-library-packs-scored-p).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { logger } from '../../../utils/logger.js';
import { resolveSkillRef } from '../../skills.js';
import type { SkillAccessor } from '../../skill/types.js';
import type { CallerContext } from '../../caller-context.js';
import { readerFor } from '../../classification/reader.js';
import { getLibraryPacks } from '../../../data/library-packs.js';
import { crewTryStart, crewTryWait, resolveCrewAgent, type CrewCaller } from '../../crews/ops.js';
import { readCrewState } from '../../crews/def-store.js';
import { readFunction } from '../../ai-functions-record/store.js';
import { functionRef, parseFunctionRef, type AiFunctionRecord } from '../../ai-functions-record/definition.js';
import { reachableFunction } from '../../ai-functions/job.js';
import { runAiFunction, FunctionRunError } from '../../ai-functions/run.js';
import { aiCallerOfPrincipal } from '../../ai/caller-context.js';
import { watchAccount } from '../../ai/account-watch.js';
import { saverAuthority } from '../../workflow-authority/trigger-authority.js';
import { uncoveredScopes } from '../../../utils/scope-coverage.js';
import { readEvalSet, RUNS_KEPT, updateEvalSet, type ArmResult, type EvalCase, type EvalRun, type EvalSet, type EvalTarget } from '../../evals-record/eval-sets.js';
import { gradeAnswer } from '../../evals-record/grade.js';

/**
 * A library pack's revision: what the eval measures is its AI text, and the served SDK packs carry
 * no version number, so the revision always names a hash of that text (`text:<12 hex>`), after the
 * version when there is one. A changed text is then a new revision even when nobody bumped a number.
 */
export function packRevision(version: string | undefined, aiDoc: string): string {
  const text = `text:${createHash('sha256').update(aiDoc, 'utf8').digest('hex').slice(0, 12)}`;
  return version ? `${version} ${text}` : text;
}

export interface EvalDeps { storage: Storage; config: AimeatConfig }
/** The account's caller; `session` is the session itself, which a skill is read as (resolveTarget). */
export interface EvalCaller { principal: string; owner: string; ownerGhii: string; scopes: string[]; roles: string[]; session: CallerContext }
export type EvalRefusal = { ok: false; status: number; code: string; message: string };
type Started = { ok: true; status?: number; data: Record<string, unknown> } | EvalRefusal;

/** A crew's answer kept for the caller to judge, cut so the set's one record stays small. */
const PENDING_ANSWER_MAX = 4000;
/** One answer the caller sends; the node reads it for the words and keeps none of it. */
export const ANSWER_MAX = 20_000;
/** A crew run still collecting trials after this long was left by a process that stopped: it no longer blocks. */
const RUN_STALE_MS = 15 * 60_000;

const refuse = (status: number, code: string, message: string): EvalRefusal => ({ ok: false, status, code, message });
const round3 = (n: number) => Math.round(n * 1000) / 1000;

interface Resolved { revision: string; text?: string; crew?: { name: string; doc: Record<string, unknown> }; fn?: AiFunctionRecord }

/**
 * The caller as the skills registry reads it, built as GET /v1/skills/:name builds it (routes/skills.ts
 * accessorOf): the principal, its reader and its session, so an agent meets its own visibility,
 * clearance and AI-label rules. Given only the owner name, the registry read the skill as the account
 * holder in person, and a start handed an agent a SKILL.md those rules hide from it (secaudit2026nov26,
 * eval-run.ts:resolveTarget:skill-read-as-owner-in-person-for-agent-caller).
 */
function skillReaderOf(deps: EvalDeps, caller: EvalCaller): SkillAccessor {
  const s = caller.session;
  return { ownerName: caller.owner, sub: s.auth.sub, gaii: caller.principal, reader: readerFor(deps, s.auth), auth: s.auth, caller: s };
}

/** What the target is now: its revision, and the text or crew a case runs with. Exported for the set's own check. */
export async function resolveTarget(deps: EvalDeps, caller: EvalCaller, target: EvalTarget): Promise<Resolved | EvalRefusal> {
  if (target.kind === 'skill') {
    try {
      const skill = await resolveSkillRef(deps.storage, deps.config, target.name, skillReaderOf(deps, caller));
      const text = skill.fileContents['SKILL.md'];
      if (!text) return refuse(404, 'NOT_FOUND', `The skill ${target.name} has no SKILL.md to evaluate.`);
      return { revision: skill.version, text };
    } catch (err) {
      return refuse(404, 'NOT_FOUND', `No skill ${target.name} this account can read (${(err as Error)?.message ?? 'not found'}).`);
    }
  }
  if (target.kind === 'pack') {
    const pack = getLibraryPacks().find(p => p.id === target.name);
    if (!pack) return refuse(404, 'NOT_FOUND', `No library pack ${target.name} on this node; aimeat_appdev_overview lists them.`);
    return { revision: packRevision(pack.version, pack.aiDoc), text: pack.aiDoc };
  }
  if (target.kind === 'function') {
    // One of the account's own functions, by its name or its id (aifn:<owner>/<name>).
    const name = parseFunctionRef(target.name)?.name ?? target.name;
    const rec = await readFunction(deps.storage, caller.ownerGhii, name);
    if (!rec) return refuse(404, 'NOT_FOUND', `This account has no AI function ${target.name}; aimeat_capabilities_list { source_type: 'ai-function' } lists them.`);
    return { revision: rec.current, fn: rec };
  }
  const crewCaller: CrewCaller = { principal: caller.principal, owner: caller.owner, scopes: caller.scopes, roles: caller.roles, pipeline: 'evals.run' };
  const agent = await resolveCrewAgent(deps, crewCaller, target.name);
  if (!agent.ok) return refuse(agent.status, agent.code, agent.message);
  const state = await readCrewState(deps.storage, agent.agent);
  if (!state.published) return refuse(409, 'NO_PUBLISHED_CREW', `${target.name} has no published crew definition to evaluate; publish one with aimeat_crew_publish.`);
  return { revision: String(state.published.revision), crew: { name: target.name, doc: state.published.doc } };
}

const judgesOf = (c: EvalCase) => c.expect.filter(e => e.kind === 'judge').length;


/** One graded answer: a case, a repeat (1-based), its answer and the verdicts on its judges. */
interface Graded { case: string; repeat: number; answer: string; verdicts: boolean[] }

function scoreArm(set: EvalSet, graded: Graded[]): ArmResult {
  const cases = set.cases.map(c => {
    let passed = 0;
    const failures: string[] = [];
    for (const g of graded.filter(x => x.case === c.id)) {
      const fails = gradeAnswer(g.answer, c.expect, g.verdicts);
      if (fails.length === 0) passed++;
      else if (failures.length < 3) failures.push(fails.join('; '));
    }
    return { id: c.id, passed, of: set.repeats, failures };
  });
  const score = cases.length ? round3(cases.reduce((s, c) => s + c.passed / c.of, 0) / cases.length) : 0;
  return { score, cases };
}

/** The newest finished run of another revision, as the score to compare with. */
function previousOf(runs: EvalRun[], revision: string, score: number): EvalRun['previous'] | undefined {
  const before = runs.find(r => r.status === 'done' && r.revision !== revision && r.with);
  return before?.with ? { revision: before.revision, score: before.with.score, delta: round3(score - before.with.score) } : undefined;
}

class RunConflict extends Error { constructor(readonly refusal: EvalRefusal) { super(refusal.message); } }

/** Change one run on the set's version; `change` gets the live run and answers the new one, or throws RunConflict. */
async function changeRun(
  deps: EvalDeps, caller: EvalCaller, target: EvalTarget, runId: string, change: (live: EvalRun, set: EvalSet) => EvalRun,
): Promise<EvalRun> {
  let out: EvalRun | undefined;
  await updateEvalSet(deps.storage, caller.ownerGhii, target, live => {
    if (!live) throw new RunConflict(refuse(404, 'NO_EVAL_SET', 'The eval set was removed while it ran.'));
    const run = live.runs.find(r => r.id === runId);
    if (!run) throw new RunConflict(refuse(404, 'NO_EVAL_RUN', `There is no run ${runId} of this set; aimeat_eval_get lists its runs.`));
    out = change(run, live);
    return { ...live, runs: live.runs.map(r => (r.id === runId ? out! : r)) };
  });
  return out!;
}

/** What one start asks of the caller and of the crew's runtime. The node itself calls no model. */
function planOf(set: EvalSet, target: EvalTarget, resolved: Resolved) {
  const arms = resolved.text ? 2 : 1;
  const judges = set.cases.reduce((n, c) => n + judgesOf(c), 0);
  const trials = set.repeats * set.cases.length;
  return {
    target, revision: resolved.revision, cases: set.cases.length, repeats: set.repeats, arms,
    answers_to_write: resolved.crew || resolved.fn ? 0 : trials * arms,
    verdicts_to_give: set.repeats * judges * arms,
    crew_trials: resolved.crew ? trials : 0,
    function_trials: resolved.fn ? trials : 0,
    node_model_calls: 0,
    cost: resolved.fn
      // Running the function IS the thing measured, as a crew trial is: each trial is the same run
      // aimeat_capabilities_invoke makes, as you and on your own AI (your role, your model policy,
      // your key, an agent's own cap), never on the node's key for an eval. The cache is not read.
      ? 'Each function trial runs the function as you, on your own AI and key, like a call with aimeat_capabilities_invoke (one or two model calls each); a judge is your own AI\'s verdict.'
      : resolved.crew
        ? 'The node calls no model. Each crew trial runs on the agent\'s own runtime and model; a judge is your own AI\'s verdict.'
        : 'The node calls no model. Your own AI writes every answer and gives every judge verdict, on your own model and account.',
  };
}

const HOW_TO_ANSWER = [
  'For every case and every repeat, write two answers to the prompt, each in a fresh context that sees nothing else of this conversation:',
  '"with": the text above is your only instructions. "without": no instructions at all.',
  'Then read each answer against the case\'s judge rubrics, in the order they stand, and give true (it meets the rubric) or false.',
  'Do not edit an answer to pass: the words are graded by the node as you send them.',
].join(' ');

/**
 * Start a run of the set, or (dryRun) say what it asks. A skill's or pack's run waits for the caller's
 * answers (finishEvalRun); a crew's collects its trials in the background.
 */
export async function startEvalRun(
  deps: EvalDeps, caller: EvalCaller, target: EvalTarget, opts: { dryRun?: boolean } = {},
): Promise<Started> {
  const set = await readEvalSet(deps.storage, caller.ownerGhii, target);
  if (!set) return refuse(404, 'NO_EVAL_SET', `There is no eval set for ${target.kind} ${target.name}: write one with aimeat_eval_set.`);
  const resolved = await resolveTarget(deps, caller, target);
  if ('ok' in resolved) return resolved;
  // A function's trials call a model as the caller, which needs ai:use as every model call does.
  if (resolved.fn && !caller.session.has('ai:use')) {
    return refuse(403, 'SCOPE_DENIED', 'An eval run of an AI function runs the function as you, which makes model calls and needs the permission ai:use.');
  }
  // The set of a function that is switched off can still be written and read; it is not run.
  if (resolved.fn) {
    try {
      await reachableFunction(deps.storage, caller.principal, functionRef(caller.owner, resolved.fn.name));
    } catch (err) {
      if (err instanceof FunctionRunError) return refuse(err.statusCode, err.code, err.message);
      throw err;
    }
  }
  const plan = planOf(set, target, resolved);
  if (opts.dryRun) return { ok: true, data: { dry_run: true, ...plan } };

  const background = !!(resolved.crew || resolved.fn);
  const run: EvalRun = {
    id: `evalrun-${randomBytes(6).toString('hex')}`, at: new Date().toISOString(), by: caller.principal,
    status: background ? 'running' : 'open', revision: resolved.revision, repeats: set.repeats,
    ...(background ? {} : { awaiting: 'answers' as const }),
  };
  try {
    await updateEvalSet(deps.storage, caller.ownerGhii, target, live => {
      if (!live) throw new RunConflict(refuse(404, 'NO_EVAL_SET', `There is no eval set for ${target.kind} ${target.name}.`));
      if (live.runs.some(r => r.status === 'running' && Date.now() - Date.parse(r.at) < RUN_STALE_MS)) {
        throw new RunConflict(refuse(409, 'EVAL_RUNNING', 'The crew\'s trials of this set are going on; read the run with aimeat_eval_get and start the next when it ends.'));
      }
      const now = new Date().toISOString();
      // A run waiting for its caller blocks nothing: the new start closes it, so a caller that went away never locks the set.
      const closed = live.runs.map(r => (r.status === 'open' || r.status === 'running'
        ? { ...r, status: 'failed' as const, error: `Superseded by ${run.id}.`, pending: undefined, awaiting: undefined, finished_at: now }
        : r));
      return { ...live, runs: [run, ...closed].slice(0, RUNS_KEPT) };
    });
  } catch (err) {
    if (err instanceof RunConflict) return err.refusal;
    throw err;
  }

  if (!background) {
    return { ok: true, status: 201, data: {
      run_id: run.id, status: 'open', ...plan,
      text: resolved.text,
      cases: set.cases.map(c => ({ id: c.id, prompt: c.prompt, judges: c.expect.filter(e => e.kind === 'judge').map(e => e.value) })),
      how: HOW_TO_ANSWER,
      send: 'aimeat_eval_run { kind, name, run_id, model, results: [{ case, arm: "with" | "without", repeat: 1..repeats, answer, verdicts: [true|false per judge] }] }, every case, arm and repeat once.',
    } };
  }
  void collectTrials(deps, caller, target, set, resolved, run.id);
  return { ok: true, status: 202, data: { run_id: run.id, status: 'running', ...plan, read: 'aimeat_eval_get shows the run; when it says open, awaiting verdicts, judge the answers it lists and send them with aimeat_eval_run { run_id, results }.' } };
}

/** One crew trial: the crew's answer as text, or its failure as text so the grade fails it. */
async function crewTrialAnswer(deps: EvalDeps, crewCaller: CrewCaller, crew: NonNullable<Resolved['crew']>, prompt: string): Promise<string> {
  const started = await crewTryStart(deps, crewCaller, crew.name, crew.doc, prompt);
  if (!started.ok) throw new Error(`${started.code}: ${started.message}`);
  const done = await crewTryWait(deps, crewCaller, crew.name, started.try_id, started.timeout_ms);
  if (!done.ok) throw new Error(`${done.code}: ${done.message}`);
  return done.status !== 'done' ? `${done.status}: ${String(done.error ?? '')}`
    : typeof done.result === 'string' ? done.result : JSON.stringify(done.result ?? '');
}

/**
 * One function trial: the run's output as JSON text. A case whose prompt is not a JSON object, an
 * input the schema refuses and an answer that misses the output schema are answers that fail the
 * grade, with the reason as their text; a refusal of the AI call itself (no key, a cap) ends the run.
 */
async function functionTrialAnswer(deps: EvalDeps, caller: EvalCaller, rec: AiFunctionRecord, prompt: string): Promise<string> {
  // Switched off or removed since the trial before: refused here as a call is. The record stays the one
  // the run started on, so every trial measures the same revision.
  await reachableFunction(deps.storage, caller.principal, functionRef(caller.owner, rec.name));
  let input: unknown;
  try {
    input = JSON.parse(prompt);
  } catch (err) {
    logger.debug('eval run: a function case prompt is not JSON, so the case fails', { error: String(err) });
    return 'INPUT_SHAPE: the case prompt is not a JSON object';
  }
  try {
    const run = await runAiFunction(deps, { session: caller.session, ai: aiCallerOfPrincipal(caller.principal), aiAllowed: caller.session.has('ai:use') }, rec, input, { version: rec.current, noCache: true });
    return JSON.stringify(run.output);
  } catch (err) {
    if (err instanceof FunctionRunError && (err.code === 'INPUT_SHAPE' || err.code === 'OUTPUT_SHAPE' || err.code === 'INPUT_TOO_LARGE')) {
      return `${err.code}: ${err.message}`;
    }
    throw err;
  }
}

/**
 * May the run ask for one more trial? False when it no longer collects (a new start closed it, or its
 * set was removed). Throws the reason when the agent or access token that started it is gone or lost
 * one of `words`, the permissions the start asked for; the run then ends with that reason.
 */
async function mayGoOn(deps: EvalDeps, caller: EvalCaller, target: EvalTarget, runId: string, words: string[]): Promise<boolean> {
  const live = (await readEvalSet(deps.storage, caller.ownerGhii, target))?.runs.find(r => r.id === runId);
  if (live?.status !== 'running') return false;
  if (!caller.principal.includes('#')) return true; // the owner in person (evalCallerOf admits no app)
  const now = await saverAuthority(deps.storage, { kind: 'agent', id: caller.principal });
  if (now.gone) throw new Error(`${now.name}, which started this run, is no longer connected to the account, so its trials ended.`);
  const missing = uncoveredScopes(now.scopes, words);
  if (missing.length) throw new Error(`${now.name}, which started this run, no longer has the permission ${missing.join(', ')}, so its trials ended.`);
  return true;
}

/** A crew's or a function's trials, one per case and repeat, then the score, or a wait for the caller's verdicts. */
async function collectTrials(deps: EvalDeps, caller: EvalCaller, target: EvalTarget, set: EvalSet, resolved: Resolved, runId: string): Promise<void> {
  const words = resolved.fn ? ['memory:write', 'ai:use'] : ['memory:write'];
  const crewCaller: CrewCaller = { principal: caller.principal, owner: caller.owner, scopes: caller.scopes, roles: caller.roles, pipeline: 'evals.run' };
  const account = watchAccount(deps.storage, caller.ownerGhii);
  try {
    const answers: Graded[] = [];
    for (const c of set.cases) {
      for (let repeat = 1; repeat <= set.repeats; repeat++) {
        await account.mustBeThere();
        if (!await mayGoOn(deps, caller, target, runId, words)) return;
        const answer = resolved.fn
          ? await functionTrialAnswer(deps, caller, resolved.fn, c.prompt)
          : await crewTrialAnswer(deps, crewCaller, resolved.crew!, c.prompt);
        answers.push({ case: c.id, repeat, answer, verdicts: [] });
      }
    }
    const needsJudge = set.cases.some(c => judgesOf(c) > 0);
    await changeRun(deps, caller, target, runId, (live, latest) => {
      if (live.status !== 'running') return live; // superseded while the trials ran
      if (needsJudge) {
        return { ...live, status: 'open', awaiting: 'verdicts', pending: answers.map(a => ({ case: a.case, repeat: a.repeat, answer: a.answer.slice(0, PENDING_ANSWER_MAX) })) };
      }
      const withArm = scoreArm(set, answers);
      const previous = previousOf(latest.runs, live.revision, withArm.score);
      return { ...live, status: 'done', with: withArm, ...(previous ? { previous } : {}), finished_at: new Date().toISOString() };
    });
  } catch (err) {
    if (await account.gone()) { logger.info('eval run ended: the account was removed while its trials ran'); return; }
    logger.warn('eval run failed', { target: `${target.kind}:${target.name}`, error: String(err) });
    await changeRun(deps, caller, target, runId, live => (live.status !== 'running' ? live
      : { ...live, status: 'failed', error: String((err as Error)?.message ?? err).slice(0, 400), finished_at: new Date().toISOString() }))
      .catch(e => logger.warn('eval run: the failure was not recorded', { error: String(e) }));
  }
}

/** Read the caller's results against what the open run awaits: every slot once, nothing else. */
function readResults(set: EvalSet, run: EvalRun, raw: unknown): { ok: true; arms: Record<'with' | 'without', Graded[]> } | EvalRefusal {
  if (!Array.isArray(raw) || raw.length === 0) return refuse(400, 'INVALID_INPUT', 'results is the list of { case, arm, repeat, answer, verdicts }.');
  const answersRun = run.awaiting === 'answers';
  const armNames: Array<'with' | 'without'> = answersRun ? ['with', 'without'] : ['with'];
  const byCase = new Map(set.cases.map(c => [c.id, c]));
  const pending = new Map((run.pending ?? []).map(p => [`${p.case}|${p.repeat}`, p.answer]));
  const seen = new Set<string>();
  const arms: Record<'with' | 'without', Graded[]> = { with: [], without: [] };
  for (const [i, item] of raw.entries()) {
    const r = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const at = `results[${i}]`;
    const c = byCase.get(String(r.case ?? ''));
    if (!c) return refuse(400, 'INVALID_INPUT', `${at}.case is not a case of this set: ${set.cases.map(x => x.id).join(', ')}.`);
    const arm = (r.arm === undefined ? 'with' : r.arm) as 'with' | 'without';
    if (!armNames.includes(arm)) return refuse(400, 'INVALID_INPUT', `${at}.arm is ${armNames.join(' or ')}.`);
    const repeat = Number(r.repeat);
    if (!Number.isInteger(repeat) || repeat < 1 || repeat > run.repeats) return refuse(400, 'INVALID_INPUT', `${at}.repeat is 1 to ${run.repeats}.`);
    const slot = `${c.id}|${arm}|${repeat}`;
    if (seen.has(slot)) return refuse(400, 'INVALID_INPUT', `${at}: case ${c.id}, arm ${arm}, repeat ${repeat} is sent twice.`);
    seen.add(slot);
    const verdicts = r.verdicts === undefined ? [] : r.verdicts;
    if (!Array.isArray(verdicts) || verdicts.length !== judgesOf(c) || verdicts.some(v => typeof v !== 'boolean')) {
      return refuse(400, 'INVALID_INPUT', `${at}.verdicts is ${judgesOf(c)} true or false, one per judge of case ${c.id}, in their order.`);
    }
    let answer: string;
    if (answersRun) {
      if (typeof r.answer !== 'string' || r.answer.length > ANSWER_MAX) return refuse(400, 'INVALID_INPUT', `${at}.answer is the answer your AI wrote, at most ${ANSWER_MAX} characters.`);
      answer = r.answer;
    } else {
      answer = pending.get(`${c.id}|${repeat}`) ?? '';
    }
    arms[arm].push({ case: c.id, repeat, answer, verdicts: verdicts as boolean[] });
  }
  const missing: string[] = [];
  for (const c of set.cases) for (const arm of armNames) for (let k = 1; k <= run.repeats; k++) if (!seen.has(`${c.id}|${arm}|${k}`)) missing.push(`${c.id} ${arm} ${k}`);
  if (missing.length) return refuse(400, 'INVALID_INPUT', `results lacks ${missing.length} of case, arm and repeat: ${missing.slice(0, 10).join('; ')}${missing.length > 10 ? '; …' : ''}.`);
  return { ok: true, arms };
}

/**
 * Finish an open run with the caller's results: the answers (a skill or a pack) or the verdicts on the
 * crew's answers, graded and scored against the revision before. The answers are not kept.
 */
export async function finishEvalRun(deps: EvalDeps, caller: EvalCaller, target: EvalTarget, body: Record<string, unknown>): Promise<Started> {
  const runId = typeof body.run_id === 'string' ? body.run_id : '';
  const model = typeof body.model === 'string' ? body.model.trim().slice(0, 120) : '';
  try {
    const done = await changeRun(deps, caller, target, runId, (live, set) => {
      if (live.status !== 'open') {
        throw new RunConflict(refuse(409, 'EVAL_RUN_NOT_OPEN', `Run ${runId} is ${live.status}${live.error ? ` (${live.error})` : ''}; only a run waiting for answers or verdicts takes results.`));
      }
      const read = readResults(set, live, body.results);
      if (!read.ok) throw new RunConflict(read);
      const withArm = scoreArm(set, read.arms.with);
      const withoutArm = live.awaiting === 'answers' ? scoreArm(set, read.arms.without) : undefined;
      const previous = previousOf(set.runs.filter(r => r.id !== live.id), live.revision, withArm.score);
      return {
        ...live, pending: undefined, awaiting: undefined, status: 'done', with: withArm, ...(withoutArm ? { without: withoutArm } : {}), ...(previous ? { previous } : {}),
        ...(model ? { model } : {}), answered_by: caller.principal, finished_at: new Date().toISOString(),
      };
    });
    return { ok: true, data: { run_id: done.id, status: done.status, revision: done.revision, with: done.with, ...(done.without ? { without: done.without } : {}), ...(done.previous ? { previous: done.previous } : {}) } };
  } catch (err) {
    if (err instanceof RunConflict) return err.refusal;
    throw err;
  }
}
