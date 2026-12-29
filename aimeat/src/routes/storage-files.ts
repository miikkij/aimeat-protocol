/**
 * @file storage-files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Binary file storage REST API: upload (inline/presigned/chunked), list, download,
 *   delete, and public/consent access. Files are addressed by key under an owner GAII.
 * @structure
 *   - storageFilesRouter() — Express router: POST/GET/HEAD/DELETE /v1/storage, chunked upload,
 *     presigned GET /v1/download/:token, and public GET /v1/pub/:gaii/{*key}
 * @usage
 *   import { storageFilesRouter } from '../routes/storage-files.js';
 *   app.use(storageFilesRouter(config, storage));
 * @version-history
 *   2026-12-30 -- POST /v1/storage with a raw body asks the sign-in, the permissions and the target again when
 *     the body has arrived, and stores the file only while the accounts it is for stand.
 *   2026-12-30 -- POST /v1/storage with owner_scope and no visibility leaves the level to the write: a replaced
 *     file keeps its own (services/stored-files/write.ts asOwnerBy).
 *   2026-12-29 -- POST /v1/storage takes owner_scope (JSON body, or ?owner_scope=true with a raw body): an agent
 *     holding storage:write-as-owner stores the file under its owner's name (services/stored-files/owner-target.ts).
 *   2026-12-28 -- GET /v1/pub answers an app's icon and screenshot as the app's own endpoints decide who sees
 *     them, and to whom the app does not open for as a missing file (security review portion 87).
 *   2026-12-28 -- GET /v1/pub gives a closed account's file that an organism shows to the members who may
 *     read the place (security review portion 85, B-4).
 *   2026-12-27 -- GET /v1/pub answers a closed account's public and members files, and a decided app's
 *     pictures, as missing; a share, a consent and a contract still open them (consumer accounts phase 5).
 *   2026-12-25 -- `ext/<name>/...` read from a published app is the file of the extension the app means
 *     (services/component-address/address.ts readExtensionFile).
 *   2026-12-22 -- An outside party's download address lives as long as any other reader's who does not own
 *     the file, not the owner's hour (security review portion 30).
 *   2026-12-16 -- GET /v1/pub takes ?filename=, the name the bytes are saved as, cleaned as the handle
 *     mode cleans it; without it the answer is unchanged (pitfall review 2026-12-16).
 *   2026-12-15 -- GET /v1/pub asks "signed in" once (signedIn) for the held-file check and the inline answer's
 *     risk marks; the inline answer had read req.auth.sub for it, which check:identity-resolution refuses.
 *   2026-12-15 -- GET /v1/pub takes ?mode=inline: after the same access decision a small text file is
 *     answered as content_text, and any other file as the handle with a note, as the node MCP tool
 *     aimeat_storage_download answers a reference with inline: true. The CLI handler reads it.
 *   2026-12-14 -- GET /v1/pub serves the files of a data package to the holder of an EXCHANGE contract on
 *     it, at the versions the contract covers, and charges a resource CSV once (services/datapackage/
 *     contract-read.ts contractReadOfFile); a version outside the contract answers 403
 *     VERSION_NOT_IN_CONTRACT. Every other reader is answered as before (decision 2 of 2026-12-14).
 *   2026-12-14 -- GET /v1/pub serves a data package's own file at the public tier only to a reader the
 *     package's and the version's audience admit: an earlier public version of a package that was narrowed
 *     or withdrawn answers 404 to anyone else, as the API does (secaudit m11, F-fb89fd1c88).
 *   v1.21.0 -- 2026-12-13 -- POST /v1/storage with a raw body asks the per-file ceiling while it reads:
 *     a declared length over it is refused (413) before the body is read, and a body that grows past it
 *     is dropped instead of held whole (review in portions, unit M2).
 *   v1.20.0 -- 2026-12-11 -- GET /v1/pub/:gaii/{key}: a reader the guard refuses, signed in or not, gets
 *     the 404 of a missing file instead of 403 CONSENT_DENIED or NOT_ORGANISM_MEMBER, and the
 *     storage:read word is asked only of a reader the guard admits, so no answer says whether an
 *     account holds a private file under a key (f-2026-11-26-public-memory-read-private-record-existence).
 *   v1.19.1 -- 2026-12-03 -- Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   2026-11-23 -- GET /v1/pub sends a browser navigation with no credential to /v1/file-open where it
 *     answered 404, so a file link opened in a new tab reaches a signed-in person on an open node too
 *     (middleware/file-open-redirect.ts).
 *   2026-11-21 -- GET /v1/pub answers a file held for its content risk marks as absent to another person's
 *     AI; GET /v1/storage/{key}?mode=inline carries content_risk (services/content/risk-read.ts).
 *   2026-11-08 -- GET and HEAD /v1/storage/{key} ask the labels a data package version keeps, as GET /v1/pub
 *     does, through the one ask (datapackage-record/source-labels.ts storedFileShownTo) (secaudit2026nov08b round 15b).
 *   2026-11-08 -- GET /v1/pub asks about every label of a data package version's source items, not only
 *     the highest-ranked one (secaudit2026nov08b round 15).
 *   2026-11-08 -- GET /v1/pub asks the classification reader about a data package version's label source
 *     beside the file, so a version built from labelled records keeps their strictest label
 *     (secaudit2026nov08 round 14, dataproduct/sources-memory:records-source-drops-source-record-labels).
 *   2026-11-06 -- GET /v1/pub serves an attachment of a message in the caller's owner's mailbox to a
 *     caller that may read that mailbox in the owner's name (services/mailbox/attachment-read.ts); an
 *     agent holding messages:read-as-owner was refused CONSENT_DENIED no_matching_consent.
 *   2026-11-01 -- DELETE hands the shared delete its caller, so a company's page key asks what the company
 *     page route asks (services/storage-page-keys.ts; secaudit2026oct31w2 round 11); the handler is now
 *     routes/storage-files-delete.ts.
 *   2026-11-01 -- A party's resource CSV read through a purchased share is metered before it is served (plan D5.3).
 *   2026-11-01 -- GET /v1/pub takes an outside party on a data package's own files (routes/pub-party-read.ts):
 *     HTTP Basic or a party token, admitted by its named share to that package only; anything else it
 *     asks for is 404. DELETE /v1/storage/{*key} moved by pure extraction to routes/storage-files-delete.ts
 *     (800-line limit) (plan doc-mvwxcas3dom3, D3.2).
 *   2026-11-01 -- GET /v1/pub answers 410 GONE for a withdrawn data package's own file to a reader its
 *     audience admits (services/datapackage/withdraw.ts; plan doc-mvwxcas3dom3, D0.3).
 *   2026-11-01 -- GET /v1/pub reads a data package's own file (the pointer, a descriptor, a resource
 *     CSV) on the package's audience (services/datapackage/file-read.ts): an organism package's files
 *     are stored at 'private', so its members got 403 CONSENT_DENIED following the descriptor's
 *     addresses (plan doc-mvwxcas3dom3, D0.4).
 *   2026-11-01 -- GET /v1/pub of a data package version's `odps.yaml` redirects to GET
 *     /v1/datapackages/{owner}/{name}/odps, the sheet projected from the version's audience; GET
 *     /v1/download/:token moved by pure extraction to routes/storage-files-download.ts (800-line
 *     limit) (plan doc-mvwxcas3dom3, D0.1).
 *   2026-10-31 -- `direct: true` with mode 'presigned' answers an address in the object store; a large stored file redirects to its store (wish-suuret-tiedostot-virtaavat).
 *   2026-10-30 -- POST /v1/storage takes `store` (JSON) or `?store=` (raw body), the store the writer
 *     names for the bytes, for the inline write and the presigned mint; the upload answer and the list
 *     say each file's `store`; GET /v1/storage moved by pure extraction to routes/storage-files-list.ts
 *     (800-line limit) (wish-useampi-tiedostos-il-yksi-oletus-ja-tallentaja-voi-valita-s-).
 *   2026-10-26 -- GET and HEAD /v1/storage/{key} (DELETE through removeStorageFile), and /v1/pub for the account's own namespace,
 *     read the short `ext/<name>/...` of the account's own extension as its stored
 *     `ext/<account>/<name>/...` when the key as written names no file (owner namespaces, secaudit2026oct22).
 *   2026-10-21 -- A handle for a public file asked for with no credential lives the owner's TTL again
 *     (3600 s), as before 2026-10-20; the version binding closes the hole, and the shorter life was
 *     not part of it. A download URL minted before the binding is served until it expires.
 *   2026-10-21 -- The public-file reader asks isAnonymousPrincipal (secaudit 2026-10, anonymous-claim-not-signed).
 *   2026-10-20 -- A download handle names the file version it was minted for (download-token.ts `ver`),
 *     and GET /v1/download/:token answers 404 once the key holds another version, so a handle for a
 *     public file no longer serves a private re-upload. A handle asked for with no credential takes the
 *     foreign TTL on a node with anonymous mode off too (secaudit 2026-10, GET-v1-download:
 *     token-not-bound-to-file-version). The request readers moved to storage-files-request.ts
 *     (max-file-lines).
 *   2026-10-19 -- A raw-body upload whose `?key=` is not one string (repeated, so an array) gets 400
 *     "key is required" from the shared write instead of reaching it as an array (CodeQL 1755, 1756).
 *   2026-10-18 — The presigned answer carries the shared mint's `warnings` (PUBLIC_IS_SIGNED_IN_HERE, plan V1.6).
 *   2026-10-18 — POST /v1/storage (inline, raw body, presigned) without a visibility takes
 *     visibility.file_default; `visibility: 'default'` (the SDK's word) takes visibility.app_upload_default
 *     for an app grant and the file default for anyone else (plan V5.2), before validation and the gate.
 *   2026-10-18 — POST /v1/storage (inline, raw body and presigned) and PATCH /v1/storage/{key}/visibility
 *     ask the publish gate (services/storage-file-publish.ts; plan doc-mvcn6c7e4e5q, V4): a file made
 *     public by a caller the node asks the owner about keeps the level it had (a new one: private) and
 *     the answer is 202 with `publish_request`. The visibility change is the shared
 *     changeStorageFileVisibility (services/storage-file-write.ts), which the approval also runs.
 *   2026-10-17 — Visibility 'organism:<id>' (plan doc-mvcn6c7e4e5q, V3.3): GET /v1/pub serves such a
 *     file to the organism's active members and admitted agents (the shared guard, independent of the
 *     consent layer; anonymous 404, a signed-in non-member 403 NOT_ORGANISM_MEMBER). PATCH
 *     /v1/storage/{key}/visibility takes every visibility the upload takes, members, workspace and
 *     organism:<id> included, and refuses an organism the file owner's account is not a member of.
 *   2026-10-16 — The image of a shared page carries the AI label decided for the share's reader
 *     (public on an open share); it was decided as private.
 *   2026-10-16 — GET /v1/pub/:gaii/{key}?share=<org>/<ws>/<space>/<id>: a workspace-scoped image of a
 *     page shared outside its organism, for whoever the share admits (routes/organisms/share-file-pass.ts).
 *   2026-10-16 — GET /v1/pub/:gaii/{key}: a file that is not public needs storage:read from a
 *     signed-in caller that is not the account holder in person (QA audit S3-03).
 *   v1.2.0 -- 2026-10-05 -- Every classification read passes the file's workspace binding to fileTarget,
 *     so a workspace file is shown under its organism's classification (secaudit 2026-10, DATA-4).
 *   v1.1.0 -- 2026-05-30 -- MCP audit Phase 2 (F11): presigned GET /v1/download/:token + storage
 *     GET ?mode=handle|inline so binary bytes are fetched out-of-band, never base64'd into context.
 *   v1.2.0 -- 2026-06-07 -- Access parity with memory: read paths go through shared authorizeRead()
 *     (threads file.groupId so visibility:'group' is membership-checked); presigned downloads now
 *     write an audit entry; /v1/pub authenticated-but-denied returns 403 (was 404).
 *   v1.3.0 -- 2026-06-08 -- PATCH /v1/storage/:key/visibility (mirrors the memory-files route) so a
 *     document can make its embedded images public for other viewers.
 *   v1.4.0 -- 2026-06-21 -- Drop the presigned-download audit write: allowed reads are no longer
 *     audited (consent audit now records only denials + grant/revoke mutations).
 *   v1.5.0 -- 2026-07-11 -- POST /v1/storage response carries owner_gaii + embed_url/embed_markdown so a
 *     caller can embed the file with the owner-addressed /v1/pub form (see services/doc-images).
 *   v1.6.0 -- 2026-07-26 -- GET /v1/pub sends Access-Control-Allow-Origin: * and Cross-Origin-
 *     Resource-Policy: cross-origin on the PUBLIC branch only. A public file could be displayed but
 *     not read by script: the global CORS middleware resolves origins from the caller's identity and
 *     a public read carries none, so it fell back to the node default. The gated branches below are
 *     unchanged and keep the credentialed policy.
 *   v1.7.0 -- 2026-07-26 -- GET /v1/pub accepts ?mode=handle (presigned URL + metadata instead of the
 *     bytes) so an agent/liaison that may read a file it does NOT own can hand the URL to a fetch or
 *     a document parser without pulling binary through a tool result. Same guard, other representation.
 *     Also removed the unreachable cross-owner branches from GET/HEAD /v1/storage: those look the key
 *     up in the CALLER's namespace, so `file.ownerGaii !== caller` could never be true and the
 *     authorizeRead() there never ran. Cross-namespace reads have exactly one door: /v1/pub.
 *   v1.8.0 -- 2026-07-27 -- POST /v1/storage mode=presigned applies the anonymous-namespace fence
 *     before minting the token. The check sat after the presigned early return, so asking for an
 *     upload URL let an anonymous agent write outside anonymous/* — the gate belongs on the write,
 *     not on the representation the caller happens to choose.
 *   v1.9.0 -- 2026-08-01 -- TARGET-058 Phase 5 step 0b: every file response declares `charset=utf-8`
 *     when, and only when, the stored bytes pass a UTF-8 decode test (sniffedContentType). A bare
 *     `text/*` makes a browser fall back to the locale default and render UTF-8 as mojibake; these
 *     are UPLOADED bytes though, so a genuinely cp1252 .txt/.csv keeps the type it has today rather
 *     than being retyped into something its owner cannot read.
 *   v1.10.0 -- 2026-08-11 -- POST /v1/storage stores through services/storage-file-write.ts, which
 *     aimeat_storage_upload now calls too. The tool copy of this write had never run the account-wide
 *     storage quota, never charged the overage that follows it, and had no anonymous key fence, so the
 *     same upload was gated and billed through this door and neither through the tool. The presigned
 *     branch also stops hand-writing the token meta: it dropped `group_id` and `workspace_refs`, so a
 *     presigned upload asking for visibility 'group' landed bound to no group and was readable by
 *     nobody. Chunked complete still writes its own copy; it has no tool twin.
 *   v1.11.0 -- 2026-08-11 -- August 2026 audit H-26: every response that carries file bytes goes
 *     through setStoredFileHeaders() (utils/file-download-headers.ts), which adds nosniff, a
 *     Content-Disposition and a file-only CSP to the content type it already set. A file's type
 *     comes from whoever uploaded it, and GET /v1/pub serves a public file to anyone from the apex
 *     origin, so uploaded text/html or image/svg+xml was a page running next to the portal's
 *     session. Images, media, PDFs and plain text still render inline; everything else downloads.
 *   v1.12.0 -- 2026-08-15 -- DELETE goes through services/storage-file-write.ts removeStorageFile(),
 *     which aimeat_storage_delete calls too: the capability had lived on this route alone, so an
 *     agent could store a file over MCP and needed a human with a REST client to take it back. Two
 *     things travelled with the move. The anonymous key fence was a hand-copied second copy here and
 *     is now the same one the upload runs. And the response emitted only `emitChange('files')` while
 *     the upload emits `files` and `memory` -- a delete frees bytes in the budget the memory view
 *     renders exactly as an upload spends them, and the two views disagreed about it.
 *   v1.13.0 -- 2026-08-15 -- TARGET-063 A1: byte ranges are one implementation (utils/http-range.ts)
 *     and GET /v1/pub has them for the first time. Three things were wrong at once. The regex
 *     `/bytes=(\d+)-(\d*)/` does not match `bytes=-8`, the suffix range a Parquet reader opens with,
 *     so that request fell through to a 200 carrying the whole file -- a silent fallback that makes a
 *     streaming reader download everything while believing it succeeded. `Accept-Ranges` was sent by
 *     no path at all, so a client could not discover range support and correctly concluded there was
 *     none. And /v1/pub, the door a program reads a published dataset through, never looked at
 *     `Range`. Now: suffix ranges parse, an unsatisfiable byte range answers 416 with a
 *     `Content-Range: bytes STAR/size` instead of 200, and every byte-serving response (including
 *     HEAD and both /v1/pub branches) advertises `Accept-Ranges: bytes`.
 *   v1.15.0 -- 2026-09-08 -- A handle may name the file it is for: `?filename=` rides in the token
 *     and becomes the Content-Disposition the download door sends. A key is an address, and its
 *     last segment is an id for anything stored under a path — a direct-message attachment saved as
 *     `23ea6d2c`, no name and no extension. The page cannot fix this with an anchor's `download`
 *     attribute, because Content-Disposition beats it everywhere.
 *   v1.14.0 -- 2026-08-16 -- TARGET-063: a range is now READ as a range. Every door here fetched the
 *     whole file and then decided which part of it to send, so an eight-byte suffix request pulled
 *     10 MB out of the database to answer it, and a request that ended in 403 read the file on its
 *     way to being refused. Each door now takes the metadata first, runs its access decision on
 *     that, and hands serveStoredFile() a reader. Measured against Postgres through this route,
 *     10 MB file: suffix range 76 ms to 4 ms, a 64 kB window 82 ms to 3 ms, HEAD 65 ms to 2 ms.
 *   v1.16.0 -- 2026-09-13 -- A file written again under the same key stops being served stale. Every
 *     download door passes the request's conditional headers to serveStoredFile, which sends a
 *     strong ETag and answers If-None-Match / If-Modified-Since with 304 (HEAD /v1/storage sends the
 *     same ETag). GET /v1/pub keeps max-age=300 and exposes ETag and Last-Modified to scripts. POST
 *     /v1/storage answers with versioned_url, the /v1/pub address plus ?v=<this write>, which the
 *     route ignores and every cache treats as new (appdev pitfall pub-file-cache-stale-assets).
 *   v1.17.0 -- 2026-09-29 -- The list, GET /v1/pub, HEAD and GET /v1/storage pass the classification
 *     reader on the metadata, before any access decision or byte read (TARGET-082). A file the
 *     caller may not see answers as absent; a download handle is minted only after it.
 *   v1.18.0 -- 2026-09-29 -- TARGET-082 review: GET /v1/pub runs the classification reader AFTER its
 *     visibility and consent decision, as GET /v1/memory/:gaii/:key now does, so an outsider leaves no
 *     refusal row in the owner's classification audit log. An admitted caller the label hides the
 *     file from still gets 404; a caller the access decision refuses gets that refusal, as for any file.
 *   v1.19.0 -- 2026-10-08 -- AI provenance for stored files. POST /v1/storage (inline and presigned)
 *     takes ai_provenance / ai_provenance_id and answers with the file's `ai_provenance` block. Every
 *     door that serves a file's bytes or its handle sends AI-Disclosure and Link rel="ai-provenance"
 *     after its access decision (GET /v1/pub both branches and ?mode=handle, GET and HEAD
 *     /v1/storage, GET /v1/download/:token), and /v1/pub exposes both headers to scripts. PATCH
 *     /v1/storage/{*key}/visibility takes a key with slashes, so ai-speech/ and ai-images/ files go
 *     public in place.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import { setStoredFileHeaders } from '../utils/file-download-headers.js';
import { INLINE_MAX_BYTES, isInlineableMime, extractKey, requestedFilename } from './storage-files-request.js';
import { storageChunkedUploadRouter } from './storage-files-chunked.js';
import { setAcceptRanges, serveStoredFile, needsBytesForType, storedFileEtag, versionedAddress, type StoredFileReader } from '../utils/http-range.js';
import { directReadUrl } from './upload-storage.js'; import { directUploadFields } from '../services/stored-files/direct-upload-answer.js';
import type { Storage, StorageFileRecord } from '../storage/interface.js';
import { requireAuth, requireExternalPrincipal, requireScope, optionalAuth, askSignInAgain, stillAdmitted } from '../auth/middleware.js';
import { accountReadOnlyGuard } from '../middleware/account-read-only-guard.js';
import { fileAccountsNow } from '../services/stored-files/accounts.js';
import { success, error } from '../middleware/envelope.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { fileOpenRedirect } from '../middleware/file-open-redirect.js';
import { authorizeRead, PLACE_KEEPS } from '../services/access-guard.js';
import { decodeStrictBase64 } from '../utils/base64.js';
import { emitResourceUpdated, emitResourceListChanged } from '../services/resource-events.js';
import { resolveIdentity, isForeignPrincipal, localAccountName } from '../utils/gaii.js';
import { isOrganismVisibilityWord, STORED_VISIBILITY_WORDS } from '../utils/visibility-words.js';
import { isStoredVisibility } from '../services/place/visibility.js';
import { callerOf } from '../middleware/caller.js';
import { resolveFileWriteTarget } from '../services/stored-files/owner-target.js';
import { mailboxReaderOf } from '../services/owner/mailbox-reads.js';
import { mailboxAttachmentReadable } from '../services/mailbox/attachment-read.js';
import { denyScope403 } from '../auth/deny.js';
import { normalizeWorkspaceRefs } from '../utils/workspace-ref.js';
import {
    writeStorageFile, mintStorageUploadUrl, changeStorageFileVisibility, type StorageProvenanceInput,
} from '../services/stored-files/write.js';
import { storageProvenanceFromBody, uploadProvenanceBlock } from './storage-provenance-input.js';
import { loadServedProvenance, setProvenanceHeaders, provenanceItemBlock, type ServedProvenance } from '../services/ai/provenance-marks.js';
import { generateDownloadToken } from '../services/stored-files/download-token.js';
import { storageDownloadRouter } from './storage-files-download.js';
import { odpsRedirectFor } from '../services/datapackage/odps-read.js';
import { packageFileVerdict } from '../services/datapackage/file-read.js';
import { contractReadOfFile } from '../services/datapackage/contract-read.js';
import { storedFileShownTo } from '../services/datapackage-record/source-labels.js';
import { withdrawnMessage } from '../services/datapackage/withdraw.js';
import { pubEmbedUrl, pubEmbedMarkdown } from '../services/record/doc-images.js';
import { FOREIGN_HANDLE_TTL_SECONDS, OWN_HANDLE_TTL_SECONDS } from '../services/file-refs/file-refs.js';
// Named apart from this file's own byte `readerFor` below: this one is the classification reader.
import { readerFor as contentReaderFor } from '../services/classification/reader.js';
import { createOrganismHelpers, type OrganismHelpers } from './organisms/shared.js';
import { sharedPageAdmitsFile } from './organisms/share-file-pass.js';
import { uploadVisibilityOf, isAppGrantRoles } from '../services/content-defaults.js';
import { ownExtensionFileKey, readExtensionFile } from '../services/component-address/address.js';
import { appNameContext, appOfNamingRequest } from '../services/component-address/app-name-context.js';
import { storageFilesListRouter, storePlaceOf } from './storage-files-list.js';
import { storageDeleteRouter } from './storage-files-delete.js';
import { partyPubReader } from './pub-party-read.js';
import { riskForRead, fileRiskItem, heldFromReader } from '../services/content/risk-read.js';
import { fileDecided, guardTierOf, readTierOf, visibilityNow } from '../services/stored-files/withheld-file.js';

export function storageFilesRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const resolve = (req: Express.Request) => resolveIdentity(req.auth!, config.nodeId);
    /** The key as written, or, when it names no file and the account's own extension wrote it under
     *  its stored name, `ext/<account>/<name>/...` for the short `ext/<name>/...` (component-address/address.ts).
     *  Read from a published app, `ext/<name>/...` is what the extension the app means wrote. */
    const fileKeyFor = async (req: Request, account: string | undefined, gaii: string, key: string): Promise<string> => {
        const heldAt = async (at: string): Promise<string | null> => (await storage.getStorageFileMeta(gaii, at) ? at : null);
        if (key.startsWith('ext/')) {
            const auth = req.auth && !isAnonymousPrincipal(req.auth) ? req.auth : undefined;
            const app = await appOfNamingRequest({ storage, config }, { auth, headers: req.headers });
            const code = app ? appNameContext({ storage, config }, app, auth?.owner ?? null) : null;
            if (code) return (await readExtensionFile(storage, key, code, heldAt)) ?? key;
        }
        return !account || await heldAt(key) ? key : (await ownExtensionFileKey(storage, key, account)) ?? key;
    };

    /** How every download door reads its bytes: a range as a range, the whole file only when the
     *  whole file was asked for. Passed to serveStoredFile AFTER the authorization decision, which
     *  is the ordering that lets a 403 cost nothing. */
    const readerFor = (ownerGaii: string, key: string): StoredFileReader => ({
        range: (start, length) => storage.readStorageFileRange(ownerGaii, key, start, length),
        all: async () => (await storage.getStorageFile(ownerGaii, key))?.data ?? null,
        direct: () => directReadUrl(storage, ownerGaii, key),
    });

    /** The file's AI-provenance marks (`AI-Disclosure`, `Link: rel="ai-provenance"`) on a response
     *  whose read is ALREADY authorized: provenance travels with the content it describes. `full`
     *  for the owner's own view; anyone else gets the record as AIMEAT_AI_PROVENANCE_DETAIL allows. */
    // `visibility`: the surface the route knows the file is served on (a shared page's image); without
    // it the visibility predicate decides.
    const markProvenance = async (res: Response, file: StorageFileRecord, full: boolean, visibility?: 'public' | 'private'): Promise<ServedProvenance | undefined> => {
        const p = await loadServedProvenance(storage, config, file.aiProvenanceId, { full, ...(visibility ? { surface: { visibility } } : {}) });
        setProvenanceHeaders(res, p);
        return p;
    };

    /** The share helpers a shared page's image is decided with, made on first use. */
    let helpers: OrganismHelpers | null = null;
    const organismHelpers = (): OrganismHelpers => (helpers ??= createOrganismHelpers(config, storage));

    // GET /v1/download/:token — presigned download (F11). → routes/storage-files-download.ts
    router.use(storageDownloadRouter(config, storage, { readerFor, markProvenance }));

    /** What POST /v1/storage asks of its caller before a raw body, asked again after it. */
    const stillMayStore = [askSignInAgain(), accountReadOnlyGuard(config.nodeId, () => storage), requireExternalPrincipal(), requireScope('storage:write')];

    // POST /v1/storage — upload file (agent auth)
    router.post('/v1/storage', requireAuth(), requireExternalPrincipal(), requireScope('storage:write'), async (req, res) => {
        const gaii = resolve(req);

        // Accept raw body or JSON with base64 data
        const contentType = req.headers['content-type'] ?? '';
        // owner_scope (JSON body, or ?owner_scope=true with a raw body): the file lands under the owner's
        // name, for an agent holding storage:write-as-owner (services/stored-files/owner-target.ts).
        // Decided before a byte of a raw body is read. `gaii` stays the writer the provenance names.
        const ownerScope = contentType.includes('application/json') ? req.body?.owner_scope === true : req.query.owner_scope === 'true';
        const targetNow = () => {
            const at = resolveFileWriteTarget(callerOf(req, config.nodeId, storage), ownerScope, config.baseUrl);
            if (!('deny' in at)) return at;
            res.status(at.deny.status).json(error(config.nodeId, at.deny.code, at.deny.message, undefined, at.deny.details));
            return null;
        };
        const target = targetNow();
        if (!target) return;
        const holder = target.gaii;
        // Read before a raw body: the file is stored only while the accounts it is for stand.
        const accounts = await fileAccountsNow(storage, holder, gaii);
        const levelFor = (asked: string | undefined): string | undefined => (target.asOwner && asked == null
            ? undefined : uploadVisibilityOf(config, asked, isAppGrantRoles(req.auth!.roles)));
        let key: string;
        // Open only when an agent stores under its owner's name and names no level: the write then keeps
        // the level of the file it replaces, and gives a new one the default.
        let visibility: string | undefined;
        let fileData: Buffer;
        let mimeType: string;
        let federateFlag = false;
        let groupId: string | undefined;
        let workspaceRef: string | undefined;
        // The writer, and what it said about how the bytes were made (services/stored-files/write.ts
        // decides). A raw-body upload carries no statement: the writer alone decides its record.
        let provenance: StorageProvenanceInput & { wireBlock?: unknown } = { actor: gaii, scopes: req.auth!.scopes, pipeline: 'rest.storage' };
        // The store the writer named for the bytes (`own:<name>`, `node:<name>`): the JSON body's
        // `store`, or `?store=` with a raw body. Checked by the shared write with the caller's rights.
        const storeOf = async (raw: unknown) => (typeof raw === 'string' && raw
            ? { id: raw.slice(0, 100), operator: await callerOf(req, config.nodeId, storage).operator() } : undefined);
        let store = await storeOf(req.query.store);

        if (contentType.includes('application/json')) {
            const { key: k, visibility: asked, data, mime_type, mode, federate: reqFederate, group_id: reqGroupId, workspace_ref: reqWorkspaceRef, workspace_refs: reqWorkspaceRefs, store: reqStore } = req.body ?? {};
            store = (await storeOf(reqStore)) ?? store;
            federateFlag = reqFederate === true;
            // The node's starting level (plan V5.2), before anything reads the level: 'default' (the
            // SDK's word) is the app-upload default for an app grant; none at all is the file default.
            const v = levelFor(asked as string | undefined);
            const stated = storageProvenanceFromBody(req.body, gaii, 'rest.storage', req.auth!.scopes);
            if (!stated.ok) {
                res.status(400).json(error(config.nodeId, 'INVALID_PROVENANCE', 'The ai_provenance block does not validate.', undefined, { violations: stated.violations }));
                return;
            }
            provenance = stated.provenance;

            // --- PRESIGNED MODE: return upload URL ---
            // The key fence and the token meta are the shared ones (services/stored-files/write.ts).
            // Hand-writing the meta here is how `group_id` and `workspace_refs` used to be dropped at
            // mint: a presigned upload asking for visibility 'group' landed bound to no group and was
            // then readable by nobody.
            if (mode === 'presigned') {
                const minted = await mintStorageUploadUrl({ storage, config }, holder, {
                    key: k ? String(k) : '',
                    mimeType: mime_type as string | undefined,
                    visibility: v as string | undefined,
                    groupId: reqGroupId as string | undefined,
                    workspaceRef: normalizeWorkspaceRefs(reqWorkspaceRefs, reqWorkspaceRef) || undefined,
                    provenance,
                    publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}) },
                    ...(store ? { store } : {}),
                    ...(target.asOwner ? { asOwner: true } : {}),
                    ...(req.body?.direct === true ? { direct: true } : {}),
                });
                if (!minted.ok) {
                    res.status(minted.status).json(error(config.nodeId, minted.code, minted.message));
                    return;
                }
                res.json(success(config.nodeId, {
                    upload_url: minted.uploadUrl,
                    upload_method: 'PUT',
                    content_type: minted.contentType,
                    max_size_bytes: minted.maxBytes,
                    expires_in_seconds: minted.expiresInSeconds,
                    ...directUploadFields(minted),
                    // A closed node lands the file at 'members' instead of public (plan V1.6).
                    ...(minted.warnings ? { warnings: minted.warnings } : {}),
                }));
                return;
            }

            if (!k || !data) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'key and data (base64) are required'));
                return;
            }
            const decoded = decodeStrictBase64(data);
            if (!decoded) {
                res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'data must be base64-encoded'));
                return;
            }
            key = k;
            visibility = v;
            groupId = visibility === 'group' ? reqGroupId : undefined;
            // A 'workspace' file that names no workspace is refused by the shared write below, which
            // is also where the raw-body branch meets the same rule.
            workspaceRef = visibility === 'workspace' ? normalizeWorkspaceRefs(reqWorkspaceRefs, reqWorkspaceRef) : undefined;
            fileData = decoded;
            mimeType = mime_type ?? 'application/octet-stream';
        } else {
            // Raw body upload
            // A repeated `?key=` arrives as an array; it is no key, and the shared write refuses ''.
            const queryKey: unknown = req.query.key;
            key = typeof queryKey === 'string' ? queryKey : queryKey === undefined ? `file-${Date.now()}` : '';
            visibility = levelFor(req.query.visibility as string | undefined);
            // The per-file ceiling is asked while the body is read, not after it is held whole: a body
            // that declares more is refused before a byte is read, and one that grows past it (no
            // declared length) is read and dropped, so the refusal still reaches the client (review
            // in portions, unit M2).
            const fileMax = config.storageMaxFileSizeMb * 1024 * 1024;
            const tooLarge = () => res.status(413).json(error(config.nodeId, 'QUOTA_EXCEEDED', `File size exceeds ${config.storageMaxFileSizeMb}MB limit`));
            if (Number(req.headers['content-length'] ?? 0) > fileMax) {
                res.setHeader('Connection', 'close');
                tooLarge();
                return;
            }
            const chunks: Buffer[] = [];
            let read = 0;
            for await (const chunk of req) {
                const b = typeof chunk === 'string' ? Buffer.from(chunk) : chunk as Buffer;
                read += b.length;
                if (read > fileMax) { chunks.length = 0; continue; }
                chunks.push(b);
            }
            if (read > fileMax) {
                tooLarge();
                return;
            }
            // What was asked before the body is asked again now that it is here, with the same answers: the
            // sign-in, storage:write, a read only account, and the word for the owner's name.
            if (!(await stillAdmitted(req, res, stillMayStore)) || !targetNow()) return;
            provenance = { ...provenance, scopes: req.auth!.scopes };
            fileData = Buffer.concat(chunks);
            mimeType = contentType || 'application/octet-stream';
        }

        // The key fence, the two size ceilings, the record shape and the change
        // events are the shared write (services/stored-files/write.ts). This handler parses the
        // request and renders the answer; the decisions belong to every door that stores a file.
        const written = await writeStorageFile({ storage, config, emitResourceUpdated, emitResourceListChanged }, holder, {
            key,
            data: fileData,
            accounts,
            mimeType,
            visibility: visibility as StorageFileRecord['visibility'] | undefined,
            ...(target.asOwner ? { asOwnerBy: gaii } : {}),
            groupId,
            workspaceRef,
            federate: federateFlag === true,
            provenance,
            // Making the file public asks the node's publish gate (plan doc-mvcn6c7e4e5q, V4).
            publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}) },
            ...(store ? { store } : {}),
        });
        if (!written.ok) {
            res.status(written.status).json(error(config.nodeId, written.code, written.message));
            return;
        }
        const { file } = written;

        // 202 when the file was stored at the level it had and making it public waits for the owner.
        res.status(written.publishRequest ? 202 : 201).json(success(config.nodeId, {
            ...(written.publishRequest ? { publish_request: written.publishRequest } : {}),
            ...(written.warnings?.length ? { warnings: written.warnings } : {}),
            // The record the file carries: the one attached, declared or stamped above.
            ...await uploadProvenanceBlock(storage, config, file.aiProvenanceId),
            key: file.key,
            // Where the bytes went: `database`, `node:<name>` or `own:<name>`.
            store: storePlaceOf(file),
            owner_gaii: file.ownerGaii,
            size: file.size,
            mime_type: file.mimeType,
            visibility: file.visibility,
            federate: file.federate ?? false,
            created_at: file.createdAt,
            // Ready-to-embed, owner-addressed URL. Embedding this in a workspace document scopes the file
            // to that workspace's members on save (never the public internet) — use it, not /v1/storage/<key>.
            embed_url: pubEmbedUrl(file.ownerGaii, file.key),
            embed_markdown: pubEmbedMarkdown(file.ownerGaii, file.key),
            // The same address with ?v=<this write>. GET /v1/pub answers with five minutes of browser
            // freshness and a re-upload replaces the file under the same key, so a page or manifest
            // that points at this one gets the new bytes at once. embed_url stays unversioned: the
            // document image normaliser reads a /v1/pub path as owner plus key.
            versioned_url: versionedAddress(pubEmbedUrl(file.ownerGaii, file.key), file),
        }, [
            // A file stored under the owner's name is read by reference, as the owner's other files are.
            { description: 'Download this file', method: 'GET', url: target.asOwner ? pubEmbedUrl(file.ownerGaii, file.key) : `/v1/storage/${encodeURIComponent(key)}` },
            { description: 'List all files', method: 'GET', url: '/v1/storage' },
        ]));
    });

    // GET /v1/storage — list storage items (routes/storage-files-list.ts)
    router.use(storageFilesListRouter(config, storage));

    // PATCH /v1/storage/{*key}/visibility — change a file's visibility (owner of the file only).
    // Mirrors PATCH /v1/memory/files/:key/visibility. Lets a document make its embedded images
    // public so other viewers can load them, and a speech clip or a picture the node stored under
    // ai-speech/ or ai-images/ go public in place: the key may hold slashes. It was a single-segment
    // `:key` until 2026-10-08, so those keys answered 404 here. The file keeps its AI-provenance
    // record, and a public file makes that record resolvable by anyone.
    router.patch('/v1/storage/{*key}/visibility', requireAuth(), requireExternalPrincipal(), requireScope('storage:write'), async (req, res) => {
        const gaii = resolve(req);
        const key = extractKey(req.params);
        const { visibility, workspaceRef, workspace_refs, workspace_ref } = req.body ?? {};

        // Every visibility the upload takes (2026-10-17), as PATCH /v1/memory/files/{key}/visibility
        // does: 'workspace' (re)binds to one or more "<org>/<ws>", 'organism:<id>' names an organism
        // the file owner's account is an active member of. 'group' keeps the group the file has, and
        // the shared change refuses it on a file that has none.
        if (!isStoredVisibility(visibility)) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
                `visibility must be one of: ${STORED_VISIBILITY_WORDS.join(', ')}, or "organism:<organism id>"`));
            return;
        }
        const wsRefStr = normalizeWorkspaceRefs(workspace_refs, workspace_ref ?? workspaceRef);
        if (visibility === 'workspace' && !wsRefStr) {
            res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'visibility "workspace" requires workspace_refs (or workspace_ref) as one or more "<organismId>/<workspaceId>"'));
            return;
        }
        // The organism membership, the publish gate, the change and its event: one service function,
        // which PATCH /v1/memory/files/{key}/visibility and an approved publish request run too.
        const changed = await changeStorageFileVisibility({ storage, config }, gaii, key, visibility, {
            workspaceRef: wsRefStr, federated: isForeignPrincipal(req.auth),
            publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}) },
        });
        if (!changed.ok) {
            res.status(changed.status).json(error(config.nodeId, changed.code, changed.message));
            return;
        }
        const updated = changed.file;

        // 202 when the file keeps its level and making it public waits for the owner.
        res.status(changed.publishRequest ? 202 : 200).json(success(config.nodeId, {
            ...(changed.publishRequest ? { publish_request: changed.publishRequest } : {}),
            ...(changed.warnings?.length ? { warnings: changed.warnings } : {}),
            key: updated.key, visibility: updated.visibility,
            ...await uploadProvenanceBlock(storage, config, updated.aiProvenanceId),
        }));
    });

    // -----------------------------------------------
    // Chunked Upload — Large file support
    // Mounted HERE, before the wildcard {*key} routes, so /v1/storage/upload/... is not
    // swallowed by them. → routes/storage-files-chunked.ts
    // -----------------------------------------------
    router.use(storageChunkedUploadRouter(config, storage));

    // -----------------------------------------------
    // Public file access — no auth required for "public" visibility files.
    // Mirrors the /v1/memory/:gaii/:key pattern.
    // Registered BEFORE wildcard {*key} routes to take priority.
    // -----------------------------------------------

    // GET /v1/pub/:gaii/{*key} — public file download (optional auth for consent-based access)
    // Enables <img src="..."> and direct links for public files.
    // Non-public files can be accessed if caller has consent grant.
    router.get('/v1/pub/:gaii/{*key}', optionalAuth(), async (req, res) => {
        const gaii = req.params.gaii as string;
        // The account's own (and its agents') short-name address of its own extension's file; for
        // anybody else the key is read as written.
        const sameAccount = !!req.auth?.owner && !isAnonymousPrincipal(req.auth) && localAccountName(gaii) === req.auth.owner;
        const key = await fileKeyFor(req, sameAccount ? req.auth!.owner : undefined, gaii, extractKey(req.params));
        // A data package's ODPS sheet is projected when it is read, from the version's audience
        // (services/datapackage/odps-read.ts); a sheet stored at publish said public for every package.
        const sheet = odpsRedirectFor(config.nodeId, gaii, key);
        if (sheet) { res.redirect(302, sheet); return; }
        // Metadata first, and the bytes only after the access decision below. The authorization
        // inputs — visibility, groupId, workspaceRef — all live in the metadata, so a request that
        // ends in 403 or 404 no longer reads a 25 MB file on its way there.
        // A browser's new tab carries no session (middleware/file-open-redirect.ts). Where this route
        // answers a caller with no credential 404, a page navigation goes to the open page instead,
        // which reads the file with the session. Every such answer redirects alike, a missing file
        // included, so the redirect tells a stranger no more than the 404 did; an <img>, a fetch and an
        // API caller keep the 404.
        const anonymousCaller = !req.auth?.sub || isAnonymousPrincipal(req.auth);
        const openPage = anonymousCaller ? fileOpenRedirect(req) : null;
        const absent = (): void => {
            if (openPage) { res.setHeader('Cache-Control', 'no-store'); res.redirect(302, openPage); return; }
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Public file not found'));
        };
        const file = await storage.getStorageFileMeta(gaii, key);
        if (!file) { absent(); return; }
        // ?filename= is the name the bytes are SAVED as (Content-Disposition), cleaned to a bare file
        // name as the handle mode does. A browser ignores <a download> on another origin (MDN), so an
        // app on its own subdomain had no other way to name a download: a CV was saved as
        // `cv.file.resume-json`. Without the parameter the answer is what it was.
        const saveAs = requestedFilename(req);
        const named = saveAs ? { ...file, downloadName: saveAs } : file;
        // The classification reader (TARGET-082) runs once the access decision below has admitted the
        // caller, so an outsider writes no refusal row into the owner's classification audit log
        // (TARGET-082 review). A file the admitted caller may not see answers as absent.
        // A data package version built from labelled content keeps the labels of its source items
        // (services/datapackage-record/source-labels.ts), asked beside the file's own.
        // A file held for its content risk marks is absent to another person's AI too
        // (services/content/risk-read.ts heldFromReader); a caller with no credential is not asked.
        // A caller with a credential that is not the anonymous identity: the one test of "signed in" here,
        // for the held-file check below and the risk marks of an inline answer.
        const signedIn = !!req.auth && !isAnonymousPrincipal(req.auth);
        const hiddenFromCaller = async (): Promise<boolean> =>
            !(await storedFileShownTo({ storage, config }, contentReaderFor({ storage, config }, req.auth), gaii, key, file))
            || (signedIn
                && await heldFromReader({ storage, config }, callerOf(req, config.nodeId, storage), { kind: 'file', owner: gaii, key }));

        // ?mode=handle — answer an ALLOWED read with a presigned URL + metadata instead of the bytes.
        // Same access decision as the byte path (this runs only after it passes); the caller just gets
        // a URL it can hand to a fetch, a document parser or a human. A file the caller does not own
        // gets the shorter TTL: the handle survives a revoked grant until it expires.
        // ?mode=inline — the same allowed read answered with the text itself when the file is small and
        // text, as the node MCP tool aimeat_storage_download answers a reference with inline: true; any
        // other file gets the handle with a note saying why.
        const mode = Array.isArray(req.query.mode) ? req.query.mode[0] : req.query.mode;
        const handleMode = mode === 'handle' || mode === 'inline';
        // `open`: only the file's public or members visibility let this reader in (services/stored-files/download-token.ts).
        const sendHandle = async (accessorGaii: string, prov: ServedProvenance | undefined, open: boolean): Promise<void> => {
            if (mode === 'inline' && file.size <= INLINE_MAX_BYTES && isInlineableMime(file.mimeType)) {
                const whole = await storage.getStorageFile(gaii, key);
                if (whole) {
                    // The content risk marks travel with the text to a signed-in reader (services/content/risk-read.ts).
                    const [risk] = signedIn
                        ? (await riskForRead({ storage, config }, callerOf(req, config.nodeId, storage), [fileRiskItem(gaii, file.key, whole.data, file.mimeType)])).items
                        : [];
                    res.json(success(config.nodeId, {
                        ...(risk?.warning ? { content_risk_warning: risk.warning } : {}),
                        ref: `${gaii}/${key}`, owner_gaii: gaii, key, mode: 'inline',
                        mime_type: file.mimeType, size: file.size,
                        content_text: whole.data.toString('utf8'), resource_uri: `aimeat://storage/${encodeURIComponent(key)}`,
                        ...provenanceItemBlock(prov),
                        ...(risk ? { content_risk: risk } : {}),
                    }));
                    return;
                }
            }
            const ttl = accessorGaii === gaii ? OWN_HANDLE_TTL_SECONDS : FOREIGN_HANDLE_TTL_SECONDS;
            const token = await generateDownloadToken(
                { sub: gaii, key, mimeType: file.mimeType, size: file.size, version: file.createdAt, filename: requestedFilename(req), open: open && !sameAccount }, ttl,
            );
            res.json(success(config.nodeId, {
                ref: `${gaii}/${key}`, owner_gaii: gaii, key, mode: 'handle',
                mime_type: file.mimeType, size: file.size, visibility: file.visibility,
                download_url: `${config.baseUrl}/v1/download/${token}`,
                download_method: 'GET', expires_in_seconds: ttl,
                note: mode === 'inline'
                    ? 'inline refused (file too large or not text) — returning a handle instead'
                    : 'Binary content is NOT inlined. GET download_url to fetch the bytes out-of-band.',
                // How the bytes were made, the record and where it resolves (`ai_provenance`).
                ...provenanceItemBlock(prov),
            }, [{ description: 'Fetch the file bytes', method: 'GET', url: `/v1/download/${token}` }]));
        };

        // A data package's own file is read on the package's audience (services/datapackage/file-read.ts):
        // an organism or private package's files are stored at 'private', which the tier rules below
        // open to nobody but a consent holder, so a member following the descriptor read nothing.
        // An outside party reads the files of a package shared with it, and nothing else (routes/pub-party-read.ts).
        const party = await partyPubReader(req, res, { storage, config }, gaii, key);
        if (party === null) return;
        const partySub = party === 'none' ? undefined : party.reader.sub;
        // An account holding an EXCHANGE contract on the package reads the files of the versions the
        // contract covers, as on REST, OData and MCP: the service decides it and meters a CSV read
        // (services/datapackage/contract-read.ts). A reader the audience admits gets no contract answer.
        const contract = party === 'none' ? await contractReadOfFile({ storage, config }, req.auth, gaii, key) : null;
        if (contract && !contract.ok) { res.status(contract.status).json(error(config.nodeId, contract.code, contract.message)); return; }
        const pkg = await packageFileVerdict(storage, gaii, key, party !== 'none' ? party.reader : contract ? contract.reader : req.auth);
        if ((party !== 'none' || contract) && pkg.kind !== 'open') { res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Public file not found')); return; }
        if (party !== 'none') { if (!(await party.charge())) return; party.served(); }
        if (contract) {
            const paid = await contract.charge();
            if (!paid.ok) { res.status(paid.status).json(error(config.nodeId, paid.code, paid.message)); return; }
        }
        if (pkg.kind === 'withdrawn') { res.status(410).json(error(config.nodeId, 'GONE', withdrawnMessage(key.split('/')[1], pkg.withdrawnAt))); return; }
        // A package's own file whose package or version audience refuses this reader is not served by
        // the public tier it was stored at: an earlier version stays at 'public' after the package is
        // narrowed or withdrawn, and the API refuses the same reader (F-fb89fd1c88). A file stored
        // below public still goes to the consent rules below.
        if (pkg.kind === 'closed' && file.visibility === 'public') { absent(); return; }
        // A closed account's public file is read as a private one, so a share or a consent still opens it
        // (services/stored-files/withheld-file.ts). A package's own file was decided above, on the package.
        const byRight = party !== 'none' || !!contract;
        const account = signedIn && !isForeignPrincipal(req.auth) ? req.auth!.owner : null;
        // One file of an open package may be decided against by itself; a contract or a share still reads it.
        if (pkg.kind === 'open' && !byRight && fileDecided(gaii, key, file.visibility, account)) { absent(); return; }
        // A picture of an app that does not open for this caller is a private file to them. For whom it does
        // open the answer stays out of shared caches (`limited`).
        const { visibility: now, limited } = await visibilityNow({ storage, config }, gaii, key, file.visibility, account ? req.auth! : null);
        const tier = pkg.kind === 'open' ? file.visibility : readTierOf(gaii, key, now, account);
        const withheld = tier !== file.visibility;
        if (pkg.kind === 'open' && file.visibility !== 'public') {
            if (await hiddenFromCaller()) { absent(); return; }
            const viewer = req.auth?.sub ? resolveIdentity(req.auth, config.nodeId) : gaii;
            const prov = await markProvenance(res, file, !!req.auth?.sub && viewer === gaii);
            // An outside party has no session and is not the owner: its handle outlives a stopped party or an
            // ended share by the short lifetime of every reader who does not own the file.
            if (handleMode) { await sendHandle(partySub ?? viewer, prov, !byRight && file.visibility === 'members'); return; }
            res.setHeader('Cache-Control', 'private, max-age=300');
            if (!await serveStoredFile(res, named, req.headers.range, readerFor(gaii, key), { headOnly: req.method === 'HEAD', conditionals: req.headers })) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Public file not found'));
            }
            return;
        }

        // Public files are always accessible (audited when the consent layer is on,
        // mirroring memory's public read).
        if (tier === 'public') {
            await authorizeRead(storage, config, {
                ownerGaii: gaii,
                accessorGaii: req.auth?.sub ?? 'anonymous',
                resourceKey: `storage:${key}`,
                visibility: 'public',
                action: 'read',
            });
            if (await hiddenFromCaller()) { absent(); return; }
            const viewer = req.auth?.sub ? resolveIdentity(req.auth, config.nodeId) : 'anonymous';
            const prov = await markProvenance(res, file, viewer === gaii);
            // A caller with no credential gets the handle the owner's GAII would: it lives the owner's
            // hour, as it always has. The handle names the file version it was minted for, so a later
            // private re-upload under the key is not served through it whatever its TTL.
            if (handleMode) { await sendHandle(partySub ?? (req.auth?.sub ? viewer : gaii), prov, !byRight && !limited); return; }
            // A public file is world-readable by definition, and for a long time only by <img>: a
            // script that fetched the same bytes got no Access-Control-Allow-Origin and was blocked.
            // The global CORS middleware resolves allowed origins from the CALLER's identity, and a
            // public read carries none, so it fell back to the node default and app origins missed.
            // '*' is the honest answer for content that needs no credentials to read — the same
            // header the app-template, library-pack and font routes already send — and it is set
            // ONLY on this branch: the consent-gated paths below keep the credentialed policy.
            // `Cross-Origin-Resource-Policy` lets the bytes be drawn into a canvas and read back.
            //
            // All three are set BEFORE the range branches so a 206 and a 416 carry them too: a
            // cross-origin reader that gets its bytes but not its error is worse off than one that
            // gets neither. `Access-Control-Expose-Headers` is what makes `Content-Range` readable
            // from a browser at all — without it a fetch() sees the 206 and none of its geometry.
            // A picture that is not everybody's (`limited`) keeps the credentialed policy and a private cache.
            if (!limited) {
                res.setHeader('Access-Control-Allow-Origin', '*');
                res.setHeader('Cross-Origin-Resource-Policy', 'cross-origin');
            }
            // ETag and Last-Modified are exposed so a script can revalidate or compare what it holds,
            // and AI-Disclosure and Link so a page that plays a public speech clip can read its label.
            res.setHeader('Access-Control-Expose-Headers', 'Content-Range, Accept-Ranges, Content-Length, ETag, Last-Modified, AI-Disclosure, Link');
            // Five minutes of freshness stays (decided 2026-09-13), and serveStoredFile adds the ETag
            // that lets a browser revalidate with a 304 once it runs out. A re-upload inside that
            // window is reached through the versioned address the upload answer hands out, since
            // the query is ignored here and `?v=` is a different cache entry.
            res.setHeader('Cache-Control', `${limited ? 'private' : 'public'}, max-age=300`);
            // THE DOOR A DATA PACKAGE IS READ THROUGH, and until now the only one with no range
            // support at all: every partial request came back 200 with the whole file, so a reader
            // asking for eight bytes downloaded everything and was told it had succeeded.
            //
            // serveStoredFile also carries the hardening this branch exists for. Anyone on the
            // internet reaches it, the bytes come back from the apex origin, and their type is
            // whatever the uploader said it was, so an uploaded page would run as the portal. Images,
            // media, PDFs and plain text still render; everything else is saved rather than shown.
            if (!await serveStoredFile(res, named, req.headers.range, readerFor(gaii, key), { headOnly: req.method === 'HEAD', conditionals: req.headers })) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Public file not found'));
            }
            return;
        }

        // A workspace-scoped image of a page shared outside the organism, asked for with the page it is
        // in (?share=<org>/<ws>/<space>/<id>): served to whoever that page's share admits
        // (routes/organisms/share-file-pass.ts). The file keeps its visibility.
        const sharedOn = req.query.share !== undefined ? await sharedPageAdmitsFile(organismHelpers(), { storage, config }, req, file, gaii, key) : null;
        if (sharedOn) {
            if (await hiddenFromCaller()) { absent(); return; }
            await markProvenance(res, file, false, sharedOn);
            res.setHeader('Cache-Control', 'private, max-age=300');
            if (!await serveStoredFile(res, named, req.headers.range, readerFor(gaii, key), { headOnly: req.method === 'HEAD', conditionals: req.headers })) {
                res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Public file not found'));
            }
            return;
        }

        // An attachment of a message the caller may read in its owner's name (messages:read-as-owner,
        // or an app holding messages:read) is read with the message, consent layer or not
        // (services/mailbox/attachment-read.ts). The storage:read check below still applies.
        const mailboxReader = req.auth?.sub && !isAnonymousPrincipal(req.auth) ? mailboxReaderOf(req.auth, config.nodeId) : null;
        const viaMailbox = mailboxReader ? await mailboxAttachmentReadable(storage, mailboxReader, gaii, key) : false;

        // Consent layer off → preserve the legacy existence-hiding behavior. An 'organism:<id>' file is
        // decided by membership, not consent, so it goes on to the guard either way.
        // So does a closed account's file, for the members of an organism that shows it (below).
        if (!config.consentEnabled && !viaMailbox && !withheld && !isOrganismVisibilityWord(file.visibility)) { absent(); return; }

        // Same access decision + audit as memory, threading file.groupId (visibility:'group'),
        // file.workspaceRef + the accessor's sub/owner (visibility:'workspace' → canReadWorkspace).
        // An anonymous caller holding a matching grant can still be allowed (parity with the prior
        // behavior). The <img>-loadable path for a NON-public file is: the reader's app blob-fetches
        // /v1/pub with the reader's Bearer, and this decision gates it.
        const isAnonymous = anonymousCaller;
        // Resolve to the GHII/GAII — an OWNER session carries a BARE `sub`, but consent grants and the
        // workspace manifest gate are keyed under the resolved identity (owner@node). Passing the bare
        // name would miss the grant. This mirrors what the workspace route (canReadWorkspace) resolves.
        const accessorGaii = isAnonymous ? 'anonymous' : resolveIdentity(req.auth!, config.nodeId);
        // 'members' = any authenticated node user; authorizeRead trusts the caller to reject the shared
        // anonymous identity, so gate it here — a token-less <img> must not read a members-only file.
        // A withheld file has no reader without a sign-in left, so the guard is not asked and writes no denial row.
        if ((file.visibility === 'members' || withheld) && isAnonymous) { absent(); return; }
        const result = viaMailbox ? { allowed: true, reason: 'mailbox_attachment' } : await authorizeRead(storage, config, {
            ownerGaii: gaii,
            accessorGaii,
            resourceKey: `storage:${key}`,
            visibility: withheld ? guardTierOf(gaii, key, now, account) : tier,
            ...(withheld ? { noAudit: true } : {}),
            groupId: file.groupId,
            workspaceRef: file.workspaceRef,
            accessorSub: req.auth?.sub,
            accessorOwner: req.auth?.owner as string | undefined,
            accessorFederated: isForeignPrincipal(req.auth),
            action: 'read',
        });

        // A reader the guard refuses, signed in or not, gets the answer of a missing file, as on
        // GET /v1/memory/:gaii/:key: 403 CONSENT_DENIED or NOT_ORGANISM_MEMBER for a file that exists
        // and 404 for one that does not told a stranger which files an account holds
        // (f-2026-11-26-public-memory-read-private-record-existence). The guard's audit row keeps the reason.
        if (!result.allowed) { absent(); return; }
        const placeKeeps = result.reason === PLACE_KEEPS;
        // Without the consent layer nothing else opens a closed account's file.
        if (withheld && !placeKeeps && !viaMailbox && !config.consentEnabled) { absent(); return; }
        // A signed-in caller the guard admits, that is not the account holder in person, reads a file
        // that is not public only with storage:read, the word GET /v1/storage/{key} asks. An app grant
        // resolves to its owner's GHII, so authorizeRead answers `owner` for it, and an app granted one
        // unrelated word read the owner's private files by key here (QA audit S3-03). A public file that
        // an organism keeps for its members asks no word, as before its account closed.
        if (!isAnonymous && !(placeKeeps && file.visibility === 'public') && !callerOf(req, config.nodeId, storage).has('storage:read')) {
            denyScope403(req, res, ['storage:read'],
                'Reading a file that is not public needs the "storage:read" scope. Ask the owner to grant it, or read only public files.');
            return;
        }
        if (await hiddenFromCaller()) { absent(); return; }

        const consentedProv = await markProvenance(res, file, accessorGaii === gaii);
        if (handleMode) { await sendHandle(accessorGaii, consentedProv, result.reason === 'members_data'); return; }
        // Same range contract as the public branch. A consented reader is reading the same kind of
        // artefact through a narrower door, and a door that answers ranges only when the file is
        // public would make "share this dataset with one buyer" a strictly worse product than
        // "publish it to everyone".
        if (!await serveStoredFile(res, named, req.headers.range, readerFor(gaii, key), { headOnly: req.method === 'HEAD', conditionals: req.headers })) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Public file not found'));
        }
    });

    // -----------------------------------------------
    // Authenticated file access routes — use {*key} wildcard to support
    // keys containing slashes (e.g. "images/photo.png").
    // Express 5 path-to-regexp v8 auto-decodes %xx in params,
    // so no manual decodeURIComponent needed.
    // -----------------------------------------------

    // HEAD /v1/storage/{*key} — file metadata (agent auth)
    // Must be registered before GET to prevent Express auto-HEAD via GET handler
    router.head('/v1/storage/{*key}', requireAuth(), requireExternalPrincipal(), requireScope('storage:read'), async (req, res) => {
        const gaii = resolve(req);
        const key = await fileKeyFor(req, req.auth?.owner, gaii, extractKey(req.params));
        // This route is namespaced to the caller: the lookup above already scopes to `gaii`, so a
        // file belonging to anyone else is simply absent here. Cross-namespace reads (an agent
        // reading its owner's file, a group/workspace share) go through GET /v1/pub/:gaii/{key},
        // which runs the authorizeRead() guard.
        //
        // Metadata only: a HEAD answers entirely out of it, and reading the bytes to send none of
        // them is what made a range reader's first probe cost a full download.
        // A data package version's file asks the labels the version keeps too, as GET /v1/pub does.
        const meta = await storage.getStorageFileMeta(gaii, key);
        const file = meta ? await storedFileShownTo({ storage, config }, contentReaderFor({ storage, config }, req.auth), gaii, key, meta) : undefined;
        if (!file) {
            // ASCII only: a header value with a non-ASCII character (an em dash, say) makes Node throw
            // ERR_INVALID_CHAR and turns this 404 into a 500.
            res.setHeader('X-AIMEAT-Hint', 'Own namespace only - for a file owned by someone else use GET /v1/pub/{owner}/{key}');
            res.status(404).end();
            return;
        }

        // Same headers as the GET below, so a client cannot learn one answer from HEAD and meet a
        // different one when it fetches the bytes. `Accept-Ranges` above all: a range reader probes
        // with HEAD first and decides from this header alone whether to stream or to download.
        //
        // The bytes are read here for one reason only: a file stored before the UTF-8 verdict
        // existed keeps its charset in its content, so answering from metadata alone would have HEAD
        // say `text/csv` and the GET say `text/csv; charset=utf-8`. Everything written since answers
        // without the read, which is the case this route is on the hot path for.
        const withBytes = needsBytesForType(file) ? await storage.getStorageFile(gaii, key) : null;
        setStoredFileHeaders(res, withBytes ?? file);
        setAcceptRanges(res);
        // The validator the GET sends, so a HEAD probe and the fetch after it agree on the version.
        const etag = storedFileEtag(file);
        if (etag) res.setHeader('ETag', etag);
        res.setHeader('Content-Length', file.size);
        res.setHeader('X-AIMEAT-Visibility', file.visibility);
        res.setHeader('X-AIMEAT-Created', file.createdAt);
        // The marks the GET sends, so a HEAD probe learns how the bytes were made without them.
        await markProvenance(res, file, true);
        res.status(200).end();
    });

    // GET /v1/storage/{*key} — download file (agent auth)
    router.get('/v1/storage/{*key}', requireAuth(), requireExternalPrincipal(), requireScope('storage:read'), async (req, res) => {
        const gaii = resolve(req);
        const key = await fileKeyFor(req, req.auth?.owner, gaii, extractKey(req.params));
        // Namespaced to the caller (see the HEAD handler above): a file owned by anyone else is not
        // reachable here at all. The named alternative in the 404 is the whole point — an agent asked
        // for its OWNER's file by bare key and got a blank "not found" that read as data loss.
        // The classification reader (TARGET-082): a file this caller may not see answers as absent, and a
        // data package version's file asks the labels the version keeps too, as GET /v1/pub does.
        const meta = await storage.getStorageFileMeta(gaii, key);
        const file = meta ? await storedFileShownTo({ storage, config }, contentReaderFor({ storage, config }, req.auth), gaii, key, meta) : undefined;
        if (!file) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND',
                `File not found in your namespace: ${key}. This route reads only your own files - for a file owned by someone else (e.g. your owner's upload or a DM attachment) use GET /v1/pub/{owner}/{key}.`));
            return;
        }

        // How the bytes were made, on every representation below: the owner's own file, its whole record.
        const prov = await markProvenance(res, file, true);
        // F11: ?mode=handle | inline — return a JSON handle instead of raw bytes, so callers
        // (e.g. the connector MCP) never pull binary into the model context. Default = raw bytes.
        const mode = (Array.isArray(req.query.mode) ? req.query.mode[0] : req.query.mode) as string | undefined;
        if (mode === 'handle' || mode === 'inline') {
            const resourceUri = `aimeat://storage/${encodeURIComponent(key)}`;
            if (mode === 'inline') {
                if (file.size > INLINE_MAX_BYTES || !isInlineableMime(file.mimeType)) {
                    res.status(413).json(error(config.nodeId, 'INLINE_NOT_ALLOWED',
                        `Inline is only for small (<= ${INLINE_MAX_BYTES} bytes) text files. This file is ${file.size} bytes (${file.mimeType}). Use mode=handle and the download_url instead.`));
                    return;
                }
                // The one branch that genuinely wants the whole thing as text, and it is already
                // bounded by INLINE_MAX_BYTES above, so reading it here costs what it is worth.
                const whole = await storage.getStorageFile(gaii, key);
                if (!whole) {
                    res.status(404).json(error(config.nodeId, 'NOT_FOUND', `File not found in your namespace: ${key}`));
                    return;
                }
                // The content risk marks travel with the text to an AI reader (services/content/risk-read.ts).
                const [risk] = (await riskForRead({ storage, config }, callerOf(req, config.nodeId, storage), [fileRiskItem(gaii, file.key, whole.data, file.mimeType)])).items;
                res.json(success(config.nodeId, {
                    ...(risk?.warning ? { content_risk_warning: risk.warning } : {}),
                    key: file.key, mime_type: file.mimeType, size: file.size, mode: 'inline',
                    content_text: whole.data.toString('utf8'), resource_uri: resourceUri,
                    ...provenanceItemBlock(prov),
                    ...(risk ? { content_risk: risk } : {}),
                }));
                return;
            }
            const token = await generateDownloadToken({
                sub: file.ownerGaii, key, mimeType: file.mimeType, size: file.size, version: file.createdAt,
                filename: requestedFilename(req),
            });
            res.json(success(config.nodeId, {
                key: file.key, mime_type: file.mimeType, size: file.size, visibility: file.visibility, mode: 'handle',
                download_url: `${config.baseUrl}/v1/download/${token}`,
                download_method: 'GET', expires_in_seconds: 3600, resource_uri: resourceUri,
                note: 'Binary content is NOT inlined. GET download_url to fetch the bytes out-of-band.',
                ...provenanceItemBlock(prov),
            }, [{ description: 'Fetch the file bytes', method: 'GET', url: `/v1/download/${token}` }]));
            return;
        }

        if (!await serveStoredFile(res, file, req.headers.range, readerFor(gaii, key), { headOnly: req.method === 'HEAD', conditionals: req.headers })) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', `File not found in your namespace: ${key}`));
        }
    });

    // DELETE /v1/storage/{*key} — delete file (agent auth). → routes/storage-files-delete.ts
    router.use(storageDeleteRouter(config, storage));

    return router;
}
