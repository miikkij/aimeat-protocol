/**
 * @file src/services/sso/ema/internal/jwks.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The signing keys of an identity provider the MCP token endpoint trusts: read from the
 *   connection's JWKS address through safeFetch, with a size ceiling, and cached.
 *
 *   THE ADDRESS IS THE OPERATOR'S, the request is still guarded. The JWKS address is set on the SSO
 *   connection by the operator, never read from an assertion (`jku`, `x5u` and `jwk` headers are
 *   never followed). The read goes through safeFetch, so an address that resolves to an internal
 *   host is refused as every other outbound read is, and at most MAX_BYTES are read.
 *
 *   THE CACHE is the node's read-through cache (services/cache.ts): one entry per address for
 *   TTL_MS, one read in flight per address, and a failed read is never stored. An assertion signed
 *   with a key id the cached set does not hold asks for a fresh read (an identity provider rotates
 *   its keys); that happens at most once per minute per address. Every read of an address, fresh or
 *   not, counts against MAX_READS_PER_MINUTE, so neither a stream of assertions naming unknown key
 *   ids nor an address that is down makes this node request the identity provider on every
 *   assertion. A read that fails or is over the limit answers no keys, and the exchange refuses.
 *
 *   ONLY PUBLIC ASYMMETRIC KEYS LEAVE THIS FILE. A key of type `oct`, a key carrying a private
 *   member, and anything that is not an RSA, EC or OKP key is dropped when the set is read.
 * @structure IssuerKey · issuerKeys(jwksUri, opts) · keysFromJwks(doc) · forgetIssuerKeys(jwksUri)
 * @usage const keys = await issuerKeys(access.jwksUri);            // cached
 *        const fresh = await issuerKeys(access.jwksUri, { refresh: true });
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-yrityksen-tunnistuspalvelu-p-tt-mcp-p-syst).
 */
import type { JWK } from 'jose';
import { safeFetch } from '../../../../utils/url-validator.js';
import { readJsonCapped } from '../../../../utils/read-capped.js';
import { logger } from '../../../../utils/logger.js';
import { cached, invalidateKey } from '../../../cache.js';
import { rateBuckets } from '../../../rate-buckets.js';

/** A public signing key as its JWKS publishes it. */
export type IssuerKey = JWK & { kty: 'RSA' | 'EC' | 'OKP' };

/** Larger than any identity provider's key set (a handful of RSA keys with certificate chains), small enough to bound the read. */
const MAX_BYTES = 128 * 1024;
/** The most keys kept from one set. */
const MAX_KEYS = 30;
const TTL_MS = 10 * 60_000;
const FETCH_TIMEOUT_MS = 5_000;
/** The most requests to one key address in a minute, whatever asks for them. */
const MAX_READS_PER_MINUTE = 6;

/** Members that only a private or a symmetric key carries. */
const PRIVATE_MEMBERS = ['d', 'p', 'q', 'dp', 'dq', 'qi', 'oth', 'k'];

// process-local: counters of this process; with several processes each reads an address on its own count.
const reads = rateBuckets(60_000);
// process-local: counters of this process; each process allows one fresh read of an address a minute.
const refreshes = rateBuckets(60_000);

const cacheKey = (jwksUri: string): string => `ema:jwks:${jwksUri}`;

/** The public RSA, EC and OKP keys of a JWK Set document; everything else is dropped. */
export function keysFromJwks(doc: unknown): IssuerKey[] {
  const list = doc && typeof doc === 'object' && Array.isArray((doc as { keys?: unknown }).keys)
    ? (doc as { keys: unknown[] }).keys : [];
  const out: IssuerKey[] = [];
  for (const k of list) {
    if (!k || typeof k !== 'object' || Array.isArray(k)) continue;
    const jwk = k as Record<string, unknown>;
    if (jwk.kty !== 'RSA' && jwk.kty !== 'EC' && jwk.kty !== 'OKP') continue;
    if (PRIVATE_MEMBERS.some((m) => m in jwk)) continue;
    out.push(jwk as IssuerKey);
    if (out.length >= MAX_KEYS) break;
  }
  return out;
}

/** One read of the address. Throws when it gives no usable key, so the cache stores nothing. */
async function read(jwksUri: string): Promise<IssuerKey[]> {
  if (!reads(jwksUri, MAX_READS_PER_MINUTE).ok) throw new Error('the key address was read too often in the last minute');
  const res = await safeFetch(jwksUri, { headers: { Accept: 'application/json' }, signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  if (!res.ok) {
    await res.body?.cancel();
    throw new Error(`the key address answered ${res.status}`);
  }
  const doc = await readJsonCapped(res, MAX_BYTES);
  if (!doc.ok) throw new Error(`the key set is not usable: ${doc.reason}`);
  const keys = keysFromJwks(doc.value);
  if (keys.length === 0) throw new Error('the key set holds no public signing key');
  return keys;
}

/**
 * The issuer's public signing keys, or none when the address gives no usable set. Cached for
 * TTL_MS; `refresh` asks for a fresh read, at most once a minute per address.
 */
export async function issuerKeys(jwksUri: string, opts: { refresh?: boolean } = {}): Promise<IssuerKey[]> {
  if (opts.refresh && refreshes(jwksUri, 1).ok) invalidateKey(cacheKey(jwksUri));
  try {
    return await cached(cacheKey(jwksUri), TTL_MS, () => read(jwksUri));
  } catch (err) {
    logger.warn('ema: the identity provider\'s signing keys could not be read', { jwksUri, error: String(err) });
    return [];
  }
}

/** Forget the cached key set of an address a connection no longer names. */
export function forgetIssuerKeys(jwksUri: string): void {
  invalidateKey(cacheKey(jwksUri));
}
