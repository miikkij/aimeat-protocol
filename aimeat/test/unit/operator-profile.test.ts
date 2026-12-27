/**
 * @file test/unit/operator-profile.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The parts of the operator's profile acts a running test node cannot show (security review,
 *   item 45.1), over a real SQLite node: a profile row whose account is gone is still deleted; the person
 *   gets the mail at the address they proved, in their own language, and nothing at an unproven one; the
 *   cleared content is in no table afterwards; the member directory is told to read again.
 * @usage cd aimeat && pnpm exec vitest run test/unit/operator-profile.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { adminFeaturesRouter } from '../../src/routes/admin/features.js';
import { setActiveEmailService } from '../../src/services/email.js';
import { registerDirectoryNotifier } from '../../src/services/catalogue/directory.js';
import { clearProfileContent } from '../../src/services/owner/operator-profile.js';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';

let node: AdminNode;
let mails: Array<{ to: string; subject: string; body: string }> = [];
let refreshes = 0;
const enc = encodeURIComponent;
const at = (person: string) => `${person}@${node.nodeId}`;
const hash = (s: string) => createHash('sha256').update(s).digest('hex');
const SECRET = 'zq-cleared-content-zq';

beforeAll(async () => {
  node = await startAdminNode('opprofile', (config, storage) => [adminFeaturesRouter(config, storage, {} as never)]);
  setActiveEmailService({ enabled: true, sendNotification: async (to: string, subject: string, body: string) => { mails.push({ to, subject, body }); return true; } } as never);
  registerDirectoryNotifier(() => { refreshes++; });
}, 60_000);
afterEach(() => { mails = []; refreshes = 0; });
afterAll(async () => {
  setActiveEmailService({ enabled: false } as never);
  registerDirectoryNotifier(() => {});
  await node.stop();
});

describe('DELETE /v1/admin/ghii/:ghii', () => {
  it('refuses while the account exists, and deletes the row when the account is gone', async () => {
    const path = `/v1/admin/ghii/${enc(at('alice'))}`;
    const refused = await node.call('DELETE', path, node.agentToken);
    expect([refused.status, refused.body.error?.code]).toEqual([409, 'ACCOUNT_EXISTS']);
    expect(await node.storage.getGHII(at('alice'))).not.toBeNull();
    expect(await node.nodeActs('identity.delete')).toHaveLength(0);

    // An erasure takes the profile with the account; a leftover row is written back as an older one left it.
    const row = (await node.storage.getGHII(at('alice')))!;
    await node.storage.deleteOwner('alice');
    await node.storage.createGHII(row);
    const done = await node.call('DELETE', path, node.agentToken);
    expect([done.status, done.body.data.deleted]).toEqual([200, true]);
    expect(await node.storage.getGHII(at('alice'))).toBeNull();
    expect(await node.nodeActs('identity.delete')).toHaveLength(1);
    // Nobody is left to read a line, and the next holder of the name must not read it.
    expect(await node.actedOn('alice', 'identity')).toEqual([]);
  });

  it('writes no line for the next holder of the name when a leftover row is cleared', async () => {
    const like = (await node.storage.getGHII(at('bob')))!;
    await node.storage.createGHII({ ...like, ghii: at('dora'), username: 'dora', ownerName: 'dora', displayName: 'Dora', bio: 'left over' });
    const cleared = await clearProfileContent(node.storage, node.config, { target: at('dora'), principal: node.opGhii, parts: ['bio'], reason: 'about the person before' });
    expect(cleared).toMatchObject({ ok: true, cleared: ['bio'] });
    expect(await node.nodeActs('identity.profile-clear')).toHaveLength(1);
    expect(await node.actedOn('dora', 'identity')).toEqual([]);
  });
});

describe('clearing the profile content', () => {
  const write = (over: Record<string, unknown> = {}) => node.storage.updateGHII(at('bob'), { displayName: `Name ${SECRET}`, bio: SECRET, avatar: SECRET, ...over });
  const clear = (parts: string[], reason?: string) => clearProfileContent(node.storage, node.config, { target: 'bob', principal: node.opGhii, parts, ...(reason ? { reason } : {}) });

  it('mails the proven address in the person\'s language, with the parts, the reason and where to write new content', async () => {
    await write({ locale: 'fi', notificationEmail: 'bob@mail.example', emailHash: hash('bob@mail.example'), emailVerifiedAt: '2026-12-01T00:00:00.000Z' });
    const r = await clear(['display_name', 'bio', 'avatar'], 'Teksti loukkaa toista');
    expect(r).toMatchObject({ ok: true, cleared: ['display_name', 'bio', 'avatar'], told: { notice: true, email: 'sent' } });
    expect(mails).toHaveLength(1);
    expect(mails[0]!.to).toBe('bob@mail.example');
    expect(mails[0]!.subject).toBe('Palvelimen ylläpitäjä tyhjensi profiilisi sisältöä');
    expect(mails[0]!.body).toContain('Teksti loukkaa toista');
    expect(mails[0]!.body).toContain('nimi, kuvaus, avatar');
    expect(mails[0]!.body).toContain('https://node.test/v1/profile');
    expect(mails[0]!.body).not.toContain(SECRET);
    expect(refreshes).toBe(1);
  });

  it('leaves the cleared content in no table of the node', async () => {
    await write();
    expect((await clear(['display_name', 'bio', 'avatar'])).ok).toBe(true);
    const db = (node.storage as unknown as { db: { prepare(sql: string): { all(): Array<Record<string, unknown>> } } }).db;
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all().map(r => String(r.name));
    expect(tables).toContain('ghiis');
    const holding = tables.filter(name => JSON.stringify(db.prepare(`SELECT * FROM "${name}"`).all()).includes(SECRET));
    expect(holding).toEqual([]);
  });

  it('sends no mail to an address the person has not proved, and still puts the notice in the bell', async () => {
    await write({ emailVerifiedAt: null });
    expect(await clear(['bio'])).toMatchObject({ ok: true, cleared: ['bio'], told: { notice: true, email: 'no_address' } });
    expect(mails).toHaveLength(0);
    const profile = await node.storage.getGHII(at('bob'));
    expect([profile?.bio ?? null, profile?.avatar]).toEqual([null, SECRET]);
  });

  it('clears the name the account was registered with when the profile shows only the account name', async () => {
    await node.storage.updateGHII(at('bob'), { displayName: 'bob', bio: null, avatar: null });
    await node.storage.updateOwner('bob', { displayName: SECRET });
    expect(await clear(['display_name'])).toMatchObject({ ok: true, cleared: ['display_name'] });
    expect((await node.storage.getOwner('bob'))?.displayName).toBe('bob');
    expect(await clear(['display_name'])).toMatchObject({ ok: false, status: 409, code: 'NOTHING_TO_CLEAR' });
  });
});
