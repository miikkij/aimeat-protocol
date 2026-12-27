/**
 * @file test/unit/compliance-integrity-answers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Security review portion 52: whether an EU AI Act question is answered.
 *     F-95aec2a29d  an answer the question set does not know
 *     C4            the register, the owner's check and the data map's list give one answer (coherence
 *                   review, decision 4)
 * @usage pnpm vitest run test/unit/compliance-integrity-answers.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52).
 */
import { beforeEach, describe, expect, it } from 'vitest';
import {
  classifyUseCase, effectiveQuestionnaire, readUseCases, writeUseCases, type ComplianceQuestionnaire, type ComplianceUseCase,
} from '../../src/services/compliance-record/register.js';
import { patchUseCase } from '../../src/services/compliance/usecase-patch.js';
import { savedAnswersOf } from '../../src/services/compliance/usecase-answers.js';
import { replaceUseCases } from '../../src/services/compliance/usecase-write.js';
import { draftRegisterFromActivity } from '../../src/services/compliance/draft.js';
import { appCompliance } from '../../src/services/app/internal/compliance-check.js';
import { readProgramMap } from '../../src/services/compliance/data-map-access.js';
import { NODE, addApp, dataMap, node, putMap, row, type TestNode } from './compliance-integrity-fixture.js';

let n: TestNode;
let set: ComplianceQuestionnaire;
/** Every question answered as its type asks: no to each, and the last option of a choice. */
const settled = (): Record<string, unknown> => Object.fromEntries(set.questions.map(q => [q.id, q.type === 'boolean' ? false : q.options!.at(-1)!.value]));
const useCase = (answers: Record<string, unknown>, over: Partial<ComplianceUseCase> = {}): ComplianceUseCase => ({
  id: 'uc-1', title: 'Shop', answers, answerSources: Object.fromEntries(Object.keys(answers).map(q => [q, 'human' as const])), ...over,
});
const op = { by: `op@${NODE}`, forSomeone: false };

beforeEach(async () => {
  n = await node();
  set = await effectiveQuestionnaire(n.storage, NODE);
});

describe('an answer the question set does not know (F-95aec2a29d)', () => {
  it('leaves the question open, and the use without a class', () => {
    expect(classifyUseCase(useCase(settled()), set).unanswered).toEqual([]);
    for (const wrong of ['yes', 'Yes', 'maybe', 1, ['true']]) {
      const v = classifyUseCase(useCase({ ...settled(), 'q-social-scoring': wrong }), set);
      expect([wrong, v.class, v.unanswered]).toEqual([wrong, 'unclassified', ['q-social-scoring']]);
    }
    const area = classifyUseCase(useCase({ ...settled(), 'q-annex3-area': 'an-option-taken-out' }), set);
    expect(area.class).toBe('unclassified');
    expect(area.unanswered).toContain('q-annex3-area');
  });

  it('a yes or a no in words is stored as true and false; another word is stored and named in the answer', async () => {
    const answers = { ...settled(), 'q-social-scoring': 'Yes', 'q-interacts-with-people': 'no', 'q-publishes-publicly': 'perhaps' };
    const out = await replaceUseCases(n.deps, { usecases: [useCase(answers)] }, op);
    expect(out.usecases[0]!.answers).toMatchObject({ 'q-social-scoring': true, 'q-interacts-with-people': false, 'q-publishes-publicly': 'perhaps' });
    expect(out.unknown_answers).toEqual([{ usecase_id: 'uc-1', question: 'q-publishes-publicly', value: 'perhaps', accepted: ['true', 'false'] }]);
    // Fixing it one answer at a time says the same.
    const still = await patchUseCase(n.storage, n.config, { id: 'uc-1', by: op.by, set: { answers: { 'q-publishes-publicly': 'sometimes' }, answerSources: { 'q-publishes-publicly': 'human' } } });
    expect(still.unknown_answers).toEqual([{ usecase_id: 'uc-1', question: 'q-publishes-publicly', value: 'sometimes', accepted: ['true', 'false'] }]);
    expect(still.risk!.unanswered).toEqual(['q-publishes-publicly']);
    const fixed = await patchUseCase(n.storage, n.config, { id: 'uc-1', by: op.by, set: { answers: { 'q-publishes-publicly': 'NO' }, answerSources: { 'q-publishes-publicly': 'human' } } });
    expect(fixed.unknown_answers).toBeUndefined();
    expect((await readUseCases(n.storage, NODE))[0]!.answers).toMatchObject({ 'q-publishes-publicly': false });
  });

  it('an answer that was stored before stays as it was stored', async () => {
    await writeUseCases(n.storage, NODE, [useCase({ ...settled(), 'q-social-scoring': 'yes' })], op.by);
    const [stored] = await readUseCases(n.storage, NODE);
    await replaceUseCases(n.deps, { usecases: [stored!, useCase(settled(), { id: 'uc-2' })] }, op);
    expect((await readUseCases(n.storage, NODE))[0]).toEqual(stored);
  });

  it('true, false, their text and a listed option count as before', () => {
    const v = classifyUseCase(useCase({ ...settled(), 'q-social-scoring': 'true', 'q-interacts-with-people': 'false' }), set);
    expect(v.unanswered).toEqual([]);
    expect(v.reasons.map(r => r.questionId)).toContain('q-social-scoring');
  });
});

describe('every read of an app\'s open questions (C4)', () => {
  const ref = 'alice/shop.html';
  const at = new Date().toISOString();
  // As the endpoints describe the owner: a member of this node, without which nobody is an app's owner.
  const alice = { ownerName: 'alice', principal: `alice@${NODE}`, roles: ['owner'], member: true, readsDataProducts: true };
  const maker = (answers: Record<string, unknown>) => putMap(n.storage, 'alice', 'shop', dataMap([row({ personalData: 'no' })], { machinery: ['ai-generation'], aiAct: { answers } }));
  const ownerCheck = async (): Promise<number> => {
    const rec = (await n.storage.listApps({ limit: 10, adminView: true })).apps.find(a => a.filename === 'shop.html')!;
    return (await appCompliance(n.deps, rec as never)).matters.find(m => m.id === 'ai_act')?.facts.open ?? 0;
  };
  const mapList = async (): Promise<string[]> => ((await readProgramMap(n.storage, n.config, alice as never, ref, at)) as any).aiAct.unanswered;
  beforeEach(async () => { await addApp(n.storage, 'alice', 'shop.html', {}, { aiPosture: { usesAi: true, generates: ['text'] } }); });

  it('the answers saved in the register close them for the app\'s owner too', async () => {
    await maker({});
    expect(await ownerCheck()).toBeGreaterThan(0);
    await writeUseCases(n.storage, NODE, [useCase(settled(), { apps: [ref] })], op.by);
    expect(await ownerCheck()).toBe(0);
    expect(await mapList()).toEqual([]);
  });

  it('an answer in the map that does not fit its question is still open, for the owner and in the draft', async () => {
    await maker({ 'q-annex3-area': 'none', 'q-interacts-with-people': 'yes', 'q-publishes-publicly': false });
    expect(await mapList()).toEqual(['q-interacts-with-people']);
    expect(await ownerCheck()).toBe(1);
    const drafted = (await draftRegisterFromActivity(n.storage, n.config)).usecases.find(u => u.apps?.includes(ref));
    expect(drafted!.answers).not.toHaveProperty('q-interacts-with-people');
    await maker({ 'q-annex3-area': 'none', 'q-interacts-with-people': true, 'q-publishes-publicly': false });
    expect([await mapList(), await ownerCheck()]).toEqual([[], 0]);
  });

  it('the map of a public app shows the register\'s answers to its owner, their agent and the operator, and nothing of them to another reader', async () => {
    await maker({});
    const caller = (name: string, sub = `${name}@${NODE}`, roles = ['owner'], scopes: string[] = []) => ({
      ownerName: name, principal: sub, roles, scopes, member: true, auth: { sub, owner: name, roles, scopes },
    });
    const readers: Record<string, unknown> = {
      visitor: null, bob: caller('bob'), operatorsAgent: caller('op', `claude#op@${NODE}`, ['agent'], ['memory:read']),
      owner: caller('alice'), ownersAgent: caller('alice', `claude#alice@${NODE}`, ['agent'], ['memory:read']),
      operator: caller('op', undefined, ['owner', 'operator']), operatorsReader: caller('op', `reader#op@${NODE}`, ['agent'], ['compliance:read']),
    };
    const seen = async (): Promise<Record<string, unknown>> => Object.fromEntries(await Promise.all(Object.entries(readers).map(async ([who, c]) => {
      const { asked, unanswered } = ((await readProgramMap(n.storage, n.config, c as never, ref, at)) as any).aiAct;
      return [who, { asked, unanswered }];
    })));
    const before = await seen();
    await writeUseCases(n.storage, NODE, [useCase({ 'q-annex3-area': 'employment' }, { apps: [ref] })], op.by);
    const after = await seen();
    for (const who of ['visitor', 'bob', 'operatorsAgent']) expect([who, after[who]]).toEqual([who, before[who]]);
    for (const who of ['owner', 'ownersAgent', 'operator', 'operatorsReader']) {
      expect([who, (after[who] as any).unanswered.includes('q-annex3-area')]).toEqual([who, false]);
      expect((after[who] as any).asked.length).toBeGreaterThan((before[who] as any).asked.length);
    }
  });

  it('an entry of another app in other letter case gives this app no answers; without that app it still does', async () => {
    await writeUseCases(n.storage, NODE, [useCase({ 'q-annex3-area': 'none' }, { apps: ['alice/Shop.html'] })], op.by);
    const register = [useCase({ 'q-annex3-area': 'none' }, { apps: ['alice/Shop.html'] })];
    const real = n.storage.getMemory.bind(n.storage);
    // The register holds the name as an older write left it, not as withStoredAppNames would store it now.
    n.storage.getMemory = async (o: string, k: string) => {
      const rec = await real(o, k);
      return k === 'compliance.usecases' && rec ? { ...rec, value: { ...(rec.value as object), usecases: register } } as typeof rec : rec;
    };
    expect(await savedAnswersOf(n.storage, NODE, ref)).toEqual({ 'q-annex3-area': 'none' });
    await addApp(n.storage, 'alice', 'Shop.html');
    expect(await savedAnswersOf(n.storage, NODE, ref)).toEqual({});
    expect(await savedAnswersOf(n.storage, NODE, 'alice/Shop.html')).toEqual({ 'q-annex3-area': 'none' });
  });
});
