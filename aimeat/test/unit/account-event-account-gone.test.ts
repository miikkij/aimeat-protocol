/**
 * @file test/unit/account-event-account-gone.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A row of a person's feed is often written after the answer of the act it tells about, so
 *   the account can be erased before it lands. It is not written then, before or in the write itself, and
 *   nothing stays under the name. A standing account gets its row, as before. On SQLite and, when
 *   DATABASE_URL is set, on PostgreSQL.
 * @usage cd aimeat && pnpm exec vitest run test/unit/account-event-account-gone.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial, with the fix.
 */
import { describe, it, expect, beforeEach, onTestFinished } from 'vitest';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders, people, holdFirst, NODE, type TestStorage } from './erasure-test-kit.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { recordAccountEvent } from '../../src/services/account/events.js';

requirePostgresWhenAsked('account-event-account-gone');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', encryptionKey: 'ab'.repeat(32) } as unknown as AimeatConfig;
beforeEach(() => { setThisNodeId(NODE); });
const subjects = async (s: TestStorage, ownerGhii: string): Promise<string[]> =>
  (await s.listAccountEvents({ ownerGhii, limit: 50 })).map(e => e.subject ?? '');

describe.each(names)('a row of the feed: %s', which => {
  it('is not written for an account that is erased already', async () => {
    const s = storageOf(which); const p = await people(s);
    await eraseOwner(s, NODE, p.alice, config);
    await recordAccountEvent(s, { ownerGhii: p.aliceGhii, kind: 'app_published', subject: 'late' }, config);
    expect(await subjects(s, p.aliceGhii)).toEqual([]);
  }, 60_000);

  it('is not written when the account is erased between its read and its write', async () => {
    const s = storageOf(which); const p = await people(s);
    const held = holdFirst(s, 'withAccounts', 'before');
    onTestFinished(() => { held.release(); held.restore(); });
    const work = recordAccountEvent(s, { ownerGhii: p.aliceGhii, kind: 'app_published', subject: 'late' }, config);
    expect(await Promise.race([held.began.then(() => 'waiting'), work])).toBe('waiting');
    await eraseOwner(s, NODE, p.alice, config);
    held.release();
    await work;
    expect(await subjects(s, p.aliceGhii)).toEqual([]);
  }, 60_000);

  it('use kept: a standing account gets its row', async () => {
    const s = storageOf(which); const p = await people(s);
    await recordAccountEvent(s, { ownerGhii: p.bobGhii, kind: 'app_published', subject: 'now' }, config);
    expect(await subjects(s, p.bobGhii)).toContain('now');
  }, 60_000);
});
