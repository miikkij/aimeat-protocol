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
 *   THE RULE, one for both surfaces. A public package for any caller; a package of the caller's own
 *   account for the owner in person, for the agent whose own record it is, and for the owner's agents
 *   holding memory:read-as-owner; a package shared with this node's accounts or one organism for a
 *   caller that audience admits. Then what the classification reader shows. The outgoing rows are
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
import { loadOwnerAgents } from '../db/owner-identity.js';
import { readsAsOwner } from '../owner/scope-read.js';
import { isNodeAccount, type AudienceAuth } from '../audience.js';
import { packageAudienceOf, knowledgeAudienceAllows } from './audience.js';
import { readerFor, type ReaderAuth } from '../classification/reader.js';
import { presentMemory } from '../classification/present-memory.js';
import { isGEAI, localAccountName, localAccountOf } from '../../utils/gaii.js';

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
    const { caller } = reader;
    // Every live copy of this one key, oldest first, held by an account or an agent of this node (the
    // identities a package import writes under; an ecosystem app or a visitor's namespace is no account).
    const suffix = `@${config.nodeId}`;
    const copies = oldestFirst((await storage.getMemoryByKeysAnyOwner([key]))
        .filter(r => r.key === key && !isGEAI(r.ownerGaii) && r.ownerGaii.endsWith(suffix)));
    let record: MemoryRecord | undefined;
    let omitted = false;

    // The caller's own account: the principal's own copy, or the account's for the owner in person and
    // for an agent holding memory:read-as-owner.
    if (caller && !caller.visitor && caller.owner) {
        const identities = new Set([caller.ownerGhii, ...(await loadOwnerAgents(storage, caller.owner)).map(a => a.gaii)]);
        const own = copies.filter(r => identities.has(r.ownerGaii));
        record = own.find(r => r.ownerGaii === caller.principal)
            ?? (caller.inPerson || readsAsOwner(caller) ? own[0] : undefined);
        omitted = !record && own.length > 0;
    }
    // Of the copies this caller may read, the oldest: a public manifest of any account, or one shared
    // with this node's accounts or one organism whose audience admits the caller. The public copies
    // were asked first, so another account's later public record at the key answered for a package
    // shared with members or an organism, with that account's rows (F-643db80973, security review
    // 2026-12-13; the rule helpers.ts findReadableManifest has had since secaudit2026nov26 F6).
    if (!record) {
        for (const r of copies) {
            if (await audienceAdmits(storage, reader.auth, r)) { record = r; break; }
        }
    }
    if (!record) return { found: false, omitted };
    const shown = await presentMemory(readerFor({ storage, config }, reader.auth), record);
    if (!shown) return { found: false, omitted: false };
    const rows = await storage.listLinks(key, {
        direction: opts.direction,
        ...(opts.relation ? { relation: opts.relation } : {}),
        sourceOwner: shown.ownerGaii,
    });
    return { found: true, manifest: shown, links: await incomingOnSourceTerms(storage, config, reader, key, rows) };
}

/** A public copy, or one whose members or organism audience admits `auth` (a node account). */
async function audienceAdmits(storage: Storage, auth: AudienceAuth | null | undefined, r: MemoryRecord): Promise<boolean> {
    if (r.visibility === 'public') return true;
    if (!isNodeAccount(auth)) return false;
    const audience = packageAudienceOf(r.value);
    if (audience !== 'members' && !audience.startsWith('organism:')) return false;
    return knowledgeAudienceAllows(storage, audience, auth, localAccountName(r.ownerGaii));
}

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
 */
async function incomingOnSourceTerms(
    storage: Storage, config: AimeatConfig,
    reader: { caller: CallerContext | null; auth: (ReaderAuth & AudienceAuth) | null | undefined },
    key: string, rows: Link[],
): Promise<PackageLink[]> {
    const incoming = rows.filter(r => r.source !== key && r.target === key);
    if (incoming.length === 0) return rows;
    const sources = await linkSourceCopies(storage, config, incoming);
    const { caller } = reader;
    const ownAccount = (copy: MemoryRecord) => !!caller && !caller.visitor && !!caller.owner
        && (copy.ownerGaii === caller.principal
            || ((caller.inPerson || readsAsOwner(caller)) && localAccountOf(copy.ownerGaii) === caller.owner));
    const out: PackageLink[] = [];
    for (const row of rows) {
        if (!incoming.includes(row)) { out.push(row); continue; }
        const copy = sources.get(row) ?? null;
        const whole = !!copy && (isCloneRow(row, copy, key) || ownAccount(copy) || await audienceAdmits(storage, reader.auth, copy));
        out.push(whole ? row : { target: row.target, relation: row.relation, description: row.description, linked_at: row.linked_at, source_hidden: true });
    }
    return out;
}
