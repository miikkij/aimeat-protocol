/**
 * @file test/unit/usage-archive-prune-day.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description POST /v1/admin/usage/archive/prune deletes archived usage rows before a day, and the day has
 *   to exist. The timestamps are compared as text, so a day such as 2026-13-01 covered all of 2026. Real
 *   rows are archived here and read back after every call.
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { adminUsageRouter } from '../../src/routes/admin/usage.js';
import { startAdminNode, type AdminNode } from './admin-node-harness.js';

const PRUNE = '/v1/admin/usage/archive/prune';
let node: AdminNode;

interface Db { prepare(sql: string): { get(...args: unknown[]): unknown } }
const archived = (): number =>
  ((node.storage as unknown as { db: Db }).db.prepare('SELECT COUNT(*) AS n FROM usage_calls_archive').get() as { n: number }).n;

beforeAll(async () => {
  node = await startAdminNode('prune-day', (config, storage) => [adminUsageRouter(config, storage)]);
  const row = (id: string, ts: string) => ({
    id, ts, ownerGhii: `alice@${node.nodeId}`, actorGaii: `alice@${node.nodeId}`, actorKind: 'owner' as const, surface: 'mcp' as const,
    coordinate: 'x', appId: '', counterpartyGhii: '', outcome: 'ok' as const, reason: '', durationMs: 1, answerChars: 0, chargedUnits: 0,
    unit: '' as const, currency: '', entitlementId: '', runId: '', meta: {},
  });
  await node.storage.appendUsageCall([
    row('old', '2025-06-01T10:00:00.000Z'), row('spring', '2026-02-10T10:00:00.000Z'), row('autumn', '2026-11-20T10:00:00.000Z'),
  ]);
  await node.storage.archiveUsageRows({ before: '2026-12-01T00:00:00.000Z', pruneHourBefore: '2025-01-01', batch: 100 });
}, 60_000);

afterAll(async () => { await node.stop(); });

describe('the archive prune takes a day that exists', () => {
  it('starts from three archived rows', () => { expect(archived()).toBe(3); });

  it.each(['2026-13-01', '2026-02-30', '2026-00-10', '2026-12-99', '', '01.01.2026', 20260101, null])(
    'refuses %j and deletes nothing', async (before) => {
      const answer = await node.call('POST', PRUNE, node.opToken, { before, confirm: true });
      expect(answer.status, answer.text).toBe(400);
      expect(answer.body.error?.code).toBe('INVALID_INPUT');
      expect(archived()).toBe(3);
    });

  it('asks for the confirmation of a real day as before', async () => {
    const answer = await node.call('POST', PRUNE, node.opToken, { before: '2026-01-01' });
    expect(answer.status).toBe(400);
    expect(answer.body.error?.code).toBe('CONFIRMATION_REQUIRED');
    expect(archived()).toBe(3);
  });

  it('deletes the rows before a real day and no later row', async () => {
    const answer = await node.call('POST', PRUNE, node.opToken, { before: '2026-01-01', confirm: true });
    expect(answer.status, answer.text).toBe(200);
    expect(answer.body.data).toMatchObject({ before: '2026-01-01', deleted: { usageCalls: 1 } });
    expect(archived()).toBe(2);
  });
});
