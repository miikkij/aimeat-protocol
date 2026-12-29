/**
 * @file src/services/upload/token.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Presigned upload token generation and verification. Tokens are single-use,
 *   time-limited JWTs that authorize a single file upload to PUT /v1/upload/:token.
 *   Uses the existing node JWT signing infrastructure (no separate key management).
 * @structure
 *   - generateUploadToken() — creates a signed upload JWT with metadata
 *   - verifyUploadToken() — validates signature, expiry, and single-use
 *   - UploadTokenError — typed error with code field
 * @usage
 *   import { generateUploadToken, verifyUploadToken } from './token.js';
 * @version-history
 *   v1.16.3 — 2026-12-30 — PRESIGNED_META_KEYS.storage carries `as_owner`: the mint admitted an agent to its
 *     owner's namespace on storage:write-as-owner, so the upload asks that word again.
 *   v1.16.2 — 2026-12-15 — `cred` carries the MCP OAuth grant id too (`mcp_grant`), so an upload URL an
 *     MCP OAuth access token asked for ends with that token's grant (F-fedea8f2e4).
 *   v1.16.1 — 2026-12-13 — PRESIGNED_META_KEYS.storage carries `store_by_operator`: whether the writer
 *     who named the store was an operator at the mint, so the upload asks the store again with the
 *     writer's own rights (review in portions, unit M2, item M2-10).
 *   v1.16.0 — 2026-12-13 — The token carries `cred`, the session, app grant and personal access token
 *     ids of the credential that asked for the URL, read in one place from the request the mint runs
 *     in (utils/request-context.ts currentCredentialIds), so every mint carries them. verifyUploadToken
 *     returns them as `credential`, and the PUT and the direct complete refuse the upload once that
 *     credential is signed out or revoked (services/upload/principal.ts; f-portionm2-presign-after-revoke).
 *   v1.15.0 — 2026-11-04 — Signed with the upload purpose's own key (auth/node-signer.ts); a token
 *     signed before, with the node key, verifies as before until it expires (codebase analysis
 *     2026-11-03, item B9).
 *   v1.14.0 — 2026-11-04 — The short upload addresses are kept in the node's storage (oneTimeStore
 *     'upload-handle') until the token expires, so an address issued on one process is accepted on
 *     another; the five-minute sweep timer is gone (codebase analysis 2026-11-03, HA stage 2).
 *   v1.13.0 — 2026-11-01 — PRESIGNED_META_KEYS.storage carries `page_writer`, the writer of the welcome
 *     page key as the mint knew it (services/storage-page-keys.ts; secaudit2026oct31w2 round 11).
 *   v1.12.0 — 2026-10-20 — The token carries its issue time to the millisecond (`iat_ms`) and, when the
 *     principal asking for it named an agent record at the mint, `actor_agent`. verifyUploadToken
 *     returns both, so the PUT asks whether that agent and its account still stand
 *     (services/upload-principal.ts; secaudit 2026-10, PUT-v1-upload:no-live-principal-recheck).
 *   v1.12.0 — 2026-10-30 — PRESIGNED_META_KEYS.storage carries `store`, the store the writer named for
 *     the bytes and the mint checked (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.11.0 — 2026-10-18 — PRESIGNED_META_KEYS.storage carries `publish_ask`, the requester the publish
 *     gate asked about at the mint (plan doc-mvcn6c7e4e5q, V4).
 *   v1.10.0 — 2026-10-09 — Single use is durable: verifyUploadToken takes the storage and files the
 *     spend in the revoked-token table until the token's expiry, so a used token is refused after a
 *     restart and on every process over the same database (secrets audit 2026-10-09, S-7).
 *   v1.9.0 — 2026-10-08 — PRESIGNED_META_KEYS.storage carries `ai_provenance` and `ai_provenance_id`.
 *   v1.8.0 — 2026-10-03 — utype 'font': a theme face's file for the font manager (services/themes/fonts.ts).
 *   v1.7.0 — 2026-09-13 — PRESIGNED_META_KEYS.app carries `cortex_agents`, validated at the mint and
 *     again at the PUT, so an app's crew-defs survive the upload road the docs recommend.
 *   v1.6.0 — 2026-08-11 — PRESIGNED_META_KEYS.app carries `spec_token` / `spec_ack`, so the door
 *     every author is told to use above 1 KB can state which build spec the app was written against.
 *     Without them the presigned publish would report `spec_check: missing` for everybody, which is
 *     a gate that fires loudest exactly where it has nothing to say.
 *   v1.0.0 — 2026-05-02 — Initial implementation
 *   v1.1.0 — 2026-07-05 — Add 'skill' upload type; add a jti nonce (deterministic EdDSA made
 *     same-second identical mints collide with the single-use guard).
 *   v1.3.0 — 2026-07-31 — storage meta carries `tags` and `workspace_refs`, so the presigned path can
 *     express everything the inline /v1/memory/files body can. Without them a presigned upload of a
 *     workspace-shared or tagged file silently landed as an untagged private file.
 *   v1.2.0 — 2026-07-26 — PRESIGNED_META_KEYS + buildUploadMeta(): the options each upload type must
 *     carry are declared once, next to the token, instead of a hand-written meta at every minting
 *     site. Hand-written metas is how aimeat_extension_install's `update` flag was accepted and then
 *     dropped (meta: {}), so a requested upsert failed ALREADY_EXISTS with nothing pointing at the
 *     flag. Covered by test/e2e-presigned-meta.ts.
 *   v1.5.0 — 2026-08-01 — TARGET-058: PRESIGNED_META_KEYS.app carries `ai_provenance` /
 *     `ai_provenance_id`. Phase 4 wired the declaration into the INLINE publish only, so the
 *     presigned door — the one the tooling tells every author to use above 1 KB — accepted a
 *     declaration and dropped it at mint. Exactly the failure this list exists to prevent.
 *   v1.4.0 — 2026-08-01 — TARGET-058 Phase 5: the token carries `actor`, the principal that asked for
 *     the URL, alongside `sub`, the owner bucket it lands in. For an app publish those differ — `sub`
 *     is always the owner — so an agent publishing through the recommended presigned route arrived
 *     with the agent erased, and the node had nothing left to infer provenance from.
 */

import { SignJWT } from 'jose';
import { signFor, verifyFor, TokenPurposeError } from '../../auth/node-signer.js';
import { createHash, randomUUID, randomBytes } from 'node:crypto';
import type { Storage } from '../../storage/interface.js';
import { sessionStorage } from '../../auth/node-auth.js';
import { isGEAI } from '../../utils/gaii.js';
import { currentCredentialIds, type CredentialIds } from '../../utils/request-context.js';
import { oneTimeStore } from '../ephemeral-claims.js';

// ── Key management (initialized from jwt.ts node keys) ──

let _privateKey: CryptoKey | null = null;
let _publicKey: CryptoKey | null = null;

/**
 * Single use is a row, not a Map. The spent set lived in this process until 2026-10-09, so after a
 * restart, or on a second process over the same database, a used token uploaded again for the rest
 * of its sixty minutes (secrets audit 2026-10-09, S-7). A spend is now filed in the revoked-token
 * table (storage.revokeTokenIfAbsent, one conditional insert, so of two requests carrying one token
 * exactly one spends it), kept until the token's own expiry, and swept by that table's cleanup.
 * The prefix keeps an upload spend apart from the other hashes the table holds.
 */
const SPENT_PREFIX = 'upload-token-spent:';

/** The storage half single use needs: the revoked-token table's conditional insert. */
export type UploadSpendStore = Pick<Storage, 'revokeTokenIfAbsent'>;

/**
 * Short handle -> the signed token it stands for, with the same expiry.
 *
 * THE ADDRESS IS NOT THE TOKEN. A presigned URL used to be the JWT itself, so it ran to about a
 * thousand characters whose middle section is base64 of the caller's OWN metadata — the app name,
 * the description, the tags. Every agent that publishes has to reproduce that string exactly into
 * a shell command, and an LLM reproducing base64 of readable English paraphrases it: one publish
 * in this codebase's own history turned "and feature set" into "ja feature set" INSIDE the
 * signature payload and died on TOKEN_INVALID with nothing pointing at the cause.
 *
 * A handle has no words to paraphrase and is short enough that a copy error is visible. The JWT
 * stays the authority; it just stops being the address.
 *
 * In the node's storage (services/ephemeral-claims.ts, kind 'upload-handle') since 2026-11-04, so an
 * address issued by one process is accepted by another, which is where a load balancer sends about
 * half of the PUTs. The row names neither the address nor the token (a hash, and a payload sealed
 * under a key only the address opens), and it goes when the token expires. It still fails closed: an
 * address the node no longer holds answers as an expired one. The single-use record is NOT here; it
 * is a row of its own (SPENT_PREFIX above), because a raw JWT replayed on another process must fail
 * closed too.
 */
const handles = oneTimeStore<{ token: string; exp: number }>('upload-handle');

/** Anything shorter than a JWT and starting `u_` is an address, not a token. */
const HANDLE_RE = /^u_[A-Za-z0-9_-]{10,40}$/;

export function initUploadTokenKeys(privateKey: CryptoKey, publicKey: CryptoKey): void {
    _privateKey = privateKey;
    _publicKey = publicKey;
}

// ── Types ──

export interface UploadTokenPayload {
    sub: string;
    /**
     * WHO IS ACTUALLY UPLOADING, when that is not the same principal as `sub`.
     *
     * `sub` is the OWNER bucket the upload lands in — for an app that is always the owner's GHII, so
     * a presigned publish requested by an agent arrived with the agent erased. That is not a
     * bookkeeping detail: the node's rule is that silence from a NON-HUMAN principal must not read as
     * "a human wrote it" (TARGET-058 MINT-3), and with the agent gone there was nothing left to infer
     * from, so the recommended publish route produced apps with no provenance at all.
     *
     * Set server-side at mint time from resolveIdentity(), NEVER from anything a client sends.
     */
    actor?: string;
    utype: 'app' | 'storage' | 'extension' | 'cortex' | 'skill' | 'font';
    meta: Record<string, unknown>;
    maxBytes: number;
    contentType: string;
}

export interface VerifiedUploadToken {
    sub: string;
    /** The principal that requested the URL — the GAII of an agent, or `sub` when they are the same. */
    actor: string;
    utype: 'app' | 'storage' | 'extension' | 'cortex' | 'skill' | 'font';
    meta: Record<string, unknown>;
    maxBytes: number;
    contentType: string;
    /** When the token was minted: `iat` in seconds, and `iatMs` exact to the millisecond when it carries one. */
    iat?: number;
    iatMs?: number;
    /**
     * True when `actor` named an agent record at the mint. The PUT then refuses the upload once that
     * agent is gone (services/upload/principal.ts). A scoped personal access token's GAII, an app's
     * `app#owner@node` and an ecosystem app name no agent record, so they never carry it.
     */
    actorIsAgent: boolean;
    /**
     * The revocable ids of the credential that asked for the URL (its session, app grant, personal
     * access token). The PUT refuses the upload once one of them is signed out or revoked
     * (services/upload/principal.ts). Absent on a token minted outside an HTTP request, by a credential
     * that names none, or before 2026-12-13; such a token is asked the other questions only and lives
     * an hour at most.
     */
    credential?: CredentialIds;
}

export type UploadTokenErrorCode = 'TOKEN_EXPIRED' | 'TOKEN_USED' | 'TOKEN_INVALID';

export class UploadTokenError extends Error {
    public readonly code: UploadTokenErrorCode;
    constructor(code: UploadTokenErrorCode, message: string) {
        super(message);
        this.name = 'UploadTokenError';
        this.code = code;
    }
}

// ── Presigned option carry-over ──

/**
 * The options each presigned upload type MUST carry into its token `meta`.
 *
 * The trap this closes: a tool accepts an option, destructures it, and then mints the token with a
 * hand-written `meta` that forgets it. The option is silently ignored and the failure surfaces far
 * away — `aimeat_extension_install({ update: true })` returned an upload URL and then failed
 * ALREADY_EXISTS, because `meta: {}` dropped the flag. The same shape of bug is on record for app
 * publishing (cortex_agents). Declaring the carry-over list HERE, next to the token, means a new
 * option is one edit away from being covered, and {@link buildUploadMeta} + its test make a
 * forgotten key a test failure instead of a support ticket.
 */
export const PRESIGNED_META_KEYS = {
    // `ai_provenance` / `ai_provenance_id` are on this list because the presigned door is the
    // RECOMMENDED one for any bundle over 1 KB — which is every real app. While they were missing,
    // the publish tool advertised a declaration parameter, accepted it, minted a token without it
    // and published an app with `aiProvenanceId: null`: the one door an author is told to use was
    // the one door that could not carry the statement, and the observable result was a node on
    // which no app had a provenance record at all. Carried through the SIGNED token, so the
    // declaration that arrives with the bytes is the one the caller made when they asked for the URL.
    // `cortex_agents` joined on 2026-09-13. The comment above this list named it as a bug on record
    // for two months while the key was missing from the list: both presigned doors accepted a
    // crew-def, validated nothing, and published the app without it. The token is a short handle
    // now, so what it carries is no longer bounded by a JWT's size.
    app: ['filename', 'name', 'description', 'category', 'tags', 'icon', 'version',
          'ai_provenance', 'ai_provenance_id', 'spec_token', 'spec_ack', 'roadmap', 'cortex_agents'],
    // `ai_provenance` / `ai_provenance_id` for the same reason as `app` above: the presigned door is
    // the one recommended for anything over 1 KB, so a speech clip or picture uploaded that way must
    // carry its statement too (2026-10-08).
    // `publish_ask`: the requester the publish gate asked about at the mint (services/stored-files/publish.ts),
    // set by the node, never by a client; the upload files the request when the bytes land.
    // `object`: the store reference a direct upload's bytes go to, set by the node at the mint, never by
    // a client; POST /v1/upload/{token}/complete records the file that names it.
    // `page_writer`: who asked for the URL of the welcome page key and whether it may read memory, set
    // by the node at the mint, never by a client (services/stored-files/page-keys.ts).
    // `store_by_operator`: whether the writer who named `store` was an operator at the mint, set by the
    // node, never by a client; the upload asks the store again with that and not with operator rights.
    // `as_owner`: the mint admitted an agent to its owner's namespace on storage:write-as-owner
    // (owner_scope), set by the node, never by a client. The upload asks that word again
    // (services/upload/principal.ts), and a `visibility` left out keeps the level the file has.
    storage: ['key', 'mime_type', 'visibility', 'group_id', 'tags', 'workspace_refs', 'ai_provenance', 'ai_provenance_id', 'publish_ask', 'store', 'store_by_operator', 'object', 'page_writer', 'as_owner'],
    extension: ['update', 'activate'],
    cortex: ['update', 'activate'],
    skill: ['scope', 'visibility', 'organism_id', 'workspace_id'],
    // A theme face's file (the font manager): which family and which of its files the bytes are.
    font: ['family', 'file'],
} as const satisfies Record<UploadTokenPayload['utype'], readonly string[]>;

/**
 * Build a token `meta` for `utype` by picking exactly the declared keys off the tool's own input.
 * Undefined values are dropped so an omitted option stays omitted (the upload handlers treat
 * "absent" as "unchanged"). Use this instead of writing a meta object by hand.
 */
export function buildUploadMeta(
    utype: UploadTokenPayload['utype'],
    input: Record<string, unknown>,
): Record<string, unknown> {
    const out: Record<string, unknown> = {};
    for (const key of PRESIGNED_META_KEYS[utype] as readonly string[]) {
        if (input[key] !== undefined) out[key] = input[key];
    }
    return out;
}

// ── Token generation ──

/**
 * Mint an upload credential and return the SHORT HANDLE that stands for it.
 *
 * Callers paste the return value straight into `${baseUrl}/v1/upload/${token}` as they always
 * have; what changed is that the value is now an address instead of the whole signed payload.
 * See the `handles` map above for why. verifyUploadToken accepts either form, so a JWT already
 * in flight when this shipped still completes.
 */
export async function generateUploadToken(payload: UploadTokenPayload, ttlSeconds: number = 3600): Promise<string> {
    const jwt = await signUploadToken(payload, ttlSeconds);
    const handle = 'u_' + randomBytes(12).toString('base64url');
    const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
    await handles.put(handle, { token: jwt, exp }, exp * 1000);
    return handle;
}

/**
 * Does the principal that asks for the URL name an agent record now? Asked once at the mint, of the
 * node's own storage, so the PUT can tell a deleted agent (refused) from a principal that never had
 * an agent record (a scoped personal access token, an app; services/upload/principal.ts). Only a
 * `name#owner@node` that is not an ecosystem app is looked up. No storage registered (a unit test)
 * answers no, which leaves the PUT with the checks it had before.
 */
async function actorIsAgentRecord(actor: string): Promise<boolean> {
    if (!actor.includes('#') || isGEAI(actor)) return false;
    const storage = sessionStorage();
    if (!storage) return false;
    return !!(await storage.getAgent(actor));
}

/** The signed credential itself. Split out so the handle can wrap it without duplicating the mint. */
async function signUploadToken(payload: UploadTokenPayload, ttlSeconds: number): Promise<string> {
    if (!_privateKey) throw new Error('Upload token keys not initialized');
    const actor = payload.actor ?? payload.sub;
    // The credential that asked for the URL, read here rather than at each of the mints, so no mint
    // can leave it out. The URL is handed to whoever holds that credential, so it ends with it.
    const cred = currentCredentialIds();

    return signFor('upload', new SignJWT({
        typ: 'upload',
        utype: payload.utype,
        ...(payload.actor && payload.actor !== payload.sub ? { actor: payload.actor } : {}),
        meta: payload.meta,
        maxBytes: payload.maxBytes,
        contentType: payload.contentType,
        // The issue time to the millisecond, so an agent registered again in the same second under a
        // released name is still newer than the token (auth/credential-age.ts).
        iat_ms: Date.now(),
        ...(await actorIsAgentRecord(actor) ? { actor_agent: true } : {}),
        ...(cred ? { cred } : {}),
    })
        // EdDSA signing is deterministic: without a nonce, two tokens minted in the same
        // second with identical payloads are the SAME JWT — the second upload then trips
        // the single-use guard (TOKEN_USED). jti makes every mint unique.
        .setJti(randomUUID())
        .setSubject(payload.sub)
        .setIssuedAt()
        .setExpirationTime(`${ttlSeconds}s`), _privateKey);
}

// ── Token verification ──

/**
 * What a spend is filed under: the token's own id (`jti`, on every upload token minted since
 * 2026-07-05), else the part its signature covers. Never the whole string, because an Ed25519
 * signature has several spellings that all verify (auth/jwt.ts tokenIdOf says why).
 */
function spendHashOf(token: string, jti: unknown): string {
    const id = typeof jti === 'string' && jti ? `jti:${jti}` : `signed:${token.slice(0, token.lastIndexOf('.'))}`;
    return createHash('sha256').update(`${SPENT_PREFIX}${id}`).digest('hex');
}

/**
 * Verify an upload token or the handle that stands for it, and SPEND it. The signature, the expiry and
 * the type are checked first, so a token that does not verify spends nothing; then the spend is filed
 * in `store`, and a token already spent there, by this process or any other, is refused TOKEN_USED.
 */
export async function verifyUploadToken(tokenOrHandle: string, store: UploadSpendStore): Promise<VerifiedUploadToken> {
    if (!_publicKey || !_privateKey) throw new Error('Upload token keys not initialized');
    const nodeKeys = { privateKey: _privateKey, publicKey: _publicKey };

    // An address resolves to the credential it stands for; anything else is treated as the
    // credential itself, so a JWT minted before handles existed still completes.
    let token = tokenOrHandle;
    if (HANDLE_RE.test(tokenOrHandle)) {
        const entry = (await handles.get(tokenOrHandle))?.data;
        if (!entry) {
            throw new UploadTokenError('TOKEN_EXPIRED',
                'This upload URL is no longer valid (expired, already used, or the node restarted). Request a fresh one rather than editing this address.');
        }
        token = entry.token;
    }

    let payload;
    try {
        const result = await verifyFor('upload', token, nodeKeys, {});
        payload = result.payload;
    } catch (err) {
        // A token this node signed for another purpose gets the answer a token of another type always got.
        if (err instanceof TokenPurposeError) throw new UploadTokenError('TOKEN_INVALID', 'Token is not an upload token');
        const msg = (err as Error).message;
        if (msg.includes('expired') || msg.includes('exp')) {
            throw new UploadTokenError('TOKEN_EXPIRED', 'Upload token has expired (60 min TTL)');
        }
        // Name the usual cause. A hand-copied URL is how this error is nearly always reached,
        // and "signature verification failed" leaves the caller with nowhere to go.
        throw new UploadTokenError('TOKEN_INVALID',
            `Invalid upload token: ${msg}. If this URL was copied by hand, request a fresh one rather than correcting it.`);
    }

    if (payload.typ !== 'upload') {
        throw new UploadTokenError('TOKEN_INVALID', 'Token is not an upload token');
    }

    // Spend it, durably and once: kept until the token's own expiry, when it could not be used anyway.
    if (!(await store.revokeTokenIfAbsent(spendHashOf(token, payload.jti), payload.exp as number))) {
        throw new UploadTokenError('TOKEN_USED', 'Upload token has already been used (single-use)');
    }

    const credential = credentialOf(payload.cred);
    return {
        sub: payload.sub as string,
        // Falls back to `sub`, so a token minted before this field existed still resolves to a
        // principal rather than to undefined.
        actor: (payload.actor as string | undefined) ?? (payload.sub as string),
        utype: payload.utype as VerifiedUploadToken['utype'],
        meta: payload.meta as Record<string, unknown>,
        maxBytes: payload.maxBytes as number,
        contentType: payload.contentType as string,
        ...(typeof payload.iat === 'number' ? { iat: payload.iat } : {}),
        ...(typeof payload.iat_ms === 'number' ? { iatMs: payload.iat_ms } : {}),
        actorIsAgent: payload.actor_agent === true,
        ...(credential ? { credential } : {}),
    };
}

/** The `cred` claim as CredentialIds: only string ids, and undefined when it names none. */
function credentialOf(claim: unknown): CredentialIds | undefined {
    if (!claim || typeof claim !== 'object') return undefined;
    const c = claim as Record<string, unknown>;
    const out: CredentialIds = {
        ...(typeof c.sessionId === 'string' && c.sessionId ? { sessionId: c.sessionId } : {}),
        ...(typeof c.app_grant === 'string' && c.app_grant ? { app_grant: c.app_grant } : {}),
        ...(typeof c.pat === 'string' && c.pat ? { pat: c.pat } : {}),
        ...(typeof c.mcp_grant === 'string' && c.mcp_grant ? { mcp_grant: c.mcp_grant } : {}),
    };
    return Object.keys(out).length ? out : undefined;
}
