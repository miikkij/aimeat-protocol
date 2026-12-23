/**
 * @file test/unit/accept-notice-holder.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notice of an accept never decides the accept, and the answer to a join request goes
 *   only to the person who asked (change-prover, round 4 of security review portion 37). SQLite always,
 *   PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/accept-notice-holder.test.ts
 * @version-history
 *   2026-12-23 — Initial.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, twoProviders, type People } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';
import type { InvitationRecord } from '../../src/storage/repositories/invitation.repository.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { acceptNameInvitation, hashInviteToken, inviteEmailHash } from '../../src/services/invitations.js';
import { fileJoinRequest, reviewJoinRequest } from '../../src/services/organism-join-requests/requests.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { notify } from '../../src/services/notify.js';

requirePostgresWhenAsked('accept-notice-holder');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, registrationMode: 'open' } as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); setThisNodeId(NODE); });

/** An organism of bob; alice is an owner too when `owners` names her. */
async function choir(s: Storage, p: People, owners: string[]): Promise<OrganismRecord> {
  const id = `org-${randomUUID().slice(0, 8)}`;
  const org = {
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: p.bob, createdBy: p.bob, owners, admins: [],
    members: owners, agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'approval_required', maxMembers: 500, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(),
  } as unknown as OrganismRecord;
  await s.createOrganism(org);
  for (const o of owners) await s.createMembership({ id: randomUUID(), organismId: id, ghii: o, role: 'creator', status: 'active', joinedAt: now() });
  return org;
}

async function register(s: Storage, name: string): Promise<void> {
  await s.createOwner({ name, displayName: 'New', publicKey: 'pk2', roles: ['owner'], createdAt: now() });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: 'New',
    verificationLevel: 0, totpEnabled: false, createdAt: now(), updatedAt: now() });
}

/** After `method` has finished, the first read of the account `name` fails once, as a dropped connection does. */
function failOneReadAfter(s: Storage, method: 'addOrganismMemberName' | 'updateInvitationIf', name: string, when: (a: unknown[]) => boolean): { from: () => string; restore: () => void } {
  const t = s as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>;
  const write = t[method].bind(s), read = t.getOwner.bind(s);
  let armed = false, from = '';
  t[method] = async (...a) => { const r = await write(...a); if (!from && when(a)) armed = true; return r; };
  t.getOwner = async (...a) => {
    if (armed && a[0] === name) { armed = false; from = String(new Error('x').stack); throw new Error('connection lost'); }
    return read(...a);
  };
  return { from: () => from, restore: () => { delete (t as Record<string, unknown>)[method]; delete (t as Record<string, unknown>).getOwner; } };
}

describe.each(names)('the notice after an accept (%s)', which => {
  it('control: notify() itself swallows a failed account read', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const t = s as unknown as Record<string, unknown>;
    t.getGHII = async () => { throw new Error('connection lost'); };
    try {
      await expect(notify(s, p.aliceGhii, { type: 'x', title: 'x', existingAccountOnly: true })).resolves.toMatchObject({ stored: false });
    } finally { delete t.getGHII; }
  });

  it('a named accept that is done answers so when the sender cannot be read for the notice', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const organism = await choir(s, p, [p.bob]);
    const membership = await s.createMembership({ id: randomUUID(), organismId: organism.id, ghii: p.alice, role: 'member', status: 'invited', invitedBy: p.bob, joinedAt: now() });
    const fault = failOneReadAfter(s, 'addOrganismMemberName', p.bob, () => true);
    let answer: string;
    try {
      answer = await acceptNameInvitation(s, config, { organism, membership }).then(r => `accepted as ${r.role}`, (e: Error) => `error: ${e.message}`);
    } finally { fault.restore(); }
    expect((await s.getMembership(organism.id, p.alice))?.status, 'the person has joined').toBe('active');
    expect(fault.from(), 'the read that failed is the notice\'s').toMatch(/notify/);
    expect(answer).toBe('accepted as member');
  });

  it('an emailed accept that is done answers 200 when the sender cannot be read for the notice', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const organism = await choir(s, p, [p.bob, p.alice]);
    const gina = `gina${randomUUID().slice(0, 8)}`;
    const email = `${gina}@example.test`;
    const token = randomUUID();
    await s.createInvitation({
      id: randomUUID(), tokenHash: hashInviteToken(token), organismId: organism.id, orgRole: 'member', type: 'link', workspaces: [], email, emailHash: inviteEmailHash(email),
      invitedBy: p.alice, provisionedOwner: null, message: null, status: 'pending', createdAt: now(), expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
      acceptedAt: null, acceptedBy: null, returnUrl: null, meta: null,
    } as InvitationRecord);
    const app = express();
    app.use(express.json());
    app.use(organismsRouter(config, s));
    app.use((_e: unknown, _q: express.Request, res: express.Response, _n: express.NextFunction) => { res.status(500).json({ ok: false }); });
    const server = app.listen(0);
    await new Promise(r => server.once('listening', r));
    const fault = failOneReadAfter(s, 'updateInvitationIf', p.alice, a => !!(a[2] as { acceptedBy?: string }).acceptedBy);
    const post = (): Promise<Response> => fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1/invitations/${token}/accept`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: gina, password: 'InvPass1234' }),
    });
    let first: number, again: number;
    try { first = (await post()).status; again = (await post()).status; } finally { fault.restore(); server.close(); }
    expect((await s.getMembership(organism.id, gina))?.status, 'the person has joined').toBe('active');
    expect(fault.from(), 'the read that failed is the notice\'s').toMatch(/notify/);
    expect(`first ${first}, again ${again}`).toMatch(/^first 200,/);
  }, 30_000);

  it('the answer to a join request is not written to the next holder of the requester\'s name', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const organism = await choir(s, p, [p.bob]);
    const filed = await fileJoinRequest({ storage: s, config }, organism, p.alice, {});
    if (!filed.ok) throw new Error(filed.message);
    // The decision is written; the notice's own question, who holds the requester's name, is held.
    const gate = holdFirst(s, 'getOwner', 'before', a => a[0] === p.alice);
    let status: string | undefined;
    try {
      const review = reviewJoinRequest({ storage: s, config }, organism, filed.joinRequest.id, 'approved', { owner: p.bob, principal: p.bobGhii });
      await gate.began;
      status = (await s.getMembership(organism.id, p.alice))?.status;
      await eraseOwner(s, NODE, p.alice, config);
      await register(s, p.alice);
      gate.release();
      expect((await review).ok).toBe(true);
    } finally { gate.restore(); }
    expect(status, 'the approval was written before the erasure').toBe('active');
    expect(await s.getMembership(organism.id, p.alice), 'the new holder is no member').toBeNull();
    const read = (await s.listMemory(p.aliceGhii, { prefix: 'notif.' })).map(m => (m.value as { title: string }).title);
    expect(read.join(' | ')).toBe('');
  }, 60_000);
});
