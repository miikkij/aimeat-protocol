/**
 * @file option-prompts-open.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description openPrompts(): which of an agent's questions still wait for an answer. An agent may use a
 *   prompt id again, in another conversation or in the same one, and the answer names only that id, so
 *   the pairing decides whether a question the owner has not seen looks answered.
 * @usage pnpm exec vitest run test/unit/option-prompts-open.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { describe, expect, it } from 'vitest';
import { openPrompts } from '../../src/services/agent/option-prompts.js';
import type { AgentMessageRecord } from '../../src/storage/interface.js';

const at = (s: number) => new Date(Date.UTC(2026, 0, 1, 0, 0, s)).toISOString();
const base = (id: string, s: number, threadId: string) => ({
  id, threadId, agentGaii: 'helper#alice@node', senderGaii: 'x', content: '', status: 'pending', createdAt: at(s),
});
const q = (id: string, s: number, pid: string, thread = 't1') => ({
  ...base(id, s, thread), direction: 'outbound', metadata: { prompt: { promptId: pid, question: '?', options: ['a', 'b'], allowOther: true } },
}) as unknown as AgentMessageRecord;
const a = (id: string, s: number, pid: string, thread = 't1') => ({
  ...base(id, s, thread), direction: 'inbound', metadata: { promptAnswer: { promptId: pid, choice: 'a', isOther: false } },
}) as unknown as AgentMessageRecord;
const ids = (list: AgentMessageRecord[]) => list.map(m => m.id);

describe('openPrompts', () => {
  it('lists the unanswered questions oldest first, whatever the order they are read in', () => {
    const r = openPrompts([q('q3', 5, 'z'), a('a1', 3, 'x'), q('q2', 2, 'y'), q('q1', 1, 'x')]);
    expect(ids(r.open)).toEqual(['q2', 'q3']);
    expect(ids(r.answered)).toEqual(['q1']);
  });
  it('an answer closes the question of its own conversation when the id is used in two', () => {
    const r = openPrompts([q('q1', 1, 'x', 't1'), q('q2', 2, 'x', 't2'), a('a1', 3, 'x', 't1')]);
    expect(ids(r.open)).toEqual(['q2']);
  });
  it('an answer in a conversation of its own closes the newest question with that id', () => {
    const r = openPrompts([q('q1', 1, 'x', 't1'), q('q2', 2, 'x', 't2'), a('a1', 3, 'x', 't9')]);
    expect(ids(r.open)).toEqual(['q1']);
  });
  it('a second answer in a conversation whose question is answered leaves the other conversation\'s question open', () => {
    expect(ids(openPrompts([q('q1', 1, 'x', 't1'), q('q2', 2, 'x', 't2'), a('a1', 3, 'x', 't1'), a('a2', 4, 'x', 't1')]).open)).toEqual(['q2']);
  });
  it('a question asked after the answer under the same id is open', () => {
    expect(ids(openPrompts([q('q1', 1, 'x'), a('a1', 2, 'x'), q('q2', 3, 'x')]).open)).toEqual(['q2']);
  });
  it('a question asked again in its conversation takes the place of the first', () => {
    expect(ids(openPrompts([q('q1', 1, 'x'), q('q2', 2, 'x')]).open)).toEqual(['q2']);
  });
  it('a question and its answer of the same millisecond are one answered question', () => {
    expect(openPrompts([a('a1', 1, 'x'), q('q1', 1, 'x')]).open).toEqual([]);
  });
});
