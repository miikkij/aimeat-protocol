/**
 * @file test/unit/team-record-write-gate.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A write of a team's own record through memory that turns the team's approval gate off
 *   (services/team-record/gate-hold.ts teamRecordWriteGate) waits for a lead, as the team tool's change does,
 *   through the single write, the patch, the restore from the bin and a batch entry.
 *
 *   Usage: the lead in person is immediate; an agent's write that leaves the gate on lands; an agent's
 *   own copy, which decides nothing, lands; after a lead's yes the same write lands.
 *   Attack: the gate off in the value, a value that is no team record, a lifetime; a copy an admin's agent
 *   leaves for the day that admin is a lead; a delete of the record, or of the whole team, while the team is
 *   archived.
 *   Edge: a restore of a co-lead's older copy; an entry a batch skips asks nobody.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-record-write-gate.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-27 — The delete of a whole archived team (Jouni, 2026-12-27).
 *   v1.1.0 — 2026-12-27 — An admin's copy, and the delete of an archived team's record (security review portion 80).
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 80).
 */
import type { Request } from 'express';
import { beforeEach, describe, expect, it } from 'vitest';
import { batchWriteAsks } from '../../src/routes/memory/batch-guards.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { deleteMemoryRecord, restoreMemoryRecord } from '../../src/services/memory-bin/bin.js';
import { patchMemoryRecord, type MemoryPatchInput } from '../../src/services/memory-patch/patch.js';
import { writeMemoryRecord } from '../../src/services/memory/write.js';
import { organismArchiveOp } from '../../src/services/organism/operations/archive-op.js';
import { deleteOrganismOp } from '../../src/services/organism/operations/delete-op.js';
import { teamDeleteGate } from '../../src/services/team-record/action-gate.js';
import { addOrganismOwner } from '../../src/services/organism/ownership.js';
import { readTeamRecord, teamRecordKey } from '../../src/services/team-record/record.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

const SCOPES = ['organism:read', 'organism:write', 'organism:direct', 'memory:read', 'memory:write', 'memory:delete', 'memory:write-as-owner', 'memory:write-reserved'];

let w: TeamWorld;
let team = '';
let key = '';
type Value = Record<string, unknown>;

beforeEach(async () => {
  w = await makeTeamWorld();
  team = await w.team('alice', 'Sales');
  key = teamRecordKey(team);
});

const agentOf = (name: string) => `claude#${w.ghii(name)}`;
const copyOf = async (name: string) => (await w.storage.getMemory(w.ghii(name), key))!;
const gate = async () => (await readTeamRecord(w.storage, team))?.approvalGate !== false;
const asked = async () => (await w.storage.listPendingApprovals(team)).map(a => [a.action, a.status]);

const write = (value: unknown, by: 'person' | 'agent' = 'agent', more: { target?: string; ttlHours?: number } = {}) => writeMemoryRecord(w.deps, {
  principal: by === 'agent' ? agentOf('alice') : w.ghii('alice'), targetGaii: more.target ?? w.ghii('alice'),
  scopes: by === 'agent' ? SCOPES : [], roles: [by === 'agent' ? 'agent' : 'owner'],
}, { key, value, visibility: 'private', pipeline: 'rest.memory', ...(more.ttlHours ? { ttlHours: more.ttlHours } : {}) });

const patch = (change: Value, by: 'person' | 'agent', more: Partial<MemoryPatchInput> = {}) => {
  const auth = by === 'agent' ? { sub: agentOf('alice'), owner: 'alice', roles: ['agent'], scopes: SCOPES } : { sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] };
  return patchMemoryRecord(w.deps, {
    auth, caller: callerFromAuth(auth, w.config.nodeId, w.storage), reader: readerFor(w.deps, auth), organismChecked: true,
  }, { key, patch: change, ownerScope: by === 'agent', ...more });
};
const REQUIRED = { ok: false, status: 403, code: 'TEAM_APPROVAL_REQUIRED' };

describe('a write of the team record that turns the approval gate off', () => {
  it.each<[string, (v: Value) => ReturnType<typeof write>]>([
    ['with the gate off', v => write({ ...v, approvalGate: false })],
    ['that is no team record any more', () => write({ note: 'x' })],
    ['with a lifetime', v => write(v, 'agent', { ttlHours: 1 })],
  ])('by the lead\'s agent, %s, waits for a lead and stores nothing', async (_how, ask) => {
    const before = await copyOf('alice');
    expect(await ask(before.value as Value)).toMatchObject(REQUIRED);
    expect(await ask(before.value as Value)).toMatchObject(REQUIRED);
    expect((await copyOf('alice')).version).toBe(before.version);
    expect(await gate()).toBe(true);
    expect(await asked()).toEqual([['team:gate-off', 'pending']]);
  });

  it('waits as a patch too, on the same approval, and lands once a lead said yes', async () => {
    const { value } = await copyOf('alice');
    expect(await write({ ...(value as Value), approvalGate: false })).toMatchObject(REQUIRED);
    expect(await patch({ approvalGate: false }, 'agent')).toMatchObject(REQUIRED);
    const [approval] = await w.storage.listPendingApprovals(team);
    expect(await asked()).toHaveLength(1);
    const now = new Date().toISOString();
    await w.storage.updatePendingApproval(approval.id, { status: 'approved', decidedBy: w.ghii('alice'), decidedAt: now, updatedAt: now }, { status: 'pending' });
    expect(await patch({ approvalGate: false }, 'agent')).toMatchObject({ ok: true });
    expect(await gate()).toBe(false);
  });

  it('use kept: the lead in person is immediate, and every other change of an agent lands', async () => {
    expect(await patch({ descriptionByLang: { en: 'Who sells' } }, 'agent')).toMatchObject({ ok: true });
    const { value } = await copyOf('alice');
    expect(await write(value)).toMatchObject({ ok: true });
    // The agent's own copy is not the one the team is read from.
    expect(await write({ ...(value as Value), approvalGate: false }, 'agent', { target: agentOf('alice') })).toMatchObject({ ok: true });
    expect(await gate()).toBe(true);
    expect(await patch({ approvalGate: false }, 'person')).toMatchObject({ ok: true });
    expect(await gate()).toBe(false);
    expect(await asked()).toEqual([]);
  });

  it('out of the bin: a co-lead\'s older copy with the gate off waits for a lead', async () => {
    const live = await copyOf('alice');
    expect(await addOrganismOwner(w.storage, w.config, (await w.storage.getOrganism(team))!, 'bob', { seatNonMember: true })).toMatchObject({ ok: true });
    await w.storage.setMemory({ ...live, value: { ...(live.value as Value), approvalGate: false }, version: live.version + 1 });
    expect(await w.storage.deleteMemory(w.ghii('alice'), key, w.ghii('alice'))).toBe(true);
    await w.storage.setMemory({ ...live, ownerGaii: w.ghii('bob'), version: 1 });
    expect(await gate()).toBe(true);
    const restore = (by: 'person' | 'agent') => restoreMemoryRecord(w.deps, {
      caller: by === 'agent' ? agentOf('alice') : w.ghii('alice'), ownerName: 'alice', key, ownerScope: true,
      roles: [by === 'agent' ? 'agent' : 'owner'], scopes: by === 'agent' ? SCOPES : [],
    });
    expect(await restore('agent')).toMatchObject(REQUIRED);
    expect(await w.storage.getMemory(w.ghii('alice'), key)).toBeNull();
    expect(await restore('person')).toMatchObject({ ok: true });
  });

  it('by an admin\'s agent on the admin\'s own copy waits too, because the copy decides once the admin is a lead', async () => {
    await w.join(team, 'alice', 'bob');
    const { value } = await copyOf('alice');
    const own = (by: 'person' | 'agent', off: boolean) => writeMemoryRecord(w.deps, {
      principal: by === 'agent' ? agentOf('bob') : w.ghii('bob'), targetGaii: w.ghii('bob'), scopes: by === 'agent' ? SCOPES : [], roles: [by === 'agent' ? 'agent' : 'owner'],
    }, { key, value: { ...(value as Value), ...(off ? { approvalGate: false } : {}) }, visibility: 'private', pipeline: 'rest.memory' });
    // A plain member writes no copy of the record at all.
    expect(await own('agent', true)).toMatchObject({ ok: false });
    expect(await w.storage.getMemory(w.ghii('bob'), key)).toBeNull();

    await w.storage.updateMembership((await w.storage.getMembership(team, 'bob'))!.id, { role: 'admin' });
    expect(await own('agent', true)).toMatchObject(REQUIRED);
    expect(await asked()).toEqual([['team:gate-off', 'pending']]);
    // Use kept: a copy that leaves the gate on lands, and the admin in person asks nobody.
    expect(await own('agent', false)).toMatchObject({ ok: true });
    expect(await addOrganismOwner(w.storage, w.config, (await w.storage.getOrganism(team))!, 'bob', { seatNonMember: true })).toMatchObject({ ok: true });
    expect(await gate()).toBe(true);
    expect(await own('person', true)).toMatchObject({ ok: true });
  });

  it('a delete of the record of an archived team waits, and the team comes back with its gate', async () => {
    const caller = (by: 'person' | 'agent') => ({
      principal: by === 'agent' ? agentOf('alice') : w.ghii('alice'), ownerName: 'alice', roles: [by === 'agent' ? 'agent' : 'owner'], scopes: by === 'agent' ? SCOPES : [],
    });
    const drop = (by: 'person' | 'agent', k = key) => { const { principal, ...c } = caller(by); return deleteMemoryRecord(w.deps, { ...c, caller: principal, key: k, ownerScope: true }); };
    const other = `organism.${team}.meta.readme`;
    const live = await copyOf('alice');
    await w.storage.setMemory({ ...live, key: other, value: { text: 'x' }, version: 1 });
    expect(await organismArchiveOp(w.deps, caller('agent'), team, 'archive', { level: 'organism' })).toMatchObject({ ok: true });
    expect(await drop('agent')).toMatchObject(REQUIRED);
    // Use kept: every other record of an archived team, as before.
    expect(await drop('agent', other)).toMatchObject({ ok: true });
    expect(await asked()).toEqual([['team:delete', 'pending']]);
    expect(await organismArchiveOp(w.deps, caller('agent'), team, 'unarchive', { level: 'organism' })).toMatchObject({ ok: true });
    expect(await readTeamRecord(w.storage, team)).not.toBeNull();
    expect(await gate()).toBe(true);
    expect(await organismArchiveOp(w.deps, caller('person'), team, 'archive', { level: 'organism' })).toMatchObject({ ok: true });
    expect(await drop('person')).toMatchObject({ ok: true });
  });

  describe('a delete of the whole team while it is archived', () => {
    const callerOf = (by: 'person' | 'agent') => (by === 'agent' ? w.ai('alice', SCOPES) : w.as('alice'));
    const archive = async (action: 'archive' | 'unarchive') => expect(await organismArchiveOp(w.deps,
      { principal: agentOf('alice'), ownerName: 'alice', roles: ['agent'], scopes: SCOPES }, team, action, { level: 'organism' })).toMatchObject({ ok: true });
    const drop = (by: 'person' | 'agent') => deleteOrganismOp(w.deps, callerOf(by), team);
    const keysOf = async () => (await w.storage.listAllMemory({ prefix: `organism.${team}.`, limit: 200, archived: 'include' })).items.map(r => r.key).sort();

    it('by an agent waits for a lead, changes nothing until then, and runs after the lead\'s yes', async () => {
      const before = await keysOf();
      await archive('archive');
      expect(await drop('agent')).toMatchObject(REQUIRED);
      expect(await drop('agent')).toMatchObject(REQUIRED);
      expect(await asked()).toEqual([['team:delete', 'pending']]);
      expect(await w.storage.getOrganism(team)).toMatchObject({ id: team, archived: true });
      expect(await keysOf()).toEqual(before);
      // Brought back it is the team it was.
      await archive('unarchive');
      expect(await gate()).toBe(true);
      await archive('archive');

      const [approval] = await w.storage.listPendingApprovals(team);
      const now = new Date().toISOString();
      await w.storage.updatePendingApproval(approval.id, { status: 'approved', decidedBy: w.ghii('alice'), decidedAt: now, updatedAt: now }, { status: 'pending' });
      expect(await drop('agent')).toMatchObject({ ok: true });
      expect(await w.storage.getOrganism(team)).toBeNull();
    });

    it('as a part of a package install that is removed, waits too', async () => {
      const keys = [`organism.${team}.*`, `organism.${team}.w.${(await readTeamRecord(w.storage, team))!.workspaces.shared}.*`];
      await archive('archive');
      expect(await teamDeleteGate(w.deps, { principal: agentOf('alice'), roles: ['agent'] }, keys, 'remove the package install Kit')).toMatchObject({ status: 403, code: 'TEAM_APPROVAL_REQUIRED' });
      // Use kept: one workspace of an archived team, as before.
      expect(await teamDeleteGate(w.deps, { principal: agentOf('alice'), roles: ['agent'] }, keys.slice(1))).toBeNull();
    });

    it('use kept: the owner in person is immediate', async () => {
      await archive('archive');
      expect(await drop('person')).toMatchObject({ ok: true });
      expect(await w.storage.getOrganism(team)).toBeNull();
    });

    it('use kept: an agent\'s delete of a team whose gate is off asks nobody', async () => {
      expect(await patch({ approvalGate: false }, 'person')).toMatchObject({ ok: true });
      await archive('archive');
      expect(await drop('agent')).toMatchObject({ ok: true });
      expect(await w.storage.getOrganism(team)).toBeNull();
    });
  });

  it('as an entry of a batch: refused in its own words, and an entry that is skipped asks nobody', async () => {
    const { value } = await copyOf('alice');
    const off = { ...(value as Value), approvalGate: false };
    const batch = (roles: string[], skipsExisting: boolean) => batchWriteAsks(w.deps,
      { auth: { sub: roles.includes('owner') ? 'alice' : agentOf('alice'), owner: 'alice', roles, scopes: SCOPES } } as unknown as Request,
      w.ghii('alice'), key, off, { skipsExisting });
    expect(await batch(['agent'], true)).not.toHaveProperty('refusal');
    expect(await batch(['owner'], false)).not.toHaveProperty('refusal');
    expect(await asked()).toEqual([]);
    expect(await batch(['agent'], false)).toMatchObject({ refusal: expect.stringContaining('TEAM_APPROVAL_REQUIRED') as string });
    expect(await asked()).toEqual([['team:gate-off', 'pending']]);
  });
});
