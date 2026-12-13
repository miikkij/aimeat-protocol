/**
 * @file test/unit/capability-test-request-race.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner starts the capability-test request between the finish's list of queued tasks
 *   and its write (services/onboarding/capability-test.ts closeWaitingRequests). The started request
 *   stays the runtime's to close, as POST /v1/agents/{name}/hello-test/request says in openapi.yaml.
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial, from the change proof of 2b9e21b746.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { startCapabilityTest, finishCapabilityTest, HELLO_TEST_TASK } from '../../src/services/onboarding/capability-test.js';
import { startWaitingTask } from '../../src/services/task/start-op.js';

const NODE = 'test-node';
const AGENT = `probe#alice@${NODE}`;
let s: Storage;

beforeEach(async () => {
  s = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await s.createAgent({ name: 'probe', owner: 'alice', gaii: AGENT, publicKey: 'pk', trustScore: 50,
    morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now, defaultScopes: ['memory:read', 'memory:write'],
    model: 'm-1', platform: 'generic' } as never);
  await s.createAgentTask({
    id: 'request', agentGaii: AGENT, ownerGaii: `alice@${NODE}`, createdBy: `alice@${NODE}`,
    title: HELLO_TEST_TASK.title, description: HELLO_TEST_TASK.description, status: 'queued',
    scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [],
    createdAt: now, updatedAt: now, lastEventAt: now } as never);
});

describe('capability test: a request the owner starts while the test finishes', () => {
  it('leaves the request the owner started for the runtime to close', async () => {
    const start = await startCapabilityTest({ storage: s }, AGENT);
    if (!start.ok) throw new Error('no start');

    // The owner presses Start on the request after the finish listed it as queued and before it wrote.
    const list = s.listAgentTasks.bind(s);
    let ownerStart: unknown = null;
    (s as unknown as { listAgentTasks: Storage['listAgentTasks'] }).listAgentTasks = async (gaii, opts) => {
      const out = await list(gaii, opts);
      if (opts?.status === 'queued') {
        ownerStart = await startWaitingTask({ storage: s, config: { nodeId: NODE } as AimeatConfig },
          { ownerInPerson: true, app: false, principal: `alice@${NODE}`, scopes: [] }, 'alice', 'request');
      }
      return out;
    };

    const out = await finishCapabilityTest({ storage: s }, AGENT, {});
    if (!out.ok) throw new Error('no finish');
    expect((ownerStart as { ok: boolean }).ok).toBe(true); // the owner's Start was accepted: the runtime now runs it
    expect((await s.getAgentTask('request'))!.status).toBe('active');
  });
});
