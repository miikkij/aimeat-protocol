/**
 * @file test/unit/team-handovers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work from one team to another (services/team/handovers.ts, handover-view.ts, copy-label.ts),
 *   on an in-memory node with teams made by the real setup: the terms, the answers to them, taking,
 *   returning and correcting, two people at once, a step that fails, classification, what each side sees,
 *   what waits for whom, and what a deleted team leaves.
 * @usage pnpm exec vitest run test/unit/team-handovers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller, teamStatusForCaller, teamWaitingForCaller } from '../../src/services/team/for-caller.js';
import { proposeToTeam } from '../../src/services/team/proposals.js';
import { readTeamRecord, updateTeamRecord } from '../../src/services/team/record.js';
import { buildTeamPrompt } from '../../src/services/team/prompt.js';
import { grantsOf } from '../../src/services/team/setup.js';
import { teamWeekRecords } from '../../src/services/team/weekly-report.js';
import { shareTeamDecision } from '../../src/services/team/share-decision.js';
import { askUnit, answerTeam } from '../../src/services/team/unit-links.js';
import { takeBlocker, markForTeams, answerDecision } from '../../src/services/team/unit-acts.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { deleteOrganismRecords } from '../../src/services/organism/lifecycle.js';
import { labelActorOf, memoryTarget, setLabel } from '../../src/services/classification/labels.js';
import { effectiveLabel } from '../../src/services/classification/effective.js';
import { finishWork, returnWork, sendWork, setIntake, takeWork, takenItemId, withdrawWork } from '../../src/services/team/handovers.js';
import { handoverWaiting, readHandover, readHandovers, readIntake } from '../../src/services/team/handover-view.js';

let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let sales = '';
let delivery = '';
let terms: { id: string; text: string }[] = [];
const as = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);

async function account(name: string): Promise<void> {
  const now = new Date().toISOString();
  await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
  await storage.createGHII({ username: name, nodeId: config.nodeId, ghii: `${name}@${config.nodeId}`, displayName: name, ownerName: name, verificationLevel: 0, totpEnabled: false, locale: 'en', createdAt: now, updatedAt: now });
}
async function join(org: string, inviter: string, name: string): Promise<void> {
  const [organism, record] = [(await storage.getOrganism(org))!, (await readTeamRecord(storage, org))!];
  await addOrganismMember(storage, config, { organism, inviterGhii: inviter, inviteeRaw: name, role: 'member', workspaces: grantsOf(record) });
}
async function makeTeam(lead: string, name: string): Promise<string> {
  const made = await teamSetupForCaller(deps, as(lead), { dry_run: false, teams: [{ name, language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  return made.teams[0].organism_id!;
}
const refused = (code: string) => expect.objectContaining({ code });
const notes = async (name: string) => (await storage.listAllMemory({ prefix: 'notif.', limit: 200 })).items
  .filter(r => r.ownerGaii.startsWith(`${name}@`)).map(r => r.value as { type?: string; title?: string }).filter(v => String(v.type).startsWith('team_work'));
const kinds = async (name: string) => (await notes(name)).map(n => n.type).sort();
const met = (missing: number[] = []) => terms.map((t, i) => ({ term: t.id, state: missing.includes(i) ? 'missing' : 'met', basis: missing.includes(i) ? 'Nobody has asked' : 'The signed offer' }));
const send = (extra: Record<string, unknown> = {}) => sendWork(deps, as('alice'), sales, { to: delivery, title: 'Harbour delivery', text: 'Agreed on two phases.', checks: met(), ...extra });
const open = async (who: string, org: string) => {
  const r = await buildTeamPrompt(deps, as(who), org);
  return r.ok ? r.prompt : '';
};

// alice leads sales, carol is its member; bob leads delivery, dave is its member; erin is in neither.
beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  for (const n of ['alice', 'bob', 'carol', 'dave', 'erin']) await account(n);
  sales = await makeTeam('alice', 'Sales');
  delivery = await makeTeam('bob', 'Delivery');
  await join(sales, 'alice', 'carol');
  await join(delivery, 'bob', 'dave');
  terms = (await setIntake(deps, as('bob'), delivery, { on: true, takes: 'Sold projects', terms: ['The scope is written', 'The customer contact is named'] })).intake!.terms;
});

describe('the terms', () => {
  it('a lead writes them, a term that stays keeps its id, and a member does not write them', async () => {
    const next = await setIntake(deps, as('bob'), delivery, { on: true, terms: ['The customer contact is named', 'The dates are agreed'] });
    expect(next.intake!.terms[0].id).toBe(terms[1].id);
    expect(next.intake!.takes).toBe('Sold projects');
    await expect(setIntake(deps, as('dave'), delivery, { on: true, terms: ['x'] })).rejects.toEqual(refused('LEADS_ONLY'));
    await expect(setIntake(deps, as('bob'), delivery, { on: true, terms: [] })).rejects.toEqual(refused('INVALID_INPUT'));
    await expect(setIntake(deps, as('bob'), delivery, { on: true, receivers: ['erin'] })).rejects.toEqual(refused('NOT_A_MEMBER'));
  });

  it('a member of the sending team reads them, and nothing else of the team; a team without them takes nothing', async () => {
    const got = await readIntake(deps, as('carol'), sales, `https://node.example/v1/profile?tab=organisms&org=${delivery}#team-handovers`);
    expect(got).toEqual({ organism_id: delivery, team: 'Delivery', takes: 'Sold projects', terms });
    await expect(readIntake(deps, as('erin'), sales, delivery)).rejects.toEqual(refused('NOT_FOUND'));
    await expect(readIntake(deps, as('bob'), delivery, sales)).rejects.toEqual(refused('NO_INTAKE'));
    await setIntake(deps, as('bob'), delivery, { on: false });
    await expect(send()).rejects.toEqual(refused('NO_INTAKE'));
    expect(await open('alice', sales)).not.toContain('Harbour delivery');
  });
});

describe('sending', () => {
  it('every term needs an answer and what it rests on; a missing one goes and is seen', async () => {
    await expect(send({ checks: met().slice(1) })).rejects.toEqual(refused('TERMS_OPEN'));
    await expect(send({ checks: met().map(c => ({ ...c, basis: ' ' })) })).rejects.toEqual(refused('TERMS_OPEN'));
    await expect(send({ text: '' })).rejects.toEqual(refused('INVALID_INPUT'));
    const sent = await send({ checks: met([1]) });
    expect(sent).toMatchObject({ to: 'Delivery', rev: 1, missing: ['The customer contact is named'] });
    expect((await readHandovers(deps, as('dave'), delivery)).incoming).toMatchObject([{ id: sent.id, state: 'sent', team: 'Sales', title: 'Harbour delivery', missing: ['The customer contact is named'] }]);
    const whole = await readHandover(deps, as('dave'), delivery, sent.id);
    expect(whole).toMatchObject({ direction: 'in', text: 'Agreed on two phases.', checks: [{ term: 'The scope is written', state: 'met', basis: 'The signed offer' }, { state: 'missing' }] });
  });

  it('an open matter becomes the work, leaves the team\'s open matters, and comes back when withdrawn', async () => {
    const w = await proposeToTeam(deps, as('carol'), sales, [{ kind: 'open', title: 'Deliver the harbour', detail: 'Two phases' }], true);
    const item = w.written[0].record;
    expect(await open('alice', sales)).toContain('Deliver the harbour');
    const sent = await send({ item, title: undefined, text: undefined });
    expect(sent.title).toBe('Deliver the harbour');
    expect(await open('alice', sales)).not.toContain('Deliver the harbour');
    expect((await teamWeekRecords(storage, sales, (await readTeamRecord(storage, sales))!, Date.now())).open).toBe(0);
    await expect(send({ item })).rejects.toEqual(refused('ALREADY_SENT'));
    await expect(withdrawWork(deps, as('carol'), sales, sent.id)).rejects.toEqual(refused('NOT_YOURS'));
    await withdrawWork(deps, as('alice'), sales, sent.id);
    expect(await open('alice', sales)).toContain('Deliver the harbour');
    expect((await readHandovers(deps, as('bob'), delivery)).incoming).toEqual([]);
  });

  it('a step that fails leaves the matter as it was', async () => {
    const item = (await proposeToTeam(deps, as('alice'), sales, [{ kind: 'open', title: 'Deliver the harbour', detail: 'Two phases' }], true)).written[0].record;
    await updateTeamRecord(storage, config, delivery, t => {
      const at = new Date().toISOString();
      t.incoming = Array.from({ length: 40 }, (_, i) => ({ id: `x${i}`, organism_id: 'other', item: 'i', rev: 1, state: 'sent' as const, by: 'erin', at, changed_at: at, returns: [] }));
    });
    await expect(send({ item })).rejects.toEqual(refused('INTAKE_FULL'));
    expect(await open('alice', sales)).toContain('Deliver the harbour');
  });

  it('nobody outside the team sends for it', async () => {
    await expect(sendWork(deps, as('erin'), sales, { to: delivery, title: 'x', text: 'y', checks: met() })).rejects.toEqual(refused('NOT_FOUND'));
    await expect(sendWork(deps, as('bob'), sales, { to: delivery, title: 'x', text: 'y', checks: met() })).rejects.toEqual(refused('NOT_FOUND'));
  });
});

describe('taking and returning', () => {
  it('whoever takes it owns it in their own team, and the sender sees who and how it ended', async () => {
    const { id } = await send({ refs: ['https://node.example/offer'] });
    expect(await takeWork(deps, as('dave'), delivery, id, {})).toMatchObject({ who: 'dave', record: takenItemId(id) });
    expect(await open('bob', delivery)).toContain('Harbour delivery');
    expect((await readHandovers(deps, as('carol'), sales)).outgoing).toMatchObject([{ id, state: 'taken', team: 'Delivery', who: 'dave' }]);
    await expect(finishWork(deps, as('erin'), delivery, id, {})).rejects.toEqual(refused('NOT_FOUND'));
    await finishWork(deps, as('dave'), delivery, id, { answer: 'Delivered on Friday' });
    expect((await readHandovers(deps, as('alice'), sales)).outgoing).toMatchObject([{ state: 'done', answer: 'Delivered on Friday' }]);
    expect(await kinds('alice')).toEqual(['team_work_done', 'team_work_taken']);
  });

  it('two at the same moment: one has it, and a taken work is neither withdrawn nor returned nor sent again', async () => {
    const { id } = await send();
    const both = await Promise.allSettled([takeWork(deps, as('bob'), delivery, id, {}), takeWork(deps, as('dave'), delivery, id, {})]);
    expect(both.map(r => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    const winner = (both.find(r => r.status === 'fulfilled') as PromiseFulfilledResult<{ who: string }>).value.who;
    expect((await readHandovers(deps, as('bob'), delivery)).incoming).toMatchObject([{ state: 'taken', who: winner }]);
    await expect(withdrawWork(deps, as('alice'), sales, id)).rejects.toEqual(refused('TAKEN'));
    await expect(returnWork(deps, as('bob'), delivery, id, { reason: 'x' })).rejects.toEqual(refused('TAKEN'));
    await expect(send({ id })).rejects.toEqual(refused('TAKEN'));
  });

  it('a lead gives it to a member, a member does not, and nobody outside takes it', async () => {
    const { id } = await send();
    await expect(takeWork(deps, as('dave'), delivery, id, { who: 'bob' })).rejects.toEqual(refused('LEADS_ONLY'));
    await expect(takeWork(deps, as('bob'), delivery, id, { who: 'erin' })).rejects.toEqual(refused('NOT_A_MEMBER'));
    await expect(takeWork(deps, as('alice'), delivery, id, {})).rejects.toEqual(refused('NOT_FOUND'));
    await takeWork(deps, as('bob'), delivery, id, { who: 'dave' });
    expect(await kinds('dave')).toEqual(['team_work_given']);
  });

  it('a return needs its reason, the sender corrects it, and it is the same work', async () => {
    const { id } = await send();
    await expect(returnWork(deps, as('dave'), delivery, id, {})).rejects.toEqual(refused('INVALID_INPUT'));
    await returnWork(deps, as('dave'), delivery, id, { reason: 'Who do we call?', checks: [{ term: terms[1].id, state: 'missing' }] });
    await expect(takeWork(deps, as('bob'), delivery, id, {})).rejects.toEqual(refused('RETURNED'));
    expect((await readHandovers(deps, as('carol'), sales)).outgoing).toMatchObject([{ id, state: 'returned', reason: 'Who do we call?', returned: 1 }]);
    expect(await send({ id, to: undefined, title: undefined, text: 'Call Maria.' })).toMatchObject({ id, rev: 2 });
    expect(await readHandover(deps, as('bob'), delivery, id)).toMatchObject({ state: 'sent', title: 'Harbour delivery', text: 'Call Maria.', returns: [{ reason: 'Who do we call?', checks: [{ text: 'The customer contact is named', state: 'missing' }] }] });
  });

  it('one record alone hands nothing over', async () => {
    const { id } = await send();
    await updateTeamRecord(storage, config, delivery, t => { t.incoming![0].item = 'somebody-elses'; });
    expect((await readHandovers(deps, as('bob'), delivery)).incoming).toMatchObject([{ title: null }]);
    await expect(takeWork(deps, as('bob'), delivery, id, {})).rejects.toEqual(refused('NOT_READABLE'));
  });
});

describe('what waits, and the figures', () => {
  it('work waits for the receivers, a returned one for whoever sent it', async () => {
    const { id } = await send();
    expect(await handoverWaiting(deps, as('bob'))).toMatchObject([{ organism_id: delivery, needs: 'take', count: 1, first: 'Harbour delivery' }]);
    expect(await handoverWaiting(deps, as('dave'))).toEqual([]);
    await setIntake(deps, as('bob'), delivery, { on: true, receivers: ['dave'] });
    expect(await handoverWaiting(deps, as('dave'))).toMatchObject([{ needs: 'take' }]);
    expect(await handoverWaiting(deps, as('bob'))).toEqual([]);
    // "What waits for me?" in a chat names the same work, and nothing to somebody it does not wait for.
    const asked = async (who: string) => { const r = await teamWaitingForCaller(deps, as(who)); return r.ok ? r.to_decide : null; };
    expect(await asked('dave')).toMatchObject([{ organism_id: delivery, team: 'Delivery', kind: 'handover', needs: 'take', count: 1, first: 'Harbour delivery', act_with: 'aimeat_team_handover' }]);
    expect(await asked('bob')).toEqual([]);
    await returnWork(deps, as('dave'), delivery, id, { reason: 'x' });
    expect(await asked('dave')).toEqual([]);
    expect(await asked('alice')).toMatchObject([{ organism_id: sales, kind: 'handover', needs: 'fix' }]);
    expect(await handoverWaiting(deps, as('alice'))).toMatchObject([{ organism_id: sales, needs: 'fix', first: 'Harbour delivery' }]);
    expect(await handoverWaiting(deps, as('carol'))).toEqual([]);
    const status = await teamStatusForCaller(deps, as('alice'), sales);
    expect(status.ok && status.teams[0].handover_waiting).toEqual([{ needs: 'fix', count: 1, first: 'Harbour delivery' }]);
  });

  it('the figures say nothing under three, and name no sender', async () => {
    for (const n of [1, 2, 3]) {
      const { id } = await send({ title: `Work ${n}` });
      if (n < 3) expect((await readHandovers(deps, as('dave'), delivery)).first_time).toBeNull();
      if (n === 1) { await returnWork(deps, as('bob'), delivery, id, { reason: 'x', checks: [{ term: terms[1].id, state: 'missing' }] }); await send({ id }); }
      await takeWork(deps, as('bob'), delivery, id, {});
    }
    expect(await readHandovers(deps, as('dave'), delivery)).toMatchObject({ first_time: 0.67, most_missing: { text: 'The customer contact is named', count: 1 } });
  });

  it('teams to choose from take work in, and a stranger\'s team is not named', async () => {
    expect((await readHandovers(deps, as('alice'), sales)).targets).toEqual([]);
    await send();
    expect((await readHandovers(deps, as('alice'), sales)).targets).toEqual([{ organism_id: delivery, name: 'Delivery' }]);
  });
});

describe('a deleted team', () => {
  it('the receiver goes: what it had not finished is the sender\'s open matter again', async () => {
    const a = await send({ title: 'Waiting work' });
    const b = await send({ title: 'Taken work' });
    const c = await send({ title: 'Finished work' });
    for (const x of [b, c]) await takeWork(deps, as('bob'), delivery, x.id, {});
    await finishWork(deps, as('bob'), delivery, c.id, {});
    expect(a.id).not.toBe(b.id);
    await deleteOrganismRecords(storage, config.nodeId, delivery, config);
    const now = await open('alice', sales);
    expect(now).toContain('Waiting work');
    expect(now).toContain('Taken work');
    expect(now).not.toContain('Finished work');
    expect((await readHandovers(deps, as('alice'), sales)).outgoing).toEqual([]);
  });

  it('the sender goes: nothing of it waits in the receiver, and what was taken stays there', async () => {
    const a = await send({ title: 'Waiting work' });
    const b = await send({ title: 'Taken work' });
    await takeWork(deps, as('bob'), delivery, b.id, {});
    await deleteOrganismRecords(storage, config.nodeId, sales, config);
    expect((await readTeamRecord(storage, delivery))!.incoming).toEqual([]);
    expect(await open('bob', delivery)).toContain('Taken work');
    await expect(readHandover(deps, as('bob'), delivery, a.id)).rejects.toEqual(refused('NOT_FOUND'));
  });
});

describe('a copy keeps its classification', () => {
  const at = async (org: string, ws: 'shared' | 'decisions', id: string) => memoryTarget('', `organism.${org}.w.${(await readTeamRecord(storage, org))!.workspaces[ws]}.shared.${ws === 'shared' ? 'items' : 'decisions'}.${id}.draft`);
  const labelOf = async (org: string, ws: 'shared' | 'decisions', id: string) => (await effectiveLabel(deps, await at(org, ws, id))).label;
  const classify = async (who: string, org: string, ws: 'shared' | 'decisions', id: string) => {
    await setLabel(deps, labelActorOf({ sub: who, owner: who, roles: ['owner'] }, config.nodeId), await at(org, ws, id), { label: 'luottamuksellinen' });
    expect(await labelOf(org, ws, id)).toBe('luottamuksellinen');
  };
  beforeEach(() => { config.classificationMode = 'all'; });

  it('a work that another team takes', async () => {
    const { id } = await send();
    await classify('alice', sales, 'shared', `sent-${id}`);
    await takeWork(deps, as('bob'), delivery, id, {});
    expect(await labelOf(delivery, 'shared', takenItemId(id))).toBe('luottamuksellinen');
  });

  it('a blocker a unit takes, a decision a team adopts, and a decision shared with a team', async () => {
    await askUnit(deps, as('alice'), sales, { to: delivery });
    await answerTeam(deps, as('bob'), delivery, sales, { accept: true });
    const blocker = (await proposeToTeam(deps, as('alice'), sales, [{ kind: 'blocker', title: 'The test bench is broken' }], true)).written[0].record;
    await classify('alice', sales, 'shared', blocker);
    const taken = await takeBlocker(deps, as('bob'), delivery, { team: sales, item: blocker });
    expect(await labelOf(delivery, 'shared', taken.record)).toBe('luottamuksellinen');

    const decision = (await proposeToTeam(deps, as('bob'), delivery, [{ kind: 'decision', title: 'Every project keeps a risk list' }], true)).written[0].record;
    await classify('bob', delivery, 'decisions', decision);
    await markForTeams(deps, as('bob'), delivery, { decision, on: true });
    const adopted = await answerDecision(deps, as('alice'), sales, { decision, adopt: true });
    expect(await labelOf(sales, 'decisions', adopted.record)).toBe('luottamuksellinen');

    const other = await makeTeam('bob', 'Support');
    const shared = await shareTeamDecision(deps, as('bob'), { organismId: delivery, decisionId: decision, to: [other], dryRun: false });
    expect(shared.ok && shared.targets[0]).toMatchObject({ result: 'share' });
    expect(await labelOf(other, 'decisions', (shared as { targets: { record_id: string }[] }).targets[0].record_id)).toBe('luottamuksellinen');
  });
});
