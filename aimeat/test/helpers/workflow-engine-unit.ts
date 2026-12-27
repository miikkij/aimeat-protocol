/**
 * @file test/helpers/workflow-engine-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow engine on a real SQLite storage for unit tests: a definition saved through
 *   saveWorkflow, a run put in flight as the engine stores one, and the run read back. The model, the
 *   notices and the extension runtime are mocked by the test file that needs them.
 * @structure workflowUnit() · aiStep() · agentStep() · has() · llm() · until()
 * @usage
 *   const w = workflowUnit();
 *   await w.save('wf', [aiStep('a')]); const r = await w.engine.startRun(w.owner, 'alice', 'wf', { mode: 'full-live' });
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 39).
 */
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { saveWorkflow } from '../../src/services/workflow/store.js';
import { readRun, saveRun } from '../../src/services/workflow-authority/run-store.js';
import { reconcileActiveRun } from '../../src/services/workflow/lifecycle.js';
import type { ResolvedStepSignals, Signal, WorkflowDef, WorkflowRun, WorkflowRunStep, WorkflowStep } from '../../src/models/workflow-schemas.js';

export const NODE = 'n1';

/** An ai step that writes its answer to `out.<id>`. */
export const aiStep = (id: string, extra: Partial<WorkflowStep> & { action?: unknown } = {}): WorkflowStep => ({
  id, description: id, required_to_function: 'none', action: { kind: 'ai', prompt: `Write ${id}.`, result_to_key: `out.${id}` }, ...extra,
} as WorkflowStep);
/** A step the owner's agent `bot` does. */
export const agentStep = (id: string, extra: Partial<WorkflowStep> = {}): WorkflowStep => ({
  id, agent: 'bot', offer: 'o', description: id, required_to_function: 'none', timeout_min: 60, ...extra,
} as WorkflowStep);
export const has = (key: string): Signal => ({ kind: 'deterministic', key, op: 'nonempty' });
export const llm = (key: string, ask = 'Is it good?'): Signal => ({ kind: 'llm', key, ask });

/** Wait until `check` holds, at most `ms`. */
export async function until(check: () => boolean | Promise<boolean>, ms = 3000): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await check()) return true;
    if (Date.now() > end) return false;
    await new Promise(r => setTimeout(r, 10));
  }
}
export const pause = (ms: number): Promise<void> => new Promise(r => setTimeout(r, ms));

export interface SeedRun {
  owner?: string; workflowId?: string; runId?: string; vars?: Record<string, string>;
  steps: WorkflowStep[]; states?: Record<string, Partial<WorkflowRunStep>>; def?: Partial<WorkflowDef>; run?: Partial<WorkflowRun>;
}

export function workflowUnit(over: { storage?: Storage; config?: Partial<AimeatConfig> } = {}) {
  const storage = over.storage ?? new SqliteStorage(':memory:');
  const config = { nodeId: NODE, ...over.config } as AimeatConfig;
  // `config.nodeId` other than NODE: a test that names an agent by its identity needs a whole node id, with a hyphen.
  const owner = `alice@${config.nodeId}`;
  const engine = new WorkflowEngine(config, storage);
  const signalsOf = (s: WorkflowStep): ResolvedStepSignals => {
    const key = s.action && 'result_to_key' in s.action ? (s.action.result_to_key as string | undefined) : undefined;
    return {
      stepId: s.id, agents: s.agent ? [s.agent as string] : [], offerId: s.offer ?? '',
      required_to_function: s.required_to_function ?? 'none', ...(s.when ? { when: s.when } : {}),
      success_signal: s.success_signal ?? (key ? has(key) : undefined), ...(key ? { deliverableKey: key } : {}),
    } as ResolvedStepSignals;
  };
  return {
    storage, config, owner, engine,
    save: (id: string, steps: WorkflowStep[], extra: Record<string, unknown> = {}, who = owner) => saveWorkflow(storage, config, who, who.split('@')[0]!, id, {
      title: id, description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps, ...extra,
    }, who, { roles: ['owner'], scopes: [] }),
    put: (key: string, value: unknown, who = owner) => {
      const at = new Date().toISOString();
      return storage.setMemory({ key, ownerGaii: who, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as MemoryRecord);
    },
    /** Put a run in flight, as the engine stores one: its row and its entry in the active index. */
    async seed(o: SeedRun): Promise<WorkflowRun> {
      const who = o.owner ?? owner;
      const at = new Date().toISOString();
      const def = {
        id: o.workflowId ?? 'wf', title: o.workflowId ?? 'wf', description: 'd', trigger: { kind: 'manual' }, vars: [], steps: o.steps,
        on_step_fail: 'inspect', createdBy: who, createdAt: at, updatedAt: at, ...o.def,
      } as unknown as WorkflowDef;
      const steps: Record<string, WorkflowRunStep> = {};
      for (const s of o.steps) steps[s.id] = { state: 'pending', attempt: 0, reads: [], writes: [], ...o.states?.[s.id] } as WorkflowRunStep;
      const run = {
        runId: o.runId ?? 'r1', workflowId: def.id, defSnapshot: def, resolved: o.steps.map(signalsOf), vars: o.vars ?? {},
        mode: 'full-live', keyPrefix: '', status: 'waiting-step', steps, startedAt: at, ...o.run,
      } as WorkflowRun;
      await saveRun(storage, who, run);
      await reconcileActiveRun(storage, config.nodeId, who, run);
      return run;
    },
    read: async (runId = 'r1', workflowId = 'wf', who = owner): Promise<WorkflowRun> => (await readRun(storage, who, workflowId, runId))!,
  };
}
