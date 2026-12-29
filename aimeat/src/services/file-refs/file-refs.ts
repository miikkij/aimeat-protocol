/**
 * @file src/services/file-refs/file-refs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One place that turns a FILE REFERENCE into either an authorized handle or a legible
 *   refusal. A reference is `"<gaii>/<key>"` (a bare key means the caller's own storage) — the same
 *   form `ctx.files.read` already takes, so an extension, an MCP tool, a task attachment and a DM
 *   attachment all name a file the same way.
 *
 *   Why this exists: storage is keyed by (ownerGaii, key), and every agent-facing read path used to
 *   look up ONLY the caller's own namespace. A file the owner uploaded answered "not found" to that
 *   owner's own agent, so a PDF could be handed to an agent as a reference it could never open. The
 *   authorization was never the problem — `visibility:'owner'` and consent grants already cover it;
 *   the lookup was. Reads here go through the same authorizeRead() the /v1/pub route uses, as the
 *   CALLER, so an agent sees exactly what the principal invoking it could see and nothing more.
 *
 *   Bytes never travel through this module: it answers with a presigned, TTL-limited download_url.
 *   A FOREIGN file gets a deliberately shorter TTL than the caller's own — the handle outlives a
 *   revoked grant until it expires, so the window for someone else's data is kept small.
 * @structure
 *   - parseFileRef(ref, callerGaii) — split "<gaii>/<key>" (bare key → caller's namespace)
 *   - resolveFileRef(...) — locate + authorize, never throws, returns a typed access verdict
 *   - fileHandleFor(...) — resolveFileRef + mint the presigned download handle
 *   - OWN_HANDLE_TTL_SECONDS / FOREIGN_HANDLE_TTL_SECONDS
 * @usage
 *   import { fileHandleFor } from './file-refs.js';
 *   const h = await fileHandleFor(storage, config, `${ownerGhii}/${key}`, { gaii: agentGaii });
 *   if (h.access !== 'granted') return refuse(h.reason);
 * @version-history
 *   v1.7.0 — 2026-12-29 — The classification ask is storedFileShownTo, the function GET /v1/pub asks, so a
 *     file in a regulated data domain resolves for an AI reader as the direct read answers it;
 *     `whole: false` for a caller that uses the record alone.
 *   v1.6.2 — 2026-12-28 — A picture of an app that does not open for the caller resolves as refused
 *     (security review portion 87).
 *   v1.6.1 — 2026-12-28 — A closed account's file that an organism shows resolves for its members
 *     (security review portion 85, B-4).
 *   v1.6.0 — 2026-12-27 — A closed account's public and members files resolve as refused to other accounts
 *     without a share or a consent (consumer accounts phase 5).
 *   v1.5.0 — 2026-12-13 — resolveFileRef answers a caller of another account one 'denied' /
 *     'not_permitted' for a missing, refused or hidden file alike, so it no longer says which keys
 *     another account holds; the account and its own agents keep the exact verdict (review in
 *     portions, unit M2).
 *   v1.4.0 — 2026-11-08 — A data package version's file resolves only for a reader the version's label
 *     source admits, as GET /v1/pub decides (secaudit2026nov08b round 15).
 *   v1.3.0 — 2026-11-06 — The accessor may carry `mailbox`, the mailbox it reads in its owner's name: an
 *     attachment of a message in that mailbox resolves as granted (mailbox/attachment-read.ts). An agent
 *     holding messages:read-as-owner was handed the attachment's reference by the thread and refused
 *     `no_matching_consent` when it opened it.
 *   v1.2.0 — 2026-10-26 — resolveFileRef reads the account's own extension file by its short key
 *     `ext/<name>/...` as the stored `ext/<account>/<name>/...`, for the account and its agents, when
 *     the key as written names no file (owner namespaces, secaudit2026oct22).
 *   v1.1.3 — 2026-10-24 — Comment only: a visitor from another node is refused a `members` file by
 *     authorizeRead itself, which now derives the visitor fact from the identity (secaudit2026oct22,
 *     members-tier-admits-federated-visitor).
 *   v1.1.2 — 2026-10-24 — A `members` file of another owner resolves as denied for the shared
 *     anonymous principal, as GET /v1/pub answers it (secaudit2026oct22,
 *     members-tier-admits-anonymous-identity).
 *   v1.1.1 — 2026-10-20 — A handle names the file version it was minted for (createdAt), so it stops
 *     serving once the key holds another version (secaudit 2026-10, token-not-bound-to-file-version).
 *   v1.0.1 — 2026-10-05 — The file's workspace binding goes to fileTarget (secaudit 2026-10, DATA-4).
 *   v1.0.0 — 2026-07-26 — Initial: shared file-reference resolution so an agent can read a file it
 *     does not own (owner-uploaded PDFs, DM attachments, task attachments) through one guard.
 *   v1.1.0 — 2026-09-29 — The accessor carries a classification reader, and a granted file passes it
 *     (TARGET-082): a file the caller may not see resolves as missing.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, StorageFileRecord } from '../../storage/interface.js';
import { authorizeRead } from '../access-guard.js';
import { isAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { generateDownloadToken } from '../stored-files/download-token.js';
import type { ContentReader } from '../classification/reader.js';
import { storedFileShownTo } from '../datapackage-record/source-labels.js';
import { ownExtensionFileKey } from '../component-address/address.js';
import { localAccountName, localAccountOf } from '../../utils/gaii.js';
import type { MailboxReader } from '../owner/mailbox-reads.js';
import { mailboxAttachmentReadable } from '../mailbox/attachment-read.js';
import { guardTierOf, readTierOf, visibilityNow } from '../stored-files/withheld-file.js';

/** A handle for one of the caller's OWN files may live an hour (parity with GET /v1/storage?mode=handle). */
export const OWN_HANDLE_TTL_SECONDS = 3600;
/** Someone else's file: short enough that a revoked grant stops mattering quickly. */
export const FOREIGN_HANDLE_TTL_SECONDS = 900;

export interface FileRefAccessor {
    /** The resolved identity of the caller (GHII / GAII / GEAI) — never a client-supplied id. */
    gaii: string;
    /** `req.auth.sub` when there is one (threaded into the workspace read gate). */
    sub?: string;
    /** The caller's bare owner name (threaded into the workspace read gate). */
    owner?: string;
    /** The caller's classification reader (TARGET-082): a file it may not see resolves as absent. */
    reader: ContentReader;
    /** The mailbox this caller may read in its owner's name, when it may (messages:read-as-owner):
     *  an attachment of a message in that mailbox is read with the message (mailbox/attachment-read.ts). */
    mailbox?: MailboxReader | null;
}

/** What a caller of resolveFileRef says about its path. */
export interface FileRefOptions {
    /**
     * Whether the caller passes on the file's bytes or an address to them (the default). A file in a
     * regulated data domain that an AI reader may only get with its details changed is then answered as
     * absent, because nothing here changes bytes. `false`: the caller uses the record alone, or asks
     * reader.leave() before the bytes go anywhere.
     */
    whole?: boolean;
}

export type FileRefAccess ='granted' | 'denied' | 'missing';

export interface ResolvedFileRef {
    access: FileRefAccess;
    /** Canonical "<gaii>/<key>" form of what was asked for. */
    ref: string;
    ownerGaii: string;
    key: string;
    /** Present only when access === 'granted'. */
    file?: StorageFileRecord;
    /** Machine-readable cause on a non-granted verdict. */
    reason?: string;
    /** Only the file's public or members visibility let the caller in (services/stored-files/download-token.ts `open`). */
    open?: boolean;
}

export interface FileHandle {
    access: FileRefAccess;
    ref: string;
    owner_gaii: string;
    key: string;
    mime_type?: string;
    size?: number;
    name?: string;
    /** Presigned, no-auth GET. Absent unless access === 'granted'. */
    download_url?: string;
    expires_in_seconds?: number;
    reason?: string;
}

/**
 * Split `"<gaii>/<key>"` into its parts. A GAII always carries an `@node` (and an extension namespace
 * starts with `ext:`), so the first path segment is an owner ONLY when it looks like one — a plain
 * `dm-out/invoice.pdf` stays a key in the caller's own namespace.
 */
export function parseFileRef(ref: string, callerGaii: string): { gaii: string; key: string } {
    const slash = String(ref ?? '').indexOf('/');
    if (slash > 0) {
        const head = ref.slice(0, slash);
        if (head.includes('@') || head.startsWith('ext:')) {
            return { gaii: head, key: ref.slice(slash + 1) };
        }
    }
    return { gaii: callerGaii, key: String(ref ?? '') };
}

/** Build the canonical reference string for a stored file. */
export function fileRefFor(ownerGaii: string, key: string): string {
    return `${ownerGaii}/${key}`;
}

/**
 * Locate the file a reference names and decide whether `accessor` may read it. Never throws: a
 * missing file, an unreadable one and a malformed reference all come back as a verdict, because
 * every caller here is a tool or a route that owes the agent a legible answer rather than a stack
 * trace. Existence is NOT disclosed to a caller of another account: every verdict but 'granted' is
 * the same 'denied', reason 'not_permitted', whether the file is missing, refused or hidden, as
 * GET /v1/pub answers one 404 for all three. Until 2026-12-13 a missing file answered 'missing' and a
 * refused one 'denied' with the guard's reason, so any account could test which keys another holds
 * (review in portions, unit M2). The account itself and its own agents keep the exact verdict, which
 * is what lets an agent correct a key it got wrong.
 */
export async function resolveFileRef(
    storage: Storage,
    config: AimeatConfig,
    ref: string,
    accessor: FileRefAccessor,
    opts: FileRefOptions = {},
): Promise<ResolvedFileRef> {
    const resolved = await resolveFileRefExact(storage, config, ref, accessor, opts);
    const accessorAccount = accessor.owner ?? localAccountName(accessor.gaii);
    if (resolved.access === 'granted' || accessorAccount === localAccountName(resolved.ownerGaii)) return resolved;
    return { access: 'denied', ref: resolved.ref, ownerGaii: resolved.ownerGaii, key: resolved.key, reason: 'not_permitted' };
}

async function resolveFileRefExact(
    storage: Storage,
    config: AimeatConfig,
    ref: string,
    accessor: FileRefAccessor,
    opts: FileRefOptions,
): Promise<ResolvedFileRef> {
    const parsed = parseFileRef(ref, accessor.gaii);
    const gaii = parsed.gaii;
    let key = parsed.key;
    if (!key) {
        return { access: 'missing', ref: fileRefFor(gaii, key), ownerGaii: gaii, key, reason: 'empty_key' };
    }

    let file = await storage.getStorageFile(gaii, key);
    // The account's own extension named by its short name (`ext/weather/...` for `alice/weather`) is
    // stored under `ext/alice/weather/...` (services/component-address/address.ts). Read so for the account
    // and its agents only, and only when the key as written names no file.
    const account = localAccountName(gaii);
    if (!file && accessor.owner === account) {
        const stored = await ownExtensionFileKey(storage, key, account);
        const found = stored ? await storage.getStorageFile(gaii, stored) : null;
        if (found && stored) { file = found; key = stored; }
    }
    const canonical = fileRefFor(gaii, key);
    const own = gaii === accessor.gaii;
    if (!file) {
        return {
            access: 'missing',
            ref: canonical,
            ownerGaii: gaii,
            key,
            // The single most common mistake: naming a bare key for a file that belongs to the OWNER.
            reason: own
                ? 'not_found_in_your_namespace'
                : 'not_found',
        };
    }

    // 'members' = everyone with an account on this node. authorizeRead refuses the tier to an
    // identity of another node by itself, and leaves the anonymous check to its caller, as GET /v1/pub
    // makes it: the shared anonymous principal reads another owner's members file nowhere
    // (secaudit2026oct22).
    if (!own && file.visibility === 'members' && isAnonymousPrincipal({ sub: accessor.sub ?? accessor.gaii, owner: accessor.owner })) {
        return { access: 'denied', ref: canonical, ownerGaii: gaii, key, reason: 'members_only' };
    }

    // An attachment of a message the caller may read in its owner's name is read with the message;
    // every other file goes through the guard (mailbox/attachment-read.ts).
    const viaMailbox = !own && accessor.mailbox ? await mailboxAttachmentReadable(storage, accessor.mailbox, gaii, key) : false;
    // A closed account's public file is read as a private one: a share, a consent or the organism that
    // shows it still opens it. A picture of an app that does not open for the caller is private to them.
    const reads = accessor.owner ?? localAccountName(accessor.gaii);
    const { visibility: now, limited } = await visibilityNow({ storage, config }, gaii, key, file.visibility,
        { sub: accessor.sub ?? accessor.gaii, owner: reads, federated: localAccountOf(accessor.gaii) === null });
    const decision = viaMailbox ? { allowed: true, reason: 'mailbox_attachment' } : await authorizeRead(storage, config, {
        ownerGaii: gaii,
        accessorGaii: accessor.gaii,
        resourceKey: `storage:${key}`,
        visibility: guardTierOf(gaii, key, now, reads),
        ...(readTierOf(gaii, key, now, reads) !== file.visibility ? { noAudit: true } : {}),
        groupId: file.groupId,
        workspaceRef: file.workspaceRef,
        accessorSub: accessor.sub,
        accessorOwner: accessor.owner,
        action: 'read',
    });
    if (!decision.allowed) {
        return { access: 'denied', ref: canonical, ownerGaii: gaii, key, reason: decision.reason ?? 'not_permitted' };
    }
    // The classification reader, asked through the one function GET /v1/pub asks: the file's own label, the
    // labels a data package version keeps, and the regulated domain of content that goes whole
    // (datapackage-record/source-labels.ts). A file this caller may not see answers as an absent one.
    const shown = await storedFileShownTo({ storage, config }, accessor.reader, gaii, key, file, { whole: opts.whole ?? true });
    if (!shown) {
        return { access: 'missing', ref: canonical, ownerGaii: gaii, key, reason: 'not_found' };
    }

    // A reader of the file's own account has a right of its own, as in GET /v1/pub?mode=handle, and so has one
    // whom the pictured app opens for.
    const open = !limited && (decision.reason === 'public_data' || decision.reason === 'members_data') && localAccountName(gaii) !== reads;
    return { access: 'granted', ref: canonical, ownerGaii: gaii, key, file: shown, open };
}

/**
 * Turn an already-resolved reference into a handle. Split out from fileHandleFor so a caller that
 * needs the record for something else (an inline text read, a byte stream) pays for ONE lookup —
 * getStorageFile loads the data, and resolving twice would read a large file twice.
 */
export async function handleFromResolved(
    config: AimeatConfig,
    resolved: ResolvedFileRef,
    accessorGaii: string,
    opts?: { name?: string },
): Promise<FileHandle> {
    const base: FileHandle = {
        access: resolved.access,
        ref: resolved.ref,
        owner_gaii: resolved.ownerGaii,
        key: resolved.key,
    };
    if (opts?.name) base.name = opts.name;
    if (resolved.access !== 'granted' || !resolved.file) {
        return { ...base, reason: resolved.reason };
    }

    const file = resolved.file;
    const ttl = resolved.ownerGaii === accessorGaii ? OWN_HANDLE_TTL_SECONDS : FOREIGN_HANDLE_TTL_SECONDS;
    // Bound to this version of the file: a write under the key after the mint is not served by it.
    const token = await generateDownloadToken(
        { sub: file.ownerGaii, key: file.key, mimeType: file.mimeType, size: file.size, version: file.createdAt, ...(resolved.open ? { open: true } : {}) },
        ttl,
    );
    return {
        ...base,
        mime_type: file.mimeType,
        size: file.size,
        download_url: `${config.baseUrl}/v1/download/${token}`,
        expires_in_seconds: ttl,
    };
}

/**
 * Resolve a reference and, when the read is allowed, mint the presigned download handle. This is what
 * every agent-facing surface returns: the agent gets a URL it can hand to a fetch, a document parser
 * or a human, and the bytes never enter a model context.
 */
export async function fileHandleFor(
    storage: Storage,
    config: AimeatConfig,
    ref: string,
    accessor: FileRefAccessor,
    opts?: { name?: string },
): Promise<FileHandle> {
    const resolved = await resolveFileRef(storage, config, ref, accessor);
    return handleFromResolved(config, resolved, accessor.gaii, opts);
}
