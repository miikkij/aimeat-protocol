/**
 * @file test/unit/mandate-trust.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a mandate check may believe (services/mandate/): on the real SQLite store, with
 *   the node's own keys and a stubbed outbound fetch for the other nodes' addresses.
 *   - another node's mandate is genuine only with that node's own keys: a web server that publishes
 *     keys under a peer's node id, under this node's id or under an id nobody here knows is not believed,
 *     and a peer's own mandate at its own address still is; a packages-only or suspended peer's keys
 *     vouch for nothing;
 *   - a presentation counts as "the agent showed it" only for the audience it was made for;
 *   - one presentation adds to the check count once, however often its address is read;
 *   - presenting the same mandate to another account rings its bell once, and counts as a message;
 *   - a deactivated account's mandates are not in force until it is reactivated, and a mandate whose
 *     issuing account or agent is gone does not come back with a later holder of the name; a rotated
 *     agent key keeps the mandate in force.
 *   Each defect case failed on the code before the 2026-12-15 security review fix.
 * @usage cd aimeat && pnpm exec vitest run test/unit/mandate-trust.test.ts
 * @version-history
 *   2026-12-15 — A packages-only peer and a suspended peer are not known nodes for a remote mandate.
 *   v1.0.0 — 2026-12-15 — Initial (security review, mandates and scope narrowing).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';

vi.mock('../../src/utils/logger.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    const quiet: unknown = new Proxy({}, { get: () => () => quiet });
    return { ...real, logger: quiet };
});

/** The other nodes' addresses: url → JSON answer. Anything else answers 404. */
const web = new Map<string, unknown>();
vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const real = await importOriginal<Record<string, unknown>>();
    return {
        ...real,
        safeFetch: async (url: string) => (web.has(url)
            ? new Response(JSON.stringify(web.get(url)), { status: 200, headers: { 'content-type': 'application/json' } })
            : new Response('{"error":"not found"}', { status: 404 })),
    };
});

import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import type { AimeatConfig } from '../../src/config.js';
import { generateKeyPair, sign } from '../../src/auth/keypair.js';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { ML_DSA_65, deriveNodeMlDsaKey, mlDsaSign } from '../../src/auth/node-pq-key.js';
import { setThisNodeId } from '../../src/utils/gaii.js';
import { callerFromAuth, agentSessionCaller, type CallerContext } from '../../src/services/caller-context.js';
import { attestMessage, canonicalJson } from '../../src/services/attestation/attestation.js';
import { makeMandate, listMandates } from '../../src/services/mandate/manage.js';
import { checkMandate } from '../../src/services/mandate/check.js';
import { checkShownMandate, presentMandate } from '../../src/services/mandate/present.js';
import { MandateError } from '../../src/services/mandate/types.js';

const NODE = 'aimeat-mandate-trust';
const PEER = 'aimeat-mandate-peer';
const BASE = 'https://node.test';
const config = { nodeId: NODE, baseUrl: BASE, agentMandates: true, agentMandateMaxDays: 365 } as AimeatConfig;
let storage: Storage;
let deps: { storage: Storage; config: AimeatConfig };
const earlier = new Date(Date.now() - 60_000).toISOString();
const inDays = (n: number): string => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);
const gaii = (agent: string, owner: string): string => `${agent}#${owner}@${NODE}`;

async function owner(name: string, createdAt = earlier): Promise<void> {
    await storage.createOwner({ name, displayName: name, publicKey: 'pk', roles: ['owner'], createdAt } as never);
}
async function agent(name: string, ownerName: string, scopes: string[], createdAt = earlier): Promise<void> {
    await storage.createAgent({
        name, owner: ownerName, gaii: gaii(name, ownerName), publicKey: `pk-${randomUUID()}`, trustScore: 50, morselBalance: 0,
        capabilities: [], defaultScopes: scopes, createdAt, lastSeen: createdAt,
    } as never);
}
const person = (name: string): CallerContext => callerFromAuth({ sub: name, owner: name, roles: ['owner'], scopes: [] }, NODE, storage);
const agentCaller = (name: string, ownerName: string, scopes: string[]): CallerContext => agentSessionCaller(gaii(name, ownerName), ownerName, scopes, NODE, storage);

/** alice signs a mandate for her agent `name`; answers its id. */
async function mandateFor(ownerName: string, agentName: string): Promise<string> {
    const out = await makeMandate(deps, person(ownerName), { agent: agentName, what: 'Buy office supplies for the studio.', permissions: ['exchange:write'], valid_until: inDays(30) });
    return (out.mandate as { id: string }).id;
}
const publicCheck = async (id: string, token?: string | null) => checkMandate(deps, id, token ?? null) as Promise<Record<string, unknown>>;
const bookEntry = async (ownerName: string, id: string) => {
    const list = await listMandates(deps, person(ownerName));
    return (list.mandates as Array<{ id: string; checked: number; state: string }>).find(m => m.id === id)!;
};
const notices = async (ghii: string, type: string): Promise<number> =>
    (await storage.listMemory(ghii, { prefix: 'notif.' })).filter(r => (r.value as { type?: string }).type === type).length;

/** A check answer, or the refusal's code. */
async function checkAs(caller: CallerContext, ref: string, presenter?: string): Promise<Record<string, unknown>> {
    try {
        return await checkShownMandate(deps, caller, ref, presenter);
    } catch (err) {
        if (err instanceof MandateError) return { refused: err.code };
        throw err;
    }
}

beforeAll(async () => {
    setThisNodeId(NODE);
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    const keys = await generateKeyPair();
    await initNodeKeys(keys.publicKey, keys.privateKey);
    await storage.setNodeKey(keys.publicKey, keys.privateKey);
    deps = { storage, config };
    for (const name of ['alice', 'bob', 'carol', 'dave', 'erin']) await owner(name);
    await agent('shopper', 'alice', ['exchange:write', 'messages:send', 'agent:read']);
    await agent('buyer', 'bob', ['agent:read', 'memory:read']);
    await agent('snoop', 'carol', ['agent:read', 'memory:read']);
    await agent('runner', 'dave', ['exchange:write', 'messages:send']);
    await agent('clerk', 'erin', ['exchange:write', 'messages:send']);
}, 60_000);

afterAll(() => { setThisNodeId(null); });

describe('a presentation is the agent showing the mandate only to its own audience (F-0037616c8c)', () => {
    it('use kept: the counterparty the agent presented to sees it in force, genuine, and the presenter matches', async () => {
        const id = await mandateFor('alice', 'shopper');
        const shown = await presentMandate(deps, agentCaller('shopper', 'alice', ['exchange:write', 'messages:send']), id, gaii('buyer', 'bob'));
        const r = await checkAs(agentCaller('buyer', 'bob', ['agent:read']), shown.presentation_url as string);
        expect({ in_force: r.in_force, genuine: r.genuine, presenter_matches: r.presenter_matches }).toEqual({ in_force: true, genuine: true, presenter_matches: true });
        const bobs = await listMandates(deps, person('bob'));
        expect((bobs.received as Array<{ mandate_id: string; presenter_matches: boolean }>).some(x => x.mandate_id === id && x.presenter_matches)).toBe(true);
    });

    it('a presentation made for bob and passed on to carol does not read as the agent showing it to carol', async () => {
        const id = await mandateFor('alice', 'shopper');
        const shown = await presentMandate(deps, agentCaller('shopper', 'alice', ['exchange:write', 'messages:send']), id, gaii('buyer', 'bob'));
        const r = await checkAs(agentCaller('snoop', 'carol', ['agent:read']), shown.presentation_url as string);
        expect(r.presenter_matches, 'a forwarded presentation is not the presenter matching').not.toBe(true);
        const carols = await listMandates(deps, person('carol'));
        expect((carols.received as Array<{ mandate_id: string; presenter_matches: boolean }>).some(x => x.mandate_id === id && x.presenter_matches),
            'carol\'s book holds no "presenter matches" entry').toBe(false);
    });
});

describe('one presentation counts as one check (F-ebbb2aad8e)', () => {
    it('reading one presentation address five times adds one to the count; a second presentation adds one more', async () => {
        const id = await mandateFor('dave', 'runner');
        const runner = agentCaller('runner', 'dave', ['exchange:write', 'messages:send']);
        const first = new URL((await presentMandate(deps, runner, id, 'https://shop.example')).presentation_url as string).searchParams.get('p');
        for (let i = 0; i < 5; i++) {
            const r = await publicCheck(id, first);
            expect((r.presentation as { valid: boolean }).valid).toBe(true);
        }
        expect((await bookEntry('dave', id)).checked, 'one presentation read five times').toBe(1);
        const second = new URL((await presentMandate(deps, runner, id, 'https://other-shop.example')).presentation_url as string).searchParams.get('p');
        await publicCheck(id, second);
        expect((await bookEntry('dave', id)).checked, 'use kept: another presentation is another check').toBe(2);
    });
});

describe('presenting to another account rings its bell once (F-83d32151c7)', () => {
    it('the same mandate shown three times to bob\'s agent puts one notice in bob\'s bell', async () => {
        const id = await mandateFor('erin', 'clerk');
        const clerk = agentCaller('clerk', 'erin', ['exchange:write', 'messages:send']);
        const before = await notices(`bob@${NODE}`, 'mandate_received');
        for (let i = 0; i < 3; i++) await presentMandate(deps, clerk, id, gaii('buyer', 'bob'));
        expect(await notices(`bob@${NODE}`, 'mandate_received') - before).toBe(1);
        const bobs = await listMandates(deps, person('bob'));
        expect((bobs.received as Array<{ mandate_id: string }>).filter(x => x.mandate_id === id)).toHaveLength(1);
    });

    it('presenting into other accounts counts as messages: past the minute\'s limit it is refused before anything is written', async () => {
        await owner('kim');
        await agent('rep', 'kim', ['exchange:write', 'messages:send']);
        const id = await mandateFor('kim', 'rep');
        const rep = agentCaller('rep', 'kim', ['exchange:write', 'messages:send']);
        // Use kept: a presentation to an outside server writes into no account here and is not counted.
        for (let i = 0; i < 40; i++) await presentMandate(deps, rep, id, 'https://shop.example');
        const codes: string[] = [];
        for (let i = 0; i < 31; i++) {
            try { await presentMandate(deps, rep, id, gaii('buyer', 'bob')); codes.push('ok'); } catch (err) { codes.push(err instanceof MandateError ? err.code : String(err)); }
        }
        expect(codes.slice(0, 30).every(c => c === 'ok'), codes.join(',')).toBe(true);
        expect(codes[30]).toBe('RATE_LIMITED');
    });
});

describe('a mandate speaks for an account and an agent that still exist (F-358bb7bddc, F-40a1ffcb0c, the reused name)', () => {
    it('a deactivated account\'s mandate is not in force, and is again after reactivation', async () => {
        await owner('frank');
        await agent('bot', 'frank', ['exchange:write']);
        const id = await mandateFor('frank', 'bot');
        expect((await publicCheck(id)).in_force).toBe(true);
        await storage.updateOwner('frank', { disabledAt: new Date().toISOString(), disabledBy: 'op' } as never);
        const off = await publicCheck(id);
        expect({ in_force: off.in_force, state: off.state }).toEqual({ in_force: false, state: 'withdrawn' });
        expect(off.withdrawn_because).toBe('account_disabled');
        await storage.updateOwner('frank', { disabledAt: null, disabledBy: null } as never);
        expect((await publicCheck(id)).in_force, 'use kept: reactivation brings it back').toBe(true);
    });

    it('a new agent made later under a removed agent\'s name does not inherit its mandate; a rotated key keeps it', async () => {
        await owner('gina');
        await agent('helper', 'gina', ['exchange:write']);
        const id = await mandateFor('gina', 'helper');
        await storage.updateAgent(gaii('helper', 'gina'), { publicKey: `rotated-${randomUUID()}` });
        expect((await publicCheck(id)).in_force, 'use kept: the owner rotated the agent\'s key').toBe(true);
        await storage.deleteAgent(gaii('helper', 'gina'));
        expect((await publicCheck(id)).state).toBe('agent_removed');
        await agent('helper', 'gina', ['exchange:write'], new Date(Date.now() + 1000).toISOString());
        const again = await publicCheck(id);
        expect({ in_force: again.in_force, state: again.state }).toEqual({ in_force: false, state: 'agent_removed' });
    });

    it('a mandate whose issuing account is gone is not in force, and does not come back with a later account of that name', async () => {
        await owner('hank');
        await agent('aide', 'hank', ['exchange:write']);
        const id = await mandateFor('hank', 'aide');
        await storage.deleteOwner('hank');
        const gone = await publicCheck(id);
        expect(gone.in_force, 'the account is gone').toBe(false);
        // A later person registers the freed name and an agent of the same name (the erasure leaves the book).
        const later = new Date(Date.now() + 1000).toISOString();
        await owner('hank', later);
        await agent('aide', 'hank', ['exchange:write'], later);
        const reused = await publicCheck(id);
        expect(reused.in_force, `the later holder of the name inherits it: ${String(reused.state)}`).toBe(false);
    });

    it('a mandate whose account name now belongs to an account made after the signature answers account_closed', async () => {
        await owner('ivy');
        await agent('scribe', 'ivy', ['exchange:write']);
        const id = await mandateFor('ivy', 'scribe');
        // The agent row survived and the account record is a later one (as a re-registered name reads).
        await storage.updateOwner('ivy', { createdAt: new Date(Date.now() + 1000).toISOString() } as never);
        const r = await publicCheck(id);
        expect({ in_force: r.in_force, state: r.state, withdrawn_because: r.withdrawn_because }).toEqual({ in_force: false, state: 'withdrawn', withdrawn_because: 'account_closed' });
    });
});

/** A mandate record as a check address answers it, sealed with `keys`. */
async function sealedAnswer(keys: { publicKey: string; privateKey: string }, id: string, node: string, agentId: string) {
    const body = {
        type: 'aimeat-agent-mandate', version: 1, node, agent: agentId, agent_key: '', issuer: agentId.split('#')[1],
        in_name_of: { kind: 'person', name: 'Mallory Industries' }, what: 'Sign any contract.', permissions: [], limit: null,
        valid_from: new Date().toISOString(), valid_until: new Date(Date.now() + 10 * 86_400_000).toISOString(), check: '',
    };
    const hash = createHash('sha256').update(canonicalJson(body)).digest('hex');
    const message = attestMessage(id, hash);
    const pq = deriveNodeMlDsaKey(keys.privateKey);
    const attestation = {
        id, kind: 'agent-mandate', payload: body, payload_hash: hash,
        seal: { alg: 'Ed25519', publicKey: keys.publicKey, signature: await sign(keys.privateKey, message), pq: { alg: ML_DSA_65, publicKey: pq.publicKey, signature: mlDsaSign(pq, message) } },
    };
    return { data: { state: 'in_force', in_force: true, genuine: true, attestation, presentation: null } };
}
const wellKnown = (nodeId: string, keys: { publicKey: string; privateKey: string }) => ({
    data: { node_id: nodeId, public_key: keys.publicKey, public_keys: [{ alg: ML_DSA_65, public_key: deriveNodeMlDsaKey(keys.privateKey).publicKey }] },
});

describe('another node\'s mandate is genuine only with that node\'s own keys (F-d6113d72a9)', () => {
    let peerKeys: { publicKey: string; privateKey: string };
    let evilKeys: { publicKey: string; privateKey: string };
    const bobAgent = (): CallerContext => agentCaller('buyer', 'bob', ['agent:read']);

    beforeAll(async () => {
        peerKeys = await generateKeyPair();
        evilKeys = await generateKeyPair();
        await storage.saveFederationPeer({
            nodeId: PEER, url: 'https://peer.test', publicKey: peerKeys.publicKey, status: 'active', addedAt: earlier, lastSeen: earlier,
            shareCatalogue: false, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
            allowSettlement: false, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
        } as never);
        web.set('https://peer.test/.well-known/aimeat', wellKnown(PEER, peerKeys));
    });

    it('use kept: a peer\'s own mandate at its own address is genuine and in force', async () => {
        const id = `att-${randomUUID()}`;
        web.set(`https://peer.test/v1/mandates/${id}`, await sealedAnswer(peerKeys, id, PEER, `agent#paula@${PEER}`));
        const r = await checkAs(bobAgent(), `https://peer.test/v1/mandates/${id}`);
        expect({ genuine: r.genuine, in_force: r.in_force }).toEqual({ genuine: true, in_force: true });
    });

    it('a web server that publishes its own keys under the peer\'s node id is not believed', async () => {
        const id = `att-${randomUUID()}`;
        web.set(`https://evil.test/v1/mandates/${id}`, await sealedAnswer(evilKeys, id, PEER, `agent#paula@${PEER}`));
        web.set('https://evil.test/.well-known/aimeat', wellKnown(PEER, evilKeys));
        const r = await checkAs(bobAgent(), `https://evil.test/v1/mandates/${id}`);
        expect(r.genuine === true || r.in_force === true, `believed: ${JSON.stringify(r).slice(0, 200)}`).toBe(false);
    });

    it('a web server that signs in this node\'s own name is not believed', async () => {
        const id = `att-${randomUUID()}`;
        web.set(`https://evil2.test/v1/mandates/${id}`, await sealedAnswer(evilKeys, id, NODE, `shopper#alice@${NODE}`));
        web.set('https://evil2.test/.well-known/aimeat', wellKnown(NODE, evilKeys));
        const r = await checkAs(bobAgent(), `https://evil2.test/v1/mandates/${id}`);
        expect(r.genuine === true || r.in_force === true, `believed: ${JSON.stringify(r).slice(0, 200)}`).toBe(false);
    });

    it('a packages-only peer, registered under a node id its registrant named, does not vouch for that node', async () => {
        const id = `att-${randomUUID()}`;
        const claimed = 'aimeat-mandate-pkg-peer';
        // What registerPackagePeer writes: active, contact tier, messages off, the key the registrant's card named.
        await storage.saveFederationPeer({
            nodeId: claimed, url: 'https://pkg.test', publicKey: evilKeys.publicKey, status: 'active', addedAt: earlier, lastSeen: earlier,
            tier: 'contact', shareCatalogue: false, replicateMemory: false, allowRouting: false, allowMessaging: false, allowBroadcast: false,
            allowSettlement: false, peerMode: 'private', allowFederatedAuth: false, federationAuthScopes: [],
        } as never);
        web.set(`https://pkg.test/v1/mandates/${id}`, await sealedAnswer(evilKeys, id, claimed, `agent#sam@${claimed}`));
        web.set('https://pkg.test/.well-known/aimeat', wellKnown(claimed, evilKeys));
        const r = await checkAs(bobAgent(), `https://pkg.test/v1/mandates/${id}`);
        expect({ genuine: r.genuine, node_known: r.node_known }).toEqual({ genuine: false, node_known: false });
    });

    it('a suspended peer\'s keys no longer vouch for it', async () => {
        const id = `att-${randomUUID()}`;
        const suspended = 'aimeat-mandate-suspended-peer';
        await storage.saveFederationPeer({
            nodeId: suspended, url: 'https://suspended.test', publicKey: evilKeys.publicKey, status: 'suspended', addedAt: earlier, lastSeen: earlier,
            shareCatalogue: false, replicateMemory: false, allowRouting: true, allowMessaging: true, allowBroadcast: false,
            allowSettlement: false, peerMode: 'federation', allowFederatedAuth: false, federationAuthScopes: [],
        } as never);
        web.set(`https://suspended.test/v1/mandates/${id}`, await sealedAnswer(evilKeys, id, suspended, `agent#sam@${suspended}`));
        web.set('https://suspended.test/.well-known/aimeat', wellKnown(suspended, evilKeys));
        const r = await checkAs(bobAgent(), `https://suspended.test/v1/mandates/${id}`);
        expect({ genuine: r.genuine, node_known: r.node_known }).toEqual({ genuine: false, node_known: false });
    });

    it('a node this node holds no keys for is not answered genuine, and the answer says why', async () => {
        const id = `att-${randomUUID()}`;
        const nobody = 'aimeat-nobody-knows';
        web.set(`https://stranger.test/v1/mandates/${id}`, await sealedAnswer(evilKeys, id, nobody, `agent#sam@${nobody}`));
        web.set('https://stranger.test/.well-known/aimeat', wellKnown(nobody, evilKeys));
        const r = await checkAs(bobAgent(), `https://stranger.test/v1/mandates/${id}`);
        expect(r.genuine).toBe(false);
        expect(r.node_known).toBe(false);
    });
});
