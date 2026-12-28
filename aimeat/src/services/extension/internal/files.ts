/**
 * @file src/services/extension/internal/files.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The file half of the extension sandbox: ctx.files.read / ctx.files.write. An
 *   extension could hold memory records and make outbound text requests, and had no way to touch a
 *   stored FILE — so every capability that works on bytes (an image, a PDF, an audio clip) had to
 *   take base64 in its arguments and hand base64 back in its result. ctx.fetch cannot stand in for
 *   it either: it answers with `text`, so binary read through it is corrupt by construction.
 *
 *   Two rules make this safe to hand to sandboxed code:
 *     READ  — authorized as the READER, through the same authorizeRead() the /v1/pub route uses. An
 *             extension can read exactly what the principal behind the run could read, never more.
 *     WRITE — lands in the caller's own storage under a reserved `ext/{name}/` prefix. The result
 *             belongs to the person who paid for it and shows up in their files, and no extension
 *             can overwrite something they wrote themselves.
 *   Both are size-capped before any base64 crosses the QuickJS bridge, and a write is stored by the
 *   shared file write (services/stored-files/write.ts writeStorageFile), so it meets every step an
 *   upload of the same file meets.
 *
 *   THE READER AND THE NAMESPACE ARE TWO QUESTIONS. On an attended call they have one answer, the
 *   caller, and `reader*` is left out. They part company with nobody present: a schedule, an
 *   @activate job or a workflow step writes into the OWNER's namespace, because a produced file
 *   needs one permanent address, while the authority behind the run belongs to whoever installed
 *   the extension. Passing the namespace as the accessor made the owner's GHII the reader on every
 *   unattended road, so an extension an agent installed read the owner's private files and reported
 *   what it found, which that agent is refused on every attended path (secaudit 2026-10,
 *   extension-system-run:files-read-as-owner-ghii).
 *
 *   THE PREFIX IS A PARAMETER, NOT A CONSTANT — and it defaults to the fence. A road may name a
 *   different key root ONLY when the road, not the guest, derives the key: that is what
 *   `ctx.datapackage` does, where the host builds `datapkg/{name}/{contentHash}/…` and the sandbox
 *   never gets to say where its bytes land. Handing an extension a free choice of root would undo
 *   the one rule that keeps an installed extension off the owner's own files, so `keyPrefix` is set
 *   by the factory's caller and is never read from anything the guest supplies.
 *
 *   A PUBLIC WRITE MEETS WHAT AN UPLOAD MEETS. With `publishers` (services/publish-requests/actors.ts), a
 *   write asked as public takes the closed node's level, the label's audience cap and the node's
 *   publish gate, as writeStorageFile does for an upload: a principal the owner is asked about gets
 *   the file stored at the level it had (a new one: private), a request filed, and `publishRequest`
 *   in the answer; the same url opens for everyone once the owner approves. An agent without
 *   publish:public made a file public at its own or the owner's address through an extension it
 *   installed (secaudit 2026-10, v69).
 * @structure MAX_FILE_BYTES · parseRef · publicFileLevel · makeExtensionFiles (the ctx.files factory)
 * @usage const files = makeExtensionFiles({ config, storage, callerGaii, extName });
 *   const ctx: ExtensionCtx = { …, files };
 *   // unattended: the owner's namespace, the installer's reach
 *   makeExtensionFiles({ config, storage, extName, callerGaii: ownerGhii, callerOwner: ownerName,
 *     readerGaii: installer.gaii, readerOwner: installer.owner,
 *     readerRoles: installer.roles, readerScopes: installer.scopes });
 * @version-history
 *   2026-12-28 — read() of a picture of an app that does not open for the reader answers null (security
 *     review portion 87).
 *   2026-12-28 — read() of a closed account's file that an organism shows goes on for its members (security
 *     review portion 85, B-4).
 *   2026-12-27 — read() of a closed account's public file answers null, as for a missing one (consumer accounts phase 5).
 *   2026-12-25 — `readScopeAsk`: read() of a file that is not public is refused with SCOPE_DENIED when the
 *     caller does not hold storage:read, the word GET /v1/pub asks (./caller-scope-ask.ts says when).
 *   2026-12-22 — `reads`: the visibility of each file read goes into the run's read trail.
 *   2026-12-18 — write() stores through writeStorageFile, the write every upload route and
 *     aimeat_storage_upload use: a file an extension writes now fires the `files` and `memory` change
 *     events and the MCP resource notifications, reaches the file listeners (the content intake, the data products that run on a change),
 *     counts in the data counts, is asked about the person's store with its media type, and new bytes
 *     for a file that is public already wait for the owner when the gate asks about the publisher
 *     (answer `held: true`). publicFileLevel() gave way to publishGateOf(). Refusals keep the
 *     `CODE: message` form. read() asks storedFileShownTo, the ask of every read that serves a stored
 *     file's bytes, so a regulated domain that protects or drops details holds the file back from an
 *     outside AI reader instead of handing over the original bytes (security review portion 26, FY3;
 *     coherence review C4).
 *   2026-12-18 — write() asks the quota about its own bytes and the run's other writes not stored yet,
 *     so writes started together cannot pass it one by one (F-54b5ef2397), and charges the overage the
 *     quota answered, as an upload does (coherence review portion 26, C4).
 *   v1.10.0 — 2026-12-14 — write() takes `visibility: 'owner'`: the file opens to the owner's own
 *     agents and apps, so an agent can name a picture the extension made in an icon_upload
 *     (wish-icon-upload-omistajan-agentti-asettaa-ikonin-omistajan-tiedo).
 *   v1.9.0 — 2026-11-15 — `writeScopeAsk`: write() is refused with SCOPE_DENIED and the permission ask
 *     (services/permission-ask.ts) before any byte is stored when the caller does not hold
 *     storage:write, the word POST /v1/storage asks (E2E audit M253).
 *   v1.8.0 — 2026-11-08 — read() of a data package version's file asks the labels the version keeps, as
 *     GET /v1/pub does, and `trail` records what read() returned, so a package the run publishes keeps
 *     those labels (secaudit2026nov08b round 15).
 *   v1.7.0 — 2026-10-30 — read() answers the file's `visibility`, and `workspaceRef` when it is bound
 *     to workspaces, so an extension can tell whether the people it links the file for can open it.
 *   v1.6.0 — 2026-10-22 — `publishers`: a public write takes the closed node's level, the label's
 *     audience cap and the publish gate, as an upload does, and answers `visibility` and, when making
 *     it public waits for the owner, `publishRequest` (secaudit 2026-10, v69).
 *   v1.5.0 — 2026-10-20 — `narrowedNote`: a refusal caused by the owner's own setting says so and
 *     says where to change it, so a narrowing never reads as a fault (Jouni, 2026-10-20).
 *   v1.4.0 — 2026-10-20 — `readerGaii`, `readerOwner`, `readerRoles` and `readerScopes`: a read is
 *     authorized against the reader, which defaults to the caller, while the caller stays the
 *     namespace for writes (secaudit 2026-10, extension-system-run:files-read-as-owner-ghii).
 *   v1.0.1 — 2026-10-05 — The file's workspace binding goes to fileTarget (secaudit 2026-10, DATA-4).
 *   v1.0.0 — 2026-07-26 — Initial: ctx.files.read/write so a capability can take a file REFERENCE
 *     instead of its bytes (image pipelines, MCP-safe handoff).
 *   v1.1.0 — 2026-07-26 — parseRef delegates to services/file-refs/file-refs.ts: the same reference form now
 *     serves MCP tools, DM attachments and task attachments, and there is one implementation of it.
 *   v1.2.0 — 2026-08-15 — TARGET-063 A2/A4: `keyPrefix` is a dependency (default unchanged), so a
 *     host-derived key path can live outside `ext/{name}/` without the guest gaining that choice.
 *     `write()` also returns the file's OWNER, which the scheduled road needs: it writes into the
 *     installer's namespace rather than its own, so "the URL of what I just wrote" is no longer
 *     derivable from the caller the sandbox can see.
 *   v1.3.0 — 2026-09-29 — read() passes the file through the classification show() as the caller
 *     (readerForCaller, TARGET-082 V4): a file the caller may not see is refused with CLASSIFIED, and
 *     a warning label is returned as `classificationWarning`. `callerRoles` and `callerScopes` say
 *     who the caller is; without them the caller reads as an unattended run.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { StoragePublishGate } from '../../stored-files/publish.js';
import { writeStorageFile } from '../../stored-files/write.js';
import { emitResourceUpdated, emitResourceListChanged } from '../../resource-events.js';
import { publishAskOf } from '../../publish-requests/ask.js';
import type { PublishActor } from '../../publish-requests/actors.js';
import { authorizeRead } from '../../access-guard.js';
import { parseFileRef } from '../../file-refs/file-refs.js';
import { localAccountName, localAccountOf } from '../../../utils/gaii.js';
import { readerForCaller } from '../../classification/reader.js';
import { ClassificationError } from '../../classification/labels.js';
import { fileCopyTargets, storedFileShownTo } from '../../datapackage-record/source-labels.js';
import type { LabelTrail } from '../../datapackage/label-trail.js';
import type { ReadTrail } from '../../datapackage/read-trail.js';
import { guardTierOf, readTierOf, visibilityNow } from '../../stored-files/withheld-file.js';

/** The warning a classified file carries when an AI caller is shown it (reader.show). */
export interface ExtensionFileWarning { label: string; name: string; says: string }

/** What may cross the sandbox bridge in one call, in decoded bytes. */
export const MAX_EXT_FILE_BYTES = 8 * 1024 * 1024;

export interface ExtensionFileRef {
    /** "<gaii>/<key>", or a bare key meaning the caller's own storage. */
    ref: string;
}

/**
 * Split "<gaii>/<key>" into its parts. A GAII always carries an @node, so the first path segment
 * is an owner only when it looks like one; anything else is a plain key belonging to the caller.
 * Kept as a named export here (the sandbox's vocabulary) over the shared implementation.
 */
export const parseRef = parseFileRef;

/**
 * The publish gate a sandbox write hands the shared write (services/stored-files/write.ts), from the
 * run's publishers (services/publish-requests/actors.ts): the first publisher the node refuses or asks the
 * owner about, or the first one when every publisher may publish. The shared write then asks that one
 * as askActors() would answer for all of them: the closed node's level, the label's audience cap, the
 * raise to public and the hold on new bytes for a file that is public already. A publisher whose
 * request names a hosted app's GEAI is handed over as that requester. None: the write asks nothing.
 */
function publishGateOf(ctx: { storage: Storage; config: AimeatConfig }, publishers: readonly PublishActor[] | undefined): StoragePublishGate | undefined {
    if (!publishers?.length) return undefined;
    const gateFor = (a: PublishActor): StoragePublishGate => ({ caller: a.caller, ...(a.app ? { app: a.app } : {}) });
    for (const a of publishers) {
        // Quiet: this only picks the publisher; the shared write asks it again and notes the use.
        const ask = publishAskOf(ctx, a.caller, a.app, { quiet: true });
        if (ask.kind === 'allowed') continue;
        if (ask.kind === 'ask' && a.requesterPrincipal) return { requester: { ...ask.requester, principal: a.requesterPrincipal } };
        return gateFor(a);
    }
    return gateFor(publishers[0]!);
}

export function makeExtensionFiles(deps: {
    config: AimeatConfig;
    storage: Storage;
    /**
     * The NAMESPACE: whose storage a write lands in, and what a bare reference resolves against.
     * It is not the read authority — see `readerGaii`.
     */
    callerGaii: string;
    callerOwner?: string;
    /**
     * The caller's roles and scopes, for the classification reader (TARGET-082). Without roles the
     * caller is an unattended run (['operator']), which reads as an AI: the stricter reading.
     */
    callerRoles?: string[];
    callerScopes?: string[];
    /**
     * The READ AUTHORITY: the principal `authorizeRead` and the classification reader judge a read
     * against. Defaults to the caller, which is the answer on every attended road. An unattended
     * road passes the principal that installed the extension, with that principal's scopes as they
     * stand now, so the run reads what that principal could read and no more.
     */
    readerGaii?: string;
    readerOwner?: string;
    readerRoles?: string[];
    readerScopes?: string[];
    /**
     * One sentence appended to a read refusal, naming the owner's own setting as the cause and where
     * to change it. Passed only when the reach WAS narrowed by that setting, so an ordinary
     * permission refusal never carries it.
     */
    narrowedNote?: string;
    extName: string;
    /**
     * The key root every write is forced under. Defaults to `ext/{extName}/`, which is the fence
     * that keeps an extension off files the owner wrote by hand. Pass something else ONLY from a
     * road that derives the whole key itself — see the file header.
     */
    keyPrefix?: string;
    /**
     * The principals the node's publish gate is asked about when a write makes a file public
     * (services/publish-requests/actors.ts): the caller of an attended action, the installer of an unattended
     * one. Absent asks nothing, as before.
     */
    publishers?: readonly PublishActor[];
    /** The run's label trail: a file read() returns is recorded (services/datapackage/label-trail.ts). */
    trail?: LabelTrail;
    /** The run's read trail: the visibility of a file read() returns is recorded (./read-trail.ts). */
    reads?: ReadTrail;
    /**
     * Set when the caller does not hold storage:write, which POST /v1/storage asks: the permission
     * ask (services/permission-ask.ts) a write() is refused with, as `SCOPE_DENIED: <text>`, before
     * any byte is stored. Absent, a write goes on as before.
     */
    writeScopeAsk?: string;
    /**
     * Set when the caller does not hold storage:read and is asked for it (./caller-scope-ask.ts): a
     * read() of a file that is not public is refused with it, as `SCOPE_DENIED: <text>`. A public file
     * is read as before, as GET /v1/pub serves it to anyone.
     */
    readScopeAsk?: string;
}): {
    read(ref: string): Promise<{
        base64: string; mime: string; size: number; key: string; visibility: string; workspaceRef?: string;
        classificationWarning?: ExtensionFileWarning;
    } | null>;
    write(key: string, base64: string, opts?: { mime?: string; visibility?: string }):
        Promise<{
            key: string; gaii: string; owner: string; url: string; size: number; visibility: string;
            publishRequest?: unknown; held?: true; warnings?: Array<{ code: string; message: string }>;
        }>;
} {
    const { config, storage, callerGaii, callerOwner, extName } = deps;
    const keyPrefix = deps.keyPrefix ?? `ext/${extName}/`;
    // The read authority. Without `readerGaii` it is the caller, which is the attended road, where
    // the namespace and the authority are the same principal. With it, the four reader fields are
    // read as one identity: a missing role or scope list is empty rather than the caller's, so a
    // half-filled reader is narrower than the caller and never wider.
    const asCaller = deps.readerGaii === undefined;
    const readerGaii = asCaller ? callerGaii : deps.readerGaii as string;
    const readerOwner = (asCaller ? callerOwner : deps.readerOwner) ?? localAccountName(readerGaii);
    const reader = readerForCaller({ storage, config }, {
        gaii: readerGaii,
        owner: readerOwner,
        roles: (asCaller ? deps.callerRoles : deps.readerRoles) ?? ['operator'],
        scopes: (asCaller ? deps.callerScopes : deps.readerScopes) ?? [],
    });
    // A refusal that is the owner's own setting says so, and says where the setting is. Without it
    // the script reports "access denied" for a file the owner can plainly see, and nobody can tell
    // that from a real permission problem (Jouni, 2026-10-20: a narrowing must never read as a
    // fault). Empty on every attended road and whenever the reach was not narrowed.
    const narrowedNote = deps.narrowedNote ? ` ${deps.narrowedNote}` : '';
    // The bytes of this run's writes that passed the quota and are not stored yet (one factory per run).
    let pendingBytes = 0;

    return {
        async read(ref) {
            const { gaii, key } = parseRef(String(ref || ''), callerGaii);
            if (!key) return null;
            const file = await storage.getStorageFile(gaii, key);
            if (!file) return null;

            // The extension reads AS THE READER. A capability must never become a way to see a file
            // the principal behind the run could not open themselves. On an attended call that is
            // the caller; with nobody present it is the principal that installed the extension.
            // A closed account's public file is read as a private one: a share, a consent or the organism
            // that shows it still opens it. A picture of an app that does not open for the reader is private.
            const { visibility: now } = await visibilityNow({ storage, config }, gaii, key, file.visibility,
                { sub: readerGaii, owner: readerOwner, federated: localAccountOf(readerGaii) === null });
            const withheld = readTierOf(gaii, key, now, readerOwner) !== file.visibility;
            const decision = await authorizeRead(storage, config, {
                ownerGaii: gaii,
                accessorGaii: readerGaii,
                resourceKey: `storage:${key}`,
                visibility: guardTierOf(gaii, key, now, readerOwner),
                ...(withheld ? { noAudit: true } : {}),
                groupId: file.groupId,
                workspaceRef: file.workspaceRef,
                accessorSub: readerGaii,
                accessorOwner: readerOwner,
                action: 'read',
            });
            if (!decision.allowed && withheld) return null;
            if (!decision.allowed) {
                throw new Error(`Access denied for ${gaii}/${key}: ${decision.reason ?? 'not permitted'}${narrowedNote}`);
            }
            // The word GET /v1/pub asks for a file that is not public, asked after the same decision: an
            // app grant resolves to its owner's GHII, so authorizeRead answers `owner` for it and cannot
            // tell what the person allowed the app.
            if (deps.readScopeAsk && file.visibility !== 'public') throw new Error(`SCOPE_DENIED: ${deps.readScopeAsk}`);
            // And the classification check, as the same caller (TARGET-082): a file this caller may
            // not see is refused by name, and a warning label rides along on the answer. It is the ask
            // every read that serves a stored file's bytes makes (datapackage-record/source-labels.ts
            // storedFileShownTo, which GET /v1/memory/files/:key and the MCP storage resource call):
            // the file's label, the labels a data package version keeps, and, because the bytes are
            // served as they are, a regulated domain that protects or drops details holds the file
            // back from an outside AI reader. Asked without that, the details reached the extension.
            const shown = await storedFileShownTo({ storage, config }, reader, gaii, key, file);
            if (!shown) {
                throw new ClassificationError('CLASSIFIED', 403, `${gaii}/${key} is classified, and the principal this action runs for may not read it.${narrowedNote}`);
            }
            deps.reads?.stored(file.visibility, `${gaii}/${key}`);
            // What the run read joins its label trail, so a package it publishes keeps these labels.
            if (deps.trail) await deps.trail.add(await fileCopyTargets(storage, gaii, key, file.workspaceRef));
            const warning = (shown as { classificationWarning?: ExtensionFileWarning }).classificationWarning;
            if (file.size > MAX_EXT_FILE_BYTES) {
                throw new Error(`File ${key} is ${Math.round(file.size / 1024)} kB, over the ${MAX_EXT_FILE_BYTES / 1024 / 1024} MB sandbox limit`);
            }
            return {
                base64: Buffer.from(file.data).toString('base64'),
                mime: file.mimeType,
                size: file.size,
                key: `${gaii}/${key}`,
                // Who else can open it, so a script that hands the address on can say when the
                // reader will get 403 (a private upload linked into a shared record, 2026-10-30).
                visibility: file.visibility,
                ...(file.visibility === 'workspace' && file.workspaceRef ? { workspaceRef: file.workspaceRef } : {}),
                ...(warning ? { classificationWarning: warning } : {}),
            };
        },

        async write(key, base64, opts) {
            // A write stores a file in the caller's storage, as an upload does, so it asks the word
            // the upload route asks. An agent with ext:invoke and no storage:write stored files and
            // used the owner's quota through any extension (E2E audit M253). The refusal is the
            // node's permission ask, which gives the person the one-press address to allow it.
            if (deps.writeScopeAsk) throw new Error(`SCOPE_DENIED: ${deps.writeScopeAsk}`);
            const clean = String(key || '').replace(/^\/+/, '').trim();
            if (!clean) throw new Error('write() needs a key');
            // Reserved prefix: the result is attributable to the extension that made it, and no
            // extension can land on top of a file the owner wrote by hand. A storage key is an
            // opaque string rather than a filesystem path, so `..` inside one is inert — it names a
            // silly key, not a directory to climb out of.
            const full = clean.startsWith(keyPrefix) ? clean : `${keyPrefix}${clean}`;

            const data = Buffer.from(String(base64 || '').replace(/^data:[^;]+;base64,/, ''), 'base64');
            if (!data.length) throw new Error('write() got no bytes');
            if (data.length > MAX_EXT_FILE_BYTES) {
                throw new Error(`Refusing ${Math.round(data.length / 1024)} kB: over the ${MAX_EXT_FILE_BYTES / 1024 / 1024} MB sandbox limit`);
            }
            // 'owner' opens the file to the owner's own agents and apps, as an upload with that level
            // does, and to nobody else: an agent then names it `<owner@node>/<key>` (a picture an
            // extension made, handed to icon_upload). It goes past no gate, because it stays inside
            // the account; every other value is private, as before.
            const asked = opts?.visibility === 'public' ? 'public' : opts?.visibility === 'owner' ? 'owner' : 'private';
            // The file is stored by the shared write, as an upload is (services/stored-files/write.ts):
            // the node's per-file limit, the account quota, the closed node's
            // level, the label's audience cap and the publish gate asked about `publishers`, the hold on
            // new bytes for a file that is public already, the change events, the MCP resource
            // notifications (services/resource-events.ts, as an upload sends them), the file listeners (the
            // content intake, the data products that run on a change) and the data counts. The sandbox
            // stored files by its own hand until 2026-12-18 and skipped most of these (coherence C4).
            // The quota also counts the run's other writes still in flight: one script starts its
            // writes together, and each one alone fitted while all of them did not (F-54b5ef2397).
            // Released once the file is stored or refused, when the total counts it.
            pendingBytes += data.length;
            const publishGate = asked === 'owner' ? undefined : publishGateOf({ storage, config }, deps.publishers);
            let out: Awaited<ReturnType<typeof writeStorageFile>>;
            try {
                out = await writeStorageFile({ storage, config, emitResourceUpdated, emitResourceListChanged }, callerGaii, {
                    key: full,
                    data,
                    mimeType: opts?.mime || 'application/octet-stream',
                    visibility: asked,
                    tags: [`ext:${extName}`],
                    extension: extName,
                    inFlightBytes: pendingBytes - data.length,
                    ...(publishGate ? { publishGate } : {}),
                });
            } finally {
                // Stored or refused: the account total counts it now, or it never will.
                pendingBytes -= data.length;
            }
            // A refusal throws, as every refusal in the sandbox does, with the shared write's code.
            if (!out.ok) throw new Error(`${out.code}: ${out.message}`);
            const file = out.file;
            return {
                key: full,
                gaii: callerGaii,
                // The namespace the file landed in, spelled out. On the scheduled road that is the
                // INSTALLER, not the principal the sandbox sees as its caller, and a script that
                // wants to hand the address on cannot work it out from anything else it holds.
                owner: callerGaii,
                // Only meaningful for a public file; a private one is fetched with the owner's token.
                // A file whose publishing waits for the owner opens at this address once approved.
                url: `${config.baseUrl}/v1/pub/${encodeURIComponent(callerGaii)}/${full.split('/').map(encodeURIComponent).join('/')}`,
                size: data.length,
                visibility: file.visibility,
                ...(out.publishRequest ? { publishRequest: out.publishRequest } : {}),
                // The file was public already and the new bytes wait for the owner: `url` serves the
                // earlier bytes until the owner approves the request.
                ...(out.held ? { held: true as const } : {}),
                ...(out.warnings?.length ? { warnings: out.warnings } : {}),
            };
        },
    };
}
