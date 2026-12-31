/**
 * @file test/unit/connector-first-seen.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An agent attached to a connector socket that was already open gives no socket event
 *   (hooks.ts), so its programs report is the only thing that records it on the computer and tells the
 *   open pages, also when the report itself says nothing new.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connector-first-seen.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (change-prover on the unchanged-report fix).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const NODE = `conn-${randomUUID().slice(0, 8)}`;
const OWNER = 'alice';
const gaii = (a: string) => `${a}#${OWNER}@${NODE}`;
let live: Array<{ id: string; agents: string[] }> = [];
vi.mock('../../src/services/node/connected-daemons.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../src/services/node/connected-daemons.js')>()),
  connectedDaemons: () => live.map(d => ({ installId: d.id, principals: d.agents.map(gaii), target: gaii(d.agents[0]!), runModes: null, name: d.id, features: null })),
}));
const { CONNECTORS_KEY } = await import('../../src/services/connector/registry.js');
const { reportAgentPrograms } = await import('../../src/services/connector-programs/programs.js');
const { agentSessionCaller } = await import('../../src/services/caller-context.js');
const { onChangeEvent, offChangeEvent } = await import('../../src/services/event-bus.js');

let storage: SqliteStorage;
let config: AimeatConfig;
beforeEach(() => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});
const RUNS = { hash: 'a'.repeat(64), status: 'allowed', runner: 'node run.js', source: 'connected', since: '2026-12-01T00:00:00.000Z' };

async function report(agent: string, body: unknown): Promise<number> {
  const s = storage as unknown as Storage;
  let announced = 0;
  const count = (e: { domain: string }) => { if (e.domain === 'agents') announced++; };
  onChangeEvent(count);
  try {
    const out = await reportAgentPrograms({ config, storage: s }, agentSessionCaller(gaii(agent), OWNER, ['agent:write'], NODE, s), body);
    expect(out.ok).toBe(true);
    return announced;
  } finally { offChangeEvent(count); }
}
const placed = async () => Object.fromEntries((((await storage.getMemory(`${OWNER}@${NODE}`, CONNECTORS_KEY))!.value) as { connectors: Array<{ id: string; agents: string[] }> }).connectors.map(c => [c.id, c.agents]));

describe('an agent seen on a computer for the first time', () => {
  it('with nothing to run: it is recorded there, and the open pages are told', async () => {
    live = [{ id: 'laptop', agents: ['bot'] }];
    await report('bot', RUNS);
    live = [{ id: 'laptop', agents: ['bot', 'newbie'] }];
    const announced = await report('newbie', { hash: null });
    expect((await placed()).laptop).toEqual(['bot', 'newbie']);
    expect(announced).toBe(1);
  });

  it('that comes back to a computer it was on, with the same programs: the move is announced', async () => {
    live = [{ id: 'laptop', agents: ['bot', 'mover'] }, { id: 'server', agents: ['other'] }];
    await report('mover', RUNS);
    live = [{ id: 'laptop', agents: ['bot'] }, { id: 'server', agents: ['other', 'mover'] }];
    await report('mover', RUNS);
    expect((await placed()).server).toContain('mover');
    live = [{ id: 'laptop', agents: ['bot', 'mover'] }, { id: 'server', agents: ['other'] }];
    const announced = await report('mover', RUNS);
    expect((await placed()).laptop).toContain('mover');
    expect(announced).toBe(1);
  });
});
