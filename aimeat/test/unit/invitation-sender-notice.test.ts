/**
 * @file test/unit/invitation-sender-notice.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An accept that finishes while its sender is erased must not leave a notice under the
 *   sender's name, where the next holder of the name reads it (change-prover, round 3 of security
 *   review portion 37). SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/invitation-sender-notice.test.ts
 * @version-history
 *   2026-12-23 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, twoProviders } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import type { InvitationRecord } from '../../src/storage/repositories/invitation.repository.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { hashInviteToken, inviteEmailHash } from '../../src/services/invitations.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { tellInvitationSender } from '../../src/services/invitation/sender-notice.js';

requirePostgresWhenAsked('invitation-sender-notice');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, registrationMode: 'open' } as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); setThisNodeId(NODE); });

/** Another person takes the free name. */
async function register(s: Storage, name: string): Promise<void> {
  await s.createOwner({ name, displayName: 'New', publicKey: 'pk2', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'New',
    verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
}

const titles = async (s: Storage, ghii: string): Promise<string[]> =>
  (await s.listMemory(ghii, { prefix: 'notif.' })).map(m => (m.value as { title?: string }).title ?? '').filter(Boolean);

describe.each(names)('an accept beside the erasure of its sender (%s)', which => {
  it.each(['after the accept', 'before the accept ends'])('leaves no notice for the next holder of the sender\'s name, registered %s', async when => {
    const s = storageOf(which);
    const p = await people(s);
    const id = `org-${randomUUID().slice(0, 8)}`;
    await s.createOrganism({
      id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners: [p.bob, p.alice], admins: [],
      members: [p.bob, p.alice], agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 500, visibility: 'private',
      moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
    } as unknown as OrganismRecord);
    for (const o of [p.bob, p.alice]) await s.createMembership({ id: randomUUID(), organismId: id, ghii: o, role: 'creator', status: 'active', joinedAt: now() });
    const gina = `gina${randomUUID().slice(0, 8)}`;
    const email = `${gina}@example.test`;
    const token = randomUUID();
    await s.createInvitation({
      id: randomUUID(), tokenHash: hashInviteToken(token), organismId: id, orgRole: 'member', type: 'link', workspaces: [], email, emailHash: inviteEmailHash(email),
      invitedBy: p.alice, provisionedOwner: null, message: null, status: 'pending', createdAt: now(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      acceptedAt: null, acceptedBy: null, returnUrl: null, meta: null,
    } as InvitationRecord);

    const app = express();
    app.use(express.json());
    app.use(organismsRouter(config, s));
    const server = app.listen(0);
    await new Promise(r => server.once('listening', r));
    // The erasure runs, and ends, between the new account and its join.
    const gate = holdFirst(s, 'updateGHII', 'before', a => String(a[0]).startsWith(gina));
    try {
      const accept = fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/invitations/${token}/accept`, {
        method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: gina, password: 'InvPass1234' }),
      });
      await gate.began;
      await eraseOwner(s, NODE, p.alice, config);
      expect((await s.listMemory(p.aliceGhii, { prefix: 'notif.' })).length, 'the erasure left no notice').toBe(0);
      if (when === 'before the accept ends') await register(s, p.alice);
      gate.release();
      expect((await accept).status).toBe(200);
    } finally { gate.restore(); server.close(); }

    // Somebody else registers the free name, and reads their own notices.
    if (when === 'after the accept') await register(s, p.alice);
    const read = (await s.listMemory(p.aliceGhii, { prefix: 'notif.' })).map(m => (m.value as { title: string }).title.replace(gina, 'gina'));
    expect(read.join(' | ')).toBe('');
  }, 60_000);

  it('tells the sender who still has the account, whichever way the invitation names them', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const notice = { type: 'organism_invitation_accepted', title: 'carol accepted your invitation to "Choir"' };
    await tellInvitationSender(s, NODE, { invitedBy: p.alice, at: now() }, notice);
    await tellInvitationSender(s, NODE, { invitedBy: p.bobGhii, at: now() }, notice);
    expect(await titles(s, p.aliceGhii)).toEqual([notice.title]);
    expect(await titles(s, p.bobGhii)).toEqual([notice.title]);
    // An account registered after the invitation was sent is another person's.
    const carol = `carol${randomUUID().slice(0, 8)}`;
    await register(s, carol);
    await tellInvitationSender(s, NODE, { invitedBy: carol, at: '2026-01-01T00:00:00.000Z' }, notice);
    expect(await titles(s, `${carol}@${NODE}`)).toEqual([]);
  });
});
