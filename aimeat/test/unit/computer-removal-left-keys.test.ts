/**
 * @file test/unit/computer-removal-left-keys.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a removed computer still holds when its agents are not on its row any more: the same key
 *   that connected from another install id, a key that changed during the removal, the agents its agents
 *   made, and an agent that attached late. Beside each, the use that stays: an agent that moved keeps its
 *   key, and the healthy computer of an older agent keeps its settings. The tunnel is a stub.
 * @usage cd aimeat && pnpm exec vitest run test/unit/computer-removal-left-keys.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security reading of the customer's own agent computer).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { AgentRecord, Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import type { CallerContext } from '../../src/services/caller-context.js';
import { setActiveConnectTunnelManager, type ConnectTunnelManager } from '../../src/services/connect-tunnel/manager.js';
import { CONNECTORS_KEY, listConnectors, recordPlacement, startConnectorRegistry, syncConnectors, type StoredConnector } from '../../src/services/connector/registry.js';
import { emitTunnelIdentityAttached } from '../../src/services/tunnel-hooks/hooks.js';
import { removeComputer } from '../../src/services/agents/remove-computer.js';
import { endAgentCredentials } from '../../src/services/agent/credential-cut.js';

const NODE = 'node-left-keys';
const config = { ...loadConfig().config, nodeId: NODE } as AimeatConfig;
const gaiiOf = (name: string) => `${name}#alice@${NODE}`;
const owner = { principal: `alice@${NODE}`, owner: 'alice', ownerGhii: `alice@${NODE}`, inPerson: true, kind: 'owner' } as unknown as CallerContext;
let storage: Storage;
/** Install id → the agents its connection holds. */
let live: Record<string, string[]> = {};
let closed: Array<[string, string]> = [];

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    live = {}; closed = [];
    const now = new Date().toISOString();
    await storage.createGHII({ username: 'alice', nodeId: NODE, ghii: `alice@${NODE}`, displayName: 'alice', verificationLevel: 0, ownerName: 'alice', createdAt: now, updatedAt: now, totpEnabled: false } as never);
    await storage.createOwner({ name: 'alice', displayName: 'alice', publicKey: 'pk', roles: ['owner'], createdAt: now } as never);
    setActiveConnectTunnelManager({
        daemonsForOwner: () => Object.entries(live).filter(([, a]) => a.length).map(([installId, a]) => ({ installId, principals: a.map(gaiiOf), runModes: ['spawn'], name: installId, features: null })),
        isOnline: () => false, isConnected: () => false,
        closeForGaii: (g: string, reason: string) => { closed.push([g, reason]); for (const id of Object.keys(live)) live[id] = live[id]!.filter(n => gaiiOf(n) !== g); return 1; },
    } as unknown as ConnectTunnelManager);
});
afterEach(() => { setActiveConnectTunnelManager(null); vi.useRealTimers(); });

async function agent(name: string, more: Partial<AgentRecord> = {}): Promise<void> {
    const now = new Date().toISOString();
    await storage.createAgent({
        name, gaii: gaiiOf(name), owner: 'alice', publicKey: `key-${name}`, status: 'active', defaultScopes: ['memory:read'], identityVersion: 2,
        enrolledAt: now, createdAt: now, updatedAt: now, lastSeen: now, morselBalance: 0, trustScore: 0, capabilities: [], ...more,
    } as unknown as AgentRecord);
}
const ctx = () => ({ config, storage });
/** The connection of `id` holds these agents now, and the registry has seen it. */
async function connect(id: string, names: string[]): Promise<void> { live[id] = names; await syncConnectors(ctx(), 'alice'); }
async function away(id: string): Promise<void> { delete live[id]; await syncConnectors(ctx(), 'alice'); }
const row = async (id: string) => (await listConnectors(ctx(), 'alice')).find(c => c.id === id);
const keyOf = async (name: string) => (await storage.getAgent(gaiiOf(name)))?.publicKey;
const remove = (id: string, s: Storage = storage, caller = owner) => removeComputer({ config, storage: s }, caller, id, { inPerson: caller === owner, connected: true });

describe('the same key connects from another install id', () => {
    it('the removal of the first computer ends the key, and names the agent before and after', async () => {
        await agent('worker');
        await connect('pc-1', ['worker']);
        await away('pc-1');
        await connect('pc-x', ['worker']);
        expect((await row('pc-1'))?.agents).toEqual([]);
        expect((await row('pc-1'))?.signed_in_before).toEqual(['worker']);
        const out = await remove('pc-1');
        expect(out.ok && out.data.keys_ended).toEqual(['worker']);
        expect(await keyOf('worker')).not.toBe('key-worker');
    });

    it('also when that connection closed again before the registry looked', async () => {
        await agent('worker');
        await connect('pc-1', ['worker']);
        await away('pc-1');
        await connect('pc-x', []);
        await recordPlacement(ctx(), 'alice', [], 'pc-x');
        await syncConnectors(ctx(), 'alice', { id: 'pc-x', agents: ['worker'] });
        expect((await row('pc-1'))?.signed_in_before).toEqual(['worker']);
    });

    it('an agent that moved has another key, and keeps it', async () => {
        await agent('worker');
        await connect('pc-1', ['worker']);
        await away('pc-1');
        await endAgentCredentials(storage, gaiiOf('worker'), { key: 'key-on-pc-2', holderChanged: true, tunnel: null });
        await recordPlacement(ctx(), 'alice', ['worker'], 'pc-2');
        await connect('pc-2', ['worker']);
        expect((await row('pc-1'))?.signed_in_before).toEqual([]);
        const out = await remove('pc-1');
        expect(out.ok && out.data.keys_ended).toEqual([]);
        expect(await keyOf('worker')).toBe('key-on-pc-2');
    });

    it('a new key that signed in elsewhere without a placement is not taken for the old one', async () => {
        await agent('worker');
        await connect('pc-1', ['worker']);
        await away('pc-1');
        await endAgentCredentials(storage, gaiiOf('worker'), { key: 'key-on-pc-2', holderChanged: true, tunnel: null });
        await connect('pc-2', ['worker']);
        expect((await row('pc-1'))?.signed_in_before).toEqual([]);
    });

    it('a removed agent leaves nothing of its key on the record', async () => {
        await agent('worker');
        await connect('pc-1', ['worker']);
        await away('pc-1');
        await connect('pc-x', ['worker']);
        const { forgetPlacement } = await import('../../src/services/connector/registry.js');
        await forgetPlacement(ctx(), 'alice', 'worker');
        const reg = (await storage.getMemory(`alice@${NODE}`, CONNECTORS_KEY))!.value as { connectors: StoredConnector[] };
        expect(JSON.stringify(reg)).not.toContain('key-worker');
    });
});

describe('an agent gets a new key on the same computer while it is removed', () => {
    it('the call says to send it again, the row stays, and the second call ends the new key', async () => {
        await agent('first'); await agent('second');
        await connect('pc-1', ['first', 'second']);
        await away('pc-1');
        let done = false;
        const held = new Proxy(storage, {
            get(target, prop) {
                const v = Reflect.get(target, prop) as unknown;
                if (typeof v !== 'function') return v;
                const fn = v as (...a: unknown[]) => Promise<unknown>;
                return async (...a: unknown[]) => {
                    const out = await fn.apply(target, a);
                    // What a new approval on this computer writes: another key, and no placement.
                    if (prop === 'updateAgent' && !done) { done = true; await storage.updateAgent(gaiiOf('second'), { publicKey: 'key-new-on-pc-1' }); }
                    return out;
                };
            },
        });
        const out = await remove('pc-1', held);
        expect(out).toMatchObject({ ok: false, status: 503, code: 'RETRY' });
        expect((await row('pc-1'))?.agents).toContain('second');
        const again = await remove('pc-1');
        expect(again.ok && [...again.data.keys_ended].sort()).toEqual(['first', 'second']);
        expect(await keyOf('second')).not.toBe('key-new-on-pc-1');
        expect(await row('pc-1')).toBeUndefined();
    });
});

describe('what the computers that stay are told', () => {
    it('the healthy computer of an older agent keeps its files: only its connection ends', async () => {
        await agent('older', { identityVersion: 1 }); await agent('worker');
        await connect('pc-1', ['older', 'worker']);
        await away('pc-1');
        await connect('pc-2', ['older']);
        const out = await remove('pc-1');
        expect(out.ok && out.data.sign_in_again).toEqual(['older']);
        expect(closed).toContainEqual([gaiiOf('older'), 'rekeyed']);
        // The agent that is on the removed computer is forgotten there, as at a move.
        expect(closed).toContainEqual([gaiiOf('worker'), 'moved']);
    });
});

describe('the agents that the computer\'s agents made', () => {
    it('are named, also the ones those made, and their keys stay for the owner to decide', async () => {
        await agent('worker');
        await agent('helper', { registeredBy: gaiiOf('worker') });
        await agent('grandchild', { registeredBy: gaiiOf('helper') });
        await agent('on-another', { registeredBy: gaiiOf('worker') });
        await agent('own', { registeredBy: `alice@${NODE}` });
        await connect('pc-1', ['worker']);
        await away('pc-1');
        await connect('pc-2', ['on-another']);
        const out = await remove('pc-1');
        expect(out.ok && out.data.keys_ended).toEqual(['worker']);
        expect(out.ok && out.data.made_there).toEqual(['grandchild', 'helper']);
        expect(await keyOf('helper')).toBe('key-helper');
    });
});

describe('an agent that attaches to an open connection', () => {
    it('is on the computer\'s stored row soon after, not only while the connection lives', async () => {
        await agent('worker'); await agent('late');
        await connect('pc-1', ['worker']);
        vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
        const stop = startConnectorRegistry(ctx());
        try {
            live['pc-1'] = ['worker', 'late'];
            emitTunnelIdentityAttached({ nodeId: NODE, principal: gaiiOf('late'), owner: 'alice', installId: 'pc-1' });
            await vi.advanceTimersByTimeAsync(2_500);
        } finally { stop(); vi.useRealTimers(); }
        const stored = async () => ((await storage.getMemory(`alice@${NODE}`, CONNECTORS_KEY))!.value as { connectors: StoredConnector[] }).connectors.find(c => c.id === 'pc-1')?.agents;
        await vi.waitFor(async () => expect(await stored()).toEqual(['late', 'worker']));
    });
});
