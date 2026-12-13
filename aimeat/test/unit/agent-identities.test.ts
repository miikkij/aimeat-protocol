/**
 * @file test/unit/agent-identities.test.ts
 * @description Unit tests for services/agent/identities.ts: the merge rules of an agent's identities
 *   in other systems (a caller never sets `verified`, a changed url drops a check, at most 20) and the
 *   key-on-web check with an injected fetch (a matching JWK verifies, another key sets checkError, a
 *   non-https address is refused, Entra answers METHOD_NOT_AVAILABLE).
 * @usage cd aimeat && pnpm exec vitest run test/unit/agent-identities.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-13 — Initial (decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l).
 */
import { describe, it, expect, vi } from 'vitest';
import {
    reportIdentities, removeIdentity, verifyIdentity, listIdentities, holdsEd25519Key, agentKeyAsBase64Url,
} from '../../src/services/agent/identities.js';
import type { AgentIdentity, AgentRecord } from '../../src/storage/types/identity.js';
import type { FetchJson } from '../../src/services/dataspace/did-resolve.js';

const RAW_KEY = Buffer.alloc(32, 7);
const KEY_B64 = RAW_KEY.toString('base64');
const KEY_B64URL = RAW_KEY.toString('base64url');
const GAII = 'crew#alice@node-1';

function agent(over: Partial<AgentRecord> = {}): AgentRecord {
    return {
        name: 'crew', owner: 'alice', gaii: GAII,
        capabilities: [], publicKey: KEY_B64, trustScore: 50, morselBalance: 0,
        createdAt: '2026-01-01T00:00:00Z', lastSeen: '2026-01-01T00:00:00Z',
        ...over,
    } as AgentRecord;
}

/** A storage that keeps one agent and applies each patch to it. */
function fakeStorage(initial: AgentRecord | null = agent()) {
    let stored = initial;
    const updateAgent = vi.fn(async (_gaii: string, patch: Partial<AgentRecord>) => {
        if (!stored) return null;
        stored = { ...stored, ...patch };
        return stored;
    });
    return {
        storage: { getAgent: async () => stored, updateAgent } as never as import('../../src/storage/interface.js').Storage,
        updateAgent,
        current: () => stored,
    };
}

const entry = (over: Partial<AgentIdentity> = {}): AgentIdentity => ({
    system: 'a2a', id: 'https://alice.example/card.json', url: 'https://alice.example/card.json',
    status: 'claimed', addedAt: '2026-12-01T00:00:00Z', ...over,
});

describe('reportIdentities', () => {
    it('stores an agent report as claimed, whatever status it sends', async () => {
        const s = fakeStorage();
        const out = await reportIdentities({ storage: s.storage }, GAII,
            [{ system: 'Entra', id: 'obj-1', issuer: 'tenant-1', status: 'verified', method: 'oidc', verifiedAt: '2026-01-01' }], 'agent');
        expect(out.ok).toBe(true);
        const list = s.current()!.identities!;
        expect(list).toHaveLength(1);
        expect(list[0]).toMatchObject({ system: 'entra', id: 'obj-1', issuer: 'tenant-1', status: 'claimed' });
        expect(list[0]!.method).toBeUndefined();
        expect(list[0]!.verifiedAt).toBeUndefined();
    });

    it('stores an owner addition as added_by_owner, and the agent repeating it does not lower it', async () => {
        const s = fakeStorage();
        await reportIdentities({ storage: s.storage }, GAII, [{ system: 'okta', id: 'u1' }], 'owner');
        expect(s.current()!.identities![0]!.status).toBe('added_by_owner');
        await reportIdentities({ storage: s.storage }, GAII, [{ system: 'okta', id: 'u1' }], 'agent');
        expect(s.current()!.identities![0]!.status).toBe('added_by_owner');
    });

    it('keeps a verified entry verified while its url is unchanged', async () => {
        const s = fakeStorage(agent({ identities: [entry({ status: 'verified', method: 'key_on_web', verifiedAt: '2026-12-02T00:00:00Z' })] }));
        await reportIdentities({ storage: s.storage }, GAII, [{ system: 'a2a', id: 'https://alice.example/card.json', url: 'https://alice.example/card.json' }], 'agent');
        expect(s.current()!.identities![0]).toMatchObject({ status: 'verified', method: 'key_on_web', verifiedAt: '2026-12-02T00:00:00Z' });
    });

    it('a changed url drops a verified entry back to claimed and clears its check', async () => {
        const s = fakeStorage(agent({ identities: [entry({ status: 'verified', method: 'key_on_web', verifiedAt: '2026-12-02T00:00:00Z' })] }));
        await reportIdentities({ storage: s.storage }, GAII, [{ system: 'a2a', id: 'https://alice.example/card.json', url: 'https://other.example/card.json' }], 'agent');
        const e = s.current()!.identities![0]!;
        expect(e.status).toBe('claimed');
        expect(e.url).toBe('https://other.example/card.json');
        expect(e.verifiedAt).toBeUndefined();
        expect(e.method).toBeUndefined();
        expect(e.addedAt).toBe('2026-12-01T00:00:00Z');
    });

    it('keeps entries it does not name (a merge, not a replace)', async () => {
        const s = fakeStorage(agent({ identities: [entry()] }));
        await reportIdentities({ storage: s.storage }, GAII, [{ system: 'did', id: 'did:web:alice.example' }], 'agent');
        expect(s.current()!.identities!.map(e => e.system)).toEqual(['a2a', 'did']);
    });

    it('refuses more than 20 identities, counting the stored ones, and writes nothing', async () => {
        const stored = Array.from({ length: 19 }, (_, i) => entry({ system: 'x', id: `id-${i}`, url: undefined }));
        const s = fakeStorage(agent({ identities: stored }));
        const out = await reportIdentities({ storage: s.storage }, GAII, [{ system: 'y', id: 'a' }, { system: 'y', id: 'b' }], 'agent');
        expect(out).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
        expect(s.updateAgent).not.toHaveBeenCalled();
        const tooMany = Array.from({ length: 21 }, (_, i) => ({ system: 'z', id: `${i}` }));
        expect(await reportIdentities({ storage: fakeStorage().storage }, GAII, tooMany, 'agent')).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
    });

    it('refuses a non-https url and a system that is not one word', async () => {
        const s = fakeStorage();
        expect(await reportIdentities({ storage: s.storage }, GAII, [{ system: 'a2a', id: 'c', url: 'http://alice.example/card.json' }], 'agent'))
            .toMatchObject({ ok: false, code: 'INVALID_INPUT' });
        expect(await reportIdentities({ storage: s.storage }, GAII, [{ system: 'two words', id: 'c' }], 'agent'))
            .toMatchObject({ ok: false, code: 'INVALID_INPUT' });
        expect(s.updateAgent).not.toHaveBeenCalled();
    });

    it('answers AGENT_NOT_FOUND for an unknown agent', async () => {
        expect(await reportIdentities({ storage: fakeStorage(null).storage }, GAII, [], 'agent')).toMatchObject({ ok: false, code: 'AGENT_NOT_FOUND' });
        expect(await listIdentities({ storage: fakeStorage(null).storage }, GAII)).toMatchObject({ ok: false, code: 'AGENT_NOT_FOUND' });
    });
});

describe('removeIdentity', () => {
    it('removes the named entry and answers NOT_FOUND for one that is not there', async () => {
        const s = fakeStorage(agent({ identities: [entry(), entry({ system: 'okta', id: 'u1', url: undefined })] }));
        expect(await removeIdentity({ storage: s.storage }, GAII, 'a2a', 'https://alice.example/card.json')).toMatchObject({ ok: true });
        expect(s.current()!.identities!.map(e => e.system)).toEqual(['okta']);
        expect(await removeIdentity({ storage: s.storage }, GAII, 'a2a', 'nope')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    });
});

describe('verifyIdentity (key on web)', () => {
    const jwk = (x: string) => ({ kty: 'OKP', crv: 'Ed25519', x });
    const fetchOf = (json: unknown, status = 200): FetchJson => vi.fn(async () => ({ status, json }));

    it('verifies when the document holds the agent\'s key as a JWK, nested', async () => {
        const s = fakeStorage(agent({ identities: [entry()] }));
        const fetchJson = fetchOf({ name: 'card', security: { keys: [{ jwk: jwk(KEY_B64URL) }] } });
        const out = await verifyIdentity({ storage: s.storage, fetchJson }, GAII, 'a2a', 'https://alice.example/card.json');
        expect(out).toMatchObject({ ok: true, verified: true });
        const e = s.current()!.identities![0]!;
        expect(e).toMatchObject({ status: 'verified', method: 'key_on_web' });
        expect(typeof e.verifiedAt).toBe('string');
        expect(e.checkError).toBeUndefined();
        expect(fetchJson).toHaveBeenCalledWith('https://alice.example/card.json');
    });

    it('keeps the status and sets checkError when the document holds another key', async () => {
        const s = fakeStorage(agent({ identities: [entry({ status: 'added_by_owner' })] }));
        const out = await verifyIdentity({ storage: s.storage, fetchJson: fetchOf({ keys: [jwk(Buffer.alloc(32, 1).toString('base64url'))] }) },
            GAII, 'a2a', 'https://alice.example/card.json');
        expect(out).toMatchObject({ ok: true, verified: false });
        const e = s.current()!.identities![0]!;
        expect(e.status).toBe('added_by_owner');
        expect(e.checkError).toBe('The document at alice.example does not hold this agent\'s key');
    });

    it('names a fetch failure in checkError', async () => {
        const s = fakeStorage(agent({ identities: [entry()] }));
        const fetchJson: FetchJson = async () => { throw new Error('Fetch blocked: private address'); };
        await verifyIdentity({ storage: s.storage, fetchJson }, GAII, 'a2a', 'https://alice.example/card.json');
        expect(s.current()!.identities![0]!.checkError).toBe('Could not fetch alice.example: Fetch blocked: private address');
        await verifyIdentity({ storage: s.storage, fetchJson: fetchOf(null, 404) }, GAII, 'a2a', 'https://alice.example/card.json');
        expect(s.current()!.identities![0]!.checkError).toBe('Could not fetch alice.example: it answered 404');
    });

    it('refuses a non-https url without fetching', async () => {
        const s = fakeStorage(agent({ identities: [entry({ url: 'http://alice.example/card.json' })] }));
        const fetchJson = fetchOf({});
        const out = await verifyIdentity({ storage: s.storage, fetchJson }, GAII, 'a2a', 'https://alice.example/card.json');
        expect(out).toMatchObject({ ok: false, code: 'INVALID_INPUT' });
        expect(fetchJson).not.toHaveBeenCalled();
        expect(s.updateAgent).not.toHaveBeenCalled();
    });

    it('answers METHOD_NOT_AVAILABLE for Entra and changes nothing', async () => {
        const s = fakeStorage(agent({ identities: [entry({ system: 'entra', id: 'obj-1', url: undefined })] }));
        const fetchJson = fetchOf({});
        const out = await verifyIdentity({ storage: s.storage, fetchJson }, GAII, 'entra', 'obj-1');
        expect(out).toMatchObject({ ok: false, code: 'METHOD_NOT_AVAILABLE', plannedMethod: 'oidc' });
        expect(fetchJson).not.toHaveBeenCalled();
        expect(s.updateAgent).not.toHaveBeenCalled();
    });

    it('checks a did:web DID through its DID document, which must name the DID', async () => {
        const did = 'did:web:alice.example:agents:crew';
        const s = fakeStorage(agent({ identities: [entry({ system: 'did', id: did, url: undefined })] }));
        const fetchJson = fetchOf({ id: did, verificationMethod: [{ id: `${did}#k1`, publicKeyJwk: jwk(KEY_B64URL) }] });
        const out = await verifyIdentity({ storage: s.storage, fetchJson }, GAII, 'did', did);
        expect(out).toMatchObject({ ok: true, verified: true });
        expect(fetchJson).toHaveBeenCalledWith('https://alice.example/agents/crew/did.json');
        const other = fakeStorage(agent({ identities: [entry({ system: 'did', id: did, url: undefined })] }));
        await verifyIdentity({ storage: other.storage, fetchJson: fetchOf({ id: 'did:web:else.example', key: jwk(KEY_B64URL) }) }, GAII, 'did', did);
        expect(other.current()!.identities![0]!.checkError).toBe('The DID document at alice.example names another DID');
    });

    it('answers NOT_FOUND for an identity the agent does not have', async () => {
        expect(await verifyIdentity({ storage: fakeStorage().storage, fetchJson: fetchOf({}) }, GAII, 'a2a', 'x')).toMatchObject({ ok: false, code: 'NOT_FOUND' });
    });
});

describe('helpers', () => {
    it('converts the stored base64 key to base64url without padding, and refuses a key of the wrong size', () => {
        expect(agentKeyAsBase64Url(KEY_B64)).toBe(KEY_B64URL);
        expect(agentKeyAsBase64Url(Buffer.alloc(16).toString('base64'))).toBeNull();
        expect(agentKeyAsBase64Url(undefined)).toBeNull();
    });

    it('looks no deeper than six levels', () => {
        const key = { kty: 'OKP', crv: 'Ed25519', x: KEY_B64URL };
        expect(holdsEd25519Key({ a: { b: { c: { d: { e: { f: key } } } } } }, KEY_B64URL)).toBe(true);
        expect(holdsEd25519Key({ a: { b: { c: { d: { e: { f: { g: key } } } } } } }, KEY_B64URL)).toBe(false);
        expect(holdsEd25519Key({ k: { kty: 'OKP', crv: 'X25519', x: KEY_B64URL } }, KEY_B64URL)).toBe(false);
    });
});
