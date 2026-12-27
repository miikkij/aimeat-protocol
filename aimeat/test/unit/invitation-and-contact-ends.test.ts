/**
 * @file test/unit/invitation-and-contact-ends.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What ends an invitation or a contact beside a request that is still running (change-prover,
 *   round 2 of security review portion 37): a refused or failed mail and the contact it named, an accept
 *   that finishes while its sender is erased, and an invitation the next holder of a name renewed.
 *   SQLite always, PostgreSQL when DATABASE_URL is set.
 * @usage cd aimeat && pnpm exec vitest run test/unit/invitation-and-contact-ends.test.ts
 * @version-history
 *   2026-12-23 — Initial.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import express from 'express';
import type { Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { NODE, holdFirst, now, people, twoProviders, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import type { OrganismRecord } from '../../src/storage/interface.js';
import type { InvitationRecord } from '../../src/storage/repositories/invitation.repository.js';
import { organismsRouter } from '../../src/routes/organisms.js';
import { hashInviteToken, inviteEmailHash, updateEmailInvitation } from '../../src/services/invitations.js';
import { InvitationUse } from '../../src/services/invitation/use.js';
import { invitedRecoveryAddress } from '../../src/services/owner/recovery-address.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { sweepAfterCommit } from '../../src/services/owner/internal/erasure-sweeps.js';
import { setActiveEmailService, type EmailService } from '../../src/services/email.js';
import { ensureContact, removeOutboundContact, sendOutbound } from '../../src/services/outbound/outbound-service.js';

requirePostgresWhenAsked('invitation-and-contact-ends');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const configOf = (over: Record<string, unknown> = {}): AimeatConfig => ({ ...loadConfig().config, nodeId: NODE, registrationMode: 'open', ...over }) as AimeatConfig;
beforeAll(async () => { const k = await generateKeyPair(); await initNodeKeys(k.publicKey, k.privateKey); });
beforeEach(() => setThisNodeId(NODE));
afterEach(() => { vi.restoreAllMocks(); setActiveEmailService({ enabled: false } as unknown as EmailService); });

const at = (ms: number) => new Date(Date.now() + ms).toISOString();
async function account(s: TestStorage, name: string, createdAt = now()): Promise<void> {
  await s.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt });
  await s.createGHII({ ghii: `${name}@${NODE}`, username: name, nodeId: NODE, ownerName: name, displayName: name, verificationLevel: 0, totpEnabled: false, createdAt, updatedAt: createdAt } as never);
}
async function organism(s: TestStorage, owners: string[], over: Partial<OrganismRecord> = {}): Promise<OrganismRecord> {
  const id = `org-${randomUUID().slice(0, 8)}`;
  const record = {
    id, name: 'Choir', description: 'x', type: 'project', interests: [], creatorGhii: owners[0], createdBy: owners[0], owners, admins: [],
    members: owners, agentGaiis: [], boardId: `b-${id}`, joinPolicy: 'invite_only', maxMembers: 500, visibility: 'public',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: `organism.${id}`, createdAt: now(), updatedAt: now(), ...over,
  } as unknown as OrganismRecord;
  await s.createOrganism(record);
  for (const o of owners) await s.createMembership({ id: randomUUID(), organismId: id, ghii: o, role: 'creator', status: 'active', joinedAt: now() });
  return record;
}
async function invite(s: TestStorage, organismId: string, invitedBy: string, email: string, createdAt = now()): Promise<{ id: string; token: string }> {
  const token = randomUUID(); const id = randomUUID();
  await s.createInvitation({
    id, tokenHash: hashInviteToken(token), organismId, orgRole: 'member', type: 'link', workspaces: [], email, emailHash: inviteEmailHash(email),
    invitedBy, provisionedOwner: null, message: null, status: 'pending', createdAt, expiresAt: at(86_400_000), acceptedAt: null, acceptedBy: null, returnUrl: null, meta: null,
  } as InvitationRecord);
  return { id, token };
}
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
      return { status: r.status, body: await r.json().catch(() => null) };
    });
  } finally { server.close(); }
}

describe.each(names)('contact removal after a mail that never left (%s)', which => {
  const cfg = { nodeId: NODE, baseUrl: 'http://localhost:40050', outboundDailyLimit: 1, connectionsEnabled: false, companySmtpPrivateHosts: [] } as unknown as AimeatConfig;

  it('the mail server reported a failure: the link of that mail still works, because it may have been delivered', async () => {
    const s = storageOf(which);
    const ghii = `alice${randomUUID().slice(0, 8)}@${NODE}`;
    setActiveEmailService({ enabled: true, sendWithAttachments: async () => false } as unknown as EmailService);
    const contact = await ensureContact(s, ghii, { name: 'Bob', email: 'bob@example.com' });
    await expect(sendOutbound(cfg, s, ghii, { contactId: contact.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' })).rejects.toMatchObject({ code: 'SEND_FAILED' });
    await removeOutboundContact(s, contact);
    const behind = await s.findOutboundContactByToken(contact.optOutToken);
    expect(behind).toMatchObject({ name: '', ghii: null, notes: null });
    expect(behind?.email, 'the address itself is gone').not.toContain('@');
  });

  it('the shared sender ceiling refused the mail before it left: the removed contact leaves no row', async () => {
    const s = storageOf(which);
    const ghii = `alice${randomUUID().slice(0, 8)}@${NODE}`;
    const sent: string[] = [];
    setActiveEmailService({ enabled: true, sendWithAttachments: async (to: string) => { sent.push(to); return true; } } as unknown as EmailService);
    const first = await ensureContact(s, ghii, { name: 'Carol', email: 'carol@example.com' });
    const company = async () => {
      const id = randomUUID();
      await s.createCompany({
        id, slug: `co-${id.slice(0, 12)}`, ownerGhii: ghii, name: 'Bakery', description: null, descriptionProvenanceId: null, organismId: null,
        frontPage: { kind: 'none', target: '' }, frontPageAccess: null, businessId: null, vatId: null, streetAddress: null, postalCode: null, city: null,
        country: null, email: null, phone: null, iban: null, bic: null, einvoiceAddress: null, einvoiceOperator: null, peppolId: null, vatStatus: null,
        status: 'active', createdAt: now(), updatedAt: now(),
      } as never);
      return id;
    };
    for (let i = 0; i < 10; i++) await sendOutbound(cfg, s, ghii, { companyId: await company(), contactId: first.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' });
    const bob = await ensureContact(s, ghii, { name: 'Bob', email: 'bob@example.com' });
    await expect(sendOutbound(cfg, s, ghii, { companyId: await company(), contactId: bob.id, kind: 'transactional', subject: 'Hello', body: 'Hi.' })).rejects.toMatchObject({ code: 'DAILY_LIMIT' });
    expect(sent).not.toContain('bob@example.com');
    await removeOutboundContact(s, bob);
    expect((await s.findOutboundContactByToken(bob.optOutToken))?.emailHash, 'the hash of the address stays').toBeUndefined();
  }, 60_000);
});

describe.each(names)('the erasure of a sender (%s)', which => {
  it('the sweep leaves an invitation the next holder of the name renewed', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const holder = `dora${randomUUID().slice(0, 8)}`;
    const org = await organism(s, [p.bob]);
    const { id } = await invite(s, org.id, p.bob, `erin-${holder}@example.test`, at(-60_000));
    await account(s, holder, at(-1_000)); // the next holder registered a second ago
    await updateEmailInvitation(s, { organismId: org.id, invitationId: id, editorGhii: holder, orgRole: 'member' });
    await sweepAfterCommit(s, { nodeId: NODE, name: holder, ghii: `${holder}@${NODE}`, agents: [], heldNotices: [] }, { failed: [], deletionLog: [] });
    expect((await s.getInvitation(id))?.status).toBe('pending');
  });

  it('a contact invitation being accepted keeps its record when the accept is done, and is gone when it is not', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const sent = async () => {
      const id = randomUUID(); const email = `gina-${id}@example.test`;
      await s.createInvitation({
        id, tokenHash: hashInviteToken(id), organismId: null, orgRole: 'member', type: 'link', workspaces: [], email, emailHash: inviteEmailHash(email), invitedBy: p.alice,
        provisionedOwner: null, message: null, status: 'pending', createdAt: now(), expiresAt: at(86_400_000), acceptedAt: null, acceptedBy: null, returnUrl: null, meta: { kind: 'contact' },
      } as InvitationRecord);
      return id;
    };
    const [done, refused] = [await sent(), await sent()];
    const uses = [new InvitationUse(s, done), new InvitationUse(s, refused)];
    for (const use of uses) expect(await use.take()).not.toBeNull();
    await eraseOwner(s, NODE, p.alice, configOf());
    await uses[0]!.finish('gina');
    await uses[1]!.giveBack();
    expect(await s.getInvitation(done)).toMatchObject({ status: 'accepted', acceptedBy: 'gina' });
    expect(await s.getInvitation(refused)).toBeFalsy();
  });

  it('an accept that finishes beside it keeps its record, and the new account its recovery address', async () => {
    const s = storageOf(which);
    const p = await people(s);
    const org = await organism(s, [p.bob, p.alice]);
    const gina = `gina${randomUUID().slice(0, 8)}`;
    const email = `${gina}@example.test`;
    const { id, token } = await invite(s, org.id, p.alice, email);
    // The erasure runs between the account and the join: the write of the notification address is held.
    const gate = holdFirst(s, 'updateGHII', 'before', a => String(a[0]).startsWith(gina));
    try {
      await serve(s, async call => {
        const accept = call('POST', `/v1/invitations/${token}/accept`, { username: gina, password: 'InvPass1234' });
        await gate.began;
        await eraseOwner(s, NODE, p.alice, configOf());
        gate.release();
        const answer = await accept;
        expect(answer.status, JSON.stringify(answer.body)).toBe(200);
      });
    } finally { gate.restore(); }
    expect((await s.getMembership(org.id, gina))?.status).toBe('active');
    const row = await s.getInvitation(id);
    expect({ status: row?.status, by: row?.acceptedBy, recovery: await invitedRecoveryAddress(s, await s.getGHII(`${gina}@${NODE}`)) })
      .toEqual({ status: 'accepted', by: gina, recovery: email });
  });
});
