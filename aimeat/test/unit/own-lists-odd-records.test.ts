/**
 * @file test/unit/own-lists-odd-records.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The lists an account reads from its own memory keep working when one record there has
 *   another form: chat conversations, decision rules, rule proposals and runs, and the AI spend with an
 *   agent's daily cap. The odd row is left out or reads incomplete, the others are there as before.
 * @usage cd aimeat && pnpm exec vitest run test/unit/own-lists-odd-records.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-11).
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { aiUnitNode, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { appendTurn, archiveOverflow, createThread, listThreads, readThread } from '../../src/services/chat/threads.js';
import { declineRuleProposal, getRule, listRuleProposals, listRules, proposeRule, putRule } from '../../src/services/decide/rules.js';
import { getDecideRun, listDecideRuns, resumeDecideRun } from '../../src/services/decide/runs.js';
import { getUsageHistory } from '../../src/services/ai/usage-history.js';
import { agentCapRefusal } from '../../src/services/ai/agent-keys.js';
import { todayKey } from '../../src/services/ai/usage-record.js';

const ODD: unknown[] = [null, 5, 'text', [], {}, [null]];
const WORDS = '我能吞下玻璃而不傷身體 مرحبا 👩‍👩‍👧‍👦 𝄞';
const T1 = '2026-12-01T10:00:00.000Z';
const T2 = '2026-12-02T10:00:00.000Z';

let node: AiUnitNode;
let n = 0;
beforeEach(async () => { node = await aiUnitNode({ nodeId: `aimeat-own-lists-${n++}` }); });
afterEach(() => node.close());
const odd = async (prefix: string) => { for (const [i, v] of ODD.entries()) await node.record(`${prefix}odd${i}`, v); };

describe('chat conversations', () => {
  const thread = (id: string, over: Record<string, unknown> = {}) => ({ id, title: `T ${id}`, createdAt: T1, updatedAt: T1, turns: [{ role: 'user', text: WORDS, at: T1 }], ...over });

  it('are listed newest first beside records of another form', async () => {
    await odd('chat.thread.');
    await node.record('chat.thread.a', thread('a', { later_field: 1 }));
    await node.record('chat.thread.b', thread('b', { updatedAt: 5, title: { a: 1 }, turns: 'x' }));
    await node.record('chat.thread.c', thread('c', { updatedAt: T2, turns: [null, 5, { role: 'agent' }, { role: 'agent', text: WORDS, at: T2, tools: 'x', cards: [null, { kind: 'app', title: 'A' }] }] }));
    const list = await listThreads(node.storage, node.owner);
    expect(list.map(t => t.id)).toEqual(['c', 'a', 'b']);
    expect(list[1]).toEqual(thread('a', { later_field: 1 }));
    expect(list[2]).toMatchObject({ title: 'New chat', turns: [] });
    expect(list[0].turns).toEqual([{ role: 'agent', text: WORDS, at: T2, cards: [{ kind: 'app', title: 'A' }] }]);
  });

  it('take a new turn, and one that is no conversation is absent', async () => {
    await node.record('chat.thread.b', thread('b', { turns: 'x', updatedAt: null }));
    await node.record('chat.thread.x', 'text');
    expect(await readThread(node.storage, node.owner, 'x')).toBeNull();
    expect((await appendTurn(node.storage, node.owner, 'b', { role: 'user', text: WORDS, at: T2 }))?.turns).toEqual([{ role: 'user', text: WORDS, at: T2 }]);
  });

  it('roll into the archive as they were stored, past an archive of another form', async () => {
    const old = thread('old', { updatedAt: 7, createdAt: T1, turns: [{ note: 'kept' }, { role: 'user', text: WORDS, at: T1 }] });
    await node.record('chat.thread.old', old);
    await node.record('chat.archive.2026-12', { threads: 'mine' });
    await createThread(node.storage, { ...node.config, chatMaxLiveThreads: 50 }, node.owner);
    expect(await archiveOverflow(node.storage, { ...node.config, chatMaxLiveThreads: 1 }, node.owner)).toBe(1);
    expect((await node.storage.getMemory(node.owner, 'chat.archive.2026-12'))?.value).toEqual({ threads: 'mine' });
    expect((await node.storage.getMemory(node.owner, 'chat.archive.2026-12.2'))?.value).toEqual({ threads: [old] });
  });
});

const RULE = (id: string) => ({
  id, title: `Rule ${WORDS} ${id}`, decides: 'whether the reply is sent without a person reading it', sends: ['text'],
  questions: { fine: { type: 'noul', instructions: 'Is this reply fine to send?' } }, thresholds: { fine: 0.5 }, bands: { act: 0.8, ask: 0.5 }, use: 'both', gate: true,
});

describe('decision rules, proposals and runs', () => {
  it('the rules are listed beside records of another form', async () => {
    await odd('decide.rules.');
    await putRule(node.storage, node.config, node.owner, 'good', RULE('good'));
    const stored = await node.storage.getMemory(node.owner, 'decide.rules.good');
    if (!stored) throw new Error('the prefix of a rule is another one');
    await node.record('decide.rules.untitled', { ...(stored.value as object), id: 'untitled', title: { a: 1 } });
    expect((await listRules(node.storage, node.owner)).map(r => [r.id, r.title])).toEqual([['good', RULE('good').title], ['untitled', 'untitled']]);
    expect((await getRule(node.storage, node.owner, 'good'))?.questions).toMatchObject(RULE('good').questions);
  });

  it('the proposals are listed newest first beside records of another form, and one is settled', async () => {
    const { proposal } = await proposeRule(node.storage, node.config, node.owner, `bot#${node.owner}`, { rule: RULE('one'), reason: `Because of this: ${WORDS}` });
    const key = (await node.storage.listMemoryMeta(node.owner, { prefix: 'decide.' })).map(r => r.key).find(k => k.endsWith(proposal.id))!;
    const prefix = key.slice(0, -proposal.id.length);
    await odd(prefix);
    await node.record(`${prefix}p2`, { ...proposal, id: 'p2', proposed_at: 5, reason: null, item_id: { a: 1 } });
    await node.record(`${prefix}p3`, { ...proposal, id: 'p3', rule: 'x' });
    expect((await listRuleProposals(node.storage, node.owner)).map(p => p.id)).toEqual([proposal.id, 'p2']);
    expect(await declineRuleProposal(node.storage, node.owner, 'p2')).toBe(true);
    expect(await declineRuleProposal(node.storage, node.owner, proposal.id)).toBe(true);
  });

  it('the runs are listed newest first beside records of another form, and one opens', async () => {
    const run = (id: string, over: Record<string, unknown> = {}) => ({
      id, state: 'done', questions: {}, items: [{ subject: WORDS }], source: 'items', fields: null, gates: null, thresholds: null, names: [],
      results: { [WORDS]: { decision_id: 'd1' } }, counts: { total: 1, done: 1, failed: 0, pending: 0 }, cost_usd: 0.1, principal: node.owner, app_id: null, created_at: T1, updated_at: T1, ...over,
    });
    await odd('decide.runs.');
    await node.record('decide.runs.a', run('a'));
    await node.record('decide.runs.b', run('b', { created_at: 5, results: { x: null, y: { decision_id: 'd' } }, items: [null, { subject: 'y' }], counts: 'x' }));
    await node.record('decide.runs.c', run('c', { created_at: T2, items: 'x', results: null }));
    const { runs } = await listDecideRuns(node.storage, node.owner);
    expect(runs.map(r => r.id)).toEqual(['c', 'a', 'b']);
    expect(await getDecideRun(node.storage, node.owner, 'a')).toEqual(run('a'));
    expect(await getDecideRun(node.storage, node.owner, 'b')).toMatchObject({ results: { y: { decision_id: 'd' } }, items: [{ subject: 'y' }] });
    expect(await getDecideRun(node.storage, node.owner, 'odd2')).toBeNull();
    expect(await resumeDecideRun(node.storage, node.config, { gaii: node.owner, principal: node.owner, isOwner: true } as never, 'b')).toMatchObject({ id: 'b', state: 'done' });
  });
});

describe('the AI spend', () => {
  const day = (back: number) => new Date(Date.now() - back * 86_400_000).toISOString().slice(0, 10);
  const spend = (date: string, usd: number) => ({
    date, total_cost_usd: usd, total_calls: 2, total_tokens: 10, per_app: { 'game.html': { cost_usd: usd, calls: 2, tokens: 10 } }, updated_at: T1,
  });

  it('is summed from the days that can be read', async () => {
    const prefix = `ai-usage.${node.owner}.`;
    await odd(prefix);
    await node.record(`${prefix}${day(0)}`, spend(day(0), 1));
    await node.record(`${prefix}${day(1)}`, { ...spend(day(1), 2), total_tokens: '10', total_calls: { a: 1 }, per_app: { [WORDS]: { cost_usd: '9', calls: 1, tokens: 1 }, bad: null } });
    await node.record(`${prefix}text`, { ...spend('yesterday', 100) });
    const h = await getUsageHistory(node.storage, node.owner, 30);
    expect(h.days.map(d => d.date)).toEqual([day(1), day(0)]);
    expect(h.windows.d7).toMatchObject({ cost_usd: 3, tokens: 10, calls: 2 });
    expect(h.windows.d7.per_app[WORDS]).toMatchObject({ cost_usd: 0, calls: 1, tokens: 1 });
    expect(h.windows.d1).toMatchObject({ cost_usd: 1, tokens: 10, calls: 2 });
  });

  it('an agent\'s cap reads an amount that is no amount as nothing, and still stops at the cap', async () => {
    await node.record('openrouter.settings', { agent_quotas: { bot: { daily_usd: 1 } } });
    const key = `ai-usage.${node.owner}.${todayKey()}`;
    for (const bad of [{ cost_usd: '5', calls: 'x' }, 'x', null, { cost_usd: { a: 1 }, calls: 1 }]) {
      await node.record(key, { ...spend(todayKey(), 0), per_agent: { bot: bad } });
      expect(await agentCapRefusal(node.storage, node.owner, 'bot')).toBeNull();
    }
    await node.record(key, { ...spend(todayKey(), 5), per_agent: { bot: { cost_usd: 5, calls: 1, tokens: 1 } } });
    expect(await agentCapRefusal(node.storage, node.owner, 'bot')).toContain('Daily AI cap for agent "bot"');
  });
});
