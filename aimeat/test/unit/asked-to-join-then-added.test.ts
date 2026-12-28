/**
 * @file test/unit/asked-to-join-then-added.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person who asked to join an organism, and whom an admin then adds directly, asked for it
 *   themselves: the add marks their join request approved. With the message limits on, the membership counts as
 *   acceptance of the admin's messages, as an approval of the same request does.
 * @usage pnpm exec vitest run test/unit/asked-to-join-then-added.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { describe, it, expect } from 'vitest';
import { randomUUID } from 'node:crypto';
import { twoProviders, now, NODE } from './erasure-test-kit.js';
import { loadConfig } from '../../src/config.js';
import { sendDirectMessage } from '../../src/services/message/send.js';
import { addOrganismMember } from '../../src/services/invitations.js';
import { fileJoinRequest, reviewJoinRequest } from '../../src/services/organism-join-requests/requests.js';
import type { DeliveryCtx } from '../../src/services/message-delivery/delivery.js';

const { names, storageOf } = twoProviders(['sqlite']);

describe.each(names)('a person who asked to join (%s)', name => {
  it.each(['approved', 'added directly'])('is %s by the admin: the admin\'s first message is in the inbox', async how => {
    const s = storageOf(name);
    const config = { ...loadConfig().config, nodeId: NODE, messagesOneUntilAccepted: true, messagesNewPeoplePerDay: 1, messagesNewAccountPeoplePerDay: 0 };
    const [alice, bob] = ['alice', 'bob'].map(b => `${b}${randomUUID().slice(0, 8)}`) as [string, string];
    for (const who of [alice, bob]) {
      await s.createOwner({ name: who, displayName: who, publicKey: 'pk', roles: ['owner'], createdAt: now() } as never);
      await s.createGHII({ ghii: `${who}@${NODE}`, username: who, nodeId: NODE, ownerName: who, displayName: who, verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
    }
    const id = randomUUID();
    await s.createOrganism({
      id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: alice, createdBy: alice, owners: [alice], admins: [], members: [alice], agentGaiis: [],
      boardId: randomUUID(), joinPolicy: 'approval_required', maxMembers: 10, visibility: 'public', moderationConfig: { flagsEnabled: false, autoHideThreshold: 5, appealsEnabled: false },
      memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
    } as never);
    await s.createMembership({ id: randomUUID(), organismId: id, ghii: alice, role: 'creator', status: 'active', joinedAt: now() });
    const org = (await s.getOrganism(id))!;
    const deps = { storage: s, config };
    const filed = await fileJoinRequest(deps, org, bob, {});
    if (!filed.ok) throw new Error(filed.message);

    if (how === 'approved') await reviewJoinRequest(deps, org, filed.joinRequest.id, 'approved', { owner: alice, principal: `${alice}@${NODE}` } as never);
    else await addOrganismMember(s, config, { organism: org, inviterGhii: alice, inviteeRaw: bob } as never);

    expect((await s.listJoinRequests(id, { status: 'approved' })).map(r => r.ghii)).toEqual([bob]);
    const sent = await sendDirectMessage({ config, storage: s, peers: new Map() } as unknown as DeliveryCtx, { senderGhii: `${alice}@${NODE}`, recipientGhii: `${bob}@${NODE}`, body: 'Welcome' });
    expect(sent).toMatchObject({ ok: true, awaitingApproval: false });
  });
});
