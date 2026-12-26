/**
 * @file test/unit/notify-length-cap.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long a stored notification may be, on a real storage. aimeat_notify refuses a
 *   title past 200 characters and a body past 10 000 at its schema, and an extension's ctx.notify
 *   reached the shared notify() with any length: a script could store notification records of tens of
 *   megabytes in the caller's namespace, outside the memory quota (coherence review C5). notify() now
 *   cuts the title and the body to the tool's bounds before it stores or pushes.
 *
 *   FAIL FIRST, 2026-12-17: "an extension's long notification is cut" was red on the old code (the
 *   stored body was 50 000 characters). The short notification was green before and after.
 * @usage cd aimeat && pnpm exec vitest run test/unit/notify-length-cap.test.ts
 * @version-history
 *   2026-12-17 — Initial (security review portion 26, coherence review C5).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createStorage } from '../../src/storage/storage-factory.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { buildExtensionNotify } from '../../src/services/extension/internal/ctx.js';

const OWNER = 'alice@node-1';
let s: Storage & { close(): void | Promise<void> };
const config = { nodeId: 'node-1', baseUrl: 'https://node.example' } as AimeatConfig;

beforeAll(async () => {
  s = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' }) as typeof s;
});
afterAll(async () => { await s.close(); });

async function bell(): Promise<Array<{ title: string; body: string }>> {
  const rows = await s.listMemory(OWNER);
  return rows.filter(r => r.key.startsWith('notif.')).map(r => r.value as { title: string; body: string });
}

describe('notify() stores what aimeat_notify would take', () => {
  it("an extension's long notification is cut to 200 and 10 000 characters", async () => {
    const send = buildExtensionNotify({ storage: s, config, extName: 'news', recipientOwner: 'alice' });
    expect(await send('b'.repeat(50_000), { title: 't'.repeat(1_000) })).toBe(true);
    const stored = (await bell()).find(n => n.title.startsWith('ttt'));
    expect(stored?.title.length).toBe(200);
    expect(stored?.body.length).toBe(10_000);
  });

  it('USE KEPT: a notification within the bounds is stored as it was sent', async () => {
    const send = buildExtensionNotify({ storage: s, config, extName: 'news', recipientOwner: 'alice' });
    expect(await send('Your report is ready.', { title: 'Weekly report' })).toBe(true);
    expect((await bell()).find(n => n.title === 'Weekly report')?.body).toBe('Your report is ready.');
  });
});
