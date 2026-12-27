/**
 * @file test/unit/operator-services-ended-terms.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator services beside the change of security review portion 49: a scheduled AI
 *   run of the service's agent after the private read ended, a term that ended while the service was
 *   off and begins again, and two sweeps at the same moment.
 * @usage cd aimeat && pnpm exec vitest run test/unit/operator-services-ended-terms.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (change-prover, security review portion 49).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach } from 'vitest';
import { randomUUID } from 'node:crypto';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage, DeviceAuthorizationRecord } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { loadConfig } from '../../src/config.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { OPERATOR_SERVICE_PROVISION_SCOPE } from '../../src/utils/scope-coverage.js';
import { operatorServiceDecision, type ProvisionAuth } from '../../src/services/operator-services/eligibility.js';
import { approveForOperatorService } from '../../src/routes/agents/device-auth-operator-service.js';
import { serviceOffForMe } from '../../src/services/operator-services/person-switch.js';
import { sweepOperatorServices } from '../../src/services/operator-services/sweep.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { scheduleActor } from '../../src/services/schedule/actor.js';
import { aiScheduleFireViewer } from '../../src/services/schedule/ai-read.js';
import { readerForCaller } from '../../src/services/classification/reader.js';
import { readAiRecords } from '../../src/services/ai-inputs/inputs.js';
import { agentScopesNow } from '../../src/auth/effective-scopes.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';
import { provideNodeService } from '../../src/services/node/context.js';

const NODE = 'prover49b-osv';
const SVC = 'desk-helper';
const OP = 'oper';
const CRED = `desk-service#${OP}@${NODE}`;
const PR = 'memory:read-as-owner';
const W2 = ['memory:read', 'memory:write'];
const REASON = 'It reads your private notes to answer the questions you send to the desk.';
const READS = { scopes: [...W2, PR], private_read_reason: REASON };

let storage: Storage;
let config: AimeatConfig;
const tunnelCalls: Array<[string, boolean]> = [];
const entry = (over: Record<string, unknown> = {}) => ({
    id: SVC, display_name: 'Desk Helper', description: 'Writes a summary of each desk question for you.',
    credential_agent: 'desk-service', scopes: W2, enabled: true, ...over,
}) as AimeatConfig['operatorServices'][number];
const credAuth: ProvisionAuth = { kind: 'agent', sub: CRED, owner: OP, roles: ['agent'], scopes: [OPERATOR_SERVICE_PROVISION_SCOPE, 'memory:read'] };
const gaiiOf = (account: string) => `${SVC}#${account}@${NODE}`;
const setEntry = (over: Record<string, unknown>) => { config = { ...config, operatorServices: [entry(over)] }; };
const deps = () => ({ storage, config, closeMcpSessions: () => 0 });

async function person(name: string, roles = ['owner']): Promise<string> {
    const at = new Date().toISOString();
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles, createdAt: at } as never);
    await storage.createGHII({
        username: name, nodeId: NODE, ghii: `${name}@${NODE}`, displayName: name, verificationLevel: 0,
        ownerName: name, totpEnabled: false, morselBalance: 0, loginCount: 0, createdAt: at, updatedAt: at,
    } as never);
    return name;
}

async function provision(account: string, hooks: Parameters<typeof approveForOperatorService>[6] = {}) {
    const d = await operatorServiceDecision({ storage, config }, { auth: credAuth, agentName: SVC, ownerName: account, requested: undefined });
    if (d.kind !== 'approve') return { decision: d, outcome: null };
    const now = new Date();
    const rec = {
        deviceCode: randomUUID(), userCode: randomUUID().slice(0, 9), ownerName: account, agentName: SVC, status: 'pending',
        createdAt: now.toISOString(), expiresAt: new Date(now.getTime() + 600_000).toISOString(), pollInterval: 5, mode: 'interactive',
    } as DeviceAuthorizationRecord;
    await storage.createDeviceAuth(rec);
    return { decision: d, outcome: await approveForOperatorService(config, storage, d, rec, CRED, undefined, hooks) };
}

/** Run `fn` while the node cannot delete an agent. */
async function withoutDelete<T>(fn: () => Promise<T>): Promise<T | null> {
    const real = storage.deleteAgent;
    storage.deleteAgent = async () => { throw new Error('forced'); };
    try { return await fn(); } catch { return null; } finally { storage.deleteAgent = real; }
}

const kinds = async (account: string) => (await storage.listMemory(`${account}@${NODE}`, { prefix: 'notif.' }))
    .map((m) => m.value as { type?: string; body?: string }).filter((n) => String(n.type).startsWith('operator_service'));
const count = async (account: string, type: string) => (await kinds(account)).filter((n) => n.type === type).length;

beforeAll(async () => {
    setThisNodeId(NODE);
    const nodeKeys = await generateKeyPair();
    await initNodeKeys(nodeKeys.publicKey, nodeKeys.privateKey);
});

beforeEach(async () => {
    bindStopState(NO_STOPS);
    tunnelCalls.length = 0;
    provideNodeService('tunnel', { setStopped: (g: string, s: boolean) => { tunnelCalls.push([g, s]); }, stoppedOf: () => undefined,
        isConnected: () => false, closeForGaii: () => {}, notifyScopesChanged: () => {} } as never);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: NODE, baseUrl: 'https://node.test', maxAgentScopes: ['*'], operatorServices: [entry()] };
    await person(OP, ['owner', 'operator']);
    const at = new Date().toISOString();
    await storage.createAgent({
        name: 'desk-service', owner: OP, gaii: CRED, publicKey: 'pk-cred', trustScore: 50, morselBalance: 0, capabilities: [],
        defaultScopes: credAuth.scopes, createdAt: at, lastSeen: at,
    } as never);
});
afterEach(() => { bindStopState(NO_STOPS); });

describe('the private read ended', () => {
    it('a scheduled AI run the service\'s agent made does not read the person\'s private records', async () => {
        const reads = async (account: string, end: boolean): Promise<string> => {
            await person(account);
            await provision(account);
            const ghii = `${account}@${NODE}`;
            const at = new Date().toISOString();
            await storage.setMemory({ key: 'notes.budget', ownerGaii: ghii, value: `budget secret of ${account}`, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
            if (end) await withoutDelete(() => serviceOffForMe(deps(), account, SVC));
            // As services/schedule/ai-job.ts runAiJobNow reads the inputs of a fire.
            const job = { id: `job-${account}`, createdBy: gaiiOf(account), createdByAgent: true, ownerScope: ghii, createdAt: new Date(Date.now() + 1000).toISOString(),
                input: { prompt: 'Sum it up', inputKeys: ['notes.budget'] } };
            const actor = await scheduleActor(storage, job as never);
            if (!actor.ok) return `no run: ${actor.reason}`;
            const viewer = await aiScheduleFireViewer(storage, config, job as never, actor);
            const reader = readerForCaller({ storage, config }, { gaii: actor.principal, owner: account, roles: [...actor.roles], scopes: [...actor.scopes] });
            try {
                return JSON.stringify(await readAiRecords({ storage, config }, reader, ghii, [{ key: 'notes.budget', namespace: ghii }], { capability: 'text' }, viewer));
            } catch (err) { return `refused: ${String(err)}`; }
        };
        setEntry(READS);
        initSessionAuth(storage, config);
        expect(await reads('gina', false), 'while the read holds').toContain('budget secret of gina');
        const after = await reads('hugo', true);
        expect(await agentScopesNow(storage, gaiiOf('hugo')), 'a request of the agent has lost the word').not.toContain(PR);
        expect(after, 'after the person switched it off').not.toContain('budget secret of hugo');
    });
});

describe('the notice of a term that begins', () => {
    it('tells a required switch that ended while the service was off and begins again later', async () => {
        const alice = await person('alice');
        setEntry({ required: true });
        await provision(alice);
        setEntry({ required: true, enabled: false });
        await sweepOperatorServices(deps());
        expect(await storage.getAgent(gaiiOf(alice))).toBeNull();
        // On again, not required: the agent comes back and the person may switch it off.
        setEntry({ required: false });
        await sweepOperatorServices(deps());
        expect((await provision(alice)).outcome).toMatchObject({ ok: true });
        const before = (await kinds(alice)).length;
        setEntry({ required: true });
        await sweepOperatorServices(deps());
        expect((await kinds(alice)).length - before, 'a notice that the service is required now').toBe(1);
    });

    it('sends one notice when two sweeps run at the same moment', async () => {
        const bob = await person('bob');
        await provision(bob);
        setEntry({ required: true });
        await Promise.all([sweepOperatorServices(deps()), sweepOperatorServices(deps())]);
        expect(await count(bob, 'operator_service_terms')).toBe(1);
    });
});
