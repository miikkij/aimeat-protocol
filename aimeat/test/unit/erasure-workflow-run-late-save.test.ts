/**
 * @file test/unit/erasure-workflow-run-late-save.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workflow run the engine read before its holder's erasure, and saved after it, came back
 *   as a row under the erased GHII, and a person who registered the freed name listed the erased
 *   person's run as theirs. The window between the read and the save holds a step's success check,
 *   which can be a model call. On both backends:
 *   - the store: a run that was read and deleted since is not written again (saveRun answers null), and
 *     a new run and a stored run are saved as before;
 *   - the engine: an erasure while a step's answer is taken in leaves no run row and no run log line;
 *   - the sweep after the commit: a run row and a log line that landed beside the cascade go, and the
 *     next holder's own run stays.
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (incident erasure-a-workflow-run-saved-after-the-erasure-comes-back).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { randomUUID } from 'node:crypto';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { saveRun, readRun, listStoredRuns, runRow } from '../../src/services/workflow-authority/run-store.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { WorkflowRun } from '../../src/models/workflow-schemas.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('erasure-workflow-run-late-save');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const ERASE = { nodeId: NODE } as AimeatConfig;

function runOf(owner: string, runId: string, status: WorkflowRun['status'] = 'waiting-step'): WorkflowRun {
  const at = now();
  return {
    runId, workflowId: 'wf-late', resolved: [], vars: {}, mode: 'full-live', status, startedAt: at,
    steps: { s1: { state: 'dispatched', attempt: 0, reads: [], writes: [] } },
    defSnapshot: { id: 'wf-late', title: 'Late save', description: 'test', trigger: { kind: 'manual' }, vars: [],
      steps: [{ id: 's1', agent: 'agent', offer: 'test', description: 'test', timeout_min: 10 }],
      on_step_fail: 'inspect', createdBy: owner, createdAt: at, updatedAt: at },
  } as unknown as WorkflowRun;
}

async function register(s: Storage, name: string): Promise<void> {
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
}

describe.each(names)('a workflow run and the erasure of its holder on %s', (name) => {
  it('a run read before the erasure and saved after it is not written again', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const runId = `late-${randomUUID()}`;
    expect(await saveRun(s, p.aliceGhii, runOf(p.aliceGhii, runId))).toBe(1);
    const held = await readRun(s, p.aliceGhii, 'wf-late', runId);
    expect(held?.runId).toBe(runId);

    await eraseOwner(s, NODE, p.alice, ERASE);
    expect(await readRun(s, p.aliceGhii, 'wf-late', runId)).toBeUndefined();

    expect(await saveRun(s, p.aliceGhii, held!)).toBeNull();
    expect(await s.getWorkflowRun(p.aliceGhii, runId)).toBeNull();
    await register(s, p.alice);
    expect((await listStoredRuns(s, p.aliceGhii, 'wf-late')).map(r => r.runId)).not.toContain(runId);
  });

  it('a new run and a stored run are saved as before', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const runId = `kept-${randomUUID()}`;
    expect(await saveRun(s, p.bobGhii, runOf(p.bobGhii, runId))).toBe(1);
    const held = await readRun(s, p.bobGhii, 'wf-late', runId);
    expect(await saveRun(s, p.bobGhii, { ...held!, status: 'done' } as WorkflowRun)).toBe(2);
    const again = await readRun(s, p.bobGhii, 'wf-late', runId);
    again!.status = 'partial';
    expect(await saveRun(s, p.bobGhii, again!)).toBe(3);
    expect((await readRun(s, p.bobGhii, 'wf-late', runId))?.status).toBe('partial');
    await s.deleteWorkflowRunsByOwner(p.bobGhii);
  });

  it('an erasure while the engine takes a step\'s answer in leaves no run and no log line', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const runId = `engine-${randomUUID()}`;
    await saveRun(s, p.aliceGhii, runOf(p.aliceGhii, runId));
    const engine = new WorkflowEngine({ ...loadConfig().config, nodeId: NODE, aiProvenance: false }, s);
    let erased = false;
    // The step's answer carries its write; the engine makes it after it read the run. The erasure runs
    // there, so the rest of the answer (the success check, the next pass, the save) comes after it.
    await engine.onPushTerminal(p.aliceGhii, 'wf-late', runId, 's1', true, 0, undefined, async () => {
      await eraseOwner(s, NODE, p.alice, ERASE);
      erased = true;
    });
    expect(erased).toBe(true);
    expect(await s.getWorkflowRun(p.aliceGhii, runId)).toBeNull();
    expect(await s.listWorkflowRunEvents(p.aliceGhii, runId)).toEqual([]);
  });

  it('the sweep after the commit takes a run that landed beside the cascade and keeps the next holder\'s run', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const ghii = p.aliceGhii;
    const raced = `raced-${randomUUID()}`, mine = `holder-${randomUUID()}`;
    const target = s as unknown as Record<string, unknown>;
    const real = s.deleteWorkflowRunsByOwner.bind(s);
    let once = false;
    target.deleteWorkflowRunsByOwner = async (owner: string, writtenUpTo?: string) => {
      const n = await real(owner, writtenUpTo);
      if (!once && owner === ghii && !writtenUpTo) {
        once = true;
        // Another process's save of the erased person's run lands right after the cascade's delete.
        const before = new Date(Date.now() - 60_000).toISOString();
        await s.putWorkflowRun(runRow(ghii, runOf(ghii, raced), 1, before, before), 0);
        await s.appendWorkflowRunEvent({ ownerGhii: ghii, runId: raced, seq: 1, at: before, kind: 'start', stepId: null, round: null,
          actor: null, onBehalfOf: null, model: null, provider: null, provenanceId: null, outputHash: null, prevHash: null, hash: 'h1', detail: null });
      }
      return n;
    };
    // The next holder registers between the cascade and the sweep, and starts a run of their own.
    const realOwner = s.getOwner.bind(s);
    let registered = false;
    target.getOwner = async (n: string) => {
      if (!registered && once && n === p.alice && !(await realOwner(n))) {
        registered = true;
        await register(s, p.alice);
        await new Promise(r => setTimeout(r, 5));
        const at = now();
        await s.putWorkflowRun(runRow(ghii, runOf(ghii, mine), 1, at, at), 0);
      }
      return realOwner(n);
    };
    try {
      await eraseOwner(s, NODE, p.alice, ERASE);
    } finally {
      delete target.deleteWorkflowRunsByOwner;
      delete target.getOwner;
    }
    expect(registered).toBe(true);
    expect(await s.getWorkflowRun(ghii, raced)).toBeNull();
    expect(await s.listWorkflowRunEvents(ghii, raced)).toEqual([]);
    expect((await s.getWorkflowRun(ghii, mine))?.runId).toBe(mine);
    await s.deleteWorkflowRunsByOwner(ghii);
  });
});
