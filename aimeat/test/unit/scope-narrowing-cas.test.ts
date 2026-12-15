/**
 * @file test/unit/scope-narrowing-cas.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The narrowing of an agent's `*` (services/scope/narrowing.ts) and an owner's edit of the
 *   same agent's permissions, on the real SQLite store. The narrowing reads the agent, then waits for
 *   the scope-use record; an owner's edit that lands in that wait must stay. Before the 2026-12-15
 *   security review fix (F-4e5d9d52d6) the narrowing wrote its list unconditionally, over the edit, and
 *   gave back a word outside every wildcard that the owner had just taken away.
 *   Use kept: with no edit in between, the owner's narrowing gives the agent the words it used.
 * @usage cd aimeat && pnpm exec vitest run test/unit/scope-narrowing-cas.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (security review, F-4e5d9d52d6).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { SCOPES_OUTSIDE_WILDCARD } from '../../src/utils/scope-coverage.js';
import { SCOPE_USE_KEY, writeScopeUse } from '../../src/services/scope/use.js';
import { narrowAgent } from '../../src/services/scope/narrowing.js';

const NODE = 'aimeat-narrow-cas';
const OWNER = 'olga';
const GHII = `${OWNER}@${NODE}`;
const OUTSIDE = SCOPES_OUTSIDE_WILDCARD[0];
let base: Storage;
/** Run once inside the narrowing's wait for the scope-use record, then cleared. */
let duringRead: (() => Promise<void>) | null = null;
let storage: Storage;

async function agentWith(name: string, scopes: string[]): Promise<string> {
    const gaii = `${name}#${OWNER}@${NODE}`;
    const now = new Date(Date.now() - 20 * 86_400_000).toISOString();
    await base.createAgent({ name, owner: OWNER, gaii, publicKey: 'pk', trustScore: 50, morselBalance: 0, capabilities: [], defaultScopes: scopes, createdAt: now, lastSeen: now } as never);
    const since = new Date(Date.now() - 15 * 86_400_000).toISOString();
    const record = (await base.getMemory(GHII, SCOPE_USE_KEY))?.value as { agents: Record<string, unknown> } | undefined;
    await writeScopeUse(base, GHII, { agents: { ...(record?.agents ?? {}), [name]: { since, words: { 'memory:read': since, 'messages:send': since } } } } as never);
    return gaii;
}

beforeAll(async () => {
    setThisNodeId(NODE);
    base = new SqliteStorage(':memory:') as unknown as Storage;
    await base.createOwner({ name: OWNER, displayName: OWNER, publicKey: 'pk', roles: ['owner'], createdAt: new Date().toISOString() } as never);
    // The store the narrowing uses: the real one, with a hook in the read of the scope-use record.
    storage = new Proxy(base, {
        get(target, prop, receiver) {
            const v = Reflect.get(target, prop, receiver) as unknown;
            if (prop === 'getMemory' && typeof v === 'function') {
                return async (ns: string, key: string) => {
                    if (key === SCOPE_USE_KEY && duringRead) { const run = duringRead; duringRead = null; await run(); }
                    return (v as (a: string, b: string) => Promise<unknown>).call(target, ns, key);
                };
            }
            return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
        },
    });
}, 60_000);

afterAll(() => { setThisNodeId(null); });

describe('narrowAgent and an owner\'s edit at the same moment', () => {
    it('use kept: the owner narrows an agent holding "*" to the words it used', async () => {
        const gaii = await agentWith('plain', ['*']);
        const out = await narrowAgent(storage, GHII, { gaii });
        expect(out.ok).toBe(true);
        expect([...((await base.getAgent(gaii))?.defaultScopes ?? [])].sort()).toEqual(['memory:read', 'messages:send']);
    });

    it('an owner\'s edit that took a word away while the narrowing waited stays taken away', async () => {
        const gaii = await agentWith('racer', ['*', OUTSIDE]);
        // The owner removes the word outside every wildcard while the narrowing reads the use record.
        duringRead = async () => { await base.updateAgent(gaii, { defaultScopes: ['*'] }); };
        const out = await narrowAgent(storage, GHII, { gaii });
        expect(duringRead, 'the edit ran inside the narrowing').toBeNull();
        expect(out.ok).toBe(true);
        const held = (await base.getAgent(gaii))?.defaultScopes ?? [];
        expect(held, `the narrowing gave back ${OUTSIDE}: ${JSON.stringify(held)}`).not.toContain(OUTSIDE);
        expect([...held].sort()).toEqual(['memory:read', 'messages:send']);
    });

    it('an owner\'s edit that took "*" away meanwhile is kept, and the narrowing writes nothing', async () => {
        const gaii = await agentWith('stopped', ['*']);
        duringRead = async () => { await base.updateAgent(gaii, { defaultScopes: ['memory:read'] }); };
        const out = await narrowAgent(storage, GHII, { gaii });
        expect((await base.getAgent(gaii))?.defaultScopes).toEqual(['memory:read']);
        expect(out.ok ? 'written' : out.code).toBe('NOT_WILDCARD');
    });
});
