/**
 * @file test/unit/signed-message-audience.test.ts
 * @description audienceProof and audienceRefusal (services/signed-node-request.ts): an older-format
 *   federation message names the node it is for with a second signature. It passes on the node it
 *   names, is refused on any other, and a message that names none is refused (secaudit 2026-10
 *   follow-up, A7).
 * @usage pnpm test -- signed-message-audience
 * @version-history
 *   v1.2.0 — 2026-12-25 — A message that names no node is refused, with no version or setting asked.
 *   v1.1.0 — 2026-10-13 — Version-aware on unprovenFormatLive(): a message that names no node passes
 *     while not required below UNPROVEN_FORMAT_REMOVED_IN, as before, and is refused with
 *     AUDIENCE_REQUIRED from it.
 *   v1.0.0 — 2026-10-06 — Initial (secaudit 2026-10 follow-up, A7).
 */
import { describe, it, expect, beforeAll } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { audienceProof, audienceRefusal } from '../../src/services/signed-node-request.js';

describe('an older-format message names the node it is for', () => {
    let keys: { publicKey: string; privateKey: string };
    let other: { publicKey: string; privateKey: string };
    const signed = JSON.stringify({ source_node: 'node-a', message: { body: 'hi' }, timestamp: '2026-10-06T12:00:00.000Z' });
    const check = (audience: unknown, audienceSignature: unknown) =>
        audienceRefusal({ signed, audience, audienceSignature, publicKey: keys.publicKey, thisNodeId: 'node-b' });

    beforeAll(async () => { keys = await generateKeyPair(); other = await generateKeyPair(); });

    it('passes on the node it names', async () => {
        const p = await audienceProof(keys.privateKey, signed, 'node-b');
        expect(await check(p.audience, p.audience_signature)).toBeNull();
    });

    it('is refused on a node it does not name', async () => {
        const p = await audienceProof(keys.privateKey, signed, 'node-c');
        expect((await check(p.audience, p.audience_signature))?.code).toBe('WRONG_AUDIENCE');
    });

    it('is refused when the audience is not signed by the sending node, or covers another message', async () => {
        const byOther = await audienceProof(other.privateKey, signed, 'node-b');
        expect((await check(byOther.audience, byOther.audience_signature))?.code).toBe('UNAUTHORIZED');
        const forAnother = await audienceProof(keys.privateKey, `${signed} `, 'node-b');
        expect((await check(forAnother.audience, forAnother.audience_signature))?.code).toBe('UNAUTHORIZED');
        expect((await check('node-b', undefined))?.code).toBe('UNAUTHORIZED');
    });

    it('a message that names none is AUDIENCE_REQUIRED', async () => {
        const r = await check(undefined, undefined);
        expect(r?.code).toBe('AUDIENCE_REQUIRED');
        expect(r?.status).toBe(401);
    });
});
