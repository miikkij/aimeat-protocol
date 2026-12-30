/**
 * @file test/unit/notebook-titles-regulated.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The notebook's placement prompt names recent document titles as examples of what is kept
 *   where. A person sees every title, and the prompt goes to a model, so the titles pass the question what
 *   a model may read (services/notebook/internal/titles-for-model.ts, security review portion 98). The note
 *   is still filed into the place whose titles were left out.
 *
 *   Real SQLite store and content reader; the model and the model's choice are replaced.
 * @usage cd aimeat && AIMEAT_VITEST_NO_LOCK=1 node node_modules/vitest/vitest.mjs run test/unit/notebook-titles-regulated.test.ts
 * @version-history
 *   2026-12-30 — Initial (security review portion 98).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AimeatConfig } from '../../src/config.js';
import type { MemoryRecord, OrganismRecord } from '../../src/storage/interface.js';
import { setRegulatedSource, type RegulatedFact } from '../../src/services/classification/regulated-gate.js';
import { readerFor } from '../../src/services/classification/reader.js';
import { resetClassificationAudit } from '../../src/services/classification/audit.js';
import type { ModelsOfCall } from '../../src/services/ai-record/models-of-call.js';

let prompts: Array<{ prompt: string; model: string }> = [];
let modelsHere: string[] = [];
vi.mock('../../src/services/ai/call-models.js', async () => {
  const { modelsOfCall } = await import('../../src/services/ai-record/models-of-call.js');
  return { modelsOfAiCall: () => modelsOfCall(async models => { modelsHere.forEach(m => models.allows(m)); }) };
});
vi.mock('../../src/services/ai/completion.js', () => {
  class AiCompletionError extends Error { code = 'X'; status = 400; }
  return {
    AiCompletionError,
    prepareAiCall: async () => { throw new AiCompletionError('not planned here'); },
    completeForOwner: async (_s: unknown, _c: unknown, _o: unknown, req: { prompt: string; models?: ModelsOfCall }) => {
      const model = modelsHere.find(m => req.models?.allows(m) ?? true);
      if (!model) throw new Error('no model may answer');
      prompts.push({ prompt: req.prompt, model });
      return { content: JSON.stringify({
        suggestion: { organismId: 'o1', workspaceId: 'health', space: 'notes', title: 'T', markdown: 'm', confidence: 0.9 },
        chunks: [{ organismId: 'o1', workspaceId: 'health', space: 'notes', title: 'T', markdown: 'm' }], steps: [],
      }), model, usage: { costUsd: 0 }, provenance: null };
    },
  };
});
const { classifyNote, distributeNote } = await import('../../src/services/notebook/classify.js');
const { planNote } = await import('../../src/services/notebook/plan.js');

const N = 'test-node';
const ALICE = `alice@${N}`;
const AT = '2026-12-01T00:00:00.000Z';
const config = { nodeId: N, classificationMode: 'off' } as AimeatConfig;
const TITLE = 'Aino Esimerkki 040 123 4567 control visit';
let storage: SqliteStorage;
let mode: RegulatedFact['mode'];
const put = (key: string, value: unknown, ownerGaii = ALICE) => storage.setMemory({ key, ownerGaii, value, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: AT, updatedAt: AT } as MemoryRecord);
const ask = () => ({ gaii: ALICE, ownerName: 'alice', viewerGaii: ALICE, text: 'a note', reader: readerFor({ storage, config }, { sub: 'alice', owner: 'alice', roles: ['owner'] }) });

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  resetClassificationAudit();
  prompts = [];
  modelsHere = ['openrouter:big/model'];
  mode = 'block';
  setRegulatedSource(async (_d, targets) => targets.map(t => (t?.key.includes('.w.health.')
    ? { domains: ['health'], mode, registers: ['r1'], container: 'workspace\u0000organism:o1\u0000health' } : null)));
  await storage.createOrganism({
    id: 'o1', name: 'Clinic', description: 'x', type: 'project', interests: [], creatorGhii: 'alice', createdBy: 'alice', owners: ['alice'], admins: [],
    members: ['alice'], agentGaiis: [], boardId: 'b', joinPolicy: 'open', maxMembers: 10, visibility: 'private',
    moderationConfig: { flagsEnabled: true, autoHideThreshold: 5, appealsEnabled: false }, memoryNamespace: 'organism.o1', createdAt: AT, updatedAt: AT,
  } as OrganismRecord);
  await storage.createMembership({ id: 'm1', organismId: 'o1', ghii: 'alice', role: 'creator', status: 'active', joinedAt: AT });
  await put('openrouter.settings', { provider: 'custom', model: 'big/model' });
  await put('organism.o1.meta.workspaces', { workspaces: [{ id: 'health', name: 'Health' }, { id: 'plans', name: 'Plans' }] });
  for (const ws of ['health', 'plans']) await put(`organism.o1.w.${ws}.meta.manifest`, { name: ws, objectTypes: [{ name: 'Notes', namespace: 'notes', mode: 'document' }] });
  await put('organism.o1.w.health.notes.d1.latest', { title: TITLE, name: { first: 'Aino', last: 'Esimerkki' }, markdown: '…' });
  await put('organism.o1.w.plans.notes.d2.latest', { title: 'Choir plan of the spring', markdown: '…' });
});
afterEach(() => { setRegulatedSource(null); storage.close(); resetClassificationAudit(); });

describe('titles out of a regulated workspace', () => {
  it.each([
    ['classify', async () => { const r = await classifyNote(storage, config, ask()); return { org: r.context.organisms[0]!, place: r.suggestion }; }],
    ['distribute', async () => { const r = await distributeNote(storage, config, ask()); return { org: r.context.organisms[0]!, place: r.chunks[0]! }; }],
    ['plan', async () => { const r = await planNote(storage, config, ask()); return { org: r.context.organisms[0]!, place: null }; }],
  ])('block: %s sends no title of it, keeps the place, and names the other titles', async (_name, run) => {
    const { org, place } = await run();
    expect(prompts).toHaveLength(1);
    expect(prompts[0]!.prompt).not.toMatch(/Aino|040 123 4567|control visit/);
    expect(prompts[0]!.prompt).toContain('"id": "health"');
    expect(prompts[0]!.prompt).toContain('Choir plan of the spring');
    if (place) expect(place).toMatchObject({ organismId: 'o1', workspaceId: 'health', space: 'notes' });
    // The person's own answer keeps the titles they see on the screen.
    expect(org.workspaces.find(w => w.id === 'health')!.documentSpaces[0]!.examples).toEqual([TITLE]);
  });

  it('protect and drop: the title goes without its details and names', async () => {
    mode = 'protect';
    await classifyNote(storage, config, ask());
    expect(prompts[0]!.prompt).toMatch(/\[name-[0-9a-f]{8}\] \[name-[0-9a-f]{8}\] \[phone-[0-9a-f]{8}\] control visit/);
    mode = 'drop';
    await classifyNote(storage, config, ask());
    expect(prompts[1]!.prompt).toContain('[removed name] [removed name] [removed phone] control visit');
    expect(prompts.map(p => p.prompt).join('')).not.toContain('Aino');
  });

  it('local: the title goes when every model of the call runs on this server, and never moves the call to one', async () => {
    mode = 'local';
    modelsHere = ['openrouter:big/model', 'local:small'];
    await classifyNote(storage, config, ask());
    expect(prompts[0]).toMatchObject({ model: 'openrouter:big/model' });
    expect(prompts[0]!.prompt).not.toContain('Aino');
    modelsHere = ['local:small'];
    await classifyNote(storage, config, ask());
    expect(prompts[1]!.prompt).toContain(TITLE);
  });
});

describe('use kept', () => {
  it('notify, and places of no domain, send the titles as before', async () => {
    mode = 'notify';
    await classifyNote(storage, config, ask());
    expect(prompts[0]!.prompt).toContain(TITLE);
    expect(prompts[0]!.prompt).toContain('Choir plan of the spring');
  });
});
