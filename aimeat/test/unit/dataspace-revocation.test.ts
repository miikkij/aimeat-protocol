/**
 * @file test/unit/dataspace-revocation.test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A participant's membership credential checked at its issuer's revocation list
 *   (services/dataspace/internal/status-list.ts, AIMEAT_DATASPACE_CHECK_REVOCATION; Jouni, 2026-12-24), through the
 *   whole DCP verifier. The participant, its credential service, the issuer's DID document and the list are
 *   answered by injected fetches; the credentials and the lists are signed with real keys.
 *
 *   Bitstring Status List v1.0 (3.2) and StatusList2021 (3.2) both: a set bit refuses, a clear one admits,
 *   and the neighbour bits are read as their own. Then a list that cannot be trusted or read, the last good
 *   copy, the setting off, and the bounds of the fetch.
 * @usage cd aimeat && node node_modules/vitest/vitest.mjs run test/unit/dataspace-revocation.test.ts
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (Jouni, 2026-12-24).
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { generateKeyPairSync, randomUUID } from 'node:crypto';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { gzipSync } from 'node:zlib';
import { SignJWT, importJWK, type JWK } from 'jose';
import { initNodeKeys } from '../../src/auth/jwt.js';
import { loadConfig } from '../../src/config.js';
import { verifySelfIssuedToken, forgetSeenTokens } from '../../src/services/dataspace/verifier.js';
import { clearDidCache, didWebUrl, type FetchJson } from '../../src/services/dataspace/did-resolve.js';
import { clearStatusLists, FRESH_MS, LAST_GOOD_MS, type FetchText } from '../../src/services/dataspace/internal/status-list.js';

const NODE_DID = 'did:web:node.example.com';
const HOLDER = 'did:web:consumer.example';
const ISSUER = 'did:web:issuer.example';
const SECOND_ISSUER = 'did:web:status.example';
const ROGUE = 'did:web:rogue.example';
const LIST_URL = 'https://issuer.example/status/1';
const OFF = { baseUrl: 'https://node.example.com', dataspaceParticipantId: '', dataspaceTrustedIssuers: `alpha=${ISSUER},${SECOND_ISSUER}` };
const ON = { ...OFF, dataspaceCheckRevocation: true };

type Keys = { priv: CryptoKey | Uint8Array; jwk: JWK };
const keyOf: Record<string, Keys> = {};
let presentations: string[] = [];
let lists: Record<string, { status: number; text: string | null } | Error> = {};
let asked: string[] = [];

async function keys(): Promise<Keys> {
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    return { priv: await importJWK(privateKey.export({ format: 'jwk' }) as JWK, 'EdDSA'), jwk: publicKey.export({ format: 'jwk' }) as JWK };
}
const didDoc = (did: string) => {
    const kid = `${did}#key-1`;
    return {
        id: did, verificationMethod: [{ id: kid, type: 'JsonWebKey2020', controller: did, publicKeyJwk: keyOf[did]!.jwk }],
        authentication: [kid], assertionMethod: [kid], capabilityInvocation: [kid],
        ...(did === HOLDER ? { service: [{ id: `${did}#cs`, type: 'CredentialService', serviceEndpoint: 'https://cs.consumer.example/api' }] } : {}),
    };
};
const fetchJson: FetchJson = async (url, init) => {
    if (url === 'https://cs.consumer.example/api/presentations/query' && init?.method === 'POST') return { status: 200, json: { presentation: presentations } };
    for (const did of Object.keys(keyOf)) if (didWebUrl(did) === url) return { status: 200, json: didDoc(did) };
    return { status: 404, json: null };
};
const fetchText: FetchText = async url => {
    asked.push(url);
    const got = lists[url];
    if (got instanceof Error) throw got;
    return got ?? { status: 404, text: '' };
};
const sign = (by: string, body: Record<string, unknown>, exp = '1h') =>
    new SignJWT(body).setProtectedHeader({ alg: 'EdDSA', kid: `${by}#key-1` }).setIssuedAt().setExpirationTime(exp).sign(keyOf[by]!.priv);

/** A list of `entries` bits with the given places set, the first place left-most. */
function bitsWith(set: number[], entries = 131_072): Buffer {
    const b = Buffer.alloc(entries / 8);
    for (const i of set) b[i >> 3]! |= 0x80 >> (i & 7);
    return b;
}
type ListOpts = { by?: string; issuer?: string; purpose?: string | string[]; bits?: Buffer; validUntil?: string; raw?: string };
/** A BitstringStatusListCredential of VC-DM 2.0 as its issuer serves it. */
const bitstringList = async (set: number[], o: ListOpts = {}) => ({
    status: 200, text: await sign(o.by ?? ISSUER, {
        type: ['VerifiableCredential', 'BitstringStatusListCredential'], issuer: o.issuer ?? o.by ?? ISSUER,
        ...(o.validUntil ? { validUntil: o.validUntil } : {}),
        credentialSubject: { type: 'BitstringStatusList', statusPurpose: o.purpose ?? 'revocation', encodedList: o.raw ?? `u${gzipSync(o.bits ?? bitsWith(set)).toString('base64url')}` },
    }, '30d'),
});
/** A StatusList2021Credential of VC-DM 1.1. */
const list2021 = async (set: number[]) => ({
    status: 200, text: await sign(ISSUER, {
        iss: ISSUER, vc: {
            type: ['VerifiableCredential', 'StatusList2021Credential'], issuer: ISSUER,
            credentialSubject: { type: 'StatusList2021', statusPurpose: 'revocation', encodedList: gzipSync(bitsWith(set)).toString('base64') },
        },
    }, '30d'),
});

const entry = (index: number | string, over: Record<string, unknown> = {}) =>
    ({ type: 'BitstringStatusListEntry', statusPurpose: 'revocation', statusListIndex: String(index), statusListCredential: LIST_URL, ...over });

/** The participant asks with one credential that has this `credentialStatus`. */
async function askWith(status: unknown, config: Parameters<typeof verifySelfIssuedToken>[0] = ON) {
    presentations = [await vp([await membership(status)])];
    return askNow(config);
}
const membership = (status: unknown) => sign(ISSUER, {
    iss: ISSUER, sub: HOLDER,
    vc: { type: ['VerifiableCredential', 'MembershipCredential'], issuer: ISSUER, credentialSubject: { id: HOLDER }, ...(status === undefined ? {} : { credentialStatus: status }) },
}, '30d');
const vp = (vcs: string[]) => sign(HOLDER, { iss: HOLDER, sub: HOLDER, vp: { type: ['VerifiablePresentation'], verifiableCredential: vcs } }, '30d');
async function askNow(config: Parameters<typeof verifySelfIssuedToken>[0] = ON) {
    const token = await sign(HOLDER, { iss: HOLDER, sub: HOLDER, aud: NODE_DID, jti: randomUUID(), token: 'access-1' }, '5m');
    return verifySelfIssuedToken(config, token, { fetchJson, fetchText });
}
const reasonOf = (v: Awaited<ReturnType<typeof askNow>>) => (v.ok ? 'admitted' : v.reason);
const ADMITTED = { ok: true, participant: { id: HOLDER, method: 'dcp', dataspace: 'alpha' } };

beforeAll(async () => {
    for (const did of [HOLDER, ISSUER, SECOND_ISSUER, ROGUE]) keyOf[did] = await keys();
    const { privateKey, publicKey } = generateKeyPairSync('ed25519');
    const pj = publicKey.export({ format: 'jwk' }) as JWK, sj = privateKey.export({ format: 'jwk' }) as JWK;
    await initNodeKeys(Buffer.from(pj.x!, 'base64url').toString('base64'), Buffer.from(sj.d!, 'base64url').toString('base64'));
});
beforeEach(() => { clearDidCache(); forgetSeenTokens(); clearStatusLists(); lists = {}; asked = []; });
afterEach(() => { vi.useRealTimers(); });

describe('a membership credential and its issuer\'s revocation list', () => {
    it('a revoked credential is refused, and the credentials beside it in the list are admitted', async () => {
        lists[LIST_URL] = await bitstringList([4242]);
        expect(reasonOf(await askWith(entry(4242)))).toBe('Your membership credential is revoked at its issuer.');
        expect(await askWith(entry(4241))).toEqual(ADMITTED);
        expect(await askWith(entry(4243))).toEqual(ADMITTED);
        expect(asked, 'one read of the list serves the three').toEqual([LIST_URL]);
    });

    it('the first and the last place of the list are the left-most and the right-most bit', async () => {
        lists[LIST_URL] = await bitstringList([0, 131_071]);
        expect(reasonOf(await askWith(entry(0)))).toMatch(/revoked/);
        expect(reasonOf(await askWith(entry(131_071)))).toMatch(/revoked/);
        expect(await askWith(entry(1))).toEqual(ADMITTED);
        expect(reasonOf(await askWith(entry(131_072)))).toMatch(/place outside the list/);
    });

    it('StatusList2021, the other DCP profile, is read the same way', async () => {
        lists[LIST_URL] = await list2021([7]);
        const e = (i: number) => entry(i, { type: 'StatusList2021Entry' });
        expect(reasonOf(await askWith(e(7)))).toMatch(/revoked/);
        expect(await askWith(e(8))).toEqual(ADMITTED);
    });

    it('a suspended credential is refused, one whose status only says "refresh" is not, and any refusing entry decides', async () => {
        lists[LIST_URL] = await bitstringList([5], { purpose: ['suspension', 'refresh', 'revocation'] });
        expect(reasonOf(await askWith(entry(5, { statusPurpose: 'suspension' })))).toBe('Your membership credential is suspended at its issuer.');
        expect(await askWith(entry(5, { statusPurpose: 'refresh' }))).toEqual(ADMITTED);
        expect(reasonOf(await askWith([entry(6), entry(5, { statusPurpose: 'suspension' })]))).toMatch(/suspended/);
    });

    it('a revoked credential beside a good one does not refuse the participant', async () => {
        lists[LIST_URL] = await bitstringList([1]);
        presentations = [await vp([await membership(entry(1)), await membership(entry(2))])];
        expect(await askNow()).toEqual(ADMITTED);
    });

    it('a list signed by another issuer trusted for the same data space counts; one of an issuer that is not trusted does not', async () => {
        lists[LIST_URL] = await bitstringList([3], { by: SECOND_ISSUER });
        expect(reasonOf(await askWith(entry(3)))).toMatch(/revoked/);
        expect(await askWith(entry(4))).toEqual(ADMITTED);
        clearStatusLists();
        lists[LIST_URL] = await bitstringList([], { by: ROGUE });
        expect(reasonOf(await askWith(entry(3)))).toMatch(/signed by an issuer this server does not trust/);
    });

    it('a list whose signature is not its issuer\'s, that is too short, too large, of another purpose or past its validity admits nobody', async () => {
        for (const [list, why] of [
            [await bitstringList([], { by: ROGUE, issuer: ISSUER }), /signature does not verify/],
            [await bitstringList([], { bits: Buffer.alloc(1024) }), /fewer than 131072 entries/],
            [await bitstringList([], { bits: Buffer.alloc(3 * 1024 * 1024) }), /larger than this server reads/],
            [await bitstringList([], { raw: 'uAAAA' }), /cannot be read/],
            [await bitstringList([], { purpose: 'suspension' }), /not a list of revocation/],
            [await bitstringList([], { validUntil: new Date(Date.now() - 3600_000).toISOString() }), /validity has ended/],
            [{ status: 200, text: '{"type":"BitstringStatusListCredential"}' }, /not a credential signed as a JWT/],
        ] as const) {
            clearStatusLists();
            lists[LIST_URL] = list;
            expect(reasonOf(await askWith(entry(9)))).toMatch(why);
        }
    });

    it('a status method the server cannot read, and a list that is not at an https address, are refused with the reason', async () => {
        expect(reasonOf(await askWith({ type: 'SomeOtherStatus2030' }))).toMatch(/cannot read the status method of yours \(SomeOtherStatus2030\)/);
        expect(reasonOf(await askWith(entry(1, { statusListCredential: 'http://issuer.example/status/1' })))).toMatch(/no https address/);
        expect(reasonOf(await askWith(entry('-1')))).toMatch(/no place in the list/);
        expect(asked).toEqual([]);
    });
});

describe('a list that cannot be read', () => {
    it('with no copy the participant is refused and told why; when the list answers again it is admitted', async () => {
        vi.useFakeTimers({ now: Date.now(), toFake: ['Date'] });
        lists[LIST_URL] = new Error('connect ETIMEDOUT');
        const refused = reasonOf(await askWith(entry(1)));
        expect(refused).toMatch(/could not be read: it did not answer \(connect ETIMEDOUT\)/);
        expect(refused).toMatch(/Try again later/);
        await askWith(entry(1));
        expect(asked.length, 'a list that did not answer is not asked for on every message').toBe(1);
        lists[LIST_URL] = await bitstringList([]);
        vi.setSystemTime(Date.now() + 61_000);
        expect(await askWith(entry(1))).toEqual(ADMITTED);
    });

    it('the last good copy is used for 24 hours, with what it says of each credential, and then the participant is refused', async () => {
        const start = Date.now();
        vi.useFakeTimers({ now: start, toFake: ['Date'] });
        lists[LIST_URL] = await bitstringList([2]);
        expect(await askWith(entry(1))).toEqual(ADMITTED);
        lists[LIST_URL] = { status: 503, text: '' };
        vi.setSystemTime(start + LAST_GOOD_MS - 60_000);
        expect(await askWith(entry(1))).toEqual(ADMITTED);
        expect(reasonOf(await askWith(entry(2)))).toMatch(/revoked/);
        expect(asked.length, 'the server did ask for a newer one').toBe(2);
        vi.setSystemTime(start + LAST_GOOD_MS + 1_000);
        expect(reasonOf(await askWith(entry(1)))).toMatch(/could not be read: it answered 503/);
    });

    it('a copy past its own validity is not used', async () => {
        const start = Date.now();
        vi.useFakeTimers({ now: start, toFake: ['Date'] });
        lists[LIST_URL] = await bitstringList([], { validUntil: new Date(start + 3600_000).toISOString() });
        expect(await askWith(entry(1))).toEqual(ADMITTED);
        lists[LIST_URL] = new Error('down');
        vi.setSystemTime(start + 2 * 3600_000);
        expect(reasonOf(await askWith(entry(1)))).toMatch(/could not be read/);
    });

    it('a revocation is seen when the copy is no longer fresh', async () => {
        const start = Date.now();
        vi.useFakeTimers({ now: start, toFake: ['Date'] });
        lists[LIST_URL] = await bitstringList([]);
        expect(await askWith(entry(1))).toEqual(ADMITTED);
        lists[LIST_URL] = await bitstringList([1]);
        vi.setSystemTime(start + FRESH_MS + 1_000);
        expect(reasonOf(await askWith(entry(1)))).toMatch(/revoked/);
    });
});

describe('the designed use stays', () => {
    it('the setting is off by default, and off no list is read: a revoked credential is admitted as before', async () => {
        expect(loadConfig().config.dataspaceCheckRevocation).toBe(false);
        lists[LIST_URL] = await bitstringList([1]);
        expect(await askWith(entry(1), OFF)).toEqual(ADMITTED);
        expect(await askWith({ type: 'SomeOtherStatus2030' }, OFF)).toEqual(ADMITTED);
        expect(asked).toEqual([]);
    });

    it('on, a credential that names no list is admitted, and with no trusted issuer no credential is asked for', async () => {
        expect(await askWith(undefined)).toEqual(ADMITTED);
        expect(await askNow({ ...ON, dataspaceTrustedIssuers: '' })).toEqual({ ok: true, participant: { id: HOLDER, method: 'dcp' } });
        expect(asked).toEqual([]);
    });
});

describe('the read of the list itself', () => {
    let server: Server;
    let body = '';
    let hits = 0;
    beforeEach(async () => {
        hits = 0;
        server = createServer((_req, res) => { hits++; res.writeHead(200, { 'Content-Type': 'application/vc+jwt' }); res.end(body); });
        await new Promise<void>(r => server.listen(0, '127.0.0.1', r));
    });
    afterEach(() => new Promise<void>(r => { server.closeAllConnections(); server.close(() => r()); }));
    const askReal = async (config: Parameters<typeof verifySelfIssuedToken>[0], url: string) => {
        presentations = [await vp([await membership(entry(1, { statusListCredential: url }))])];
        const token = await sign(HOLDER, { iss: HOLDER, sub: HOLDER, aud: NODE_DID, jti: randomUUID(), token: 'access-1' }, '5m');
        return verifySelfIssuedToken(config, token, { fetchJson });
    };
    it('reaches an address inside the network only when the operator listed it, and stops at the size limit', async () => {
        const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
        body = (await bitstringList([1])).text;
        expect(reasonOf(await askReal(ON, `${origin}/status/1`))).toMatch(/no https address/);
        // An https address inside the network passes the first check and is refused by safeFetch.
        expect(reasonOf(await askReal(ON, `${origin.replace('http:', 'https:')}/status/1`))).toMatch(/could not be read: it did not answer/);
        expect(hits).toBe(0);
        const lab = { ...ON, dataspaceCallbackOrigins: origin };
        expect(reasonOf(await askReal(lab, `${origin}/status/1`))).toMatch(/revoked/);
        expect(hits).toBe(1);
        body = 'x'.repeat(2 * 1024 * 1024 + 1);
        expect(reasonOf(await askReal(lab, `${origin}/status/2`))).toMatch(/larger than this server reads/);
    });
});
