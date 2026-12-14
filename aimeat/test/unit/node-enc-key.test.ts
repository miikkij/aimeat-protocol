/**
 * @file test/unit/node-enc-key.test.ts
 * @description The node's encryption keys and the sealed box (federation phase 5, decision V3): the
 *   keys follow the node key and nothing else, a box opens only with the recipient's keys and only in
 *   its own envelope, and a bundle verifies only against the node key that signed it.
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import { describe, it, expect } from 'vitest';
import { generateKeyPair } from '../../src/auth/keypair.js';
import { deriveNodeEncKeys, encryptionBundle, verifyEncryptionBundle, seal, open } from '../../src/auth/node-enc-key.js';

describe('node encryption keys', () => {
    it('are the same for the same node key and different for another', async () => {
        const a = await generateKeyPair();
        const b = await generateKeyPair();
        expect(deriveNodeEncKeys(a.privateKey).x25519.publicKey).toBe(deriveNodeEncKeys(a.privateKey).x25519.publicKey);
        expect(deriveNodeEncKeys(a.privateKey).mlkem.publicKeyB64).not.toBe(deriveNodeEncKeys(b.privateKey).mlkem.publicKeyB64);
        expect(() => deriveNodeEncKeys(Buffer.from('short').toString('base64'))).toThrow(/32-byte/);
    });

    it('seal and open: the recipient reads it; another node, another envelope or a changed byte reads nothing', async () => {
        const to = await generateKeyPair();
        const other = await generateKeyPair();
        const bundle = await encryptionBundle('aimeat-to', to.privateKey);
        const box = seal(bundle, 'hello, bob', 'env-1');
        expect(open(deriveNodeEncKeys(to.privateKey), box, 'env-1')).toBe('hello, bob');
        expect(open(deriveNodeEncKeys(other.privateKey), box, 'env-1')).toBeNull();
        expect(open(deriveNodeEncKeys(to.privateKey), box, 'env-2')).toBeNull();
        const ct = Buffer.from(box.ct, 'base64'); ct[0] ^= 1;
        expect(open(deriveNodeEncKeys(to.privateKey), { ...box, ct: ct.toString('base64') }, 'env-1')).toBeNull();
        expect(open(deriveNodeEncKeys(to.privateKey), { v: 2 }, 'env-1')).toBeNull();
    });

    it('a bundle verifies against the node key that signed it, for its own node id only', async () => {
        const node = await generateKeyPair();
        const hub = await generateKeyPair();
        const bundle = await encryptionBundle('aimeat-b', node.privateKey);
        expect(await verifyEncryptionBundle(bundle, 'aimeat-b', node.publicKey)).not.toBeNull();
        expect(await verifyEncryptionBundle(bundle, 'aimeat-c', node.publicKey)).toBeNull();
        // A hub that puts its own keys in the bundle cannot sign it as the member.
        const swapped = { ...bundle, x25519: (await encryptionBundle('aimeat-b', hub.privateKey)).x25519 };
        expect(await verifyEncryptionBundle(swapped, 'aimeat-b', node.publicKey)).toBeNull();
    });
});
