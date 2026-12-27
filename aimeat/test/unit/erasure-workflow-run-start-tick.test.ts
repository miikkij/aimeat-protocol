/**
 * @file test/unit/erasure-workflow-run-start-tick.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The engine's first tick of a run that startRun built (an object never read from the
 *   store) evaluates a step's `when` signal between the run's first save and its next save. An erasure
 *   of the holder there: the next save used to find no row and write a new one under the erased GHII,
 *   after the sweep after the commit ran, and the name's next holder listed the erased person's run.
 *   Now a run saveRun wrote is marked as a read one is, and stays deleted (run-store.ts).
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (written by a change-prover run, kept as the fix's proof).
 */
import { describe, it, expect, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { eraseOwner } from '../../src/services/owner/erasure.js';
import { listStoredRuns } from '../../src/services/workflow-authority/run-store.js';
import { WorkflowEngine } from '../../src/services/workflow/engine.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import type { WorkflowDef } from '../../src/models/workflow-schemas.js';
import { twoProviders, people, NODE, now } from './erasure-test-kit.js';
import { requirePostgresWhenAsked } from './postgres-arm.js';

requirePostgresWhenAsked('erasure-workflow-run-start-tick');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const ERASE = { nodeId: NODE } as AimeatConfig;

async function register(s: Storage, name: string): Promise<void> {
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk2', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
}

describe.each(names)('a run startRun built and the erasure of its holder on %s', (name) => {
  it('an erasure during the first tick\'s `when` check leaves no run row', async () => {
    const s = storageOf(name);
    const p = await people(s);
    const at = now();
    const def = {
      id: 'wf-start', title: 'Start tick', description: 'probe', trigger: { kind: 'manual' }, vars: [],
      steps: [{
        id: 's1', description: 'ask', timeout_min: 10, when: { kind: 'deterministic', op: 'exists', key: 'probe.when' },
        action: { kind: 'human-input', question: { prompt: 'ok?', options: [{ id: 'y', label: 'Yes' }] }, answer_to_key: 'probe.answer' },
      }],
      on_step_fail: 'inspect', createdBy: p.aliceGhii, createdAt: at, updatedAt: at,
    } as unknown as WorkflowDef;

    // The `when` check reads probe.when; the erasure runs in that read, after the run's first save.
    const target = s as unknown as Record<string, unknown>;
    const realGet = s.getMemory.bind(s);
    const realList = s.listMemoryForOwners?.bind(s);
    let erased = false;
    const eraseOnce = async (key: unknown): Promise<void> => {
      if (!erased && typeof key === 'string' && key.includes('probe.when')) {
        erased = true;
        await eraseOwner(s, NODE, p.alice, ERASE);
      }
    };
    target.getMemory = async (o: string, k: string) => { await eraseOnce(k); return realGet(o, k); };
    if (realList) target.listMemoryForOwners = async (o: string[], opts?: { prefix?: string }) => { await eraseOnce(opts?.prefix); return realList(o, opts); };
    const engine = new WorkflowEngine({ ...loadConfig().config, nodeId: NODE, aiProvenance: false }, s);
    let res;
    try {
      res = await engine.startRun(p.aliceGhii, p.alice, 'wf-start', { mode: 'full-live', pinned: { def, version: 1 } } as never);
    } finally {
      delete target.getMemory;
      delete target.listMemoryForOwners;
    }
    const runId = (res as { runId?: string }).runId!;
    expect(res).toMatchObject({ skipped: false });
    expect(erased).toBe(true);
    // Expected: the erasure removed the run, and nothing writes it again (the incident, the change's promise).
    await register(s, p.alice);
    expect((await listStoredRuns(s, p.aliceGhii, 'wf-start')).map(r => r.runId)).not.toContain(runId);
    expect(await s.getWorkflowRun(p.aliceGhii, runId)).toBeNull();
    await s.deleteWorkflowRunsByOwner(p.aliceGhii);
  });
});
