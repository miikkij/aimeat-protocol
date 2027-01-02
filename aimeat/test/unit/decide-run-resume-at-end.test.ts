/**
 * @file test/unit/decide-run-resume-at-end.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A resume that arrives while the worker of a stopped decision run writes its end
 *   (services/decide/runs.ts). The resume waits for that end and then works the items left, on a node
 *   with one process too. The storage answers after a short wait, as a database does.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-run-resume-at-end.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const net = vi.hoisted(() => ({ sent: 0, answer: null as unknown }));
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { catalogAnswer } = await import('../helpers/ai-unit-node.js');
  return {
    ...await importOriginal<object>(),
    safeFetch: async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET') return catalogAnswer(url);
      net.sent++;
      return (net.answer as (body: string) => Promise<Response>)(String(init?.body));
    },
  };
});

import { aiUnitNode, gate, jsonAnswer, onNodeKey, type AiUnitNode } from '../helpers/ai-unit-node.js';
import { startDecideRun, stopDecideRun, resumeDecideRun, getDecideRun, type StartRunInput } from '../../src/services/decide/runs.js';
import type { DecideCaller } from '../../src/services/decide/service.js';
import type { Storage } from '../../src/storage/interface.js';

let node: AiUnitNode;
let slow: Storage;
let n = 0;

/** The same storage, each answer a few milliseconds later. */
const withWait = (storage: Storage): Storage => new Proxy(storage, {
  get(target, name) {
    const member = Reflect.get(target, name) as unknown;
    if (typeof member !== 'function') return member;
    return (...args: unknown[]) => {
      const out = (member as (...a: unknown[]) => unknown).apply(target, args);
      return out instanceof Promise ? out.then(async v => { await new Promise(r => setTimeout(r, 2)); return v; }) : out;
    };
  },
});

beforeEach(async () => {
  node = await aiUnitNode({ nodeId: `aimeat-decide-end-${n++}`, settings: null, config: onNodeKey(50, {
    decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
    decidePricePerMtok: 1, decideConcurrency: 1, decideCacheHours: 0,
  } as never) });
  await node.record('openrouter.settings', { daily_budget_usd: 50 });
  slow = withWait(node.storage);
  net.sent = 0;
}, 60_000);
afterEach(() => node.close());

const QUESTIONS = { urgent: { type: 'noul', instructions: 'Is this urgent?' } } as StartRunInput['questions'];
const inPerson = (): DecideCaller => ({ gaii: node.owner, principal: node.owner, isOwner: true });
async function until(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 1000; i++) { if (await done()) return; await new Promise(r => setTimeout(r, 1)); }
  throw new Error(`never happened: ${what}`);
}

describe('a resume at the end of a stopped run', () => {
  it('a caller that reads the run as stopped and resumes it at once gets the items left worked', async () => {
    const g = gate();
    net.answer = async (body: string) => {
      await g.wait;
      const asked = (JSON.parse(body) as { questions: object }).questions;
      return jsonAnswer({ model: 'jev', answers: Object.fromEntries(Object.keys(asked).map(id => [id, { type: 'noul', noul: 0.9 }])),
        usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
    };
    const items = Array.from({ length: 4 }, (_, i) => ({ subject: `s${i}`, state: { text: `item ${i}` } }));
    const run = await startDecideRun(slow, node.config, inPerson(), { questions: QUESTIONS, items });
    await until(() => net.sent === 1, 'the first item is sent');
    await stopDecideRun(slow, node.owner, run.id);
    g.open();

    await until(async () => (await getDecideRun(slow, node.owner, run.id))?.state === 'stopped', 'the run reads as stopped');
    const resumed = await resumeDecideRun(slow, node.config, inPerson(), run.id);
    expect(resumed?.state).toBe('running');
    await until(async () => (await getDecideRun(slow, node.owner, run.id))?.state === 'done', 'the resumed run ends');
    expect(net.sent).toBe(4);
  });
});
