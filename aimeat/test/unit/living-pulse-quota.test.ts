/**
 * @file test/unit/living-pulse-quota.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unattended living-document pulse writes its sources, sections and ledger into the
 *   holder's memory. It wrote them past the holder's memory limits, which every other write answers to
 *   (security review U5, decision 17, the living part). Now a pulse asks the limits before it writes: a
 *   pulse that does not fit stops with QUOTA_EXCEEDED on its status and one ledger line, and writes nothing
 *   else; the model is not asked when the pulse cannot store what it would make.
 *
 *   Real SQLite store; the librarian and the model are replaced, as in test/unit/living-pulse-reach.test.ts.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/living-pulse-quota.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review U5, decision 17).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

const prompts: string[] = [];
let answer = 'derived';
vi.mock('../../src/services/discovery/librarian.js', () => ({ librarianSearch: async () => ({ hits: [] }) }));
vi.mock('../../src/services/ai/completion.js', () => ({
  AiCompletionError: class AiCompletionError extends Error { code = 'X'; },
  completeForOwner: async (_s: unknown, _c: unknown, _o: unknown, req: { prompt: string }) => {
    prompts.push(req.prompt);
    return { content: answer, usage: { costUsd: 0 }, provenance: null };
  },
}));
const { pulseInstanceServer } = await import('../../src/services/living/pulse.js');

const NODE = 'test-node';
const BOB = `bob@${NODE}`;
const loc = { orgId: 'org1', wsId: 'ws1', docId: 'doc1' };
const root = `organism.${loc.orgId}.w.${loc.wsId}`;
const CONFIG_KEY = `${root}.living.${loc.docId}.latest`;
const SLOT_KEY = `${root}.living-slot.doc1__s1.latest`;
const limits = (over: Partial<AimeatConfig> = {}) => ({ classificationMode: 'off', nodeId: NODE, memoryMaxKeysPerAgent: 1000, memoryMaxValueSizeKb: 1024, memoryQuotaMb: 100, ...over }) as AimeatConfig;
const now = () => new Date().toISOString();
const rec = (key: string, value: unknown): MemoryRecord => ({ key, ownerGaii: BOB, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
const cfg = () => ({ type: 'living-config', title: 'Doc', charter: { scope: 'x' }, template: [{ slot: 's1', section: 'Summary' }], status: {} });

let storage: SqliteStorage;
beforeEach(async () => {
  storage = new SqliteStorage(':memory:'); prompts.length = 0; answer = 'derived';
  await storage.setMemory(rec(CONFIG_KEY, cfg()));
  await storage.setMemory(rec(`${root}.living-src.doc1__s-bob.latest`, { id: 's-bob', slot: 's1', text: 'bob own note', active: true }));
});
afterEach(() => { storage.close(); vi.restoreAllMocks(); });

const keys = async () => (await storage.listMemoryMeta(BOB)).map(m => m.key).sort();
const ledger = async () => (await storage.listMemory(BOB, { prefix: `${root}.living-ledger.doc1__` })).map(l => l.value as Record<string, unknown>);
const status = async () => ((await storage.getMemory(BOB, CONFIG_KEY))!.value as { status: Record<string, unknown> }).status;

describe('a pulse past the holder\'s memory limits', () => {
  it('at the key limit, it stops before the model with QUOTA_EXCEEDED on its status and one ledger line', async () => {
    const before = await keys();
    await pulseInstanceServer(storage, limits({ memoryMaxKeysPerAgent: before.length }), BOB, loc, cfg());
    expect(prompts).toEqual([]);
    expect(await storage.getMemory(BOB, SLOT_KEY)).toBeNull();
    const lines = await ledger();
    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({ event: 'quota-exceeded', code: 'QUOTA_EXCEEDED' });
    // Nothing but the one ledger line is a new key.
    expect((await keys()).filter(k => !before.includes(k))).toHaveLength(1);
    expect(await status()).toMatchObject({ quota_exceeded: { code: 'QUOTA_EXCEEDED' } });
    expect((await status()).pulses).toBeUndefined();
  });

  it('a section past the value limit is not written, and the pulse stops on it', async () => {
    answer = 'x'.repeat(2048);
    await pulseInstanceServer(storage, limits({ memoryMaxValueSizeKb: 1 }), BOB, loc, cfg());
    expect(await storage.getMemory(BOB, SLOT_KEY)).toBeNull();
    const events = (await ledger()).map(l => l.event);
    expect(events).toEqual(['quota-exceeded']);
    expect(await status()).toMatchObject({ quota_exceeded: { code: 'QUOTA_EXCEEDED' } });
  });

  it('use kept: with room the pulse derives, and a pulse that fits clears the stop', async () => {
    await pulseInstanceServer(storage, limits({ memoryMaxKeysPerAgent: (await keys()).length }), BOB, loc, cfg());
    await pulseInstanceServer(storage, limits(), BOB, loc, cfg());
    expect((await storage.getMemory(BOB, SLOT_KEY))?.value).toMatchObject({ markdown: 'derived' });
    const after = await status();
    expect(after).toMatchObject({ pulses: 1, health: 'green' });
    expect(after.quota_exceeded).toBeUndefined();
  });
});
