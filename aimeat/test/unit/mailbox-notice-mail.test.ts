/**
 * @file test/unit/mailbox-notice-mail.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mail notice and the quota of a personal node's mailbox (security review portion 37,
 *   F-d9df1b509d, F-79e52d18c3, F-d955a71de0). The mail goes out through the node's real transport to a
 *   real SMTP server of this process. Held: an address the account has not confirmed gets no mail; items
 *   that arrive together send one mail; a reconnect does not start the mail limit again; the stored size
 *   stays inside the quota. Kept: a confirmed address gets its mail; a mail that failed holds no limit.
 *   The quota runs on SQLite and, when DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mailbox-notice-mail.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-22 — Initial.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, type TestStorage } from './erasure-test-kit.js';
import { startFakeSmtp, type FakeSmtp } from '../helpers/fake-smtp.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { createEmailService } from '../../src/services/email.js';
import { MailboxNotificationService } from '../../src/services/personal-node/mailbox-notification.js';
import { MailboxService } from '../../src/services/personal-node/mailbox.js';
import type { MailboxItemRecord } from '../../src/storage/interface.js';

requirePostgresWhenAsked('mailbox-notice-mail');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);

const NODE_ID = 'aimeat-mailbox-unit';
const QUOTA = 1000;
let smtp: FakeSmtp;
let config: AimeatConfig;

const freePort = () => new Promise<number>((resolve, reject) => {
  const probe = createServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = probe.address() as AddressInfo;
    probe.close(() => resolve(port));
  });
});

beforeAll(async () => {
  smtp = await startFakeSmtp({ port: await freePort(), requireAuth: true });
  config = {
    ...loadConfig().config, nodeId: NODE_ID, pushEnabled: false, emailTransport: 'smtp', emailEnabled: true,
    smtpHost: '127.0.0.1', smtpPort: smtp.port, smtpSecure: false, smtpRejectUnauthorized: false,
    smtpUser: 'alice', smtpPass: 'secret', smtpFrom: 'Node <node@example.test>', emailRateLimitMin: 30,
  } as AimeatConfig;
});
afterAll(async () => { await smtp.close(); });

/** An owner with an offline personal node; `confirmed` is the address the account has proven, if any. */
async function anchored(s: TestStorage, confirmed: string | null, typed: string | null) {
  const owner = `alice${randomUUID().slice(0, 8)}`;
  const node = `personal-${owner}`;
  const at = new Date().toISOString();
  await s.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: at });
  await s.createGHII({
    ghii: `${owner}@${NODE_ID}`, username: owner, nodeId: NODE_ID, ownerName: owner, displayName: owner,
    verificationLevel: 0, totpEnabled: false, createdAt: at, updatedAt: at,
    ...(confirmed ? { notificationEmail: confirmed, emailVerifiedAt: at, emailHash: createHash('sha256').update(confirmed).digest('hex') } : {}),
  } as Parameters<TestStorage['createGHII']>[0]);
  await s.createPersonalNode({
    nodeId: node, ownerName: owner, anchorNodeId: NODE_ID, publicKey: 'pk', status: 'offline', agentGaiis: [], lastSeen: at,
    mailboxQuotaBytes: QUOTA, mailboxUsedBytes: 0, visibility: 'private', createdAt: at, updatedAt: at,
  });
  await s.upsertNotificationPreferences({
    personalNodeId: node, enabled: true, channels: ['email'], notifyTypes: ['work_assignment'], cooldownMinutes: 1, quietHoursUtc: null, email: typed,
  });
  return { owner, node };
}

const item = (node: string, payload = 'x'): Omit<MailboxItemRecord, 'id' | 'createdAt' | 'expiresAt'> => ({
  personalNodeId: node, type: 'work_assignment', fromGaii: `bot#bob@${NODE_ID}`, toGaii: `bot#alice@${node}`, payload, sizeBytes: 0, retentionDays: 7,
});
const work = (node: string): MailboxItemRecord => ({ ...item(node), id: randomUUID(), createdAt: new Date().toISOString(), expiresAt: new Date().toISOString() });
const address = (who: string) => `${who}-${randomUUID().slice(0, 8)}@example.test`;

describe('the mail notice of a personal node', () => {
  let s: TestStorage;
  let notices: MailboxNotificationService;
  beforeEach(() => {
    s = storageOf('sqlite');
    notices = new MailboxNotificationService(config, s, createEmailService(config, s));
  });

  it('a typed address the account has not confirmed gets no mail, and the answer says why', async () => {
    const typed = address('carol');
    const { node } = await anchored(s, null, typed);
    const r = await notices.notify(node, work(node));
    expect(smtp.mailTo(typed)).toHaveLength(0);
    expect(r).toEqual({ sent: false, channel: undefined, reason: 'email_not_confirmed' });
  });

  it('with another address typed, the mail goes to the confirmed one', async () => {
    const mine = address('alice');
    const typed = address('carol');
    const { node } = await anchored(s, mine, typed);
    expect((await notices.notify(node, work(node))).sent).toBe(true);
    expect(smtp.mailTo(typed)).toHaveLength(0);
    expect(smtp.mailTo(mine)).toHaveLength(1);
  });

  it('a confirmed address gets its mail, with the node, the type and how to stop it (use kept)', async () => {
    const mine = address('alice');
    const { node } = await anchored(s, mine, mine);
    expect(await notices.notify(node, work(node))).toEqual({ sent: true, channel: 'email' });
    const [mail] = smtp.mailTo(mine);
    expect(mail.subject).toMatch(/pending message/);
    expect(mail.text).toContain(node);
    expect(mail.text).toContain('work_assignment');
    expect(mail.text).toContain(`PATCH /v1/personal/anchor/${node}/notifications`);
  });

  it('five items that arrive together send one mail', async () => {
    const mine = address('alice');
    const { node } = await anchored(s, mine, mine);
    const all = await Promise.all(Array.from({ length: 5 }, () => notices.notify(node, work(node))));
    expect(smtp.mailTo(mine)).toHaveLength(1);
    expect(all.filter(r => r.sent)).toHaveLength(1);
    expect(all.filter(r => r.reason === 'cooldown_active')).toHaveLength(4);
  });

  it('a reconnect does not start the mail limit again, and neither does a new service object', async () => {
    const mine = address('alice');
    const { node } = await anchored(s, mine, mine);
    await notices.notify(node, work(node));
    notices.clearCooldown(node);
    const again = await notices.notify(node, work(node));
    expect(again.reason).not.toBe('cooldown_active');
    await new MailboxNotificationService(config, s, createEmailService(config, s)).notify(node, work(node));
    expect(smtp.mailTo(mine)).toHaveLength(1);
  });

  it('a mail that did not go out holds neither limit (use kept)', async () => {
    const mine = address('alice');
    const { node } = await anchored(s, mine, mine);
    const mail = createEmailService(config, s);
    let works = false;
    const flaky = new MailboxNotificationService(config, s, { ...mail, sendNotification: (...a) => (works ? mail.sendNotification(...a) : Promise.resolve(false)) });
    expect((await flaky.notify(node, work(node))).sent).toBe(false);
    works = true;
    expect((await flaky.notify(node, work(node))).sent).toBe(true);
    expect(smtp.mailTo(mine)).toHaveLength(1);
  });

  it('a deactivated account gets no notice', async () => {
    const mine = address('alice');
    const { owner, node } = await anchored(s, mine, mine);
    await s.updateOwner(owner, { disabledAt: new Date().toISOString() });
    expect((await notices.notify(node, work(node))).reason).toBe('account_deactivated');
    expect(smtp.mailTo(mine)).toHaveLength(0);
  });
});

describe.each(names)('the mailbox quota: %s', which => {
  it('ten items sent together stay inside the quota, and the count is what is stored', async () => {
    const s = storageOf(which);
    const { node } = await anchored(s, null, null);
    const box = new MailboxService(config, s);
    const made = await Promise.all(Array.from({ length: 10 }, () => box.enqueue(node, item(node, 'x'.repeat(400)))));
    expect(made.filter(Boolean)).toHaveLength(2);
    expect(await s.getMailboxStats(node)).toEqual({ count: 2, totalBytes: 800 });
    expect((await s.getPersonalNode(node))?.mailboxUsedBytes).toBe(800);
  });

  it('a delivered item gives its room back once, and the next item fits (use kept)', async () => {
    const s = storageOf(which);
    const { node } = await anchored(s, null, null);
    const box = new MailboxService(config, s);
    const first = await box.enqueue(node, item(node, 'x'.repeat(400)));
    await box.enqueue(node, item(node, 'y'.repeat(500)));
    expect(await box.enqueue(node, item(node, 'z'.repeat(400)))).toBeNull();
    // The same item acknowledged twice at the same time.
    expect((await Promise.all([s.deleteMailboxItem(first!.id), s.deleteMailboxItem(first!.id)])).filter(Boolean)).toHaveLength(1);
    expect((await s.getPersonalNode(node))?.mailboxUsedBytes).toBe(500);
    expect(await box.enqueue(node, item(node, 'z'.repeat(400)))).not.toBeNull();
    expect((await s.listMailboxItems(node)).map(i => i.payload[0])).toEqual(['y', 'z']);
  });
});
