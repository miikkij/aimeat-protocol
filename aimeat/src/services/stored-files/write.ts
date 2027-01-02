/**
 * @file src/services/stored-files/write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storing and removing one binary file, once, for every surface that can do either.
 *
 *   WHY THIS FILE EXISTS. `POST /v1/storage` and `aimeat_storage_upload` are the same capability, and
 *   the two copies had drifted in the way that costs money and access rather than tidiness:
 *
 *   1. The account-wide storage quota (M-2, §8.4) ran on the HTTP door and on the presigned handler,
 *      and nowhere on the tool. An agent uploading through MCP could pass the node's 100 MB ceiling
 *      without ever being told, because the tool checked only the PER-FILE size.
 *   2. The anonymous key fence lived on the HTTP door only. Its own history says why it belongs on
 *      the write: storage-files v1.8.0 moved it in front of the presigned mint after it turned out
 *      that asking for an upload URL was a way past it. A gate that has already escaped once through
 *      a second representation must not also depend on which door is knocking.
 *   3. On the presigned side the HTTP door hand-wrote the token meta and dropped `group_id` and
 *      `workspace_refs`. That is the exact failure `buildUploadMeta` exists to prevent: a presigned
 *      upload asking for visibility 'group' landed as a group file bound to no group, which
 *      authorizeRead then refuses to everybody, and nothing anywhere said why.
 *
 *   WHAT IS SHARED AND WHAT IS NOT. Shared here: the key fence, the workspace binding requirement,
 *   the per-file ceiling, the account quota (past it a file that adds is refused), the record shape and the change
 *   events. Not shared, because it genuinely belongs to one door: how a request is parsed, and how a
 *   refusal or a result is rendered. The service never sees an Express Response and never writes one.
 * @structure
 *   - StorageWriteDeps / StorageFileInput / StorageFileWriteResult — the contract
 *   - APP_OWNED_KEYS / appOwnedKeyRefusal() — the keys only an app's own doors write
 *   - (level-check.ts holds what a file's level must meet: groupBindingRefusal(), newLevelRefusal())
 *   - writeStorageFile() — the inline write, in order, with the fence first
 *   - mintStorageUploadUrl() — the presigned representation of the same write
 *   - heldFile() — the file a key names, by its short key too, for the delete and the visibility change
 *   - removeStorageFile() — the delete, sharing the same key fence and change events
 *   - changeStorageFileVisibility() — the visibility change both PATCH routes and the publish
 *     request's applier make
 * @usage
 *   const out = await writeStorageFile({ storage, config, emitResourceUpdated }, gaii, input);
 *   if (!out.ok) return renderRefusal(out);   // each door renders its own way
 * @version-history
 *   2027-01-02 — A file an app writes under its grant names the app (writtenByApp), held for the owner or not.
 *   2026-12-30 — A key the database cannot index is answered 400 with a sentence (storage/key-index-limit.ts;
 *     security review portion 98).
 *   2026-12-30 — New bytes from a writer the publish gate asks about do not land on a file its owner opened to
 *     everyone while they were on their way: they wait for the owner. changeStorageFileVisibility takes
 *     `expect`, the row version the change was decided on (security review R2-1).
 *   2026-12-30 — `warnings` names a workspace the file is shared with and the account cannot read
 *     (NOT_IN_WORKSPACE, place/workspace-share-warning.ts).
 *   2026-12-30 — `presigned`: the label's audience cap is asked again when the bytes of a presigned upload
 *     arrive.
 *   2026-12-30 — A file that keeps its level is written without one, so a level its owner changed while the
 *     bytes were on their way stays; a file deleted meanwhile is stored as a new one. `accounts`: the row is
 *     written only while the accounts the file is for stand.
 *   2026-12-30 — `asOwnerBy` on the write and `asOwner` on the mint: an agent's file under its owner's name that
 *     names no visibility keeps the visibility, group and workspace links of the file it replaces, and the owner
 *     is told when the agent may not read that file. The level checks moved to level-check.ts (line limit).
 *   2026-12-29 — removeStorageFile tells the owner when an agent deletes a file it may not read
 *     (classification/unread-delete.ts).
 *   2026-12-26 — groupBindingRefusal takes the writer: a file is not bound to a group of others. A file that
 *     has the group already keeps it when it is written again, also after its writer left the group.
 *   2026-12-26 — directFileMaxBytes moved to services/file-store/file-limits.ts, so a move of a person's
 *     files asks the same limit (security review, decision U3-14).
 *   v1.24.1 — 2026-12-26 — The delete of the welcome page key says it is a delete (page-keys.ts; security review U9).
 *   v1.24.0 — 2026-12-23 — A general write to a key of exactly the content pipeline's own shape is refused
 *     (stored-files/own-files.ts): the pipeline read it back as the words of another file (security review
 *     portion 41, F-fe9e7db167). `pipelineFile` is the pipeline's own write; a delete stays open.
 *   v1.23.0 — 2026-12-23 — `alreadyPaid`: a generated picture is not lost to the ceiling for one uploaded
 *     file, nor to an account with less room than the picture (change prover, security review portion 33).
 *   2026-12-22 — Files stored at the same moment do not each take the last room (services/quota/room.ts).
 *   v1.22.0 — 2026-12-22 — The quota counts a replaced file's bytes as leaving (C1), and a file of an app
 *     space is counted and written as one step (app-space-record/file-write.ts; security review portion 30).
 *   v1.21.0 — 2026-12-18 — ctx.files.write (services/extension/internal/files.ts) stores through this write. Two
 *     inputs for it: `extension`, whose own `ext/{name}/` prefix the key fence opens to the shared
 *     anonymous agent as it was open before, and `inFlightBytes`, the run's other writes not stored yet,
 *     which the quota counts (security review portion 26, FY3; coherence review C4).
 *   v1.20.1 — 2026-12-13 — The presigned mint puts `store_by_operator` in the token beside `store`, so the
 *     upload asks the named store again with the writer's own rights (review in portions, unit M2, M2-10).
 *   v1.20.0 — 2026-12-13 — New bytes for a file that is public already, by a writer the publish gate asks
 *     the owner about, are held in the writer's grouped request after every check the write runs; the
 *     public file stays as it is and the result carries `publishRequest` and `held`
 *     (services/publish-requests/public-update.ts; finding f-portionm2-public-bytes-replace).
 *   v1.19.0 — 2026-12-13 — levelRefusal(): the write and the presigned mint refuse a visibility word the
 *     column does not hold (POST /v1/storage stored it and the file opened to its owner alone), and the
 *     mint also refuses a workspace file that names no workspace, as the write does (review in
 *     portions, unit M2).
 *   v1.18.0 — 2026-12-09 — A file of an app's own space, stored or removed, fires its path's live event
 *     for the streams that read it (services/app-space-record/part-live.ts) in place of the `files` and
 *     `memory` changes, which reached every stream for an `app:` owner (app space phase 5).
 *   v1.17.1 — 2026-12-08 — File data that is not a Buffer is refused before its size is read (CodeQL alert 1864).
 *   v1.17.0 — 2026-12-08 — A file of an app's own space (`app:<appId>`, services/app-space/files.ts): a
 *     text file holding a key is refused 422, and the content intake, the data counts and the welcome
 *     page record are left out; services/quota/quota.ts answers its quota and bills its app's owner.
 *   v1.15.0 — 2026-11-20 — A stored file is counted in the data counts by its size and namespace (services/value/data-buffer.ts).
 *   2026-11-15 — The app-owned key refusal says "the app's own endpoint", not "the app's own door".
 *   2026-11-13 — isAnonymousGaii is imported from utils/visibility-words.ts, where it lives, and not
 *     through the re-export in routes/memory/shared.ts (structure programme 2026-11, unit 4).
 *   2026-11-08 — A direct upload the store does not take moves to the database only within the
 *     per-file ceiling storageMaxFileSizeMb; a larger one stays in its store (secaudit2026nov08b round 15).
 *   2026-11-08 — The storage quota is asked with the file's media type, because a person's store takes
 *     a small file only when it is of a kind the store is for (storage/blob/store-takes.ts).
 *   v1.16.0 — 2026-11-05 — groupBindingRefusal() also refuses a group id naming no group, on the write,
 *     the mint and the routes that ask before them (Jouni, 2026-11-05).
 *   v1.15.0 — 2026-11-04 — groupBindingRefusal(): the write and the presigned mint refuse visibility
 *     'group' with no group id with 400 INVALID_INPUT, and the visibility change refuses 'group' on a
 *     file that has no group. Such a file was stored and opened to nobody (Jouni, 2026-11-04).
 *     heldFile(): the short-key lookup the delete and the visibility change each wrote out.
 *   2026-11-04 — A stored file is announced with emitRecordChangePriorUnknown: the same streams hear
 *     it, and the read cache drops as before (codebase analysis 2026-11-03, item C4).
 *   v1.14.0 — 2026-11-01 — The file hooks moved by extraction to ./storage-file-hooks.ts (line limit) and
 *     are re-exported; it adds addStorageFileListener(), which the data products that run when a source
 *     changes use (services/dataproduct/on-change.ts, WP9c).
 *   v1.13.0 — 2026-11-01 — The write and the delete of the welcome page key note its writer
 *     (storage-page-keys.ts notePageKeyChange), and the presigned mint carries the writer in the token
 *     (`page_writer`); the write takes it back as `pageWriter` (secaudit2026oct31w2 round 11,
 *     portfolio-read-hold:absent-record-adopted-at-first-read).
 *   v1.12.0 — 2026-11-01 — The write, the presigned mint and the delete of a company's page key
 *     (`company/<id>/index.html`) ask what the company page route asks: the owner in person, a writer
 *     holding company:write, or one the owner allowed with one press (storage-page-keys.ts,
 *     company/company-page-key.ts). removeStorageFile takes the door's caller. The provenance decision
 *     moved by pure extraction to storage-file-provenance.ts (800-line limit) (secaudit2026oct31w2 round 11).
 *   v1.11.0 — 2026-10-31 — Direct upload: the mint with `direct` answers a signed address in the object
 *     store and a complete address, and the write takes `object` (the reference from the signed token and
 *     the size the store reports) instead of bytes, with the large-file ceiling, and records the file
 *     naming that object (wish-suuret-tiedostot-virtaavat-aimeat-io-n-l-pi-ilman-koko-tiedo).
 *   v1.10.0 — 2026-10-30 — `store` on the write and the presigned mint: the store the writer named for
 *     the bytes (`own:<name>`, `node:<name>`), checked with the writer's rights before anything moves and
 *     carried in the token; a file put in the writer's own storage does not count toward the quota
 *     (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   v1.9.2 — 2026-10-30 — removeStorageFile reads the file's metadata, not its bytes: a file in an S3 or
 *     Azure store was downloaded whole to be deleted, and one whose object had gone answered 404 for ever.
 *   v1.9.1 — 2026-10-26 — removeStorageFile and changeStorageFileVisibility reach the account's own extension file by its short key
 *     `ext/<name>/...` too, stored as `ext/<account>/<name>/...` (owner namespaces, secaudit2026oct22).
 *   v1.9.0 — 2026-10-20 — setStorageFileHooks(): the write and the delete tell the content class
 *     pipeline about a stored or removed file once it has landed or gone (services/content/intake.ts),
 *     scheduled and never awaited.
 *   v1.8.0 — 2026-10-18 — The write, the presigned mint and the visibility change refuse a level wider
 *     than the file's label allows with 409 LABEL_CAPS_AUDIENCE, before the publish gate (plan
 *     doc-mvdipuyqraas, L3.2; storage-file-publish.ts fileCapRefusal).
 *   v1.7.0 — 2026-10-18 — On a node that shows its content to signed-in accounts only, the write, the
 *     presigned mint and the visibility change store a file asked as public at 'members' (with an
 *     app grant's public upload default too) and answer `warnings` with PUBLIC_IS_SIGNED_IN_HERE,
 *     before the publish gate, at the doors that pass `publishGate` (storage-file-publish.ts
 *     closedFileLevel, plan V1.6).
 *   v1.6.0 — 2026-10-18 — A file stored or minted without a visibility takes visibility.file_default;
 *     `visibility: 'default'` takes visibility.app_upload_default for an app grant and the file default
 *     for anyone else (plan doc-mvcn6c7e4e5q, V5.2), before the gate.
 *   v1.5.0 — 2026-10-18 — The publish gate (services/storage-file-publish.ts; plan doc-mvcn6c7e4e5q,
 *     V4). `publishGate` on the write and the presigned mint: a file made public by a caller the node
 *     asks the owner about is stored at the level it had (a new one: private) and the result carries
 *     `publishRequest`; the mint carries the requester in the token as `publish_ask`. A caller with
 *     nobody on this node to ask is refused with 403 PUBLISH_NOT_ALLOWED. changeStorageFileVisibility():
 *     the visibility change, moved here from PATCH /v1/storage/{key}/visibility and
 *     PATCH /v1/memory/files/{key}/visibility so those two routes and the applier make it once.
 *   v1.4.0 — 2026-10-17 — visibility 'organism:<id>': the write and the presigned mint refuse with 400
 *     NOT_ORGANISM_MEMBER, nothing stored and no URL minted, when the account owning the namespace is
 *     not an active member of that organism (plan doc-mvcn6c7e4e5q, V3.3).
 *   v1.1.0 — 2026-10-11 — The `files` and `memory` changes of a file only its owner reads go to
 *     that owner's streams (event-bus.ts emitRecordChange). Both were global events.
 *   v1.0.0 — 2026-08-11 — Initial (August 2026 audit step 8, unit storage-files). Collapses
 *     POST /v1/storage and aimeat_storage_upload onto one write.
 *   v1.1.0 — 2026-08-15 — removeStorageFile(): the delete, which had one door (DELETE /v1/storage)
 *     and no tool, so an agent could store a file over MCP and never take it back. Written here
 *     rather than in the new tool because the anonymous key fence was already a hand-copied second
 *     copy on that route, and because the route emitted only `files` while the upload emits `files`
 *     and `memory` — a delete moves the byte budget the memory view renders exactly as an upload
 *     does, and the two views disagreed about it.
 *   v1.2.0 — 2026-09-24 — appOwnedKeyRefusal(): the write and the presigned mint refuse the
 *     `apps/icons/` and `apps/screenshots/` prefixes with 403, so only an app's own doors, which
 *     check that the bytes are a picture, write them (A7-2). A page stored there through this write
 *     was served by the icon door as a page. The delete is not fenced.
 *   v1.3.0 — 2026-10-08 — A stored file carries an AI-provenance record. `provenance` runs
 *     provenanceForWrite with the writer before the bytes are stored (an attached id must be the
 *     writer's own and match the bytes' hash; a declaration needs provenance:write; an agent that
 *     says nothing is stamped), and `aiProvenanceId` stores a record the node minted itself. The
 *     presigned mint asks the refusals that need no bytes and carries the statement in the token.
 */
import { recordDataWrite } from '../value/data-buffer.js';
import type { AimeatConfig } from '../../config.js';
import type { Storage, StorageFileRecord, AiProvenanceRecordRow } from '../../storage/interface.js';
import { checkStorageQuota } from '../quota/quota.js';
import { fileRoom, writeInRoom } from '../quota/room.js';
import { generateUploadToken, buildUploadMeta } from '../upload/token.js';
import { emitRecordChange, emitRecordChangePriorUnknown } from '../event-bus.js';
import { isAnonymousGaii } from '../../utils/visibility-words.js';
import { storeHeldProvenance } from '../ai-provenance/provenance.js';
import { localAccountName } from '../../utils/gaii.js';
import { appOfWrite } from '../app-record/app-space-identity.js';
import { newLevelRefusal, type KeyRefusal } from './level-check.js';
import type { AccountsNow } from '../account/late-write.js';
import {
    provenanceForStoredBytes, storageProvenanceMintRefusal,
    type StorageProvenanceInput, type ProvenanceRefusalCode,
} from './internal/provenance.js';
import { pageKeyWriteRefusal, pageWriterOf, pageWriterMeta, notePageKeyChange, type PageWriter } from './page-keys.js';
// Moved to storage-file-provenance.ts (800-line limit); re-exported so the importers are unchanged.
export { storageProvenanceMintRefusal };
export type { StorageProvenanceInput, ProvenanceRefusalCode };
import { isPipelineFileKey, PIPELINE_FILE_REFUSAL } from './own-files.js';
import { ownExtensionFileKey } from '../component-address/address.js';
import { organismVisibilityRefusal } from '../place/visibility.js';
import { workspaceShareWarning, type WorkspaceShareWarning } from '../place/workspace-share-warning.js';
import { emitChange } from '../event-bus.js';
import type { CallerContext } from '../caller-context.js';
import { readerFor, readerForAgent } from '../classification/reader.js';
import { fileTarget } from '../classification/labels.js';
import { tellOwnerOfUnreadDelete, unreadBy } from '../classification/unread-delete.js';
import {
    fileRaiseAsk, keptFileLevel, mintPublishCarry, fileFilePublishRequest, closedFileLevel, fileCapRefusal,
    fileUpdateRequester, publicFileUpdateAsker, type StoragePublishGate, type FilePublishFiled,
} from './publish.js';
import { holdFileUpdate } from '../publish-requests/public-update.js';
import type { ClosedNodeWarning } from '../closed-node-level.js';
import { uploadVisibilityOf } from '../content-defaults.js';
import { resolveChoice } from '../file-store/file-store-resolver.js';
import { directFileMaxBytes } from '../file-store/file-limits.js';
import { adoptStorageObject, directUploadTarget } from '../../storage/blob/file-store-wrap.js';
import { isKeyTooLongForIndex, KEY_TOO_LONG } from '../../storage/key-index-limit.js';
import { fileStored, fileRemoved } from './hooks.js';
import { isAppSpaceOwner } from '../../utils/app-id.js';
import { secretFindings } from '../app/generated-code-lint.js';
import { announceStoredSpaceFile } from '../app-space-record/part-live.js';
import { createSpaceFile, staysInDatabase } from '../app-space-record/file-write.js';

/** A media type whose bytes are text a person or a program reads, where a key could sit in plain view. */
const isTextType = (mime: string | undefined): boolean =>
    /^(text\/|application\/(json|xml|javascript|x-javascript|csv|yaml|x-yaml|toml)|image\/svg\+xml)/i.test(mime ?? '');

/**
 * The level of a file (plan V5.2): none named is the file default for every caller; 'default' (the
 * SDK's word) is an app grant's own default for an app. Doors map 'default' themselves; this is the
 * same rule for a caller that reaches the write or the mint directly.
 */
function levelOf(config: AimeatConfig, named: string | undefined, gate: StoragePublishGate | undefined): StorageFileRecord['visibility'] {
    return uploadVisibilityOf(config, named, !!gate && 'caller' in gate && gate.caller.kind === 'app') as StorageFileRecord['visibility'];
}

// The hooks told about a stored or removed file live in ./storage-file-hooks.ts (moved at the line
// limit); the names this module exported are exported from here still.
export { setStorageFileHooks, addStorageFileListener, type StorageFileHook } from './hooks.js';

/** How long a presigned storage upload URL is good for. The number the caller is told and the number
 *  the token is signed with are the same value, so they cannot drift apart. */
export const STORAGE_UPLOAD_URL_TTL_SECONDS = 3600;

/** What a caller supplies so the write can reach the rest of the node. */
export interface StorageWriteDeps {
    storage: Storage;
    config: AimeatConfig;
    /** MCP resource notifications. Optional so a door without them still writes. */
    emitResourceUpdated?: (gaii: string, uri: string) => void;
    emitResourceListChanged?: (gaii: string) => void;
}

/** Why the store a writer named cannot take the file (services/file-store/file-store-resolver.ts resolveChoice). */
export type StoreChoiceRefusalCode = 'UNKNOWN_STORE' | 'STORE_NOT_SELECTABLE' | 'STORE_NOT_TAKING_FILES' | 'STORE_NOT_REACHABLE' | 'NO_OWN_STORAGE';

/** The store a writer named for a file's bytes. `operator` lets them name a node store not open to everyone. */
export interface StoreChoice { id: string; operator: boolean }

export interface StorageWriteRefusal {
    ok: false;
    status: number;
    code: 'INVALID_INPUT' | 'FORBIDDEN' | 'QUOTA_EXCEEDED' | 'NOT_ORGANISM_MEMBER' | 'PUBLISH_NOT_ALLOWED' | 'LABEL_CAPS_AUDIENCE'
        // The writer's grouped request for new content of public items is full (publish-requests/public-update.ts).
        | 'TOO_MANY_REQUESTS' | 'TOO_MANY_ITEMS'
        | ProvenanceRefusalCode | StoreChoiceRefusalCode;
    message: string;
    /**
     * Which ceiling refused, when the code is QUOTA_EXCEEDED. The per-file one has an answer the
     * caller can act on straight away (ask for a presigned URL); the account one does not, and
     * offering it there would send an agent round a loop that ends in the same refusal.
     */
    limit?: 'per_file' | 'account';
}

export interface StorageFileInput {
    key: string;
    /** The bytes. Absent exactly when `object` names them in a store already. */
    data?: Buffer;
    /**
     * A file whose bytes a client already PUT in an object store, through the signed address the node
     * made for this reference (mintStorageUploadUrl with `direct`). The reference comes from the signed
     * upload token and the size from the store, never from the client. The ceiling is the one for a
     * file kept in a store, and the row names the object instead of holding bytes.
     */
    object?: { blobRef: string; size: number };
    mimeType?: string;
    visibility?: StorageFileRecord['visibility'];
    groupId?: string;
    /** Already normalized by the caller through utils/workspace-ref.js: a single string. */
    workspaceRef?: string;
    tags?: string[];
    federate?: boolean;
    /**
     * What a CALLER said about how the bytes were made (REST, presigned, chunked, MCP). The write
     * runs provenanceForWrite with the writer: an attached id must be the writer's own record and,
     * when the record names a content hash, the hash of these bytes; a declaration needs
     * provenance:write; an agent that says nothing is stamped (Mint-3); an owner who says nothing
     * gets no record.
     */
    provenance?: StorageProvenanceInput;
    /**
     * A record the NODE minted from these exact bytes (a speech clip, a data package descriptor).
     * Stored as it is: the node is the one vouching for it. Ignored when `provenance` is given.
     */
    aiProvenanceId?: string;
    /**
     * Ask the node's publish gate when this write makes the file public (services/stored-files/publish.ts,
     * plan doc-mvcn6c7e4e5q V4). The upload routes and aimeat_storage_upload set it; a write whose file is
     * public by design (a data package, an app backup) leaves it unset.
     */
    publishGate?: StoragePublishGate;
    /** Set by the presigned upload (routes/upload-storage.ts), never from a request: the bytes of a writer the mint
     *  checked. The label's cap is asked again now, with or without a `publishGate`. */
    presigned?: boolean;
    /** The store the writer named for the bytes. Absent: the owner's default store, else the node's. */
    store?: StoreChoice;
    /** The writer of a page key when `publishGate` names no caller: a presigned upload's signed `page_writer` (storage-page-keys.ts). */
    pageWriter?: PageWriter;
    /**
     * Set only by an extension's sandbox write (services/extension/internal/files.ts), never from a request: the
     * extension whose run stores the file. The key fence lets the shared anonymous agent write under
     * that extension's own `ext/{name}/` prefix, as a visitor's run of the extension did before the
     * sandbox stored through this write.
     */
    extension?: string;
    /**
     * Bytes the same writer has asked for and not stored yet: an extension run's other writes started
     * together. The account quota counts them, so writes started at once cannot pass it one by one.
     */
    inFlightBytes?: number;
    /**
     * The bytes are an answer the account has paid for (a generated picture), so refusing them loses the
     * money: the ceiling for one uploaded file does not apply, and the account's size only asks whether
     * there is any room, as the caller asked before the payment (services/ai/internal/image-store.ts).
     */
    alreadyPaid?: boolean;
    /**
     * Set only by the content pipeline when it stores a kept text or a fingerprint's sections
     * (services/content-record/facts-store.ts), never from a request: the write to those keys is its own.
     */
    pipelineFile?: boolean;
    /**
     * The agent that stores this file under its owner's name (owner_scope, owner-target.ts), set by the
     * upload routes and tool after they asked storage:write-as-owner, never from a request. With no
     * `visibility`, a file under the key keeps its visibility, group and workspace links; the node's
     * default is for a new file. The owner is told when the agent may not read the file it replaced.
     */
    asOwnerBy?: string;
    /**
     * The accounts the file is for (./accounts.ts), read by the upload route or tool before the bytes arrived.
     * The row is written only while they stand, after its bytes are where they go: with one erased in between,
     * writeStorageFile throws AccountGoneError (410) and nothing is stored, in an object store neither.
     */
    accounts?: AccountsNow;
}

/** A refusal when the named store cannot take a file of `ownerGaii`; null when it can, or none was named. */
async function storeChoiceRefusal(deps: StorageWriteDeps, ownerGaii: string, store: StoreChoice | undefined): Promise<StorageWriteRefusal | null> {
    if (!store?.id) return null;
    const r = await resolveChoice({ storage: deps.storage, config: deps.config }, ownerGaii, store.id, { operator: store.operator });
    return r.ok ? null : { ok: false, status: r.status, code: r.code as StorageWriteRefusal['code'], message: r.message };
}

/** What the publish gate adds to a stored file: the request the owner answers, or why none was filed. */
export type StoragePublishOutcome = {
    /** The file was stored at the level it had and making it public waits for the owner: a door answers 202. */
    publishRequest?: Extract<FilePublishFiled, { ok: true }>['publishRequest'];
    warnings?: Array<Extract<FilePublishFiled, { ok: false }>['warning'] | ClosedNodeWarning | WorkspaceShareWarning>;
};

export type StorageFileWriteResult =
    /** `held`: the file was public already and the new bytes wait for the owner (`publishRequest`); `file` is the public file as it stays. */
    | ({ ok: true; file: StorageFileRecord; held?: true } & StoragePublishOutcome)
    | StorageWriteRefusal;

/**
 * The outcome fields of a filed (or unfiled) request, spread into a write's or a change's result, and
 * what else the file as stored is warned about: the closed node's warning when it was stored at 'members'
 * instead of public, a workspace the account cannot read.
 */
function publishOutcome(filed: FilePublishFiled | null, about: ClosedNodeWarning | WorkspaceShareWarning | null = null): StoragePublishOutcome {
    if (!filed) return about ? { warnings: [about] } : {};
    return filed.ok ? { publishRequest: filed.publishRequest } : { warnings: [filed.warning] };
}

/**
 * Key prefixes that only an app's own doors write: its icon image (POST /v1/apps/{owner}/{file}/icon)
 * and its screenshot (POST .../screenshot, the publish body, the node's own capture). Those doors
 * check that the bytes are a picture; a generic write checks nothing about the bytes, and the icon
 * and screenshot doors serve these keys to anybody from the node's own origin (A7-2).
 */
const APP_OWNED_KEYS: ReadonlyArray<{ prefix: string; holds: string; door: string }> = [
    { prefix: 'apps/icons/', holds: 'icon image', door: 'icon' },
    { prefix: 'apps/screenshots/', holds: 'screenshot', door: 'screenshot' },
];

/**
 * Refuse a generic write to a key an app's own door owns. Exported for the upload doors that do not
 * store through writeStorageFile (POST /v1/memory/files, the chunked upload), so every generic door
 * refuses the same keys with the same answer.
 *
 * Writing only. Removing a file under these keys stays open to its owner through the generic DELETE,
 * because the icon has no DELETE door of its own and a file that should not be there must be
 * removable.
 */
export function appOwnedKeyRefusal(key: string): KeyRefusal | null {
    // The files the content pipeline keeps its own readings in: read back as another file's words.
    if (isPipelineFileKey(String(key ?? ''))) return { ok: false, status: 403, code: 'FORBIDDEN', message: PIPELINE_FILE_REFUSAL };
    const owned = APP_OWNED_KEYS.find(k => String(key ?? '').startsWith(k.prefix));
    if (!owned) return null;
    return {
        ok: false, status: 403, code: 'FORBIDDEN',
        message: `Keys under "${owned.prefix}" hold an app's ${owned.holds}. Only the app's own endpoint writes `
            + `them, because it checks that the bytes are a picture: POST /v1/apps/{owner}/{filename}/${owned.door}.`,
    };
}

/**
 * May this principal touch this key at all. Every representation of the upload runs it, and so does
 * the delete, which is the point: the fence is on the act, not on the shape the caller happens to
 * ask for. The DELETE route carried its own copy of this until v1.1.0.
 */
function checkKey(ownerGaii: string, key: string, extension?: string): KeyRefusal | null {
    if (!key) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'key is required' };
    }
    // An extension's sandbox write lands under the extension's own prefix, which no upload can name
    // for it: the prefix is the extension's, and the anonymous agent's run of it writes there.
    const ownExtensionKey = !!extension && key.startsWith(`ext/${extension}/`);
    if (isAnonymousGaii(ownerGaii) && !key.startsWith('anonymous/') && !ownExtensionKey) {
        return {
            ok: false, status: 403, code: 'FORBIDDEN',
            message: 'Anonymous agents can only use keys prefixed with "anonymous/"',
        };
    }
    return null;
}

/** Store one file under `ownerGaii`, with every gate and side effect the capability carries. */
export async function writeStorageFile(
    deps: StorageWriteDeps,
    ownerGaii: string,
    input: StorageFileInput,
): Promise<StorageFileWriteResult> {
    try {
        return await writeFileOnce(deps, ownerGaii, input);
    } catch (err) {
        if (isKeyTooLongForIndex(err)) return { ok: false, status: 400, code: 'INVALID_INPUT', message: KEY_TOO_LONG };
        throw err;
    }
}

/** The write itself, once: the checks in their order, the bytes, and what follows a stored file. */
async function writeFileOnce(
    deps: StorageWriteDeps,
    ownerGaii: string,
    input: StorageFileInput,
): Promise<StorageFileWriteResult> {
    const { storage, config } = deps;

    // A key a page origin serves asks what that page's own route asks (storage-page-keys.ts).
    const writer = input.pageWriter ?? pageWriterOf(deps, input.publishGate);
    const fenced = checkKey(ownerGaii, input.key, input.extension) ?? (input.pipelineFile ? null : appOwnedKeyRefusal(input.key))
        ?? await pageKeyWriteRefusal(deps, ownerGaii, input.key, writer);
    if (fenced) return fenced;

    // The owner's file an agent replaces, and that file again when the agent named no level for it.
    const replaced = input.asOwnerBy ? await storage.getStorageFileMeta(ownerGaii, input.key) : null;
    const kept = input.visibility === undefined ? replaced : null;
    // No visibility named: the node's starting level (plan V5.2), before the publish gate below. A
    // closed node then stores public at 'members' (plan V1.6), at the doors that ask the gate.
    const named = kept ? kept.visibility : levelOf(config, input.visibility, input.publishGate);
    const closed = input.publishGate && !kept
        ? await closedFileLevel({ storage, config }, ownerGaii, input.key, named)
        : { visibility: named, warning: null };
    const visibility = closed.visibility;
    // A level the file has already adds no reader, so only a new level is asked these three.
    if (!kept) {
        const refused = await newLevelRefusal(storage, ownerGaii, input.key, visibility, input.groupId, input.workspaceRef);
        if (refused) return refused;
    }
    // The label's audience cap (plan doc-mvdipuyqraas, L3.2), before the publish gate.
    const capped = await fileCapRefusal({ storage, config }, ownerGaii, input.key, visibility, kept ? kept.workspaceRef : input.workspaceRef, input.publishGate ?? (input.presigned ? 'upload' : undefined));
    if (capped) return capped;

    // The publish gate (plan doc-mvcn6c7e4e5q, V4). A write that makes the file public, by a caller
    // the node asks the owner about, stores the file at the level it had (a new one: private) and
    // files a request after the bytes land. Keeping a public file public asks nothing.
    // A kept level is no raise, also when the owner closed a public file since it was read above.
    const raise = kept ? { kind: 'none' as const } : await fileRaiseAsk({ storage, config }, ownerGaii, input.key, visibility, input.publishGate);
    if (raise.kind === 'refused') return { ok: false, status: raise.status, code: raise.code, message: raise.message };
    // A file that keeps its level is written without one (Storage.replaceStorageFile): its owner may change
    // who reads it while the bytes are on their way. `level` is then only what was read, for the checks below.
    const keepLevel = !!kept || (raise.kind === 'ask' && !!raise.existing);
    const level = raise.kind === 'ask'
        ? keptFileLevel(raise.existing)
        // The stored links stay whatever the level: a file's classification follows its workspace link.
        : kept ? { visibility, groupId: kept.groupId, workspaceRef: kept.workspaceRef } : {
            visibility,
            groupId: visibility === 'group' ? input.groupId : undefined,
            workspaceRef: visibility === 'workspace' ? input.workspaceRef : undefined,
        };

    if (!input.data && !input.object) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'No file data received' };
    // The bytes are a Buffer on every code path that reaches here; a request that managed to pass an
    // array or a string would make `length` count something else than bytes (CodeQL type-confusion-through-parameter-tampering).
    // Array.isArray and typeof are the tests CodeQL reads as narrowing; isBuffer says the rest.
    if (Array.isArray(input.data) || typeof input.data === 'string' || (input.data !== undefined && !Buffer.isBuffer(input.data))) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'The file data must be bytes' };
    // An app space is read by everyone its data map names: a text file holding a key is refused there,
    // as a value is (services/app-space/memory.ts).
    const inAppSpace = isAppSpaceOwner(ownerGaii);
    if (inAppSpace && input.data && isTextType(input.mimeType) && secretFindings(input.data.toString('utf8')).length) {
        return { ok: false, status: 422, code: 'INVALID_INPUT', message: 'The file holds what looks like an API key, a token or a private key. Everyone who reads this part of the app space would read it. Keep a key in the owner\'s secrets, never in app content.' };
    }
    const size = input.object ? input.object.size : input.data!.length;
    // A file kept in an object store has the larger ceiling: its bytes never pass through the node.
    if (input.object ? size > directFileMaxBytes(config) : !input.alreadyPaid && size > config.storageMaxFileSizeMb * 1024 * 1024) {
        return {
            ok: false, status: 413, code: 'QUOTA_EXCEEDED', limit: 'per_file',
            message: input.object
                ? `File size exceeds the ${config.storageMaxChunkedFileSizeGb} GB limit of a file kept in a store`
                : `File size exceeds ${config.storageMaxFileSizeMb}MB limit`,
        };
    }

    // The store the writer named, asked with the writer's rights before any byte moves.
    const storeRefused = await storeChoiceRefusal(deps, ownerGaii, input.store);
    if (storeRefused) return storeRefused;

    // M-2 (§8.4): the account-wide ceiling, which is a different gate from the per-file one above.
    // A file under the key is replaced, so its bytes leave with it and only the difference counts.
    const measuredAt = performance.now();
    const quota = await checkStorageQuota(config, storage, ownerGaii, input.alreadyPaid ? 1 : size, input.store?.id, input.mimeType, input.inFlightBytes ?? 0, input.key);
    if (!quota.allowed) {
        return { ok: false, status: 413, code: 'QUOTA_EXCEEDED', limit: 'account', message: quota.reason! };
    }

    // The provenance decision is made BEFORE the bytes are stored, so a refused declaration stores
    // nothing. A record minted here is held and stored only once the file has landed.
    const held: AiProvenanceRecordRow[] = [];
    const decided = input.provenance
        ? await provenanceForStoredBytes(deps, input.provenance, input.object ? undefined : input.data, level.visibility, held)
        : { ok: true as const, id: input.aiProvenanceId };
    if (!decided.ok) return decided;

    // The app whose grant wrote these bytes, also for a presigned upload's PUT.
    const writtenByApp = await appOfWrite(storage, config.nodeId);

    // New bytes for a file that is public already, by a caller the publish gate asks the owner about:
    // held in the writer's grouped request, and the public file stays as it is (publish-requests/public-update.ts).
    if (level.visibility === 'public' && raise.kind === 'none') {
        const asker = await publicFileUpdateAsker({ storage, config }, ownerGaii, input, size);
        if (asker) {
            // Held bytes are stored for the account too, so an account that is gone is refused first.
            await input.accounts?.write(async () => undefined);
            await storeHeldProvenance(storage, held);
            const out = await holdFileUpdate({ storage, config }, asker.requester, asker.existing, {
                ...(input.data ? { data: input.data } : {}), ...(input.object ? { object: input.object } : {}),
                mimeType: input.mimeType ?? 'application/octet-stream',
                ...(input.tags?.length ? { tags: input.tags } : {}), ...(decided.id ? { aiProvenanceId: decided.id } : {}),
                ...(writtenByApp ? { writtenByApp } : {}),
            });
            if (!out.ok) return { ok: false, status: out.status, code: out.code, message: out.message };
            return { ok: true, file: asker.existing, publishRequest: out.publishRequest, held: true };
        }
    }

    // An agent that replaces a file it may not read tells the owner, as its delete does; asked before the row goes.
    const reader = input.asOwnerBy && replaced ? readerForAgent(deps, input.asOwnerBy) : null;
    const unread = replaced ? await unreadBy(reader, [{ holder: ownerGaii, name: input.key, target: fileTarget(ownerGaii, input.key, replaced.workspaceRef) }], { whole: true }) : [];

    const record: StorageFileRecord = {
        key: input.key,
        ownerGaii,
        visibility: level.visibility,
        groupId: level.groupId,
        workspaceRef: level.workspaceRef,
        mimeType: input.mimeType ?? 'application/octet-stream',
        size,
        data: input.data ?? Buffer.alloc(0),
        ...(input.tags?.length ? { tags: input.tags } : {}),
        federate: input.federate === true,
        createdAt: new Date().toISOString(),
        ...(decided.id ? { aiProvenanceId: decided.id } : {}),
        ...(writtenByApp ? { writtenByApp } : {}),
        ...(input.store?.id ? { storeChoice: input.store.id } : {}),
    };
    const { accounts } = input;
    const sharedBefore = !keepLevel && level.visibility === 'workspace' ? await storage.getStorageFileMeta(ownerGaii, input.key) : null;
    // The owner may open the file to everyone while these bytes are on their way, and they approved the bytes
    // they saw: a writer the gate asks about does not replace a file that is public at the moment of the write.
    const notIfPublic = keepLevel && level.visibility !== 'public' && !!fileUpdateRequester({ storage, config }, input.publishGate);
    const whileStanding = accounts ? <T>(write: () => Promise<T>): Promise<T> => accounts.write(write) : undefined;
    // The one row write, for whichever of the three callers below makes it. Null: the file whose level was
    // to be kept is gone, or is public now and these bytes wait for the owner.
    const store = (): Promise<StorageFileRecord | null> => (input.object
        ? adoptStorageObject(storage, record, input.object.blobRef, { maxDatabaseBytes: config.storageMaxFileSizeMb * 1024 * 1024, keepLevel, notIfPublic, whileStanding })
        : keepLevel ? storage.replaceStorageFile(record, whileStanding, { notIfPublic })
        // The condition is passed only when there is one, so a storage without it is called as before.
        : whileStanding ? storage.createStorageFile(record, whileStanding) : storage.createStorageFile(record));
    // In an app space the quota is asked again and the row written as one step (app-space-record/file-write.ts),
    // when no bytes go to an object store.
    const counted = inAppSpace && !input.object ? await createSpaceFile(deps, record, store) : null;
    if (counted && !counted.ok) return { ok: false, status: 413, code: 'QUOTA_EXCEEDED', limit: 'account', message: counted.reason };
    // A person's file takes its room once more, near the quota under a lock (services/quota/room.ts): with
    // the write when the database keeps the bytes, before it when they go over the network. The room counts
    // what is under way itself, so the caller's `inFlightBytes`, some of it stored by now, is not added.
    const room = fileRoom(deps, ownerGaii, inAppSpace ? 0 : quota.addedBytes ?? 0,
        others => checkStorageQuota(config, storage, ownerGaii, size, input.store?.id, input.mimeType, others, input.key),
        { bytes: quota.currentBytes, at: measuredAt });
    const landed = counted ? { ok: true as const, value: counted.file } : await writeInRoom(deps, room, store, async () => !input.object && await staysInDatabase(storage, record));
    if (!landed.ok) return { ok: false, status: 413, code: 'QUOTA_EXCEEDED', limit: 'account', message: landed.reason };
    // The file whose level was to be kept was deleted after it was read, so these bytes are a new file and
    // go through this write again as one: the node's default level (or the level asked for, where making it
    // public waits for the owner), with the checks every new file meets. Never the level that was read: the
    // owner deleted a file open to others, and that opening went with it. A file opened to everyone meanwhile
    // (`notIfPublic`) goes through this write again too: it reads `public` now, and the bytes wait for the
    // owner as any new content of a public file does. Nothing was stored by this try
    // (an object made for it is removed; a direct upload's own object is kept for the next one).
    if (!landed.value) return writeStorageFile(deps, ownerGaii, input);
    const file = landed.value;
    if (held.length) await (accounts ? accounts.write(() => storeHeldProvenance(storage, held)) : storeHeldProvenance(storage, held));
    await tellOwnerOfUnreadDelete(deps, reader, unread, { replaced: true });

    deps.emitResourceUpdated?.(ownerGaii, `aimeat://storage/${encodeURIComponent(input.key)}`);
    deps.emitResourceListChanged?.(ownerGaii);

    // Both views: a stored file appears in the files list and counts against the byte budget the
    // memory view renders. The tool emitted both and POST /v1/storage emitted only 'files', so an
    // upload by an agent moved the memory view and the identical upload from the browser did not.
    // A file only its owner reads is told to that owner's streams (event-bus.ts emitRecordChange).
    // The write does not read what the key held before, so a file it replaced as private is not
    // announced to those who could read the earlier one.
    // For that reason the read cache drops as for any change (event-bus.ts emitRecordChangePriorUnknown).
    // A file of an app space is told only to the streams that read its path (app-space-record/part-live.ts):
    // an `app:` owner has no `@`, so the two changes below would have gone to every stream.
    if (!(inAppSpace && await announceStoredSpaceFile(storage, ownerGaii, input.key))) {
        emitRecordChangePriorUnknown('files', ownerGaii, file.visibility);
        emitRecordChangePriorUnknown('memory', ownerGaii, file.visibility);
    }
    // An app space is no person's namespace: the content intake, the data counts and the welcome page
    // record are made for a person's own files and are left out for it.
    if (!inAppSpace) {
        // The content class pipeline on arrival (services/content/intake.ts): scheduled, never awaited.
        fileStored({ storage, config }, ownerGaii, input.key);
        // The data counts: a file of this size arrived in this namespace (services/value/data-buffer.ts).
        recordDataWrite({ ownerGaii, principal: ownerGaii, kind: 'file', bytes: size });
        // A welcome page notes its writer before the answer, so the next read meets the record (storage-page-keys.ts).
        await notePageKeyChange(deps, ownerGaii, input.key, writer, input.data?.length ? { written: input.data } : { writtenUnseen: true });
    }

    // The request the publish gate asked for, now that the file it names exists; none for a file its owner
    // made public in between.
    const filed = raise.kind === 'ask' && file.visibility !== 'public' ? await fileFilePublishRequest({ storage, config }, raise.requester, file) : null;
    const outside = keepLevel ? null : await workspaceShareWarning(deps, ownerGaii, file, sharedBefore);
    return { ok: true, file, ...publishOutcome(filed, closed.warning ?? outside) };
}

export interface StorageDeleteRefusal {
    ok: false;
    status: number;
    code: 'INVALID_INPUT' | 'FORBIDDEN' | 'NOT_FOUND' | 'ACCESS_DENIED';
    message: string;
}

export type StorageFileDeleteResult =
    | { ok: true; key: string; size: number; mimeType: string; visibility: StorageFileRecord['visibility'] }
    | StorageDeleteRefusal;

/**
 * The file `asked` names in `ownerGaii`'s namespace, without its bytes. The account's own extension's
 * file named by its short key is stored under the stored name (services/component-address/address.ts
 * ownExtensionFileKey), tried only when the key as written names no file. With no file, `key` is `asked`.
 */
async function heldFile(storage: Storage, ownerGaii: string, asked: string): Promise<{ key: string; file: StorageFileRecord | null }> {
    const direct = await storage.getStorageFileMeta(ownerGaii, asked);
    if (direct) return { key: asked, file: direct };
    const stored = await ownExtensionFileKey(storage, asked, localAccountName(ownerGaii));
    const found = stored ? await storage.getStorageFileMeta(ownerGaii, stored) : null;
    return found && stored ? { key: stored, file: found } : { key: asked, file: null };
}

/**
 * Remove one file from `ownerGaii`'s namespace. Irreversible: there is no version history behind a
 * stored file the way there is behind a memory record, so what this deletes is gone.
 *
 * THE ORDER IS THE POINT. Fence, then read, then compare, then delete — a refusal must happen before
 * anything is removed, which is the same rule the write follows for the quota. It also lets the
 * caller be told WHAT it deleted (size, type), because those are read before the row goes.
 *
 * WHY NO CROSS-OWNER FORM. Reading has one, and it is the reason aimeat_storage_download takes a
 * reference: a file is keyed by (owner, key) and an agent legitimately reads its owner's uploads.
 * Deleting does not get the same door. `getStorageFile(ownerGaii, key)` is namespaced to the caller,
 * so a file belonging to anyone else is simply absent here, and the ownership comparison below is a
 * second lock on a door that is already shut rather than the lock that shuts it.
 */
export async function removeStorageFile(
    deps: StorageWriteDeps,
    ownerGaii: string,
    asked: string,
    /** The door's caller, for the keys a page origin serves (storage-page-keys.ts). Absent: the node's own delete. */
    gate?: { caller: CallerContext; app?: string },
): Promise<StorageFileDeleteResult> {
    const { storage } = deps;

    const writer = pageWriterOf(deps, gate);
    const fenced = checkKey(ownerGaii, asked) ?? await pageKeyWriteRefusal(deps, ownerGaii, asked, writer);
    if (fenced) return fenced;

    // Metadata only: a delete needs the row, not the bytes. Reading the bytes downloaded a whole file
    // from an object store just to remove it, and a row whose object had gone could not be deleted.
    const { key, file: existing } = await heldFile(storage, ownerGaii, asked);
    if (!existing) {
        return {
            ok: false, status: 404, code: 'NOT_FOUND',
            message: `File not found in your namespace: ${key}. This deletes only your own files — a file someone else owns is not reachable here, whatever you may be allowed to read.`,
        };
    }
    if (existing.ownerGaii !== ownerGaii) {
        return { ok: false, status: 403, code: 'ACCESS_DENIED', message: 'You can only delete your own files' };
    }

    // An agent that removes a file it may not read tells the owner (services/classification/unread-delete.ts).
    // A stored file has no bin, so the notice says that it cannot be restored.
    const reader = gate ? readerFor(deps, gate.caller.auth) : null;
    const unread = await unreadBy(reader, [{ holder: ownerGaii, name: key, target: fileTarget(ownerGaii, key, existing.workspaceRef) }], { whole: true });
    const deleted = await storage.deleteStorageFile(ownerGaii, key);
    if (!deleted) {
        // The row was there a moment ago and is not now. Another door removed it in between, which
        // is the caller's desired end state, but saying "deleted" would claim work we did not do.
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `File not found: ${key}` };
    }
    await tellOwnerOfUnreadDelete(deps, reader, unread, { final: true });

    deps.emitResourceUpdated?.(ownerGaii, `aimeat://storage/${encodeURIComponent(key)}`);
    deps.emitResourceListChanged?.(ownerGaii);

    // Both views, for the same reason the write emits both: the file leaves the files list AND frees
    // bytes in the budget the memory view renders. The route emitted only 'files'. A file of an app
    // space is told only to the streams that read its path, as its write is.
    if (!(isAppSpaceOwner(ownerGaii) && await announceStoredSpaceFile(storage, ownerGaii, key))) {
        emitRecordChange('files', ownerGaii, existing.visibility);
        emitRecordChange('memory', ownerGaii, existing.visibility);
    }
    fileRemoved({ storage, config: deps.config }, ownerGaii, key);
    // A removed welcome page can uncover another copy, which the remover did not write (page-keys.ts).
    await notePageKeyChange(deps, ownerGaii, key, writer, { removed: true });

    return {
        ok: true, key, size: existing.size, mimeType: existing.mimeType, visibility: existing.visibility,
    };
}

export interface StorageUploadUrlInput {
    key: string;
    mimeType?: string;
    visibility?: string;
    groupId?: string;
    tags?: string[];
    /** Already normalized through utils/workspace-ref.js: a single string. */
    workspaceRef?: string;
    /**
     * The writer and its statement. The refusals that need no bytes are asked now; the statement
     * rides in the signed token (`ai_provenance` as it arrived on the wire, `ai_provenance_id`) and
     * the token names the writer as its actor, so PUT /v1/upload/:token decides with the bytes.
     */
    provenance?: StorageProvenanceInput & { wireBlock?: unknown };
    /**
     * Ask the publish gate for a file asked as public (services/stored-files/publish.ts mintPublishCarry):
     * refused when nobody on this node can be asked, and otherwise the requester rides in the token as
     * `publish_ask`, so the upload files the request when the bytes land.
     */
    publishGate?: { caller: CallerContext; app?: string };
    /** The store the writer named for the bytes: checked now with the writer's rights, carried in the
     *  token as `store`, and asked again for the store's state when the bytes land. */
    store?: StoreChoice;
    /** Ask for an address in the object store itself: the client PUTs the bytes there and then POSTs
     *  the node's complete address. Answered with an upload through the node when the file would go to
     *  the database or the store cannot sign one. */
    direct?: boolean;
    /**
     * An agent's file under its owner's name (owner_scope, owner-target.ts): the token says so
     * (`as_owner`), and a level not named here is decided when the bytes land (StorageFileInput.asOwnerBy).
     */
    asOwner?: boolean;
}

export type StorageUploadUrlResult =
    | {
        ok: true;
        uploadUrl: string;
        contentType: string;
        maxBytes: number;
        /** True when uploadUrl is in the object store: PUT there with uploadHeaders, then POST completeUrl. */
        direct?: boolean;
        uploadHeaders?: Record<string, string>;
        completeUrl?: string;
        /** Why an upload asked as direct goes through the node instead. */
        directUnavailable?: string;
        expiresInSeconds: number;
        /** The file will land at 'members' instead of public: the node is closed (plan V1.6). */
        warnings?: ClosedNodeWarning[];
    }
    | StorageWriteRefusal;

/**
 * Mint a presigned URL for the same write. The options the caller states here ride in the SIGNED
 * token (PRESIGNED_META_KEYS.storage) and are applied by PUT /v1/upload/:token, so what was asked
 * for when the URL was requested is what lands with the bytes.
 */
export async function mintStorageUploadUrl(
    deps: StorageWriteDeps,
    ownerGaii: string,
    given: StorageUploadUrlInput,
): Promise<StorageUploadUrlResult> {
    const { config } = deps;
    // No visibility named: the node's starting level (plan V5.2), decided before the publish gate's
    // carry so a default of public asks the owner as an explicit one does.
    // A closed node then mints public at 'members' (plan V1.6), at the doors that ask the gate.
    // An agent's file under its owner's name that names none keeps the level of the file it replaces:
    // the checks below read that file as it is now, and the write reads it again with the bytes.
    const keeps = given.asOwner === true && given.visibility === undefined;
    const kept = keeps ? await deps.storage.getStorageFileMeta(ownerGaii, given.key) : null;
    const named = kept ? kept.visibility : levelOf(config, given.visibility, given.publishGate);
    const closed = given.publishGate
        ? await closedFileLevel({ storage: deps.storage, config }, ownerGaii, given.key, named)
        : { visibility: named, warning: null };
    const input = { ...given, visibility: closed.visibility };

    const writer = pageWriterOf(deps, input.publishGate);
    const fenced = checkKey(ownerGaii, input.key) ?? appOwnedKeyRefusal(input.key)
        ?? await pageKeyWriteRefusal(deps, ownerGaii, input.key, writer);
    if (fenced) return fenced;
    // Refused at the mint as at the write, so no URL is handed out for a file that cannot land.
    if (!kept) {
        const refused = await newLevelRefusal(deps.storage, ownerGaii, input.key, input.visibility, input.groupId, input.workspaceRef);
        if (refused) return refused;
    }
    if (input.provenance) {
        const refused = await storageProvenanceMintRefusal(deps, input.provenance);
        if (refused) return refused;
    }
    // The label's audience cap (plan doc-mvdipuyqraas, L3.2): no URL for a file that could not land.
    const capped = await fileCapRefusal({ storage: deps.storage, config }, ownerGaii, input.key, input.visibility, kept ? kept.workspaceRef : input.workspaceRef, input.publishGate);
    if (capped) return capped;
    // With a kept level the requester rides along whatever the level is now: the file may be public when the bytes land.
    const carry = await mintPublishCarry({ storage: deps.storage, config }, ownerGaii, input.key, keeps ? 'public' : input.visibility, input.publishGate);
    if (!carry.ok) return carry;
    // No URL for a store that cannot take the file.
    const storeRefused = await storeChoiceRefusal(deps, ownerGaii, input.store);
    if (storeRefused) return storeRefused;

    const contentType = input.mimeType ?? 'application/octet-stream';
    // Direct: the address is the store's own, for one new object; the node keeps the reference in the
    // signed token and records the file when the client completes.
    const target = input.direct
        ? await directUploadTarget(deps.storage, ownerGaii, input.store?.id, contentType, STORAGE_UPLOAD_URL_TTL_SECONDS)
        : null;
    // The operator's own setting, not a constant: a node configured for 50 MB used to mint 10 MB
    // tokens and refuse everything above it, with nothing connecting the admin page to the tool.
    const maxBytes = target ? directFileMaxBytes(config) : config.storageMaxFileSizeMb * 1024 * 1024;
    const token = await generateUploadToken({
        sub: ownerGaii,
        ...(input.provenance ? { actor: input.provenance.actor } : {}),
        utype: 'storage',
        meta: buildUploadMeta('storage', {
            key: input.key,
            mime_type: contentType,
            visibility: keeps ? undefined : input.visibility,
            as_owner: input.asOwner === true ? true : undefined,
            group_id: input.groupId,
            tags: input.tags,
            workspace_refs: input.workspaceRef || undefined,
            ai_provenance: input.provenance?.wireBlock ?? undefined,
            ai_provenance_id: input.provenance?.declaredId,
            publish_ask: carry.requester,
            store: input.store?.id || undefined,
            // Whether the writer who named the store is an operator, so the upload asks the store
            // again with these rights and not an operator's (review in portions, unit M2, M2-10).
            store_by_operator: input.store?.id ? input.store.operator === true : undefined,
            object: target?.blobRef,
            page_writer: pageWriterMeta(input.key, writer),
        }),
        maxBytes,
        contentType,
    }, STORAGE_UPLOAD_URL_TTL_SECONDS);

    return {
        ok: true,
        ...(target
            ? { uploadUrl: target.url, direct: true, uploadHeaders: target.headers, completeUrl: `${config.baseUrl}/v1/upload/${token}/complete` }
            : { uploadUrl: `${config.baseUrl}/v1/upload/${token}`,
                ...(input.direct ? { direct: false, directUnavailable: 'This file goes to the node\'s database or to a store the node cannot sign an address for, so it is uploaded through the node.' } : {}) }),
        contentType,
        maxBytes,
        expiresInSeconds: STORAGE_UPLOAD_URL_TTL_SECONDS,
        ...(closed.warning ? { warnings: [closed.warning] } : {}),
    };
}

export type StorageVisibilityResult =
    | ({ ok: true; file: StorageFileRecord } & StoragePublishOutcome)
    | { ok: false; status: number; code: 'INVALID_INPUT' | 'NOT_FOUND' | 'NOT_ORGANISM_MEMBER' | 'PUBLISH_NOT_ALLOWED' | 'LABEL_CAPS_AUDIENCE' | 'CONFLICT'; message: string };

/**
 * Change who may read one stored file: PATCH /v1/storage/{key}/visibility,
 * PATCH /v1/memory/files/{key}/visibility, and the approved publish request (apply-file.ts) all make the
 * change here. The routes validate the visibility word and the workspace binding first, because their
 * messages name their own body fields.
 *
 * `workspaceRef` is applied with visibility 'workspace' only; for any other visibility the stored
 * binding is left as it is. `publishGate` asks the publish gate when the change makes the file public:
 * on an ask the file keeps its level and the result carries `publishRequest`. `expect` is the version of the
 * row the change was decided on: 409 CONFLICT, with nothing written, when the row has another by now.
 */
export async function changeStorageFileVisibility(
    deps: StorageWriteDeps,
    ownerGaii: string,
    asked: string,
    requested: StorageFileRecord['visibility'],
    opts: { workspaceRef?: string; federated?: boolean; publishGate?: StoragePublishGate; expect?: { rowVersion?: string } } = {},
): Promise<StorageVisibilityResult> {
    const { storage, config } = deps;
    // The account's own extension's file by its short key, as removeStorageFile reads it.
    const { key, file } = await heldFile(storage, ownerGaii, asked);
    // 'group' keeps the group the file has, and this change cannot name one. A file with none would
    // open to nobody, so it is refused. A file that is not there falls through to the 404 below.
    if (requested === 'group' && file && !file.groupId) {
        return {
            ok: false, status: 400, code: 'INVALID_INPUT',
            message: 'This file has no group, and changing its visibility cannot give it one, so visibility "group" would open it to nobody. '
                + 'Upload it again with visibility "group" and group_id, or send visibility "workspace" with workspace_refs.',
        };
    }
    // 'organism:<id>' names an organism the file owner's account is an active member of.
    const audience = await organismVisibilityRefusal(storage, requested, { identity: ownerGaii, ...(opts.federated !== undefined ? { federated: opts.federated } : {}) });
    if (audience) return { ok: false, ...audience };

    // A closed node changes a file to 'members' instead of public (plan V1.6), at the doors that ask the gate.
    const closed = opts.publishGate
        ? await closedFileLevel({ storage, config }, ownerGaii, key, requested)
        : { visibility: requested, warning: null };
    const visibility = closed.visibility;
    // The label's audience cap (plan doc-mvdipuyqraas, L3.2), before the publish gate.
    const capped = await fileCapRefusal({ storage, config }, ownerGaii, key, visibility, visibility === 'workspace' ? opts.workspaceRef : undefined, opts.publishGate);
    if (capped) return capped;
    const raise = await fileRaiseAsk({ storage, config }, ownerGaii, key, visibility, opts.publishGate);
    if (raise.kind === 'refused') return { ok: false, status: raise.status, code: raise.code, message: raise.message };
    if (raise.kind === 'ask') {
        // Nothing else changes on this route: the file keeps its level and the owner is asked.
        if (!raise.existing) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'File not found' };
        const filed = await fileFilePublishRequest({ storage, config }, raise.requester, raise.existing);
        return { ok: true, file: raise.existing, ...publishOutcome(filed) };
    }

    const updated = await storage.updateFileVisibility(ownerGaii, key, visibility, visibility === 'workspace' ? opts.workspaceRef : undefined, opts.expect);
    if (!updated && opts.expect && await storage.getStorageFileMeta(ownerGaii, key)) return { ok: false, status: 409, code: 'CONFLICT', message: 'The file changed while its visibility was being changed' };
    if (!updated) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'File not found' };
    // Global on purpose: the file's visibility is what changed, and this path does not read what it
    // was, so those who could read the file until now are told as well.
    emitChange('memory');
    return { ok: true, file: updated, ...publishOutcome(null, closed.warning ?? await workspaceShareWarning(deps, ownerGaii, updated, file)) };
}
