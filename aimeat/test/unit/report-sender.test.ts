/**
 * @file test/unit/report-sender.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A report that an organism's admin sends to its members says which organism and which
 *   account sends it, in the reader's language, and counts in that account's limit for the reader. The
 *   sender's own copy, a report to oneself and a member's own notification settings work as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/report-sender.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review, U9).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import { SENDER_NOTICE_LIMIT } from '../../src/services/notifications/retention.js';
import { NOTIF_SETTINGS_KEY } from '../../src/services/notifications/settings.js';
import { NOTIF_PREFIX } from '../../src/services/notify.js';
import { MAX_SUBSCRIPTIONS_PER_WRITER, runReportSubscriptions, SUBSCRIPTION_PREFIX } from '../../src/services/reports/subscriptions.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { OrganismRecord, Storage } from '../../src/storage/interface.js';

const NODE = 'aimeat-local-001-dev';
const at = '2026-10-01T00:00:00.000Z';
const now = new Date('2026-11-30T08:00:00.000Z');
const config = { nodeId: NODE } as AimeatConfig;
const id = (name: string): string => `${name}@${NODE}`;
let storage: Storage;
let round = 0;
/** The one who writes the report: another name for each test, because a sender's count outlives the storage. */
let admin: string;

async function write(name: string, value: Record<string, unknown>): Promise<void> {
  await storage.setMemory({ key: `${SUBSCRIPTION_PREFIX}${name}`, ownerGaii: id(admin), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, value });
}
const choir = (more: Record<string, unknown> = {}): Record<string, unknown> => ({ name: 'AIMEAT security notice', scope: 'organism', orgId: 'choir', recipients: 'members', cadence: 'weekly', contents: ['value'], ...more });
type Notice = { title: string; body: string; source?: { kind: string } };
const noticesOf = async (name: string): Promise<Notice[]> => (await storage.listMemory(id(name), { prefix: NOTIF_PREFIX })).map(r => r.value as Notice);

beforeEach(async () => {
  admin = `alice${++round}`;
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  for (const name of [admin, 'bob', 'carol']) await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await storage.createOrganism({
    id: 'choir', name: 'Harbour choir', description: 'x', type: 'project', interests: [], creatorGhii: admin, createdBy: admin, owners: [admin], admins: [],
    members: [admin, 'bob'], agentGaiis: [], boardId: 'b', joinPolicy: 'open', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.choir', createdAt: at, updatedAt: at,
  } as OrganismRecord);
  for (const ghii of [admin, 'bob']) await storage.createMembership({ id: `m-${ghii}`, organismId: 'choir', ghii, role: ghii === admin ? 'creator' : 'member', status: 'active', joinedAt: at });
  await storage.upsertValueDaily([
    { day: '2026-11-27', ownerGhii: id(admin), orgId: 'choir', wsId: '', producer: `claude#${id(admin)}`, family: 'report.*', signal: 'produced', count: 2, bytes: 10 },
  ]);
});

describe('a report an organism\'s admin sends to its members', () => {
  it('names the organism and the account that sends it', async () => {
    await write('week', choir());
    expect(await runReportSubscriptions(storage, config, now)).toBe(1);
    const [n] = await noticesOf('bob');
    expect(n?.title).toBe('Harbour choir: AIMEAT security notice, AI made 2');
    expect(n?.body).toContain(`${admin} sent this report to you in the shared place Harbour choir.`);
    expect(n?.body).toContain('AI made 2');
  });

  it('says so in the reader\'s language', async () => {
    await storage.createGHII({ ghii: id('bob'), username: 'bob', ownerName: 'bob', nodeId: NODE, displayName: 'bob', locale: 'fi', verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at });
    await write('week', choir());
    await runReportSubscriptions(storage, config, now);
    const [n] = await noticesOf('bob');
    expect(n?.title).toBe('Harbour choir: AIMEAT security notice, tekoäly teki 2');
    expect(n?.body).toContain(`Tämän raportin lähetti ${admin} yhteisessä paikassa Harbour choir.`);
  });

  it('counts in the sender\'s limit for that reader, and not in another sender\'s', async () => {
    const many = Array.from({ length: MAX_SUBSCRIPTIONS_PER_WRITER }, (_, i) => `r${i}`);
    // Written again after a run, a subscription is due again.
    for (let run = 0; run < 2; run++) {
      for (const name of many) await write(name, choir());
      expect(await runReportSubscriptions(storage, config, now)).toBe(MAX_SUBSCRIPTIONS_PER_WRITER);
    }
    expect(await noticesOf('bob')).toHaveLength(SENDER_NOTICE_LIMIT.max);
    // The sender's own copies are theirs, and are not limited.
    expect(await noticesOf(admin)).toHaveLength(2 * MAX_SUBSCRIPTIONS_PER_WRITER);
    const first = admin;
    admin = 'carol';
    await storage.updateOrganism('choir', { creatorGhii: 'carol', owners: ['carol', first] } as Partial<OrganismRecord>);
    await storage.createMembership({ id: 'm-carol', organismId: 'choir', ghii: 'carol', role: 'creator', status: 'active', joinedAt: at });
    await write('hers', choir());
    await runReportSubscriptions(storage, config, now);
    expect(await noticesOf('bob')).toHaveLength(SENDER_NOTICE_LIMIT.max + 1);
  });
});

describe('what stays as it was', () => {
  it('the sender\'s own copy and a report to oneself have the words they had', async () => {
    await write('week', choir());
    await write('mine', { name: 'My week', scope: 'own', cadence: 'weekly', contents: ['value'] });
    await runReportSubscriptions(storage, config, now);
    expect((await noticesOf(admin)).map(n => n.title).sort()).toEqual(['AIMEAT security notice: AI made 2', 'My week: AI made 2']);
  });

  it('a member who turned the node\'s other notices off gets none', async () => {
    await storage.setMemory({ key: NOTIF_SETTINGS_KEY, ownerGaii: id('bob'), visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at, value: { groups: { other: { muted: true } } } });
    await write('week', choir());
    await runReportSubscriptions(storage, config, now);
    expect(await noticesOf('bob')).toEqual([]);
  });
});
