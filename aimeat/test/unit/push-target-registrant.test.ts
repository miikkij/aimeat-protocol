/**
 * @file test/unit/push-target-registrant.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A delivery target records who registered it and when that credential was issued
 *   (services/agent/v2-messaging-ops.ts setPushTarget), and the credential cut a key rotation and a
 *   migration make ends only the targets the agent's ended credentials registered
 *   (services/agent/credential-cut.ts endAgentCredentials, endTargetsItRegistered). Lifecycle Central
 *   decision of 2026-12-16; security review portion 19.
 *
 *   WHAT THIS PROVES, on real SQLite storage:
 *   - a rotation ends the target the agent's old credential registered for itself and the one it
 *     registered for a sibling (red before: both stayed);
 *   - the owner's target, a sibling's target for the agent and a target stored before the registrant
 *     was recorded stay;
 *   - a target the new credential registers after the cut stays, and a re-approval that keeps the
 *     agent's targets (no option) ends none;
 *   - a holder change still ends every target of the agent, and the old credential's target for the sibling.
 * @usage cd aimeat && pnpm exec vitest run test/unit/push-target-registrant.test.ts
 * @version-history
 *   2026-12-25 — The owner of the agents has an account; no case changed.
 *   2026-12-16 — Initial (security review portion 19).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { setPushTarget, listPushTargets, type Principal } from '../../src/services/agent/v2-messaging-ops.js';
import { endAgentCredentials } from '../../src/services/agent/credential-cut.js';
import { standingAccount } from '../helpers/standing-account.js';

const NODE_ID = 'aimeat-push-registrant-test';
const OWNER = 'alice';
const GHII = `${OWNER}@${NODE_ID}`;
const gaii = (name: string) => `${name}#${OWNER}@${NODE_ID}`;
const config = { nodeId: NODE_ID } as AimeatConfig;
const noClose = () => { /* no live connections in this test */ };

let storage: Storage;

const owner: Principal = { sub: OWNER, owner: OWNER, roles: ['owner'], scopes: [] };
/** An agent's credential, issued `agoMs` before now (a negative value: after now). */
const agentAuth = (name: string, agoMs: number): Principal => {
    const iatMs = Date.now() - agoMs;
    return { sub: gaii(name), owner: OWNER, roles: ['agent'], scopes: ['agent:write', 'messages:read'], iat: Math.floor(iatMs / 1000), iatMs };
};

async function makeAgent(name: string): Promise<void> {
    const now = new Date().toISOString();
    await storage.createAgent({
        name, owner: OWNER, gaii: gaii(name), publicKey: (await generateKeyPair()).publicKey, trustScore: 50, morselBalance: 0,
        capabilities: [], defaultScopes: ['agent:write', 'messages:read'], createdAt: now, lastSeen: now,
    } as never);
}

async function register(auth: Principal, label: string, principal?: string): Promise<string> {
    const out = await setPushTarget(storage, config, auth, { url: `https://hooks.example/${label}`, token: label, ...(principal ? { principal } : {}) });
    if (!out.ok) throw new Error(`${label}: ${out.code} ${out.message}`);
    return out.value.config.id;
}

/** The labels (tokens) of the targets registered for `principal`, read as the owner. */
async function labelsFor(principal: string): Promise<string[]> {
    const out = await listPushTargets(storage, config, owner, principal);
    if (!out.ok) throw new Error(out.message);
    return out.value.map(c => c.token ?? '').sort();
}

beforeAll(async () => {
    setThisNodeId(null);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    await standingAccount(storage, OWNER);
    await makeAgent('rotor');
    await makeAgent('sib');
    await makeAgent('mover');
});

describe('a delivery target records who registered it', () => {
    it('the agent itself, the owner in person and a sibling are each recorded by their identity', async () => {
        await register(agentAuth('rotor', 60_000), 'rotor-own');
        await register(owner, 'owner-for-rotor', gaii('rotor'));
        await register(agentAuth('sib', 60_000), 'sib-for-rotor', gaii('rotor'));
        await register(agentAuth('rotor', 60_000), 'rotor-for-sib', gaii('sib'));
        const listed = await listPushTargets(storage, config, owner, gaii('rotor'));
        expect(listed.ok).toBe(true);
        const by = Object.fromEntries((listed.ok ? listed.value : []).map(c => [c.token, c.registered_by]));
        expect(by).toEqual({ 'rotor-own': gaii('rotor'), 'owner-for-rotor': GHII, 'sib-for-rotor': gaii('sib') });
        const stored = (await storage.listAgentV2PushConfigs(OWNER, gaii('rotor'))).find(c => c.token === 'rotor-own')!;
        expect(Date.parse(stored.registeredCredentialIssuedAt!)).toBeLessThan(Date.now() - 59_000);
    });

    it('a replace records the replacer', async () => {
        const id = (await storage.listAgentV2PushConfigs(OWNER, gaii('rotor'))).find(c => c.token === 'owner-for-rotor')!.id;
        const out = await setPushTarget(storage, config, owner, { id, url: 'https://hooks.example/owner-for-rotor-2', token: 'owner-for-rotor' });
        expect(out.ok && out.value.config.registered_by).toBe(GHII);
        expect((await storage.getAgentV2PushConfig(OWNER, id))?.url).toBe('https://hooks.example/owner-for-rotor-2');
    });
});

describe('a key rotation or a migration ends only what the old credentials registered', () => {
    it('ends the old credential\'s targets, for itself and for the sibling, and keeps the owner\'s, the sibling\'s and an unrecorded one', async () => {
        const at = new Date(Date.now() - 120_000).toISOString();
        // A row stored before the registrant was recorded: no registeredBy.
        await storage.upsertAgentV2PushConfig({
            id: 'legacy-rotor', principal: gaii('rotor'), taskId: null, owner: OWNER, url: 'https://hooks.example/legacy', token: 'legacy',
            authSchemes: [], authCredentials: null, createdAt: at, updatedAt: at, lastSuccessAt: null, lastFailureAt: null, failCount: 0, disabledAt: null,
        });
        expect(await labelsFor(gaii('rotor'))).toEqual(['legacy', 'owner-for-rotor', 'rotor-own', 'sib-for-rotor']);

        const out = await endAgentCredentials(storage, gaii('rotor'), {
            key: (await generateKeyPair()).publicKey, holderChanged: false, endTargetsItRegistered: true, tunnel: null, closeConnections: noClose,
        });
        expect(out.pushTargetsEnded).toBe(2);
        expect(await labelsFor(gaii('rotor'))).toEqual(['legacy', 'owner-for-rotor', 'sib-for-rotor']);
        expect(await labelsFor(gaii('sib'))).toEqual([]);
    });

    it('use kept: the new credential\'s target stays, and a cut without the option ends nothing', async () => {
        await register(agentAuth('rotor', -1), 'rotor-new');
        const out = await endAgentCredentials(storage, gaii('rotor'), { holderChanged: false, tunnel: null, closeConnections: noClose });
        expect(out.pushTargetsEnded).toBe(0);
        expect(await labelsFor(gaii('rotor'))).toEqual(['legacy', 'owner-for-rotor', 'rotor-new', 'sib-for-rotor']);
    });

    it('a holder change ends every target of the agent and the old credential\'s target for a sibling', async () => {
        await register(agentAuth('mover', 60_000), 'mover-own');
        await register(owner, 'owner-for-mover', gaii('mover'));
        await register(agentAuth('mover', 60_000), 'mover-for-sib', gaii('sib'));
        await register(owner, 'owner-for-sib', gaii('sib'));
        const out = await endAgentCredentials(storage, gaii('mover'), {
            key: (await generateKeyPair()).publicKey, holderChanged: true, tunnel: null, closeConnections: noClose,
        });
        expect(out.pushTargetsEnded).toBe(3);
        expect(await labelsFor(gaii('mover'))).toEqual([]);
        expect(await labelsFor(gaii('sib'))).toEqual(['owner-for-sib']);
    });
});
