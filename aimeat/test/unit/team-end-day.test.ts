/**
 * @file test/unit/team-end-day.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The last day of a temporary team member belongs to the person who joined, whatever they do
 *   with their address, and an invitation still open on that day ends with it (services/team/end-day.ts,
 *   expiry.ts, erasure.ts, transfer.ts). On each storage provider: the day given for an address moves to
 *   the account at the accept, a day an older accept left under the address is found by the invitation,
 *   a team is swept whatever its organism's type is now, an erasure and an export know both forms of the
 *   key, and a change of a team's settings that was not stored is not reported as made. A day counts for the
 *   invitation or the membership it was given for only, and a day a lead changes during a round holds.
 *   Beside each, the uses that stay as they were.
 * @usage cd aimeat && pnpm exec vitest run test/unit/team-end-day.test.ts
 * @version-history
 *   v1.2.0 — 2026-12-26 — A member by an unconfirmed address reads as already in; days that were not stored are said.
 *   v1.1.0 — 2026-12-26 — The day and what it was given for; an accept that broke off; a change during the round.
 *   v1.0.0 — 2026-12-26 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, now, NODE, type People } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { Storage, MemoryRecord } from '../../src/storage/interface.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { cancelEmailInvitation, cancelNameInvitation, inviteEmailHash } from '../../src/services/invitations.js';
import { createEmailInvitation } from '../../src/services/invitation/email.js';
import { removeOrganismMember } from '../../src/services/organism/member-remove.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { teamSetupForCaller } from '../../src/services/team/for-caller.js';
import { sweepTeamEnds } from '../../src/services/team/expiry.js';
import { previewTransfer, teamTransferOf } from '../../src/services/team/transfer.js';
import { readTeamRecord, updateTeamRecord } from '../../src/services/team-record/record.js';

requirePostgresWhenAsked('team-end-day');

const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, registrationMode: 'open' } as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); setThisNodeId(NODE); });

const DAY = 86_400_000;
const day = (offset: number) => new Date(Date.now() + offset * DAY).toISOString().slice(0, 10);
/** The sweep's clock some days from now. */
const at = (offset: number) => Date.now() + offset * DAY;

const lead = (s: Storage, p: People) => callerFromAuth({ sub: p.bob, owner: p.bob, roles: ['owner'], scopes: [] }, NODE, s);

/** One setup call of bob's, for a new team or for `id`. */
async function setup(s: Storage, p: People, team: Record<string, unknown>) {
  const made = await teamSetupForCaller({ storage: s, config }, lead(s, p), { dry_run: false, teams: [team] });
  if (!made.ok) throw new Error(made.message);
  return made.teams[0];
}
const newTeam = async (s: Storage, p: People, members: unknown[] = []): Promise<{ id: string; accept: string[] }> => {
  const made = await setup(s, p, { name: 'Harbour project', language: 'en', members });
  return { id: made.organism_id!, accept: made.people.map(x => x.accept_url ?? '').filter(Boolean) };
};
const until = async (s: Storage, id: string) => (await readTeamRecord(s, id))!.until ?? {};
const active = async (s: Storage, id: string, name: string) => (await s.getMembership(id, name))?.status === 'active';
const told = async (s: Storage, p: People, type: string) => ((await s.listMemory(p.bobGhii, { prefix: 'notif.' })) as MemoryRecord[])
  .filter(r => (r.value as { type?: string }).type === type);
const address = (p: People) => `${p.alice}@example.test`;

/** Accept an emailed invitation with a new account and a password, as the form on its page does. */
async function acceptWithPassword(s: Storage, acceptUrl: string, username: string): Promise<number> {
  const app = express();
  app.use(express.json());
  app.use(organismsRouter(config, s));
  const server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const token = /([^/=?#]+)$/.exec(acceptUrl)![1];
  try {
    return (await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/invitations/${token}/accept`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username, password: 'InvPass1234' }),
    })).status;
  } finally { server.close(); }
}

describe.each(names)('the last day of a temporary member (%s)', (backend) => {
  it('a day given for an address is the joined account\'s, though the address was never confirmed', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`;
    const { id, accept } = await newTeam(s, p, [{ email, until: day(3) }]);
    expect(await until(s, id)).toEqual({ [`email:${inviteEmailHash(email)}`]: day(3) });
    expect(await acceptWithPassword(s, accept[0], gina)).toBe(200);
    expect(await until(s, id)).toEqual({ [`account:${gina}`]: day(3) });
    await sweepTeamEnds(s, config, at(1));
    expect(await active(s, id, gina), 'a member until the day').toBe(true);
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina)).toBe(false);
    expect(await told(s, p, 'team_member_ended')).toHaveLength(1);
  }, 30_000);

  it('a day an older accept left under the address ends the membership of who accepted, also after a change of address', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`;
    const { id, accept } = await newTeam(s, p, [{ email, until: day(3) }]);
    expect(await acceptWithPassword(s, accept[0], gina)).toBe(200);
    await updateTeamRecord(s, config, id, t => { t.until = { [`email:${inviteEmailHash(email)}`]: day(3) }; });
    await s.updateGHII(`${gina}@${NODE}`, { emailHash: inviteEmailHash(`other-${email}`) });
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina)).toBe(false);
    expect(await told(s, p, 'team_member_ended')).toHaveLength(1);
  }, 30_000);

  it('usage: a day a lead gave later by the account name is the one that counts', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`;
    const { id, accept } = await newTeam(s, p, [{ email, until: day(3) }]);
    expect(await acceptWithPassword(s, accept[0], gina)).toBe(200);
    await updateTeamRecord(s, config, id, t => { t.until = { [`email:${inviteEmailHash(email)}`]: day(3) }; });
    await setup(s, p, { organism_id: id, members: [{ account: gina, until: day(30) }] });
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina), 'the later day holds').toBe(true);
    await sweepTeamEnds(s, config, at(32));
    expect(await active(s, id, gina)).toBe(false);
  }, 30_000);

  it('a day given by address for a person in the team already is kept by their account', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(address(p)) });
    const { id } = await newTeam(s, p);
    await s.createMembership({ id: `m-${p.alice}`, organismId: id, ghii: p.alice, role: 'member', status: 'active', joinedAt: now() });
    await s.addOrganismMemberName(id, p.alice);
    await setup(s, p, { organism_id: id, members: [{ account: p.alice, until: day(30) }] });
    await setup(s, p, { organism_id: id, members: [{ email: address(p), until: day(3) }] });
    expect(await until(s, id), 'the later act replaces the day').toEqual({ [`account:${p.alice}`]: day(3) });
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(`other-${address(p)}`) });
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, p.alice)).toBe(false);
  });

  it('an invitation still open on the day ends with it, by address and by name, and the leads are told', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`;
    const { id, accept } = await newTeam(s, p, [{ email, until: day(3) }, { account: p.alice, until: day(3) }]);
    await sweepTeamEnds(s, config, at(1));
    expect((await s.getMembership(id, p.alice))?.status, 'open until the day').toBe('invited');
    await sweepTeamEnds(s, config, at(5));
    expect(await s.getMembership(id, p.alice)).toBeNull();
    expect(await acceptWithPassword(s, accept[0], gina)).not.toBe(200);
    expect(await active(s, id, gina)).toBe(false);
    expect(await until(s, id)).toEqual({});
    const notices = (await told(s, p, 'team_invitation_ended')).map(r => JSON.stringify(r.value));
    expect(notices).toHaveLength(2);
    expect(notices.join(' ')).toContain(email);
    expect(await told(s, p, 'team_member_ended'), 'nobody left').toHaveLength(0);
  }, 30_000);

  it('a day that names nobody stays, the leads are told once, and it ends the membership when the person is found', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const { id } = await newTeam(s, p);
    await s.createMembership({ id: `m-${p.alice}`, organismId: id, ghii: p.alice, role: 'member', status: 'active', joinedAt: now() });
    await s.addOrganismMemberName(id, p.alice);
    const key = `email:${inviteEmailHash(address(p))}`;
    await updateTeamRecord(s, config, id, t => { t.until = { [key]: day(-1) }; });
    await sweepTeamEnds(s, config);
    await sweepTeamEnds(s, config);
    expect(await until(s, id)).toEqual({ [key]: day(-1) });
    expect(await told(s, p, 'team_member_not_found')).toHaveLength(1);
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(address(p)) });
    await sweepTeamEnds(s, config);
    expect(await active(s, id, p.alice)).toBe(false);
    expect(await until(s, id)).toEqual({});
  });

  it('usage: the day of an invitation a lead withdrew goes without a word', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const { id } = await newTeam(s, p, [{ email: address(p), until: day(3) }]);
    const [open] = await s.listInvitationsByOrganism(id, { status: 'pending' });
    await s.updateInvitation(open.id, { status: 'cancelled' });
    await sweepTeamEnds(s, config, at(5));
    expect(await until(s, id)).toEqual({});
    expect(await s.listMemory(p.bobGhii, { prefix: 'notif.' })).toHaveLength(0);
  });

  it('a team is swept and a name is erased whatever the type of the organism is now', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const { id } = await newTeam(s, p);
    await s.createMembership({ id: `m-${p.alice}`, organismId: id, ghii: p.alice, role: 'member', status: 'active', joinedAt: now() });
    await s.addOrganismMemberName(id, p.alice);
    await updateTeamRecord(s, config, id, t => {
      t.until = { [`account:${p.alice}`]: day(-1) };
      t.forTeams = [{ id: 'd1', by: p.star, at: now() }];
    });
    await s.updateOrganism(id, { type: 'project' });
    await sweepTeamEnds(s, config);
    expect(await active(s, id, p.alice)).toBe(false);
    await eraseOwner(s, NODE, p.alice, config);
    expect(JSON.stringify(await readTeamRecord(s, id))).not.toContain(p.alice);
    await updateTeamRecord(s, config, id, t => { t.endsOn = day(-1); });
    await sweepTeamEnds(s, config);
    expect((await s.getOrganism(id))?.archived).toBe(true);
  });

  it('an erasure takes the hash of the person\'s address, and leaves the day of an invitation that is open', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const hash = inviteEmailHash(address(p));
    await s.updateGHII(p.aliceGhii, { emailHash: hash });
    const { id } = await newTeam(s, p);
    const { id: waiting } = await newTeam(s, p, [{ email: address(p), until: day(9) }]);
    await updateTeamRecord(s, config, id, t => {
      t.until = { [`email:${hash}`]: day(9), 'account:dora': day(9) };
      t.noticed = { [`email:${hash}`]: now(), [`last-lead:email:${hash}`]: now() };
    });
    await eraseOwner(s, NODE, p.alice, config);
    expect(JSON.stringify(await readTeamRecord(s, id))).not.toContain(hash);
    expect(await until(s, id)).toEqual({ 'account:dora': day(9) });
    expect(await until(s, waiting), 'who accepts it still has a last day').toEqual({ [`email:${hash}`]: day(9) });
  });

  it('an export names the last day kept under an address, and an import says which day it could not read', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(address(p)) });
    const { id } = await newTeam(s, p);
    await s.createMembership({ id: `m-${p.alice}`, organismId: id, ghii: p.alice, role: 'member', status: 'active', joinedAt: now() });
    await updateTeamRecord(s, config, id, t => { t.until = { [`email:${inviteEmailHash(address(p))}`]: day(9) }; });
    const out = await teamTransferOf(s, config, (await s.getOrganism(id))!);
    expect(out.people.find(x => x.identity === p.aliceGhii)).toMatchObject({ until: day(9) });

    const good = previewTransfer(out, { people: 'invite', team: true }, NODE);
    expect(good.people.find(x => x.identity === p.aliceGhii)).toMatchObject({ until: day(9) });
    expect(good.considerations.join(' ')).not.toContain('could not be read');
    const people2 = out.people.map(x => (x.until ? { ...x, until: 'next spring' } : x));
    const bad = previewTransfer({ people: people2, team: { ...out.team, endsOn: '31.3.2027' } }, { people: 'invite', team: true }, NODE);
    expect(bad.people.find(x => x.identity === p.aliceGhii)).not.toHaveProperty('until');
    const said = bad.considerations.join(' ');
    expect(said).toContain(`${p.aliceGhii}`);
    expect(said).toMatch(/last day of the team could not be read/);
  });

  it('a day stored under a name typed with a capital letter is exported, ends the membership and goes with an erasure', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const typed = `account:${p.alice[0].toUpperCase()}${p.alice.slice(1)}`;
    const teamWithDay = async (date: string): Promise<string> => {
      const { id } = await newTeam(s, p);
      await s.createMembership({ id: `m-${id}`, organismId: id, ghii: p.alice, role: 'member', status: 'active', joinedAt: now() });
      await s.addOrganismMemberName(id, p.alice);
      const { items: [row] } = await s.listAllMemory({ prefix: `organism.${id}.meta.team` });
      await s.setMemory({ ...row, value: { ...(row.value as object), until: { [typed]: date } }, version: row.version + 1 });
      return id;
    };
    const past = await teamWithDay(day(-1)), later = await teamWithDay(day(9));
    const out = await teamTransferOf(s, config, (await s.getOrganism(later))!);
    expect(out.people.find(x => x.identity === p.aliceGhii)).toMatchObject({ until: day(9) });
    await sweepTeamEnds(s, config);
    expect(await active(s, past, p.alice)).toBe(false);
    expect(await active(s, later, p.alice)).toBe(true);
    await eraseOwner(s, NODE, p.alice, config);
    const { items: [row] } = await s.listAllMemory({ prefix: `organism.${later}.meta.team` });
    expect((row.value as { until?: object }).until ?? {}).toEqual({});
  });

  it('an invitation given with no last day has none: the day of the withdrawn one before it is gone', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`, other = `dora-${p.alice}@example.test`;
    const { id } = await newTeam(s, p, [{ email, until: day(3) }, { email: other, until: day(3) }, { account: p.alice, until: day(3) }]);
    for (const i of await s.listInvitationsByOrganism(id, { status: 'pending' })) await cancelEmailInvitation(s, { organismId: id, invitationId: i.id });
    await cancelNameInvitation(s, config, { organism: (await s.getOrganism(id))!, cancellerGhii: p.bob, inviteeRaw: p.alice });
    const again = await setup(s, p, { organism_id: id, members: [{ email }, { email: other }, { account: p.alice }] });
    expect(again.people.map(x => x.result)).toEqual(['invited', 'invited', 'invited']);
    expect(await until(s, id), 'the leads read no day of theirs').toEqual({});
    const [first] = again.people.map(x => x.accept_url ?? '');
    expect(await acceptWithPassword(s, first, gina)).toBe(200);
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina), 'accepted: the permanent member stays').toBe(true);
    expect((await s.listInvitationsByOrganism(id, { status: 'pending' })).map(i => i.email), 'by address, still open').toEqual([other]);
    expect((await s.getMembership(id, p.alice))?.status, 'by account name, still open').toBe('invited');
  }, 30_000);

  it('an invitation made on the organism\'s own page after a withdrawn one has no last day either', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const { id } = await newTeam(s, p, [{ email: address(p), until: day(3) }]);
    const [first] = await s.listInvitationsByOrganism(id, { status: 'pending' });
    await cancelEmailInvitation(s, { organismId: id, invitationId: first.id });
    await createEmailInvitation(s, config, { organism: (await s.getOrganism(id))!, inviterGhii: p.bob, email: address(p), orgRole: 'member', workspaces: [] });
    await sweepTeamEnds(s, config, at(5));
    expect(await s.listInvitationsByOrganism(id, { status: 'pending' })).toHaveLength(1);
    expect(await until(s, id)).toEqual({});
  });

  it('a person who was temporary once, left, and came back with no last day stays', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`;
    const { id, accept } = await newTeam(s, p, [{ email: `${gina}@example.test`, until: day(3) }]);
    expect(await acceptWithPassword(s, accept[0], gina)).toBe(200);
    await removeOrganismMember(s, config, { organism: (await s.getOrganism(id))!, callerOwner: p.bob, targetRaw: gina });
    await s.createMembership({ id: `m-${gina}`, organismId: id, ghii: gina, role: 'member', status: 'active', joinedAt: now() });
    await s.addOrganismMemberName(id, gina);
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina)).toBe(true);
    expect(await told(s, p, 'team_member_ended')).toHaveLength(0);
  }, 30_000);

  it('usage: a person invited again with a new last day has that one, also when it is the same date', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`;
    const { id } = await newTeam(s, p, [{ email, until: day(3) }]);
    const [first] = await s.listInvitationsByOrganism(id, { status: 'pending' });
    await cancelEmailInvitation(s, { organismId: id, invitationId: first.id });
    const again = await setup(s, p, { organism_id: id, members: [{ email, until: day(3) }] });
    expect(await acceptWithPassword(s, again.people[0].accept_url!, gina)).toBe(200);
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina)).toBe(false);
  }, 30_000);

  it('the day given with a new invitation is not the day of a permanent member who once joined by the same address', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `office-${p.alice}@example.test`;
    const { id, accept } = await newTeam(s, p, [{ email }]);
    expect(await acceptWithPassword(s, accept[0], gina)).toBe(200);
    // Gina confirmed an address of her own; the office address is Alice's confirmed one now.
    await s.updateGHII(`${gina}@${NODE}`, { emailHash: inviteEmailHash(`${gina}@example.test`), emailVerifiedAt: now() });
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(email), emailVerifiedAt: now() });
    const made = await setup(s, p, { organism_id: id, members: [{ email, until: day(3) }] });
    expect(made.people[0]).toMatchObject({ result: 'invited', until: day(3) });
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina), 'the permanent member').toBe(true);
    expect(await s.listInvitationsByOrganism(id, { status: 'pending' }), 'the invitation ends on its day').toHaveLength(0);
  }, 30_000);

  it('a day by address of a member who joined with it and has not confirmed it is theirs, and of the new invitation', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`;
    const { id, accept } = await newTeam(s, p, [{ email }]);
    expect(await acceptWithPassword(s, accept[0], gina)).toBe(200);
    await setup(s, p, { organism_id: id, members: [{ email, until: day(3) }] });
    await sweepTeamEnds(s, config, at(5));
    expect(await active(s, id, gina)).toBe(false);
    expect(await s.listInvitationsByOrganism(id, { status: 'pending' })).toHaveLength(0);
  }, 30_000);

  it('an invitation whose accept broke off ends on the last day as an open one does', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`;
    const { id, accept } = await newTeam(s, p, [{ email: `${gina}@example.test`, until: day(-1) }]);
    const [open] = await s.listInvitationsByOrganism(id, { status: 'pending' });
    // What an accept leaves when the process stops before it ends (services/invitation/use.ts isAbandonedClaim).
    await s.updateInvitation(open.id, { status: 'accepted', acceptedAt: new Date(Date.now() - 3_600_000).toISOString(), acceptedBy: null });
    await sweepTeamEnds(s, config);
    expect(await told(s, p, 'team_invitation_ended')).toHaveLength(1);
    expect(await acceptWithPassword(s, accept[0], gina), 'the link after the last day').not.toBe(200);
    expect(await s.getMembership(id, gina)).toBeNull();
  }, 30_000);

  it('a later day a lead gives while the round runs holds, for an open invitation and for a member', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    await s.updateGHII(p.aliceGhii, { emailHash: inviteEmailHash(address(p)) });
    const email = `gina-${p.alice}@example.test`;
    const invited = await newTeam(s, p, [{ email, until: day(-1) }]);
    const member = await newTeam(s, p);
    await s.createMembership({ id: `m-${p.alice}`, organismId: member.id, ghii: p.alice, role: 'member', status: 'active', joinedAt: now() });
    await s.addOrganismMemberName(member.id, p.alice);
    await setup(s, p, { organism_id: member.id, members: [{ account: p.alice, until: day(-1) }] });
    // The lead's change lands after the round has read the team and before it acts on the person: at its first
    // read of the invitation or of the membership.
    const t = s as unknown as Record<string, unknown>;
    const landed = new Set<string>();
    const during = async (id: string, person: object): Promise<void> => {
      if (landed.has(id)) return;
      landed.add(id);
      await setup(s, p, { organism_id: id, members: [{ ...person, until: day(30) }] });
    };
    const getInvitation = s.getInvitation.bind(s), getMembership = s.getMembership.bind(s), byHash = s.getGHIIByEmailHash.bind(s);
    t.getInvitation = async (i: string) => { await during(invited.id, { email }); return getInvitation(i); };
    t.getGHIIByEmailHash = async (h: string) => { if (h === inviteEmailHash(email)) await during(invited.id, { email }); return byHash(h); };
    t.getMembership = async (org: string, name: string) => { if (org === member.id && name === p.alice) await during(member.id, { account: p.alice }); return getMembership(org, name); };
    try { await sweepTeamEnds(s, config); } finally { delete t.getInvitation; delete t.getGHIIByEmailHash; delete t.getMembership; }
    expect(landed.size).toBe(2);
    expect(await until(s, invited.id)).toEqual({ [`email:${inviteEmailHash(email)}`]: day(30) });
    expect(await s.listInvitationsByOrganism(invited.id, { status: 'pending' })).toHaveLength(1);
    expect(await until(s, member.id)).toEqual({ [`account:${p.alice}`]: day(30) });
    expect(await active(s, member.id, p.alice)).toBe(true);
    await sweepTeamEnds(s, config, at(32));
    expect(await s.listInvitationsByOrganism(invited.id, { status: 'pending' }), 'the later day ends it').toHaveLength(0);
    expect(await active(s, member.id, p.alice)).toBe(false);
  }, 30_000);

  it('a day from before it was tied to an invitation counts while one invitation can be meant, and the leads hear when more can', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const untied = (id: string) => updateTeamRecord(s, config, id, t => { delete t.untilFor; });
    const invite = async (id: string) => createEmailInvitation(s, config, { organism: (await s.getOrganism(id))!, inviterGhii: p.bob, email: address(p), orgRole: 'member', workspaces: [] });
    const withdraw = async (id: string) => { for (const i of await s.listInvitationsByOrganism(id, { status: 'pending' })) await cancelEmailInvitation(s, { organismId: id, invitationId: i.id }); };
    const open = async (id: string) => (await s.listInvitationsByOrganism(id, { status: 'pending' })).length;
    const [one, two, tied] = [await newTeam(s, p, [{ email: address(p), until: day(3) }]), await newTeam(s, p, [{ email: address(p), until: day(3) }]), await newTeam(s, p, [{ email: address(p), until: day(3) }])];
    for (const { id } of [one, two, tied]) await untied(id);
    // Two invitations before the first round: nothing says which of them the day came with.
    await withdraw(two.id); await invite(two.id);
    await sweepTeamEnds(s, config, at(-10));
    expect(await until(s, two.id)).toEqual({});
    expect(await told(s, p, 'team_member_not_found')).toHaveLength(1);
    // The round tied the day of the third team to its only invitation, so the next invitation has none.
    await withdraw(tied.id); await invite(tied.id);
    await sweepTeamEnds(s, config, at(5));
    expect(await Promise.all([one, two, tied].map(x => open(x.id)))).toEqual([0, 1, 1]);
    expect(await told(s, p, 'team_member_not_found')).toHaveLength(1);
  });

  it('a member who joined with an address they have not confirmed is in the team already, and becomes a lead by it', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const gina = `gina-${p.alice}`, email = `${gina}@example.test`;
    const { id, accept } = await newTeam(s, p, [{ email }]);
    expect(await acceptWithPassword(s, accept[0], gina)).toBe(200);
    expect((await setup(s, p, { organism_id: id, members: [{ email }] })).people[0].result).toBe('already');
    expect(await s.listInvitationsByOrganism(id, { status: 'pending' })).toHaveLength(0);
    expect((await setup(s, p, { organism_id: id, leads: [{ email }] })).people[0].result).toBe('lead_now');
    expect((await s.getOrganism(id))!.owners).toContain(gina);
  }, 30_000);

  it('last days and leads to be that were not stored are said in the answer', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const { id } = await newTeam(s, p);
    const t = s as unknown as Record<string, unknown>;
    t.setMemoryIfVersion = async () => null;
    let refused;
    try { refused = await setup(s, p, { organism_id: id, members: [{ email: address(p), until: day(9) }] }); } finally { delete t.setMemoryIfVersion; }
    expect(refused.problems.join()).toContain('last days');
    expect(await until(s, id)).toEqual({});
    const made = await setup(s, p, { organism_id: id, members: [{ email: address(p), until: day(9) }] });
    expect(made.problems).toEqual([]);
    expect(await until(s, id)).toEqual({ [`email:${inviteEmailHash(address(p))}`]: day(9) });
  });

  it('a change of the settings that was not stored is not reported as made', async () => {
    const s = storageOf(backend);
    const p = await people(s);
    const { id } = await newTeam(s, p);
    const t = s as unknown as Record<string, unknown>;
    t.setMemoryIfVersion = async () => null;
    let refused;
    try { refused = await setup(s, p, { organism_id: id, ends_on: day(9), approval_gate: false }); } finally { delete t.setMemoryIfVersion; }
    expect(refused.changes).not.toHaveProperty('ends_on');
    expect(refused.changes).not.toHaveProperty('approval_gate');
    expect(refused.changes?.not_stored).toMatchObject({ code: 'CONFLICT' });
    const made = await setup(s, p, { organism_id: id, ends_on: day(9), approval_gate: false });
    expect(made.changes).toMatchObject({ ends_on: day(9), approval_gate: false });
    expect(made.changes).not.toHaveProperty('not_stored');
    expect(await readTeamRecord(s, id)).toMatchObject({ endsOn: day(9), approvalGate: false });
  });
});
