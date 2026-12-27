/**
 * @file test/unit/agent-proposal-bounds.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Agent proposals are bounded (security review portion 19, F-4d068360f9). With the real
 *   SQLite store and proposeAgent, the service both POST /v1/agents/v2/agent-proposals and
 *   aimeat_agent_propose call:
 *   - the shared anonymous principal and a visitor from another node are refused: nobody can approve
 *     what they propose (approval is the account holder in person), and each proposal added a record
 *     and an open item without limit;
 *   - an account holds at most MAX_WAITING_PROPOSALS waiting proposals;
 *   - the record answers to the memory write limits (the value size).
 *   The usage case: the owner's own agent proposes an agent, which waits for the owner.
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-proposal-bounds.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-16 — Initial (security review portion 19, FY2).
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import * as proposals from '../../src/services/agent/proposals.js';
import { listItems } from '../../src/services/open-items/open-items.js';

const NODE = 'aimeat-proposals';
let storage: Storage;
let config: AimeatConfig;

beforeEach(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', memoryMaxValueSizeKb: 16 };
    const now = new Date().toISOString();
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
});

const agentOfAlice = { sub: `helper#alice@${NODE}`, owner: 'alice', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const anonymous = { sub: `shared#anonymous@${NODE}`, owner: 'anonymous', roles: ['agent'], scopes: ['memory:read', 'memory:write'] };
const visitor = { sub: 'bob@other-node', owner: 'bob@other-node', roles: ['federated'], scopes: ['memory:read', 'memory:write'], federated: true };
const items = (owner: string) => listItems(storage, config, `${owner}@${NODE}`, owner);
const ask = (name: string, extra: Record<string, unknown> = {}) => ({ name, purpose: 'Reads the weekly sales and writes a short summary.', scopes: ['memory:read'], ...extra });

describe('agent proposals are bounded', () => {
    it('the shared anonymous principal cannot propose an agent, and nothing is stored', async () => {
        const out = await proposals.proposeAgent({ config, storage }, anonymous, ask('night-watch'));
        expect(out.ok).toBe(false);
        expect((out as { status: number }).status).toBe(403);
        expect(await proposals.listProposals({ config, storage }, 'anonymous')).toHaveLength(0);
        expect(await items('anonymous')).toHaveLength(0);
    });

    it('a visitor from another node cannot propose an agent', async () => {
        const out = await proposals.proposeAgent({ config, storage }, visitor as never, ask('night-watch'));
        expect(out.ok).toBe(false);
        expect((out as { status: number }).status).toBe(403);
        expect(await proposals.listProposals({ config, storage }, 'bob@other-node')).toHaveLength(0);
    });

    it(`an account holds at most MAX_WAITING_PROPOSALS waiting proposals`, async () => {
        const max = (proposals as unknown as { MAX_WAITING_PROPOSALS?: number }).MAX_WAITING_PROPOSALS ?? 50;
        for (let i = 0; i < max; i++) {
            const r = await proposals.proposeAgent({ config, storage }, agentOfAlice, ask(`helper-${i}`));
            expect(r.ok, JSON.stringify(r)).toBe(true);
        }
        const over = await proposals.proposeAgent({ config, storage }, agentOfAlice, ask('one-more'));
        expect(over.ok).toBe(false);
        expect((over as { status: number }).status).toBe(429);
        expect((await proposals.listProposals({ config, storage }, 'alice')).filter(p => p.state === 'proposed')).toHaveLength(max);
    });

    it('a proposal whose record is over the memory value limit is refused and not stored', async () => {
        const huge = { agents: [{ name: 'a', role: 'a', goal: 'x'.repeat(40_000) }], tasks: [{ id: 't', agent: 'a', description: '{{ctx.prompt}}' }] };
        const out = await proposals.proposeAgent({ config, storage }, agentOfAlice, ask('big-one', { crew_def: huge }));
        expect(out.ok).toBe(false);
        expect((out as { status: number }).status).toBe(413);
        expect(await proposals.listProposals({ config, storage }, 'alice')).toHaveLength(0);
        expect(await items('alice')).toHaveLength(0);
    });

    it('usage: the owner\'s own agent proposes an agent, which waits on the owner\'s list', async () => {
        const out = await proposals.proposeAgent({ config, storage }, agentOfAlice, ask('sales-summary'));
        expect(out.ok).toBe(true);
        const listed = await proposals.listProposals({ config, storage }, 'alice');
        expect(listed.map(p => [p.name, p.state])).toEqual([['sales-summary', 'proposed']]);
        expect(await items('alice')).toHaveLength(1);
    });
});
