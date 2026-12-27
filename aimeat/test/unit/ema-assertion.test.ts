/**
 * @file test/unit/ema-assertion.test.ts
 * @description MCP Enterprise-Managed Authorization without a node (services/sso/ema/): each check
 *   verifyIdJag makes on an ID-JAG refuses on its own (algorithm, typ, issuer, key, times, audience,
 *   client, subject and id, tenant, key binding, resource); a key set gives up only public asymmetric
 *   keys; a key that declares another algorithm or use is not tried; the group map gives the union of
 *   the listed groups' permission sets and nothing above the node's ceiling for agents; a managed
 *   agent's ceiling is empty when the grant is off or the connection no longer names an issuer; and an
 *   AI does not change a connection's MCP half while the grant is on.
 * @version-history
 *   v1.1.0 — 2026-12-15 — The MCP half is changed by an agent that manages connections while the grant
 *     is on, as by a person (the developer's decision of 2026-12-15; F-08df7c65bb, F-6a9f38180e).
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { verifyIdJag, ID_JAG_TYP, type IdJagTrust } from '../../src/services/sso/ema/internal/assertion.js';
import { keysFromJwks, type IssuerKey } from '../../src/services/sso/ema/internal/jwks.js';
import { groupCeiling, managedScopeCeiling } from '../../src/services/sso-record/scopes.js';
import { mcpAccessFromInput } from '../../src/services/sso-record/trust.js';
import type { SsoConnectionRecord } from '../../src/storage/interface.js';

const ISSUER = 'https://idp.example/issuer';
const AUDIENCE = 'https://node.example';
const RESOURCE = 'https://node.example/v1/mcp';
const CLIENT = 'mcp-client-1';
const NOW = new Date('2026-12-05T10:00:00Z');
const now = Math.floor(NOW.getTime() / 1000);

const connection = (over: Partial<SsoConnectionRecord> = {}): SsoConnectionRecord => ({
    id: 'contoso', name: 'Contoso Oy', domains: ['contoso.example'], allowIdpInitiated: false, loginVisibility: 'hidden',
    createdBy: 'op', createdAt: NOW.toISOString(), updatedAt: NOW.toISOString(),
    mcpAccess: { issuer: ISSUER, jwksUri: 'https://idp.example/jwks', groupsClaim: 'groups', groups: [{ group: 'staff', preset: 'read-only' }, { group: 'writers', preset: 'test-app' }] },
    ...over,
});

let es: { privateKey: CryptoKey; jwk: IssuerKey };
let other: { privateKey: CryptoKey };
let rsa: { privateKey: CryptoKey; jwk: IssuerKey };

beforeAll(async () => {
    const a = await generateKeyPair('ES256', { extractable: true });
    es = { privateKey: a.privateKey as CryptoKey, jwk: { ...(await exportJWK(a.publicKey)), kid: 'k1' } as IssuerKey };
    other = { privateKey: (await generateKeyPair('ES256', { extractable: true })).privateKey as CryptoKey };
    const r = await generateKeyPair('RS256', { extractable: true });
    rsa = { privateKey: r.privateKey as CryptoKey, jwk: { ...(await exportJWK(r.publicKey)), kid: 'r1' } as IssuerKey };
});

const claims = (over: Record<string, unknown> = {}) => {
    const c: Record<string, unknown> = { iss: ISSUER, sub: 'u-1', aud: AUDIENCE, client_id: CLIENT, jti: 'j-1', iat: now, exp: now + 300, resource: RESOURCE, groups: ['staff'], ...over };
    for (const [k, v] of Object.entries(c)) if (v === undefined) delete c[k];
    return c;
};
const sign = (over: Record<string, unknown> = {}, header: Record<string, unknown> = {}, key?: CryptoKey) =>
    new SignJWT(claims(over) as never).setProtectedHeader({ alg: 'ES256', typ: ID_JAG_TYP, kid: 'k1', ...header } as never).sign(key ?? es.privateKey);

const verify = (assertion: string, opts: { trust?: IdJagTrust | null; keys?: IssuerKey[]; client?: string } = {}) => {
    const conn = connection();
    const trust = opts.trust === undefined ? { connection: conn, access: conn.mcpAccess! } : opts.trust;
    return verifyIdJag({
        assertion, audience: AUDIENCE, clientId: opts.client ?? CLIENT, now: NOW,
        findTrust: async (issuer) => (trust && trust.access.issuer === issuer ? trust : null),
        keysFor: async () => opts.keys ?? [es.jwk, rsa.jwk],
        namesResource: (v) => v === RESOURCE,
    });
};

describe('verifyIdJag', () => {
    it('accepts a good assertion and gives its claims', async () => {
        const r = await verify(await sign({ scope: 'memory:read' }));
        expect(r.ok).toBe(true);
        if (r.ok) {
            expect(r.claims).toMatchObject({ iss: ISSUER, sub: 'u-1', aud: AUDIENCE, clientId: CLIENT, jti: 'j-1', scope: 'memory:read' });
            expect(r.trust.connection.id).toBe('contoso');
        }
    });

    it('accepts an RSA-signed assertion and a single-element audience list', async () => {
        const jwt = await new SignJWT(claims({ aud: [AUDIENCE] }) as never).setProtectedHeader({ alg: 'RS256', typ: ID_JAG_TYP, kid: 'r1' }).sign(rsa.privateKey);
        expect((await verify(jwt)).ok).toBe(true);
    });

    it('refuses no signature and a symmetric algorithm before any key is read', async () => {
        const body = Buffer.from(JSON.stringify(claims())).toString('base64url');
        const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: ID_JAG_TYP })).toString('base64url')}.${body}.`;
        let keyReads = 0;
        const keysFor = async () => { keyReads++; return [es.jwk]; };
        const conn = connection();
        const base = { audience: AUDIENCE, clientId: CLIENT, now: NOW, findTrust: async () => ({ connection: conn, access: conn.mcpAccess! }), keysFor, namesResource: () => true };
        expect((await verifyIdJag({ ...base, assertion: none })).ok).toBe(false);
        const hmac = await new SignJWT(claims() as never).setProtectedHeader({ alg: 'HS256', typ: ID_JAG_TYP, kid: 'k1' }).sign(new TextEncoder().encode(JSON.stringify(es.jwk)));
        expect((await verifyIdJag({ ...base, assertion: hmac })).ok).toBe(false);
        expect(keyReads).toBe(0);
    });

    it('refuses another typ, an untrusted issuer and a key the issuer did not publish', async () => {
        expect((await verify(await sign({}, { typ: 'JWT' }))).ok).toBe(false);
        expect((await verify(await sign({}, { typ: undefined }))).ok).toBe(false);
        expect((await verify(await sign({ iss: 'https://evil.example' }))).ok).toBe(false);
        expect((await verify(await sign({}, {}, other.privateKey))).ok).toBe(false);
        expect((await verify(await sign({}, { kid: 'unknown' }))).ok).toBe(false);
    });

    it('does not try a key that declares another algorithm, another use or no verify operation', async () => {
        const jwt = await sign();
        expect((await verify(jwt, { keys: [{ ...es.jwk, alg: 'ES384' } as IssuerKey] })).ok).toBe(false);
        expect((await verify(jwt, { keys: [{ ...es.jwk, use: 'enc' } as IssuerKey] })).ok).toBe(false);
        expect((await verify(jwt, { keys: [{ ...es.jwk, key_ops: ['sign'] } as IssuerKey] })).ok).toBe(false);
        expect((await verify(jwt, { keys: [{ ...es.jwk, alg: 'ES256', use: 'sig', key_ops: ['verify'] } as IssuerKey] })).ok).toBe(true);
    });

    it('refuses an expired assertion, one from the future, an old one and a long-lived one', async () => {
        expect((await verify(await sign({ iat: now - 900, exp: now - 600 }))).ok).toBe(false);
        expect((await verify(await sign({ iat: now + 600, exp: now + 900 }))).ok).toBe(false);
        expect((await verify(await sign({ iat: now - 7200, exp: now + 300 }))).ok).toBe(false);
        expect((await verify(await sign({ exp: now + 7200 }))).ok).toBe(false);
        expect((await verify(await sign({ nbf: now + 600 }))).ok).toBe(false);
        // Inside the clock skew: issued 30 seconds ahead.
        expect((await verify(await sign({ iat: now + 30, exp: now + 330 }))).ok).toBe(true);
    });

    it('refuses a missing required claim', async () => {
        for (const claim of ['sub', 'aud', 'client_id', 'jti', 'exp', 'iat']) {
            expect((await verify(await sign({ [claim]: undefined }))).ok, claim).toBe(false);
        }
    });

    it('refuses another audience, a list of two audiences and another client', async () => {
        expect((await verify(await sign({ aud: RESOURCE }))).ok).toBe(false);
        expect((await verify(await sign({ aud: `${AUDIENCE}/` }))).ok).toBe(false);
        expect((await verify(await sign({ aud: [AUDIENCE, 'https://elsewhere.example'] }))).ok).toBe(false);
        expect((await verify(await sign({ client_id: 'mcp-client-2' }))).ok).toBe(false);
        expect((await verify(await sign(), { client: 'mcp-client-2' })).ok).toBe(false);
    });

    it('holds the tenant, the key binding and the resource', async () => {
        expect((await verify(await sign({ tenant: 't-1' }))).ok).toBe(false);
        const conn = connection();
        const pinned = { connection: conn, access: { ...conn.mcpAccess!, tenant: 't-1' } };
        expect((await verify(await sign({ tenant: 't-1' }), { trust: pinned })).ok).toBe(true);
        expect((await verify(await sign({ tenant: 't-2' }), { trust: pinned })).ok).toBe(false);
        expect((await verify(await sign(), { trust: pinned })).ok).toBe(false);
        expect((await verify(await sign({ cnf: { jkt: 'x' } }))).ok).toBe(false);
        expect((await verify(await sign({ resource: 'https://elsewhere.example/mcp' }))).ok).toBe(false);
        expect((await verify(await sign({ resource: [RESOURCE, 'https://elsewhere.example/mcp'] }))).ok).toBe(false);
        expect((await verify(await sign({ resource: undefined }))).ok).toBe(true);
    });

    it('reads a SAML NameID subject and ignores another format', async () => {
        const saml = await verify(await sign({ sub_id: { format: 'saml-nameid', issuer: 'https://saml.example', nameid: 'alice@contoso.example' } }));
        expect(saml.ok && saml.claims.samlNameId).toEqual({ issuer: 'https://saml.example', nameid: 'alice@contoso.example' });
        const email = await verify(await sign({ sub_id: { format: 'email', email: 'alice@contoso.example' } }));
        expect(email.ok && email.claims.samlNameId).toBeUndefined();
    });

    it('asks the issuer limit once a trusted issuer is named, and stops when it says no', async () => {
        const conn = connection();
        let asked = '';
        const r = await verifyIdJag({
            assertion: await sign(), audience: AUDIENCE, clientId: CLIENT, now: NOW,
            findTrust: async () => ({ connection: conn, access: conn.mcpAccess! }),
            keysFor: async () => { throw new Error('the keys are not read after the limit'); },
            namesResource: () => true,
            admitIssuer: (issuer) => { asked = issuer; return false; },
        });
        expect(r.ok).toBe(false);
        expect(asked).toBe(ISSUER);
    });
});

describe('keysFromJwks', () => {
    it('keeps public RSA, EC and OKP keys and drops symmetric and private ones', () => {
        const keys = keysFromJwks({ keys: [
            es.jwk, rsa.jwk,
            { kty: 'oct', k: 'c2VjcmV0', kid: 's' },
            { ...(es.jwk as JWK), d: 'private', kid: 'p' },
            { kty: 'XYZ' }, null, 'text',
        ] });
        expect(keys.map((k) => k.kid)).toEqual(['k1', 'r1']);
        expect(keysFromJwks({ keys: 'no' })).toEqual([]);
        expect(keysFromJwks(null)).toEqual([]);
    });
});

describe('the group map', () => {
    const access = connection().mcpAccess!;
    const config = { maxAgentScopes: ['*'] };

    it('gives one group its set, two groups both sets, and no listed group nothing', () => {
        expect(groupCeiling(config, access, ['staff']).scopes.sort()).toEqual(['catalogue:read', 'memory:read', 'social:read', 'storage:read']);
        const both = groupCeiling(config, access, ['writers', 'staff', 'visitors']);
        expect(both.groups).toEqual(['staff', 'writers']);
        expect(both.scopes).toContain('memory:write');
        expect(both.scopes).toContain('social:read');
        expect(groupCeiling(config, access, ['visitors'])).toEqual({ groups: [], scopes: [] });
    });

    it('gives nothing for a set above the node ceiling for agents', () => {
        const narrow = { maxAgentScopes: ['memory:read', 'storage:read', 'catalogue:read', 'social:read'] };
        expect(groupCeiling(narrow, access, ['staff']).scopes).toHaveLength(4);
        expect(groupCeiling(narrow, access, ['writers']).scopes).toEqual([]);
    });

    it('a managed agent holds nothing when the grant is off, the connection is gone or names no issuer', async () => {
        const agent = { managedBy: 'contoso', managedGroups: ['staff'] };
        const on = { ssoEnabled: true, mcpEnterpriseManagedAuth: true, maxAgentScopes: ['*'] };
        const storage = (c: SsoConnectionRecord | null) => ({ getSsoConnection: async () => c });
        expect(await managedScopeCeiling(storage(connection()), on, agent)).toHaveLength(4);
        expect(await managedScopeCeiling(storage(connection()), { ...on, mcpEnterpriseManagedAuth: false }, agent)).toEqual([]);
        expect(await managedScopeCeiling(storage(connection()), { ...on, ssoEnabled: false }, agent)).toEqual([]);
        expect(await managedScopeCeiling(storage(null), on, agent)).toEqual([]);
        expect(await managedScopeCeiling(storage(connection({ mcpAccess: null })), on, agent)).toEqual([]);
        expect(await managedScopeCeiling(storage(connection()), on, { managedBy: 'contoso', managedGroups: [] })).toEqual([]);
    });
});

describe('the MCP half of a connection', () => {
    const human = { roles: ['owner', 'operator'] };
    const ai = { roles: ['agent'] };
    const deps = (on: boolean, others: SsoConnectionRecord[] = []) => ({
        config: { mcpEnterpriseManagedAuth: on, maxAgentScopes: ['*'], baseUrl: AUDIENCE } as never,
        storage: { getSsoConnectionByMcpIssuer: async (issuer: string) => others.find((c) => c.mcpAccess?.issuer === issuer) ?? null },
    });
    const bare = connection({ mcpAccess: null });
    const input = { mcp_issuer: ISSUER, mcp_jwks_uri: 'https://idp.example/jwks', mcp_groups: [{ group: 'staff', preset: 'read-only' }] };

    it('is set by anyone who manages connections while the grant is off', async () => {
        const r = await mcpAccessFromInput(deps(false), bare, input, ai);
        expect(r.refusal).toBeUndefined();
        expect(!r.refusal && r.value).toEqual({ issuer: ISSUER, jwksUri: 'https://idp.example/jwks', groupsClaim: 'groups', groups: [{ group: 'staff', preset: 'read-only' }] });
    });

    // Changed on the developer's decision of 2026-12-15 (agent with the permission changes a connection live)
    it('is changed while the grant is on by anyone who manages connections, an agent included, and removed by anyone', async () => {
        const byAgent = await mcpAccessFromInput(deps(true), bare, input, ai);
        expect(byAgent.refusal).toBeUndefined();
        expect(!byAgent.refusal && byAgent.value).toEqual({ issuer: ISSUER, jwksUri: 'https://idp.example/jwks', groupsClaim: 'groups', groups: [{ group: 'staff', preset: 'read-only' }] });
        expect((await mcpAccessFromInput(deps(true), bare, input, null)).refusal).toBeUndefined();
        expect((await mcpAccessFromInput(deps(true), bare, input, human)).refusal).toBeUndefined();
        const removed = await mcpAccessFromInput(deps(true), connection(), { mcp_issuer: '' }, ai);
        expect(!removed.refusal && removed.changed && removed.value).toBeNull();
    });

    it('refuses an address that is not https, an unknown set, a reserved claim and an issuer another connection names', async () => {
        const bad = async (over: Record<string, unknown>) => (await mcpAccessFromInput(deps(false), bare, { ...input, ...over }, human)).refusal?.code;
        expect(await bad({ mcp_issuer: 'http://idp.example/issuer' })).toBe('INVALID_INPUT');
        expect(await bad({ mcp_jwks_uri: 'ftp://idp.example/jwks' })).toBe('INVALID_INPUT');
        expect(await bad({ mcp_jwks_uri: 'https://idp.example/jwks#frag' })).toBe('INVALID_INPUT');
        expect(await bad({ mcp_groups: [{ group: 'staff', preset: 'everything' }] })).toBe('INVALID_INPUT');
        expect(await bad({ mcp_groups: [{ group: 'staff', preset: 'read-only' }, { group: 'staff', preset: 'assistant' }] })).toBe('INVALID_INPUT');
        expect(await bad({ mcp_groups_claim: 'sub' })).toBe('INVALID_INPUT');
        const taken = await mcpAccessFromInput(deps(false, [connection({ id: 'other' })]), bare, input, human);
        expect(taken.refusal?.code).toBe('NAME_TAKEN');
    });

    it('leaves the MCP half alone when the update names none of its fields', async () => {
        const r = await mcpAccessFromInput(deps(true), connection(), {}, ai);
        expect(!r.refusal && r.changed).toBe(false);
    });
});
