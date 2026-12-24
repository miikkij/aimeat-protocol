/**
 * @file src/services/dataspace/did-resolve.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Resolve a participant's did:web to its DID document, and pick a key of it for one
 *   verification relationship (plan doc-mvwxcas3dom3, D8.5). The DCP verifier (./verifier.ts) and the
 *   presentation check (./presentation.ts) call this.
 *
 *   did:web RULES (W3C CCG did:web method): `did:web:<host>[%3A<port>][:<path>…]` resolves to
 *   `https://<host>[:<port>]/<path…>/did.json`, or `/.well-known/did.json` with no path. Only https,
 *   except an origin the operator listed in AIMEAT_DATASPACE_CALLBACK_ORIGINS (a lab on a private
 *   network), which is fetched as listed. Every fetch goes through safeFetch (SSRF guard, redirect
 *   re-validation); a document is kept five minutes, and at most DID_CACHE_MAX documents are kept.
 *
 *   KEYS. A verification method with `publicKeyJwk` (JsonWebKey2020, JsonWebKey, Multikey with a JWK).
 *   The relationship (`capabilityInvocation`, `authentication`, `assertionMethod`) lists the method by
 *   id, relative (`#key-1`) or absolute, or embeds it.
 * @structure FetchJson · defaultFetchJson · didWebUrl · resolveDid · pickKey · DidDocumentLike · clearDidCache ·
 *   didCacheSize · DID_CACHE_MAX
 * @usage const doc = await resolveDid(did, { fetchJson, allowOrigins }); const key = pickKey(doc, kid, 'capabilityInvocation');
 * @version-history
 *   2026-12-23 — A did:web that is not percent-encoded, and a document whose lists are not lists of objects,
 *     give null instead of an error (security review portion 48, F-1a97ca03ae).
 *   2026-12-16 — FetchJson answers `url`, the address the document came from after any redirect, so an
 *     agent identity check names the host it read (services/agent/identities.ts; security review portion 20).
 *   v1.0.1 — 2026-11-02 — The document cache is bounded (DID_CACHE_MAX): the expired go first, then the
 *     oldest (secaudit2026nov02d round 13).
 *   v1.0.0 — 2026-11-01 — Initial (plan doc-mvwxcas3dom3, D8.5).
 */
import { importJWK, type JWK } from 'jose';
import { safeFetch } from '../../utils/url-validator.js';
import { readJsonCapped } from '../../utils/read-capped.js';
import { logger } from '../../utils/logger.js';

/** A JSON fetch: the status and the parsed body (null when it is not JSON). Injected in unit tests. */
/** `url` in the answer: the address the document came from, after any redirect (absent: the one asked). */
export type FetchJson = (url: string, init?: { method?: string; headers?: Record<string, string>; body?: string }) => Promise<{ status: number; json: unknown; url?: string }>;

/** The fetch every resolution uses unless one is given: safeFetch, with the operator's private origins. */
export function defaultFetchJson(allowOrigins: readonly string[] = []): FetchJson {
    return async (url, init = {}) => {
        const res = await safeFetch(url, {
            method: init.method ?? 'GET',
            headers: { Accept: 'application/json', ...(init.headers ?? {}) },
            ...(init.body !== undefined ? { body: init.body } : {}),
            ...(allowOrigins.length ? { allowOrigins } : {}),
            signal: AbortSignal.timeout(10_000),
        });
        // A DID document or a presentation response is small; past 256 kB it is no answer.
        const body = await readJsonCapped(res, 256 * 1024);
        // The address the answer came from, after any redirect safeFetch followed.
        return { status: res.status, json: body.ok ? body.value : null, ...(res.url ? { url: res.url } : {}) };
    };
}

export interface DidDocumentLike {
    id?: string;
    verificationMethod?: Array<Record<string, unknown>>;
    authentication?: Array<string | Record<string, unknown>>;
    assertionMethod?: Array<string | Record<string, unknown>>;
    capabilityInvocation?: Array<string | Record<string, unknown>>;
    service?: Array<{ id?: string; type?: string | string[]; serviceEndpoint?: unknown }>;
}

/** The address a did:web resolves to, or null for any other DID. */
export function didWebUrl(did: string, allowOrigins: readonly string[] = []): string | null {
    const m = /^did:web:([^:]+)((?::[^:]+)*)$/.exec(typeof did === 'string' ? did : '');
    if (!m) return null;
    let host: string, path: string[];
    try {
        host = decodeURIComponent(m[1]!);
        path = m[2] ? m[2].split(':').filter(Boolean).map(s => encodeURIComponent(decodeURIComponent(s))) : [];
    } catch (err) {
        // A percent sign with no two hex digits after it: the DID names no address, and the caller refuses it.
        logger.debug('dataspace: a did:web is not percent-encoded', { did, error: String(err) });
        return null;
    }
    if (!/^[A-Za-z0-9.-]+(?::\d{1,5})?$/.test(host)) return null;
    const httpOrigin = `http://${host}`;
    const scheme = allowOrigins.includes(httpOrigin) && !allowOrigins.includes(`https://${host}`) ? 'http' : 'https';
    return `${scheme}://${host}/${path.length ? `${path.join('/')}/did.json` : '.well-known/did.json'}`;
}

const cache = new Map<string, { doc: DidDocumentLike; until: number }>();
const TTL_MS = 5 * 60_000;
/**
 * The most documents kept. A DID is the caller's choice and is resolved before any signature check,
 * so the cache is bounded: past it the expired documents go, then the oldest. A document that went is
 * fetched again on its next use, so the bound refuses nobody and is not a setting.
 */
export const DID_CACHE_MAX = 1000;

/** Drop every kept document (unit tests, and a key rotation an operator wants seen at once). */
export function clearDidCache(): void { cache.clear(); }

/** How many documents are kept now (unit tests). */
export function didCacheSize(): number { return cache.size; }

/** Keep a document, making room first: the expired ones go, then the oldest kept. */
function keep(did: string, doc: DidDocumentLike, now: number): void {
    cache.delete(did);
    if (cache.size >= DID_CACHE_MAX) {
        for (const [k, v] of cache) if (v.until <= now) cache.delete(k);
        // A Map iterates in insertion order, so the first key is the oldest kept.
        while (cache.size >= DID_CACHE_MAX) cache.delete(cache.keys().next().value as string);
    }
    cache.set(did, { doc, until: now + TTL_MS });
}

/** The DID document of `did`, or null when it cannot be resolved or its `id` is not `did`. */
export async function resolveDid(did: string, opts: { fetchJson?: FetchJson; allowOrigins?: readonly string[] } = {}): Promise<DidDocumentLike | null> {
    const hit = cache.get(did);
    if (hit && hit.until > Date.now()) return hit.doc;
    if (hit) cache.delete(did);
    const url = didWebUrl(did, opts.allowOrigins ?? []);
    if (!url) return null;
    const fetchJson = opts.fetchJson ?? defaultFetchJson(opts.allowOrigins ?? []);
    let res: { status: number; json: unknown };
    try { res = await fetchJson(url); } catch (err) {
        // An unreachable DID document is no identity; the caller answers the refusal.
        logger.debug('dataspace: a DID document could not be fetched', { did, error: String(err) });
        return null;
    }
    const doc = res.json as DidDocumentLike | null;
    if (res.status !== 200 || !doc || typeof doc !== 'object' || doc.id !== did) return null;
    keep(did, doc, Date.now());
    return doc;
}

const absolute = (did: string, id: string): string => (id.startsWith('#') ? `${did}${id}` : id);

/** A list of a DID document. The participant wrote the document, so the field may hold anything. */
const listOf = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/**
 * The public key of `doc` the relationship `rel` allows, named by `kid` (absolute or `#frag`), or the
 * only verification method when no kid is given. Null when there is none, several and no kid, or the
 * relationship does not list it.
 */
export async function pickKey(
    doc: DidDocumentLike, kid: string | undefined, rel: 'capabilityInvocation' | 'authentication' | 'assertionMethod',
): Promise<{ key: CryptoKey | Uint8Array; alg: string } | null> {
    const did = doc.id ?? '';
    const methods = listOf(doc.verificationMethod).filter(isObject).filter(m => typeof m.id === 'string');
    const embedded = listOf(doc[rel]).filter(isObject);
    const all = [...methods, ...embedded];
    let vm: Record<string, unknown> | undefined;
    if (kid) vm = all.find(m => absolute(did, String(m.id)) === absolute(did, kid));
    else if (all.length === 1) vm = all[0];
    if (!vm) return null;
    const vmId = absolute(did, String(vm.id));
    const allowed = listOf(doc[rel]).some(r => (typeof r === 'string' ? absolute(did, r) === vmId : isObject(r) && absolute(did, String(r.id ?? '')) === vmId));
    if (!allowed) return null;
    const jwk = vm.publicKeyJwk as JWK | undefined;
    if (!jwk || typeof jwk !== 'object' || jwk.d) return null;
    const alg = jwk.alg ?? (jwk.kty === 'OKP' ? 'EdDSA' : jwk.kty === 'EC' ? (jwk.crv === 'P-384' ? 'ES384' : jwk.crv === 'P-521' ? 'ES512' : 'ES256') : 'RS256');
    try { return { key: await importJWK(jwk, alg), alg }; } catch (err) {
        // A key this node cannot import verifies nothing; the caller refuses.
        logger.debug('dataspace: a DID key could not be imported', { did, error: String(err) });
        return null;
    }
}

/** The endpoint of the first service of `type` in the document, or null. */
export function serviceEndpoint(doc: DidDocumentLike, type: string): string | null {
    for (const s of listOf(doc.service).filter(isObject)) {
        const types = Array.isArray(s.type) ? s.type : [s.type];
        if (types.includes(type) && typeof s.serviceEndpoint === 'string') return s.serviceEndpoint;
    }
    return null;
}
