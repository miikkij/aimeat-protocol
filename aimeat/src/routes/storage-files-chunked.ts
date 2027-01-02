/**
 * @file storage-files-chunked.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The chunked upload doors, for a file too large to arrive in one request: init a
 *   session, PUT its chunks, complete it into a stored file, or abort it. Split out of
 *   routes/storage-files.ts by pure extraction when that file passed 800 lines; the routes, their
 *   order and their behaviour are unchanged.
 *
 *   ORDER MATTERS, and it is the reason this router is mounted where it is rather than appended:
 *   `/v1/storage/upload/...` would otherwise be swallowed by the `{*key}` wildcard routes that
 *   follow it, and the upload would look like a read of a key called "upload".
 * @structure
 *   - storageChunkedUploadRouter(config, storage) — POST init, PUT :id/:chunk, POST :id/complete,
 *     DELETE :id
 * @usage
 *   import { storageChunkedUploadRouter } from './storage-files-chunked.js';
 *   router.use(storageChunkedUploadRouter(config, storage));   // before the wildcard routes
 * @version-history
 *   2027-01-02 -- Complete answers `written_by_app`, as the other uploads do.
 *   2026-12-30 -- Complete stores the file only while the accounts it is for stand (410 ACCOUNT_GONE).
 *   2026-12-26 -- A session of another account answers 404 as a session that does not exist (uploadOf).
 *   2026-12-13 -- Init asks the label's audience cap (409 LABEL_CAPS_AUDIENCE) and the publish gate's
 *     refusal (403 PUBLISH_NOT_ALLOWED) before any chunk, as the presigned mint does before a URL, so a
 *     session complete would refuse no longer takes every chunk first (review in portions, unit M2, M2-12).
 *   2026-12-13 -- Init records whether the store's chooser was an operator, and complete asks the
 *     choice again with that and not with operator rights, so a store closed to people after init
 *     refuses a person's file (review in portions, unit M2).
 *   2026-12-13 -- A chunk PUT counts the bytes the session's other open PUTs are still reading, and asks
 *     the ceiling again on the session as it is before it stores, so parallel chunks no longer each pass
 *     against the same stored total. A session has at most 10 000 chunks (init's total_chunks and every
 *     index), an empty chunk is refused (400 EMPTY_CHUNK), and complete finds the highest index without
 *     spreading every key into Math.max (review in portions, unit M2).
 *   2026-11-05 -- Init refuses a group_id naming no group too, before any chunk.
 *   2026-11-04 -- Init refuses visibility 'group' with no group_id before any chunk (storage-file-write.ts
 *     groupBindingRefusal); complete asks again at the shared write.
 *   2026-11-01 -- Init refuses a company's page key to a caller the company page route would refuse,
 *     before any chunk, and complete asks again at the shared write (services/storage-page-keys.ts;
 *     secaudit2026oct31w2 round 11).
 *   2026-10-30 -- Init takes `store`, the store the bytes are kept in, checked with the caller's rights
 *     before any chunk; complete writes there (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   2026-10-18 -- Init without a visibility stores visibility.file_default with the session; `visibility:
 *     'default'` is mapped before the body schema to visibility.app_upload_default for an app grant and
 *     to the file default for anyone else (plan doc-mvcn6c7e4e5q, V5.2).
 *   2026-10-18 -- Complete asks the publish gate through the shared write (services/storage-file-publish.ts;
 *     plan doc-mvcn6c7e4e5q, V4): a file the session asked as public, completed by a caller the node
 *     asks the owner about, lands at the level it had (a new one: private) and the answer is 202 with
 *     `publish_request`.
 *   2026-10-17 -- Init takes visibility 'members' and 'organism:<id>' and refuses one naming an organism
 *     the uploader's account is not an active member of, before any chunk (plan doc-mvcn6c7e4e5q, V3.3).
 *   2026-10-16 -- Bounds and completeness (QA audit F05b-02). The bytes a session may hold are the
 *     smaller of the chunked ceiling and the per-file ceiling complete enforces, checked at init and on
 *     every chunk; a principal holds at most MAX_OPEN_UPLOADS sessions; a chunk index past total_chunks
 *     and a chunk larger than chunk_size are refused; complete refuses a session whose chunks are not
 *     exactly 0..n-1; and a complete the shared write refuses ends the session, so its bytes are freed.
 *   v1.4.1 -- 2026-10-11 -- The `files` change of an upload goes to the uploader's streams unless
 *     the file is one other people read (event-bus.ts emitRecordChange). All four were global.
 *   v1.4.0 -- 2026-10-08 -- Complete takes ai_provenance / ai_provenance_id and answers with the
 *     file's `ai_provenance` block; the shared write decides the record with the completing writer.
 *   v1.3.0 -- 2026-09-29 -- A chunked upload lands bound like POST /v1/storage: init takes 'workspace'
 *     visibility and group_id / workspace_ref / workspace_refs (refusing a workspace file that names
 *     no workspace before any chunk), and complete writes through writeStorageFile. Complete used to
 *     create the file itself and dropped the binding, so a chunked 'group' file was bound to nothing.
 *   v1.2.0 -- 2026-09-24 -- Init refuses an app's icon and screenshot keys with 403, through the same
 *     appOwnedKeyRefusal() as POST /v1/storage (A7-2).
 *   v1.1.0 -- 2026-09-13 -- The complete answer carries owner_gaii and versioned_url, like every
 *     other storage upload answer (AIMEAT.storage.uploadChunked had neither).
 *   v1.0.0 -- 2026-09-08 -- Extracted from routes/storage-files.ts, unchanged.
 */
import { Router, type Request, type RequestHandler, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireExternalPrincipal, requireScope } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { emitRecordChange } from '../services/event-bus.js';
import { isSameOwner, resolveIdentity } from '../utils/gaii.js';
import { appOwnedKeyRefusal, writeStorageFile } from '../services/stored-files/write.js';
import { fileAccountsNow } from '../services/stored-files/accounts.js';
import { groupBindingRefusal } from '../services/stored-files/level-check.js';
import { pageKeyWriteRefusal, pageWriterOf } from '../services/stored-files/page-keys.js';
import { organismVisibilityRefusal } from '../services/place/visibility.js';
import { normalizeWorkspaceRefs } from '../utils/workspace-ref.js';
import { emitResourceUpdated, emitResourceListChanged } from '../services/resource-events.js';
import { ChunkedUploadInitSchema, validateBody } from '../models/schemas.js';
import { randomBytes } from 'node:crypto';
import { versionedAddress } from '../utils/http-range.js';
import { pubEmbedUrl } from '../services/record/doc-images.js';
import { storageProvenanceFromBody, uploadProvenanceBlock } from './storage-provenance-input.js';
import { callerOf } from '../middleware/caller.js';
import { uploadVisibilityOf, isAppGrantRoles, NODE_DEFAULT_LEVEL } from '../services/content-defaults.js';
import { resolveChoice } from '../services/file-store/file-store-resolver.js';
import { closedFileLevel, fileCapRefusal, mintPublishCarry } from '../services/stored-files/publish.js';

/** Anonymous agents (shared#anonymous@...) may only use keys prefixed with "anonymous/" */
function isAnonymousGaii(gaii: string): boolean {
    return gaii.includes('#anonymous@');
}

export function storageChunkedUploadRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);

    // The session a request names, or null with the refusal sent. A session of another account answers as
    // a session that does not exist; another identity of the same account is told that it is not its own.
    const uploadOf = async (req: Request, res: Response, uploadId: string) => {
        const upload = await storage.getChunkedUpload(uploadId);
        const caller = resolve(req);
        if (upload && upload.ownerGaii === caller) return upload;
        if (upload && isSameOwner(upload.ownerGaii, caller)) {
            res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Not your upload'));
        } else {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Upload not found or expired'));
        }
        return null;
    };

    // Max chunked file size (configurable, default 5 GB)
    const MAX_CHUNKED_FILE_SIZE = config.storageMaxChunkedFileSizeGb * 1024 * 1024 * 1024;
    // WHAT ONE SESSION MAY HOLD: the smaller of that and the per-file ceiling, because complete hands
    // the bytes to the shared write, which refuses a file over the per-file ceiling (default 10 MB).
    // Checking only the 5 GB figure let a session buffer gigabytes in the node process that complete
    // would then refuse, and the refused bytes stayed (QA audit F05b-02).
    const MAX_SESSION_BYTES = Math.min(MAX_CHUNKED_FILE_SIZE, config.storageMaxFileSizeMb * 1024 * 1024);
    // How many sessions one principal may have open at once. The bytes live in the node process, so the
    // count is what bounds one account's share of it.
    const MAX_OPEN_UPLOADS = 4;
    // How many chunks one session may have: the part count S3 multipart uploads allow. Without it an
    // upload that declared no total_chunks took any index, and each index is an entry the session keeps.
    const MAX_CHUNKS = 10_000;
    // Bytes of each session that open chunk PUTs have read and not yet stored. A PUT compares the
    // stored chunks AND these with the session ceiling, so chunks sent in parallel cannot each pass
    // against the same stored total (review in portions, unit M2).
    const reading = new Map<string, number>();
    const readingAdd = (uploadId: string, n: number) => {
        const left = (reading.get(uploadId) ?? 0) + n;
        if (left > 0) reading.set(uploadId, left); else reading.delete(uploadId);
    };
    const sessionCeilingText = () => MAX_SESSION_BYTES === MAX_CHUNKED_FILE_SIZE
      ? `${config.storageMaxChunkedFileSizeGb} GB` : `${config.storageMaxFileSizeMb} MB`;
    // `visibility: 'default'` (the SDK's word for the node's starting level, plan V5.2) becomes the
    // level it names BEFORE the body schema, which takes stored visibilities only.
    const nodeDefaultLevel: RequestHandler = (req, _res, next) => {
        const body = req.body as { visibility?: unknown } | undefined;
        if (body && body.visibility === NODE_DEFAULT_LEVEL) body.visibility = uploadVisibilityOf(config, NODE_DEFAULT_LEVEL, isAppGrantRoles(req.auth?.roles));
        next();
    };

    // -----------------------------------------------
    // Chunked Upload — Large file support
    // Must be registered BEFORE wildcard {*key} routes to prevent
    // /v1/storage/upload/... from matching the wildcard pattern.
    // -----------------------------------------------

    // POST /v1/storage/upload/init — initiate chunked upload
    router.post('/v1/storage/upload/init', requireAuth(), requireExternalPrincipal(), requireScope('storage:write'), nodeDefaultLevel, validateBody(ChunkedUploadInitSchema, config.nodeId), async (req, res) => {
        const gaii = resolve(req);
        const { key, mime_type, visibility, chunk_size, total_chunks, group_id, workspace_ref, workspace_refs, store } = req.body ?? {};
        const workspaceRef = visibility === 'workspace' ? normalizeWorkspaceRefs(workspace_refs, workspace_ref) : undefined;
        // No visibility named: the file default (plan V5.2; 'default' was mapped before validation),
        // stored with the session; the publish gate asks about it at complete, as about a named one.
        const level = uploadVisibilityOf(config, visibility, isAppGrantRoles(req.auth!.roles));
        // Refused here, before any chunk, with the answer POST /v1/storage gives at its shared write.
        if (visibility === 'workspace' && !workspaceRef) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                'visibility "workspace" requires workspace_refs (or workspace_ref) as one or more "<organismId>/<workspaceId>"'));
            return;
        }
        const unbound = await groupBindingRefusal(storage, level, group_id, gaii, key);
        if (unbound) {
            res.status(unbound.status).json(error(config.nodeId, unbound.code, unbound.message));
            return;
        }

        // Anonymous namespace enforcement
        if (isAnonymousGaii(gaii) && !key.startsWith('anonymous/')) {
            res.status(403).json(error(config.nodeId, 'FORBIDDEN', 'Anonymous agents can only upload to keys prefixed with "anonymous/"'));
            return;
        }
        // The caller the publish gate asks, here about the session and at complete about the file.
        const publishGate = { caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}) };
        // An app's icon and screenshot keys belong to the app's own doors (A7-2). Refused here, at
        // the start of the session, rather than at complete, when the chunks are already in.
        const owned = appOwnedKeyRefusal(String(key))
            // A key a page origin serves asks what that page's own route asks; complete asks again at the shared write.
            ?? await pageKeyWriteRefusal({ storage, config }, gaii, String(key), pageWriterOf({ storage, config }, publishGate));
        if (owned) {
            res.status(owned.status).json(error(config.nodeId, owned.code, owned.message));
            return;
        }
        // 'organism:<id>' names an organism the uploader's account is a member of; refused before any
        // chunk, and the shared write asks again at complete.
        const audience = await organismVisibilityRefusal(storage, visibility, { identity: gaii });
        if (audience) {
            res.status(audience.status).json(error(config.nodeId, audience.code, audience.message));
            return;
        }
        // The label's audience cap and the publish gate's refusal, asked before any chunk as the
        // presigned mint asks them before a URL, with the status and code complete gives; on a closed
        // node a public file is asked at 'members', the level it lands at. The session keeps the level
        // asked for, and complete asks both again at the shared write (review in portions, unit M2, M2-12).
        const closed = await closedFileLevel({ storage, config }, gaii, String(key), level);
        const capped = await fileCapRefusal({ storage, config }, gaii, String(key), closed.visibility, workspaceRef || undefined, publishGate);
        if (capped) {
            res.status(capped.status).json(error(config.nodeId, capped.code, capped.message));
            return;
        }
        const carry = await mintPublishCarry({ storage, config }, gaii, String(key), closed.visibility, publishGate);
        if (!carry.ok) {
            res.status(carry.status).json(error(config.nodeId, carry.code, carry.message));
            return;
        }
        // The store named for the bytes, checked with the caller's rights before any chunk; the
        // shared write asks for the store's state again at complete.
        const storeByOperator = typeof store === 'string' && await callerOf(req, config.nodeId, storage).operator();
        if (typeof store === 'string') {
            const chosen = await resolveChoice({ storage, config }, gaii, store, { operator: storeByOperator });
            if (!chosen.ok) {
                res.status(chosen.status).json(error(config.nodeId, chosen.code, chosen.message));
                return;
            }
        }

        const uploadId = `upload-${randomBytes(12).toString('hex')}`;
        const now = new Date();
        const expiresAt = new Date(now.getTime() + 6 * 3600_000).toISOString(); // 6 hours

        // M-4: Reject if the declared total is more than one file may be, here before any chunk.
        // The last chunk may be short, so the smallest file this declaration allows is what is compared.
        const chunkSz = chunk_size ?? 10 * 1024 * 1024;
        if (total_chunks && total_chunks > MAX_CHUNKS) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                `An upload has at most ${MAX_CHUNKS} chunks. Use a larger chunk_size.`, undefined, { total_chunks, max_chunks: MAX_CHUNKS }));
            return;
        }
        if (total_chunks && chunkSz * (total_chunks - 1) + 1 > MAX_SESSION_BYTES) {
            res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED',
                `The file you declared (${total_chunks} chunks of ${chunkSz} bytes) is larger than one file on this node may be (${sessionCeilingText()}). Upload a smaller file.`,
                undefined, { declared_bytes: chunkSz * total_chunks, max_bytes: MAX_SESSION_BYTES }));
            return;
        }
        const held = await storage.chunkedUploadsHeldBy(gaii);
        if (held.sessions >= MAX_OPEN_UPLOADS) {
            res.status(429).json(error(config.nodeId, 'TOO_MANY_UPLOADS',
                `You already have ${held.sessions} uploads open. Complete or abort one of them before you start another.`,
                undefined, { open_uploads: held.sessions, max_open_uploads: MAX_OPEN_UPLOADS, abort: 'DELETE /v1/storage/upload/{upload_id}' }));
            return;
        }

        await storage.createChunkedUpload({
            uploadId,
            ownerGaii: gaii,
            key,
            mimeType: mime_type ?? 'application/octet-stream',
            visibility: level,
            groupId: visibility === 'group' ? group_id : undefined,
            workspaceRef,
            ...(typeof store === 'string' ? { storeChoice: store, storeByOperator } : {}),
            chunkSize: chunk_size ?? 10 * 1024 * 1024, // 10MB default
            totalChunks: total_chunks,
            receivedChunks: new Map(),
            createdAt: now.toISOString(),
            expiresAt,
        });

        res.status(201).json(success(config.nodeId, {
            upload_id: uploadId,
            key,
            chunk_size: chunk_size ?? 10 * 1024 * 1024,
            expires_at: expiresAt,
        }, [
            { description: 'Upload chunk', method: 'PUT', url: `/v1/storage/upload/${uploadId}/0` },
            { description: 'Complete upload', method: 'POST', url: `/v1/storage/upload/${uploadId}/complete` },
        ]));
        emitRecordChange('files', gaii, level);
    });

    // PUT /v1/storage/upload/:id/:chunk — upload a single chunk
    // The one chunk door the widening missed: init and complete beside it already take any scoped
    // principal, so an app could open an upload and finish it but never send the bytes.
    router.put('/v1/storage/upload/:id/:chunk', requireAuth(), requireExternalPrincipal(), requireScope('storage:write'), async (req, res) => {
        const uploadId = req.params.id as string;
        const chunkIndex = parseInt(req.params.chunk as string, 10);
        if (isNaN(chunkIndex) || chunkIndex < 0) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'chunk index must be a non-negative integer'));
            return;
        }
        if (chunkIndex >= MAX_CHUNKS) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                `An upload has at most ${MAX_CHUNKS} chunks, numbered 0 to ${MAX_CHUNKS - 1}. Start the upload again with a larger chunk_size.`,
                undefined, { chunk_index: chunkIndex, max_chunks: MAX_CHUNKS }));
            return;
        }

        const upload = await uploadOf(req, res, uploadId);
        if (!upload) return;

        if (upload.totalChunks !== undefined && chunkIndex >= upload.totalChunks) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                `This upload has ${upload.totalChunks} chunks, numbered 0 to ${upload.totalChunks - 1}, so there is no chunk ${chunkIndex}.`,
                undefined, { chunk_index: chunkIndex, total_chunks: upload.totalChunks }));
            return;
        }

        // Read the body with a running ceiling: past what one chunk may be, or past what the session may
        // hold with the chunks already in, the bytes read so far are dropped and the rest is read and
        // discarded. Leaving the loop early would destroy the request, and the refusal with it.
        const chunkLimit = upload.chunkSize;
        const storedBytes = (chunks: Map<number, Buffer>) => {
            let n = 0;
            for (const [i, buf] of chunks) if (i !== chunkIndex) n += buf.length;
            return n;
        };
        const already = storedBytes(upload.receivedChunks);
        const sessionRefusal = { status: 413, code: 'QUOTA_EXCEEDED', message: `This upload is now larger than one file on this node may be (${sessionCeilingText()}). Abort it and upload a smaller file.`, details: { max_bytes: MAX_SESSION_BYTES } };
        const chunks: Buffer[] = [];
        let size = 0;
        // This request's bytes in `reading`: added as they arrive, taken out when the chunk is stored
        // or refused, so the other open PUTs of the session count them.
        let counted = 0;
        let refused: { code: string; status: number; message: string; details: Record<string, unknown> } | null = null;
        try {
            for await (const chunk of req) {
                if (refused) continue;
                const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Buffer;
                size += b.length;
                readingAdd(uploadId, b.length);
                counted += b.length;
                if (size > chunkLimit) {
                    refused = { status: 413, code: 'CHUNK_TOO_LARGE', message: `A chunk of this upload may be at most ${chunkLimit} bytes, the chunk_size it was started with. Send smaller chunks.`, details: { chunk_size: chunkLimit } };
                } else if (already + (reading.get(uploadId) ?? 0) > MAX_SESSION_BYTES) {
                    refused = sessionRefusal;
                }
                if (refused) { chunks.length = 0; readingAdd(uploadId, -counted); counted = 0; continue; }
                chunks.push(b);
            }
            if (!refused && size === 0) {
                refused = { status: 400, code: 'EMPTY_CHUNK', message: 'A chunk holds at least one byte.', details: { chunk_index: chunkIndex } };
            }
            if (!refused) {
                // Asked again on the session as it is now: chunks stored since this PUT began count,
                // and the bytes other open PUTs are still reading count with this one's.
                const now = await storage.getChunkedUpload(uploadId);
                if (now && storedBytes(now.receivedChunks) + (reading.get(uploadId) ?? 0) > MAX_SESSION_BYTES) refused = sessionRefusal;
            }
            if (refused) {
                res.status(refused.status).json(error(config.nodeId, refused.code, refused.message, undefined, refused.details));
                return;
            }
            const data = Buffer.concat(chunks);

            const added = await storage.addChunk(uploadId, chunkIndex, data);
            if (!added) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Upload not found or expired'));
                return;
            }
        } finally {
            readingAdd(uploadId, -counted);
        }

        res.json(success(config.nodeId, {
            upload_id: uploadId,
            chunk_index: chunkIndex,
            chunk_size: size,
            received: true,
        }));
        emitRecordChange('files', upload.ownerGaii, upload.visibility);
    });

    // POST /v1/storage/upload/:id/complete — assemble chunks into final file
    router.post('/v1/storage/upload/:id/complete', requireAuth(), requireExternalPrincipal(), requireScope('storage:write'), async (req, res) => {
        const uploadId = req.params.id as string;
        const upload = await uploadOf(req, res, uploadId);
        if (!upload) return;
        // The file is stored only while the accounts it is for stand (services/stored-files/accounts.ts).
        const accounts = await fileAccountsNow(storage, upload.ownerGaii, resolve(req));
        if (upload.receivedChunks.size === 0) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'No chunks uploaded'));
            return;
        }
        // EVERY CHUNK, OR NO FILE (QA audit F05b-02). Complete concatenated whatever indices arrived,
        // so a lost chunk gave 201 and a damaged file. The chunks must be exactly 0..n-1, where n is
        // total_chunks when the upload declared it and otherwise one past the highest index sent.
        let highest = -1;
        for (const i of upload.receivedChunks.keys()) if (i > highest) highest = i;
        const expected = upload.totalChunks ?? (highest + 1);
        const missing: number[] = [];
        for (let i = 0; i < expected && missing.length < 50; i++) if (!upload.receivedChunks.has(i)) missing.push(i);
        if (missing.length > 0) {
            res.status(400).json(error(config.nodeId, 'CHUNKS_MISSING',
                'Some chunks of this upload have not arrived, so it cannot be completed. Send the missing chunks and complete again.',
                undefined, { missing, expected_chunks: expected, received_chunks: upload.receivedChunks.size, send_chunk: `PUT /v1/storage/upload/${uploadId}/{index}` }));
            return;
        }
        // How the bytes were made, stated where the whole file is first known: here.
        const stated = storageProvenanceFromBody(req.body, resolve(req), 'rest.storage.chunked', req.auth!.scopes);
        if (!stated.ok) {
            res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE', 'The ai_provenance block does not validate.', undefined, { violations: stated.violations }));
            return;
        }

        // Assemble in order
        const sortedIndices = [...upload.receivedChunks.keys()].sort((a, b) => a - b);
        const buffers = sortedIndices.map(i => upload.receivedChunks.get(i)!);
        const assembledData = Buffer.concat(buffers);

        // Optional checksum verification
        const { checksum_sha256 } = req.body ?? {};
        if (checksum_sha256) {
            const { createHash } = await import('node:crypto');
            const actual = createHash('sha256').update(assembledData).digest('hex');
            if (actual !== checksum_sha256) {
                res.status(400).json(error(config.nodeId, 'CHECKSUM_MISMATCH', 'SHA-256 checksum does not match', undefined, {
                    expected: checksum_sha256, actual,
                }));
                return;
            }
        }

        // The shared write (services/stored-files/write.ts): the key fence, the per-file and account
        // ceilings, the group or workspace binding and the change events, the
        // same as POST /v1/storage and the MCP tool. This door used to create the file itself and
        // dropped the binding, so a chunked 'group' file was bound to no group (2026-09-29).
        const written = await writeStorageFile({ storage, config, emitResourceUpdated, emitResourceListChanged }, upload.ownerGaii, {
            key: upload.key,
            data: assembledData,
            accounts,
            mimeType: upload.mimeType,
            visibility: upload.visibility,
            groupId: upload.groupId,
            workspaceRef: upload.workspaceRef,
            provenance: stated.provenance,
            // Making the file public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4).
            publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}) },
            // The store is asked again with the rights its chooser had at init, so a store the operator
            // closed to people since then refuses a person's file (review in portions, unit M2).
            ...(upload.storeChoice ? { store: { id: upload.storeChoice, operator: upload.storeByOperator === true } } : {}),
        });
        if (!written.ok) {
            // The write refused the file (a ceiling, the quota, the key), and trying the same bytes again
            // cannot change that, so the session ends here and its bytes are freed. They stayed in the
            // node process until a restart (QA audit F05b-02).
            await storage.deleteChunkedUpload(uploadId);
            res.status(written.status).json(error(config.nodeId, written.code, written.message));
            return;
        }
        const file = written.file;

        // Clean up chunked upload
        await storage.deleteChunkedUpload(uploadId);

        // 202 when the file was stored at the level it had and making it public waits for the owner.
        res.status(written.publishRequest ? 202 : 201).json(success(config.nodeId, {
            ...(written.publishRequest ? { publish_request: written.publishRequest } : {}),
            ...(written.warnings?.length ? { warnings: written.warnings } : {}),
            ...await uploadProvenanceBlock(storage, config, file.aiProvenanceId),
            key: file.key,
            owner_gaii: file.ownerGaii,
            size: file.size,
            mime_type: file.mimeType,
            visibility: file.visibility,
            chunks_assembled: sortedIndices.length,
            created_at: file.createdAt,
            written_by_app: file.writtenByApp ?? null,
            // The /v1/pub address plus ?v=<this write>, as every other storage upload answers: a
            // re-upload to the same key is otherwise served from browsers' five-minute copies.
            versioned_url: versionedAddress(pubEmbedUrl(file.ownerGaii, file.key), file),
        }, [
            { description: 'Download this file', method: 'GET', url: `/v1/storage/${encodeURIComponent(file.key)}` },
        ]));
        emitRecordChange('files', file.ownerGaii, file.visibility);
    });

    // DELETE /v1/storage/upload/:id — abort chunked upload
    router.delete('/v1/storage/upload/:id', requireAuth(), requireExternalPrincipal(), requireScope('storage:write'), async (req, res) => {
        const uploadId = req.params.id as string;
        const upload = await uploadOf(req, res, uploadId);
        if (!upload) return;

        await storage.deleteChunkedUpload(uploadId);

        res.json(success(config.nodeId, { upload_id: uploadId, aborted: true }));
        emitRecordChange('files', upload.ownerGaii, upload.visibility);
    });

    return router;
}
