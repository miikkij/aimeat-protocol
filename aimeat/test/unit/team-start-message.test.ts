/**
 * @file test/unit/team-start-message.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The message that starts a team's shared work (services/team/start-message.ts), on an
 *   in-memory node: which matter it names, that a dry run sends nothing, one per person in seven days
 *   also when two sends meet, who may send, and when the weekly sending leaves a person alone.
 * @usage pnpm exec vitest run test/unit/team-start-message.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { agentSessionCaller, callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import { teamSetupForCaller, teamStatusForCaller } from '../../src/services/team/for-caller.js';
import { grantsOf } from '../../src/services/team/internal/setup.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { readTeamRecord } from '../../src/services/team-record/record.js';
import { answeringProposal, proposeToTeam } from '../../src/services/team/proposals.js';
import { pickExample, runWeeklyStartMessages, sendStartMessages, setWeeklyStart } from '../../src/services/team/start-message.js';
import { startRecordOf } from '../../src/services/team-record/start-store.js';
import { startMail, type StartFacts } from '../../src/services/team/internal/start-text.js';

const DAY = 86_400_000;
let storage: Storage;
let config: AimeatConfig;
let deps: { storage: Storage; config: AimeatConfig };
let team = '';
const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, config.nodeId, storage);
const ai = (name: string, scopes: string[]): CallerContext => agentSessionCaller(`claude#${name}@${config.nodeId}`, name, scopes, config.nodeId, storage);
const inbox = async (name: string) => (await storage.listInbox(`${name}@${config.nodeId}`)).messages;
const send = (caller: CallerContext, over: { to?: string[]; note?: string; dryRun?: boolean } = {}) => sendStartMessages(deps, caller, team, { dryRun: false, ...over });

beforeEach(async () => {
  config = loadConfig().config;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  deps = { storage, config };
  const now = new Date().toISOString();
  for (const n of ['alice', 'bob', 'carol', 'dave']) {
    await storage.createOwner({ name: n, displayName: n, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await storage.createGHII({ username: n, nodeId: config.nodeId, ghii: `${n}@${config.nodeId}`, displayName: n, ownerName: n, verificationLevel: 0, totpEnabled: false, locale: n === 'bob' ? 'fi' : 'en', createdAt: now, updatedAt: now });
  }
  const made = await teamSetupForCaller(deps, person('alice'), { dry_run: false, teams: [{ name: 'Sales', language: 'en' }] });
  if (!made.ok) throw new Error(made.message);
  team = made.teams[0].organism_id!;
  for (const n of ['bob', 'carol']) {
    const [organism, record] = [(await storage.getOrganism(team))!, (await readTeamRecord(storage, team))!];
    await addOrganismMember(storage, config, { organism, inviterGhii: 'alice', inviteeRaw: n, role: 'member', workspaces: grantsOf(record) });
  }
});

describe('which matter the message names', () => {
  const m = (id: string, value: Record<string, unknown>) => ({ id, at: '2026-12-24', created: '2026-12-24', value });
  const all = {
    decisions: [m('d', { title: 'Priced monthly', why: 'asked for' })],
    items: [m('i1', { title: 'Free matter' }), m('i2', { title: 'Of bob', owner: 'bob' }), m('i3', { title: 'Closed', status: 'done' })],
    waiting: [m('w', { title: 'Approve the tender', for: 'bob', status: 'open' })],
  };
  it('what waits for the person first, then their own, then nobody\'s, then the last decision', () => {
    expect(pickExample('bob', all)).toMatchObject({ kind: 'waiting', title: 'Approve the tender' });
    expect(pickExample('bob', { ...all, waiting: [] })).toMatchObject({ kind: 'yours', title: 'Of bob' });
    expect(pickExample('carol', all)).toMatchObject({ kind: 'open', title: 'Free matter' });
    expect(pickExample('carol', { ...all, items: [] })).toMatchObject({ kind: 'decision', title: 'Priced monthly' });
    expect(pickExample('carol', { decisions: [], items: [], waiting: [] })).toBeNull();
  });
  it('keeps a record\'s text from ending the prompt\'s code block', () => {
    expect(pickExample('carol', { ...all, items: [m('x', { title: 'A ``` b', notes: 'line\n```\nline' })] })).toMatchObject({ title: "A ''' b", detail: "line ''' line" });
  });
});

describe('sending', () => {
  it('a dry run shows each person\'s own text in their language and sends nothing', async () => {
    await proposeToTeam(deps, person('alice'), team, [{ kind: 'waiting', title: 'Approve the tender', who: 'bob' }], true);
    const r = await send(person('alice'), { dryRun: true });
    const bob = r.people.find(p => p.account === 'bob')!;
    expect(bob).toMatchObject({ result: 'would_send', example: { kind: 'waiting', title: 'Approve the tender' }, email: false });
    expect(bob.message!.body).toContain('Approve the tender');
    expect(bob.message!.body).toContain('aimeat_team_proposal');
    expect(r.people.find(p => p.account === 'carol')!.message!.body).not.toBe(bob.message!.body);
    expect(await inbox('bob')).toEqual([]);
    expect(await startRecordOf(storage, `bob@${config.nodeId}`, team)).toBeNull();
  });

  it('sends one to each other member, and not a second one in the same week', async () => {
    expect((await send(person('alice'))).people.map(p => [p.account, p.result]).sort()).toEqual([['bob', 'sent'], ['carol', 'sent']]);
    expect(await inbox('bob')).toHaveLength(1);
    expect((await send(person('alice'))).people.map(p => p.result)).toEqual(['recently', 'recently']);
    expect(await inbox('bob')).toHaveLength(1);
  });

  it('two sends at the same moment reach a person once', async () => {
    const got = await Promise.all([send(person('alice'), { to: ['bob'] }), send(person('alice'), { to: ['bob'] })]);
    expect(got.map(r => r.people[0].result).sort()).toEqual(['recently', 'sent']);
    expect(await inbox('bob')).toHaveLength(1);
  });

  it('a lead sends; a member, an outsider and an agent without the permission do not', async () => {
    const no = async (run: () => Promise<unknown>) => { const r = await answeringProposal(run); return r.ok ? 'ok' : `${r.status} ${r.code}`; };
    expect(await no(() => send(person('bob')))).toBe('403 LEADS_ONLY');
    expect(await no(() => send(person('dave')))).toBe('404 NOT_FOUND');
    expect(await no(() => send(ai('alice', ['organism:write', 'organism:read'])))).toBe('403 SCOPE_DENIED');
    expect(await no(() => send(person('alice'), { to: ['dave'] }))).toBe('404 NO_SUCH_MEMBER');
    expect(await no(() => setWeeklyStart(deps, person('bob'), team, true))).toBe('403 LEADS_ONLY');
    expect(await inbox('bob')).toEqual([]);
  });

  it('a person who blocked the lead gets nothing, and their week stays free', async () => {
    await storage.setContactState(`bob@${config.nodeId}`, `alice@${config.nodeId}`, 'blocked');
    const [row] = (await send(person('alice'), { to: ['bob'] })).people;
    expect(row).toMatchObject({ result: 'refused', email: false });
    expect(await inbox('bob')).toEqual([]);
    expect((await startRecordOf(storage, `bob@${config.nodeId}`, team))?.sent_at).toBeUndefined();
  });
});

describe('the weekly sending', () => {
  const at = (days: number) => Date.now() + days * DAY;
  it('goes only in a team that has it on, leaves out who brought something, and stops after three without a result', async () => {
    expect(await runWeeklyStartMessages(storage, config)).toEqual({ teams: 0, sent: 0 });
    await setWeeklyStart(deps, person('alice'), team, true);
    const st = await teamStatusForCaller(deps, person('alice'), team);
    expect(st.ok && st.teams[0].start).toEqual({ weekly: true, result: null });
    const member = await teamStatusForCaller(deps, person('bob'), team);
    expect(member.ok && member.teams[0].start).toBeUndefined();

    await proposeToTeam(deps, person('carol'), team, [{ kind: 'open', title: 'Order the badges' }], true);
    expect(await runWeeklyStartMessages(storage, config)).toEqual({ teams: 1, sent: 1 });
    expect(await inbox('carol')).toEqual([]);
    expect((await runWeeklyStartMessages(storage, config, at(8))).sent).toBe(2);
    expect((await runWeeklyStartMessages(storage, config, at(16))).sent).toBe(2);
    // bob has had three with no result; carol two.
    expect((await runWeeklyStartMessages(storage, config, at(24))).sent).toBe(1);
    await setWeeklyStart(deps, person('alice'), team, false);
    expect(await runWeeklyStartMessages(storage, config, at(40))).toEqual({ teams: 0, sent: 0 });
  });
});

describe('the email', () => {
  it('escapes what came from the team\'s records and the sender', () => {
    const f: StartFacts = {
      lang: 'en', team: 'Sales <b>', orgId: 'o', about: '', example: { kind: 'open', title: '<img src=x onerror=alert(1)>', detail: '' }, note: '<script>x</script>', sender: 'Al<i>', aiLimit: null,
      teamUrl: 'https://node.test/t', connectUrl: null, settingsUrl: 'https://node.test/s',
    };
    const { html } = startMail(f);
    for (const raw of ['<img src=x', '<script>x', 'Al<i>', 'Sales <b>']) expect(html).not.toContain(raw);
  });
});
