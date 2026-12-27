/**
 * @file src/services/ai-functions/internal/body-workflow.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An AI function whose body is a workflow of its owner: one run of the saved version
 *   the function is locked to, waited for, and the record at its output key read as the output.
 *
 *   THE RUN IS THE CALLER'S. It starts with the caller's principal as its starter, so every step
 *   costs the caller the word its own door costs (step-authority.ts, inside startRun) and is asked
 *   again before it is dispatched (dispatch-authority.ts). Phase 2 runs a workflow body only for a
 *   caller acting in the function owner's account (run.ts asks it first): running another account's
 *   workflow in its owner's name is phase 3.
 *
 *   THE INPUT becomes the run's variables: each top-level field the workflow declares as a variable
 *   is that variable (a string as it is, anything else as JSON), and a declared variable `input` is
 *   the whole input as JSON. A dry run is a sandbox run: its steps write under `wf-test.<run>.`.
 *
 *   THE CHAIN rides on the run (run.fnChain), so a function step inside the workflow is held to the
 *   function's lock, its declared calls, the chain's depth, ceiling and deadline. What the run's own
 *   steps cost is added to the chain when it ends; a function step dispatched in this process adds
 *   its cost as it runs, and the run's total is counted without it twice (spentUsd counts steps).
 * @structure runWorkflowBody
 * @version-history
 *   v1.1.2 — 2026-12-23 — A run cancelled at the time limit adds what its steps cost to the chain (security review portion 39).
 *   v1.1.1 — 2026-12-22 — The input never gives the value of `run`, which names the output key (security
 *     review portion 33, F-49c2090a6c).
 *   v1.1.0 — 2026-12-12 — `who.narrow`: in the owner's name, the run starts with only the words the owner gave the function (phase 3).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { nodeContext } from '../../node/context.js';
import { getDefVersion } from '../../workflow-record/def-versions.js';
import { awaitRunEnd } from '../../workflow-authority/run-end.js';
import { template } from '../../workflow-authority/engine-util.js';
import { spentUsd } from '../../workflow-record/spent.js';
import { readRun } from '../../workflow-authority/run-store.js';
import type { WorkflowRun } from '../../../models/workflow-schemas.js';
import { principalActor } from '../../publish-requests/actors.js';
import { principalKindOf } from '../../caller-facts.js';
import { agentSessionCaller } from '../../caller-context.js';
import { FunctionRunError } from '../../ai-functions-record/run-error.js';
import { addSpend, chainRef, registerChain, releaseChain, type RunChain } from '../chain.js';
import type { AiFunctionDefinition } from '../../ai-functions-record/definition.js';

type WorkflowBody = Extract<AiFunctionDefinition['body'], { kind: 'workflow' }>;

/**
 * The input's fields as run variables: strings as they are, anything else as JSON, and `input` as the
 * whole input. `run` is never the caller's: the output key is made from it, so a workflow that declares a
 * variable of that name gets a value of the node's own, and no caller names the key of another run.
 */
function varsOf(input: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(input)) out[k] = typeof v === 'string' ? v : JSON.stringify(v);
  out.input = JSON.stringify(input);
  out.run = randomUUID();
  return out;
}

/** The output object a run left at its output key: a record whose value is the object, or JSON text of one. */
function outputOf(value: unknown): Record<string, unknown> | null {
  let v = value;
  if (typeof v === 'string') {
    const t = v.trim().replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '');
    try {
      v = JSON.parse(t);
    } catch (err) {
      logger.debug('ai-function workflow body: the output key holds text that is not JSON', { error: String(err) });
      return null;
    }
  }
  return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

/** Add to the chain what the run's steps cost, beside what its function steps added as they ran here. Answers the run's whole cost. */
function countRun(chain: RunChain, run: WorkflowRun): number {
  const ownCost = spentUsd(run);
  const fnSteps = run.defSnapshot.steps.filter(s => s.action?.kind === 'function').reduce((sum, s) => sum + (run.steps[s.id]?.costUsd ?? 0), 0);
  addSpend(chain, Math.max(0, ownCost - fnSteps));
  return ownCost;
}

export async function runWorkflowBody(
  deps: { storage: Storage; config: AimeatConfig },
  who: { principal: string; ownerGhii: string; narrow?: string[] },
  ref: string,
  body: WorkflowBody,
  input: Record<string, unknown>,
  chain: RunChain,
): Promise<{ output: Record<string, unknown>; runId: string; costUsd: number }> {
  const { storage, config } = deps;
  const engine = nodeContext().workflow;
  if (!engine) throw new FunctionRunError('WORKFLOW_ENGINE_OFF', 503, 'The workflow engine is not running on this node, so a function whose body is a workflow cannot run now.');
  const owner = who.ownerGhii;
  const ownerName = localAccountName(owner);
  const def = await getDefVersion(storage, owner, body.workflow, body.version);
  if (!def) {
    throw new FunctionRunError('WORKFLOW_VERSION_GONE', 409,
      `Version ${body.version} of the workflow ${body.workflow} that ${ref} runs is not kept any more. Publish the function with a version of the workflow that is kept.`);
  }
  // In the owner's name (runAs owner): the owner's account with only the words the owner gave the
  // function, as an agent of the owner holds its own; the run's steps cost them as they cost an agent.
  const caller = who.narrow
    ? (() => {
      // The caller object an agent of the owner's account with these words has (caller-context.ts).
      const c = agentSessionCaller(who.ownerGhii, ownerName, who.narrow, config.nodeId, storage);
      return { roles: [...c.roles], scopes: [...c.scopes], principal: who.ownerGhii, narrowedOwner: true };
    })()
    : await (async () => {
      const kind = principalKindOf(who.principal);
      const actor = await principalActor(storage, config.nodeId, ownerName, { kind: kind === 'person' ? 'owner' : kind === 'eco' ? 'ecosystem' : 'agent', id: who.principal });
      return { roles: [...actor.caller.roles], scopes: [...actor.caller.scopes], principal: actor.caller.principal };
    })();

  registerChain(chain);
  try {
    const started = await engine.startRun(owner, ownerName, body.workflow, {
      mode: chain.dryRun ? 'full-sandbox' : 'full-live', vars: varsOf(input), caller,
      pinned: { def, version: body.version }, fnChain: chainRef(chain),
    });
    if ('error' in started) {
      throw new FunctionRunError(started.denied ? 'SCOPE_DENIED' : 'WORKFLOW_NOT_STARTED', started.denied ? 403 : 409,
        `The workflow ${body.workflow} of ${ref} did not start: ${started.error.join('; ')}`, started.denied ? { needed: started.denied.needed } : undefined);
    }
    if (started.skipped) throw new FunctionRunError('WORKFLOW_NOT_STARTED', 409, `The workflow ${body.workflow} of ${ref} did not start: ${started.refused ?? 'it was skipped'}.`);
    const run = await awaitRunEnd(storage, owner, body.workflow, started.runId, chain.deadline);
    if (!run) {
      await engine.cancelRun(owner, body.workflow, started.runId)
        .catch(err => logger.warn('ai-function workflow body: the run past its time limit was not cancelled', { runId: started.runId, error: String(err) }));
      // What its steps cost until then was paid all the same.
      const cut = await readRun(storage, owner, body.workflow, started.runId);
      if (cut) countRun(chain, cut);
      throw new FunctionRunError('FUNCTION_TIMEOUT', 504, `The workflow run ${started.runId} of ${ref} did not end inside the function's time limit (limits.timeoutMs), so it was cancelled.`);
    }
    const ownCost = countRun(chain, run);
    if (run.status !== 'done') {
      throw new FunctionRunError('WORKFLOW_RUN_FAILED', 502, `The workflow run ${run.runId} of ${ref} ended ${run.status}${run.reason ? `: ${run.reason}` : ''}.`, { run_id: run.runId, status: run.status });
    }
    const key = `${run.keyPrefix}${template(body.outputKey, run.vars ?? {})}`;
    const rec = await storage.getMemory(owner, key);
    const output = rec ? outputOf(rec.value) : null;
    if (!output) {
      throw new FunctionRunError('OUTPUT_SHAPE', 502, `The workflow run ${run.runId} of ${ref} ended without a JSON object at its output key ${key}.`, { run_id: run.runId });
    }
    return { output, runId: run.runId, costUsd: ownCost };
  } finally {
    releaseChain(chain);
  }
}
