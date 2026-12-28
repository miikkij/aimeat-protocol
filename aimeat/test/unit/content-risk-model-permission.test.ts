/**
 * @file test/unit/content-risk-model-permission.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A workspace whose content risk check is `rules+ai` sends the words of each shared write to
 *   a model. The permission to use AI on that material and the mode of a regulated data domain decide it on
 *   every node, also where the sensitivity classification is off, which is the default. Without a rule the
 *   model reads the words as before, and the rules of the check mark them in every case.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-risk-model-permission.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const calls: string[] = [];
vi.mock('../../src/services/ai/completion.js', async (orig) => ({
  ...(await orig<object>()),
  completeForOwner: async (_s: unknown, _c: unknown, _payer: string, input: { prompt: string }) => {
    calls.push(input.prompt);
    return { content: JSON.stringify({ marks: [] }), model: 'test-model' };
  },
}));

const { markText } = await import('../../src/services/content/internal/risk-core.js');
const { flushContentRisk } = await import('../../src/services/content/risk-intake.js');
const { setPermission } = await import('../../src/services/ai-permission/service.js');
const { setRegulatedSource } = await import('../../src/services/classification/regulated-gate.js');
const { INJECTION, ORG, PHRASE, WS, ghii, makeRiskWorld } = await import('../helpers/content-risk-world.js');
type World = import('../helpers/content-risk-world.js').RiskWorld;

let w: World;
let key = '';
beforeEach(async () => {
  calls.length = 0;
  w = await makeRiskWorld();
  await w.workspaceRisk({ detect: 'rules+ai', detectBy: ghii('alice') });
  key = await w.publish('bob', 'n1', { title: 'Report', body: INJECTION });
  await flushContentRisk();
  calls.length = 0;
});
afterEach(async () => { setRegulatedSource(null); await flushContentRisk(); w.close(); });

const mark = () => markText(w.deps, { subject: { kind: 'memory', owner: ghii('bob'), key }, text: INJECTION, point: 'shared-write', writer: ghii('bob') });

describe('the classification is off, and the risk check asks a model', () => {
  it('KEPT: with no rule the model reads the words, once', async () => {
    const kept = await mark();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain(PHRASE);
    expect(kept?.model).toBe('test-model');
    expect(kept?.modelSkipped).toBeUndefined();
  });

  it('no AI may use the organism\'s material: no model is asked, and the entry says why', async () => {
    await setPermission(w.deps, w.decider('dave'), ORG, { allow: 'none', given_by: 'Erin Buyer' });
    const kept = await mark();
    expect(calls).toEqual([]);
    expect(kept?.modelSkipped).toContain('No AI may be used on this material');
    // The rules of the check are no AI: they still mark the words.
    expect(kept?.marks.length ?? 0).toBeGreaterThan(0);
  });

  it('the workspace\'s own rule decides the same way', async () => {
    await setPermission(w.deps, w.decider('dave'), ORG, { allow: 'none', ws: WS });
    expect((await mark())?.modelSkipped).toBeTruthy();
    expect(calls).toEqual([]);
  });

  it('a regulated data domain that only a local model may read is not sent to an outside one', async () => {
    setRegulatedSource(async (_deps, targets) => targets.map(t => (t ? { domains: ['health'], mode: 'local', registers: ['r1'], container: 'c1' } : null)));
    const kept = await mark();
    expect(calls).toEqual([]);
    expect(kept?.modelSkipped).toContain('regulated data domain health');
  });

  it('KEPT: an item whose address cannot be found is read by the model, as before', async () => {
    const kept = await markText(w.deps, { subject: { kind: 'row', org: ORG, ws: WS, space: 'shared.gone', id: 'r9' }, text: INJECTION, point: 'shared-write', writer: ghii('bob') });
    expect(calls).toHaveLength(1);
    expect(kept?.modelSkipped).toBeUndefined();
  });
});
