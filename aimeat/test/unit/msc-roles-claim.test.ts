/**
 * @file test/unit/msc-roles-claim.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's roles and organisation in the signed caller claim
 *   (services/app-msc-roles/claim.ts, services/extension/caller-attestation.ts).
 *
 *   WHAT THIS PINS. A claim for a person of an organism app carries `roles` (`<service>:<role>`, the
 *   roles of the service the call goes to) and `org` (the organism's id); a claim without either has
 *   neither field. An agent acting for its person carries only the roles both hold. A person who left
 *   the organism carries none, and neither does one who left and came back (the grant predates the
 *   new membership). A role name out of Central's pattern never reaches the claim, since Central
 *   refuses the whole claim for one such item. The last case runs through ctx.fetch to a real HTTP
 *   server and reads the claim that arrived.
 * @usage cd aimeat && pnpm exec vitest run test/unit/msc-roles-claim.test.ts
 * @version-history
 *   2026-12-20 — An agent made again after the grant carries none of it.
 *   v1.0.0 — 2026-12-20 — Initial (wish-aimeat-henkil-n-roolit-msc-palveluissa-sovelluskohtaisesti-j).
 */
import { describe, it, expect, vi, beforeAll, afterAll, beforeEach } from 'vitest';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { decodeJwt } from 'jose';
import type { AimeatConfig } from '../../src/config.js';
import type { Storage } from '../../src/storage/interface.js';

vi.mock('../../src/utils/url-validator.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/utils/url-validator.js')>();
    return {
        ...actual,
        validateOutboundUrl: vi.fn(async () => ({ valid: true })),
        safeFetch: vi.fn(async (url: string, init: { method?: string; headers?: Record<string, string>; body?: string } = {}) =>
            fetch(url, { method: init.method, headers: init.headers, body: init.body })),
    };
});

/** The organism's groups, as services/organism-groups/groups.ts answers them: active members only. */
const groups = new Map<string, string[]>();
vi.mock('../../src/services/organism-groups/groups.js', async (importOriginal) => {
    const actual = await importOriginal<typeof import('../../src/services/organism-groups/groups.js')>();
    return {
        ...actual,
        groupMembersNow: vi.fn(async (_d: unknown, _org: string, id: string) => groups.get(id) ?? []),
        storedGroupIds: vi.fn(async () => new Set(groups.keys())),
    };
});

const { mscClaimAccess } = await import('../../src/services/app-msc-roles/claim.js');
const { callerClaims, claimRoles } = await import('../../src/services/extension/caller-attestation.js');
const { MSC_ROLES_NS } = await import('../../src/services/app-record/msc-roles-records.js');
const { buildExtensionCtx } = await import('../../src/services/extension/internal/ctx.js');
const { initNodeKeys } = await import('../../src/auth/jwt.js');
const { generateKeyPair } = await import('../../src/auth/keypair.js');

const config = {
    nodeId: 'node-1', baseUrl: 'https://node.example/', encryptionKey: '0102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f20',
    totpSecretEncryptionKey: null, extensionMaxMemoryMb: 64, extensionTimeoutMs: 10_000, extensionMaxApiCalls: 10,
} as unknown as AimeatConfig;

const APP_ID = 'app_0193f0c2-7d1e-7a00-8000-000000000001';
const GRANTED_AT = '2026-12-10T10:00:00.000Z';
const BEFORE = '2026-12-01T10:00:00.000Z';
const AFTER = '2026-12-15T10:00:00.000Z';

let central = 'http://localhost:1';
let memberships: Map<string, { status: string; joinedAt: string }>;
let grants: Array<{ service: string; role: string; subject: { kind: string; id: string }; by: string; at: string }>;
let organismId: string | null;
const agents = new Map<string, string>([['helper#bob@node-1', BEFORE], ['helper#carol@node-1', BEFORE]]);

const storage = {
    getAppIdentityByApp: async (ownerGhii: string, filename: string) =>
        ownerGhii === 'alice@node-1' && filename === 'ledger.html'
            ? { appId: APP_ID, ownerGhii, ownerName: 'alice', filename, createdAt: BEFORE, organismId } : null,
    getOrganism: async (id: string) => (id === 'org-1'
        ? { id, name: 'Acme', creatorGhii: 'alice', owners: ['alice'], admins: [], members: ['bob', 'carol', 'dave'] } : null),
    getMembership: async (_org: string, name: string) => {
        const m = memberships.get(name);
        return m ? { id: name, organismId: 'org-1', ghii: name, role: 'member', ...m } : null;
    },
    getExtension: async (name: string) => (name === 'ledger'
        ? { name, installedBy: 'alice', config: { app: 'alice/ledger.html', MSC_HOST: new URL(central).host, MSC_SCHEME: 'http' } } : null),
    getAgent: async (gaii: string) => (agents.has(gaii) ? { gaii, createdAt: agents.get(gaii) } : null),
    getMemory: async (owner: string, key: string) => (owner === MSC_ROLES_NS && key === `roles.${APP_ID}`
        ? { key, ownerGaii: owner, version: 1, value: {
            spec: 'aimeat.app-msc-roles/v1', appId: APP_ID, updatedAt: GRANTED_AT,
            services: [
                { service: 'books', extension: 'ledger', linkedBy: 'alice@node-1', linkedAt: BEFORE },
                { service: 'shop', extension: 'ledger', linkedBy: 'alice@node-1', linkedAt: BEFORE },
            ],
            grants,
        } } : null),
    getSecret: async () => null,
} as unknown as Storage;

type Caller = { gaii: string; owner: string; roles: string[]; scopes: string[]; app?: string | null; anonymous?: boolean };
const person = (who: string): Caller => ({ gaii: `${who}@node-1`, owner: who, roles: ['owner'], scopes: [] });
const agentOf = (who: string): Caller => ({ gaii: `helper#${who}@node-1`, owner: who, roles: ['agent'], scopes: ['app:read'] });
const ext = { name: 'ledger', owner: 'alice' };
const g = (role: string, kind: string, id: string, service = 'books', at = GRANTED_AT) => ({ service, role, subject: { kind, id }, by: 'alice@node-1', at });

const ask = (caller: Caller, kind: 'person' | 'agent' | 'app', sub: string, url = `${central}/s/books/ledger`) =>
    mscClaimAccess({ storage, config }, { caller, kind, sub, app: 'alice/ledger.html', extension: ext, url });

beforeEach(() => {
    organismId = 'org-1';
    memberships = new Map([['bob', { status: 'active', joinedAt: BEFORE }], ['carol', { status: 'active', joinedAt: BEFORE }]]);
    groups.clear();
    groups.set('grp-auditors', ['carol']);
    grants = [
        g('bookkeeper', 'person', 'bob'),
        g('auditor', 'person', 'bob'),
        g('clerk', 'person', 'bob', 'shop'),
        g('bookkeeper', 'agent', 'helper#bob@node-1'),
        g('auditor', 'group', 'grp-auditors'),
    ];
});

describe('the claim fields: callerClaims', () => {
    const base = { caller: person('bob'), unattended: false, extension: ext, app: 'alice/ledger.html', url: 'https://central.example/s/books/x', method: 'GET' };

    it('a claim with roles and org carries both', () => {
        const c = callerClaims(config, { ...base, access: { roles: ['books:bookkeeper', 'books:auditor'], org: 'org-1' } });
        expect(c).toMatchObject({ sub: 'bob@node-1', roles: ['books:auditor', 'books:bookkeeper'], org: 'org-1' });
    });

    it('a claim without them has neither field', () => {
        const c = callerClaims(config, base);
        expect(c).not.toHaveProperty('roles');
        expect(c).not.toHaveProperty('org');
        expect(callerClaims(config, { ...base, access: { roles: [] } })).not.toHaveProperty('roles');
    });

    it('a role name out of Central\'s pattern never reaches the claim', () => {
        const c = callerClaims(config, { ...base, access: { roles: ['books:Book Keeper', 'Books:auditor', 'books:', 'x:clerk', 'books:a'.padEnd(80, 'b'), 'books:auditor', 42 as unknown as string] } });
        expect(c.roles).toEqual(['books:auditor']);
        expect(claimRoles(['books:ok', 'books:ok'])).toEqual(['books:ok']);
    });

    it('carries at most 200 roles, the number Central accepts', () => {
        const many = Array.from({ length: 250 }, (_, i) => `books:r${String(i).padStart(3, '0')}`);
        expect((callerClaims(config, { ...base, access: { roles: many } }).roles as string[]).length).toBe(200);
    });

    it('a claim without a person (a visitor) carries no roles and no org', () => {
        const visitor = { gaii: 'anonymous@node-1', owner: '', roles: [], scopes: [], anonymous: true };
        const c = callerClaims(config, { ...base, caller: visitor, access: { roles: ['books:auditor'], org: 'org-1' } });
        expect(c).not.toHaveProperty('sub');
        expect(c).not.toHaveProperty('roles');
        expect(c).not.toHaveProperty('org');
    });
});

describe('whose roles: mscClaimAccess', () => {
    it("a person's own and group roles, for the service the call goes to, with the organism", async () => {
        expect(await ask(person('bob'), 'person', 'bob@node-1')).toEqual({ org: 'org-1', roles: ['books:auditor', 'books:bookkeeper'] });
        expect(await ask(person('carol'), 'person', 'carol@node-1')).toEqual({ org: 'org-1', roles: ['books:auditor'] });
        expect(await ask(person('bob'), 'person', 'bob@node-1', `${central}/s/shop/cart`)).toEqual({ org: 'org-1', roles: ['shop:clerk'] });
    });

    it('a call to no linked service carries the org and no roles', async () => {
        expect(await ask(person('bob'), 'person', 'bob@node-1', `${central}/s/other/x`)).toEqual({ org: 'org-1' });
        expect(await ask(person('bob'), 'person', 'bob@node-1', 'https://elsewhere.example/s/books/x')).toEqual({ org: 'org-1' });
    });

    it("an agent's roles are the intersection of its person's and its own", async () => {
        expect(await ask(agentOf('bob'), 'agent', 'bob@node-1')).toEqual({ org: 'org-1', roles: ['books:bookkeeper'] });
        // carol's agent holds no grant of its own: carol's group role does not pass to it.
        expect(await ask(agentOf('carol'), 'agent', 'carol@node-1')).toEqual({ org: 'org-1' });
    });

    it('an agent deleted and made again under the same name holds none of the grants made before it', async () => {
        agents.set('helper#bob@node-1', AFTER);
        expect(await ask(agentOf('bob'), 'agent', 'bob@node-1')).toEqual({ org: 'org-1' });
        agents.set('helper#bob@node-1', BEFORE);
    });

    it("a grant to the agent that its person does not hold gives nothing", async () => {
        grants = [g('bookkeeper', 'agent', 'helper#bob@node-1')];
        expect(await ask(agentOf('bob'), 'agent', 'bob@node-1')).toEqual({ org: 'org-1' });
    });

    it('a person who left the organism carries no roles and no org', async () => {
        memberships.delete('bob');
        expect(await ask(person('bob'), 'person', 'bob@node-1')).toEqual({});
        memberships.set('bob', { status: 'banned', joinedAt: BEFORE });
        expect(await ask(person('bob'), 'person', 'bob@node-1')).toEqual({});
    });

    it('a person who left and came back does not get the grants made before back', async () => {
        memberships.set('bob', { status: 'active', joinedAt: AFTER });
        expect(await ask(person('bob'), 'person', 'bob@node-1')).toEqual({ org: 'org-1' });
        // Their agent's grant lapsed with them.
        expect(await ask(agentOf('bob'), 'agent', 'bob@node-1')).toEqual({ org: 'org-1' });
    });

    it('a person who left a group loses its roles at once', async () => {
        groups.set('grp-auditors', []);
        expect(await ask(person('carol'), 'person', 'carol@node-1')).toEqual({ org: 'org-1' });
    });

    it('a stored role out of pattern is left out', async () => {
        grants = [g('Book Keeper', 'person', 'bob'), g('auditor', 'person', 'bob')];
        expect(await ask(person('bob'), 'person', 'bob@node-1')).toEqual({ org: 'org-1', roles: ['books:auditor'] });
    });

    it("an app grant carries the person's roles only for the app the roles belong to", async () => {
        const fromApp = (app: string) => ({ ...person('bob'), roles: ['app'], app });
        expect(await ask(fromApp('alice/ledger.html'), 'app', 'bob@node-1')).toEqual({ org: 'org-1', roles: ['books:auditor', 'books:bookkeeper'] });
        expect(await ask(fromApp('mallory/other.html'), 'app', 'bob@node-1')).toEqual({ org: 'org-1' });
    });

    it('a personal app gives roles to its owner only', async () => {
        organismId = null;
        grants = [g('bookkeeper', 'person', 'alice'), g('auditor', 'person', 'bob')];
        expect(await ask(person('alice'), 'person', 'alice@node-1')).toEqual({ roles: ['books:bookkeeper'] });
        expect(await ask(person('bob'), 'person', 'bob@node-1')).toEqual({});
    });

    it('a person of another node carries nothing', async () => {
        expect(await ask(person('bob'), 'person', 'bob@node-2')).toEqual({});
    });
});

describe('through ctx.fetch: the claim that arrives', () => {
    let server: Server;
    let arrived = '';
    beforeAll(async () => {
        const kp = await generateKeyPair();
        await initNodeKeys(kp.publicKey, kp.privateKey);
        server = createServer((req, res) => { arrived = String(req.headers['aimeat-caller'] ?? ''); res.end('{}'); });
        await new Promise<void>((resolve) => server.listen(0, () => resolve()));
        central = `http://localhost:${(server.address() as AddressInfo).port}`;
    });
    afterAll(async () => { await new Promise<void>((resolve) => server.close(() => resolve())); });

    const ctxFor = (caller: Caller) => buildExtensionCtx({
        capabilities: { network: true, ai: false, email: false, payments: false, declared: true },
        config, storage, extMemoryOwner: 'ext:ledger', caller, extConfig: { app: 'alice/ledger.html' },
        logPrefix: '[ext:ledger]', extension: ext,
    });

    it("an agent's call carries the intersection and the org; without attest nothing is sent", async () => {
        arrived = '';
        await ctxFor(agentOf('bob')).fetch(`${central}/s/books/ledger`, { attest: true });
        expect(decodeJwt(arrived)).toMatchObject({ sub: 'bob@node-1', act: { sub: 'helper#bob@node-1' }, roles: ['books:bookkeeper'], org: 'org-1' });
        arrived = '';
        await ctxFor(person('bob')).fetch(`${central}/s/books/ledger`);
        expect(arrived).toBe('');
    });

    it('a person who left: the claim goes out without roles and org', async () => {
        memberships.delete('bob');
        arrived = '';
        await ctxFor(person('bob')).fetch(`${central}/s/books/ledger`, { attest: true });
        const claim = decodeJwt(arrived);
        expect(claim.sub).toBe('bob@node-1');
        expect(claim).not.toHaveProperty('roles');
        expect(claim).not.toHaveProperty('org');
    });
});
