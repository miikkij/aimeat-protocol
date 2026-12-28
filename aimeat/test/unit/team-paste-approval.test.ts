/**
 * @file test/unit/team-paste-approval.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An answer pasted back into a team whose AI rules hold an agent's writes for a person: one call
 *   asks for every line and writes nothing, and once the lines are approved the same call writes them and
 *   asks for nothing more. A person's paste writes at once, and the same text pasted a second time is a
 *   second set of records that leaves the first as it is.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-paste-approval.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial (security review portion 88).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { CallerContext } from '../../src/services/caller-context.js';
import { setOrganismAgentPolicy } from '../../src/services/place/agent-policy-set.js';
import { importTeamPaste } from '../../src/services/team/prompt.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { makeTeamWorld, type TeamWorld } from '../helpers/team-world.js';

const TEXT = ['Here is what we settled.', 'DECISION: We open on Mondays | the hall is free', 'OPEN: Who holds the keys', 'BLOCKER: No light in the hall', 'WAITING: Alice signs the lease'].join('\n');
let w: TeamWorld;
let team = '';

beforeEach(async () => {
  w = await makeTeamWorld({ contentRiskMode: 'off', contentClassMode: 'off', classificationMode: 'off' });
  team = await w.team('alice', 'Sales');
});

const hold = async (level: 'L1' | 'L2') => {
  const c = w.as('alice');
  const set = await setOrganismAgentPolicy(w.deps, team, { principal: c.principal, owner: c.owner, roles: [...c.roles] }, { level });
  expect(set.ok).toBe(true);
};
const paste = (c: CallerContext, text = TEXT, dryRun = false) => importTeamPaste(w.deps, c, team, text, dryRun);
/** The records of the team that came from a paste: key without its suffix → value. */
async function pasted(): Promise<Map<string, Record<string, unknown>>> {
  const spaces = (await readTeamRecord(w.storage, team))!.workspaces;
  const rows = await Promise.all(Object.values(spaces).map(ws => w.storage.listAllMemory({ prefix: `organism.${team}.w.${ws}.shared.`, limit: 500 })));
  return new Map(rows.flatMap(r => r.items).filter(r => r.key.includes('.pasted-') && r.key.endsWith('.draft')).map(r => [r.key, r.value as Record<string, unknown>]));
}
const approvals = () => w.storage.listPendingApprovals(team);
async function approveAll(): Promise<number> {
  const waiting = (await approvals()).filter(a => a.status === 'pending');
  const at = new Date().toISOString();
  for (const a of waiting) await w.storage.updatePendingApproval(a.id, { status: 'approved', decidedBy: w.ghii('alice'), decidedAt: at, updatedAt: at });
  return waiting.length;
}

describe('an agent\'s paste where its writes wait for a person', () => {
  beforeEach(() => hold('L1'));

  it('asks for every line in one call, and the same call writes them all after the approval', async () => {
    const first = await paste(w.ai('alice'));
    expect(first).toMatchObject({ ok: false, status: 403, code: 'AGENT_APPROVAL_REQUIRED' });
    expect((await pasted()).size).toBe(0);
    // Asked again before the person decides: the same four, no more.
    expect(await paste(w.ai('alice'))).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    const asked = await approveAll();
    expect(await paste(w.ai('alice'))).toMatchObject({ ok: true, written: 4 });
    expect(asked).toBe(4);
    expect((first as { message: string }).message).toContain('4 of the 4 lines');
    expect([...(await pasted()).values()].map(v => v.title).sort()).toEqual(['Alice signs the lease', 'No light in the hall', 'We open on Mondays', 'Who holds the keys']);
    expect((await approvals()).filter(a => a.status === 'pending')).toEqual([]);
  });

  it('writes nothing while one line still waits, and says how many do', async () => {
    await paste(w.ai('alice'));
    const [one] = (await approvals()).filter(a => a.status === 'pending');
    const at = new Date().toISOString();
    await w.storage.updatePendingApproval(one!.id, { status: 'approved', decidedBy: w.ghii('alice'), decidedAt: at, updatedAt: at });
    const again = await paste(w.ai('alice'));
    expect(again).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    expect((again as { message: string }).message).toContain('3 of the 4 lines');
    expect((await pasted()).size).toBe(0);
    expect(await approveAll()).toBe(3);
    expect(await paste(w.ai('alice'))).toMatchObject({ ok: true, written: 4 });
  });

  it('a declined line is told as declined, and an approval passes no other text and no other agent', async () => {
    await paste(w.ai('alice'), 'OPEN: Who holds the keys');
    await approveAll();
    expect(await paste(w.ai('alice'), 'OPEN: Who holds the money')).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    await w.join(team, 'alice', 'bob');
    expect(await paste(w.ai('bob'), 'OPEN: Who holds the keys')).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_REQUIRED' });
    const other = (await approvals()).find(a => a.status === 'pending' && a.actor === w.ai('alice').principal)!;
    const at = new Date().toISOString();
    await w.storage.updatePendingApproval(other.id, { status: 'rejected', decidedBy: w.ghii('alice'), decidedAt: at, updatedAt: at });
    expect(await paste(w.ai('alice'), 'OPEN: Who holds the money')).toMatchObject({ ok: false, code: 'AGENT_APPROVAL_DECLINED' });
    expect(await paste(w.ai('alice'), 'OPEN: Who holds the keys')).toMatchObject({ ok: true, written: 1 });
  });

  it('a look first asks nobody and writes nothing; the person\'s own paste writes at once', async () => {
    expect(await paste(w.ai('alice'), TEXT, true)).toMatchObject({ ok: true, dry_run: true, written: 0 });
    expect(await approvals()).toEqual([]);
    expect(await paste(w.as('alice'))).toMatchObject({ ok: true, written: 4 });
    expect(await approvals()).toEqual([]);
  });
});

describe('a paste where nothing waits', () => {
  it.each([['no rules', null], ['a level that holds no write', 'L2' as const]])('writes at once for a person and an agent: %s', async (_n, level) => {
    if (level) await hold(level);
    expect(await paste(w.as('alice'), 'OPEN: Who holds the keys')).toMatchObject({ ok: true, written: 1 });
    expect(await paste(w.ai('alice'), 'OPEN: Who holds the keys')).toMatchObject({ ok: true, written: 1 });
    expect((await pasted()).size).toBe(2);
    expect(await approvals()).toEqual([]);
  });

  it('the same text a second time is a second set, and a record of the first that was changed or archived stays as it is', async () => {
    await paste(w.as('alice'));
    const [[key]] = [...(await pasted())].filter(([k]) => k.includes('.shared.items.'));
    const id = key!.split('.').at(-2)!;
    await w.byHand(team, 'alice', 'shared', { id, title: 'Who holds the keys', status: 'done', owner: 'alice' });
    expect(await paste(w.as('alice'))).toMatchObject({ ok: true, written: 4 });
    const now = await pasted();
    expect(now.size).toBe(8);
    expect(now.get(key!)).toMatchObject({ status: 'done' });
    for (const [k, v] of now) expect(k).toContain(`.${String(v.id)}.draft`);
    // Every record of a set put away: the next paste is a set of its own again, not a write to them.
    for (const k of now.keys()) await w.storage.archiveMemoryByKey(k, { archivedRoot: k, archivedBy: w.ghii('alice'), archivedAt: new Date().toISOString(), match: 'exact' });
    expect(await paste(w.as('alice'))).toMatchObject({ ok: true, written: 4 });
    expect((await pasted()).size).toBe(4);
  });
});
