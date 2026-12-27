/**
 * @file test/unit/workflow-run-as-me-pinned.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "Run as me" starts the definition it compared (services/workflow-authority/trigger-authority.ts
 *   runRefusedAsOwner; security review portion 39, F-871db78284): a save by another principal between the
 *   comparison and the start does not put other steps into a run on the owner's own authority.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-run-as-me-pinned.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect } from 'vitest';
import type { WorkflowStep } from '../../src/models/workflow-schemas.js';
import { runRefusedAsOwner, type StartAsOwner } from '../../src/services/workflow-authority/trigger-authority.js';
import { getWorkflow } from '../../src/services/workflow/store.js';
import { workflowUnit } from '../helpers/workflow-engine-unit.js';

const ask = (id: string, prompt: string): WorkflowStep => ({
  id, description: id, required_to_function: 'none',
  action: { kind: 'human-input', question: { prompt, options: [{ id: 'ok', label: 'OK' }] } },
} as WorkflowStep);

/** A saved workflow with one refused run, and the start the route hands over, with `meanwhile` run before it. */
async function refused(meanwhile?: (w: ReturnType<typeof workflowUnit>) => Promise<unknown>) {
  const w = workflowUnit();
  expect((await w.save('wf', [ask('read', 'The step the owner read')])).ok).toBe(true);
  const def = (await getWorkflow(w.storage, w.owner, 'wf'))!;
  const run = await w.seed({ runId: 'refused1', steps: def.steps, run: { defSnapshot: def, status: 'refused', refusal: { reason: 'scopes', saver: { kind: 'agent', id: 'bot#alice@n1' }, missing: [] } as never } });
  const start: StartAsOwner = async (o, n, id, pinned) => {
    await meanwhile?.(w);
    return w.engine.startRun(o, n, id, { mode: 'full-live', caller: { roles: ['owner'], scopes: [] }, pinned });
  };
  const press = () => runRefusedAsOwner({ storage: w.storage, config: w.config }, start, w.owner, 'alice', 'wf', run.runId);
  return { w, press };
}

describe('F-871db78284: "Run as me" starts what was compared', () => {
  it('DENIAL: a definition saved after the comparison is not what the run does', async () => {
    const { w, press } = await refused(x => x.save('wf', [ask('other', 'A step the owner never read')]));
    const r = await press();
    expect(r.ok).toBe(true);
    const run = await w.read(r.ok ? r.runId : '');
    expect(run.defSnapshot.steps.map(s => s.id)).toEqual(['read']);
    expect(Object.keys(run.steps)).toEqual(['read']);
    // The other principal's save stands: only this run was bound to what the owner read.
    expect((await getWorkflow(w.storage, w.owner, 'wf'))!.steps.map(s => s.id)).toEqual(['other']);
  });

  it('DENIAL: a definition saved before the press still refuses it, and nothing starts', async () => {
    const { w, press } = await refused();
    expect((await w.save('wf', [ask('other', 'Changed')])).ok).toBe(true);
    expect(await press()).toMatchObject({ ok: false, code: 'DEFINITION_CHANGED' });
    expect((await w.storage.listMemory(w.owner, { prefix: 'workflows.run.wf.' })).filter(r => !r.key.endsWith('refused1'))).toHaveLength(0);
  });

  it('usage: the press starts the refused definition once, with the version it is', async () => {
    const { w, press } = await refused();
    const r = await press();
    expect(r.ok).toBe(true);
    const run = await w.read(r.ok ? r.runId : '');
    expect(run.defSnapshot.steps.map(s => s.id)).toEqual(['read']);
    expect(run.defVersion).toBe(1);
    expect(run.principal).toMatchObject({ kind: 'owner' });
    expect(await press()).toMatchObject({ ok: false, code: 'ALREADY_STARTED' });
  });
});
