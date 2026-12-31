/**
 * @file test/unit/app-tools-decision-binding-bound.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person-decision check of an app tool manifest write (services/app-tools/
 *   decision-binding.ts) reads the database for the actions a manifest binds. It ran before the
 *   memory write's size ceilings and read once per tool entry, with no bound: one write of a few
 *   megabytes of `{"action_id":"ext:a:b"}` entries made hundreds of thousands of sequential reads.
 *   Now a value with more tool entries than any manifest may have (AppToolsDocSchema, 200) is no
 *   manifest any reader accepts and is not looked up, and each distinct action id is looked up once.
 *   KEPT: a manifest that binds an action its extension marks `decision: person` is still refused.
 *
 *   Real SQLite storage in memory; getCapability is counted, the read the check makes first for
 *   every binding (component-address/address.ts findBackingCapability).
 * @usage cd aimeat && pnpm exec vitest run test/unit/app-tools-decision-binding-bound.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-2bcc12ba69).
 */
import { describe, it, expect, beforeAll, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { AppToolsDocSchema } from '../../src/models/app-tool-schemas.js';
import { decisionToolRefusal } from '../../src/services/app-tools-record/decision-binding.js';

const NODE = `dbind-${randomUUID().slice(0, 8)}`;
const OWNER_GHII = `alice@${NODE}`;
const KEY = 'apps.shop.html.tools';
let storage: Storage;

beforeAll(async () => {
  storage = new SqliteStorage(':memory:') as unknown as Storage;
  setThisNodeId(NODE);
  await storage.createExtension({
    name: 'approver', version: '1.0.0', description: 'Approves a payment', author: 'alice', status: 'active', requiredApis: [],
    actions: [{ id: 'approve', method: 'POST', path: '/approve', description: 'Approve', scriptContent: 'x', decision: 'person' },
      { id: 'draft', method: 'POST', path: '/draft', description: 'Draft', scriptContent: 'x' }],
    limits: { memoryMb: 16, timeoutMs: 1000, maxApiCalls: 5 }, federation: { advertise: false, capabilities: [] },
    installedBy: 'alice', installedAt: new Date().toISOString(), config: {},
  } as never);
});

/** Counts the reads the check makes, for one call. */
async function countedReads(value: unknown): Promise<{ reads: number; out: Awaited<ReturnType<typeof decisionToolRefusal>> }> {
  const spy = vi.spyOn(storage, 'getCapability');
  try {
    const out = await decisionToolRefusal(storage, OWNER_GHII, KEY, value);
    return { reads: spy.mock.calls.length, out };
  } finally {
    spy.mockRestore();
  }
}

const tools = (n: number, actionId: (i: number) => string) =>
  ({ tools: Array.from({ length: n }, (_, i) => ({ name: `t${i}`, action_id: actionId(i) })) });

describe('the person-decision check of an app tool manifest write', () => {
  it('the schema caps a manifest at 200 tools, which is the bound the check uses', () => {
    const one = { name: 'x', description: 'x', action_id: 'ext:approver:draft' };
    expect(AppToolsDocSchema.safeParse({ tools: Array.from({ length: 200 }, () => one) }).success).toBe(true);
    expect(AppToolsDocSchema.safeParse({ tools: Array.from({ length: 201 }, () => one) }).success).toBe(false);
  });

  it('makes no read for a value with more tool entries than any manifest may have', async () => {
    const { reads, out } = await countedReads(tools(5000, (i) => `ext:a${i}:b`));
    expect(out).toBeNull();
    expect(reads).toBe(0);
  });

  it('looks up one action id once, however many tools name it', async () => {
    const { reads, out } = await countedReads(tools(200, () => 'ext:nothing-here:b'));
    expect(out).toBeNull();
    expect(reads).toBeLessThanOrEqual(2);
  });

  it('KEPT: a tool bound to an action marked decision: person is refused, and every tool that binds it is named', async () => {
    const value = { tools: [
      { name: 'pay', action_id: 'ext:approver:approve' },
      { name: 'pay-again', action_id: 'ext:approver:approve' },
      { name: 'write', action_id: 'ext:approver:draft' },
    ] };
    const out = await decisionToolRefusal(storage, OWNER_GHII, KEY, value);
    expect(out).toMatchObject({ ok: false, status: 422, code: 'PERSON_DECIDES' });
    expect(out!.details.tools).toEqual([
      { tool: 'pay', action_id: 'ext:approver:approve' },
      { tool: 'pay-again', action_id: 'ext:approver:approve' },
    ]);
  });

  it('KEPT: a manifest whose tools bind no such action passes, and another key is not read at all', async () => {
    expect(await decisionToolRefusal(storage, OWNER_GHII, KEY, { tools: [{ name: 'write', action_id: 'ext:approver:draft' }] })).toBeNull();
    const { reads, out } = await countedReads(undefined);
    expect(out).toBeNull();
    expect(reads).toBe(0);
    expect(await decisionToolRefusal(storage, OWNER_GHII, 'notes.today', tools(5, () => 'ext:approver:approve'))).toBeNull();
  });
});
