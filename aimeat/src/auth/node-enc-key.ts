/**
 * @file src/auth/node-enc-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's encryption keys, and the sealed box another node uses to send it a message
 *   that a node in between (a network hub) relays but cannot read (federation phase 5, decision V3).
 *
 *   TWO KEYS, ONE SECRET. An X25519 key and an ML-KEM-768 key (FIPS 203), both derived from the node's
 *   Ed25519 seed with HKDF-SHA512 under salts of their own, as auth/node-pq-key.ts derives the ML-DSA
 *   key: every process of a node gets the same keys, nothing new is stored, and a new node key gives
 *   new encryption keys with it. The seed is not the Ed25519 scalar, so a quantum attacker who breaks
 *   Ed25519 learns nothing of these keys (node-pq-key.ts says why).
 *
 *   THE SEALED BOX. The sender makes a fresh X25519 key and encapsulates against the recipient's
 *   ML-KEM key; the AES-256-GCM key is HKDF-SHA256 over both shared secrets, so the box holds while
 *   either of the two problems is hard (a hybrid KEM, as X-Wing combines them). The associated data
 *   names sender, recipient and message, so a box cannot be moved to another envelope.
 *
 *   PUBLISHED SIGNED. A node publishes its two public keys signed with its Ed25519 node key
 *   (`encryptionBundle`). A sender takes the bundle from wherever it reads it (the hub's member
 *   lookup) and verifies it against the node key the hub's membership credential names, so a hub
 *   cannot put a key of its own in its place.
 * @structure deriveNodeEncKeys() · encryptionBundle() · verifyEncryptionBundle() · seal() · open()
 * @version-history
 *   v1.0.0 — 2026-12-15 — Initial (federation phase 5.1).
 */
import {
  createCipheriv, createDecipheriv, createPrivateKey, createPublicKey, decapsulate, diffieHellman, encapsulate,
  generateKeyPairSync, hkdfSync, randomBytes, type KeyObject,
} from 'node:crypto';
import { sign, verify } from './keypair.js';
import { logger } from '../utils/logger.js';

/** PKCS #8 prefixes for a key given by its seed: X25519 (RFC 8410) and seed-only ML-KEM-768 (draft-ietf-lamps-kyber-certificates). */
const X25519_PKCS8_PREFIX = Buffer.from('302e020100300506032b656e04220420', 'hex');
const MLKEM768_SEED_PKCS8_PREFIX = Buffer.from('3054020100300b060960864801650304040204428040', 'hex');
const X25519_SPKI_PREFIX = Buffer.from('302a300506032b656e032100', 'hex');

export interface NodeEncKeys {
  x25519: { privateKey: KeyObject; publicKey: string };
  mlkem: { privateKey: KeyObject; publicKey: KeyObject; publicKeyB64: string };
}

// process-local: nothing breaks; a cache of a pure derivation, which another process repeats with the same result.
const derived = new Map<string, NodeEncKeys>();

/** The node's encryption keys for its Ed25519 private key (base64 of the 32-byte seed). */
export function deriveNodeEncKeys(ed25519PrivateKeyBase64: string): NodeEncKeys {
  const hit = derived.get(ed25519PrivateKeyBase64);
  if (hit) return hit;
  const seed = Buffer.from(ed25519PrivateKeyBase64, 'base64');
  if (seed.length !== 32) throw new Error('The node key is not a 32-byte Ed25519 seed: no encryption key is derived from it.');
  const xSeed = Buffer.from(hkdfSync('sha512', seed, 'aimeat-node-x25519-v1', 'aimeat node X25519 key', 32));
  const kSeed = Buffer.from(hkdfSync('sha512', seed, 'aimeat-node-mlkem768-v1', 'aimeat node ML-KEM-768 key', 64));
  const xPriv = createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, xSeed]), format: 'der', type: 'pkcs8' });
  const xPub = createPublicKey(xPriv).export({ format: 'der', type: 'spki' }).subarray(X25519_SPKI_PREFIX.length);
  const kPriv = createPrivateKey({ key: Buffer.concat([MLKEM768_SEED_PKCS8_PREFIX, kSeed]), format: 'der', type: 'pkcs8' });
  const kPub = createPublicKey(kPriv);
  const keys: NodeEncKeys = {
    x25519: { privateKey: xPriv, publicKey: xPub.toString('base64') },
    mlkem: { privateKey: kPriv, publicKey: kPub, publicKeyB64: (kPub.export({ format: 'jwk' }) as { pub: string }).pub },
  };
  derived.set(ed25519PrivateKeyBase64, keys);
  return keys;
}

/** A node's public encryption keys, signed with its Ed25519 node key. */
export interface EncryptionBundle { node_id: string; x25519: string; ml_kem_768: string; signature: string }

const bundleText = (b: Pick<EncryptionBundle, 'node_id' | 'x25519' | 'ml_kem_768'>) =>
  `aimeat-encryption-bundle/v1\n${b.node_id}\n${b.x25519}\n${b.ml_kem_768}`;

export async function encryptionBundle(nodeId: string, ed25519PrivateKeyBase64: string): Promise<EncryptionBundle> {
  const k = deriveNodeEncKeys(ed25519PrivateKeyBase64);
  const unsigned = { node_id: nodeId, x25519: k.x25519.publicKey, ml_kem_768: k.mlkem.publicKeyB64 };
  return { ...unsigned, signature: await sign(ed25519PrivateKeyBase64, bundleText(unsigned)) };
}

/** Whether `bundle` is node `nodeId`'s, signed by the Ed25519 key `nodePublicKey`. */
export async function verifyEncryptionBundle(bundle: unknown, nodeId: string, nodePublicKey: string): Promise<EncryptionBundle | null> {
  const b = bundle as Partial<EncryptionBundle> | null;
  if (!b || b.node_id !== nodeId || typeof b.x25519 !== 'string' || typeof b.ml_kem_768 !== 'string' || typeof b.signature !== 'string') return null;
  if (b.x25519.length > 64 || b.ml_kem_768.length > 2000 || b.signature.length > 200) return null;
  return await verify(nodePublicKey, bundleText(b as EncryptionBundle), b.signature) ? b as EncryptionBundle : null;
}

/** A sealed box: what travels instead of the plaintext. */
export interface SealedBox { v: 1; epk: string; kct: string; iv: string; ct: string; tag: string }

const aeadKey = (ecdh: Buffer, kem: Buffer, epk: Buffer, kct: Buffer) =>
  Buffer.from(hkdfSync('sha256', Buffer.concat([kem, ecdh]), Buffer.concat([epk, kct.subarray(0, 32)]), 'aimeat-sealed-box/v1', 32));

/** Seal `plaintext` for the node whose bundle is `to`; `aad` binds it to its envelope. */
export function seal(to: Pick<EncryptionBundle, 'x25519' | 'ml_kem_768'>, plaintext: string, aad: string): SealedBox {
  const eph = generateKeyPairSync('x25519');
  const epk = eph.publicKey.export({ format: 'der', type: 'spki' }).subarray(X25519_SPKI_PREFIX.length);
  const recipientX = createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, Buffer.from(to.x25519, 'base64')]), format: 'der', type: 'spki' });
  const ecdh = diffieHellman({ privateKey: eph.privateKey, publicKey: recipientX });
  const recipientK = createPublicKey({ key: { kty: 'AKP', alg: 'ML-KEM-768', pub: to.ml_kem_768 } as never, format: 'jwk' });
  const { sharedKey, ciphertext } = encapsulate(recipientK);
  const key = aeadKey(ecdh, sharedKey, epk, ciphertext);
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(aad, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return { v: 1, epk: epk.toString('base64'), kct: ciphertext.toString('base64'), iv: iv.toString('base64'), ct: ct.toString('base64'), tag: c.getAuthTag().toString('base64') };
}

/** Open a box sealed for this node. Null when it is not for these keys, or was changed, or moved to another envelope. */
export function open(keys: NodeEncKeys, box: unknown, aad: string): string | null {
  const b = box as Partial<SealedBox> | null;
  if (!b || b.v !== 1 || [b.epk, b.kct, b.iv, b.ct, b.tag].some(x => typeof x !== 'string')) return null;
  try {
    const epk = Buffer.from(b.epk!, 'base64');
    const kct = Buffer.from(b.kct!, 'base64');
    const ephPub = createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, epk]), format: 'der', type: 'spki' });
    const ecdh = diffieHellman({ privateKey: keys.x25519.privateKey, publicKey: ephPub });
    const kem = decapsulate(keys.mlkem.privateKey, kct);
    const d = createDecipheriv('aes-256-gcm', aeadKey(ecdh, kem, epk, kct), Buffer.from(b.iv!, 'base64'));
    d.setAAD(Buffer.from(aad, 'utf8'));
    d.setAuthTag(Buffer.from(b.tag!, 'base64'));
    return Buffer.concat([d.update(Buffer.from(b.ct!, 'base64')), d.final()]).toString('utf8');
  } catch (err) {
    // A box for other keys, a changed byte or another envelope: the authentication tag or a key fails.
    logger.warn('node-enc-key: a sealed box did not open', { error: (err as Error).message });
    return null;
  }
}
