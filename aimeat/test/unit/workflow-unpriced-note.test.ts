/**
 * @file test/unit/workflow-unpriced-note.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The note a save gives when a sub-workflow's model call has no upper bound, so its first
 *   call may pass the cost cap (subflow-validation.ts hasUnpriced, call-bound.ts pinCallBound). A step
 *   that runs as an AI role goes to the role's model, and a function step never gets a bound; both were
 *   judged by the holder's chat model, so a priced chat model left the note out.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-unpriced-note.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 39, lead of unit u002).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { WorkflowDef, WorkflowStep } from '../../src/models/workflow-schemas.js';
import { checkSubflowsAtSave } from '../../src/services/workflow/internal/subflow-validation.js';
import { NO_PRICE_NOTE, ownerChatModel } from '../../src/services/workflow/internal/cost-estimate.js';
import { writeCatalog } from '../../src/services/ai/catalog/store.js';

const OWNER = 'alice@n1';
const PRICED = 'note/limited';
const config = { nodeId: 'n1' } as unknown as AimeatConfig;
let storage: Storage;

beforeEach(async () => {
  storage = new SqliteStorage(':memory:');
  const at = '2026-12-23T00:00:00.000Z';
  await writeCatalog(storage, config, [{
    type: 'openrouter', id: PRICED, name: PRICED, limits: { output: 16000 }, price: { inPerMtok: 0.15, outPerMtok: 0.6 }, status: 'active', sources: ['models.dev'], seenAt: at,
    caps: { textIn: true, imageIn: false, fileIn: false, audioIn: false, videoIn: false, textOut: true, imageOut: false, audioOut: false, tools: false, reasoning: false, structuredOutput: false, embeddings: false, speech: false, transcription: false },
  }] as never, { snapshot: 'catalog@2026-12-23', refreshedAt: at, origin: 'refresh', sources: {}, sizes: {} } as never);
  await storage.setMemory({
    key: 'openrouter.settings', ownerGaii: OWNER, value: { model: PRICED }, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at,
  } as never);
});

/** The note of the tree under a parent whose one step runs a workflow with this one paid step. */
async function noteFor(action: Record<string, unknown>): Promise<string | undefined> {
  const at = '2026-12-23T00:00:00.000Z';
  const def = {
    id: 'child', title: 'child', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', createdBy: OWNER, createdAt: at, updatedAt: at,
    steps: [{ id: 'w', description: 'w', required_to_function: 'none', action }],
  } as unknown as WorkflowDef;
  await storage.setMemory({ key: 'workflows.def.child', ownerGaii: OWNER, value: def, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
  const step = { id: 'run', description: 'run', required_to_function: 'none', action: { kind: 'workflow', workflow: 'child' } } as unknown as WorkflowStep;
  const out = await checkSubflowsAtSave({ storage, config, validate: async () => ({ ok: true, errors: [], resolved: [] }) }, {
    at: { holderGhii: OWNER }, id: 'parent', input: { title: 'p', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', steps: [step], maxCostUsd: 1 }, resolved: [], prior: null,
  } as never);
  if (!out.ok) throw new Error(JSON.stringify(out));
  return (out as { tree?: { note?: string } }).tree?.note;
}

describe('the note of a first call with no upper bound', () => {
  it('is left out for a call to the holder\'s chat model and for one that names a model, when both have a price and a limit', async () => {
    expect(await ownerChatModel(storage, config, OWNER)).toBe(PRICED);
    expect(await noteFor({ kind: 'ai', prompt: 'Write it.', result_to_key: 'out.a' })).toBeUndefined();
    expect(await noteFor({ kind: 'ai', prompt: 'Write it.', result_to_key: 'out.a', model: PRICED })).toBeUndefined();
  });

  it('is given for a step that runs as a role whose model nothing names', async () => {
    expect(await noteFor({ kind: 'ai', prompt: 'Write it.', result_to_key: 'out.a', role: 'writer' })).toBe(NO_PRICE_NOTE);
  });

  it('is given for a function step, whose first call never has an upper bound', async () => {
    expect(await noteFor({ kind: 'function', function: 'summarize', result_to_key: 'out.a' })).toBe(NO_PRICE_NOTE);
  });
});
