/**
 * @file test/unit/app-members-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What ending an app membership takes with it, and what an invitation still needs when it
 *   is used, on SQLite in memory (services/app/member-end.ts, member-sweep.ts, roster-write.ts,
 *   member-invites.ts):
 *   - the term-end sweep took the member's free grants back only when the row listed offerings, while
 *     a removal and a refund always do (coherence C3 of security review portion 24);
 *   - a removal left the open invitations addressed to the removed person, so the old link made them a
 *     member again (remark 10);
 *   - an invitation a roster manager sent became a membership after the owner took the managing role
 *     away (F-a55cc6ddbc).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-members-end.test.ts
 * @version-history
 *   v1.1.0 — 2026-12-22 — The account that sent an invitation: deactivated, and its name registered again
 *     (security review portion 37).
 *   v1.0.0 — 2026-12-17 — Initial (security review portion 24: C3, remark 10, F-a55cc6ddbc).
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { putMember, getMemberRow, writePrivateRecord, NS_PLAN, planKey } from '../../src/services/app-members/members.js';
import { sweepLapsedMemberships } from '../../src/services/app/member-sweep.js';
import { removeRosterMember, setMember } from '../../src/services/app/roster-write.js';
import { putInvite, listInvites, applyAppInvitesForVerifiedEmail, NS_INVITE, inviteKey } from '../../src/services/app/member-invites.js';
import { inviteEmailHash } from '../../src/services/invitations.js';
import { issueGrant, listGrantsByProvider } from '../../src/services/metered/entitlements.js';
import type { AppOpCaller } from '../../src/services/app-record/op-outcome.js';

type TestStorage = Storage & { close(): void | Promise<void> };
const NODE = 'members-end-test';
const config = { nodeId: NODE, baseUrl: 'http://localhost:40050' } as AimeatConfig;
let s: TestStorage;
let n = 0;

const agentOf = (owner: string): AppOpCaller => ({ sub: `claude#${owner}@${NODE}`, owner, roles: ['agent'], scopes: ['*'] });

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as TestStorage;
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) {
    await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: now });
    await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name,
      verificationLevel: 0, totpEnabled: false, createdAt: now, updatedAt: now,
      emailHash: inviteEmailHash(`${name}@example.com`), emailVerifiedAt: now });
  }
}, 60_000);
afterAll(async () => { await s.close(); });

/** A fresh app of alice's, so each test meets only its own rows. */
async function freshApp(plan?: Record<string, unknown>): Promise<{ filename: string; appId: string }> {
  const filename = `club${++n}.html`;
  const now = new Date().toISOString();
  await s.createApp({
    ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename, versionNumber: 1,
    manifest: { name: filename, description: 'fixture', version: '1', category: 'tool', tags: [], authorDisplay: 'alice', usesCortex: [] },
    mimeType: 'text/html', size: 4, data: Buffer.from('test'), createdAt: now,
  });
  const appId = `alice/${filename}`;
  if (plan) {
    await writePrivateRecord(s, NS_PLAN, planKey(appId), {
      appId, roles: {}, seats: {}, terms: {}, access: 'members-free', rosterVisibility: 'owner', manageRoles: [], sale: {},
      updatedAt: now, setBy: 'alice', ...plan,
    });
  }
  return { filename, appId };
}

/** alice's grant of one of her actions to `consumer`, under the app, as POST /v1/exchange/grants issues it. */
async function grantUnder(appId: string, consumer: string, action: string): Promise<void> {
  await issueGrant(s, {
    consumerGaii: `${consumer}@${NODE}`, appId, providerGhii: `alice@${NODE}`, ext: 'alice-tools', action,
    unit: 'morsels', listPricePerCall: 5, reason: { appId, role: 'member' }, grantedBy: 'alice',
  });
}

const activeGrantsOf = async (consumer: string, appId: string) => (await listGrantsByProvider(s, `alice@${NODE}`))
  .filter(g => g.state === 'active' && g.consumerGaii === `${consumer}@${NODE}` && (g.grant?.reason?.appId ?? g.appId) === appId);

describe('ending an app membership', () => {
  it('the term-end sweep takes back a grant the row did not list (C3)', async () => {
    const { appId } = await freshApp();
    await putMember(s, { appId, account: 'bob', role: 'member', approvedBy: 'alice', expiresAt: new Date(Date.now() - 60_000).toISOString() });
    await grantUnder(appId, 'bob', 'search');
    expect((await activeGrantsOf('bob', appId)).length).toBe(1);
    const out = await sweepLapsedMemberships(s, config, appId);
    expect(out.swept).toBe(1);
    // Read-back: the row and the free access are both gone.
    expect(await getMemberRow(s, appId, 'bob')).toBeNull();
    expect((await activeGrantsOf('bob', appId)).length).toBe(0);
  });

  it('the sweep leaves a live member\'s grant alone (use kept)', async () => {
    const { appId } = await freshApp();
    await putMember(s, { appId, account: 'carol', role: 'member', approvedBy: 'alice', expiresAt: new Date(Date.now() + 86_400_000).toISOString() });
    await grantUnder(appId, 'carol', 'search');
    expect((await sweepLapsedMemberships(s, config, appId)).swept).toBe(0);
    expect((await getMemberRow(s, appId, 'carol'))?.role).toBe('member');
    expect((await activeGrantsOf('carol', appId)).length).toBe(1);
  });

  it('a removal takes the grant back as before (use kept)', async () => {
    const { filename, appId } = await freshApp();
    await putMember(s, { appId, account: 'dave', role: 'member', approvedBy: 'alice' });
    await grantUnder(appId, 'dave', 'search');
    const out = await removeRosterMember(s, config, agentOf('alice'), { owner: 'alice', filename }, 'dave');
    expect(out.ok).toBe(true);
    expect(await getMemberRow(s, appId, 'dave')).toBeNull();
    expect((await activeGrantsOf('dave', appId)).length).toBe(0);
  });

  it('a removal cancels the open invitation to the removed person\'s address (remark 10)', async () => {
    const { filename, appId } = await freshApp();
    const hash = inviteEmailHash('bob@example.com');
    // alice invited bob@example.com by mail, then approved the account bob directly.
    await putInvite(s, { appId, emailHash: hash, emailShown: 'bob@example.com', role: 'member', invitedBy: `alice@${NODE}` });
    await putMember(s, { appId, account: 'bob', role: 'member', approvedBy: 'alice' });
    expect((await removeRosterMember(s, config, agentOf('alice'), { owner: 'alice', filename }, 'bob')).ok).toBe(true);
    // Read-back: no invitation is left, and the old link's verification makes nobody a member.
    expect((await listInvites(s, appId)).length).toBe(0);
    expect(await applyAppInvitesForVerifiedEmail(s, NODE, hash, `bob@${NODE}`)).toBe(0);
    expect(await getMemberRow(s, appId, 'bob')).toBeNull();
  });

  it('a removal leaves an invitation to another address (use kept)', async () => {
    const { filename, appId } = await freshApp();
    await putInvite(s, { appId, emailHash: inviteEmailHash('erin.other@example.com'), emailShown: 'erin.other@example.com', role: 'member', invitedBy: `alice@${NODE}` });
    await putMember(s, { appId, account: 'bob', role: 'member', approvedBy: 'alice' });
    expect((await removeRosterMember(s, config, agentOf('alice'), { owner: 'alice', filename }, 'bob')).ok).toBe(true);
    expect((await listInvites(s, appId)).map(i => i.emailShown)).toEqual(['erin.other@example.com']);
  });
});

describe('an invitation a roster manager sent', () => {
  it('is not applied after the manager lost the managing role (F-a55cc6ddbc)', async () => {
    const { filename, appId } = await freshApp({ manageRoles: ['admin'] });
    await putMember(s, { appId, account: 'carol', role: 'admin', approvedBy: 'alice' });
    // carol, a manager, invites dave by mail; the owner then removes carol.
    const out = await setMember(s, config, agentOf('carol'), { owner: 'alice', filename }, { email: 'dave@example.com', role: 'member' });
    expect(out.ok).toBe(true);
    expect((await listInvites(s, appId)).length).toBe(1);
    expect((await removeRosterMember(s, config, agentOf('alice'), { owner: 'alice', filename }, 'carol')).ok).toBe(true);
    expect(await applyAppInvitesForVerifiedEmail(s, NODE, inviteEmailHash('dave@example.com'), `dave@${NODE}`)).toBe(0);
    // Read-back: dave is not on the roster, and the invitation is gone.
    expect(await getMemberRow(s, appId, 'dave')).toBeNull();
    expect((await listInvites(s, appId)).length).toBe(0);
  });

  it('is applied while the manager still holds the role, and the owner\'s own invitation always is (use kept)', async () => {
    const { filename, appId } = await freshApp({ manageRoles: ['admin'] });
    await putMember(s, { appId, account: 'carol', role: 'admin', approvedBy: 'alice' });
    expect((await setMember(s, config, agentOf('carol'), { owner: 'alice', filename }, { email: 'erin@example.com', role: 'member' })).ok).toBe(true);
    expect(await applyAppInvitesForVerifiedEmail(s, NODE, inviteEmailHash('erin@example.com'), `erin@${NODE}`)).toBe(1);
    expect((await getMemberRow(s, appId, 'erin'))?.role).toBe('member');
    await putInvite(s, { appId, emailHash: inviteEmailHash('dave.kept@example.com'), emailShown: 'dave.kept@example.com', role: 'member', invitedBy: `claude#alice@${NODE}` });
    expect(await applyAppInvitesForVerifiedEmail(s, NODE, inviteEmailHash('dave.kept@example.com'), `dave@${NODE}`)).toBe(1);
    expect((await getMemberRow(s, appId, 'dave'))?.role).toBe('member');
  });
});

describe('the account that sent an app invitation (security review portion 37)', () => {
  const hash = inviteEmailHash('dave@example.com');
  const invited = async (sender: string): Promise<string> => {
    const { appId } = await freshApp();
    await putInvite(s, { appId, emailHash: hash, emailShown: 'dave@example.com', role: 'member', invitedBy: `${sender}@${NODE}` });
    return appId;
  };
  const apply = () => applyAppInvitesForVerifiedEmail(s, NODE, hash, `dave@${NODE}`);

  it('an invitation waits while its sender is deactivated, and applies when the account is back', async () => {
    const appId = await invited('alice');
    await s.updateOwner('alice', { disabledAt: new Date().toISOString() });
    try {
      expect(await apply()).toBe(0);
      expect(await getMemberRow(s, appId, 'dave')).toBeNull();
      expect((await listInvites(s, appId)).length).toBe(1);
    } finally { await s.updateOwner('alice', { disabledAt: null }); }
    expect(await apply()).toBe(1);
    expect((await getMemberRow(s, appId, 'dave'))?.role).toBe('member');
  });

  it('an invitation sent before the name was registered again makes no member and is deleted', async () => {
    const appId = await invited('alice');
    const [inv] = await listInvites(s, appId);
    // Sent long before the account that holds the name today was made.
    await writePrivateRecord(s, NS_INVITE, inviteKey(appId, hash), { ...inv, at: '2026-01-01T00:00:00Z' });
    expect(await apply()).toBe(0);
    expect(await getMemberRow(s, appId, 'dave')).toBeNull();
    expect((await listInvites(s, appId)).length).toBe(0);
  });
});
