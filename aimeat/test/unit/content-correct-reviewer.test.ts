/**
 * @file test/unit/content-correct-reviewer.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who reviewed a model's decision when its content classes were corrected (coherence review of
 *   portion 42, C2): an app by its own name, as POST /v1/ai/decisions/:id/review names it, so a later verdict
 *   replaces it; the person as themselves, above every later one of an agent or an app. The real code on a
 *   real SQLite storage; no model is called.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-correct-reviewer.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { correctFor } from '../../src/services/content/service.js';
import { getFacts, putFacts, sourceIdOf } from '../../src/services/content-record/facts-store.js';
import { reviewDecision } from '../../src/services/decide/service.js';
import { callerFromAuth, type CallerContext } from '../../src/services/caller-context.js';
import type { AiDecisionRow } from '../../src/storage/interface.js';
import type { ContentFacts } from '../../src/services/content-record/types.js';
import { makeRiskWorld, ghii, NODE, type RiskWorld } from '../helpers/content-risk-world.js';

const ALICE = ghii('alice');
const SCOUT = `scout#${ALICE}`;
const APP = 'bob/sorter.html';
const APP_NAME = `eco:sorter-html#${ALICE}`;
const AT = '2026-12-01T00:00:00.000Z';
const source = { kind: 'memory' as const, owner: ALICE, key: 'notes.d' };
const words = ['memory:read', 'memory:write'];
let w: RiskWorld;

const app = (): CallerContext => callerFromAuth({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: words }, NODE, w.storage);
const scout = (): CallerContext => callerFromAuth({ sub: SCOUT, owner: 'alice', roles: ['agent'], scopes: words }, NODE, w.storage);
const correct = (who: CallerContext, classes: string[], appRef?: string) => correctFor(w.deps, who, { source, classes }, appRef);
const review = async () => (await w.storage.getAiDecision('dec-1'))!.record.review!;

beforeEach(async () => {
  w = await makeRiskWorld();
  await w.put(ALICE, 'notes.d', 'An ordinary note.', { visibility: 'owner' });
  await w.storage.createAiDecision({
    id: 'dec-1', ownerGhii: ALICE, principal: ALICE, appId: 'contentclass', subject: 'contentclass:x', cacheKey: 'k', model: 'm', createdAt: AT,
    rule: null, ruleVersion: null, outcome: null, keyScope: 'node', provider: 'p', providerKind: 'hosted',
    record: {
      spec: 'aimeat.decision/v1', model: 'm', provider: 'p', questions: {}, answers: {}, thresholds: null, gates: null, subject: 'contentclass:x',
      stateHash: 'sha256:x', scrub: { removed: {}, total: 0 }, usage: { inputTokens: 1, costUsd: 0 }, requestId: null, keyScope: 'node',
    },
  } as unknown as AiDecisionRow);
  await putFacts(w.deps, { principal: ALICE, ownerGhii: ALICE, scopes: [], roles: ['owner'] }, {
    source, sourceId: sourceIdOf(source), stages: {}, readFrom: 'sha256:x', updatedAt: AT,
    technical: { kind: 'text', size: 5, mimeType: 'text/plain', contentHash: 'sha256:x' },
    classes: [{ id: 'invoice', confidence: 0.9, by: 'model', decisionId: 'dec-1' }],
  } as unknown as ContentFacts);
});
afterEach(() => { w.close(); });

describe('the review a correction records on the model\'s decision', () => {
  it('names the app that corrected, and a later verdict of an agent is in force after it', async () => {
    await correct(app(), ['receipt'], APP);
    expect(await review()).toMatchObject({ outcome: 'overridden', by: APP_NAME, override: { classes: ['receipt'] } });
    await reviewDecision(w.storage, ALICE, { principal: SCOUT, inPerson: false }, 'dec-1', { outcome: 'confirmed' });
    expect(await review()).toMatchObject({ outcome: 'confirmed', by: SCOUT, history: [{ outcome: 'overridden', by: APP_NAME }] });
  });

  it('use kept: the app\'s correction itself is stored as before, under the person whose app it is', async () => {
    const out = await correct(app(), ['receipt'], APP);
    expect(out.facts.classes).toEqual([{ id: 'receipt', confidence: 1, by: 'owner' }]);
    expect((await getFacts(w.storage, ALICE, sourceIdOf(source)))!.corrected?.classes?.by).toBe(ALICE);
  });

  it('use kept: the person\'s own correction is the person\'s, and stands above a later verdict of an app', async () => {
    await correct(w.decider('alice'), ['receipt']);
    expect(await review()).toMatchObject({ outcome: 'overridden', by: ALICE });
    await reviewDecision(w.storage, ALICE, { principal: APP_NAME, inPerson: false }, 'dec-1', { outcome: 'confirmed' });
    expect(await review()).toMatchObject({ outcome: 'overridden', by: ALICE });
  });

  it('use kept: an agent\'s correction names the agent', async () => {
    await correct(scout(), ['receipt']);
    expect(await review()).toMatchObject({ outcome: 'overridden', by: SCOUT });
  });
});
