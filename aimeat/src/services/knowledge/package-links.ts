/**
 * @file src/services/knowledge/package-links.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The links of one knowledge package, read on the terms of the package itself.
 *   GET /v1/knowledge/:id/links found the package with routes/knowledge/helpers.ts findReadableManifest
 *   (the caller's own namespace, then a public manifest of any account, then a members or organism
 *   audience); aimeat_knowledge_links found it with its own readPackage (the owner's account, with
 *   memory:read-as-owner deciding an agent's reach, and never another account). Another owner's agent
 *   got a public package's links on REST and "not found" on MCP; the owner's agent holding
 *   memory:read-as-owner got a private package's links on MCP and 404 on REST (structure programme
 *   2026-11, unit 2b, B15; developer approval 2026-11-14).
 *
 *   THE RULE, one for both surfaces and for GET /v1/knowledge/:id: services/knowledge-record/package-copy.ts
 *   readablePackageCopy. Of the caller's own account, the copy the owner-scope rule shows it (the owner
 *   in person, an app grant and an agent holding memory:read-as-owner see every copy; another agent of
 *   the owner the copies kept at owner, members or public); when there is none, the first copy on this
 *   node when it is public or its audience admits the caller. Then what the classification reader
 *   shows. The outgoing rows are
 *   those of the namespace that holds the manifest found, never another account's at the same key
 *   (secaudit 2026-10, v78).
 *
 *   ONE READ. Every copy of the package's manifest key on this node is read once, by that key
 *   (getMemoryByKeysAnyOwner), so the cost is the number of copies of this one key and never the
 *   number of accounts or agents. The copy chosen leaves this file only through presentMemory with the
 *   caller's classification reader.
 *
 *   INCOMING ROWS. Every account's link to the package is listed. A row whose source package this
 *   reader may not read is listed without that package's id and its linker; a clone's derived-from row
 *   is listed whole (isCloneRow, which the reputation's clone_count counts by).
 * @structure PackageLinks · packageLinksFor(storage, config, reader, packageId, opts) ·
 *   linkSourceCopies(storage, config, rows) · isCloneRow(row, source, targetKey)
 * @usage const out = await packageLinksFor(storage, config, { caller, auth: req.auth }, id, { direction: 'both' });
 * @version-history
 *   2026-12-30 — A record of the caller's own at the key of another account's private package lists none of
 *     the rows others wrote about that package (security review portion 98).
 *   2026-12-27 — An incoming row from a package kept from the public is left out (consumer accounts phase 5).
 *   2026-12-25 — The caller's own copy of the package comes before another account's older public one.
 *   v1.3.1 — 2026-12-24 — A source package read as the owner is noted for the person's feed line (security review, item 49.5).
 *   v1.3.0 — 2026-12-13 — The package is found by readablePackageCopy (package-copy.ts), the rule
 *     GET /v1/knowledge/:id reads by: an owner's agent with memory:read reads the owner's package kept at
 *     `owner` (decision 1), and another account's younger copy at a private package's key is never the
 *     package (decision 2). An incoming row from the reader's own account counts as readable on the same
 *     owner-scope rule (decisions of 2026-12-13).
 *   v1.2.0 — 2026-12-13 — The package is the oldest copy the caller may read, public or admitted by its
 *     audience, not the first public one (F-643db80973). An incoming row from a package the reader may
 *     not read is listed without its source and linker (F-827956277e). linkSourceCopies and isCloneRow
 *     tell a clone's row from another derived-from link, for clone_count (F-b46ff1cfaf) (security
 *     review 2026-12-13).
 *   v1.1.0 — 2026-11-14 — One keyed read of the manifest's copies replaces the whole-table owner and
 *     agent lists and the three listMemoryForOwners reads (repairs a153b56dc; check:unbounded-lists,
 *     check:classification-reach). The rule and its answers are unchanged.
 *   v1.0.0 — 2026-11-14 — Initial (structure programme 2026-11, unit 2b part 2, B15).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { readsAsOwner, visibleToSameOwnerReader } from '../owner-scope/scope-read.js';
import { noteServiceRead } from '../operator-services/read-log.js';
import type { AudienceAuth } from '../audience.js';
import { readerFor, type ReaderAuth } from '../classification/reader.js';
import { presentMemory } from '../classification/present-memory.js';
import { isGEAI, localAccountOf } from '../../utils/gaii.js';
import { firstPackageCopies, readablePackageCopy, packageAudienceAdmits, packageWithheld } from '../knowledge-record/package-copy.js';

type Link = Awaited<ReturnType<Storage['listLinks']>>[number];
/** An incoming row from a package the reader may not read: no source package id and no linker. */
export type HiddenSourceLink = Pick<Link, 'target' | 'relation' | 'description' | 'linked_at'> & { source_hidden: true };
export type PackageLink = Link | HiddenSourceLink;
/** `omitted`: the account holds the package, and the visibility rule left it out for this caller. */
export type PackageLinks = { found: false; omitted: boolean } | { found: true; manifest: MemoryRecord; links: PackageLink[] };

/** Oldest first: the copy the package's import wrote, which any other copy at the key is younger than (secaudit2026oct26). */
function oldestFirst(rows: MemoryRecord[]): MemoryRecord[] {
    return [...rows].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.ownerGaii.localeCompare(b.ownerGaii));
}

/**
 * The package `packageId` when `reader` may read it, and its links. `reader.caller` is null for a
 * request with no account (no credential, or the anonymous one); `reader.auth` is the session the
 * classification reader and the audience test read.
 */
export async function packageLinksFor(
    storage: Storage, config: AimeatConfig,
    reader: { caller: CallerContext | null; auth: (ReaderAuth & AudienceAuth) | null | undefined },
    packageId: string, opts: { direction: 'outgoing' | 'incoming' | 'both'; relation?: string | undefined },
): Promise<PackageLinks> {
    const key = `packages/${packageId}/manifest`;
    // The copy the caller reads by the one rule GET /v1/knowledge/:id reads it by (package-copy.ts
    // readablePackageCopy): of the caller's own account, the copy the owner-scope rule of
    // aimeat_knowledge_list shows it; else the first copy on this node when public or admitted by its
    // audience. This read had its own own-account step
    // (memory:read-as-owner only), so an owner's agent with memory:read got the package from
    // aimeat_knowledge_get and "not found" here (decision 1 of 2026-12-13), and took another account's
    // younger public copy as the package when the first was private (decision 2).
    const read = await readablePackageCopy(storage, config.nodeId, reader, key);
    const record = read.record;
    if (!record) return { found: false, omitted: read.omitted };
    const shown = await presentMemory(readerFor({ storage, config }, reader.auth), record);
    if (!shown) return { found: false, omitted: false };
    const rows = await storage.listLinks(key, {
        direction: opts.direction,
        ...(opts.relation ? { relation: opts.relation } : {}),
        sourceOwner: shown.ownerGaii,
    });
    return { found: true, manifest: shown, links: await incomingOnSourceTerms(storage, config, reader, key, rows, shown) };
}

/**
 * Whether the package others link to is the reader's to read. A link names a key, and the package at a key
 * is its first copy on this node (package-copy.ts ANOTHER ACCOUNT'S COPY IS NOT THE PACKAGE). `held` is the
 * copy the reader was given: their own account's can be a later record at the key of another account's
 * package, and what others say of that package is for its readers.
 */
async function readsLinkedPackage(storage: Storage, config: AimeatConfig, auth: AudienceAuth | null | undefined, key: string, held: MemoryRecord): Promise<boolean> {
    const first = (await firstPackageCopies(storage, config.nodeId, [key])).get(key);
    return !first || localAccountOf(first.ownerGaii) === localAccountOf(held.ownerGaii) || packageAudienceAdmits(storage, auth, first);
}

/** A public copy, or one whose members or organism audience admits `auth` (a node account): package-copy.ts. */
const audienceAdmits = packageAudienceAdmits;

/**
 * The manifest each link row comes from: the oldest copy of the row's source key held in the account
 * of the row's linker (`linked_by`, the contributor's identity, or the bare account name on a row from
 * before 2026-10-22), or null when that account holds none. One keyed read for all the rows.
 */
export async function linkSourceCopies(storage: Storage, config: AimeatConfig, rows: readonly Link[]): Promise<Map<Link, MemoryRecord | null>> {
    const out = new Map<Link, MemoryRecord | null>();
    const keys = [...new Set(rows.map(r => r.source))];
    const suffix = `@${config.nodeId}`;
    const copies = keys.length === 0 ? [] : oldestFirst((await storage.getMemoryByKeysAnyOwner(keys))
        .filter(r => !isGEAI(r.ownerGaii) && r.ownerGaii.endsWith(suffix)));
    for (const row of rows) {
        const account = localAccountOf(row.linked_by);
        out.set(row, account ? copies.find(c => c.key === row.source && localAccountOf(c.ownerGaii) === account) ?? null : null);
    }
    return out;
}

/**
 * Whether a derived-from row is the one the clone route wrote: its source manifest, in the linker's
 * account, carries the `cloned` tag and names `targetKey` as its first link, derived-from. clone_count
 * counted every derived-from row from any namespace, so a package that was no clone raised another
 * account's count with one POST /link (F-b46ff1cfaf, security review 2026-12-13).
 */
export function isCloneRow(row: Link, source: MemoryRecord | null | undefined, targetKey: string): boolean {
    if (row.relation !== 'derived-from' || !source || !(source.tags ?? []).includes('cloned')) return false;
    const first = (source.value as { links?: Array<{ target?: unknown; relation?: unknown }> } | null)?.links?.[0];
    return first?.target === targetKey && first.relation === 'derived-from';
}

/**
 * The incoming rows of `key` on the terms of the package each comes from. A row from a package this
 * reader may read, by the rule the package read itself uses (public; the reader's own account as
 * packageLinksFor admits it; a members or organism audience that admits the reader), is listed whole,
 * and so is a clone's derived-from row, which is the public record clone_count counts. Any other row
 * keeps its relation, description and time and is listed without its source package id and its
 * linker (`source_hidden: true`): a package shows that something builds on it, and a reader learned
 * the id and the account of a private package that links to it (F-827956277e, security review
 * 2026-12-13). Outgoing rows are the package's own and stay whole.
 *
 * A reader who holds a record of their own at the key of another account's package, and may not read that
 * package (readsLinkedPackage), gets the rows of the sources they may read, and no other row.
 */
async function incomingOnSourceTerms(
    storage: Storage, config: AimeatConfig,
    reader: { caller: CallerContext | null; auth: (ReaderAuth & AudienceAuth) | null | undefined },
    key: string, rows: Link[], held: MemoryRecord,
): Promise<PackageLink[]> {
    const incoming = rows.filter(r => r.source !== key && r.target === key);
    if (incoming.length === 0) return rows;
    const readsPackage = await readsLinkedPackage(storage, config, reader.auth, key, held);
    const sources = await linkSourceCopies(storage, config, incoming);
    const { caller } = reader;
    const ownAccount = (copy: MemoryRecord) => {
        if (!caller || caller.visitor || !caller.owner) return false;
        if (copy.ownerGaii === caller.principal) return true;
        if (localAccountOf(copy.ownerGaii) !== caller.owner) return false;
        // Read as the owner: an operator service's agent writes the person's feed line.
        if (readsAsOwner(caller)) { noteServiceRead(caller.principal, [copy]); return true; }
        return visibleToSameOwnerReader(copy, caller.principal);
    };
    const out: PackageLink[] = [];
    for (const row of rows) {
        if (!incoming.includes(row)) { out.push(row); continue; }
        const copy = sources.get(row) ?? null;
        // A package kept from the public is in no list, not even as a row without its source.
        if (copy && packageWithheld(copy) && !ownAccount(copy)) continue;
        const whole = !!copy && ((readsPackage && isCloneRow(row, copy, key)) || ownAccount(copy) || await audienceAdmits(storage, reader.auth, copy));
        if (!whole && !readsPackage) continue;
        out.push(whole ? row : { target: row.target, relation: row.relation, description: row.description, linked_at: row.linked_at, source_hidden: true });
    }
    return out;
}
