/**
 * @file src/services/ai-functions/chain.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The context one call of an AI function carries into the functions its body calls:
 *   how deep it is, the path above it (a cycle is refused), the version locks of every function on
 *   the path, the cost the whole chain has spent against the lowest ceiling on the path, the deadline,
 *   whether it is a dry run, and the trace every function of the chain adds a line to.
 *
 *   THE LOCK THAT WINS is the nearest function's: a function's `calls` names the version of each
 *   function its body calls, and that version runs whatever a workflow step inside the body pinned.
 *   An update plan's override wins over every lock, because it is the test of a new version.
 *
 *   A BODY CALLS ONLY WHAT IT DECLARED. Inside a function's body, a call to a function that the
 *   function's `calls` does not name is refused (CALL_NOT_DECLARED), so the dependencies the card
 *   shows are the ones that run, and an update plan finds every function a new version reaches.
 *
 *   ACROSS A WORKFLOW RUN the chain rides on the run record (run.fnChain): its id names the live
 *   chain in this process, and a snapshot of everything but the shared spend and trace stands in
 *   when the run's step is dispatched in another process. Such a step's cost is then counted by the
 *   run, which the function adds to the chain when the run ends.
 * @structure RunChain · TraceEntry · topChain · enterCall · bodyChainOf · addSpend · chainRef ·
 *   chainFromRef · registerChain · releaseChain
 * @usage
 *   const chain = opts.chain ?? topChain({ dryRun });
 *   const version = enterCall(chain, ref, opts.version);        // throws a FunctionRunError
 *   const inner = bodyChainOf(chain, ref, def);                 // what the body's own calls see
 * @version-history
 *   v1.0.2 — 2026-12-22 — Each body's chain has its own id, so an inner workflow body no longer resets the
 *     cost ceiling of the outer one (security review portion 33, F-aefb3bf138).
 *   v1.0.1 — 2026-12-22 — `ended`: whether the work the chain was started for has ended (security review portion 31, round 5).
 *   v1.0.0 — 2026-12-12 — Initial (AI functions phase 2).
 */
import { randomUUID } from 'node:crypto';
import { FunctionRunError } from '../ai-functions-record/run-error.js';
import type { AiFunctionDefinition } from '../ai-functions-record/definition.js';
import type { WorkflowRunFunctionChain } from '../../models/workflow-function-step.js';

/** One line of a run's trace: one function of the chain. */
export interface TraceEntry {
  function: string;
  version: string;
  /** 0 for the function called first. */
  depth: number;
  /** 'hidden': a closed function, to a caller outside its owner's side, as its model is. */
  body: 'prompt' | 'workflow' | 'extension' | 'hidden';
  model?: string;
  cached?: boolean;
  modelCalls: number;
  costUsd: number;
  ms: number;
  /** The names of the input fields the model was given, never their values. */
  fieldsSent?: string[];
  /** A dry run only, for the function owner's side: the messages the model got. */
  sent?: { system: string; user: string };
  /** The workflow run a workflow body made. */
  runId?: string;
  /** The refusal or failure that ended this function, as its code. */
  error?: string;
}

export interface RunChain {
  /** This process's handle for the live chain, which a workflow run names. */
  id: string;
  depth: number;
  /** The functions above, top first. */
  path: string[];
  /** ref → version: the nearest function's lock wins. */
  locks: Record<string, string>;
  /** The refs the calling function declared in `calls`; null at the top, where any function may be called. */
  declared: string[] | null;
  /** How many more functions deep the chain may go. */
  remainingDepth: number;
  /** Shared by every function of the chain. */
  spent: { usd: number };
  ceilingUsd?: number;
  /** Epoch milliseconds. */
  deadline: number;
  dryRun: boolean;
  /** Shared by every function of the chain. */
  trace: TraceEntry[];
  /** An update plan's test: these versions run whatever any lock says. */
  override?: Record<string, string>;
  /** Has the work the first function was called for ended (a workflow step, a job, a schedule)? A step of
   *  a workflow body that waits for the daily budget asks it (workflow/internal/step-work.ts). In this process only. */
  ended?: () => Promise<boolean>;
}

/** What a workflow run keeps of the chain that started it (the run record's `fnChain`). */
export type RunChainRef = WorkflowRunFunctionChain;

/** The chain of a call made from outside any function: a door, an AI job, a schedule, a workflow step. */
export function topChain(opts: { dryRun?: boolean; override?: Record<string, string>; timeoutMs?: number } = {}): RunChain {
  return {
    id: randomUUID(), depth: 0, path: [], locks: {}, declared: null, remainingDepth: Number.POSITIVE_INFINITY,
    spent: { usd: 0 }, deadline: Date.now() + (opts.timeoutMs ?? 300_000), dryRun: !!opts.dryRun, trace: [],
    ...(opts.override ? { override: opts.override } : {}),
  };
}

/**
 * Enter a call of `ref` in `chain`: the version that runs, or the refusal. `asked` is the version
 * the caller or a workflow step pinned; a lock on the path, and an update plan's override, win over it.
 */
export function enterCall(chain: RunChain, ref: string, asked?: string): string | undefined {
  if (chain.declared && !chain.declared.includes(ref)) {
    throw new FunctionRunError('CALL_NOT_DECLARED', 409,
      `${chain.path[chain.path.length - 1] ?? 'The function'} calls ${ref}, which its calls do not name. Add { function: "${ref}", version } to its calls and publish it: a function calls only what it declares.`);
  }
  if (chain.path.includes(ref)) {
    throw new FunctionRunError('FUNCTION_CYCLE', 409, `${ref} is already running higher in this chain (${[...chain.path, ref].join(' → ')}). A function never calls itself through others.`);
  }
  if (chain.remainingDepth < 1 && chain.depth > 0) {
    throw new FunctionRunError('DEPTH_EXCEEDED', 409, `The chain ${[...chain.path, ref].join(' → ')} goes deeper than a function on it allows (limits.maxDepth).`);
  }
  if (Date.now() > chain.deadline) {
    throw new FunctionRunError('FUNCTION_TIMEOUT', 504, `The run passed its time limit before ${ref} started (limits.timeoutMs).`);
  }
  assertUnderCeiling(chain, ref);
  return chain.override?.[ref] ?? chain.locks[ref] ?? asked;
}

/** The chain the body of `ref` (at `def`) gives the calls it makes. */
export function bodyChainOf(chain: RunChain, ref: string, def: AiFunctionDefinition): RunChain {
  const locks = { ...chain.locks };
  for (const c of def.calls) locks[c.function] = c.version;
  const ceilings = [chain.ceilingUsd, def.limits.maxCostUsdPerRun].filter((x): x is number => typeof x === 'number');
  return {
    ...chain,
    // A handle of its own: an inner body that ended would otherwise take the outer body's live chain
    // away with it, and the outer run's later steps would count their spend from its start again. The
    // spend and the trace stay the shared objects.
    id: randomUUID(),
    depth: chain.depth + 1,
    path: [...chain.path, ref],
    locks,
    declared: def.calls.map(c => c.function),
    remainingDepth: Math.min(chain.remainingDepth - (chain.depth > 0 ? 1 : 0), def.limits.maxDepth),
    ...(ceilings.length ? { ceilingUsd: Math.min(...ceilings) } : {}),
    deadline: Math.min(chain.deadline, Date.now() + def.limits.timeoutMs),
  };
}

function assertUnderCeiling(chain: RunChain, ref: string): void {
  if (chain.ceilingUsd !== undefined && chain.spent.usd >= chain.ceilingUsd) {
    throw new FunctionRunError('COST_CEILING', 409,
      `The chain has spent ${chain.spent.usd.toFixed(4)} USD, its ceiling is ${chain.ceilingUsd} USD (limits.maxCostUsdPerRun), so ${ref} does not run.`);
  }
}

/** Count what one model call or one run cost against the chain. */
export function addSpend(chain: RunChain, usd: number): void {
  if (Number.isFinite(usd) && usd > 0) chain.spent.usd += usd;
}

// ── across a workflow run ────────────────────────────────────────────────────────────────
// The live chain a workflow body's run belongs to, found again by its id when the run's function
// step is dispatched in this process. An entry lives only while the body's run does.
// process-local: a step dispatched in a second process rebuilds the chain from the run's snapshot, so its spend and trace lines stay in that run's own cost
const LIVE = new Map<string, RunChain>();

export function registerChain(chain: RunChain): void { LIVE.set(chain.id, chain); }
export function releaseChain(chain: RunChain): void { LIVE.delete(chain.id); }

/** What a workflow run keeps of a chain. */
export function chainRef(chain: RunChain): RunChainRef {
  return {
    id: chain.id, depth: chain.depth, path: chain.path, locks: chain.locks, declared: chain.declared,
    remainingDepth: Number.isFinite(chain.remainingDepth) ? chain.remainingDepth : 99,
    ...(chain.ceilingUsd !== undefined ? { ceilingUsd: chain.ceilingUsd } : {}),
    spentAtStartUsd: chain.spent.usd, deadline: chain.deadline, dryRun: chain.dryRun,
    ...(chain.override ? { override: chain.override } : {}),
  };
}

/** The live chain a run names, or one rebuilt from its snapshot, whose spend and trace are its own. */
export function chainFromRef(ref: RunChainRef): RunChain {
  const live = LIVE.get(ref.id);
  if (live) return live;
  return {
    id: ref.id, depth: ref.depth, path: ref.path, locks: ref.locks, declared: ref.declared, remainingDepth: ref.remainingDepth,
    spent: { usd: ref.spentAtStartUsd }, ...(ref.ceilingUsd !== undefined ? { ceilingUsd: ref.ceilingUsd } : {}),
    deadline: ref.deadline, dryRun: ref.dryRun, trace: [], ...(ref.override ? { override: ref.override } : {}),
  };
}
