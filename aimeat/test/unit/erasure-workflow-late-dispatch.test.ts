/**
 * @file test/unit/erasure-workflow-late-dispatch.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An owner-started run with two steps: the engine reads it in onPushTerminal for step s1,
 *   the erasure of its holder runs while the answer is taken in, and the tick that follows used to
 *   dispatch step s2 to the erased person's agent, writing an agent task under the erased GHII after
 *   the sweep. Now the dispatch gate asks whether the run is gone before each dispatch
 *   (dispatch-authority.ts waits).
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (written by a change-prover run, kept as the fix's proof).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { randomUUID } from 'node:crypto';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { saveRun } from '../../src/services/workflow-authority/run-store.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('erasure-workflow-late-dispatch');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const ERASE = { nodeId: NODE } as AimeatConfig;

function runOf(owner: string, runId: string): WorkflowRun {
  const at = now();
  return {
    runId, workflowId: 'wf-late2', resolved: [], vars: {}, mode: 'full-live', status: 'waiting-step', startedAt: at,
    principal: { kind: 'owner', id: owner },
    steps: {
      s1: { state: 'dispatched', attempt: 0, reads: [], writes: [] },
      s2: { state: 'pending', attempt: 0, reads: [], writes: [] },
    },
    defSnapshot: { id: 'wf-late2', title: 'Late dispatch', description: 'test', trigger: { kind: 'manual' }, vars: [],
      steps: [
        { id: 's1', agent: 'star', offer: 'test', description: 'one', timeout_min: 10 },
        { id: 's2', agent: 'star', offer: 'test', description: 'two', timeout_min: 10, after: ['s1'] },
      ],
      on_step_fail: 'inspect', createdBy: owner, createdAt: at, updatedAt: at },
  } as unknown as WorkflowRun;
}

describe.each(names)('a late tick after the erasure of the run\'s holder on %s', (name) => {
  it('dispatches no step to the erased person\'s agent', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const runId = `late2-${randomUUID()}`;
    await saveRun(s, p.aliceGhii, runOf(p.aliceGhii, runId));
    const engine = new WorkflowEngine({ ...loadConfig().config, nodeId: NODE, aiProvenance: false }, s);
    let erased = false;
    await engine.onPushTerminal(p.aliceGhii, 'wf-late2', runId, 's1', true, 0, undefined, async () => {
      await eraseOwner(s, NODE, p.alice, ERASE);
      erased = true;
    });
    expect(erased).toBe(true);
    expect(await s.getWorkflowRun(p.aliceGhii, runId)).toBeNull();
    // Expected: nothing of the erased account is written after the erasure (data-ownership skill section 6).
    const { tasks } = await s.listAgentTasksByOwner(p.aliceGhii);
    expect(tasks.map(t => `${t.agentGaii} ${t.title}`)).toEqual([]);
  });
});
