/**
 * @file test/unit/model-answer-forms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A model's answer that is JSON and no object: the message triage and the record fill say
 *   "try again" (PARSE_ERROR, 502), and a spoken reply goes past a stream frame that carries nothing.
 *   KEPT: an answer that fits, with text of any script.
 * @usage cd aimeat && pnpm exec vitest run test/unit/model-answer-forms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-10).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const model = vi.hoisted(() => ({ answer: '' }));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { providerNet } = await import('../helpers/ai-unit-node.js');
  return { ...await importOriginal<object>(), safeFetch: (url: string, init?: RequestInit) => providerNet.fetch(url, init) };
});
vi.mock('../../src/services/notebook/ai.js', async (importOriginal) => ({
  ...await importOriginal<object>(),
  resolveOwnerModel: async () => ({}),
  completeOwner: async () => ({ content: model.answer, model: 'stub' }),
}));

import { aiUnitNode, providerNet, sseAnswer, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { loadCatalog } from '../../src/services/ai-catalog/store.js';
import { fillRecord, triageMessage } from '../../src/services/message/tracked-classify.js';
import { streamReply } from '../../src/services/ai/voice.js';

let node: AiUnitNode;
let n = 0;
beforeEach(async () => {
  providerNet.reset();
  node = await aiUnitNode({ nodeId: `aimeat-answer-forms-${n++}` });
  await loadCatalog(node.storage, node.config);
});
afterEach(() => node.close());

const NO_OBJECT = ['null', '5', '"text"', '[]', '[null]', 'true'];
const WORDS = '我能吞下玻璃而不傷身體 مرحبا 👩‍👩‍👧‍👦 𝄞';

describe('triage and fill of a message', () => {
  const triage = () => triageMessage(node.storage, node.config, { gaii: node.owner, ownerName: 'alice', viewerGaii: node.owner, text: WORDS } as never);
  const fill = () => fillRecord(node.storage, node.config, {
    gaii: node.owner, organismId: 'o1', wsId: 'w1', namespace: 'bug', recordId: 'rec-1', message: WORDS, title: 'T', content: '',
  } as never);

  it.each(NO_OBJECT)('an answer of %s asks for another try', async (content) => {
    model.answer = content;
    await expect(triage()).rejects.toMatchObject({ code: 'PARSE_ERROR' });
    await expect(fill()).rejects.toMatchObject({ code: 'PARSE_ERROR' });
  });

  it('an answer that fits is used', async () => {
    model.answer = JSON.stringify({ suggestion: { title: WORDS, markdown: `# ${WORDS}`, condition: null, inject: 5 } });
    expect((await triage()).suggestion).toMatchObject({ title: WORDS, markdown: `# ${WORDS}`, condition: { field: 'status', equals: 'done' }, inject: null });
    model.answer = JSON.stringify({ value: { title: WORDS }, condition: null, inject: null });
    expect((await fill()).value).toEqual({ id: 'rec-1', title: WORDS });
  });
});

describe('a spoken reply', () => {
  const reply = async (frames: string[]) => {
    providerNet.answer = () => sseAnswer([...frames.map(f => `data: ${f}\n\n`), 'data: [DONE]\n\n']);
    const events: Array<Record<string, unknown>> = [];
    await streamReply(node.storage, node.config, node.owner, { messages: [{ role: 'user', content: 'Hei' }], app_id: 'a', caller: 'owner' } as never,
      new AbortController().signal, async (e) => { events.push(e); });
    return events;
  };
  const text = JSON.stringify({ choices: [{ delta: { content: WORDS } }] });
  const end = JSON.stringify({ choices: [{ delta: {}, finish_reason: 'stop' }], usage: { prompt_tokens: 3, completion_tokens: 1 } });

  it('goes past frames that carry nothing', async () => {
    const events = await reply(['null', text, '5', '"x"', '[]', JSON.stringify({ choices: null, usage: null }), JSON.stringify({ choices: [null] }), end]);
    expect(events.map(e => e.type)).toEqual(['start', 'text', 'done']);
    expect(events[1]).toMatchObject({ text: WORDS });
  });

  it('counts the words itself when the provider\'s counts are no numbers', async () => {
    await reply([text, JSON.stringify({ choices: [{ finish_reason: 'stop' }], usage: { prompt_tokens: '3', completion_tokens: { a: 1 }, cost: 'x' } })]);
    const row = node.ledger.at(-1)!;
    expect(Number.isFinite(row.promptTokens) && row.promptTokens > 0).toBe(true);
    expect(Number.isFinite(row.completionTokens) && row.completionTokens > 0).toBe(true);
    const day = await node.usage() as { total_tokens: number };
    expect(day.total_tokens).toBe(row.promptTokens + row.completionTokens);
  });
});
