/**
 * @file config-warnings-portion49.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Two settings an operator can hold wrong without a word (security review portion 49).
 *   F-2c8241e70d: a trusted-issuer list with no issuer the node can read was taken as an empty list,
 *   which asks for no credential; it now admits nobody and says why, a partly read list keeps its good
 *   issuers, an empty one keeps its meaning, a write is refused by naming the entry, and a stored value
 *   still loads at the start. F-fec50be677: x402 payments on a test network of a public node are named in
 *   the start log and on the Security page, as a warning; a test node gets none.
 * @usage cd aimeat && pnpm exec vitest run test/unit/config-warnings-portion49.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import { describe, it, expect, beforeEach } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { SignJWT, importJWK, type JWK } from 'jose';
import { verifySelfIssuedToken, forgetSeenTokens } from '../../src/services/dataspace/verifier.js';
import { clearDidCache, didWebUrl, type FetchJson } from '../../src/services/dataspace/did-resolve.js';
import { dataspaceStatus } from '../../src/services/dataspace/status.js';
import { ALL_CONFIG_MAP } from '../../src/services/config/schema.js';
import { acceptsWrite } from '../../src/services/config/schema-validators.js';
import { valueRefusal } from '../../src/services/config/apply.js';
import { securityPostureWarnings } from '../../src/config/posture.js';
import { buildSecurityOverview } from '../../src/services/security/security-overview.js';
import { SqliteStorage } from '../../src/storage/providers/sqlite/index.js';
import type { Storage } from '../../src/storage/interface.js';
import { loadConfig } from '../../src/config.js';
import type { AimeatConfig } from '../../src/config-types.js';

const PUBLIC = 'https://node.example.com';
const HOLDER = 'did:web:consumer.example';
const GOOD = 'did:web:issuer.example';
const config = (over: Record<string, unknown>): AimeatConfig => ({ ...loadConfig().config, baseUrl: PUBLIC, dataspaceParticipantId: '', ...over }) as AimeatConfig;

describe('a trusted-issuer list that is not read (F-2c8241e70d)', () => {
    const pair = generateKeyPairSync('ed25519');
    const kid = `${HOLDER}#key-1`;
    const fetchJson: FetchJson = async url => url !== didWebUrl(HOLDER) ? { status: 404, json: null } : {
        status: 200, json: {
            id: HOLDER, verificationMethod: [{ id: kid, type: 'JsonWebKey2020', controller: HOLDER, publicKeyJwk: pair.publicKey.export({ format: 'jwk' }) }],
            capabilityInvocation: [kid],
        },
    };
    const verify = async (dataspaceTrustedIssuers: string) => {
        const key = await importJWK(pair.privateKey.export({ format: 'jwk' }) as JWK, 'EdDSA');
        const token = await new SignJWT({ iss: HOLDER, sub: HOLDER, aud: 'did:web:node.example.com', jti: randomUUID() })
            .setProtectedHeader({ alg: 'EdDSA', kid }).setIssuedAt().setExpirationTime('5m').sign(key);
        return verifySelfIssuedToken({ baseUrl: PUBLIC, dataspaceParticipantId: '', dataspaceTrustedIssuers }, token, { fetchJson });
    };
    beforeEach(() => { clearDidCache(); forgetSeenTokens(); });

    it('admits nobody and names the setting; an empty list still asks for no credential', async () => {
        for (const unreadable of ['catena-x=https://issuer.example', 'DID:web:issuer.example', 'catena-x=', ';']) {
            const v = await verify(unreadable);
            expect.soft(v.ok, unreadable).toBe(false);
            if (!v.ok) expect.soft(v.reason, unreadable).toMatch(/AIMEAT_DATASPACE_TRUSTED_ISSUERS/);
        }
        for (const empty of ['', '   ']) expect.soft(await verify(empty)).toEqual({ ok: true, participant: { id: HOLDER, method: 'dcp' } });
        // One issuer that can be read: the credential is asked for, as before.
        const partly = await verify(`catena-x=${GOOD},https://other.example`);
        expect.soft(!partly.ok && /membership credential/.test(partly.reason) && !/holds no issuer/.test(partly.reason)).toBe(true);
    });

    it('the operator sees what is wrong in the status and in the start log, and nothing when the list is right', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        const problem = async (dataspaceTrustedIssuers: string) => {
            const c = config({ dataspaceEnabled: true, dataspaceTrustedIssuers });
            const log = securityPostureWarnings(c).filter(l => l.startsWith('AIMEAT_DATASPACE_TRUSTED_ISSUERS'));
            return { status: await dataspaceStatus({ storage, config: c }), log };
        };
        const bad = await problem('https://issuer.example');
        expect(bad.status.trusted_issuers_problem).toMatch(/https:\/\/issuer\.example.*no participant with a signed token is admitted/);
        expect(bad.log).toHaveLength(1);
        const partly = await problem(`catena-x=${GOOD},https://other.example`);
        expect(partly.status.trusted_issuers).toEqual([{ dataspace: 'catena-x', issuers: [GOOD] }]);
        expect(partly.status.trusted_issuers_problem).toMatch(/other issuers are in use/);
        for (const right of ['', `catena-x=${GOOD}`]) {
            const ok = await problem(right);
            expect(ok.status.trusted_issuers_problem).toBeNull();
            expect(ok.log).toEqual([]);
        }
        // Data spaces off: the setting is not in use, and the start log is silent.
        expect(securityPostureWarnings(config({ dataspaceEnabled: false, dataspaceTrustedIssuers: 'x' })).filter(l => l.includes('TRUSTED_ISSUERS'))).toEqual([]);
    });

    it('a write is refused by naming the entry; a stored value still loads at the start', () => {
        const row = ALL_CONFIG_MAP[Object.keys(ALL_CONFIG_MAP).find(k => ALL_CONFIG_MAP[k].key === 'dataspaceTrustedIssuers')!];
        expect(acceptsWrite(row, 'catena-x=https://issuer.example')).toBe(false);
        expect(valueRefusal(row, 'catena-x=https://issuer.example')).toContain('https://issuer.example');
        expect(row.validate('catena-x=https://issuer.example')).toBe(true);
        for (const fine of ['', GOOD, `catena-x=${GOOD};other=${GOOD}`]) expect(acceptsWrite(row, fine), fine).toBe(true);
    });
});

describe('x402 payments on a test network of a public node (F-fec50be677)', () => {
    const warned = (c: AimeatConfig): string[] => securityPostureWarnings(c).filter(l => l.startsWith('AIMEAT_X402_NETWORK'));

    it('are named in the start log and are `watch` on the Security page', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        const on = config({ x402Enabled: true, x402Network: 'base-sepolia', x402TestFacilitator: false });
        expect(warned(on)).toHaveLength(1);
        expect(warned(on)[0]).toMatch(/AIMEAT_X402_NETWORK=base/);
        const page = (await buildSecurityOverview(on, storage)).now.x402_test_network;
        expect(page).toMatchObject({ active: true, network: 'base-sepolia', zone: 'watch' });
        expect(page.message).toMatch(/no value/);
    });

    it('nothing is said on a real network, with x402 off, or on a loopback test node', async () => {
        const storage = new SqliteStorage(':memory:') as unknown as Storage;
        for (const over of [
            { x402Enabled: true, x402Network: 'base' },
            { x402Enabled: false, x402Network: 'base-sepolia' },
            { x402Enabled: true, x402Network: 'base-sepolia', baseUrl: 'http://localhost:40251' },
        ]) {
            expect(warned(config(over)), JSON.stringify(over)).toEqual([]);
            expect((await buildSecurityOverview(config(over), storage)).now.x402_test_network).toEqual({ active: false, network: null, zone: 'healthy', message: null });
        }
    });

    it('the test network stays the default, so a test node needs no setting', () => {
        const before = process.env.AIMEAT_X402_NETWORK;
        delete process.env.AIMEAT_X402_NETWORK;
        try { expect(loadConfig().config.x402Network).toBe('base-sepolia'); }
        finally { if (before !== undefined) process.env.AIMEAT_X402_NETWORK = before; }
    });
});
