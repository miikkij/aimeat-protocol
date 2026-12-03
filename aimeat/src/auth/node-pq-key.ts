/**
 * @file src/auth/node-pq-key.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's post-quantum signing key: an ML-DSA-65 key (FIPS 204) derived from the
 *   node's Ed25519 seed, and the sign and verify calls a hybrid signature uses for its second half.
 *
 *   WHY DERIVED, NOT STORED. The node key already has one home and one set of guards: the database
 *   row sealed at rest, the key file, the race between processes that start at once
 *   (auth/node-keys.ts). A second stored key would need all of that twice and a migration on both
 *   storage backends. FIPS 204 builds an ML-DSA key from a 32-byte seed, so this module derives that
 *   seed from the node key's Ed25519 seed with HKDF-SHA512 (salt `aimeat-node-mldsa65-v1`). Every
 *   process of a node gets the same key, and a new node key gives a new ML-DSA key with it.
 *
 *   WHY THIS IS SAFE AGAINST A QUANTUM ATTACKER. Shor's algorithm recovers the Ed25519 secret
 *   SCALAR from the published public key. The seed is not the scalar: the scalar is half of
 *   SHA-512(seed), and a hash cannot be run backwards. So an attacker who breaks Ed25519 learns
 *   nothing of the seed, and nothing of the ML-DSA key derived from it. The HMAC purpose keys of
 *   auth/node-signer.ts rest on the same fact.
 *
 *   node:crypto, not WebCrypto. Node 24 marks ML-DSA in WebCrypto as experimental; node:crypto's
 *   ML-DSA (OpenSSL 3.5) is not. The seed enters as a seed-only PKCS #8 document (RFC 9881's
 *   `seed [0] OCTET STRING` choice), which is the same key WebCrypto's `raw-seed` import gives.
 *
 *   A hybrid signature (decision of 2026-12-03, "A post-quantum signature is Ed25519 and ML-DSA-65
 *   side by side, both must verify") signs the same bytes with the Ed25519 key and with this key;
 *   this module is the ML-DSA half only.
 * @structure ML_DSA_65 · NodeMlDsaKey · deriveNodeMlDsaKey(ed25519PrivateKeyBase64) ·
 *   mlDsaSign(key, message) · mlDsaVerify(publicKeyBase64, message, signatureBase64) ·
 *   mlDsaJws(key, header, payloadSegment) · mlDsaJwsVerify(publicKeyBase64, jws) ·
 *   mlDsaPublicKeyProblem(publicKeyBase64)
 * @usage
 *   const pq = deriveNodeMlDsaKey(nodeKey.privateKey);
 *   const signature = mlDsaSign(pq, canonicalJson(statement));
 *   mlDsaVerify(pq.publicKey, canonicalJson(statement), signature); // true
 * @version-history
 *   v1.1.0 — 2026-12-03 — mlDsaJws / mlDsaJwsVerify: a compact ML-DSA-65 JWS beside an Ed25519 one
 *     (wish-docsign-statements-and-issued-credentials-signed-hybrid-ed25).
 *   v1.0.0 — 2026-12-03 — Initial (wish-core-a-key-names-its-algorithm-and-the-node-signs-with-hybri).
 */
import { createHash, createPrivateKey, createPublicKey, hkdfSync, sign, verify, type KeyObject } from 'node:crypto';

/** The algorithm name this node writes beside an ML-DSA-65 key or signature. */
export const ML_DSA_65 = 'ML-DSA-65' as const;

/** An ML-DSA-65 public key is 1952 bytes and a signature 3309 bytes (FIPS 204, table 2). */
const PUBLIC_KEY_BYTES = 1952;
const SIGNATURE_BYTES = 3309;

/** The PKCS #8 prefix of a seed-only ML-DSA-65 private key: version 0, OID 2.16.840.1.101.3.4.3.18, [0] 32 bytes. */
const SEED_PKCS8_PREFIX = Buffer.from('3034020100300b060960864801650304031204228020', 'hex');

export interface NodeMlDsaKey {
  alg: typeof ML_DSA_65;
  privateKey: KeyObject;
  /** The public key, base64 of its 1952 raw bytes. */
  publicKey: string;
  /** The public key as a JWK (kty AKP, draft-ietf-cose-dilithium). */
  publicJwk: { kty: 'AKP'; alg: typeof ML_DSA_65; pub: string };
  /** RFC 7638 thumbprint of the JWK, over its required members alg, kty and pub. */
  kid: string;
}

// process-local: nothing breaks; a cache of a pure derivation, which another process repeats with the same result.
const derived = new Map<string, NodeMlDsaKey>();

/**
 * The node's ML-DSA-65 key for an Ed25519 private key given as base64 of its 32-byte seed, as
 * storage.getNodeKey() returns it. Kept per seed in this process. Throws on a value that is not a
 * 32-byte seed, rather than derive a key from something else.
 */
export function deriveNodeMlDsaKey(ed25519PrivateKeyBase64: string): NodeMlDsaKey {
  const hit = derived.get(ed25519PrivateKeyBase64);
  if (hit) return hit;
  const seed = Buffer.from(ed25519PrivateKeyBase64, 'base64');
  if (seed.length !== 32) throw new Error('The node key is not a 32-byte Ed25519 seed: no ML-DSA key is derived from it.');
  const mlSeed = Buffer.from(hkdfSync('sha512', seed, 'aimeat-node-mldsa65-v1', 'aimeat node ML-DSA-65 key', 32));
  const privateKey = createPrivateKey({ key: Buffer.concat([SEED_PKCS8_PREFIX, mlSeed]), format: 'der', type: 'pkcs8' });
  const pub = createPublicKey(privateKey).export({ format: 'jwk' }) as { pub: string };
  const publicJwk = { kty: 'AKP' as const, alg: ML_DSA_65, pub: pub.pub };
  const kid = createHash('sha256').update(JSON.stringify({ alg: publicJwk.alg, kty: publicJwk.kty, pub: publicJwk.pub })).digest('base64url');
  const key: NodeMlDsaKey = { alg: ML_DSA_65, privateKey, publicKey: Buffer.from(pub.pub, 'base64url').toString('base64'), publicJwk, kid };
  derived.set(ed25519PrivateKeyBase64, key);
  return key;
}

/** Sign `message` (UTF-8 when a string) with the ML-DSA-65 key; base64 of the 3309-byte signature. */
export function mlDsaSign(key: Pick<NodeMlDsaKey, 'privateKey'>, message: string | Buffer): string {
  return sign(null, typeof message === 'string' ? Buffer.from(message, 'utf8') : message, key.privateKey).toString('base64');
}

/**
 * A compact JWS with `alg: "ML-DSA-65"` (draft-ietf-cose-dilithium, JOSE) over an existing payload
 * segment, so it can stand beside an Ed25519 JWS of the same payload: the two carry the same bytes,
 * and a verifier checks that before it checks either signature.
 */
export function mlDsaJws(key: Pick<NodeMlDsaKey, 'privateKey'>, header: Record<string, unknown>, payloadSegment: string): string {
  const h = Buffer.from(JSON.stringify({ ...header, alg: ML_DSA_65 }), 'utf8').toString('base64url');
  const signature = sign(null, Buffer.from(`${h}.${payloadSegment}`, 'ascii'), key.privateKey).toString('base64url');
  return `${h}.${payloadSegment}.${signature}`;
}

/**
 * The header and payload segment of `jws` when it is a compact ML-DSA-65 JWS signed by the key
 * `publicKeyBase64`; null otherwise (another alg, a broken shape, a signature that does not verify).
 * Throws when the header segment is not JSON, so the caller's own refusal names that.
 */
export function mlDsaJwsVerify(publicKeyBase64: string, jws: unknown): { header: Record<string, unknown>; payloadSegment: string } | null {
  if (typeof jws !== 'string') return null;
  const parts = jws.split('.');
  if (parts.length !== 3 || parts.some((p) => !/^[A-Za-z0-9_-]*$/.test(p))) return null;
  const [h, p, s] = parts;
  let header: Record<string, unknown>;
  try {
    header = JSON.parse(Buffer.from(h, 'base64url').toString('utf8')) as Record<string, unknown>;
  } catch (err) {
    throw new Error(`The ML-DSA-65 JWS header is not JSON: ${(err as Error).message}`, { cause: err });
  }
  if (header.alg !== ML_DSA_65) return null;
  if (!mlDsaVerify(publicKeyBase64, Buffer.from(`${h}.${p}`, 'ascii'), Buffer.from(s, 'base64url').toString('base64'))) return null;
  return { header, payloadSegment: p };
}

/** Why a text is not an ML-DSA-65 public key in the encoding mlDsaVerify reads, or null when it is one. */
export function mlDsaPublicKeyProblem(publicKeyBase64: unknown): string | null {
  if (typeof publicKeyBase64 !== 'string' || !/^[A-Za-z0-9+/_-]+={0,2}$/.test(publicKeyBase64)) {
    return 'The key must be an ML-DSA-65 public key: its 1952 raw bytes in base64.';
  }
  const bytes = Buffer.from(publicKeyBase64, 'base64');
  if (bytes.length !== PUBLIC_KEY_BYTES) return `An ML-DSA-65 public key is ${PUBLIC_KEY_BYTES} bytes; this one is ${bytes.length}.`;
  try {
    createPublicKey({ key: { kty: 'AKP', alg: ML_DSA_65, pub: bytes.toString('base64url') }, format: 'jwk' });
    return null;
  } catch (err) {
    return `The bytes do not form an ML-DSA-65 public key: ${(err as Error).message}`;
  }
}

/**
 * Does `signatureBase64` sign `message` under the ML-DSA-65 public key `publicKeyBase64`? False on
 * any malformed input, never a throw, so a caller's refusal is one branch.
 */
export function mlDsaVerify(publicKeyBase64: string, message: string | Buffer, signatureBase64: string): boolean {
  if (mlDsaPublicKeyProblem(publicKeyBase64) !== null || typeof signatureBase64 !== 'string') return false;
  const signature = Buffer.from(signatureBase64, 'base64');
  if (signature.length !== SIGNATURE_BYTES) return false;
  // The key was checked above and the signature has its exact size, so neither call throws:
  // a signature that does not match answers false.
  const publicKey = createPublicKey({ key: { kty: 'AKP', alg: ML_DSA_65, pub: Buffer.from(publicKeyBase64, 'base64').toString('base64url') }, format: 'jwk' });
  return verify(null, typeof message === 'string' ? Buffer.from(message, 'utf8') : message, publicKey, signature);
}
