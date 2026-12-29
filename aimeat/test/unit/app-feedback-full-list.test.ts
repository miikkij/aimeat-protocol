/**
 * @file test/unit/app-feedback-full-list.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How many feedback items one app holds (services/app/feedback.ts APP_FEEDBACK_MAX): when all
 *   of them are open, a new one is refused with 409 FEEDBACK_FULL and nothing is stored, and no open item is
 *   dropped to make room. A closed item leaves for a new one, and the author handles a full list.
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-feedback-full-list.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, K-4).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AppRecord, GHIIRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { APP_FEEDBACK_MAX, changeAppFeedback, readAppFeedback, type AppFeedbackItem } from '../../src/services/app/feedback.js';
import { sendFeedbackFor, updateFeedbackFor } from '../../src/services/app/feedback-ops.js';

const NODE = 'node-test';
const APP = 'alice/club.html';
const REF = { owner: 'alice', filename: 'club.html' };

async function setUp(closed = 0) {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'http://localhost:1' } as AimeatConfig;
  const now = new Date().toISOString();
  for (const name of ['alice', 'bob']) {
    await storage.createOwner({ name, publicKey: `pk-${name}`, roles: ['owner'], createdAt: now, updatedAt: now } as never);
    await storage.createGHII({
      username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name,
      verificationLevel: 0, ownerName: name, createdAt: now, updatedAt: now, totpEnabled: false,
    } as GHIIRecord);
  }
  await storage.createApp({
    ownerGaii: `alice@${NODE}`, ownerName: 'alice', filename: 'club.html', versionNumber: 1,
    manifest: {
      name: 'Club', description: 'a club', version: '1.0.0', category: 'tool', tags: [],
      authorDisplay: 'alice', usesCortex: [], marks: { feedback: 'on' },
    } as AppRecord['manifest'],
    mimeType: 'text/html', size: 6, data: Buffer.from('<html>'), createdAt: now,
  } as AppRecord);
  // Fifty accounts with ten items each: no account passes its own limit.
  await changeAppFeedback(storage, APP, rec => {
    rec.items = Array.from({ length: APP_FEEDBACK_MAX }, (_, i): AppFeedbackItem => ({
      id: `fb-${i}`, kind: 'bug', text: `Item ${i}`, by: `member${i % 50}@${NODE}`, at: now,
      status: i < closed ? 'declined' : 'new', statusAt: now,
    }));
  });
  const auth = (name: string) => ({ sub: name, owner: name, roles: ['owner'], scopes: [] });
  return { storage, config, bob: auth('bob'), alice: auth('alice'), items: async () => (await readAppFeedback(storage, APP))!.items };
}

describe('an app whose feedback list is full', () => {
  it('refuses a new item when every item is open, and stores nothing', async () => {
    const t = await setUp();
    const out = await sendFeedbackFor(t.storage, t.config, t.bob, REF, { text: 'The menu does not open.' });
    expect(out).toMatchObject({ ok: false, status: 409, code: 'FEEDBACK_FULL' });
    const items = await t.items();
    expect(items).toHaveLength(APP_FEEDBACK_MAX);
    expect(items.some(i => i.by === `bob@${NODE}`)).toBe(false);
  });

  it('refuses the second of two sent at the same moment for one place', async () => {
    const t = await setUp();
    await changeAppFeedback(t.storage, APP, rec => { rec.items.pop(); });
    const out = await Promise.all([1, 2].map(n => sendFeedbackFor(t.storage, t.config, t.bob, REF, { text: `Report ${n}` })));
    expect(out.map(o => (o as { ok: boolean }).ok).sort()).toEqual([false, true]);
    expect(await t.items()).toHaveLength(APP_FEEDBACK_MAX);
  });

  it('USE KEPT: a closed item leaves for a new one', async () => {
    const t = await setUp(1);
    const out = await sendFeedbackFor(t.storage, t.config, t.bob, REF, { text: 'The menu does not open.' });
    expect(out).toMatchObject({ ok: true, status: 201 });
    const items = await t.items();
    expect(items).toHaveLength(APP_FEEDBACK_MAX);
    expect(items[0]).toMatchObject({ by: `bob@${NODE}`, status: 'new' });
    expect(items.some(i => i.id === 'fb-0')).toBe(false);
  });

  it('USE KEPT: the author closes an item of a full list, and the next one is taken', async () => {
    const t = await setUp();
    expect(await updateFeedbackFor(t.storage, t.config, t.alice, REF, 'fb-7', { status: 'read' })).toMatchObject({ ok: true });
    expect(await updateFeedbackFor(t.storage, t.config, t.alice, REF, 'fb-7', { status: 'declined' })).toMatchObject({ ok: true });
    expect(await t.items()).toHaveLength(APP_FEEDBACK_MAX);
    expect(await sendFeedbackFor(t.storage, t.config, t.bob, REF, { text: 'The menu does not open.' })).toMatchObject({ ok: true, status: 201 });
  });
});
