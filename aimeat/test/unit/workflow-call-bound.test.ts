/**
 * @file test/unit/workflow-call-bound.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The upper bound of a paid call in a capped loop: priced for the model the call really goes to, a role's
 *   or a workspace member's own (F-bccf7dcdc2), and never below what a prompt in any script can cost, its records
 *   counted in the form they are sent (F-5a01849b73). The figure shown at save stays an average (security review
 *   portion 39).
 * @usage cd aimeat && pnpm exec vitest run test/unit/workflow-call-bound.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-23 -- A sandbox run's prompt record is counted (coherence C5).
 *   v1.0.0 -- 2026-12-23 -- Initial.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';

const CHEAP = 'bound/cheap';
const DEAR = 'bound/dear';
/** Which model a call goes to: by its role, else by the account that pays, else the holder's chat model. */
vi.mock('../../src/services/ai/completion.js', async importOriginal => ({
  ...await importOriginal<typeof import('../../src/services/ai/completion.js')>(),
  prepareAiCall: async (_s: unknown, _c: unknown, payer: string, o: { model?: string; role?: string }) => ({
    model: o.model ?? (o.role === 'smart' || payer.startsWith('bob@') ? 'bound/dear' : o.role === 'odd' ? 'bound/unpriced' : 'bound/cheap'),
    allowFallback: o.role === 'falls', candidates: o.role === 'falls' ? [{ model: 'bound/cheap' }, { model: 'bound/dear' }] : [],
  }),
}));
import { workflowUnit, aiStep, NODE } from '../helpers/workflow-engine-unit.js';
import { admitPaid, pinCallBound } from '../../src/services/workflow/internal/call-bound.js';
import { admitJudgeCall } from '../../src/services/workflow/internal/cost-guards.js';
import { priceOfCall } from '../../src/services/workflow/internal/cost-estimate.js';
import { writeCatalog } from '../../src/services/ai-catalog/store.js';
import type { WorkflowDef, WorkflowRun, WorkflowStep } from '../../src/models/workflow-schemas.js';

const OUTPUT = 1000;
const IN_DEAR = 10; const OUT_DEAR = 100; const IN_CHEAP = 1; const OUT_CHEAP = 10;
let w: ReturnType<typeof workflowUnit>;
beforeEach(async () => {
  w = workflowUnit();
  const caps = { textIn: true, imageIn: false, fileIn: false, audioIn: false, videoIn: false, textOut: true, imageOut: false, audioOut: false, tools: false, reasoning: false, structuredOutput: false, embeddings: false, speech: false, transcription: false };
  const model = (id: string, inPerMtok: number, outPerMtok: number) => ({ type: 'openrouter', id, name: id, limits: { output: OUTPUT }, price: { inPerMtok, outPerMtok }, status: 'active', sources: ['models.dev'], seenAt: '2026-12-09T00:00:00.000Z', caps });
  await writeCatalog(w.storage, w.config, [model(CHEAP, IN_CHEAP, OUT_CHEAP), model(DEAR, IN_DEAR, OUT_DEAR)] as never,
    { snapshot: 'catalog@2026-12-09', refreshedAt: '2026-12-09T00:00:00.000Z', origin: 'refresh', sources: {}, sizes: {} } as never);
  // The holder's own chat model is the cheap one.
  await w.put('openrouter.settings', { model: CHEAP });
});

const deps = () => ({ storage: w.storage, config: w.config });
const loopRun = (cap: number, action: Record<string, unknown> = {}, def: Partial<WorkflowDef> = {}, step: Partial<WorkflowStep> = {}): WorkflowRun => {
  const s = aiStep('draft', { action: { kind: 'ai', prompt: 'Write it.', result_to_key: 'out.{round_l}', ...action }, ...step });
  return {
    runId: 'b1', workflowId: 'wf', resolved: [], vars: { round_l: '1' }, mode: 'full-live', status: 'running', startedAt: 't',
    defSnapshot: { id: 'wf', steps: [s], vars: [], maxCostUsd: cap, loops: [{ id: 'l', kind: 'while', first: 'draft', last: 'draft', max: 5, while: { kind: 'deterministic', key: 'go', op: 'exists' } }], ...def } as unknown as WorkflowDef,
    steps: { draft: { state: 'pending', attempt: 0, reads: [], writes: [] } },
  } as WorkflowRun;
};
const boundOf = async (run: WorkflowRun): Promise<number | undefined> => {
  await pinCallBound(deps(), w.owner, run, run.defSnapshot.steps[0]!);
  return run.steps.draft!.upperBoundUsd;
};
/** What the answer alone can cost on the dear model. */
const DEAR_ANSWER = OUTPUT * OUT_DEAR / 1e6;

describe('F-bccf7dcdc2: the bound is of the model the call goes to', () => {
  it('DENIAL: a role with a dearer model is held at that model\'s price, and waits when it does not fit the cap', async () => {
    expect(await boundOf(loopRun(1, { role: 'smart' }))).toBeGreaterThanOrEqual(DEAR_ANSWER);
    const tight = loopRun(DEAR_ANSWER / 2, { role: 'smart' });
    expect(await admitPaid(deps(), w.owner, tight, tight.defSnapshot.steps[0]!)).toBe(true);
    expect(tight.steps.draft!.openCalls ?? []).toEqual([]);
  });

  it('DENIAL: a workspace step is held at the price of the member\'s own model who pays for it', async () => {
    const scope = { organism: 'org-1', ws: 'ws-1', id: 'wf', version: 1, publishedBy: w.owner };
    expect(await boundOf(loopRun(1, {}, { scope } as never, { by: { owner: 'bob' } } as never))).toBeGreaterThanOrEqual(DEAR_ANSWER);
  });

  it('DENIAL: a call that may fall back is held at the dearest of its models', async () => {
    expect(await boundOf(loopRun(1, { role: 'falls' }))).toBeGreaterThanOrEqual(DEAR_ANSWER);
  });

  it('usage: the holder\'s own model and a named model keep their bounds, and a role whose model has no price goes alone', async () => {
    expect(await boundOf(loopRun(1))).toBeLessThan(DEAR_ANSWER / 2);
    const room = loopRun(DEAR_ANSWER / 2, { model: CHEAP });
    expect(await admitPaid(deps(), w.owner, room, room.defSnapshot.steps[0]!)).toBe(false);
    const alone = loopRun(1, { role: 'odd' });
    expect(await boundOf(alone)).toBeUndefined();
    expect(await admitPaid(deps(), w.owner, alone, alone.defSnapshot.steps[0]!)).toBe(false);
  });
});

describe('F-5a01849b73: the bound holds for any script', () => {
  const CHARS = 40_000;
  /** What `CHARS` characters cost at one token each: what a text in a script the model's tokenizer splits by character takes. */
  const TEXT = CHARS * IN_CHEAP / 1e6;

  it.each([['the prompt', '語'], ['the prompt', 'ж']])('DENIAL: %s in the script of "%s" is held at no less than one token a character', async (_what, letter) => {
    const empty = (await boundOf(loopRun(1, { prompt: '' })))!;
    expect((await boundOf(loopRun(1, { prompt: letter.repeat(CHARS) })))! - empty).toBeGreaterThanOrEqual(TEXT);
  });

  it('DENIAL: a record is counted in the form it is sent, indented', async () => {
    const value = Array.from({ length: 2000 }, (_, i) => ({ n: i }));
    await w.put('in.rows', value);
    const none = (await boundOf(loopRun(1, { input_keys: ['in.none'] })))!;
    const held = (await boundOf(loopRun(1, { input_keys: ['in.rows'] })))! - none;
    expect(held).toBeGreaterThanOrEqual(JSON.stringify(value, null, 2).length * IN_CHEAP / 1e6);
  });

  /** A sandbox run: what its steps write is behind the run's prefix, and the prompt record is the live one (coherence C5). */
  const inSandbox = (run: WorkflowRun): WorkflowRun => ({ ...run, mode: 'full-sandbox', keyPrefix: 'wf-test.b1.' });

  it('DENIAL: a sandbox run holds the prompt record\'s whole size, as a live run does', async () => {
    await w.put('prompts.letter', 'x'.repeat(CHARS));
    const byRecord = (): WorkflowRun => loopRun(1, { prompt: undefined, prompt_key: 'prompts.letter' });
    const live = (await boundOf(byRecord()))!;
    expect(live).toBeGreaterThanOrEqual(TEXT);
    expect(await boundOf(inSandbox(byRecord()))).toBe(live);
  });

  it('usage: a sandbox run\'s input_keys are counted from what its own steps wrote', async () => {
    await w.put('in.text', 'x'.repeat(CHARS));
    await w.put('wf-test.b1.in.text', 'short');
    expect((await boundOf(inSandbox(loopRun(1, { input_keys: ['in.text'] }))))!).toBeLessThan((await boundOf(loopRun(1, { input_keys: ['in.text'] })))! - TEXT / 2);
  });

  it('DENIAL: a judge call over a text in such a script is held at no less than one token a character', async () => {
    // Room for the answer and a quarter of the text, which was what the call was held at.
    const cap = OUTPUT * OUT_CHEAP / 1e6 + TEXT / 2;
    const run = loopRun(cap, {}, { llm: { approved: true } } as never, { success_signal: { kind: 'llm', key: 'x', ask: 'good?' } });
    expect((await admitJudgeCall(deps(), w.owner, run, 'good?', '語'.repeat(CHARS))).go).toBe(false);
    const roomy = loopRun(1, {}, { llm: { approved: true } } as never, { success_signal: { kind: 'llm', key: 'x', ask: 'good?' } });
    expect((await admitJudgeCall(deps(), w.owner, roomy, 'good?', '語'.repeat(CHARS))).go).toBe(true);
  });

  it('usage: the figure shown at save stays an average of four characters a token', () => {
    expect(priceOfCall(CHEAP, undefined, 4000, 0)).toBeCloseTo(1000 * IN_CHEAP / 1e6, 9);
    expect(NODE).toBe('n1');
  });
});
