/**
 * @file test/unit/content-proposal-app-name.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's approval rule for a proposed content class, asked from an inspection an app
 *   started: the decision counts under the app and asks its data map, as the app's other decisions do, and
 *   a review of it works as before (coherence review of portion 42, C1). The real decision service on a
 *   real SQLite storage; only the providers are replaced.
 * @usage cd aimeat && pnpm exec vitest run test/unit/content-proposal-app-name.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});

import { aiUnitNode, chatAnswer, jsonAnswer, onNodeKey, providerNet, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import { correctFor, inspectFor } from '../../src/services/content/service.js';
import { listProposals } from '../../src/services/content-record/classes.js';
import { putRule } from '../../src/services/decide/rules.js';
import { getDecision, reviewDecision } from '../../src/services/decide/service.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { appDataMapKey, DATA_MAP_SPEC } from '../../src/services/data-map-record/data-map-types.js';
import type { AiDecisionRow } from '../../src/storage/interface.js';

const NODE = 'aimeat-proposal-app';
const ALICE = `alice@${NODE}`;
const BOB = `bob@${NODE}`;
const APP = 'bob/sorter.html';
const APP_NAME = `eco:sorter-html#${ALICE}`;
const PROPOSED = { id: 'weekly-sheet', label: { fi: 'Viikkolista', en: 'Weekly sheet', es: 'Hoja' }, describe: 'A weekly sheet of numbers.', type: 'schema:Report', properties: [], why: 'There are many.',
  // What an extraction of the same item answers: a fact its class has no property for.
  _confidence: 0.9, _newProperties: [{ name: 'shelf_code', type: 'string', describe: 'Where the paper is kept.' }] };
const RULE = {
  title: 'A new class', decides: 'whether a proposed content class is taken', sends: [], questions: { worth: { type: 'noul', instructions: 'Is it worth a class?' } },
  thresholds: { worth: 0.5 }, bands: { act: 0.8, ask: 0.5 }, use: 'app', gate: false, sample: null,
};
let node: AiUnitNode;

/** No class fits the item, one is proposed, and the owner's rule says yes. */
function answerOf(call: SentCall): Response {
  const questions = call.body.questions as Record<string, unknown> | undefined;
  if (!questions) return chatAnswer(JSON.stringify(PROPOSED), { prompt_tokens: 10, completion_tokens: 2, total_tokens: 12 }, 'openai/gpt-4o');
  const answers = Object.fromEntries(Object.keys(questions).map((id) => [id, { type: 'noul', noul: id === 'worth' ? 0.95 : 0.05 }]));
  return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
}
const dataMap = (to: string) => node.record(appDataMapKey('sorter'), {
  spec: DATA_MAP_SPEC, what: 'Files', usedFor: 'Sorting files', form: 'one-person', arrangement: 'In the account.', machinery: [], held: [],
  elsewhere: [], source: 'declared', at: '2026-12-23', leaves: [{ what: 'the scrubbed text', to, recallable: false }],
}, BOB);

beforeEach(async () => {
  providerNet.reset();
  providerNet.answer = answerOf;
  node = await aiUnitNode({
    nodeId: NODE, settings: null,
    config: onNodeKey(50, {
      encryptionKey: 'ab'.repeat(32), decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
      decidePricePerMtok: 1, decideCacheHours: 0, decideRequestsPerMinute: 1000, contentClassMode: 'on', contentRiskMode: 'off', classificationMode: 'off',
    } as never),
  });
  const now = new Date().toISOString();
  await node.storage.createApp({
    ownerGaii: BOB, ownerName: 'bob', filename: 'sorter.html', versionNumber: 1, manifest: { name: 'Sorter', description: 'An app.' } as never,
    access: 'public', mimeType: 'text/html', size: 4, data: Buffer.from('page'), createdAt: now,
  });
  await dataMap('TypeSafe (decision model)');
  await node.record('openrouter.settings', { daily_budget_usd: 50 });
  await node.record('contentclass.settings', { v: 1, approval: 'rule', approvalRule: 'new-class' });
  await putRule(node.storage, node.config, ALICE, 'new-class', RULE as never);
  const text = 'An ordinary report of the week, with the numbers of the shop and the plan for the next one.';
  await node.storage.createStorageFile({
    key: 'a.txt', ownerGaii: ALICE, visibility: 'private', mimeType: 'text/plain', size: text.length, tags: [], data: Buffer.from(text), createdAt: now,
  } as never);
});
afterEach(() => node.close());

const inspect = (stages: string[]) => inspectFor({ storage: node.storage, config: node.config },
  callerFromAuth({ sub: ALICE, owner: 'alice', roles: ['app'], scopes: ['storage:read', 'memory:read', 'ai:use'] }, NODE, node.storage),
  { source: { kind: 'file', key: 'a.txt' }, stages, force: true }, APP);
const decisions = async (): Promise<AiDecisionRow[]> => (await node.storage.listAiDecisions({ ownerGhii: ALICE })).items;
const ruled = async (): Promise<AiDecisionRow> => (await decisions()).find((d) => d.rule === 'new-class')!;

describe('the owner\'s approval rule in an inspection an app started', () => {
  it('counts under the app, as the classification of the same inspection does', async () => {
    await inspect(['technical', 'classify', 'propose']);
    expect((await listProposals(node.storage, ALICE)).map((p) => [p.classId, p.status, p.decidedBy])).toEqual([['weekly-sheet', 'approved', 'rule:new-class']]);
    expect((await decisions()).map((d) => [d.rule, d.appId]).sort()).toEqual([[null, 'bob/sorter'], ['new-class', 'bob/sorter']]);
  });

  it('use kept: the person, an agent of theirs and the app each review the decision', async () => {
    await inspect(['technical', 'classify', 'propose']);
    const { id, principal } = await ruled();
    expect(principal).toBe(ALICE);
    for (const by of [APP_NAME, `scout#${ALICE}`, ALICE]) {
      await reviewDecision(node.storage, ALICE, { principal: by, inPerson: by === ALICE }, id, { outcome: 'confirmed' });
      expect((await getDecision(node.storage, ALICE, id))!.record.review).toMatchObject({ outcome: 'confirmed', by });
    }
  });

  describe('from an extraction, which asks no other decision', () => {
    const alice = () => callerFromAuth({ sub: 'alice', owner: 'alice', roles: ['owner'], scopes: [] }, NODE, node.storage);
    const deps = () => ({ storage: node.storage, config: node.config });
    beforeEach(async () => {
      await inspect(['technical']);
      await correctFor(deps(), alice(), { source: { kind: 'file', key: 'a.txt' }, classes: ['invoice'] });
      providerNet.sent = [];
    });
    const outcome = async () => ({
      asked: providerNet.sent.filter((c) => c.body.questions).length,
      proposals: (await listProposals(node.storage, ALICE)).map((p) => [p.kind, p.classId, p.status]),
    });

    it('an app whose data map does not name the decision provider does not reach it, and the proposal waits for the owner', async () => {
      await dataMap('a mail service');
      await inspect(['extract', 'propose']);
      expect(await outcome()).toEqual({ asked: 0, proposals: [['properties', 'invoice', 'pending']] });
    });

    it('use kept: an app whose data map names it has the rule asked', async () => {
      await inspect(['extract', 'propose']);
      expect(await outcome()).toEqual({ asked: 1, proposals: [['properties', 'invoice', 'approved']] });
    });

    it('use kept: the person\'s own inspection asks the rule without any app\'s data map', async () => {
      await dataMap('a mail service');
      await putRule(node.storage, node.config, ALICE, 'new-class', { ...RULE, use: 'both' } as never);
      await inspectFor(deps(), alice(), { source: { kind: 'file', key: 'a.txt' }, stages: ['extract', 'propose'], force: true });
      expect(await outcome()).toEqual({ asked: 1, proposals: [['properties', 'invoice', 'approved']] });
      expect((await ruled()).appId).toBe('contentclass');
    });
  });
});
