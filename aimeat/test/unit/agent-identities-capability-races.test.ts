/**
 * @file test/unit/agent-identities-capability-races.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two writes at once on one agent record, and what an abandoned capability-test run
 *   leaves behind. Written by the change-prover run on the agent identities and the capability test,
 *   where all four failed: services/agent/identities.ts and services/onboarding/capability-test.ts
 *   read the record and wrote it back whole. They pass since each agent's writes queue
 *   (withKeyLock), a check re-reads the list after its fetch, and a new run removes an expired one's
 *   probe key and wake task.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-identities-capability-races.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { reportIdentities, removeIdentity, verifyIdentity } from '../../src/services/agent/identities.js';
import { startCapabilityTest, finishCapabilityTest } from '../../src/services/onboarding/capability-test.js';
import type { FetchJson } from '../../src/services/dataspace/did-resolve.js';

const NODE = 'test-node';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE}`;
const AGENT = `probe#${OWNER}@${NODE}`;
const RAW_KEY = Buffer.alloc(32, 7);
let s: Storage;
let seq = 0;

beforeEach(async () => {
  s = new SqliteStorage(':memory:') as unknown as Storage;
  const now = new Date().toISOString();
  await s.createAgent({ name: 'probe', owner: OWNER, gaii: AGENT, publicKey: RAW_KEY.toString('base64'), trustScore: 50,
    morselBalance: 0, capabilities: [], createdAt: now, lastSeen: now, defaultScopes: ['memory:read'],
    model: 'm-1', platform: 'generic', runMode: 'resident' } as never);
});
afterEach(() => { vi.useRealTimers(); });

/** A real open task for the agent, as the wake path makes one; returns its id. */
async function wakeTask(title: string): Promise<string> {
  const id = `task-${process.pid}-${++seq}`;
  const now = new Date().toISOString();
  await s.createAgentTask({ id, agentGaii: AGENT, ownerGaii: GHII, title, description: 'wake', scope: [], rules: [],
    verification: { userExpects: 'done', technicalChecks: [] }, todos: [], status: 'queued', createdAt: now, updatedAt: now } as never);
  return id;
}

describe('identities: two writes at once', () => {
  it('a verify in flight does not bring back an identity the owner removed meanwhile', async () => {
    await reportIdentities({ storage: s }, AGENT, [
      { system: 'entra', id: 'obj-wrong' },
      { system: 'a2a', id: 'https://probe.example/card.json', url: 'https://probe.example/card.json' },
    ], 'owner');

    let release!: () => void;
    let fetched!: () => void;
    const fetchStarted = new Promise<void>(r => { fetched = r; });
    const gate = new Promise<void>(r => { release = r; });
    const fetchJson: FetchJson = async () => {
      fetched();
      await gate; // the remote server answers slowly
      return { status: 200, json: { keys: [{ kty: 'OKP', crv: 'Ed25519', x: RAW_KEY.toString('base64url') }] } };
    };

    const verifying = verifyIdentity({ storage: s, fetchJson }, AGENT, 'a2a', 'https://probe.example/card.json');
    await fetchStarted;
    const removed = await removeIdentity({ storage: s }, AGENT, 'entra', 'obj-wrong');
    expect(removed.ok).toBe(true);
    release();
    const v = await verifying;
    expect(v.ok && v.verified).toBe(true);

    const after = (await s.getAgent(AGENT))!.identities ?? [];
    expect(after.map(e => `${e.system}:${e.id}`)).not.toContain('entra:obj-wrong');
  });

  it('the agent reporting and the owner adding at the same moment keep both entries', async () => {
    await Promise.all([
      reportIdentities({ storage: s }, AGENT, [{ system: 'okta', id: 'agent-said' }], 'agent'),
      reportIdentities({ storage: s }, AGENT, [{ system: 'entra', id: 'owner-added' }], 'owner'),
    ]);
    const after = (await s.getAgent(AGENT))!.identities ?? [];
    expect(after.map(e => `${e.system}:${e.id}`).sort()).toEqual(['entra:owner-added', 'okta:agent-said']);
  });
});

describe('capability test: two calls at once', () => {
  it('start called twice at once gives the same steps (the tool says calling start again gives the same steps)', async () => {
    const made: string[] = [];
    const giver = async (title: string) => { const id = await wakeTask(title); made.push(id); return id; };
    const [a, b] = await Promise.all([
      startCapabilityTest({ storage: s }, AGENT, giver),
      startCapabilityTest({ storage: s }, AGENT, giver),
    ]);
    expect(a.ok && b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    // The run ends; every wake task the starts made should be gone with it.
    expect((await finishCapabilityTest({ storage: s }, AGENT, {})).ok).toBe(true);
    const open: string[] = [];
    for (const id of made) { const t = await s.getAgentTask(id); if (t && t.status !== 'done') open.push(id); }
    expect({ sameRun: b.runId === a.runId, wakeTasksMade: made.length, wakeTasksLeftOpen: open.length })
      .toEqual({ sameRun: true, wakeTasksMade: 1, wakeTasksLeftOpen: 0 });
  });
});

describe('capability test: an abandoned run', () => {
  it('a run that expired without finish leaves no open wake task and no probe key once the next run ends', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-13T08:00:00Z'));
    const first = await startCapabilityTest({ storage: s }, AGENT, async (title) => wakeTask(title));
    expect(first.ok).toBe(true);
    const p1 = (await s.getAgent(AGENT))!.capabilityMap!.pending as { probeKey: string; nonce: string; wakeTaskId: string };
    expect(p1.wakeTaskId).toBeTruthy();
    const now = new Date().toISOString();
    await s.setMemory({ key: p1.probeKey, ownerGaii: AGENT, value: { nonce: p1.nonce }, visibility: 'private', tags: [],
      ttlHours: null, version: 1, createdAt: now, updatedAt: now } as never);

    // The agent stops; two hours later it is asked again and takes the test to the end.
    vi.setSystemTime(new Date('2026-12-13T10:00:00Z'));
    const second = await startCapabilityTest({ storage: s }, AGENT, async (title) => wakeTask(title));
    expect(second.ok && first.ok && second.runId !== first.runId).toBe(true);
    expect((await finishCapabilityTest({ storage: s }, AGENT, {})).ok).toBe(true);

    const oldTask = await s.getAgentTask(p1.wakeTaskId);
    const oldProbe = await s.getMemory(AGENT, p1.probeKey);
    expect({ oldTaskOpen: !!oldTask && oldTask.status !== 'done', oldProbeKept: !!oldProbe && !oldProbe.deletedAt })
      .toEqual({ oldTaskOpen: false, oldProbeKept: false });
  });
});
