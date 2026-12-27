/**
 * @file src/services/workflow/internal/tree-ledger.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a tree of sub-workflows spends on AI, in ONE record on its root run's row (WorkflowRun.treeLedger,
 *   models/workflow-subflow.ts WorkflowTreeLedger), written only here and only with compare-and-set on the row's
 *   version (security review of landing L5, finding 2). The root's maxCostUsd covers the whole tree:
 *
 *   - ADMISSION. A run's own admission (run-cost.ts admitAiStep) marks the calls it wants to start; treeAdmit then
 *     holds each of them in the ledger, in one compare-and-set, only when what the tree spent and holds and the call
 *     fit the root's cap. A call is held at the larger of its own estimate and the dearest call the tree has paid so
 *     far; until a first call has answered, one call goes alone to learn the price. A call that does not fit loses its
 *     mark and is not started, and its run is noted as waiting for room.
 *   - ANSWER. treeAnswered gives the call's hold back and adds what it cost; treeRelease gives back every hold of a
 *     run whose calls ended with the process. Both hand back the waiting runs, which the engine passes again.
 *   - READ. treeCostOf puts into WorkflowRun.treeCost what the rest of the tree spent and holds (run-cost.ts counts it)
 *     and what other runs hold now, so a run waits for room another run's answer gives back instead of stopping.
 *
 *   The ledger is read from one row, never by summing the tree's runs, so its size does not matter. A run's own save
 *   (run-store.ts saveRun) keeps the ledger the row holds and never writes its own copy. A tree whose root has no cap
 *   keeps no ledger: nothing is held and nothing is refused, as before.
 *   - JUDGE. A judge call of an `llm` leaf in any run of the tree is held the same way (treeJudgeHold, from
 *     cost-guards.ts admitJudgeCall) and settled with its real cost (treeJudgeAnswered); one that does not fit
 *     follows the run's on_cost_limit.
 * @structure RootRef · rootOf · updateLedger · treeCostOf · treeAdmit · treeAnswered · treeJudgeHold ·
 *   treeJudgeAnswered · treeRelease
 * @usage const refused = await treeAdmit(storage, ownerGhii, run);   // after admitAiStep, before the dispatch
 * @version-history
 *   v1.1.0 -- 2026-12-09 -- Judge calls are held against the tree's record too (treeJudgeHold, treeJudgeAnswered).
 *   v1.0.0 -- 2026-12-09 -- Initial (security review of landing L5, finding 2).
 */
import type { Storage } from '../../../storage/interface.js';
import type { WorkflowRun } from '../../../models/workflow-schemas.js';
import type { WorkflowRunTreeCost, WorkflowTreeLedger } from '../../../models/workflow-subflow.js';
import { hasRunTable } from '../../workflow-authority/run-store.js';
import { admitAiStep, ownCapUsd, spendsAi } from '../run-cost.js';

/** The root run of a tree: where its ledger is. */
export interface RootRef { holderGhii: string; workflowId: string; runId: string }

/** How many times a compare-and-set reads again after another writer was first. */
const TRIES = 12;
const EPS = 1e-9;
const amount = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) && v > 0 ? v : 0);

/** The root of the run's tree, or null for a run in no tree (no parent, and no sub-workflow step of its own). */
export function rootOf(ownerGhii: string, run: WorkflowRun): RootRef | null {
  if (run.parent) return run.parent.root;
  return run.defSnapshot?.steps?.some(s => s.action?.kind === 'workflow') ? { holderGhii: ownerGhii, workflowId: run.workflowId, runId: run.runId } : null;
}

const fresh = (root: WorkflowRun): WorkflowTreeLedger => ({ capUsd: ownCapUsd(root), spentUsd: 0, heldUsd: 0, holds: {}, waiters: [] });

/**
 * Change the tree's ledger on the root's row: `edit` gets a copy and returns it changed, or null to write nothing.
 * The root's cap is read from the root as it is stored, so a raise at the root reaches every run. Returns the ledger
 * as written (or as read when nothing was written), or null when the root is gone or the tree has no cap.
 */
export async function updateLedger(storage: Storage, root: RootRef, edit: (l: WorkflowTreeLedger) => WorkflowTreeLedger | null): Promise<WorkflowTreeLedger | null> {
  if (!hasRunTable(storage)) return null;
  for (let i = 0; i < TRIES; i++) {
    const row = await storage.getWorkflowRun(root.holderGhii, root.runId, root.workflowId);
    if (!row) return null;
    const value = row.value as unknown as WorkflowRun;
    const base = value.treeLedger ? { ...value.treeLedger, holds: { ...value.treeLedger.holds }, waiters: [...(value.treeLedger.waiters ?? [])] } : fresh(value);
    base.capUsd = ownCapUsd(value);
    if (base.capUsd === null) return null;
    const next = edit(base);
    if (!next) return base;
    const at = new Date().toISOString();
    if (await storage.putWorkflowRun({ ...row, value: { ...value, treeLedger: next } as unknown as Record<string, unknown>, version: row.version + 1, updatedAt: at }, row.version)) return next;
  }
  throw new Error(`workflow run ${root.runId}: the tree's spend record could not be written, another writer changed it ${TRIES} times`);
}

const keyOf = (runId: string, stepId: string, call: number, branch?: number): string => `${runId}|${stepId}|${call}|${branch ?? ''}`;
const waiterOf = (ownerGhii: string, run: WorkflowRun): string => `${ownerGhii}|${run.workflowId}|${run.runId}`;

/** What this run holds in the ledger, and what it has paid that the ledger counts (its ai steps' costs). */
function ownShare(l: WorkflowTreeLedger, run: WorkflowRun): { held: number; spent: number } {
  let held = 0;
  for (const [k, v] of Object.entries(l.holds)) if (k.startsWith(`${run.runId}|`)) held += v;
  // The run's judge calls are counted in the ledger as well (treeJudgeAnswered).
  let spent = amount(run.signalCostUsd);
  for (const s of run.defSnapshot.steps) if (spendsAi(s)) spent += amount(run.steps[s.id]?.costUsd);
  return { held, spent };
}

function costView(l: WorkflowTreeLedger, run: WorkflowRun): WorkflowRunTreeCost {
  const own = ownShare(l, run);
  return {
    extraUsd: Math.max(0, l.spentUsd + l.heldUsd - own.held - own.spent),
    capUsd: l.capUsd, heldElsewhereUsd: Math.max(0, l.heldUsd - own.held), at: new Date().toISOString(),
  };
}

/** The tree's spend as this run's admission counts it (run-cost.ts), read from the ledger; undefined outside a capped tree. */
export async function treeCostOf(storage: Storage, ownerGhii: string, run: WorkflowRun): Promise<WorkflowRunTreeCost | undefined> {
  const root = rootOf(ownerGhii, run);
  if (!root) return undefined;
  const l = await updateLedger(storage, root, () => null);
  return l ? costView(l, run) : undefined;
}

/**
 * Hold, in one compare-and-set, every call the run's ai steps marked open (admitAiStep) that the ledger does not hold
 * yet. A call that does not fit loses its mark and is not started. Returns the ids of the steps none of whose new
 * calls got room; the run's treeCost is set from the ledger as written. `waitingStep`: the run's own admission said
 * this step waits; it is returned as refused, and the run is noted to be passed again when room comes back.
 */
export async function treeAdmit(storage: Storage, ownerGhii: string, run: WorkflowRun, waitingStep?: string): Promise<Set<string>> {
  const refused = new Set<string>(waitingStep ? [waitingStep] : []);
  const root = rootOf(ownerGhii, run);
  if (!root) return refused;
  // The run's own admission already said wait: no call to hold, but while other runs hold room the run waits for it,
  // so it is noted to be passed again when an answer gives room back.
  if (waitingStep) {
    const l = await updateLedger(storage, root, (led) => {
      if (led.heldUsd <= EPS || led.waiters.includes(waiterOf(ownerGhii, run))) return null;
      led.waiters.push(waiterOf(ownerGhii, run));
      return led;
    });
    if (!l) return refused;
    // Asked again on what the ledger holds now: the pass's own reading may be older than an answer that gave room back.
    run.treeCost = costView(l, run);
    if (admitAiStep(run, waitingStep) !== 'start') return refused;
    refused.delete(waitingStep);
  }
  const asked: Array<{ key: string; stepId: string; usd: number; attempt: number; branch?: number; bounded: boolean }> = [];
  for (const s of run.defSnapshot.steps) {
    if (!spendsAi(s)) continue;
    // A call held at its upper bound (call-bound.ts) needs no probe to learn its price.
    const bounded = amount(run.steps[s.id]?.upperBoundUsd) > 0;
    for (const c of run.steps[s.id]?.openCalls ?? []) asked.push({ key: keyOf(run.runId, s.id, c.attempt, c.branch), stepId: s.id, usd: amount(c.reservedUsd), attempt: c.attempt, ...(c.branch !== undefined ? { branch: c.branch } : {}), bounded });
  }
  let rejected: typeof asked = [];
  const l = await updateLedger(storage, root, (led) => {
    rejected = [];
    let changed = false;
    for (const a of asked) {
      if (Object.hasOwn(led.holds, a.key)) continue;
      const need = Math.max(a.usd, led.maxCallUsd ?? 0);
      // The first call of the tree goes alone, to learn the price; then each call holds at least the dearest so far.
      const probing = !a.bounded && led.maxCallUsd === undefined && led.heldUsd > EPS;
      if (probing || (led.capUsd !== null && led.spentUsd + led.heldUsd + need > led.capUsd + EPS)) { rejected.push(a); continue; }
      led.holds[a.key] = need; led.heldUsd += need; changed = true;
    }
    if (rejected.length && !led.waiters.includes(waiterOf(ownerGhii, run))) { led.waiters.push(waiterOf(ownerGhii, run)); changed = true; }
    return changed ? led : null;
  });
  if (!l) return refused;
  for (const r of rejected) {
    const rs = run.steps[r.stepId]!;
    rs.openCalls = (rs.openCalls ?? []).filter(c => !(c.attempt === r.attempt && c.branch === r.branch));
  }
  for (const id of new Set(rejected.map(r => r.stepId))) {
    if (!asked.some(a => a.stepId === id && !rejected.includes(a))) refused.add(id);
  }
  run.treeCost = costView(l, run);
  return refused;
}

/** Turn waiter strings into run refs and clear them. */
function takeWaiters(l: WorkflowTreeLedger): RootRef[] {
  const out = l.waiters.map(w => { const [holderGhii, workflowId, runId] = w.split('|'); return { holderGhii: holderGhii!, workflowId: workflowId!, runId: runId! }; });
  l.waiters = [];
  return out;
}

/** A call of the tree answered: its hold goes back, what it cost is spent. Returns the runs that waited for room. */
export async function treeAnswered(storage: Storage, ownerGhii: string, run: WorkflowRun, stepId: string, call: number | undefined, branch: number | undefined, costUsd: unknown): Promise<RootRef[]> {
  const root = rootOf(ownerGhii, run);
  const step = run.defSnapshot.steps.find(s => s.id === stepId);
  if (!root || !step || !spendsAi(step) || call === undefined) return [];
  let woken: RootRef[] = [];
  await updateLedger(storage, root, (l) => {
    const key = keyOf(run.runId, stepId, call, branch);
    const held = l.holds[key];
    const cost = amount(costUsd);
    if (held === undefined && cost === 0) return null;
    if (held !== undefined) { l.heldUsd = Math.max(0, l.heldUsd - held); delete l.holds[key]; }
    l.spentUsd += cost;
    if (cost > 0) l.maxCallUsd = Math.max(l.maxCallUsd ?? 0, cost);
    woken = takeWaiters(l);
    return l;
  });
  return woken;
}

/**
 * Hold one judge call (an `llm` leaf of the run's checks) against the tree's record, as an ai call is held: at the
 * larger of its expected price and the dearest judge call so far; with no price known, it holds all the room left,
 * so it goes alone. Returns the hold's key when it fits, `refused` with the ledger when it does not, and null when
 * the run is in no capped tree.
 */
export async function treeJudgeHold(storage: Storage, ownerGhii: string, run: WorkflowRun, expectedUsd: number): Promise<{ key: string } | { refused: WorkflowTreeLedger } | null> {
  const root = rootOf(ownerGhii, run);
  if (!root) return null;
  const key = `${run.runId}|judge|${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  let fits = false;
  const l = await updateLedger(storage, root, (led) => {
    fits = false;
    const cap = led.capUsd ?? Infinity;
    const room = cap - led.spentUsd - led.heldUsd;
    const known = Math.max(amount(expectedUsd), led.maxJudgeUsd ?? 0);
    const need = known > 0 ? known : room;
    if (!(room > EPS) || need > room + EPS) return null;
    led.holds[key] = need; led.heldUsd += need; fits = true;
    return led;
  });
  if (!l) return null;
  return fits ? { key } : { refused: l };
}

/** A judge call answered (or failed): its hold goes back and what it cost is spent. The waiters stay for the next answer of an ai call. */
export async function treeJudgeAnswered(storage: Storage, ownerGhii: string, run: WorkflowRun, key: string, costUsd: unknown): Promise<void> {
  const root = rootOf(ownerGhii, run);
  if (!root) return;
  await updateLedger(storage, root, (l) => {
    const held = l.holds[key];
    const cost = amount(costUsd);
    if (held === undefined && cost === 0) return null;
    if (held !== undefined) { l.heldUsd = Math.max(0, l.heldUsd - held); delete l.holds[key]; }
    l.spentUsd += cost;
    if (cost > 0) l.maxJudgeUsd = Math.max(l.maxJudgeUsd ?? 0, cost);
    return l;
  });
}

/** Every hold of this run goes back (its calls ended with the process). Returns the runs that waited for room. */
export async function treeRelease(storage: Storage, ownerGhii: string, run: WorkflowRun): Promise<RootRef[]> {
  const root = rootOf(ownerGhii, run);
  if (!root) return [];
  let woken: RootRef[] = [];
  await updateLedger(storage, root, (l) => {
    const mine = Object.keys(l.holds).filter(k => k.startsWith(`${run.runId}|`));
    if (!mine.length) return null;
    for (const k of mine) { l.heldUsd = Math.max(0, l.heldUsd - l.holds[k]!); delete l.holds[k]; }
    woken = takeWaiters(l);
    return l;
  });
  return woken;
}
