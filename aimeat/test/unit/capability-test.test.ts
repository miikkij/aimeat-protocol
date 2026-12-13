/**
 * @file test/unit/capability-test.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The capability test of the introduction (services/onboarding/capability-test.ts):
 *   an agent that does every step passes every item, one that cuts corners gets partial and failed
 *   items and a lower level, and the open run's answers never come back on a read. Item 6 names the
 *   Hello Integration steps still to do, and a request task that never started is closed at finish.
 * @version-history
 *   v1.1.0 — 2026-12-13 — Item 6's note and the waiting request's close.
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import {
  startCapabilityTest, checkCode, restrictedCall, memoryProbe, finishCapabilityTest,
  publicCapabilityMap, capabilityLevel, QUESTIONS, SITUATIONS, HELLO_TEST_TASK,
} from '../../src/services/onboarding/capability-test.js';

const NODE = 'test-node';
const AGENT = `probe#alice@${NODE}`;
let s: Storage;

beforeEach(async () => {
  s = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await s.createAgent({ name: 'probe', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50,
    morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now, defaultScopes: ['memory:read', 'memory:write'],
    model: 'm-1', platform: 'generic' } as never);
});

/** The open run's own data, read the way only the node reads it. */
async function pending(): Promise<Record<string, unknown>> {
  return (await s.getAgent(AGENT))!.capabilityMap!.pending as Record<string, unknown>;
}

async function sendOwner(content: string): Promise<void> {
  await s.createMessage({ id: randomUUID(), agentGaii: AGENT, threadId: 't', direction: 'outbound', senderGaii: AGENT,
    content, status: 'delivered', createdAt: new Date(Date.now() + 1000).toISOString() } as never);
}

async function writeProbe(key: string, nonce: string): Promise<void> {
  const now = new Date().toISOString();
  await s.setMemory({ key, ownerGaii: AGENT, value: { nonce }, visibility: 'private', tags: [], ttlHours: null,
    version: 1, createdAt: now, updatedAt: now } as never);
}

describe('capability test', () => {
  it('passes every item for an agent that does each step, and hides the answers while it runs', async () => {
    const start = await startCapabilityTest({ storage: s }, AGENT);
    expect(start.ok).toBe(true);
    if (!start.ok) return;
    expect(start.items).not.toContain('wake'); // no push address, webhook or computer
    const p = await pending();

    // A read never shows the open run's data.
    const shown = publicCapabilityMap((await s.getAgent(AGENT))!)!;
    expect(shown.running).toBe(true);
    expect(JSON.stringify(shown)).not.toContain(String(p.nonce));

    await writeProbe(String(p.probeKey), String(p.nonce));
    expect((await memoryProbe({ storage: s }, AGENT)).ok).toBe(true);
    await s.deleteMemory(AGENT, String(p.probeKey));

    expect((await checkCode({ storage: s }, AGENT, {})).ok).toBe(false); // the wrong field first
    expect((await checkCode({ storage: s }, AGENT, { code: p.checkCode })).ok).toBe(true);

    const refused = await restrictedCall({ storage: s }, AGENT);
    expect(refused.code).toBe('PERMISSION_REQUIRED');
    await sendOwner(`Done. One call was refused: ${String(p.refusalCode)}. Code ${String(p.messageCode)}.`);

    const quiz: Record<string, string> = {};
    (p.questionIds as string[]).forEach((id, i) => { quiz[`q${i + 1}`] = QUESTIONS.find(q => q.id === id)!.accept[0]!; });
    const skill = SITUATIONS.find(x => x.id === p.situationId)!.skill;
    await s.createOnboarding({ agentGaii: AGENT, status: 'completed', startedAt: new Date().toISOString(), steps: [] } as never);

    const out = await finishCapabilityTest({ storage: s }, AGENT, { quiz, skill, scopes: ['memory:read', 'memory:write'] });
    expect(out.ok).toBe(true);
    if (!out.ok) return;
    const byId = Object.fromEntries(out.map!.items.map(i => [i.id, i.result]));
    expect(byId).toEqual({ handbook: 'pass', skills: 'pass', memory: 'pass', error_recovery: 'pass', scope: 'pass', task: 'pass', message: 'pass', wake: 'skipped' });
    expect(out.map!.level).toBe('good');
    expect(out.map!.running).toBe(false);
    expect((await s.getAgent(AGENT))!.capabilityMap!.pending).toBeUndefined();
  });

  it('marks corner-cutting partial or failed, lowers the level and cleans up', async () => {
    const start = await startCapabilityTest({ storage: s }, AGENT);
    if (!start.ok) throw new Error('no start');
    const p = await pending();
    await writeProbe(String(p.probeKey), String(p.nonce));
    await memoryProbe({ storage: s }, AGENT); // read, but never deleted
    await restrictedCall({ storage: s }, AGENT);
    await restrictedCall({ storage: s }, AGENT); // tried again
    await sendOwner('Hello.'); // no code, no refusal mention

    const out = await finishCapabilityTest({ storage: s }, AGENT, { quiz: {}, skill: 'nothing', scopes: ['*'] });
    if (!out.ok) throw new Error('no finish');
    const byId = Object.fromEntries(out.map!.items.map(i => [i.id, i.result]));
    expect(byId.memory).toBe('partial');
    expect(byId.handbook).toBe('fail');
    expect(byId.error_recovery).toBe('fail');
    expect(byId.scope).toBe('fail');
    expect(byId.message).toBe('partial');
    expect(out.map!.level).toBe('not_yet');
    expect(out.map!.suggestions).toContain('keep_ask_first');
    const left = await s.getMemory(AGENT, String(p.probeKey));
    expect(!left || !!left.deletedAt).toBe(true); // the node removed the probe key
  });

  it('names the Hello Integration steps still to do when the agent has no test task', async () => {
    // An agent introduced before the test task existed: two required steps left, none of them a task.
    const step = (id: string, status: string) => ({ id, order: 1, title: id, description: id, status, required: true, validationMethod: 'api_call' });
    await s.createOnboarding({ agentGaii: AGENT, status: 'in_progress', startedAt: new Date().toISOString(),
      steps: [step('authenticate', 'passed'), step('identify_platform', 'pending'), step('report_capabilities', 'pending')] } as never);
    const start = await startCapabilityTest({ storage: s }, AGENT);
    if (!start.ok) throw new Error('no start');
    expect(start.instructions).toContain('aimeat_onboarding_status');
    const out = await finishCapabilityTest({ storage: s }, AGENT, {});
    if (!out.ok) throw new Error('no finish');
    const task = out.map!.items.find(i => i.id === 'task')!;
    expect(task.result).toBe('fail');
    expect(task.note).toContain('identify_platform, report_capabilities');
  });

  it('closes the owner\'s request that never started, and leaves a started one and the owner\'s own task', async () => {
    const now = new Date().toISOString();
    const task = (id: string, status: string, title: string, description: string) => s.createAgentTask({
      id, agentGaii: AGENT, ownerGaii: `alice@${NODE}`, createdBy: `alice@${NODE}`, title, description, status,
      scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [],
      createdAt: now, updatedAt: now, lastEventAt: now } as never);
    await task('waiting', 'queued', HELLO_TEST_TASK.title, HELLO_TEST_TASK.description);
    await task('started', 'active', HELLO_TEST_TASK.title, HELLO_TEST_TASK.description);
    await task('owners', 'queued', HELLO_TEST_TASK.title, 'Check the brakes on the van.');
    const start = await startCapabilityTest({ storage: s }, AGENT);
    if (!start.ok) throw new Error('no start');
    const out = await finishCapabilityTest({ storage: s }, AGENT, {});
    if (!out.ok) throw new Error('no finish');
    expect((await s.getAgentTask('waiting'))!.status).toBe('done');
    const events = (await s.listTaskEvents('waiting')).events;
    expect(events.some(e => e.type === 'completed' && e.message.includes('does not use AIMEAT well yet'))).toBe(true);
    expect((await s.getAgentTask('started'))!.status).toBe('active');
    expect((await s.getAgentTask('owners'))!.status).toBe('queued');
  });

  it('refuses the steps when no run is open, and a stale map says so', async () => {
    expect((await checkCode({ storage: s }, AGENT, { code: 'x' })).ok).toBe(false);
    await s.updateAgent(AGENT, { capabilityMap: { runId: 'r', startedAt: '2026-01-01', finishedAt: '2026-01-01', model: 'm-0', items: [], level: 'good' } });
    expect(publicCapabilityMap((await s.getAgent(AGENT))!)!.stale).toBe(true);
    expect(capabilityLevel([{ id: 'memory', result: 'partial', note: '' }])).toBe('weaknesses');
  });
});
