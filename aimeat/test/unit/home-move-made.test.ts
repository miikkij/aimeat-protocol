/**
 * @file test/unit/home-move-made.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The workflows and data products of a person who moves their home
 *   (services/identity/internal/moved-made.ts). Two nodes in one process: what the person made arrives and is
 *   saved by the service that keeps it, a workflow with its timer off; what names something that is
 *   not here stays at the old home and is named; what an old home adds to a definition is not taken;
 *   and the old home removes its copy with its timers.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/home-move-made.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 53).
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', () => ({
  logger: { warn: vi.fn(), info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));
const hub = vi.hoisted(() => ({ fn: null as null | ((...a: unknown[]) => Promise<unknown>) }));
vi.mock('../../src/services/identity-record/move-wire.js', async (orig) => {
  const real = await orig<typeof import('../../src/services/identity-record/move-wire.js')>();
  return { ...real, sendMove: (...a: unknown[]) => hub.fn!(...a) };
});

import type { WorkflowDef } from '../../src/models/workflow-schemas.js';
import type { MoveDeps } from '../../src/services/identity-record/move-store.js';
import { moveWorld, type MovePerson, type MoveWorld } from '../helpers/home-move-nodes.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { defineProduct } from '../../src/services/dataproduct/service.js';
import { confirmArrived, moveStatus } from '../../src/services/identity/move-new.js';
import { getMoveIn, putMoveIn } from '../../src/services/identity-record/move-store.js';
import { resumeCopies } from '../../src/services/identity/internal/move-copy.js';
import { saveWorkflow } from '../../src/services/workflow/store.js';

let w: MoveWorld;
beforeAll(async () => { w = await moveWorld('made'); hub.fn = w.route; }, 60_000);
afterAll(async () => { await w.close(); });
beforeEach(() => { for (const k of Object.keys(w.between)) delete w.between[k]; });

const ask = (id: string) => ({ id, description: id, action: { kind: 'human-input', question: { prompt: 'Go on?', header: 'Go', options: [{ id: 'yes', label: 'Yes' }] }, answer_to_key: `answer.${id}` } });
const flow = (over: Record<string, unknown> = {}) => ({ title: 'Morning round', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps: [ask('one')], ...over });
const saveAt = async (deps: MoveDeps, ghii: string, id: string, body: unknown) => {
  const name = ghii.split('@')[0]!;
  const saved = await saveWorkflow(deps.storage, deps.config, ghii, name, id, body, ghii, { roles: ['owner'], scopes: [], principal: ghii });
  expect(saved.errors, id).toBeUndefined();
};
const productAt = (deps: MoveDeps, name: string) => (id: string, body: Record<string, unknown>) => defineProduct(
  { deps, caller: callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, deps.config.nodeId, deps.storage) }, id, body);
const value = async <T>(p: MovePerson, key: string): Promise<T | undefined> => (await w.n.getMemory(p.n, key))?.value as T | undefined;
const status = async (p: MovePerson) => (await moveStatus(w.depsN(), p.n)).move_in!;

describe('what a person made', () => {
  it('arrives: a workflow, one that starts another, one on a schedule with its timer off, and a data product with its own', async () => {
    const alice = await w.person('alice');
    await w.put(w.h, alice.h, 'towns', [{ town: 'Espoo', people: 300 }]);
    // Named so that the one that starts the other is sent first.
    await saveAt(w.depsH(), alice.h, 'zz-child', flow({ title: 'Child' }));
    await saveAt(w.depsH(), alice.h, 'aa-parent', flow({ title: 'Parent', steps: [{ id: 'run', description: 'run', required_to_function: 'none', action: { kind: 'workflow', workflow: 'zz-child' } }] }));
    await saveAt(w.depsH(), alice.h, 'daily', flow({ title: 'Daily', trigger: { kind: 'schedule', cron: '0 6 * * *' } }));
    expect(await productAt(w.depsH(), 'alice')('towns-daily', { title: 'Towns', sources: [{ kind: 'memory', key: 'towns' }], schedule: { cron: '0 7 * * *' } })).toMatchObject({ ok: true });

    await w.move(alice);

    expect(await value<WorkflowDef>(alice, 'workflows.def.zz-child')).toMatchObject({ title: 'Child', savedBy: { kind: 'owner', id: alice.n } });
    expect(await value<WorkflowDef>(alice, 'workflows.def.aa-parent')).toMatchObject({ title: 'Parent' });
    expect(await value<WorkflowDef>(alice, 'workflows.def.daily')).toMatchObject({ trigger: { kind: 'schedule', cron: '0 6 * * *' } });
    expect(await value(alice, 'dataproducts.towns-daily')).toMatchObject({ title: 'Towns', definedBy: alice.n });
    // The workflow does not run at both homes: only the data product has its clock here.
    expect((await w.n.listScheduledJobs({ ownerScope: alice.n })).map(j => j.type)).toEqual(['dataproduct']);
    const seen = await status(alice);
    expect(seen).toMatchObject({ workflows_waiting: ['daily'], not_moved: [], counts: { refused: 0 } });
  });

  it('that names something that is not here stays at the old home, and the person reads which', async () => {
    const bob = await w.person('bob');
    // The record the product reads is a shared place's, which does not move.
    await w.put(w.h, bob.h, 'organism.org-1.w.ws-1.shared.towns', [{ town: 'Espoo' }]);
    await w.put(w.h, bob.h, 'towns', [{ town: 'Espoo' }]);
    await saveAt(w.depsH(), bob.h, 'mine', flow());
    expect(await productAt(w.depsH(), 'bob')('figures', { sources: [{ kind: 'memory', key: 'towns' }] })).toMatchObject({ ok: true });
    const held = await w.h.getMemory(bob.h, 'dataproducts.figures');
    await w.put(w.h, bob.h, 'dataproducts.figures', { ...(held!.value as object), sources: [{ id: 'A', kind: 'memory', key: 'gone' }] });
    await w.put(w.h, bob.h, 'workflows.def.broken', { title: 'No steps' });
    await w.move(bob);

    expect(await value(bob, 'workflows.def.mine')).toBeDefined();
    expect(await value(bob, 'dataproducts.figures')).toBeUndefined();
    expect(await value(bob, 'workflows.def.broken')).toBeUndefined();
    const named = (await status(bob)).not_moved!.map(k => `${k.why} ${k.key}`).sort();
    expect(named).toEqual(['refused dataproducts.figures', 'refused workflows.def.broken']);

    expect(await confirmArrived(w.depsN(), bob.n)).toMatchObject({ ok: true, purged: true });
    expect(await w.h.getMemory(bob.h, 'workflows.def.mine')).toBeNull();
    expect(await w.h.getMemory(bob.h, 'dataproducts.figures')).not.toBeNull();
    expect(await w.h.getMemory(bob.h, 'workflows.def.broken')).not.toBeNull();
  });

  it('brings nothing of what the old home stamped on it, and a workspace\'s installed copy stays with the workspace', async () => {
    const carol = await w.person('carol');
    await saveAt(w.depsH(), carol.h, 'plain', flow());
    await saveAt(w.depsH(), carol.h, 'installed', flow());
    const at = (await w.h.getMemory(carol.h, 'workflows.def.installed'))!;
    await w.put(w.h, carol.h, 'workflows.def.installed', { ...(at.value as object), scope: { organism: 'org-1', ws: 'ws-1', id: 'installed' } });
    w.between['move-records'] = async (body, handler) => {
      const page = await handler(body);
      if (page.ok) {
        for (const r of page.data.records as Array<{ key: string; value: Record<string, unknown> }>) {
          if (r.key === 'workflows.def.plain') Object.assign(r.value, { scope: { organism: 'org-2', ws: 'ws-2', id: 'plain' }, savedBy: { kind: 'agent', id: 'other#dave@x' }, createdBy: 'other#dave@x' });
        }
      }
      return page;
    };
    await w.move(carol);
    const plain = (await value<WorkflowDef>(carol, 'workflows.def.plain'))!;
    expect(plain.scope).toBeUndefined();
    expect(plain).toMatchObject({ savedBy: { kind: 'owner', id: carol.n }, createdBy: carol.n });
    expect(await value(carol, 'workflows.def.installed')).toBeUndefined();
    expect(await confirmArrived(w.depsN(), carol.n)).toMatchObject({ ok: true, purged: true });
    expect(await w.h.getMemory(carol.h, 'workflows.def.installed')).not.toBeNull();
  });

  it('counts as arrived when the copy starts again, and one the person has here already stays as it is', async () => {
    const dave = await w.person('dave');
    await w.put(w.h, dave.h, 'towns', [{ town: 'Espoo' }]);
    await saveAt(w.depsH(), dave.h, 'daily', flow({ trigger: { kind: 'schedule', cron: '0 6 * * *' } }));
    await saveAt(w.depsH(), dave.h, 'both', flow({ title: 'The old home\'s' }));
    await saveAt(w.depsN(), dave.n, 'both', flow({ title: 'Mine here' }));
    await productAt(w.depsH(), 'dave')('towns-daily', { sources: [{ kind: 'memory', key: 'towns' }] });
    // The first copy ends before it could say what arrived.
    let stop = true;
    w.between['move-files'] = async (body, handler) => handler(body);
    w.between['move-done'] = async (body, handler) => (stop ? { ok: false, status: 503, code: 'NODE_UNREACHABLE', message: 'gone' } : handler(body));
    void w.move(dave).catch(() => undefined);
    await vi.waitFor(async () => { expect((await getMoveIn(w.n, dave.id))?.error).toBe('gone'); }, { timeout: 30_000 });
    await putMoveIn(w.n, dave.id, cur => { const next = { ...cur! }; delete next.copied; delete next.not_moved; return next; });
    stop = false;
    await resumeCopies(w.depsN());

    expect((await getMoveIn(w.n, dave.id))?.state).toBe('done');
    expect(await value<WorkflowDef>(dave, 'workflows.def.both')).toMatchObject({ title: 'Mine here' });
    const seen = await status(dave);
    expect(seen.not_moved!.map(k => `${k.why} ${k.key}`)).toEqual(['held workflows.def.both']);
    expect(seen.workflows_waiting).toEqual(['daily']);
  }, 60_000);

  it('leaves no timer behind at the old home when its copy goes', async () => {
    const erin = await w.person('erin');
    await w.put(w.h, erin.h, 'towns', [{ town: 'Espoo' }]);
    expect(await productAt(w.depsH(), 'erin')('towns-daily', { sources: [{ kind: 'memory', key: 'towns' }], schedule: { cron: '0 7 * * *' } })).toMatchObject({ ok: true });
    expect(await w.h.listScheduledJobs({ ownerScope: erin.h })).toHaveLength(1);
    await w.move(erin);
    expect(await confirmArrived(w.depsN(), erin.n)).toMatchObject({ ok: true, purged: true });
    expect(await w.h.getMemory(erin.h, 'dataproducts.towns-daily')).toBeNull();
    expect(await w.h.listScheduledJobs({ ownerScope: erin.h })).toEqual([]);
    expect(await w.n.listScheduledJobs({ ownerScope: erin.n })).toHaveLength(1);
  });
});
