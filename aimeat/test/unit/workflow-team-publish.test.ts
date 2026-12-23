/**
 * @file test/unit/workflow-team-publish.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A publish of a workspace workflow, on a real storage (services/workflow/team-store.ts):
 *   - the draft the caller names is the draft that is published, and another one is refused with nothing changed;
 *   - the version that is installed is the draft that was checked, also when another one is saved during the checks;
 *   - every check runs before the version becomes the workspace's published one;
 *   - of two publishes at once one copy is installed and runs.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-team-publish.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 40, F-7bcc39bd37 and F-4696a070b8, coherence C3).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/notify.js', () => ({ notify: vi.fn(async () => undefined) }));
import { getWorkflow, saveWorkflow } from '../../src/services/workflow/store.js';
import { publishTeamWorkflow, readTeamWorkflow } from '../../src/services/workflow/team-store.js';
import { readTeamEntry } from '../../src/services/workflow/team-registry.js';
import { ORG, TEAM_NODE, WS, questionStep, workflowTeamUnit } from '../helpers/workflow-team-unit.js';

const asks = (prompt: string, to = 'alice') => ({ steps: [questionStep('ask', { owner: to }, { question: { prompt, options: [{ id: 'yes', label: 'Yes' }, { id: 'no', label: 'No' }] } })] });

describe('the publish of a workspace workflow', () => {
  let t: Awaited<ReturnType<typeof workflowTeamUnit>>;
  const deps = () => ({ storage: t.storage, config: t.config });
  const view = async () => (await readTeamWorkflow(deps(), t.where(), 'digest'))!;
  const promptOf = (def: unknown) => (def as { steps: Array<{ action: { question: { prompt: string } } }> } | null)?.steps[0]?.action.question.prompt;
  const holdersWithCopy = async () => (await Promise.all(['alice', 'bob', 'carol'].map(async n => ((await getWorkflow(t.storage, t.ghii(n), t.installedId('digest'))) ? n : '')))).filter(Boolean);
  const drafted = async (name: string, prompt: string) => { const r = await t.draft(name, 'digest', asks(prompt)); expect(r.ok ? '' : JSON.stringify(r)).toBe(''); };

  beforeEach(async () => {
    // carol writes drafts in the workspace; dave is a member with no role in it.
    t = await workflowTeamUnit({ alice: 'creator', bob: 'admin', carol: 'admin', dave: 'member' });
  });

  it('of the draft the caller read: another draft saved meanwhile is refused, and nothing is installed or published', async () => {
    await drafted('carol', 'one');
    const read = (await view()).draft!;
    await drafted('carol', 'two');
    const out = await t.publish('alice', 'digest', { version: read.version, at: read.at });
    expect(out).toMatchObject({ ok: false, status: 409, code: 'DRAFT_CHANGED', details: { draft: { version: 2, by: 'carol' }, published_version: null } });
    const now = await view();
    expect(now).toMatchObject({ installed: null, def: null, published_version: null });
    expect(promptOf(now.draft?.def)).toBe('two');
    expect(await holdersWithCopy()).toEqual([]);

    const again = await t.publish('alice', 'digest', { version: now.draft!.version, at: now.draft!.at });
    expect(again).toMatchObject({ ok: true, data: { version: 1 } });
    expect(promptOf((await view()).def)).toBe('two');
  });

  it('the version alone is enough, the time alone too, and 0 says that no draft waited', async () => {
    await drafted('carol', 'one');
    expect(await t.publish('alice', 'digest', { version: 0 })).toMatchObject({ code: 'DRAFT_CHANGED' });
    expect(await t.publish('alice', 'digest', { version: 7 })).toMatchObject({ code: 'DRAFT_CHANGED' });
    expect(await t.publish('alice', 'digest', { at: '2020-01-01T00:00:00.000Z' })).toMatchObject({ code: 'DRAFT_CHANGED' });
    expect(await t.publish('alice', 'digest', { version: 1 })).toMatchObject({ ok: true, data: { version: 1 } });
    // No draft waits: the published version is taken into use again.
    expect(await t.publish('bob', 'digest', { version: 1 })).toMatchObject({ code: 'DRAFT_CHANGED', details: { draft: null, published_version: 1 } });
    expect(await t.publish('bob', 'digest', { version: 0 })).toMatchObject({ ok: true, data: { version: 1, holderGhii: t.ghii('bob') } });
  });

  it('USE KEPT: a caller that names no draft publishes the one that waits', async () => {
    await drafted('carol', 'one');
    await drafted('carol', 'two');
    expect(await t.publish('alice', 'digest')).toMatchObject({ ok: true, data: { version: 1 } });
    const now = await view();
    expect(promptOf(now.def)).toBe('two');
    expect(now.draft).toBeNull();
  });

  it('a draft saved during the checks is not published in place of the one that was checked', async () => {
    await drafted('carol', 'one');
    // The publish reads the draft, and another one lands before it publishes: here, at its last check (the owner's copy).
    const real = t.storage.getMemory.bind(t.storage);
    let once = true;
    const spy = vi.spyOn(t.storage, 'getMemory').mockImplementation(async (owner: string, key: string) => {
      if (once && owner === t.ghii('alice') && key === `workflows.def.${t.installedId('digest')}`) {
        once = false;
        await drafted('carol', 'two');
      }
      return real(owner, key);
    });
    const out = await t.publish('alice', 'digest');
    spy.mockRestore();
    expect(once).toBe(false);
    expect(out).toMatchObject({ ok: false, status: 409, code: 'DRAFT_CHANGED' });
    const now = await view();
    expect(now).toMatchObject({ installed: null, published_version: null });
    expect(promptOf(now.draft?.def)).toBe('two');
  });

  it('a definition the caller may not install is refused before it is published', async () => {
    await drafted('carol', 'one');
    // An agent of alice that holds workflow:write alone: the steps read the owner's records, which costs memory:read.
    const weak = { roles: ['agent'], scopes: ['workflow:write'], principal: `helper#${t.ghii('alice')}` };
    const def = { ...asks('one'), steps: [{ ...asks('one').steps[0]!, required_to_function: { kind: 'deterministic', key: `organism.${ORG}.w.${WS}.laskut.x`, op: 'exists' } }] };
    expect((await t.draft('carol', 'digest', def)).ok).toBe(true);
    const out = await publishTeamWorkflow(deps(), t.agentOf('alice', 'helper', ['workflow:write', 'organism:read', 'organism:write']), t.where(), 'digest', weak, { afterInstall: async () => {} });
    expect(out).toMatchObject({ ok: false, status: 403, code: 'SCOPE_DENIED' });
    expect(await view()).toMatchObject({ installed: null, published_version: null });
    expect((await view()).draft).toBeTruthy();
  });

  it('an id the caller already uses for a personal workflow is refused before the version is published', async () => {
    await drafted('carol', 'one');
    const own = await saveWorkflow(t.storage, t.config, t.ghii('alice'), 'alice', t.installedId('digest'), {
      title: 'mine', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect',
      steps: [{ id: 'a', description: 'a', required_to_function: 'none', action: { kind: 'human-input', question: { prompt: 'Ready?', options: [{ id: 'y', label: 'Yes' }] } } }],
    }, t.ghii('alice'), { roles: ['owner'], scopes: [] });
    expect(own.ok).toBe(true);
    expect(await t.publish('alice', 'digest')).toMatchObject({ status: 409, code: 'ID_TAKEN' });
    expect(await view()).toMatchObject({ installed: null, published_version: null });
    expect((await getWorkflow(t.storage, t.ghii('alice'), t.installedId('digest')))?.title).toBe('mine');
  });

  it('two managers publish at once: one copy is installed, the index names it, and the other answer says so', async () => {
    await drafted('carol', 'one');
    expect((await t.publish('alice', 'digest')).ok).toBe(true);
    for (let round = 0; round < 5; round++) {
      await drafted('carol', `round ${round}`);
      const outs = await Promise.all([t.publish('alice', 'digest'), t.publish('bob', 'digest')]);
      expect(outs.some(o => o.ok), JSON.stringify(outs)).toBe(true);
      for (const o of outs) if (!o.ok) expect(['VERSION_CONFLICT', 'DRAFT_CHANGED', 'NOT_FOUND', 'NOT_PUBLISHED'], JSON.stringify(o)).toContain(o.code);
      const entry = await readTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest');
      expect((await holdersWithCopy()).map(n => t.ghii(n))).toEqual([entry!.holderGhii]);
      const def = await getWorkflow(t.storage, entry!.holderGhii, entry!.installedId);
      expect(def?.scope?.version).toBe(entry!.version);
      expect(promptOf(def)).toBe(`round ${round}`);
    }
  });

  it('two publishes of the same version by two managers leave one copy', async () => {
    await drafted('carol', 'one');
    expect(await t.publish('dave', 'digest')).toMatchObject({ status: 403, code: 'MANAGER_REQUIRED' });
    expect((await t.publish('alice', 'digest')).ok).toBe(true);
    // No draft: each takes the published version into use under their own name.
    await Promise.all([t.publish('alice', 'digest'), t.publish('bob', 'digest')]);
    const entry = await readTeamEntry(t.storage, TEAM_NODE, ORG, WS, 'digest');
    expect((await holdersWithCopy()).map(n => t.ghii(n))).toEqual([entry!.holderGhii]);
  });

  it('USE KEPT: a second publish moves the workflow, and the earlier holder\'s copy and timers go', async () => {
    await drafted('carol', 'one');
    expect((await t.publish('bob', 'digest')).ok).toBe(true);
    await drafted('carol', 'two');
    expect(await t.publish('alice', 'digest')).toMatchObject({ ok: true, data: { version: 2, movedFrom: t.ghii('bob') } });
    expect(await holdersWithCopy()).toEqual(['alice']);
    expect(t.dropped).toEqual([t.ghii('bob')]);
  });
});
