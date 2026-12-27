/**
 * @file test/unit/mailbox-mail-window.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The mail notice of a personal node after a mail that did not go out: two mails that did
 *   go out are still email.rate_limit_min apart.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mailbox-mail-window.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { randomUUID, createHash } from 'node:crypto';
import { twoProviders } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { EmailService } from '../../src/services/email.js';
import type { MailboxItemRecord } from '../../src/storage/interface.js';
import { MailboxNotificationService } from '../../src/services/personal-node/mailbox-notification.js';

const { storageOf } = twoProviders(['sqlite']);
const NODE_ID = 'aimeat-prover-unit';
afterEach(() => { vi.restoreAllMocks(); });

describe('the pace of the mail notice', () => {
  it.each([['no failure before', false], ['a failed mail before', true]])('two notices are 30 minutes apart: %s', async (_name, failFirst) => {
    const s = storageOf('sqlite');
    const owner = `alice${randomUUID().slice(0, 8)}`;
    const node = `personal-${owner}`;
    const mine = `${owner}@example.test`;
    const at = new Date().toISOString();
    await s.createOwner({ name: owner, displayName: owner, publicKey: 'pk', roles: ['owner'], createdAt: at });
    await s.createGHII({
      ghii: `${owner}@${NODE_ID}`, username: owner, nodeId: NODE_ID, ownerName: owner, displayName: owner, verificationLevel: 0, totpEnabled: false,
      createdAt: at, updatedAt: at, notificationEmail: mine, emailVerifiedAt: at, emailHash: createHash('sha256').update(mine).digest('hex'),
    } as Parameters<typeof s.createGHII>[0]);
    await s.createPersonalNode({
      nodeId: node, ownerName: owner, anchorNodeId: NODE_ID, publicKey: 'pk', status: 'offline', agentGaiis: [], lastSeen: at,
      mailboxQuotaBytes: 1000, mailboxUsedBytes: 0, visibility: 'private', createdAt: at, updatedAt: at,
    });
    // The defaults of the node: five minutes between notices, thirty between mails.
    await s.upsertNotificationPreferences({ personalNodeId: node, enabled: true, channels: ['email'], notifyTypes: ['work_assignment'], cooldownMinutes: 5, quietHoursUtc: null, email: mine });
    const config = { ...loadConfig().config, nodeId: NODE_ID, pushEnabled: false, emailRateLimitMin: 30 } as AimeatConfig;
    const item = { id: randomUUID(), personalNodeId: node, type: 'work_assignment', fromGaii: `bot#bob@${NODE_ID}`, toGaii: `bot#alice@${node}`, payload: 'x', sizeBytes: 1, retentionDays: 7, createdAt: at, expiresAt: at } as MailboxItemRecord;

    let works = true;
    const start = Date.now();
    let minute = 0;
    const mailedAt: number[] = [];
    const clock = vi.spyOn(Date, 'now');
    const mail = { enabled: true, sendNotification: async () => { if (works) mailedAt.push(minute); return works; } } as unknown as EmailService;
    const notices = new MailboxNotificationService(config, s, mail);
    const notifyAt = async (m: number) => { minute = m; clock.mockReturnValue(start + m * 60_000); await notices.notify(node, item); };

    if (failFirst) { works = false; await notifyAt(0); works = true; }
    await notifyAt(25);
    await notifyAt(31);
    await notifyAt(56);
    expect(mailedAt).toEqual([25, 56]);
  });
});
