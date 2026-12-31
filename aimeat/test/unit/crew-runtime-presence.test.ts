/**
 * @file crew-runtime-presence.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether a crew runtime runs an agent, read from what its computer declared
 *   (services/crews/runtime-presence.ts), and what the crew operations and the agent list do with it.
 *
 *   THE DEFECT THIS PINS. Every agent had the Crew tab, and the crew calls only asked whether the
 *   agent was on the tunnel: an agent in a chat client read AGENT_OFFLINE ("start aimeat connect
 *   serve"), which nothing it can start would fix. Now an agent no crew runtime runs is refused
 *   CREW_RUNTIME_ABSENT naming why, and one that a crew runtime runs but is stopped still reads
 *   AGENT_OFFLINE.
 *
 *   The computers are the tunnel roster (connectedDaemons, mocked): one that declares `crew_def`, one
 *   older crewaimeat that declares only its earlier feature names, and one plain connector that
 *   declared nothing.
 * @usage cd aimeat && pnpm exec vitest run test/unit/crew-runtime-presence.test.ts
 * @version-history
 *   v1.1.0 -- 2026-12-20 -- The view carries the declared `features`, verbatim, and [] where none
 *     were declared (wish-agentin-crew-v-lilehti-n-ytt-ajojen-kulutuksen-ja-ajon-katon).
 *   v1.0.0 -- 2026-12-20 -- Initial (wish-crew-valikot-vain-koneelle-jolla-crewaimeat-ajaa-agenttia).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const NODE = `crewrt-${randomUUID().slice(0, 8)}`;
const OWNER = 'alice';
const gaii = (name: string) => `${name}#${OWNER}@${NODE}`;

vi.mock('../../src/services/node/connected-daemons.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/node/connected-daemons.js')>();
  return {
    ...real,
    connectedDaemons: () => [
      { installId: 'inst-crew', principals: [gaii('crewbot')], target: gaii('crewbot'), runModes: ['spawn'], name: 'server', features: ['crew_def', 'record_spaces'] },
      { installId: 'inst-older', principals: [gaii('oldbot')], target: gaii('oldbot'), runModes: ['spawn'], name: 'laptop', features: ['record_spaces', 'task_scope'] },
      { installId: 'inst-plain', principals: [gaii('codebot')], target: gaii('codebot'), runModes: ['spawn'], name: 'workstation', features: null },
    ],
  };
});

const { runsCrews, crewRuntimesFor } = await import('../../src/services/crews/runtime-presence.js');
const { crewValidate, crewState, crewTryStart } = await import('../../src/services/crews/ops.js');
const { agentListRows } = await import('../../src/services/agent/list-view.js');

let deps: { storage: Storage; config: AimeatConfig };
const owner = { principal: `${OWNER}@${NODE}`, owner: OWNER, scopes: ['memory:read', 'memory:write'], roles: ['owner'], pipeline: 'test' };
const doc = { agent_name: 'x', agents: [], tasks: [] } as never;

beforeAll(async () => {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
  const now = new Date().toISOString();
  const make = (name: string, keyed: boolean) => storage.createAgent({
    name, owner: OWNER, gaii: gaii(name), capabilities: [], publicKey: keyed ? 'pk' : '', ...(keyed ? { enrolledAt: now } : {}),
    trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now,
  } as never);
  // crewbot, oldbot and codebot are on computers; chatbot has a key and no computer (a chat client);
  // newbot has no key yet and waits for whichever computer connects next.
  for (const name of ['crewbot', 'oldbot', 'codebot', 'chatbot']) await make(name, true);
  await make('newbot', false);
  deps = { storage, config };
});

describe('what a computer declared', () => {
  it('crew_def, or one of crewaimeat\'s earlier names, is a crew runtime; nothing or another name is not', () => {
    expect(runsCrews(['crew_def'])).toBe(true);
    expect(runsCrews(['record_spaces'])).toBe(true);
    expect(runsCrews(null)).toBe(false);
    expect(runsCrews([])).toBe(false);
    expect(runsCrews(['something_else'])).toBe(false);
  });
});

describe('one agent at a time', () => {
  it('names the computer and the reason for every kind of agent', async () => {
    const of = await crewRuntimesFor(deps, OWNER);
    const view = async (name: string) => of((await deps.storage.getAgent(gaii(name)))!);
    expect(await view('crewbot')).toEqual({ present: true, reason: 'computer_runs_crews', computer: { id: 'inst-crew', name: 'server' }, features: ['crew_def', 'record_spaces'] });
    expect(await view('oldbot')).toEqual({ present: true, reason: 'computer_runs_crews', computer: { id: 'inst-older', name: 'laptop' }, features: ['record_spaces', 'task_scope'] });
    expect(await view('codebot')).toEqual({ present: false, reason: 'computer_did_not_say', computer: { id: 'inst-plain', name: 'workstation' }, features: [] });
    expect(await view('chatbot')).toEqual({ present: false, reason: 'no_computer', computer: null, features: [] });
    expect((await view('newbot')).present).toBe(true);
    expect((await view('newbot')).reason).toBe('computer_waiting');
  });
});

describe('the crew operations ask it before the runtime', () => {
  it('an agent in a chat client is refused CREW_RUNTIME_ABSENT, not AGENT_OFFLINE', async () => {
    const out = await crewValidate(deps, owner, 'chatbot', doc);
    expect(out).toMatchObject({ ok: false, status: 409, code: 'CREW_RUNTIME_ABSENT' });
    expect((out as { message: string }).message).toMatch(/crewaimeat/);
  });

  it('an agent on a computer that declared nothing is refused CREW_RUNTIME_ABSENT naming the computer', async () => {
    const out = await crewTryStart(deps, owner, 'codebot', doc, 'hello');
    expect(out).toMatchObject({ ok: false, status: 409, code: 'CREW_RUNTIME_ABSENT' });
    expect((out as { message: string }).message).toContain('workstation');
  });

  it('an agent a crew runtime runs, while it is not on the tunnel, still reads AGENT_OFFLINE', async () => {
    const out = await crewValidate(deps, owner, 'crewbot', doc);
    expect(out).toMatchObject({ ok: false, status: 409, code: 'AGENT_OFFLINE' });
    expect((out as { message: string }).message).toContain('server');
  });

  it('the tab\'s read carries crew_runtime', async () => {
    const out = await crewState(deps, owner, 'chatbot');
    expect(out.ok).toBe(true);
    expect((out as { crew_runtime: unknown }).crew_runtime).toEqual({ present: false, reason: 'no_computer', computer: null, features: [] });
  });
});

describe('the agent list', () => {
  it('every row carries crew_runtime', async () => {
    const agents = await deps.storage.getAgentsByOwner(OWNER);
    const rowOf = await agentListRows(deps, OWNER, agents, { access: null, where: 'test' });
    const byName = Object.fromEntries(agents.map(a => [a.name, rowOf(a).crew_runtime as { present: boolean }]));
    expect(byName.crewbot.present).toBe(true);
    expect(byName.codebot.present).toBe(false);
    expect(byName.chatbot.present).toBe(false);
  });
});
