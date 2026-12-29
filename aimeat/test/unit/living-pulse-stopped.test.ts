/**
 * @file test/unit/living-pulse-stopped.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a living document does on the cadences after its holder's memory limits refused a write
 *   (services/living/pulse.ts, services/living/internal/pulse-store.ts):
 *   - the model is not paid again for a text that has no room, and is asked again when room is made;
 *   - the document's end date retires it also while it is stopped;
 *   - one value past the size limit (a long history, an agent's deliverable, one section) stops that value
 *     and not the rest of the document.
 *   Use kept: an account that is full still stops the pulse, and a short history keeps its 20 versions.
 *
 *   Real SQLite store; the librarian and the model are replaced, as in living-pulse-quota.test.ts.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/living-pulse-stopped.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (security review portion 92, H-2 and H-3).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';

const asked: string[] = [];
let answerOf: (section: string) => string = () => 'derived';
vi.mock('../../src/services/discovery/librarian.js', () => ({ librarianSearch: async () => ({ hits: [] }) }));
vi.mock('../../src/services/ai/completion.js', () => ({
  AiCompletionError: class AiCompletionError extends Error { code = 'X'; },
  completeForOwner: async (_s: unknown, _c: unknown, _o: unknown, req: { prompt: string }) => {
    const section = /^Section: (.*)$/m.exec(req.prompt)?.[1] ?? 'stop';
    asked.push(section);
    return { content: answerOf(section), usage: { costUsd: 0.5 }, provenance: null };
  },
}));
const { pulseInstanceServer } = await import('../../src/services/living/pulse.js');

const NODE = 'test-node';
const BOB = `bob@${NODE}`;
const loc = { orgId: 'org1', wsId: 'ws1', docId: 'doc1' };
const root = `organism.${loc.orgId}.w.${loc.wsId}`;
const CONFIG_KEY = `${root}.living.doc1.latest`;
const slotKey = (slot: string) => `${root}.living-slot.doc1__${slot}.latest`;
const histKey = (slot: string) => `${root}.living-hist.doc1__${slot}.latest`;
const now = () => new Date().toISOString();
const rec = (key: string, value: unknown, ownerGaii = BOB): MemoryRecord => ({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
const limits = (over: Partial<AimeatConfig> = {}) => ({ classificationMode: 'off', nodeId: NODE, memoryMaxKeysPerAgent: 1000, memoryMaxValueSizeKb: 1024, memoryQuotaMb: 100, ...over }) as AimeatConfig;

type Cfg = Record<string, unknown>;
let storage: SqliteStorage;
beforeEach(() => { storage = new SqliteStorage(':memory:'); asked.length = 0; answerOf = () => 'derived'; });
afterEach(() => { storage.close(); vi.useRealTimers(); });

/** A document of `slots` with one own source each. */
async function document(slots: string[], charter: Cfg = {}, extra: Cfg[] = []): Promise<void> {
  const template = [...slots.map(slot => ({ slot, section: slot })), ...extra];
  await storage.setMemory(rec(CONFIG_KEY, { type: 'living-config', title: 'Doc', charter: { scope: 'x', ...charter }, template, status: {} }));
  for (const slot of slots) await storage.setMemory(rec(`${root}.living-src.doc1__s-${slot}.latest`, { id: `s-${slot}`, slot, text: 'a note', active: true }));
}
const stored = async () => (await storage.getMemory(BOB, CONFIG_KEY))!.value as Cfg & { status: Cfg };
const pulse = async (config: AimeatConfig) => pulseInstanceServer(storage, config, BOB, loc, await stored());
const markdown = async (slot: string) => ((await storage.getMemory(BOB, slotKey(slot)))?.value as { markdown?: string } | undefined)?.markdown;
const events = async () => (await storage.listMemory(BOB, { prefix: `${root}.living-ledger.doc1__` })).map(l => (l.value as { event: string }).event);
/** Limits that leave `bytes` of room beside what is held now. */
const roomOf = async (bytes: number) => limits({ memoryQuotaMb: ((await storage.getMemoryTotals(BOB)).bytes + bytes) / (1024 * 1024) });

describe('a document stopped by its holder\'s limits', () => {
  it('does not pay the model again for a text that has no room, and goes on when room is made', async () => {
    await document(['s1']);
    await storage.setMemory(rec('attic', 'x'.repeat(20_000)));
    answerOf = () => 'x'.repeat(2_048);
    const full = await roomOf(1_800);
    await pulse(full);
    expect(asked).toEqual(['s1']);
    expect((await stored()).status).toMatchObject({ cost: 0.5, quota_exceeded: { code: 'QUOTA_EXCEEDED' } });
    await pulse(full);
    await pulse(full);
    expect(asked).toEqual(['s1']);
    expect((await stored()).status).toMatchObject({ cost: 0.5, quota_exceeded: { code: 'QUOTA_EXCEEDED' } });

    await storage.deleteMemory(BOB, 'attic');
    await pulse(full);
    expect(asked).toEqual(['s1', 's1']);
    expect(await markdown('s1')).toHaveLength(2_048);
    expect((await stored()).status.quota_exceeded).toBeUndefined();
    expect((await stored()).status.pulses).toBe(1);
  });

  it('asks the model again when the section that had no room is taken out of the document', async () => {
    await document(['s1', 's2']);
    answerOf = section => (section === 's2' ? 'x'.repeat(9_000) : 'short');
    const full = await roomOf(3_000);
    await pulse(full);
    expect(asked).toEqual(['s1', 's2']);
    const cfg = await stored();
    await storage.setMemory({ ...rec(CONFIG_KEY, { ...cfg, template: [{ slot: 's1', section: 's1' }] }), version: 9 });
    await pulse(full);
    expect(asked).toEqual(['s1', 's2', 's1']);
    expect((await stored()).status.quota_exceeded).toBeUndefined();
  });

  it('retires on its end date', async () => {
    await document(['s1'], { stop: [{ until: new Date(Date.now() - 1_000).toISOString() }] });
    const out = await pulse(limits({ memoryMaxKeysPerAgent: 1 }));
    expect(asked).toEqual([]);
    expect(out.retired).toBe(true);
    expect((await stored()).status).toMatchObject({ health: 'retired', retired_reason: expect.stringContaining('end date') });
    expect((await stored()).status.pulses).toBeUndefined();
  });

  it('is not retired before its end date', async () => {
    await document(['s1'], { stop: [{ until: new Date(Date.now() + 86_400_000).toISOString() }, { max_pulses: 1 }] });
    expect((await pulse(limits({ memoryMaxKeysPerAgent: 1 }))).retired).toBe(false);
    expect((await stored()).status.health).toBeUndefined();
  });
});

describe('one value past the size limit', () => {
  const versions = (n: number, size: number) => Array.from({ length: n }, (_, i) => ({ markdown: `${i}-`.padEnd(size, 'x'), producedAt: now() }));

  it('shortens a history that no longer fits, and writes every section', async () => {
    await document(['s1', 's2']);
    await storage.setMemory(rec(histKey('s1'), { slot: 's1', versions: versions(19, 55_000) }));
    answerOf = section => section.padEnd(60_000, 'y');
    const out = await pulse(limits());
    expect(out.derived).toBe(2);
    expect(await markdown('s1')).toHaveLength(60_000);
    expect(await markdown('s2')).toHaveLength(60_000);
    const hist = (await storage.getMemory(BOB, histKey('s1')))!.value as { versions: Array<{ markdown: string }> };
    expect(hist.versions[0]!.markdown.startsWith('s1')).toBe(true);
    expect(hist.versions.length).toBeGreaterThan(10);
    expect(hist.versions.length).toBeLessThan(20);
    expect((await stored()).status).toMatchObject({ pulses: 1, health: 'green' });
  });

  it('use kept: a history that fits keeps its newest 20 versions', async () => {
    await document(['s1']);
    await storage.setMemory(rec(histKey('s1'), { slot: 's1', versions: versions(20, 10) }));
    await pulse(limits());
    const hist = (await storage.getMemory(BOB, histKey('s1')))!.value as { versions: Array<{ markdown: string }> };
    expect(hist.versions).toHaveLength(20);
    expect(hist.versions[0]!.markdown).toBe('derived');
  });

  it('fails the section whose text is too large and writes the others, without paying for it on every cadence', async () => {
    await document(['s1', 's2']);
    answerOf = section => (section === 's1' ? 'x'.repeat(3_000) : 'short');
    const small = limits({ memoryMaxValueSizeKb: 2 });
    await pulse(small);
    expect(await markdown('s1')).toBeUndefined();
    expect(await markdown('s2')).toBe('short');
    expect(await events()).toEqual(expect.arrayContaining(['derive-failed', 'slot-derived', 'pulse']));
    expect((await stored()).status).toMatchObject({ pulses: 1, quota_exceeded: { code: 'QUOTA_EXCEEDED' } });
    await pulse(small);
    expect(asked).toEqual(['s1', 's2', 's2']);
    // Nobody can make room for one value, so the model may write a shorter one a day later.
    vi.useFakeTimers({ toFake: ['Date'], now: Date.now() + 25 * 3_600_000 });
    answerOf = () => 'short';
    await pulse(small);
    expect(await markdown('s1')).toBe('short');
    expect((await stored()).status.quota_exceeded).toBeUndefined();
  });

  it('leaves an agent\'s deliverable that is too large for later, and writes the other sections', async () => {
    const agent = `claude#bob@${NODE}`;
    await storage.createAgent({ gaii: agent, owner: 'bob', name: 'claude', scopes: [], status: 'active', createdAt: now(), updatedAt: now() } as never).catch(() => undefined);
    await document(['s2'], {}, [{ slot: 's1', section: 's1', agent: 'claude/offer' }]);
    const cfg = await stored();
    await storage.setMemory({ ...rec(CONFIG_KEY, { ...cfg, template: [...(cfg.template as Cfg[])].reverse() }), version: 2 });
    const text = 'x'.repeat(2_030);
    await storage.setMemory(rec('out', text, agent));
    await storage.createAgentTask({ id: 'task-1', ownerGaii: BOB, agentGaii: agent, title: 't', description: 't', scope: [], rules: [],
      verification: { userExpects: '', technicalChecks: [] }, resources: {}, todos: [], status: 'done', deliverableKey: 'out', createdAt: now(), updatedAt: now() } as never);
    const stateKey = `${root}.living-task.doc1__s1.latest`;
    await storage.setMemory(rec(stateKey, { taskId: 'task-1' }));
    await pulse(limits({ memoryMaxValueSizeKb: 2 }));
    expect(await markdown('s2')).toBe('derived');
    // The deliverable is not lost: a later pulse folds it when the limit allows.
    expect((await storage.getMemory(BOB, stateKey))!.value).toMatchObject({ taskId: 'task-1' });
    await pulse(limits());
    expect(await markdown('s1')).toBe('derived');
  });
});
