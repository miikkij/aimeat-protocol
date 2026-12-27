/**
 * @file test/unit/crew-try-sites-and-seed-first.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two gaps in the crew operations (services/crews/ops.ts).
 *
 *   A TRIAL RAN A SITE LIST NOBODY APPROVED (F-c041a4bfb6). Every publishing path asks
 *   browserListRefusal: a browser site list that differs from the live one is published only by the
 *   owner in person. A trial ran the caller's own document on the owner's computer with no such
 *   check, so an agent could make the browser open sites the owner never approved. Now a trial asks
 *   the same check: the agent's trial with another list is refused 403 OWNER_APPROVES_SITES, and a
 *   list of the wrong shape 400 INVALID_CREW_DEF. KEPT: the owner in person, and an agent whose
 *   trial keeps the live list, go on to the runtime as before.
 *
 *   A SEED COULD REPLACE A DEFINITION (F-4fbba3817d). crewSeed refused an agent that had a
 *   definition, then asked a sibling's runtime over the tunnel, then published on whatever was live.
 *   A definition published while the sibling validated was replaced as the next revision. Now the
 *   seed writes the live key only when it is still absent, and answers 409 ALREADY_DEFINED.
 *
 *   Real SQLite storage in memory. The tunnel is a stand-in that answers `crew.validate`; the
 *   sibling's computer is a connector roster entry (connectedDaemons, mocked) that says it runs crews.
 * @usage cd aimeat && pnpm exec vitest run test/unit/crew-try-sites-and-seed-first.test.ts
 * @version-history
 *   2026-12-26 — Initial (security review portion 71, F-c041a4bfb6 and F-4fbba3817d).
 */
import { describe, it, expect, vi, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, AgentRecord } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';

const NODE = `crewseed-${randomUUID().slice(0, 6)}`;
const OWNER = 'alice';
const gaii = (name: string) => `${name}#${OWNER}@${NODE}`;

vi.mock('../../src/services/node/connected-daemons.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/services/node/connected-daemons.js')>();
  return {
    ...real,
    connectedDaemons: () => [
      { installId: null, principals: [gaii('sibling')], target: gaii('sibling'), runModes: ['spawn'], name: 'server', features: ['crew_def'] },
    ],
  };
});

const { crewTryStart, crewSeed } = await import('../../src/services/crews/ops.js');
const { publishCrewDef, readCrewState } = await import('../../src/services/crews/def-store.js');
const { provideNodeService } = await import('../../src/services/node/context.js');

let deps: { storage: Storage; config: AimeatConfig };
const agentCaller = { principal: gaii('sibling'), owner: OWNER, scopes: ['memory:write'], roles: ['agent'], pipeline: 'test' };
const ownerCaller = { principal: `${OWNER}@${NODE}`, owner: OWNER, scopes: [], roles: ['owner'], pipeline: 'test' };
const withSites = (sites: unknown) => ({ agents: [{ name: 'reader', role: 'reader', tools: ['browser'] }], tasks: [], browser_domains: sites }) as never;
const plain = (label: string) => ({ agents: [{ name: label, role: label }], tasks: [] }) as never;

/** What the sibling's runtime does while it validates: nothing, unless a test sets it. */
let duringValidate: (() => Promise<void>) | null = null;

beforeAll(async () => {
  const storage = new SqliteStorage(':memory:') as unknown as Storage;
  const config = { ...loadConfig().config, nodeId: NODE, aiProvenance: false } as AimeatConfig;
  const now = new Date().toISOString();
  for (const name of ['sibling', 'browsy', 'target', 'target2']) {
    await storage.createAgent({
      name, owner: OWNER, gaii: gaii(name), capabilities: [], publicKey: 'pk', enrolledAt: now,
      trustScore: 50, morselBalance: 0, createdAt: now, lastSeen: now,
    } as never);
  }
  deps = { storage, config };
  provideNodeService('tunnel', {
    isConnected: (g: string) => g === gaii('sibling'),
    invokeOnPrincipal: async () => {
      if (duringValidate) await duringValidate();
      return { ok: true, result: { errors: [] } };
    },
  } as never);
});

const agentOf = async (name: string) => (await deps.storage.getAgent(gaii(name))) as AgentRecord;

describe('a crew trial and the browser site list', () => {
  it('refuses an agent a trial whose site list the owner has not published, and starts nothing', async () => {
    const out = await crewTryStart(deps, agentCaller, 'browsy', withSites(['example.com']), 'read the front page');
    expect(out).toMatchObject({ ok: false, status: 403, code: 'OWNER_APPROVES_SITES' });
    expect((await readCrewState(deps.storage, await agentOf('browsy'))).published).toBeNull();
  });

  it('refuses a site list with the wrong shape', async () => {
    const out = await crewTryStart(deps, agentCaller, 'browsy', withSites(['http://example.com/x']), 'go');
    expect(out).toMatchObject({ ok: false, status: 400, code: 'INVALID_CREW_DEF' });
  });

  it('KEPT: the owner in person passes the site check and goes on to the runtime', async () => {
    const out = await crewTryStart(deps, ownerCaller, 'browsy', withSites(['example.com']), 'go');
    expect((out as { code?: string }).code).not.toBe('OWNER_APPROVES_SITES');
    expect((out as { code?: string }).code).not.toBe('INVALID_CREW_DEF');
  });

  it('KEPT: an agent whose trial keeps the live list goes on to the runtime', async () => {
    const out = await crewTryStart(deps, agentCaller, 'browsy', plain('reader'), 'go');
    expect((out as { code?: string }).code).not.toBe('OWNER_APPROVES_SITES');
  });
});

describe('a seed writes a first definition and never replaces one', () => {
  it('a definition published while the sibling validates stays, and the seed answers ALREADY_DEFINED', async () => {
    const target = await agentOf('target');
    duringValidate = async () => {
      duringValidate = null;
      const first = await publishCrewDef(deps, ownerCaller, target, plain('first'));
      expect(first.ok).toBe(true);
    };
    const out = await crewSeed(deps, agentCaller, 'target', plain('seeded'), 'sibling');
    expect(out).toMatchObject({ ok: false, status: 409, code: 'ALREADY_DEFINED' });
    const state = await readCrewState(deps.storage, target);
    expect((state.published?.doc as { agents: Array<{ name: string }> }).agents[0].name).toBe('first');
    expect(state.published?.revision).toBe(1);
    // The seed's own history copy does not stay behind as a revision nobody published.
    expect(state.versions.map(v => v.revision)).toEqual([1]);
  });

  it('KEPT: a seed of an agent with no definition writes revision 1, validated by the sibling', async () => {
    const out = await crewSeed(deps, agentCaller, 'target2', plain('seeded'), 'sibling');
    expect(out).toMatchObject({ ok: true, seeded: true, revision: 1, validatedBy: gaii('sibling') });
    const state = await readCrewState(deps.storage, await agentOf('target2'));
    expect((state.published?.doc as { agents: Array<{ name: string }> }).agents[0].name).toBe('seeded');
    expect(state.published?.validatedBy).toBe(gaii('sibling'));
  });

  it('KEPT: a seed of an agent that already has one is refused before anything is asked', async () => {
    const out = await crewSeed(deps, agentCaller, 'target2', plain('again'), 'sibling');
    expect(out).toMatchObject({ ok: false, status: 409, code: 'ALREADY_DEFINED' });
    const state = await readCrewState(deps.storage, await agentOf('target2'));
    expect((state.published?.doc as { agents: Array<{ name: string }> }).agents[0].name).toBe('seeded');
  });
});
