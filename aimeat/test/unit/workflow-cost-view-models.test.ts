/**
 * @file test/unit/workflow-cost-view-models.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The price a save and a preflight show is of the model each step's call goes to (cost-estimate.ts
 *   costViewOf, call-model.ts workflowCostView). A step that names a role or a provider and no model was priced by
 *   the holder's chat model, and a function step priced from past runs did not say that its first call has no upper
 *   bound. What a cost confirmation holds for stays as it was, so nobody confirms again for this.
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-cost-view-models.test.ts
 * @version-history
 *   v1.0.0 -- 2026-12-23 -- Initial (security review portion 39, lead of unit u002).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const CHEAP = 'view/cheap';
const DEAR = 'view/dear';
/** Which model a call goes to: the one it names, its role's or its provider's, else the holder's chat model. */
vi.mock('../../src/services/ai/completion.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/ai/completion.js')>(),
  prepareAiCall: async (_s: unknown, _c: unknown, _payer: string, o: { model?: string; role?: string; provider?: string }) => ({
    model: o.model ?? (o.role === 'smart' || o.provider === 'other' ? 'view/dear' : o.role === 'odd' ? 'view/unpriced' : 'view/cheap'),
    allowFallback: false, candidates: [],
  }),
}));
import { workflowUnit, aiStep } from '../helpers/workflow-engine-unit.js';
import { costGuardAtSave } from '../../src/services/workflow/internal/cost-save.js';
import { costViewOf, priceOfCall, ANSWER_TOKENS, NO_PRICE_NOTE, type CostView } from '../../src/services/workflow/internal/cost-estimate.js';
import { paidSteps, structureOf } from '../../src/services/workflow/internal/cost-paid.js';
import { writeCatalog } from '../../src/services/ai-catalog/store.js';
import type { WorkflowDefInput, WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';

const ROUNDS = 30;
const PROMPT = 'Write it.';
let w: ReturnType<typeof workflowUnit>;
beforeEach(async () => {
  w = workflowUnit();
  const caps = { textIn: true, imageIn: false, fileIn: false, audioIn: false, videoIn: false, textOut: true, imageOut: false, audioOut: false, tools: false, reasoning: false, structuredOutput: false, embeddings: false, speech: false, transcription: false };
  const model = (id: string, inPerMtok: number, outPerMtok: number) => ({ type: 'openrouter', id, name: id, limits: { output: 1000 }, price: { inPerMtok, outPerMtok }, status: 'active', sources: ['models.dev'], seenAt: '2026-12-23T00:00:00.000Z', caps });
  await writeCatalog(w.storage, w.config, [model(CHEAP, 1, 10), model(DEAR, 10, 100)] as never,
    { snapshot: 'catalog@2026-12-23', refreshedAt: '2026-12-23T00:00:00.000Z', origin: 'refresh', sources: {}, sizes: {} } as never);
  await w.put('openrouter.settings', { model: CHEAP });
});

const defWith = (action: Record<string, unknown>, step: Partial<WorkflowStep> = {}): WorkflowDefInput => ({
  title: 't', description: 'd', trigger: { kind: 'manual' }, vars: [], on_step_fail: 'inspect', maxCostUsd: 5,
  steps: [aiStep('draft', { action: { kind: 'ai', prompt: PROMPT, result_to_key: 'out.{round_l}', ...action }, ...step } as never)],
  loops: [{ id: 'l', kind: 'while', first: 'draft', last: 'draft', max: ROUNDS, while: { kind: 'deterministic', key: 'go', op: 'exists' } }],
} as unknown as WorkflowDefInput);
/** The price as a save shows it. */
const shown = async (def: WorkflowDefInput): Promise<CostView> => (await costGuardAtSave({ storage: w.storage, config: w.config }, w.owner, 'wf', def, [])).cost!;
const once = (model: string): number => priceOfCall(model, undefined, PROMPT.length, ANSWER_TOKENS)!;

describe('the price of a step is of the model its call goes to', () => {
  it('a role with a dearer model than the chat model is priced at the role\'s model', async () => {
    const cost = await shown(defWith({ role: 'smart' }));
    expect(cost.per_round_usd).toBeCloseTo(once(DEAR), 9);
    expect(cost.worst_case_usd).toBeCloseTo(once(DEAR) * ROUNDS, 9);
    expect(cost.note).not.toContain(NO_PRICE_NOTE);
  });

  it('a provider named with no model is priced at the model that provider answers with', async () => {
    expect((await shown(defWith({ provider: 'other' }))).per_round_usd).toBeCloseTo(once(DEAR), 9);
  });

  it('a role whose model has no price shows no amount and says that the first call may pass the cap', async () => {
    const cost = await shown(defWith({ role: 'odd' }));
    expect(cost.worst_case_usd).toBeNull();
    expect(cost.basis).toBe('none');
    expect(cost.note).toContain(NO_PRICE_NOTE);
  });

  it('usage: a step with no role is priced at the chat model, and one that names a model at that model', async () => {
    const own = await shown(defWith({}));
    expect(own.per_round_usd).toBeCloseTo(once(CHEAP), 9);
    expect(own.note).not.toContain(NO_PRICE_NOTE);
    expect((await shown(defWith({ model: DEAR }))).per_round_usd).toBeCloseTo(once(DEAR), 9);
    // A named model wins over a role, as in the call.
    expect((await shown(defWith({ model: CHEAP, role: 'smart' }))).per_round_usd).toBeCloseTo(once(CHEAP), 9);
  });
});

describe('a function step', () => {
  const def = { id: 'wf', ...defWith({ kind: 'function', function: 'summarize', prompt: undefined }) } as unknown as WorkflowRun['defSnapshot'];
  const past = [{ status: 'done', defSnapshot: def, steps: { draft: { state: 'green', attempt: 0, reads: [], writes: [], attemptMaxUsd: 0.02, callModel: CHEAP } } }] as unknown as WorkflowRun[];

  it('priced from past runs says that its first call has no upper bound, and keeps its price', async () => {
    const cost = (await costViewOf({ storage: w.storage, config: w.config }, w.owner, def, [], past))!;
    expect(cost.basis).toBe('past-runs');
    expect(cost.per_round_usd).toBeCloseTo(0.02, 9);
    expect(cost.note).toContain(NO_PRICE_NOTE);
  });
});

describe('what a cost confirmation holds for', () => {
  it.each([['no role', {}], ['a role', { role: 'smart' }], ['a provider', { provider: 'other' }], ['a named model', { model: DEAR }]])('usage: a step with %s keeps the structure confirmed before', async (_what, action) => {
    const def = defWith(action);
    // The structure as it was confirmed before the price followed the role: the step's own model, else the chat model.
    const before = structureOf(def as never, paidSteps(def as never), CHEAP);
    expect((await shown(def)).confirmation!.structure).toBe(before);
    const saved = await costGuardAtSave({ storage: w.storage, config: w.config }, w.owner, 'wf', def, [], { worst_case_usd: 0.3, max_paid_calls: ROUNDS, structure: before });
    expect(saved.ok).toBe(true);
  });
});
