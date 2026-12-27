/**
 * @file test/unit/membership-ways-in-together.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Change-prover A of security review portion 37: the ways into an organism at the same
 *   moment, the outsider mark of an account a refused accept left, what an erased sender leaves, and
 *   who makes a team lead. SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/membership-ways-in-together.test.ts
 * @version-history
 *   2026-12-23 — Initial.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, now, people, twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { OrganismRecord } from '../../src/storage/interface.js';
import type { InvitationRecord } from '../../src/storage/repositories/invitation.repository.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { joinOrganism } from '../../src/services/organism/lifecycle.js';
import { acceptNameInvitation, createNameInvitation, hashInviteToken, inviteEmailHash, updateNameInvitation } from '../../src/services/invitations.js';
import { createContactInvitation, pendingContactInvitation } from '../../src/services/contact/invitations.js';
import { endInvitationsSentBy } from '../../src/services/invitation/erasure.js';
import { InvitationUse } from '../../src/services/invitation/use.js';
import { isExternalAccount } from '../../src/services/account/external.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { TEAM_RECORD_TYPE, writeTeamRecord } from '../../src/services/team-record/record.js';

requirePostgresWhenAsked('membership-ways-in-together');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE, registrationMode: 'open' }) as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });

async function account(s: TestStorage, name: string, over: Record<string, unknown> = {}): Promise<void> {
  const at = now();
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at, ...over } as never);
}
async function organism(s: TestStorage, owners: string[], over: Partial<OrganismRecord> = {}, admins: string[] = []): Promise<OrganismRecord> {
  const id = `org-${randomUUID().slice(0, 8)}`;
  const record = {
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: owners[0], createdBy: owners[0], owners, admins,
    members: [...owners, ...admins], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 500, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(), ...over,
  } as unknown as OrganismRecord;
  await s.createOrganism(record);
  for (const o of owners) await s.createMembership({ id: randomUUID(), organismId: id, ghii: o, role: 'creator', status: 'active', joinedAt: now() });
  for (const a of admins) await s.createMembership({ id: randomUUID(), organismId: id, ghii: a, role: 'admin', status: 'active', joinedAt: now() });
  return record;
}
const active = async (s: TestStorage, id: string) => (await s.listMembers(id, { status: 'active' })).length;

/** The organism routes, with the caller named in x-as. */
async function serve(s: TestStorage, work: (call: (method: string, path: string, body: unknown, as?: string) => Promise<{ status: number; body: any }>) => Promise<void>): Promise<void> {
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    const as = req.headers['x-as'];
    if (typeof as === 'string') req.auth = { sub: as, owner: as, node: NODE, roles: ['owner'], scopes: ['*'] } as never;
    next();
  });
  app.use(organismsRouter(configOf(), s));
  const server: Server = app.listen(0);
  await new Promise(r => server.once('listening', r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    await work(async (method, path, body, as) => {
      const r = await fetch(base + path, { method, headers: { 'content-type': 'application/json', ...(as ? { 'x-as': as } : {}) }, body: JSON.stringify(body) });
      return { status: r.status, body: await r.json() };
    });
  } finally { server.close(); }
}

describe.each(names)('ways into an organism (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('of two people who join an open organism at once, one takes the last place', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const carol = `carol${randomUUID().slice(0, 8)}`;
    await account(s, carol);
    const org = await organism(s, [p.alice], { joinPolicy: 'open', maxMembers: 2 });
    // The count is held for a moment after it is read, so both joins read before either writes.
    const slow = new Proxy(s, { get(target, prop, recv) {
      const v = Reflect.get(target, prop, recv);
      if (prop !== 'listMembers') return typeof v === 'function' ? v.bind(target) : v;
      return async (...a: unknown[]) => { const out = await v.apply(target, a); await new Promise(res => setTimeout(res, 50)); return out; };
    } });
    const deps = { storage: slow, config: configOf() } as never;
    const answers = await Promise.all([joinOrganism(deps, org, p.bob), joinOrganism(deps, org, carol)]);
    expect(answers.map(a => a.ok ? 'joined' : a.code).sort()).toEqual(['CAPACITY_FULL', 'joined']);
    expect(await active(s, org.id)).toBe(2);
  });

  it('of two code keys made at once for the last place, one is made', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await organism(s, [p.alice], { maxMembers: 2 });
    await serve(s, async call => {
      const key = (n: string) => {
        const username = `${n}${randomUUID().slice(0, 8)}`;
        return call('POST', `/v1/organisms/${org.id}/invitations/code`, { email: `${username}@example.test`, username, code: `Key-For-Prover-${randomUUID()}` }, p.alice);
      };
      const answers = await Promise.all([key('dora'), key('erik')]);
      expect(answers.map(a => a.status === 201 ? 'made' : a.body.error?.code).sort()).toEqual(['CAPACITY_FULL', 'made']);
      expect(await active(s, org.id)).toBe(2);
    });
  });

  it('an account an outsider\'s invitation made stays an outsider when its first accept met a full organism', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await organism(s, [p.alice], { maxMembers: 2 });
    const invite = async (name: string) => {
      const token = randomUUID();
      const email = `${name}@example.test`;
      await s.createInvitation({
        id: randomUUID(), tokenHash: hashInviteToken(token), organismId: org.id, orgRole: 'member', type: 'link', workspaces: [], email, emailHash: inviteEmailHash(email),
        invitedBy: p.alice, provisionedOwner: null, message: null, status: 'pending', createdAt: now(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
        acceptedAt: null, acceptedBy: null, returnUrl: null, meta: { external_days: 30 },
      } as InvitationRecord);
      return token;
    };
    const two = ['fay', 'gus'].map(n => `${n}${randomUUID().slice(0, 8)}`);
    const tokens = [await invite(two[0]), await invite(two[1])];
    await serve(s, async call => {
      const answers = await Promise.all(two.map((username, i) => call('POST', `/v1/invitations/${tokens[i]}/accept`, { username, password: 'InvPass1234' })));
      expect(answers.map(a => a.status).sort()).toEqual([200, 409]);
      const [won, lost] = answers[0].status === 200 ? [0, 1] : [1, 0];
      expect(await isExternalAccount(s, two[won])).toBe(true);
      expect(!!(await s.getOwner(two[lost])), 'the refused accept left its account').toBe(true);
      // The person proves the address, an admin makes room, and the same link is opened again.
      await s.updateGHII(`${two[lost]}@${NODE}`, { emailHash: inviteEmailHash(`${two[lost]}@example.test`), emailVerifiedAt: now() } as never);
      await s.updateOrganism(org.id, { maxMembers: 5 });
      const again = await call('POST', `/v1/invitations/${tokens[lost]}/accept`, {}, two[lost]);
      expect(again.status, JSON.stringify(again.body)).toBe(200);
      expect(await isExternalAccount(s, two[lost]), 'the account the 30-day invitation made is an outsider').toBe(true);
    });
  });
});

describe.each(names)('an erased sender (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  it('the sweep after the commit ends what the erased person sent and leaves what the next holder sent', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await organism(s, [p.alice, p.bob]);
    const [before, line, after] = [-2_000, -1_000, 0].map(ms => new Date(Date.now() + ms).toISOString());
    const emailed = async (organismId: string | null, createdAt: string) => {
      const id = randomUUID();
      await s.createInvitation({
        id, tokenHash: hashInviteToken(id), organismId, orgRole: 'member', type: 'link', workspaces: [], email: `carol-${id}@example.com`,
        emailHash: inviteEmailHash(`carol-${id}@example.com`), invitedBy: p.alice, provisionedOwner: null, message: null, status: 'pending', createdAt,
        expiresAt: new Date(Date.now() + 86_400_000).toISOString(), acceptedAt: null, acceptedBy: null, returnUrl: null, meta: { kind: 'contact' },
      } as InvitationRecord);
      return id;
    };
    const named = async (joinedAt: string) => {
      const ghii = `carol${randomUUID().slice(0, 8)}`;
      await s.createMembership({ id: randomUUID(), organismId: org.id, ghii, role: 'member', status: 'invited', invitedBy: p.alice, joinedAt });
      return ghii;
    };
    const old = { org: await emailed(org.id, before), own: await emailed(null, before), named: await named(before) };
    const next = { org: await emailed(org.id, after), own: await emailed(null, after), named: await named(after) };

    expect(await endInvitationsSentBy(s, NODE, p.alice, line)).toBe(3);
    expect((await s.getInvitation(old.org))?.status).toBe('cancelled');
    expect(await s.getInvitation(old.own)).toBeFalsy();
    expect(await s.getMembership(org.id, old.named)).toBeFalsy();
    expect((await s.getInvitation(next.org))?.status).toBe('pending');
    expect((await s.getInvitation(next.own))?.status).toBe('pending');
    expect((await s.getMembership(org.id, next.named))?.status).toBe('invited');
  });

  it('a contact invitation being accepted at the erasure of its sender does not stay for the next holder of the name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const email = `hana${randomUUID().slice(0, 8)}@example.test`;
    const { invitation } = await createContactInvitation(s, configOf(), { inviterName: p.alice, email });
    // The accept holds the invitation, the sender is erased, and the accept, which asks the sender's
    // standing after it took the invitation, refuses and gives it back (routes/invite-accept.ts take()).
    const use = new InvitationUse(s, invitation.id);
    expect(await use.take()).not.toBeNull();
    await eraseOwner(s, NODE, p.alice, configOf());
    await use.giveBack();
    await account(s, p.alice);
    expect(await pendingContactInvitation(s, p.alice, email), 'the new holder sees the invitation the erased person sent').toBeNull();
    expect((await s.getInvitation(invitation.id))?.email ?? null, 'the invited address stays in the store').toBeNull();
  });
});

describe.each(names)('a team lead\'s invitation (%s)', which => {
  beforeEach(() => setThisNodeId(NODE));

  async function team(s: TestStorage) {
    const p = await people(s);
    const tag = randomUUID().slice(0, 8);
    const [dave, erin] = [`dave${tag}`, `erin${tag}`];
    await account(s, dave); await account(s, erin);
    const org = await organism(s, [dave, p.alice], { type: 'team' as never }, [erin]);
    const config = configOf();
    const row = await createNameInvitation(s, config, { organism: org, inviterGhii: p.alice, inviteeRaw: p.bob, role: 'admin' });
    const at = now();
    const written = await writeTeamRecord(s, config, org.id, {
      type: TEAM_RECORD_TYPE, names: { en: 'Choir' }, language: 'en', kind: 'team', workspaces: { shared: 'a', decisions: 'b', waiting: 'c' }, skill: null,
      leadsPending: [{ invitation: `name:${row.id}`, who: p.bob }], createdBy: dave, createdAt: at, updatedAt: at,
    } as never, null, dave);
    expect(written).toBe(true);
    const accept = async () => acceptNameInvitation(s, config, { organism: (await s.getOrganism(org.id))!, membership: (await s.getMembership(org.id, p.bob))! });
    return { p, dave, erin, org, config, accept };
  }

  it('usage: a lead\'s invitation makes a lead', async () => {
    const s = storageOf(which);
    const t = await team(s);
    await t.accept();
    expect((await s.getOrganism(t.org.id))!.owners).toContain(t.p.bob);
  });

  it('renewed by an admin who is no lead, it gives what an admin may give', async () => {
    const s = storageOf(which);
    const t = await team(s);
    await s.removeOrganismOwnerName(t.org.id, t.p.alice);
    await s.removeOrganismMemberName(t.org.id, t.p.alice);
    await expect(t.accept()).rejects.toMatchObject({ code: 'INVITE_NOT_VALID' });
    await updateNameInvitation(s, t.config, { organism: (await s.getOrganism(t.org.id))!, editorGhii: t.erin, inviteeRaw: t.p.bob, role: 'member' });
    await t.accept();
    const after = (await s.getOrganism(t.org.id))!;
    expect(after.members).toContain(t.p.bob);
    expect(after.owners, 'an admin\'s edit to "member" made an owner').not.toContain(t.p.bob);
  });
});
