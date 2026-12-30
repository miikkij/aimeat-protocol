/**
 * @file test/unit/living-pulse-regulated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The unattended pulse of a living document applies the mode of a regulated data domain to the
 *   records its sources were taken from (services/living/internal/sources-for-model.ts, security review
 *   portion 98). The copies lie in the document's own, ordinary workspace; asked about the copies alone,
 *   the pulse sent a text out of a regulated workspace to an outside model in every mode.
 *
 *   Real SQLite store and content reader; the librarian, the model and the model's choice are replaced.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/living-pulse-regulated.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord } from '../../src/storage/interface.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import type { ModelsOfCall } from '../../src/services/ai-record/models-of-call.js';

const prompts: Array<{ prompt: string; local: boolean }> = [];
let hits: Array<Record<string, unknown>> = [];
let modelsHere: string[] = [];
vi.mock('../../src/services/discovery/librarian.js', () => ({ librarianSearch: async (_s: unknown, _c: unknown, o: { query: string }) => ({ hits: o.query.startsWith('Summary') ? hits : [] }) }));
vi.mock('../../src/services/ai/call-models.js', async () => {
  const { modelsOfCall } = await import('../../src/services/ai-record/models-of-call.js');
  return { modelsOfAiCall: () => modelsOfCall(async models => { modelsHere.forEach(m => models.allows(m)); }) };
});
vi.mock('../../src/services/ai/completion.js', () => ({
  AiCompletionError: class AiCompletionError extends Error { code = 'X'; },
  completeForOwner: async (_s: unknown, _c: unknown, _o: unknown, req: { prompt: string; models: ModelsOfCall }) => {
    const model = modelsHere.find(m => req.models.allows(m));
    if (!model) throw new Error('no model may answer');
    prompts.push({ prompt: req.prompt, local: model.startsWith('local:') });
    return { content: 'derived', usage: { costUsd: 0 }, provenance: null };
  },
}));
const { pulseInstanceServer } = await import('../../src/services/living/pulse.js');

const NODE = 'test-node';
const ALICE = `alice@${NODE}`;
const BOT = `bot#${ALICE}`;
const loc = { orgId: 'org1', wsId: 'ws1', docId: 'doc1' };
const root = `organism.${loc.orgId}.w.${loc.wsId}`;
const PATIENT = 'organism.o9.w.health.patients.p1';
const RECORD = { name: { first: 'Aino', last: 'Esimerkki' }, phone: '040 123 4567', note: 'control visit' };
const SNIPPET = 'Aino Esimerkki 040 123 4567 control visit';
const config = { classificationMode: 'off', nodeId: NODE, memoryMaxKeysPerAgent: 1000, memoryMaxValueSizeKb: 1024, memoryQuotaMb: 100 } as AimeatConfig;
const now = () => new Date().toISOString();
const put = (ownerGaii: string, key: string, value: unknown, visibility = 'private') => storage.setMemory({ key, ownerGaii, value, visibility, tags: [], ttlHours: null, version: 1, createdAt: now(), updatedAt: now() } as MemoryRecord);
const cfg = () => ({ type: 'living-config', title: 'Doc', charter: { scope: 'x' }, template: [{ slot: 's1', section: 'Summary' }, { slot: 's2', section: 'Other' }], status: {} });
const hitOf = (ownerGaii: string, key: string, snippet: string) => ({ key, ownerGaii, title: key, snippet, producer: ownerGaii });
const ledger = async (holder = ALICE) => (await storage.listMemory(holder, { prefix: `${root}.living-ledger.doc1__` })).map(l => l.value as Record<string, unknown>);
const pulse = (holder = ALICE) => pulseInstanceServer(storage, config, holder, loc, cfg());

let storage: SqliteStorage;
let mode: RegulatedFact['mode'];
beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  resetClassificationAudit();
  prompts.length = 0;
  modelsHere = ['openrouter:big/model'];
  mode = 'protect';
  // The register names workspace `health` of organism o9; the document lies in ws1 of org1.
  setRegulatedSource(async (_d, targets) => targets.map(t => (t?.scope === 'organism:o9' && t.key.includes('.w.health.')
    ? { domains: ['health'], mode, registers: ['r1'], container: 'workspace\u0000organism:o9\u0000health' } : null)));
  await put(ALICE, PATIENT, RECORD);
  await put(ALICE, `${root}.living-src.doc1__s-own.latest`, { id: 's-own', slot: 's2', text: 'plain note of alice, 040 765 4321', origin: 'notes.a', producer: ALICE, active: true });
  hits = [hitOf(ALICE, PATIENT, SNIPPET)];
});
afterEach(() => { setRegulatedSource(null); storage.close(); resetClassificationAudit(); vi.restoreAllMocks(); });

describe('a section whose source came from a regulated workspace', () => {
  it('protect: the model gets the text with the details and the names replaced', async () => {
    await pulse();
    const sent = prompts.find(p => p.prompt.startsWith('Section: Summary'))!.prompt;
    expect(sent).not.toMatch(/Aino|Esimerkki|040 123 4567/);
    expect(sent).toMatch(/\[name-[0-9a-f]{8}\] \[name-[0-9a-f]{8}\] \[phone-[0-9a-f]{8}\] control visit/);
  });

  it('drop: they are removed', async () => {
    mode = 'drop';
    await pulse();
    expect(prompts.find(p => p.prompt.startsWith('Section: Summary'))!.prompt).toContain('[removed name] [removed name] [removed phone] control visit');
  });

  it('protect: a copy whose record is gone is left out, because its names are not known any more', async () => {
    await pulse();
    prompts.length = 0; hits = [];
    await storage.deleteMemory(ALICE, PATIENT);
    await pulse();
    expect(prompts.map(p => p.prompt).join('\n')).not.toContain('Aino');
    expect((await ledger()).find(l => l.event === 'derive-failed')).toMatchObject({ slot: 's1', error: expect.stringContaining('regulated data domain') });
  });

  it('block: the section fails with the reason in the ledger, and the other section is written', async () => {
    mode = 'block';
    await pulse();
    expect(prompts.map(p => p.prompt).join('\n')).not.toContain('Esimerkki');
    expect((await ledger()).find(l => l.event === 'derive-failed')).toMatchObject({ slot: 's1', error: expect.stringContaining('health') });
    expect(await storage.getMemory(ALICE, `${root}.living-slot.doc1__s1.latest`)).toBeNull();
    expect((await storage.getMemory(ALICE, `${root}.living-slot.doc1__s2.latest`))?.value).toMatchObject({ markdown: 'derived' });
  });

  it('local: an outside model does not get it, and with a local model the section is written by that one', async () => {
    mode = 'local';
    await pulse();
    expect(prompts.map(p => p.prompt).join('\n')).not.toContain('Esimerkki');
    prompts.length = 0; hits = [];
    modelsHere = ['openrouter:big/model', 'local:small'];
    await pulse();
    const summary = prompts.find(p => p.prompt.startsWith('Section: Summary'))!;
    expect(summary).toMatchObject({ local: true });
    expect(summary.prompt).toContain('Aino Esimerkki');
    // The other section keeps the model it had.
    expect(prompts.find(p => p.prompt.startsWith('Section: Other'))).toMatchObject({ local: false });
  });

  it('an agent\'s result kept in the regulated workspace is asked about by the key it was read from', async () => {
    mode = 'block';
    hits = [];
    const key = 'organism.o9.w.health.reports.latest_output';
    await put(BOT, key, 'Aino Esimerkki report');
    await storage.createAgentTask({ id: 't1', agentGaii: BOT, ownerGaii: ALICE, title: 't', description: 't', scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, resources: {}, todos: [], status: 'done', createdAt: now(), updatedAt: now() } as never);
    await put(ALICE, `${root}.living-task.doc1__s1.latest`, { taskId: 't1' });
    await pulseInstanceServer(storage, config, ALICE, loc, { ...cfg(), template: [{ slot: 's1', section: 'Summary', agent: 'bot/offer' }] });
    expect(prompts).toEqual([]);
    expect((await ledger()).some(l => l.event === 'derive-failed')).toBe(true);
  });
});

describe('use kept', () => {
  it('notify, and content of no domain, goes to the model as before', async () => {
    mode = 'notify';
    await pulse();
    const sent = prompts.map(p => p.prompt).join('\n');
    expect(sent).toContain(SNIPPET);
    expect(sent).toContain('plain note of alice, 040 765 4321');
    expect((await ledger()).filter(l => l.event === 'slot-derived')).toHaveLength(2);
  });

  it('a section with one protected and one ordinary source sends the ordinary one whole', async () => {
    await put(ALICE, 'notes.b', 'x');
    hits = [hitOf(ALICE, PATIENT, SNIPPET), hitOf(ALICE, 'notes.b', 'call 040 555 1234')];
    await pulse();
    const sent = prompts.find(p => p.prompt.startsWith('Section: Summary'))!.prompt;
    expect(sent).toContain('call 040 555 1234');
    expect(sent).not.toContain('Esimerkki');
  });

  it('a source a person typed goes as it was typed', async () => {
    hits = [];
    await put(ALICE, `${root}.living-src.doc1__s-typed.latest`, { id: 's-typed', slot: 's1', text: 'typed by hand', origin: 'https://example.com/a', producer: 'manual', active: true });
    await pulse();
    expect(prompts.find(p => p.prompt.startsWith('Section: Summary'))!.prompt).toContain('typed by hand');
  });
});
