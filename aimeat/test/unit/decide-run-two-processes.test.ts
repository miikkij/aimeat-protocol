/**
 * @file test/unit/decide-run-two-processes.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A decision run that one node process works while another process is asked about it
 *   (services/decide/runs.ts). The second process is a second copy of the modules on the same store, with
 *   its own list of working runs, its own start and its own port, as two processes have during a deploy
 *   without a gap. A resume in the second process starts no second worker, so each item is asked from the
 *   provider, and paid, once. A run whose process ended is still carried on.
 * @usage cd aimeat && pnpm exec vitest run test/unit/decide-run-two-processes.test.ts
 * @version-history
 *   v1.0.0 — 2027-01-02 — Initial. Red before a worked run held a lease: the items left were asked twice.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

/** The provider as each process reaches it, by the key that process sends: what it was asked, and its answer. */
interface Net { sent: SentCall[]; answer: (call: SentCall) => Response | Promise<Response> }
const nets = vi.hoisted(() => ({ byKey: {} as Record<string, unknown> }));

// A mock is made once for the file and not again by vi.resetModules, so both processes' calls arrive here.
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
  const { catalogAnswer } = await import('../helpers/ai-unit-node.js');
  return {
    ...await importOriginal<object>(),
    safeFetch: async (url: string, init?: RequestInit) => {
      if ((init?.method ?? 'GET').toUpperCase() === 'GET') return catalogAnswer(url);
      const sentWith = [...new Headers(init?.headers).values()].join(' ');
      const key = Object.keys(nets.byKey).find(k => sentWith.includes(k));
      if (!key) throw new Error('a call without the key of either process');
      const net = nets.byKey[key] as Net;
      const call: SentCall = { url, body: JSON.parse(String(init?.body)) as Record<string, unknown>, signal: init?.signal };
      net.sent.push(call);
      return net.answer(call);
    },
  };
});

import { aiUnitNode, gate, jsonAnswer, onNodeKey, type AiUnitNode, type SentCall } from '../helpers/ai-unit-node.js';
import type { DecideRun, StartRunInput } from '../../src/services/decide/runs.js';
import type { DecideCaller } from '../../src/services/decide/service.js';
import type { AimeatConfig } from '../../src/config.js';

/** A node process: its own copy of every module, its own port, and the provider calls it made. */
async function nodeProcess(port: number) {
  vi.resetModules();
  const key = `ts-${port}`;
  const config = { ...node.config, port, decideInstanceKey: key } as AimeatConfig;
  const [runs, lease] = await Promise.all([
    import('../../src/services/decide/runs.js'),
    import('../../src/services/process-lease.js'),
  ]);
  const net: Net = { sent: [], answer: answerOf };
  nets.byKey[key] = net;
  await lease.startProcessLease(node.storage, config);
  return { runs, lease, config, net };
}

let node: AiUnitNode;
let n = 0;
let a: Awaited<ReturnType<typeof nodeProcess>>;
let b: Awaited<ReturnType<typeof nodeProcess>>;

beforeEach(async () => {
  node = await aiUnitNode({ nodeId: `aimeat-decide-two-${n++}`, settings: null, config: onNodeKey(50, {
    decideEnabled: true, decideInstanceKey: 'ts-node', decideProviderId: 'typesafe', decideProviderKind: 'hosted',
    decidePricePerMtok: 1, decideConcurrency: 1, decideCacheHours: 0, nodeProcesses: 'multiple',
  } as never) });
  await node.record('openrouter.settings', { daily_budget_usd: 50 });
  a = await nodeProcess(41011);
  b = await nodeProcess(41012);
}, 60_000);
afterEach(async () => {
  await a.lease.releaseProcessLease();
  await b.lease.releaseProcessLease();
  node.close();
});

function answerOf(call: SentCall): Response {
  const answers = Object.fromEntries(Object.keys(call.body.questions as object).map(id => [id, { type: 'noul', noul: 0.9 }]));
  return jsonAnswer({ model: 'jev', answers, usage: { input_tokens: 10, output_tokens: 1 }, request_id: 'r1' });
}
const QUESTIONS = { urgent: { type: 'noul', instructions: 'Is this urgent?' } } as StartRunInput['questions'];
const inPerson = (): DecideCaller => ({ gaii: node.owner, principal: node.owner, isOwner: true });
const items = (count: number) => Array.from({ length: count }, (_, i) => ({ subject: `s${i}`, state: { text: `item ${i}` } }));
async function until(done: () => boolean | Promise<boolean>, what: string): Promise<void> {
  for (let i = 0; i < 400; i++) { if (await done()) return; await new Promise(r => setTimeout(r, 10)); }
  throw new Error(`never happened: ${what}`);
}
const storedRun = async (id: string) => (await node.storage.getMemory(node.owner, `decide.runs.${id}`))?.value as unknown as DecideRun;
const leases = async () => (await node.storage.listMemory(`system@${node.config.nodeId}`, { prefix: 'lease.decide-run.' })).length;

describe('a decision run and a second process', () => {
  it('a resume in the second process does not ask the items again', async () => {
    const g = gate();
    a.net.answer = async (call) => { await g.wait; return answerOf(call); };
    const run = await a.runs.startDecideRun(node.storage, a.config, inPerson(), { questions: QUESTIONS, items: items(4) });
    await until(() => a.net.sent.length === 1, 'the first item is sent');

    // The second process answers that the run is being worked, on the read, in the list and on the resume.
    expect((await b.runs.getDecideRun(node.storage, node.owner, run.id))?.state).toBe('running');
    expect((await b.runs.listDecideRuns(node.storage, node.owner)).runs.map(r => r.state)).toEqual(['running']);
    expect(await b.runs.resumeDecideRun(node.storage, b.config, inPerson(), run.id)).toMatchObject({ id: run.id, state: 'running' });

    g.open();
    await until(async () => (await storedRun(run.id)).state === 'done', 'the run ends');
    await until(async () => await leases() === 0, 'the run is given back');
    expect(b.net.sent).toHaveLength(0);
    expect(a.net.sent).toHaveLength(4);
    expect((await storedRun(run.id)).counts).toMatchObject({ total: 4, done: 4 });
  });

  it('two resumes of a stopped run in two processes at once: one works it', async () => {
    const run = await a.runs.startDecideRun(node.storage, a.config, inPerson(), { questions: QUESTIONS, items: items(6) });
    await a.runs.stopDecideRun(node.storage, node.owner, run.id);
    await until(async () => (await storedRun(run.id)).state === 'stopped' && await leases() === 0, 'the run stops');
    const before = a.net.sent.length;
    await Promise.all([
      a.runs.resumeDecideRun(node.storage, a.config, inPerson(), run.id),
      b.runs.resumeDecideRun(node.storage, b.config, inPerson(), run.id),
    ]);
    await until(async () => (await storedRun(run.id)).state === 'done' && await leases() === 0, 'the run ends');
    expect(a.net.sent.length + b.net.sent.length).toBe(6);
    expect([a.net.sent.length - before, b.net.sent.length]).toContain(0);
  });

  it('KEPT: a run whose process ended reads as interrupted, and the other process carries it on', async () => {
    // A process that is killed never gets its answer.
    a.net.answer = () => new Promise<Response>(() => { /* never */ });
    const run = await a.runs.startDecideRun(node.storage, a.config, inPerson(), { questions: QUESTIONS, items: items(3) });
    await until(() => a.net.sent.length === 1, 'the first item is sent');
    await a.lease.releaseProcessLease();
    expect((await b.runs.getDecideRun(node.storage, node.owner, run.id))?.state).toBe('interrupted');
    await b.runs.resumeDecideRun(node.storage, b.config, inPerson(), run.id);
    await until(async () => (await storedRun(run.id)).state === 'done', 'the run ends');
    expect(b.net.sent).toHaveLength(3);
  });
});
