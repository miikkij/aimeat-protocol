/**
 * @file test/unit/connector-registry-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's connector record (services/connector/registry.ts, programs.ts). Security
 *   review portion 21:
 *   - F-b20b678bb6: the record was read, changed and written back with an in-process queue only, so a
 *     change another node process wrote in between (a program decision, a rename) was overwritten. It
 *     is written on the version it was read at now, and the change is re-applied over the other one.
 *   - F-9fedb13a90: every hash an agent reported as waiting added an entry to the connector's
 *     program_asks, and none was ever removed, so one agent grew its owner's record without a bound.
 *     The entries no agent on the connector reports any more are dropped, oldest first, past
 *     PROGRAM_ASKS_MAX; a decision on a hash an agent still reports is kept.
 *
 *   Real SQLite storage in memory; the live tunnel roster (connectedDaemons) is stubbed.
 * @usage cd aimeat && pnpm exec vitest run test/unit/connector-registry-bounds.test.ts
 * @version-history
 *   2026-12-16 — Initial (security review portion 21).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const NODE = `conn-${randomUUID().slice(0, 6)}`;
const OWNER = 'alice';
const AGENT = 'bot';
const GAII = `${AGENT}#${OWNER}@${NODE}`;
const INSTALL = 'inst-laptop';

vi.mock('../../src/services/basic-agents.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/basic-agents.js')>();
  return {
    ...real,
    connectedDaemons: () => [{ installId: INSTALL, principals: [GAII], target: GAII, runModes: null, name: 'laptop', features: null }],
  };
});

const { recordPlacement, setWanted, wantedInstalls, CONNECTORS_KEY } = await import('../../src/services/connector/registry.js');
const { reportAgentPrograms } = await import('../../src/services/connector/programs.js');
const { recordProgramDecision } = await import('../../src/services/connector/program-decision.js');
const { agentSessionCaller } = await import('../../src/services/caller-context.js');

let storage: SqliteStorage;
let config: AimeatConfig;
const ghii = `${OWNER}@${NODE}`;

beforeEach(() => {
  storage = new SqliteStorage(':memory:');
  config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test' } as AimeatConfig;
});

describe('the connector record and a second node process', () => {
  it('a change written by another process between the read and the write is kept', async () => {
    const ctx = { config, storage: storage as unknown as Storage };
    await setWanted(ctx, OWNER, 'first', INSTALL);
    // Another process writes its own change right after this process has read the record.
    let injected = false;
    const real = storage.getMemory.bind(storage);
    const racing = Object.create(storage) as SqliteStorage;
    racing.getMemory = async (owner: string, key: string) => {
      const rec = await real(owner, key);
      if (!injected && key === CONNECTORS_KEY && rec) {
        injected = true;
        const value = rec.value as { wanted: Record<string, string> };
        await storage.setMemory({ ...rec, value: { ...value, wanted: { ...value.wanted, other: 'inst-server' } }, version: rec.version + 1 });
      }
      return rec;
    };
    await setWanted({ config, storage: racing as unknown as Storage }, OWNER, 'second', INSTALL);
    // Read back: all three orders are on the record.
    expect(await wantedInstalls(ctx, OWNER)).toEqual({ first: INSTALL, other: 'inst-server', second: INSTALL });
  });
});

describe('the questions about programs on one connector', () => {
  const asksOf = async (): Promise<Record<string, { decision: string | null }>> => {
    const rec = await storage.getMemory(ghii, CONNECTORS_KEY);
    const conn = (rec?.value as { connectors: Array<{ id: string; program_asks?: Record<string, { decision: string | null }> }> }).connectors.find(c => c.id === INSTALL)!;
    return conn.program_asks ?? {};
  };

  it('an agent reporting new hashes over and over, each one decided, does not grow the record without a bound', async () => {
    const ctx = { config, storage: storage as unknown as Storage };
    await recordPlacement(ctx, OWNER, [AGENT], INSTALL);
    const caller = agentSessionCaller(GAII, OWNER, ['agent:write'], NODE, storage as unknown as Storage);
    let last = '';
    for (let i = 0; i < 80; i++) {
      last = randomBytes(32).toString('hex');
      const out = await reportAgentPrograms(ctx, caller, { hash: last, status: 'waiting', runner: `run-${i}.sh` });
      expect(out.ok).toBe(true);
      // The owner answers each one "no" (the questions waiting are capped at 20, so a decided one is
      // what lets the next be asked).
      expect(await recordProgramDecision(ctx, OWNER, INSTALL, last, 'declined')).toBe(true);
    }
    const asks = await asksOf();
    expect(Object.keys(asks).length).toBeLessThanOrEqual(64);
    // Use kept: the decision on the hash the agent reports now stays, and its next report reads it.
    expect(asks[last]?.decision).toBe('declined');
    const again = await reportAgentPrograms(ctx, caller, { hash: last, status: 'waiting', runner: 'run-79.sh' });
    expect(again.ok && again.answer.decision).toBe('declined');
  });

  it('a waiting program still asks the owner once, and its question is kept (use kept)', async () => {
    const ctx = { config, storage: storage as unknown as Storage };
    await recordPlacement(ctx, OWNER, [AGENT], INSTALL);
    const caller = agentSessionCaller(GAII, OWNER, ['agent:write'], NODE, storage as unknown as Storage);
    const hash = randomBytes(32).toString('hex');
    const first = await reportAgentPrograms(ctx, caller, { hash, status: 'waiting', runner: 'run.sh' });
    const second = await reportAgentPrograms(ctx, caller, { hash, status: 'waiting', runner: 'run.sh' });
    expect(first.ok && first.answer.request_id).toBeTruthy();
    expect(second.ok && second.answer.request_id).toBe(first.ok && first.answer.request_id);
    expect((await asksOf())[hash]).toBeTruthy();
  });
});
