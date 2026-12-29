/**
 * @file test/unit/computer-removal-agent-move.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description an agent gets a new key on another computer while
 *   its old computer is removed. removeComputer compares the key it read and then writes, so a key that
 *   lands between the two is replaced by one nobody holds, and the agent on the other computer is cut off.
 * @usage cd aimeat && pnpm exec vitest run test/unit/computer-removal-agent-move.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial (found by a change-prover run).
 */
import { describe, it, expect } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { listConnectors, recordPlacement } from '../../src/services/connector/registry.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';
import { endAgentCredentials } from '../../src/services/agent/credential-cut.js';

const NODE = 'node-remove-move';
const GAII = `worker#alice@${NODE}`;
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const caller = { principal: `alice@${NODE}`, owner: 'alice', ownerGhii: `alice@${NODE}`, inPerson: true, kind: 'owner' } as unknown as CallerContext;

async function world(): Promise<Storage> {
    const storage = new SqliteStorage(':memory:') as unknown as Storage;
    const now = new Date().toISOString();
    await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', createdAt: now, updatedAt: now, totpEnabled: false } as never);
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    await storage.createAgent({
        name: 'worker', gaii: GAII, owner: 'alice', publicKey: 'key-on-old-pc', status: 'active', defaultScopes: ['memory:read'], identityVersion: 2,
        enrolledAt: now, createdAt: now, updatedAt: now, lastSeen: now, morselBalance: 0, trustScore: 0, capabilities: [],
    } as unknown as AgentRecord);
    await recordPlacement({ config, storage }, 'alice', ['worker'], 'old-pc');
    return storage;
}

/** What the enrolment of a move writes (routes/agents-v2/enrolment.ts): the cut with the new key, then the placement. */
async function moveTo(storage: Storage, id: string): Promise<void> {
    const now = new Date().toISOString();
    await endAgentCredentials(storage, GAII, { key: `key-on-${id}`, fields: { enrolledAt: now, lastSeen: now }, holderChanged: true, tunnel: null });
    await recordPlacement({ config, storage }, 'alice', ['worker'], id);
}

/** `storage` with the move run once, just before the `nth` call of `method`. */
function moveBefore(storage: Storage, method: string, nth: number): Storage {
    let calls = 0;
    return new Proxy(storage, {
        get(target, prop) {
            const v = Reflect.get(target, prop) as unknown;
            if (typeof v !== 'function') return v;
            const fn = v as (...a: unknown[]) => Promise<unknown>;
            return async (...a: unknown[]) => {
                if (prop === method && ++calls === nth) await moveTo(storage, 'new-pc');
                return fn.apply(target, a);
            };
        },
    });
}

describe('an agent that got its key on another computer while the old one is removed', () => {
    for (const [when, method, nth] of [
        ['before the old key is cut', 'revokeSessionsByGaii', 1],
        ['before the agent is put to wait', 'updateAgent', 2],
    ] as const) {
        it(`keeps that key when the move lands just ${when}`, async () => {
            const real = await world();
            const out = await removeComputer({ config, storage: moveBefore(real, method, nth) }, caller, 'old-pc', { inPerson: true });
            expect(out.ok).toBe(true);
            const row = (await listConnectors({ config, storage: real }, 'alice')).find(c => c.id === 'new-pc');
            expect(row?.agents).toEqual(['worker']);
            expect((await real.getAgent(GAII))?.publicKey).toBe('key-on-new-pc');
        });
    }
});
