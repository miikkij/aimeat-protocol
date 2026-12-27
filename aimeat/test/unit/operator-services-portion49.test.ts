/**
 * @file test/unit/operator-services-portion49.test.ts
 * @description Security review portion 49, the operator services, over a real SQLite storage. An agent
 *   whose removal failed stays the service's until it is gone: a second press ends it (F-98ae2a5f11),
 *   turning the service back on keeps the fences (F-364f27f9dd), the private read does not come back with
 *   the entry gone (F-6c52a7a26f), and an approval that could not be undone names its agent. A term that
 *   begins after the first notice is told (F-b2100d2fd3). The restore of a required agent never raises
 *   the clearance from an unknown approver (F-9fe0d07aae), lifts only the person's own stop
 *   (F-ea911e54c5), and starts the agent as any start does (coherence remark 1). An erased operator is not
 *   named in other people's lines (F-25962f194e), and the service does not read who switched it off or
 *   why (F-4630ab8f2a). Each with the use that must go on working.
 * @usage pnpm exec vitest run test/unit/operator-services-portion49.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 49).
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
import { OPERATOR_SERVICE_PROVISION_SCOPE, OPERATOR_ADMIN_SCOPE } from '../../src/utils/scope-coverage.js';
import { operatorServiceDecision, type ProvisionAuth } from '../../src/services/operator-services/eligibility.js';
import { approveForOperatorService } from '../../src/routes/agents/device-auth-operator-service.js';
import { readLine } from '../../src/services/operator-services-record/ledger.js';
import { serviceOffForMe, serviceOnForMe } from '../../src/services/operator-services/person-switch.js';
import { setServiceForAccount, type SwitchCaller } from '../../src/services/operator-services/operator-switch.js';
import { sweepOperatorServices } from '../../src/services/operator-services/sweep.js';
import { isOperatorServiceAgent } from '../../src/services/operator-services-record/agent-check.js';
import { privateReadHolds } from '../../src/services/operator-services/private-read.js';
import { operatorServiceAccounts } from '../../src/services/operator-services/listing.js';
import { eraseOwner } from '../../src/services/owner/erasure.js';
import { initSessionAuth } from '../../src/auth/middleware.js';
import { pulseInstanceServer } from '../../src/services/living/pulse.js';
import { setAgentStopped } from '../../src/services/agent/stop.js';
import { bindStopState, NO_STOPS } from '../../src/services/agent-record/stop-rules.js';
import { provideNodeService } from '../../src/services/node/context.js';

const NODE = 'osvp49-node';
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
const operator = (name = OP): SwitchCaller => ({ kind: 'owner', sub: name, owner: name, roles: ['owner', 'operator'], scopes: [], principal: `${name}@${NODE}` });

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

describe('an agent whose removal failed stays the service\'s until it is gone', () => {
    it('the person\'s second press of off ends it (F-98ae2a5f11)', async () => {
        const alice = await person('alice');
        await provision(alice);
        expect(await withoutDelete(() => serviceOffForMe(deps(), alice, SVC))).toBeNull();
        expect(await storage.getAgent(gaiiOf(alice))).not.toBeNull();
        expect(await serviceOffForMe(deps(), alice, SVC)).toMatchObject({ ok: true, data: { state: 'removed', agent_removed: true } });
        expect(await storage.getAgent(gaiiOf(alice))).toBeNull();
        // A third press finds nothing to end, and says so.
        expect(await serviceOffForMe(deps(), alice, SVC)).toMatchObject({ ok: true, data: { agent_removed: false } });
    });

    it('the operator\'s repeated account_off ends it (F-98ae2a5f11)', async () => {
        const bob = await person('bob');
        await provision(bob);
        expect(await withoutDelete(() => setServiceForAccount(deps(), operator(), SVC, bob, { on: false }))).toBeNull();
        expect(await setServiceForAccount(deps(), operator(), SVC, bob, { on: false })).toMatchObject({ ok: true, data: { agent_ended: true } });
        expect(await storage.getAgent(gaiiOf(bob))).toBeNull();
    });

    it('turning the service back on keeps the fences, and the service connects its agent again (F-364f27f9dd)', async () => {
        const carol = await person('carol');
        await provision(carol);
        await withoutDelete(() => serviceOffForMe(deps(), carol, SVC));
        expect(await serviceOnForMe(deps(), carol, SVC)).toMatchObject({ ok: true, data: { was_off: true } });
        expect(await isOperatorServiceAgent(storage, config, gaiiOf(carol))).toBe(true);
        expect((await provision(carol)).outcome).toMatchObject({ ok: true });
        expect((await readLine(storage, NODE, SVC, carol))?.state).toBe('active');
        expect(await isOperatorServiceAgent(storage, config, gaiiOf(carol))).toBe(true);
    });

    it('the person\'s own agent under the service\'s name is left alone by both switches', async () => {
        const dave = await person('dave');
        await provision(dave);
        await serviceOffForMe(deps(), dave, SVC);
        const at = new Date(Date.now() + 5).toISOString();
        await storage.createAgent({ name: SVC, owner: dave, gaii: gaiiOf(dave), publicKey: 'pk-own', trustScore: 50, morselBalance: 0,
            capabilities: [], defaultScopes: ['memory:read'], createdAt: at, lastSeen: at } as never);
        expect(await serviceOffForMe(deps(), dave, SVC)).toMatchObject({ ok: true, data: { agent_removed: false } });
        expect(await setServiceForAccount(deps(), operator(), SVC, dave, { on: false })).toMatchObject({ ok: true, data: { agent_ended: false } });
        expect(await storage.getAgent(gaiiOf(dave))).not.toBeNull();
    });

    it('the private read does not come back when the entry goes (F-6c52a7a26f)', async () => {
        const erin = await person('erin');
        setEntry(READS);
        await provision(erin);
        const agent = (await storage.getAgent(gaiiOf(erin)))!;
        expect(await privateReadHolds(storage, config, agent)).toBe(true);
        await withoutDelete(() => serviceOffForMe(deps(), erin, SVC));
        expect(await privateReadHolds(storage, config, agent)).toBe(false);
        config = { ...config, operatorServices: [] };
        expect(await privateReadHolds(storage, config, agent)).toBe(false);
    });

    it('a living document the service\'s agent holds is not filled from private records once the read ended', async () => {
        const gathered = async (account: string, end: boolean): Promise<boolean> => {
            await person(account);
            await provision(account);
            const at = new Date().toISOString();
            await storage.setMemory({ key: 'notes.budget', ownerGaii: `${account}@${NODE}`, value: `budget secret of ${account}`, visibility: 'private', tags: [], ttlHours: null, version: 1, createdAt: at, updatedAt: at } as never);
            if (end) await withoutDelete(() => serviceOffForMe(deps(), account, SVC));
            await pulseInstanceServer(storage, config, gaiiOf(account), { orgId: `o-${account}`, wsId: 'ws1', docId: 'd1' }, { title: 'Plan', charter: { scope: 'budget' }, template: [{ slot: 's1', section: 'budget' }] });
            const { items } = await storage.listAllMemory({ prefix: `organism.o-${account}.w.ws1.`, limit: 50 });
            return items.some((i) => JSON.stringify(i.value).includes(`budget secret of ${account}`));
        };
        setEntry(READS);
        initSessionAuth(storage, config);
        expect(await gathered('gina', false), 'while the read holds').toBe(true);
        expect(await gathered('hugo', true), 'after the person switched it off').toBe(false);
    });

    it('the private read the person gave that agent themselves stays theirs', async () => {
        const erin = await person('erin');
        await provision(erin);
        await storage.updateAgent(gaiiOf(erin), { defaultScopes: [...W2, PR] });
        expect(await privateReadHolds(storage, config, (await storage.getAgent(gaiiOf(erin)))!)).toBe(true);
    });

    it('an approval that can be neither completed nor undone leaves a line that names its agent, first time and again', async () => {
        const alice = await person('alice');
        for (const first of [true, false]) {
            if (!first) await provision(alice);
            const r = await withoutDelete(() => provision(alice, { complete: async () => { throw new Error('forced'); } }));
            expect(r?.outcome).toMatchObject({ ok: false, code: 'RETRY' });
            expect(await storage.getAgent(gaiiOf(alice))).not.toBeNull();
            expect((await readLine(storage, NODE, SVC, alice))?.state).toBe('ended');
            expect(await isOperatorServiceAgent(storage, config, gaiiOf(alice))).toBe(true);
            await sweepOperatorServices(deps());
            expect(await storage.getAgent(gaiiOf(alice))).toBeNull();
        }
    });
});

describe('a term that begins after the first notice is told (F-b2100d2fd3)', () => {
    it('the private read an approval adds, once', async () => {
        const alice = await person('alice');
        await provision(alice);
        expect(await count(alice, 'operator_service_on')).toBe(1);
        setEntry(READS);
        await provision(alice);
        const said = (await kinds(alice)).filter((n) => n.type === 'operator_service_terms');
        expect(said).toHaveLength(1);
        expect(said[0].body).toContain('private records');
        expect(said[0].body).toContain(REASON);
        expect(said[0].body).not.toMatch(/[{}]/);
        await provision(alice);
        await sweepOperatorServices(deps());
        expect(await count(alice, 'operator_service_terms')).toBe(1);
        expect(await count(alice, 'operator_service_on')).toBe(1);
    });

    it('a service that becomes required, at the change of the setting; again when it comes back', async () => {
        const bob = await person('bob');
        await provision(bob);
        setEntry({ required: true });
        await sweepOperatorServices(deps());
        await sweepOperatorServices(deps());
        expect(await count(bob, 'operator_service_terms')).toBe(1);
        expect((await kinds(bob)).find((n) => n.type === 'operator_service_terms')?.body).toMatch(/only the operator can turn it off/);
        setEntry({ required: false });
        await sweepOperatorServices(deps());
        expect(await count(bob, 'operator_service_terms')).toBe(1);
        setEntry({ required: true });
        await sweepOperatorServices(deps());
        expect(await count(bob, 'operator_service_terms')).toBe(2);
    });

    it('a first notice that said both, and a change of ordinary permissions, send nothing more', async () => {
        const carol = await person('carol');
        setEntry({ ...READS, required: true });
        await provision(carol);
        await sweepOperatorServices(deps());
        setEntry({ ...READS, scopes: [...READS.scopes, 'task:read'], required: true });
        await provision(carol);
        expect((await kinds(carol)).map((n) => n.type)).toEqual(['operator_service_on']);
    });
});

describe('the restore of a required agent', () => {
    it('keeps the clearance within the credential agent\'s after a sweep (F-9fe0d07aae)', async () => {
        const alice = await person('alice');
        await storage.updateAgent(CRED, { clearance: 'julkinen' } as never);
        setEntry({ required: true });
        await provision(alice);
        expect((await storage.getAgent(gaiiOf(alice)))?.clearance).toBe('julkinen');
        await sweepOperatorServices(deps());
        expect((await storage.getAgent(gaiiOf(alice)))?.clearance).toBe('julkinen');
        // The credential agent is gone: nobody knows its limit now, so nothing is raised.
        await storage.deleteAgent(CRED);
        await sweepOperatorServices(deps());
        expect((await storage.getAgent(gaiiOf(alice)))?.clearance).toBe('julkinen');
    });

    it('leaves a stop of the operators, and lifts the person\'s own (F-ea911e54c5)', async () => {
        const bob = await person('bob');
        const carol = await person('carol');
        await provision(bob);
        await provision(carol);
        const watch = `usage-watch@${NODE}`;
        expect(await setAgentStopped(deps(), bob, watch, gaiiOf(bob), true)).toMatchObject({ ok: true, changed: true });
        expect(await setAgentStopped(deps(), carol, `${carol}@${NODE}`, gaiiOf(carol), true)).toMatchObject({ ok: true, changed: true });
        setEntry({ required: true });
        await sweepOperatorServices(deps());
        await provision(bob);
        expect((await storage.getAgent(gaiiOf(bob)))?.stoppedBy).toBe(watch);
        expect((await storage.getAgent(gaiiOf(carol)))?.stoppedAt ?? null).toBeNull();
    });

    it('the operators can stop a required agent; the person and their agents cannot', async () => {
        const dave = await person('dave');
        setEntry({ required: true });
        await provision(dave);
        for (const p of [`${dave}@${NODE}`, `helper#${dave}@${NODE}`]) {
            expect(await setAgentStopped(deps(), dave, p, gaiiOf(dave), true)).toMatchObject({ ok: false, code: 'OPERATOR_SERVICE_REQUIRED' });
        }
        expect(await setAgentStopped(deps(), dave, `usage-watch@${NODE}`, gaiiOf(dave), true)).toMatchObject({ ok: true, changed: true });
        await sweepOperatorServices(deps());
        expect((await storage.getAgent(gaiiOf(dave)))?.stoppedAt).toBeTruthy();
    });

    it('starts what waited, and the tunnel hears the true state under the node\'s stop (coherence remark 1)', async () => {
        const erin = await person('erin');
        await provision(erin);
        await setAgentStopped(deps(), erin, `${erin}@${NODE}`, gaiiOf(erin), true);
        const id = randomUUID();
        const now = new Date().toISOString();
        await storage.createAgentTask({ id, agentGaii: gaiiOf(erin), ownerGaii: `${erin}@${NODE}`, createdBy: `${erin}@${NODE}`, title: 'Summary', description: 'd',
            status: 'queued', startPolicy: 'automatic', scope: [], rules: [], verification: { userExpects: '', technicalChecks: [] }, todos: [],
            createdAt: now, updatedAt: now, lastEventAt: now } as never);
        setEntry({ required: true });
        await sweepOperatorServices(deps());
        expect((await storage.getAgentTask(id))?.status).toBe('active');
        expect(tunnelCalls).toContainEqual([gaiiOf(erin), false]);

        setEntry({});
        const alice = await person('alice');
        await provision(alice);
        await setAgentStopped(deps(), alice, `${alice}@${NODE}`, gaiiOf(alice), true);
        bindStopState({ ...NO_STOPS, node: { at: now, by: `${OP}@${NODE}`, incident: '', except: [] } });
        tunnelCalls.length = 0;
        setEntry({ required: true });
        await sweepOperatorServices(deps());
        expect(tunnelCalls.filter(([, stopped]) => !stopped)).toEqual([]);
    });
});

describe('who switched a service off for a person, and why', () => {
    it('an erased operator is not named in other people\'s lines (F-25962f194e)', async () => {
        const op2 = await person('dave', ['owner', 'operator']);
        const alice = await person('alice');
        const bob = await person('bob');
        await provision(alice);
        await setServiceForAccount(deps(), operator(op2), SVC, alice, { on: false, reason: 'On leave' });
        await setServiceForAccount(deps(), operator(), SVC, bob, { on: false });
        await eraseOwner(storage, NODE, op2, config);
        const line = await readLine(storage, NODE, SVC, alice);
        expect(line?.operator_off).toMatchObject({ reason: 'On leave' });
        expect(line?.operator_off?.by).toMatch(/^erased:/);
        expect(JSON.stringify(line)).not.toContain('dave');
        // Another operator's mark stays theirs.
        expect((await readLine(storage, NODE, SVC, bob))?.operator_off?.by).toBe(`${OP}@${NODE}`);
    });

    it('the service reads that and when; the operator reads who and why too (F-4630ab8f2a)', async () => {
        const alice = await person('alice');
        await setServiceForAccount(deps(), operator(), SVC, alice, { on: false, reason: 'On leave' });
        const cred = { kind: 'agent', sub: CRED, owner: OP, roles: ['agent'], scopes: [OPERATOR_SERVICE_PROVISION_SCOPE] };
        const row = async (caller: Parameters<typeof operatorServiceAccounts>[1]) => {
            const out = await operatorServiceAccounts({ storage, config }, caller, SVC);
            return out.ok ? out.data.accounts.find((a) => a.account === alice) : null;
        };
        const seen = await row(cred);
        expect(Object.keys(seen ?? {}).sort()).toEqual(['account', 'at', 'ghii', 'state']);
        expect(seen).toMatchObject({ state: 'operator_off' });
        expect(await row(operator())).toMatchObject({ state: 'operator_off', by: `${OP}@${NODE}`, reason: 'On leave' });
        const agent = { kind: 'agent', sub: `ops#${OP}@${NODE}`, owner: OP, roles: ['agent'], scopes: [OPERATOR_ADMIN_SCOPE] };
        expect(await row(agent)).toMatchObject({ reason: 'On leave' });
    });
});
