/**
 * @file test/unit/living-pulse-reach.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unattended living-document pulse reads and writes only what its document's holder owns
 *   (security review portion 71):
 *   - F-33a4da11f8: the sources of a section are the holder's own copies, never another member's at the
 *     same workspace key;
 *   - F-8d2bc38bf3: an agent section folds a task only of the holder's own account;
 *   - F-3d0a615899: the status written back keeps a pause (or an edit) made while the pulse ran;
 *   - F-8096ca17b6: a writer's AI spend is decided on the permissions the agent holds now;
 *   - F-17b46664c9: the ledger of a document keeps the newest LEDGER_KEEP lines;
 *   - F-5c5e9d84f6: the due-scan reads past the first 10,000 organism keys.
 *
 *   Real SQLite store; the librarian and the model are replaced.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/living-pulse-reach.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { AgentRecord, AgentTaskRecord, MemoryRecord } from '../../src/storage/interface.js';

const prompts: string[] = [];
let duringModel: (() => Promise<void>) | null = null;
vi.mock('../../src/services/discovery/librarian.js', () => ({ librarianSearch: async () => ({ hits: [] }) }));
vi.mock('../../src/services/ai/completion.js', () => ({
  AiCompletionError: class AiCompletionError extends Error { code = 'X'; },
  completeForOwner: async (_s: unknown, _c: unknown, _o: unknown, req: { prompt: string }) => {
    prompts.push(req.prompt);
    if (duringModel) await duringModel();
    return { content: 'derived', usage: { costUsd: 0 }, provenance: null };
  },
}));
const { pulseInstanceServer, scanAllDue, LEDGER_KEEP } = await import('../../src/services/living/pulse.js');
const { spenderMayUseAi } = await import('../../src/services/living/pulse-spend.js');

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const loc = { orgId: 'org1', wsId: 'ws1', docId: 'doc1' };
const root = `organism.${loc.orgId}.w.${loc.wsId}`;
const CONFIG_KEY = `${root}.living.${loc.docId}.latest`;
const config = { classificationMode: 'off', nodeId: NODE } as AimeatConfig;
const now = () => new Date().toISOString();
const rec = (ownerGaii: string, key: string, value: unknown): MemoryRecord => ({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() });
const cfg = (template: unknown[] = [{ slot: 's1', section: 'Summary' }]) => ({ type: 'living-config', title: 'Doc', charter: { scope: 'x' }, template, status: {} });

let storage: SqliteStorage;
beforeEach(() => { storage = new SqliteStorage(':memory:'); prompts.length = 0; duringModel = null; });
afterEach(() => { storage.close(); vi.restoreAllMocks(); });

describe('a section\'s sources are the holder\'s own (F-33a4da11f8)', () => {
  it('another member\'s copy at the same workspace key is not read into the holder\'s document', async () => {
    await storage.setMemory(rec(ALICE, `${root}.living-src.doc1__s-alice.latest`, { id: 's-alice', slot: 's1', text: 'alice private note', active: true }));
    await pulseInstanceServer(storage, config, BOB, loc, cfg());
    expect(prompts.join('\n')).not.toContain('alice private note');
    expect(await storage.getMemory(BOB, `${root}.living-slot.doc1__s1.latest`)).toBeNull();
  });

  it('use kept: the holder\'s own copy is derived from', async () => {
    await storage.setMemory(rec(BOB, `${root}.living-src.doc1__s-bob.latest`, { id: 's-bob', slot: 's1', text: 'bob own note', active: true }));
    await pulseInstanceServer(storage, config, BOB, loc, cfg());
    expect(prompts.join('\n')).toContain('bob own note');
    expect((await storage.getMemory(BOB, `${root}.living-slot.doc1__s1.latest`))?.value).toMatchObject({ markdown: 'derived' });
  });
});

describe('an agent section folds only the holder\'s own task (F-8d2bc38bf3)', () => {
  const task = (id: string, owner: string, agent: string): AgentTaskRecord => ({
    id, agentGaii: agent, ownerGaii: owner, title: 't', description: 't', scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] },
    resources: {}, todos: [], status: 'done', deliverableKey: 'out.report', createdAt: now(), updatedAt: now(),
  } as AgentTaskRecord);
  const section = [{ slot: 's2', section: 'Agent', agent: 'bot/offer1' }];
  const copies = async (owner: string) => (await storage.listMemory(owner, { prefix: `${root}.living-src.` }));

  it('a task of another account\'s agent is not folded, and the state is cleared', async () => {
    await storage.setMemory(rec(`scout#carol@${NODE}`, 'out.report', 'carol agent private findings'));
    await storage.createAgentTask(task('t-carol', `carol@${NODE}`, `scout#carol@${NODE}`));
    await storage.setMemory(rec(BOB, `${root}.living-task.doc1__s2.latest`, { taskId: 't-carol' }));
    await pulseInstanceServer(storage, config, BOB, loc, cfg(section));
    expect(JSON.stringify((await copies(BOB)).map((c) => c.value))).not.toContain('carol agent private findings');
    expect((await storage.getMemory(BOB, `${root}.living-task.doc1__s2.latest`))?.value).toMatchObject({ taskId: null });
  });

  it('use kept: the holder\'s own agent\'s task is folded', async () => {
    await storage.setMemory(rec(`bot#bob@${NODE}`, 'out.report', 'bot findings'));
    await storage.createAgentTask(task('t-bob', BOB, `bot#bob@${NODE}`));
    await storage.setMemory(rec(BOB, `${root}.living-task.doc1__s2.latest`, { taskId: 't-bob' }));
    await pulseInstanceServer(storage, config, BOB, loc, cfg(section));
    expect(JSON.stringify((await copies(BOB)).map((c) => c.value))).toContain('bot findings');
  });
});

describe('the status written back (F-3d0a615899)', () => {
  it('keeps a pause and an edit the owner made while the model was asked', async () => {
    await storage.setMemory(rec(BOB, CONFIG_KEY, cfg()));
    await storage.setMemory(rec(BOB, `${root}.living-src.doc1__s-bob.latest`, { id: 's-bob', slot: 's1', text: 'note', active: true }));
    const read = (await storage.getMemory(BOB, CONFIG_KEY))!;
    duringModel = async () => {
      const cur = (await storage.getMemory(BOB, CONFIG_KEY))!;
      const v = cur.value as Record<string, unknown>;
      await storage.setMemory({ ...cur, value: { ...v, title: 'Edited', status: { ...(v.status as object), paused: true } }, version: cur.version + 1 });
    };
    await pulseInstanceServer(storage, config, BOB, loc, read.value as Record<string, unknown>);
    const after = (await storage.getMemory(BOB, CONFIG_KEY))!.value as { title: string; status: Record<string, unknown> };
    expect(after.title).toBe('Edited');
    expect(after.status).toMatchObject({ paused: true, pulses: 1 });
    expect(after.status.last_pulse).toBeTruthy();
  });

  it('use kept: with nothing changed meanwhile the pulse writes its status', async () => {
    await storage.setMemory(rec(BOB, CONFIG_KEY, cfg()));
    await pulseInstanceServer(storage, config, BOB, loc, cfg());
    expect((await storage.getMemory(BOB, CONFIG_KEY))!.value).toMatchObject({ title: 'Doc', status: { pulses: 1, health: 'green' } });
  });

  it('a document deleted meanwhile is not made again', async () => {
    await pulseInstanceServer(storage, config, BOB, loc, cfg([]));
    expect(await storage.getMemory(BOB, CONFIG_KEY)).toBeNull();
  });
});

describe('a writer\'s AI spend reads the permissions it holds now (F-8096ca17b6)', () => {
  const agent = async (name: string, extra: Partial<AgentRecord> = {}) => {
    const gaii = `${name}#bob@${NODE}`;
    await storage.createAgent({ name, owner: 'bob', gaii, capabilities: [], defaultScopes: ['ai:use'], publicKey: `pk-${name}`, trustScore: 50, morselBalance: 0, createdAt: now(), lastSeen: now(), ...extra } as AgentRecord);
    return gaii;
  };
  it('an agent whose stored list holds ai:use and whose organisation gives it nothing now may not spend', async () => {
    const gaii = await agent('managed', { managedBy: 'sso-conn-1', managedGroups: ['staff'] } as Partial<AgentRecord>);
    expect(await spenderMayUseAi({ storage, config }, gaii, BOB)).toBe(false);
  });
  it('use kept: an agent that holds ai:use may spend', async () => {
    expect(await spenderMayUseAi({ storage, config }, await agent('plain'), BOB)).toBe(true);
  });
});

describe('the ledger keeps its newest lines (F-17b46664c9)', () => {
  it('a pulse leaves at most LEDGER_KEEP ledger lines of the document, the newest ones', async () => {
    const old = Array.from({ length: LEDGER_KEEP + 50 }, (_, i) =>
      rec(BOB, `${root}.living-ledger.doc1__${1700000000000 + i}-aaaa.latest`, { event: 'pulse', at: new Date(1700000000000 + i).toISOString() }));
    await storage.bulkSetMemory(old);
    await storage.setMemory(rec(BOB, CONFIG_KEY, cfg([])));
    await pulseInstanceServer(storage, config, BOB, loc, cfg([]));
    const lines = await storage.listMemory(BOB, { prefix: `${root}.living-ledger.doc1__` });
    expect(lines.length).toBe(LEDGER_KEEP);
    expect(lines.some((l) => (l.value as { at: string }).at > new Date(1800000000000).toISOString() || Date.parse((l.value as { at: string }).at) > Date.now() - 60_000)).toBe(true);
    expect(lines.some((l) => l.key.includes('__1700000000000-'))).toBe(false);
    // Another document's ledger is not touched.
    await storage.setMemory(rec(BOB, `${root}.living-ledger.doc2__1-aaaa.latest`, { event: 'pulse' }));
    await pulseInstanceServer(storage, config, BOB, loc, cfg([]));
    expect(await storage.getMemory(BOB, `${root}.living-ledger.doc2__1-aaaa.latest`)).not.toBeNull();
  });
});

describe('the due-scan reads every organism key (F-5c5e9d84f6)', () => {
  it('a due document past the first 10,000 organism keys is pulsed', async () => {
    const filler = Array.from({ length: 10_050 }, (_, i) => rec(ALICE, `organism.aaa.w.ws.rows.r${String(i).padStart(6, '0')}`, 1));
    for (let i = 0; i < filler.length; i += 1000) await storage.bulkSetMemory(filler.slice(i, i + 1000));
    const key = 'organism.zzz.w.ws1.living.doc1.latest';
    await storage.setMemory(rec(BOB, key, cfg([])));
    await scanAllDue(storage, config);
    expect((await storage.getMemory(BOB, key))!.value).toMatchObject({ status: { pulses: 1 } });
  }, 60_000);
});
