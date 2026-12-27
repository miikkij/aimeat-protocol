/**
 * @file test/unit/invitation-use.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An invitation is used once, and an accept that does not finish does not lose it
 *   (services/invitation/use.ts; security review portion 37, F-a086179a48 and F-9ff56a7b23). On both
 *   storage providers: of several accepts at once one takes it, a cancel and an accept at once never
 *   both succeed, an accept that ended without an answer leaves the invitation open again after five
 *   minutes and one that is running keeps it, a refused accept gives it back, and only the accept that
 *   took it may finish it. Beside them the counts that were read before the write: the cap of an
 *   organism's open emailed invitations (F-e6dba3cfc2), one live registration invitation for an address
 *   (F-07effb3bf9), and the registration invitation nobody accepted, which the cleaning round deletes a
 *   week after it expired (F-d6c2c2ad0b).
 *
 *   Runs SQLite always and PostgreSQL when DATABASE_URL is set (AIMEAT_CONFORMANCE_REQUIRE_POSTGRES=true
 *   makes a missing DATABASE_URL a failure).
 * @usage cd aimeat && pnpm exec vitest run test/unit/invitation-use.test.ts
 * @version-history
 *   2026-12-22 — Initial (security review portion 37).
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage, OrganismRecord } from '../../src/storage/interface.js';
import type { InvitationRecord } from '../../src/storage/repositories/invitation.repository.js';
import type { AimeatConfig } from '../../src/config.js';
import { CLAIM_MS, claimedBefore, InvitationUse, isAbandonedClaim, isLiveClaim } from '../../src/services/invitation/use.js';
import { cancelEmailInvitation, INVITE_MAX_PENDING_PER_ORG, inviteEmailHash } from '../../src/services/invitations.js';
import { createEmailInvitation } from '../../src/services/invitation/email.js';
import { createRegistrationInvitation } from '../../src/services/invitation/invitations-agent-door.js';
import { claim } from '../../src/routes/registration-invites.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';

requirePostgresWhenAsked('invitation-use');

type TestStorage = Storage & { close(): void | Promise<void> };
const names = ['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])];
const providers = new Map<string, TestStorage>();
const madeOrgs = new Map<string, string[]>();
beforeAll(async () => {
  for (const name of names) {
    providers.set(name, await createStorage({
      provider: name === 'sqlite' ? 'sqlite' : 'postgres-kysely', sqlitePath: ':memory:', dbUrl: process.env.DATABASE_URL,
    }) as TestStorage);
    madeOrgs.set(name, []);
  }
}, 60_000);
afterEach(() => { setActiveEmailService(null as unknown as EmailService); });
afterAll(async () => {
  for (const [name, s] of providers) {
    for (const id of madeOrgs.get(name)!) await s.deleteOrganism(id).catch(() => false);
    await s.deleteUnusedRegistrationInvitations('2999-01-01T00:00:00.000Z');
    await s.close();
  }
});

const DAY = 86_400_000;
const NODE = 'pn-invitation-use';
const config = { nodeId: NODE, baseUrl: 'https://node.example' } as unknown as AimeatConfig;
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();

async function organism(provider: string): Promise<OrganismRecord> {
  const id = `org-${randomUUID().slice(0, 8)}`;
  const record = {
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
    members: ['alice'], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 500, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false },
    memoryNamespace: `organism.${id}`, createdAt: ago(DAY), updatedAt: ago(DAY),
  } as unknown as OrganismRecord;
  await providers.get(provider)!.createOrganism(record);
  madeOrgs.get(provider)!.push(id);
  return record;
}
async function invitation(provider: string, over: Partial<InvitationRecord> = {}): Promise<InvitationRecord> {
  const id = randomUUID();
  const email = `${id.slice(0, 8)}@example.test`;
  const record: InvitationRecord = {
    id, tokenHash: `h-${id}`, organismId: null, orgRole: 'member', type: 'link', workspaces: [], email, emailHash: inviteEmailHash(email),
    invitedBy: 'alice', provisionedOwner: null, message: null, status: 'pending', createdAt: ago(1000), expiresAt: ago(-DAY),
    acceptedAt: null, acceptedBy: null, returnUrl: null, meta: null, ...over,
  };
  await providers.get(provider)!.createInvitation(record);
  return record;
}

describe.each(names)('one use of an invitation (%s)', (provider) => {
  const s = () => providers.get(provider)!;

  it('of five accepts at once one takes it, and it is finished once', async () => {
    const inv = await invitation(provider);
    const uses = Array.from({ length: 5 }, () => new InvitationUse(s(), inv.id));
    const taken = await Promise.all(uses.map(u => u.take()));
    expect(taken.filter(Boolean)).toHaveLength(1);
    const held = (await s().getInvitation(inv.id))!;
    expect(isLiveClaim(held)).toBe(true);
    for (const [i, use] of uses.entries()) await use.finish(`person${i}`);
    const done = (await s().getInvitation(inv.id))!;
    expect(done.status).toBe('accepted');
    expect(done.acceptedBy).toBe(`person${taken.findIndex(Boolean)}`);
    expect(await new InvitationUse(s(), inv.id).take()).toBeNull();
  });

  it('a cancel and an accept at once never both succeed', async () => {
    for (let i = 0; i < 10; i++) {
      const org = await organism(provider);
      const inv = await invitation(provider, { organismId: org.id });
      const use = new InvitationUse(s(), inv.id);
      const cancel = () => cancelEmailInvitation(s(), { organismId: org.id, invitationId: inv.id }).then(() => true, () => false);
      const [taken, cancelled] = i % 2 ? await Promise.all([use.take(), cancel()]) : (await Promise.all([cancel(), use.take()])).reverse() as [InvitationRecord | null, boolean];
      expect(!!taken).not.toBe(cancelled);
      await use.finish('bob');
      expect((await s().getInvitation(inv.id))!.status).toBe(cancelled ? 'cancelled' : 'accepted');
    }
  });

  it('an accept that did not finish leaves the invitation open again after five minutes, and a running one keeps it', async () => {
    const running = await invitation(provider, { status: 'accepted', acceptedAt: ago(CLAIM_MS - 60_000) });
    const ended = await invitation(provider, { status: 'accepted', acceptedAt: ago(CLAIM_MS + 1000) });
    expect([isLiveClaim(running), isAbandonedClaim(running), isLiveClaim(ended), isAbandonedClaim(ended)]).toEqual([true, false, false, true]);
    expect(await new InvitationUse(s(), running.id).take()).toBeNull();
    const again = new InvitationUse(s(), ended.id);
    expect((await again.take())?.id).toBe(ended.id);
    await again.finish('bob');
    expect((await s().getInvitation(ended.id))!.acceptedBy).toBe('bob');
  });

  it('the cleaning round opens an abandoned one, and leaves a running and a finished one alone', async () => {
    const running = await invitation(provider, { status: 'accepted', acceptedAt: ago(1000) });
    const ended = await invitation(provider, { status: 'accepted', acceptedAt: ago(CLAIM_MS + 1000) });
    const finished = await invitation(provider, { status: 'accepted', acceptedAt: ago(DAY), acceptedBy: 'bob' });
    expect(await s().releaseInvitationClaims(claimedBefore())).toBeGreaterThanOrEqual(1);
    const now = await Promise.all([running, ended, finished].map(async i => (await s().getInvitation(i.id))!));
    expect(now.map(i => i.status)).toEqual(['accepted', 'pending', 'accepted']);
    expect(now[1].acceptedAt).toBeNull();
    expect(now[2].acceptedBy).toBe('bob');
  });

  it('a refused accept gives it back, and one whose hold went to another accept changes nothing', async () => {
    const inv = await invitation(provider);
    const first = new InvitationUse(s(), inv.id);
    await first.take();
    await first.giveBack();
    expect((await s().getInvitation(inv.id))!.status).toBe('pending');

    const slow = new InvitationUse(s(), inv.id);
    await slow.take();
    await s().updateInvitation(inv.id, { acceptedAt: ago(CLAIM_MS + 1000) });
    // A hold is named by its moment; two are at least five minutes apart, which this test only pretends.
    await new Promise(r => setTimeout(r, 5));
    const next = new InvitationUse(s(), inv.id);
    expect(await next.take()).not.toBeNull();
    await slow.giveBack();
    expect((await s().getInvitation(inv.id))!.status).toBe('accepted');
    await next.finish('carol');
    expect((await s().getInvitation(inv.id))!.acceptedBy).toBe('carol');
  });
});

describe.each(names)('the counts of invitations (%s)', (provider) => {
  const s = () => providers.get(provider)!;
  const send = (org: OrganismRecord, email: string) => createEmailInvitation(s(), config, {
    organism: org, inviterGhii: 'alice', email, orgRole: 'member', workspaces: [], sendLimit: 'exempt',
  }).then(() => 'sent', (e: { code?: string }) => e.code ?? String(e));

  it('the cap of an organism holds for invitations sent at once, and an expired one takes no place', async () => {
    const org = await organism(provider);
    for (let i = 0; i < INVITE_MAX_PENDING_PER_ORG - 1; i++) await invitation(provider, { organismId: org.id });
    const gone = await invitation(provider, { organismId: org.id, expiresAt: ago(1000) });
    const answers = await Promise.all([1, 2, 3, 4].map(n => send(org, `at-once-${n}@example.test`)));
    expect(answers.sort()).toEqual(['TOO_MANY_INVITES', 'TOO_MANY_INVITES', 'TOO_MANY_INVITES', 'sent']);
    const open = (await s().listInvitationsByOrganism(org.id, { status: 'pending' })).filter(i => i.expiresAt > new Date().toISOString());
    expect(open).toHaveLength(INVITE_MAX_PENDING_PER_ORG);
    // The address of an expired invitation may be invited again before the round has swept the row.
    const other = await organism(provider);
    await invitation(provider, { organismId: other.id, email: gone.email, emailHash: gone.emailHash, expiresAt: ago(1000) });
    expect(await send(other, gone.email)).toBe('sent');
    expect(await send(other, gone.email)).toBe('ALREADY_INVITED');
  });

  it('several registration requests for one address at once make one invitation and one mail', async () => {
    const sent: string[] = [];
    setActiveEmailService({ enabled: true, sendRaw: async (to: string) => { sent.push(to); return true; } } as unknown as EmailService);
    const email = `door-${randomUUID().slice(0, 8)}@example.test`;
    const ask = () => createRegistrationInvitation(s(), config, { email, agent: { model: 'a-model' }, observed: { ip: '127.0.0.1', userAgent: 'test', at: new Date().toISOString() } });
    const all = await Promise.all([ask(), ask(), ask(), ask()]);
    expect(all.map(r => r.suppressed ?? 'sent').sort()).toEqual(['already-pending', 'already-pending', 'already-pending', 'sent']);
    expect(sent).toEqual([email]);
    expect(await s().listInvitationsByEmailHash(inviteEmailHash(email), { type: 'registration' })).toHaveLength(1);
  });

  it('a registration invitation nobody accepted is deleted a week after it expired; an accepted one and an organism\'s stay', async () => {
    const door = { type: 'registration', invitedBy: 'node:agent-door' } as const;
    const old = await invitation(provider, { ...door, status: 'expired', expiresAt: ago(8 * DAY) });
    const recent = await invitation(provider, { ...door, status: 'expired', expiresAt: ago(6 * DAY) });
    const used = await invitation(provider, { ...door, status: 'accepted', acceptedAt: ago(9 * DAY), acceptedBy: 'bob', expiresAt: ago(8 * DAY) });
    const org = await organism(provider);
    const ofOrganism = await invitation(provider, { organismId: org.id, status: 'expired', expiresAt: ago(8 * DAY) });
    expect(await s().deleteUnusedRegistrationInvitations(ago(7 * DAY))).toBeGreaterThanOrEqual(1);
    const left = await Promise.all([old, recent, used, ofOrganism].map(async i => !!(await s().getInvitation(i.id))));
    expect(left).toEqual([false, true, true, true]);
  });
});

describe('what an AI says about itself in a registration mail', () => {
  it('stays on one line, so it cannot add lines that read as the node\'s own', () => {
    expect(claim('a-model\r\n\r\nThis node confirms the request.\u2028Bye')).toBe('a-model This node confirms the request. Bye');
    expect(claim('  Claude Opus 5  ')).toBe('Claude Opus 5');
    expect(claim('')).toBeNull();
  });
});
