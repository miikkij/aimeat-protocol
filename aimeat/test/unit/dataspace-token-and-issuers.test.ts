/**
 * @file test/unit/dataspace-token-and-issuers.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who a data space request is from (security review portion 48): a used participant token is
 *   refused after a restart and at a second process, and is usable for this node's own maximum time
 *   (F-74f9dbe1da, F-43ee9ec175); a trusted-issuers setting that cannot be read admits nobody and says so
 *   (F-b0452358b0); a DID or a DID document of the wrong shape is refused, never an error (F-1a97ca03ae).
 * @version-history
 *   2026-12-23 — Initial (security review portion 48).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { SignJWT, exportJWK, generateKeyPair, type JWK } from 'jose';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig, type AimeatConfig } from '../../src/config.js';
import { applyConfigChanges } from '../../src/services/config/apply.js';
import { MUTABLE_CONFIG_MAP } from '../../src/services/config/schema.js';
import { ConfigProvenance } from '../../src/services/config/provenance.js';
import { forgetSeenTokens, verifyDspRequest } from '../../src/services/dataspace/verifier.js';
import { clearDidCache, didWebUrl, pickKey, serviceEndpoint, type DidDocumentLike, type FetchJson } from '../../src/services/dataspace/did-resolve.js';
import { nodeParticipantId } from '../../src/services/dataspace/settings.js';
import { dataspaceStatus } from '../../src/services/dataspace/status.js';

const DID = 'did:web:bob.example';
const HOUR = 3600;
let storage: Storage;
let config: AimeatConfig;
let doc: Record<string, unknown>;
let key: CryptoKey;
const fetchJson: FetchJson = async () => ({ status: 200, json: doc });

beforeEach(async () => {
    storage = new SqliteStorage(':memory:') as unknown as Storage;
    config = { ...loadConfig().config, nodeId: 'unit-dsptoken-001', baseUrl: 'https://node.test', dataspaceEnabled: true, dataspaceAuth: 'dcp', dataspaceTrustedIssuers: '' };
    forgetSeenTokens();
    clearDidCache();
    const kp = await generateKeyPair('EdDSA', { crv: 'Ed25519', extractable: true });
    key = kp.privateKey;
    const jwk: JWK = await exportJWK(kp.publicKey);
    doc = { id: DID, verificationMethod: [{ id: `${DID}#k1`, type: 'JsonWebKey2020', controller: DID, publicKeyJwk: jwk }], capabilityInvocation: ['#k1'] };
});

let seq = 0;
const now = () => Math.floor(Date.now() / 1000);
async function token(over: Record<string, unknown> = {}, header: Record<string, unknown> = {}): Promise<string> {
    const claims: Record<string, unknown> = { iss: DID, sub: DID, aud: nodeParticipantId(config), jti: `jti-${++seq}`, iat: now(), exp: now() + 300, ...over };
    for (const k of Object.keys(claims)) if (claims[k] === undefined) delete claims[k];
    return `Bearer ${await new SignJWT(claims).setProtectedHeader({ alg: 'EdDSA', kid: `${DID}#k1`, ...header }).sign(key)}`;
}
const show = (t: string) => verifyDspRequest(config, t, { fetchJson, storage } as Parameters<typeof verifyDspRequest>[2]);

describe('a participant token is used once', () => {
    it('is refused after a restart, and at a second process on the same storage', async () => {
        const t = await token();
        expect(await show(t)).toMatchObject({ ok: true, participant: { id: DID } });
        // A new process has an empty memory and the same storage.
        forgetSeenTokens();
        expect(await show(t)).toMatchObject({ ok: false, reason: expect.stringContaining('used before') });
        expect((await show(await token())).ok, 'the next token of the same participant').toBe(true);
    });

    it('two requests that carry one token at the same moment: one is served', async () => {
        const t = await token();
        const out = await Promise.all(Array.from({ length: 8 }, () => show(t)));
        expect(out.filter(o => o.ok)).toHaveLength(1);
    });

    it('is taken for one hour after it was made, however far its exp is, and its id is kept no longer', async () => {
        const kept: number[] = [];
        const spy = new Proxy(storage, {
            get(target, prop, receiver) {
                const v = Reflect.get(target, prop, receiver) as unknown;
                if (prop !== 'revokeTokenIfAbsent') return typeof v === 'function' ? (v as (...a: unknown[]) => unknown).bind(target) : v;
                return (hash: string, until: number) => { kept.push(until); return target.revokeTokenIfAbsent(hash, until); };
            },
        });
        const far = now() + 20 * 365 * 24 * HOUR;
        expect(await verifyDspRequest(config, await token({ exp: far }), { fetchJson, storage: spy } as Parameters<typeof verifyDspRequest>[2])).toMatchObject({ ok: true });
        expect(kept).toHaveLength(1);
        expect(kept[0]).toBeLessThanOrEqual(now() + HOUR + 61);
        expect(await show(await token({ exp: far, iat: now() - HOUR - 120 }))).toMatchObject({ ok: false, reason: expect.stringContaining('one hour') });
        expect(await show(await token({ exp: far, iat: undefined }))).toMatchObject({ ok: false });
        expect(await show(await token({ exp: far, iat: now() + HOUR }))).toMatchObject({ ok: false });
    });

    it('an ordinary token keeps working: five minutes, one hour, and a short one with no iat', async () => {
        expect((await show(await token())).ok).toBe(true);
        expect((await show(await token({ exp: now() + HOUR }))).ok).toBe(true);
        expect((await show(await token({ iat: undefined, exp: now() + 300 }))).ok).toBe(true);
        expect((await show(await token({ iat: now() + 30 }))).ok, 'a clock 30 seconds ahead').toBe(true);
    });

    it('a token id longer than a record key needs is refused', async () => {
        expect(await show(await token({ jti: 'x'.repeat(5000) }))).toMatchObject({ ok: false });
    });
});

describe('the trusted issuers setting', () => {
    it.each(['https://issuer.example', 'ds1: did:web:issuer.example', 'ds1=', ';', 'issuer.example, other.example'])('"%s" cannot be read: nobody is admitted, and the operator reads why', async (value) => {
        config.dataspaceTrustedIssuers = value;
        const out = await show(await token());
        expect(out.ok).toBe(false);
        expect(out.ok ? '' : out.reason).toContain('trusted issuers');
        const status = await dataspaceStatus({ storage, config });
        expect(status.trusted_issuers).toEqual([]);
        expect(status.trusted_issuers_problem).toContain('no participant with a signed token is admitted');
    });

    it('empty keeps today\'s meaning: a proved DID is enough, and the status names no problem', async () => {
        for (const value of ['', '   ']) {
            config.dataspaceTrustedIssuers = value;
            expect((await show(await token())).ok).toBe(true);
        }
        expect((await dataspaceStatus({ storage, config })).trusted_issuers_problem).toBeNull();
    });

    it('with one readable issuer the credential is asked for, and the entry that is not read is named', async () => {
        config.dataspaceTrustedIssuers = 'ds1=did:web:issuer.example,https://typo.example';
        expect(await show(await token())).toMatchObject({ ok: false, reason: expect.stringContaining('membership credential') });
        const status = await dataspaceStatus({ storage, config });
        expect(status.trusted_issuers).toEqual([{ dataspace: 'ds1', issuers: ['did:web:issuer.example'] }]);
        expect(status.trusted_issuers_problem).toMatch(/https:\/\/typo\.example.*The other issuers are in use/);
    });

    it('a static participant is not asked for an issuer', async () => {
        config.dataspaceTrustedIssuers = 'https://issuer.example';
        config.dataspaceAuth = 'dcp,static';
        config.dataspaceStaticTokens = 'lab=a-long-lab-token';
        expect(await show('Bearer a-long-lab-token')).toMatchObject({ ok: true, participant: { id: 'lab', method: 'static' } });
    });

    it('saving a value that cannot be read is refused and changes nothing; a readable and an empty one are saved', async () => {
        const save = (value: string) => applyConfigChanges(
            { config, storage, provenance: new ConfigProvenance() }, [{ path: 'dataspace.trusted_issuers', value }]);
        config.dataspaceTrustedIssuers = 'ds1=did:web:issuer.example';
        const bad = await save('ds1=https://issuer.example');
        expect(bad.applied).toHaveLength(0);
        expect(bad.errors[0]?.reason).toContain('https://issuer.example');
        expect(config.dataspaceTrustedIssuers).toBe('ds1=did:web:issuer.example');
        const long = `ds1=${Array.from({ length: 200 }, (_, i) => `did:web:issuer-${i}.example`).join(',')}`;
        expect((await save(long)).errors[0]?.reason).toContain('4000');
        expect(MUTABLE_CONFIG_MAP['dataspace.trusted_issuers']?.validate(long), 'a stored longer value still loads at the start').toBe(true);
        expect((await save('ds1=did:web:a.example,did:web:b.example;ds2=did:web:c.example')).errors).toEqual([]);
        expect(config.dataspaceTrustedIssuers).toContain('ds2');
        expect((await save('')).errors).toEqual([]);
        expect(config.dataspaceTrustedIssuers).toBe('');
    });
});

describe('a DID or its document of the wrong shape', () => {
    it.each(['did:web:%zz', 'did:web:bob.example:%zz', 'did:web:%', 'did:web:'])('%s resolves to nothing', (did) => {
        expect(didWebUrl(did)).toBeNull();
    });

    it('a token with such a DID, or a key id that is not text, is refused without an error', async () => {
        for (const did of ['did:web:%zz', 'did:web:bob.example:%zz']) expect(await show(await token({ iss: did, sub: did }))).toMatchObject({ ok: false });
        expect(await show(await token({}, { kid: { a: 1 } }))).toMatchObject({ ok: false });
    });

    it('a document whose lists are not lists of objects gives no key and no endpoint', async () => {
        const shapes: unknown[] = [null, 'x', 7, {}, [null], [7], [[]], ['#other']];
        for (const bad of shapes) {
            const d = { ...doc, verificationMethod: bad } as DidDocumentLike;
            await expect(pickKey(d, `${DID}#k1`, 'capabilityInvocation')).resolves.toBeNull();
            const rel = { ...doc, capabilityInvocation: bad } as DidDocumentLike;
            await expect(pickKey(rel, `${DID}#k1`, 'capabilityInvocation')).resolves.toBeNull();
            expect(serviceEndpoint({ id: DID, service: bad } as DidDocumentLike, 'CredentialService')).toBeNull();
        }
    });

    it('a document in order still gives its key and its endpoint, and a port and a path still resolve', async () => {
        expect(await pickKey(doc as DidDocumentLike, '#k1', 'capabilityInvocation')).not.toBeNull();
        expect(serviceEndpoint({ id: DID, service: [{ type: 'CredentialService', serviceEndpoint: 'https://cs.example' }] }, 'CredentialService')).toBe('https://cs.example');
        expect(didWebUrl('did:web:bob.example%3A8443:people:bob')).toBe('https://bob.example:8443/people/bob/did.json');
    });
});
