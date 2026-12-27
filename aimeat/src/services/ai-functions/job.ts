/**
 * @file src/services/ai-functions/job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An AI function run as a background AI job: POST /v1/ai/jobs and aimeat_ai_job_start
 *   with `function: { id, version?, input }`. The job queues, runs later, and writes the function's
 *   output object to the job's result key, as any job does.
 *
 *   THE SAME RUN AS A CALL. The job's run is runAiFunction with the job's starter as the caller: the
 *   principal that started the job (functionJobPrincipal), wherever the job and its result are kept,
 *   paid as POST /v1/ai/complete pays for that principal, under the starter's rules as the owner's
 *   model policy reads them (starter.ts jobCaller). The version is pinned when the job starts, so a version
 *   published while the job waits does not change what it runs.
 *
 *   REACH, TWICE. The function must be callable by the job's principal when the job starts and again
 *   when it runs: a function its owner made private, removed or replaced meanwhile is refused at the
 *   run, as a revoked grant is refused before a workflow's next step. There is no operator pass here:
 *   an operator runs another person's private function through the invoke route, which writes the
 *   operator trail.
 * @structure AiJobFunction · functionJobPrincipal(job) · startFunctionJob(storage, principal, spec, via?) ·
 *   runFunctionJob(deps, job, ai, ended?)
 * @version-history
 *   v1.2.0 — 2026-12-22 — A job runs as its starter, not as the account its result is kept in: a workflow body
 *     ran with every permission of the owner. The app of the starter's grant reaches a function bound to it
 *     (security review portion 33, C1 and C4).
 *   v1.1.2 — 2026-12-22 — A call the budget has no room for beside the calls in flight ends the run with that refusal, and the job service makes it again (security review portion 31, round 5).
 *   v1.1.1 — 2026-12-22 — A job waits for the account's calls in flight when only they hold the daily budget (ai/budget-hold.ts; security review portion 31).
 *   v1.1.0 — 2026-12-12 — reachableFunction asks the function's own rule (reach.ts): grants, a binding, bound use only (phase 3).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 1).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AiCallerContext } from '../ai/caller-context.js';
import { principalCaller } from '../caller-facts.js';
import { ownerGhiiOf } from '../../utils/gaii.js';
import { serviceAsk } from '../permission-ask.js';
import { loadFunctionForRow } from '../ai-functions-record/store.js';
import { functionAdmits, type FunctionVia } from './reach.js';
import { assertFunctionInput, pickVersion, runAiFunction, FunctionRunError, type FunctionRunResult } from './run.js';
import type { AiFunctionRecord } from '../ai-functions-record/definition.js';

/** What a job record keeps of the function it runs. */
export interface AiJobFunction {
  /** The capability id, `aifn:<owner>/<name>`. */
  id: string;
  /** Pinned at the start: the caller's pin, else the current version then. */
  version: string;
  input: Record<string, unknown>;
}

/** The function behind `id` when `principal` may run it, or the refusal a call would get. Shared by every caller that is not a door. */
export async function reachableFunction(
  storage: Storage, principal: string, id: string, via: Omit<FunctionVia, 'identity'> = {},
): Promise<AiFunctionRecord> {
  const cap = await storage.getCapability(id);
  // A private function of another account answers as a missing id, as the invoke route does; its
  // grants and bindings decide as on the route (reach.ts).
  if (!cap || cap.source.type !== 'ai-function') throw new FunctionRunError('NOT_FOUND', 404, `No AI function ${id} that this caller may run.`);
  const rec = await loadFunctionForRow(storage, cap);
  const admit = await functionAdmits(storage, cap, { identity: principal, ...via }, 'invoke', rec);
  if (admit === 'bound-only') {
    throw new FunctionRunError('FUNCTION_BOUND_USE_ONLY', 403, `${id} runs only through the app or the workflow it is bound to; its author did not allow calling it directly.`);
  }
  if (!admit) throw new FunctionRunError('NOT_FOUND', 404, `No AI function ${id} that this caller may run.`);
  if (cap.operatorOverride?.disabled || cap.status === 'disabled') {
    throw new FunctionRunError('CAPABILITY_GONE', 410, `The AI function ${id} is no longer available.`);
  }
  if (!rec) throw new FunctionRunError('NOT_FOUND', 404, `The function behind ${id} is gone.`);
  return rec;
}

/** What a job record says of its starter that a function run reads (ai-jobs/types.ts AiJobStartedBy). */
type FunctionJobStarter = { principal: string; app?: string; federated?: boolean };

/**
 * The principal a job's function runs as: whoever started the job. `owner` is where the job and its
 * result are kept, and for an agent's job in the account's space that is the account itself, so
 * running as it gave the agent every permission of the owner. A job with no starter recorded, from
 * before starters were kept, runs as its owner.
 */
export function functionJobPrincipal(job: { owner: string; started_by?: FunctionJobStarter }): string {
  return job.started_by?.principal ?? job.owner;
}

/**
 * The function part of a job or a schedule about to be stored: reachable, the version kept, the input
 * accepted. `via.app` is the app the starter's grant names, never a body field, so a function bound to
 * that app is reached as on a direct call.
 */
export async function startFunctionJob(
  storage: Storage, principal: string, spec: { id?: unknown; version?: unknown; input?: unknown }, via: { app?: string | null } = {},
): Promise<AiJobFunction> {
  if (typeof spec.id !== 'string' || !spec.id) throw new FunctionRunError('INVALID_BODY', 400, 'function.id is the AI function\'s id, aifn:<owner>/<name>.');
  if (spec.version !== undefined && typeof spec.version !== 'string') throw new FunctionRunError('INVALID_BODY', 400, 'function.version is a version string, MAJOR.MINOR.PATCH.');
  const rec = await reachableFunction(storage, principal, spec.id, { app: via.app ?? null });
  const def = pickVersion(rec, spec.version as string | undefined);
  const input = assertFunctionInput(def, spec.id, spec.input);
  return { id: spec.id, version: def.version, input };
}

/**
 * A refusal for a permission the job's agent does not hold also says where its owner gives it, as the
 * tool surface says it for a direct call: nobody is in the conversation when the job runs.
 */
function withAllowAddress(err: unknown, principal: string, baseUrl: string): unknown {
  if (!(err instanceof FunctionRunError) || err.code !== 'SCOPE_DENIED') return err;
  const needed = err.details?.needed ?? (err.details?.required ? [err.details.required] : []);
  const words = Array.isArray(needed) ? needed.filter((w): w is string => typeof w === 'string') : [];
  const ask = words.length ? serviceAsk(principal, words, baseUrl) : null;
  return ask ? new FunctionRunError(err.code, err.statusCode, `${err.message} ${ask.text}`, err.details) : err;
}

/** Run the job's function as the job's starter. The job's own cache rules: a job reads the cache as a call does. */
export async function runFunctionJob(
  deps: { storage: Storage; config: AimeatConfig },
  job: { owner: string; function: AiJobFunction; started_by?: FunctionJobStarter },
  ai: AiCallerContext,
  /** Has the job ended? The job service makes the run again when a call in flight ends, and nothing more
   *  is asked for a job that was cancelled meanwhile (ai/budget-hold.ts). */
  ended: () => Promise<boolean> = async () => false,
): Promise<FunctionRunResult> {
  const principal = functionJobPrincipal(job);
  const rec = await reachableFunction(deps.storage, principal, job.function.id, { app: job.started_by?.app ?? null });
  const session = {
    principal,
    ownerGhii: ownerGhiiOf(job.owner),
    payer: principalCaller(principal).payer,
    visitor: !!job.started_by?.federated,
    anonymous: false,
  };
  try {
    // The job's start held ai:use and took the AI call turn (POST /v1/ai/jobs, aimeat_ai_job_start).
    return await runAiFunction(deps, { session, ai, aiAllowed: true }, rec, job.function.input, { version: job.function.version, limit: 'exempt', whenHeld: { how: 'throw', ended } });
  } catch (err) {
    throw withAllowAddress(err, principal, deps.config.baseUrl);
  }
}
