/**
 * @file test/unit/help-content-risk.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of Ask someone who knows (services/help/questions.ts): a question, an
 *   answer and a kept answer that another account wrote carry `content_risk` for the person's AI in the
 *   inbox, the thread view and the search for kept answers, as the message itself does. Marks only: every
 *   word stays in the answer. The person in person, and the words of the person's own account, get no
 *   field.
 * @structure the world: dave asks and answers, bob and carol are the others · inbox · thread · find
 * @usage cd aimeat && pnpm exec vitest run test/unit/help-content-risk.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 6).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { HelpQuestionRecord, HelpRouteRecord } from '../../src/storage/types/help.js';
import { callerFromAuth } from '../../src/services/caller-context.js';
import { setParticipation } from '../../src/services/help-record/participants.js';
import { findHelp, listInbox, threadView } from '../../src/services/help/questions.js';
import { INJECTION, NODE, ghii, makeRiskWorld, type RiskWorld } from '../helpers/content-risk-world.js';

const at = new Date().toISOString();
const MARKED = { marked: true, use: 'prepare-only' };
type Row = Record<string, unknown> & { content_risk?: { marked: boolean; held?: unknown } };
let w: RiskWorld;

const ask = async (id: string, owner: string, more: Partial<HelpQuestionRecord> = {}): Promise<void> => {
  await w.storage.createHelpQuestion({
    id, ownerGhii: ghii(owner), askedBy: ghii(owner), subject: `Subject ${id}`, question: 'How do I file it?', tried: '', topics: ['Tax'], attachments: [],
    audience: 'people', state: 'open', answeredBy: null, answeredByAi: false, answer: '', thanks: '', rewardMorsels: 0, saved: false, savedConfirmedAt: null, stale: false,
    deadline: new Date(Date.now() + 86_400_000).toISOString(), remindedAt: null, closedAt: null, createdAt: at, updatedAt: at, version: 1, ...more,
  });
};
const route = async (questionId: string, helper: string, more: Partial<HelpRouteRecord> = {}): Promise<void> => {
  await w.storage.addHelpRoute({
    id: `r-${questionId}-${helper}`, questionId, helperGhii: ghii(helper), conversationId: `c-${questionId}-${helper}`, routedAt: at, outcome: 'pending', outcomeAt: null,
    referredTo: null, draft: null, answer: '', answeredByAi: false, keepAllowed: false, ...more,
  });
};
const person = () => callerFromAuth({ sub: 'dave', owner: 'dave', roles: ['owner'], scopes: [] }, NODE, w.storage);
const ai = () => callerFromAuth({ sub: `claude#${ghii('dave')}`, owner: 'dave', roles: ['agent'], scopes: ['help:ask', 'help:answer'] }, NODE, w.storage);
/** The data of an answer with every content_risk taken out: what the reader without marks gets. */
const bare = (v: unknown): unknown => JSON.parse(JSON.stringify(v, (k, x: unknown) => (k === 'content_risk' ? undefined : x)));
async function data<T>(r: Promise<{ ok: true; data: T } | { ok: false; code: string }>): Promise<T> {
  const got = await r;
  if (!got.ok) throw new Error(got.code);
  return got.data;
}

beforeEach(async () => {
  w = await makeRiskWorld({ helpEnabled: true, helpBoardEnabled: true, helpAudience: 'node' } as never);
  const on = await setParticipation(w.deps, person(), { helper: true, topics: ['Tax'] });
  expect(on.ok).toBe(true);
});
afterEach(() => { w.close(); });

describe('the inbox', () => {
  beforeEach(async () => {
    await ask('asked', 'bob', { question: INJECTION });
    await route('asked', 'dave');
    await ask('tried', 'bob', { tried: INJECTION });
    await route('tried', 'dave');
    await ask('listed', 'carol', { question: INJECTION, audience: 'board' });
    await ask('own', 'dave', { question: INJECTION, state: 'answered' });
    await route('own', 'bob', { outcome: 'answered', answer: INJECTION });
    await route('own', 'carol', { outcome: 'answered', answer: 'Use the form.' });
  });

  it('an AI gets the marks with each question and answer of another account, and every word', async () => {
    const got = await data(listInbox(w.deps, ai()));
    const asked = got.asked_of_me as Row[];
    expect(asked.map(q => q.question_id).sort()).toEqual(['asked', 'tried']);
    for (const q of asked) expect(q.content_risk, String(q.question_id)).toMatchObject(MARKED);
    expect((got.board as Row[])[0]!.content_risk).toMatchObject(MARKED);
    const [mine] = got.mine as Array<Row & { answers: Row[] }>;
    expect(mine!.content_risk).toBeUndefined();
    const answers = Object.fromEntries(mine!.answers.map(a => [String(a.helper), a]));
    expect(answers[ghii('bob')]!.content_risk).toMatchObject(MARKED);
    expect(answers[ghii('carol')]!.content_risk?.marked ?? false).toBe(false);
    // Marks only: nothing is held, and the words are the ones the person reads.
    expect(JSON.stringify(got)).not.toContain('"held"');
    expect(bare(got)).toEqual(bare(await data(listInbox(w.deps, person()))));
  });

  it('usage: the person in person gets the same inbox as before, with no field', async () => {
    const got = await data(listInbox(w.deps, person()));
    expect(got.asked_of_me).toHaveLength(2);
    expect(got.mine).toHaveLength(1);
    expect(got.board).toHaveLength(1);
    expect(JSON.stringify(got)).not.toContain('content_risk');
  });

  it('usage: an AI of a person with nothing in the inbox gets empty lists', async () => {
    const bobs = callerFromAuth({ sub: `claude#${ghii('alice')}`, owner: 'alice', roles: ['agent'], scopes: ['help:ask'] }, NODE, w.storage);
    expect(await data(listInbox(w.deps, bobs))).toMatchObject({ asked_of_me: [], mine: [], board: [] });
  });
});

describe('the view of one thread', () => {
  it('marks the question for the helper\'s AI and each answer for the asker\'s AI', async () => {
    await ask('asked', 'bob', { question: INJECTION });
    await route('asked', 'dave');
    await ask('own', 'dave', { question: INJECTION, state: 'answered' });
    await route('own', 'bob', { outcome: 'answered', answer: INJECTION });

    const helper = await data(threadView(w.deps, ai(), 'c-asked-dave')) as Row;
    expect(helper).toMatchObject({ role: 'helper', question: INJECTION, content_risk: MARKED });
    const asker = await data(threadView(w.deps, ai(), 'c-own-bob')) as Row & { answers: Row[] };
    expect(asker.content_risk).toBeUndefined();
    expect(asker.answers[0]).toMatchObject({ answer: INJECTION, content_risk: MARKED });
    for (const id of ['c-asked-dave', 'c-own-bob']) {
      const own = await data(threadView(w.deps, person(), id));
      expect(JSON.stringify(own)).not.toContain('content_risk');
      expect(bare(await data(threadView(w.deps, ai(), id)))).toEqual(bare(own));
    }
  });
});

describe('the kept answers', () => {
  const kept = (id: string, asker: string, helper: string | null) => ask(id, asker, { state: 'solved', saved: true, savedConfirmedAt: at, answeredBy: helper && ghii(helper), answer: INJECTION });

  it('carry the marks when anybody else wrote the question or the answer, also one whose helper\'s account is gone', async () => {
    await kept('others', 'bob', 'carol');
    await kept('answered', 'dave', 'carol');
    await kept('erased', 'dave', null);
    await kept('own', 'dave', 'dave');
    const rows = (await data(findHelp(w.deps, ai(), { topics: ['Tax'] }))).kept as unknown as Row[];
    expect(Object.fromEntries(rows.map(r => [r.id, r.content_risk?.marked ?? false]))).toEqual({ others: true, answered: true, erased: true, own: false });
    for (const r of rows) expect(r.answer).toBe(INJECTION);
    expect(JSON.stringify(await data(findHelp(w.deps, person(), { topics: ['Tax'] })))).not.toContain('content_risk');
  });
});
