/**
 * @file test/unit/agent-limit-on-a-move.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person who moves their home here with a move key brings agents of their old home
 *   (services/identity/move-key.ts): the account gets no more of them than it may have
 *   (services/agent/agent-limit.ts; consumer accounts phase 6). The old home is a node nobody here knows, so
 *   the person alone signs everything the move is made of. A move the old home confirmed brings every agent.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-limit-on-a-move.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-27 — Initial.
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { randomUUID } from 'node:crypto';
import { requirePostgresWhenAsked } from './postgres-arm.js';
import { twoProviders } from './erasure-test-kit.js';
import { createStorage } from '../../src/storage/storage-factory.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { provisionOwner } from '../../src/services/owner/provisioning.js';
import { createMoveKey, storedHomeLog } from '../../src/services/identity-record/person-store.js';
import { moveWithKey } from '../../src/services/identity/move-key.js';
import { makeAgents } from '../../src/services/identity/move-new.js';
import { agentLimitRefusal, countedAgents } from '../../src/services/agent/agent-limit.js';

requirePostgresWhenAsked('agent-limit-on-a-move');
const { names, storageOf } = twoProviders(['sqlite', ...(process.env.DATABASE_URL ? ['postgres-kysely'] : [])]);
const OLD = 'aimeat-unit-limit-old';
const HERE = 'aimeat-unit-limit-new';
const cfg = (nodeId: string): AimeatConfig => ({ ...loadConfig({}).config, nodeId, baseUrl: `https://${nodeId}.test`, federationTimeoutMs: 200, agentsMaxPerAccount: 2 });

beforeAll(async () => { for (const n of names) { const k = await generateKeyPair(); await storageOf(n).setNodeKey(k.publicKey, k.privateKey); } });

describe.each(names)('%s', (which) => {
  it('a move with six agents is refused and changes nothing; the same move with two is taken', async () => {
    const s = storageOf(which);
    const me = `carol${randomUUID().slice(0, 8)}`;
    await provisionOwner(s, cfg(HERE), { via: 'provisioning', username: me, displayName: me, noWelcomeBonus: true });
    const old = await createStorage({ provider: 'sqlite', sqlitePath: ':memory:' });
    const k = await generateKeyPair(); await old.setNodeKey(k.publicKey, k.privateKey);
    await provisionOwner(old, cfg(OLD), { via: 'provisioning', username: me, displayName: me, noWelcomeBonus: true });
    const moveKey = (await createMoveKey(old, cfg(OLD), `${me}@${OLD}`)).privateKey;
    const log = await storedHomeLog(old, `${me}@${OLD}`);
    const agents = [];
    for (let i = 0; i < 6; i++) agents.push({ gaii: `helper${i}#${me}@${OLD}`, public_key: (await generateKeyPair()).publicKey, default_scopes: ['*'] });

    const move = (bring: unknown[]) =>
      moveWithKey({ storage: s, config: cfg(HERE), peers: new Map() }, `${me}@${HERE}`, { move_key: moveKey, log, agents: bring as never });
    const before = await storedHomeLog(s, `${me}@${HERE}`);
    const out = await move(agents);
    const held = countedAgents(cfg(HERE), await s.getAgentsByOwner(me));
    // The same account asks for one more agent the ordinary way, so the limit is in force for it.
    const next = await agentLimitRefusal({ storage: s, config: cfg(HERE) }, { owner: me, name: 'onemore' });
    expect({ moved: out.ok || out.code, held, next: next?.code }).toMatchObject({ next: held >= 2 ? 'AGENT_LIMIT' : undefined });
    expect(held, `the move answered ${JSON.stringify(out).slice(0, 200)}; ${next?.message}`).toBeLessThanOrEqual(2);
    expect(out).toMatchObject({ ok: false, status: 409, code: 'AGENT_LIMIT' });
    expect(await storedHomeLog(s, `${me}@${HERE}`), 'the account keeps the identifier it had').toEqual(before);

    expect(await move(agents.slice(0, 2)), 'use kept: a move that fits').toMatchObject({ ok: true, move: { counts: { agents: 2 } } });
    expect((await s.getAgentsByOwner(me)).map(a => a.name).sort()).toEqual(['helper0', 'helper1']);
  });

  it('a move the old home confirmed brings every agent, and the next new one is refused', async () => {
    const s = storageOf(which);
    const me = `dave${randomUUID().slice(0, 8)}`;
    await provisionOwner(s, cfg(HERE), { via: 'provisioning', username: me, displayName: me, noWelcomeBonus: true });
    const list = await Promise.all([0, 1, 2].map(async i => ({ name: `helper${i}`, public_key: (await generateKeyPair()).publicKey, scopes: ['*'] })));
    expect(await makeAgents({ storage: s, config: cfg(HERE), peers: new Map() }, me, list)).toBe(3);
    expect(await agentLimitRefusal({ storage: s, config: cfg(HERE) }, { owner: me, name: 'onemore' })).toMatchObject({ code: 'AGENT_LIMIT' });
  });
});
