/**
 * @file src/routes/upload-storage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The storage half of PUT /v1/upload/:token (a presigned storage upload), and the one
 *   reading of the `ai_provenance` block a presigned token carries. Moved out of routes/upload.ts by
 *   pure extraction when that file reached the 800-line ceiling; upload.ts still dispatches here.
 * @structure declaredFromMeta() · completeDirectStorageUpload() · handleStorageUpload()
 * @usage
 *   import { handleStorageUpload, declaredFromMeta } from './upload-storage.js';
 *   await handleStorageUpload(res, config, storage, accounts, verified.sub, verified.actor, verified.meta, data);
 * @version-history
 *   v1.12.0 — 2027-01-02 — A storage upload answers `written_by_app`, as the inline POST does.
 *   v1.11.0 — 2027-01-02 — Every answer is the response envelope, with the earlier fields beside it
 *     (upload/answer.ts; Core 2027-01, HTTP-01).
 *   v1.10.0 — 2026-12-30 — The label's audience cap is asked again when the bytes arrive, for a person's
 *     upload too (409 LABEL_CAPS_AUDIENCE, nothing stored). It was asked at the mint only.
 *   v1.9.0 — 2026-12-30 — A direct upload's complete asks whether the principal may still store after it
 *     asked the store about the object, and the row is written only while the accounts stand (410
 *     ACCOUNT_GONE). Every refusal of the principal removes the object.
 *   v1.8.0 — 2026-12-30 — An upload under the owner's name (`as_owner`) hands the write its agent, and a level
 *     the mint did not name stays open, so a replaced file keeps the one it has.
 *   v1.7.0 — 2026-12-22 — A refusal for full storage carries its figures (`details.quota`), as the envelope does.
 *   v1.6.1 — 2026-12-13 — The write asks the token's store with the rights its writer had at the mint
 *     (`store_by_operator`), not as an operator, so a store the operator closed to people after the mint
 *     refuses a person's presigned or direct upload; a token without the key is asked as before
 *     (review in portions, unit M2, M2-10).
 *   v1.6.0 — 2026-11-26 — The storage answer carries `federate` and `created_at`, as POST /v1/storage does:
 *     AIMEAT.storage.upload() now sends a File through this route and returns the inline answer's shape.
 *   v1.5.0 — 2026-11-01 — The write takes the welcome page's writer from the signed token (`page_writer`)
 *     when no live caller is asked (services/storage-page-keys.ts; secaudit2026oct31w2 round 11).
 *   v1.4.0 — 2026-10-31 — completeDirectStorageUpload (POST /v1/upload/{token}/complete): the file a client
 *     PUT straight in the object store is recorded from the size the store reports; a refused one's
 *     object is removed (wish-suuret-tiedostot-virtaavat-aimeat-io-n-l-pi-ilman-koko-tiedo).
 *   v1.3.0 — 2026-10-30 — The token's `store`, the store the writer named at the mint, goes to the write
 *     (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.2.0 — 2026-10-20 — An agent the mint allowed to publish (no `publish_ask` in the token) is asked
 *     the publish gate again from its current record (uploadPublishGate), so a raise to public by an
 *     agent that lost publish:public after the mint is stored at its kept level with a request
 *     (secaudit 2026-10, PUT-v1-upload:no-live-principal-recheck).
 *   v1.1.0 — 2026-10-18 — A token carrying `publish_ask` (the mint asked the publish gate) hands that
 *     requester to the write: a file that lands as a raise to public is stored at the level it had and
 *     the answer is 202 with `publish_request` (plan doc-mvcn6c7e4e5q, V4).
 *   v1.0.0 — 2026-10-08 — Extracted from routes/upload.ts (max-file-lines). The storage upload takes
 *     the token's actor and its ai_provenance / ai_provenance_id, and answers with the file's
 *     `ai_provenance` block (AI provenance for stored files).
 */
import type { Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage, StorageFileRecord } from '../storage/interface.js';
import { writeStorageFile } from '../services/stored-files/write.js';
import { requesterFromMeta } from '../services/stored-files/publish.js';
import { pageWriterFromMeta } from '../services/stored-files/page-keys.js';
import { uploadPublishGate } from '../services/publish-requests/upload-gate.js';
import { parseDeclaredProvenanceInput } from '../services/ai/provenance-input.js';
import type { DeclaredProvenance } from '../services/ai-provenance/provenance.js';
import { logger } from '../utils/logger.js';
import { emitResourceUpdated, emitResourceListChanged } from '../services/resource-events.js';
import { pubEmbedUrl, pubEmbedMarkdown } from '../services/record/doc-images.js';
import { versionedAddress } from '../utils/http-range.js';
import { uploadProvenanceBlock } from './storage-provenance-input.js';
import { uploadDone, uploadRefused } from './upload/answer.js';
import { choiceIdOf } from '../services/file-store/file-store-resolver.js';
import { parseBlobRef } from '../storage/blob/blob-types.js';
import { directDownloadUrl, directObjectRemover, storedObjectFacts } from '../storage/blob/file-store-wrap.js';
import { DIRECT_DOWNLOAD_TTL_SECONDS } from '../utils/http-range.js';
import { verifyUploadToken, UploadTokenError } from '../services/upload/token.js';
import { uploadPrincipalRefusal } from '../services/upload/principal.js';
import { fileAccountsNow } from '../services/stored-files/accounts.js';
import { AccountGoneError, type AccountsNow } from '../services/account/late-write.js';

/** The signed address a download door redirects a large stored file to (serveStoredFile), named with
 *  the last part of its key. */
export function directReadUrl(storage: Storage, ownerGaii: string, key: string): Promise<string | null> {
    return directDownloadUrl(storage, ownerGaii, key, { expiresInSec: DIRECT_DOWNLOAD_TTL_SECONDS, filename: key.split('/').pop() });
}

/**
 * POST /v1/upload/{token}/complete: the second half of a direct upload. The client has PUT the bytes
 * to the store address the mint answered; the token (the same capability as the PUT door's, single
 * use) names the object the node chose. The object's size comes from the store, and the shared write
 * then decides with it as with any upload. The token is spent only once the object is there, so a
 * complete called too early can be called again.
 */
export async function completeDirectStorageUpload(res: Response, config: AimeatConfig, storage: Storage, token: string): Promise<void> {
    const refuseToken = (err: unknown) => {
        const code = err instanceof UploadTokenError ? err.code : 'TOKEN_INVALID';
        const status = code === 'TOKEN_EXPIRED' ? 410 : code === 'TOKEN_USED' ? 409 : 401;
        uploadRefused(res, config.nodeId, status, code, err instanceof Error ? err.message : 'Invalid upload token');
    };
    // Read without spending: the spend waits for the object.
    let peek;
    try { peek = await verifyUploadToken(token, { revokeTokenIfAbsent: async () => true }); } catch (err) { refuseToken(err); return; }
    const blobRef = peek.meta.object;
    if (peek.utype !== 'storage' || typeof blobRef !== 'string') {
        uploadRefused(res, config.nodeId, 400, 'NOT_DIRECT', 'This upload URL is not a direct one. PUT the file to it instead.');
        return;
    }
    // Read before the checks: the row is written only while these accounts stand.
    const accounts = await fileAccountsNow(storage, peek.sub, peek.actor);
    const discard = await directObjectRemover(storage, blobRef);
    /** Whether the principal is refused now, as the PUT asks it; the answer is sent and the object removed. */
    const principalRefused = async (): Promise<boolean> => {
        const refused = await uploadPrincipalRefusal(storage, peek);
        if (!refused) return false;
        await discard('the one it was made for may not store it');
        uploadRefused(res, config.nodeId, 401, 'TOKEN_INVALID', refused);
        return true;
    };
    if (await principalRefused()) return;
    const facts = await storedObjectFacts(storage, blobRef);
    if (!facts) {
        uploadRefused(res, config.nodeId, 409, 'OBJECT_NOT_UPLOADED', 'The file is not in the store yet. PUT it to the upload_url with the upload_headers, then complete again.');
        return;
    }
    if (facts.size === 0 || facts.size > peek.maxBytes) {
        await discard('a direct upload outside the size limits');
        if (facts.size === 0) uploadRefused(res, config.nodeId, 400, 'EMPTY_BODY', 'The uploaded file is empty.');
        else uploadRefused(res, config.nodeId, 413, 'FILE_TOO_LARGE', `Upload exceeds limit of ${peek.maxBytes} bytes`);
        return;
    }
    let verified;
    try { verified = await verifyUploadToken(token, storage); } catch (err) { refuseToken(err); return; }
    // Asked again: the store was asked about the object in between, over the network.
    if (await principalRefused()) return;
    try {
        await handleStorageUpload(res, config, storage, accounts, verified.sub, verified.actor, verified.meta, undefined, verified.actorIsAgent, { blobRef, size: facts.size, discard });
    } catch (err) {
        await discard('the direct upload could not be recorded');
        if (err instanceof AccountGoneError) { uploadRefused(res, config.nodeId, err.status, err.code, err.message); return; }
        logger.error('Direct upload complete failed', { error: (err as Error).message });
        const reason = (err as Error).message.slice(0, 300);
        uploadRefused(res, config.nodeId, 500, 'PROCESSING_FAILED', 'Upload processing failed', { details: { reason }, flat: { reason } });
    }
}

/**
 * The `ai_provenance` block a presigned token carries, mapped to the mint path's input — or
 * undefined when there is none, or when what is there no longer validates.
 *
 * Shared by every utype that grows a declaration, which is why it sits here rather than inside
 * handleAppUpload: the app door is simply the first one to need it, and the next one must not
 * hand-roll a second reading of the same key.
 */
export function declaredFromMeta(meta: Record<string, unknown>): DeclaredProvenance | undefined {
    const parsed = parseDeclaredProvenanceInput(meta.ai_provenance);
    if (!parsed.ok) {
        logger.warn('Upload token carried an ai_provenance block that no longer validates — publishing without it', {
            violations: parsed.violations.map((v) => `${v.path}: ${v.message}`).join('; '),
        });
        return undefined;
    }
    return parsed.declared;
}

// ── Handler: Storage ──

export async function handleStorageUpload(
    res: Response, config: AimeatConfig, storage: Storage, accounts: AccountsNow,
    sub: string, actor: string, meta: Record<string, unknown>, data: Buffer | undefined, actorIsAgent = false,
    object?: { blobRef: string; size: number; discard: (why: string) => Promise<void> },
): Promise<void> {
    // tags + workspace_refs ride in the token meta (PRESIGNED_META_KEYS.storage). Dropping them here
    // is how a presigned upload of a workspace-shared file would land as an untagged private one —
    // the file exists, nobody it was meant for can see it, and nothing says why.
    const tags = Array.isArray(meta.tags)
        ? (meta.tags as unknown[]).filter((t): t is string => typeof t === 'string')
        : undefined;
    // The requester the mint asked the publish gate about, from the SIGNED token (never the client).
    const requester = requesterFromMeta(meta.publish_ask);
    // An agent the mint did not ask about (it held publish:public then) is asked again here, with the
    // grant its record holds NOW: a permission the owner withdrew inside the token's hour applies to
    // this upload, as it does to the same agent's inline write (services/publish-requests/upload-gate.ts).
    const liveGate = !requester && actorIsAgent ? await uploadPublishGate(storage, config.nodeId, actor) : undefined;

    // The key fence, the two size ceilings, the account-wide quota, the record shape
    // and the change events are services/stored-files/write.ts, shared with POST /v1/storage
    // and aimeat_storage_upload. This door's own business is reading the token meta and rendering
    // the answer. `sub` is the token subject, set server-side at mint from resolveIdentity(), so the
    // owner the file lands under is never anything a client sent.
    const written = await writeStorageFile(
        { storage, config, emitResourceUpdated, emitResourceListChanged },
        sub,
        {
            key: meta.key as string,
            ...(object ? { object: { blobRef: object.blobRef, size: object.size } } : { data }),
            accounts,
            mimeType: (meta.mime_type as string) ?? 'application/octet-stream',
            // Under the owner's name (`as_owner`) the write decides a level the mint did not name, from the
            // file as it is now, and tells the owner of a file the agent replaced unread.
            visibility: (meta.visibility as StorageFileRecord['visibility'] | undefined) ?? (meta.as_owner === true ? undefined : 'private'),
            ...(meta.as_owner === true ? { asOwnerBy: actor } : {}),
            groupId: typeof meta.group_id === 'string' ? meta.group_id : undefined,
            workspaceRef: typeof meta.workspace_refs === 'string' ? meta.workspace_refs : undefined,
            tags,
            // The statement the caller made when it asked for the URL, from the SIGNED token, and the
            // writer the token names (set at mint from resolveIdentity, never from the client). The
            // write checks the attached record's hash against these bytes.
            provenance: {
                actor, pipeline: 'rest.upload.storage',
                ...(typeof meta.ai_provenance_id === 'string' ? { declaredId: meta.ai_provenance_id } : {}),
                ...(meta.ai_provenance !== undefined ? { declared: declaredFromMeta(meta) } : {}),
            },
            ...(requester ? { publishGate: { requester } } : liveGate ? { publishGate: liveGate } : {}),
            // The mint asked the label's cap; the label may have been set or raised since.
            presigned: true,
            // The store the mint checked with the writer's rights, from the SIGNED token, asked again with
            // the rights the writer had at the mint (`store_by_operator`), so a store the operator closed
            // to people since then refuses a person's file, as the chunked complete does. A token minted
            // before the mint wrote that key carries none and is asked as before, for the rest of its
            // hour (review in portions, unit M2, M2-10).
            ...(typeof meta.store === 'string' && meta.store ? { store: { id: meta.store, operator: meta.store_by_operator !== false } } : {}),
            // The welcome page's writer as the mint knew it, from the SIGNED token, when no live caller
            // is asked here (services/stored-files/page-keys.ts).
            ...(!liveGate && pageWriterFromMeta(meta.page_writer) ? { pageWriter: pageWriterFromMeta(meta.page_writer) } : {}),
        },
    );
    if (!written.ok) {
        // A refused direct upload leaves no object behind: it will never become a file.
        await object?.discard(`the write refused it (${written.code})`);
        uploadRefused(res, config.nodeId, written.status, written.code, written.message);
        return;
    }
    const { file } = written;

    // 202 when the file was stored at the level it had and making it public waits for the owner.
    uploadDone(res, config.nodeId, written.publishRequest ? 202 : 200, {
        type: 'storage',
        ...(written.publishRequest ? { publish_request: written.publishRequest } : {}),
        ...(written.warnings?.length ? { warnings: written.warnings } : {}),
        // The record the file carries: attached, declared or stamped by the write above.
        ...await uploadProvenanceBlock(storage, config, file.aiProvenanceId),
        key: file.key,
        // Where the bytes went: `database`, `node:<name>` or `own:<name>`.
        store: choiceIdOf(parseBlobRef(file.blobRef)?.storeId),
        owner_gaii: file.ownerGaii,
        size: file.size,
        mime_type: file.mimeType,
        visibility: file.visibility,
        // As POST /v1/storage answers them, so AIMEAT.storage.upload() returns one shape whichever way
        // the bytes went.
        federate: file.federate ?? false,
        created_at: file.createdAt,
        written_by_app: file.writtenByApp ?? null,
        // Ready-to-embed, owner-addressed URL. Embedding this in a workspace document scopes the file to
        // that workspace's members on save (never the public internet) — use it, not /v1/storage/<key>.
        embed_url: pubEmbedUrl(file.ownerGaii, file.key),
        embed_markdown: pubEmbedMarkdown(file.ownerGaii, file.key),
        // The same address with ?v=<this write>, as POST /v1/storage answers: a re-upload under this
        // key is a new URL to every cache, and GET /v1/pub ignores the query.
        versioned_url: versionedAddress(pubEmbedUrl(file.ownerGaii, file.key), file),
    });
}
