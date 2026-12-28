/**
 * @file services/packages/compose/package-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Reading packages with the one visibility rule: a private package is visible to its
 *   author and to nobody else, and a stranger is told it does not exist rather than that it is
 *   private.
 *
 *   WHY THIS IS A SERVICE. The rule was written inline in four read routes, and the node's own MCP
 *   surface could not list or get a package at all — those tools existed only on the connector,
 *   which reaches the node over HTTP. An MCP tool that POSTs to its own route is a second
 *   implementation of the same gate, so the tools call this instead and the rule stays in one place.
 *
 *   THE CALLER IS AN OWNER NAME OR NOTHING. Anonymous reads pass `undefined`, which is the same
 *   thing the routes do when there is no session; nothing here reads a request.
 * @structure PackageReadCaller · listPackagesFor · getPackageFor · getPackageVersionFor ·
 *   listPackageVersionsFor · listInstancesFor
 * @usage
 *   import { getPackageFor } from './package-read.js';
 *   const pkg = await getPackageFor(storage, groupId, req.auth?.owner);
 * @version-history
 *   2026-12-28 — A buyer keeps a package that was opened to everybody later, when its author's account closes
 *     (security review portion 85, C-7).
 *   2026-12-27 — A public or members package of a closed account is read by whom has it installed; an
 *     organism's package and a bought one stay (consumer accounts phase 5).
 *   2026-12-26 — packageVisibleTo: a draft and a withdrawn version are their author's; an account that has
 *     the version installed or bought keeps reading it, and the operator reads a withdrawn one. The lists
 *     follow (security review portion 63, decision U4-2).
 *   2026-12-26 — listPackagesFor and listPackageVersionsFor read no component content
 *     (storage/package-list-projection.ts; security review portion 63, F-a0f1331112).
 *   2026-12-25 — knowsPackage: the author-only acts answer a package the caller has no relation to as a
 *     missing one, and the version list of one counts 0 (consumer accounts phase 1, row 7).
 *   v1.3.2 — 2026-12-05 — listPackagesFor lists one row per package, at the version an install takes
 *     (latestPerGroup); every version was a row, and the limit counted versions.
 *   v1.3.1 — 2026-10-31 — The operator reads a sold package only on a path that passes `trail`, and
 *     the read is written to the operator trail in the author's account (ruled by Jouni, 2026-10-31).
 *   v1.3.0 — 2026-10-31 — packageVisibleTo: a private package its author sells to accounts is read by
 *     an account holding an active purchase and by the operator (sale/package-account-entitlement.ts;
 *     wish-tekij-myy-oman-pakettinsa-toiselle-k-ytt-j-lle-samassa-solmu).
 *   v1.2.0 — 2026-10-17 — packageVisibleTo: 'members' and 'organism:<id>' are read by whom
 *     services/audience.ts admits; the caller may be the request's auth, so a visitor from another
 *     node is told apart from a local account (plan doc-mvcn6c7e4e5q, V3.7).
 *   v1.1.0 — 2026-09-28 — listInstancesFor: the owner's installed copies, for GET /v1/instances and
 *     the aimeat_package_instances MCP tool.
 *   v1.0.0 — 2026-09-05 — Extraction out of routes/packages.ts (four read routes). Behaviour
 *     unchanged; the node MCP surface gains list and get through it.
 */
import type { Storage, PackageRecord, PackageFilter, PackageInstanceRecord } from '../../../storage/interface.js';
import { parseAudience, audienceAllows, isNodeAccount, type AudienceAuth } from '../../audience.js';
import { readAccountSale, activePurchase, accountEntitled, currentPrice } from '../sale/package-account-entitlement.js';
import { operatorOverride, type OperatorAuth } from '../../operator/override.js';
import type { AimeatConfig } from '../../../config.js';
import { ownerWithheld } from '../../../storage/withheld.js';

/**
 * What the operator trail needs (services/operator/override.ts). A read path that passes it admits
 * the operator to a sold private package and writes the read to the author's account; a path that
 * does not pass it never admits the operator there (ruled by Jouni on 2026-10-31).
 */
export type OperatorTrailConfig = Pick<AimeatConfig, 'nodeId' | 'accountEventWindow'>;

/**
 * Who is reading. A route passes the request's auth (or undefined), so a visitor from another node
 * and the anonymous identity are told apart from this node's accounts. A bare owner name is what a
 * service passes when it acts for a local account (an install set, a pull), and it reads as that
 * account.
 */
export type PackageReadCaller = string | AudienceAuth | undefined;

/** The author name a caller is compared to: the account name it carries. */
function authorNameOf(caller: PackageReadCaller): string | undefined {
    return typeof caller === 'string' ? caller : caller?.owner;
}

/** The statuses that keep a version from its readers: a draft is not out yet, a withdrawn version was taken back. */
const HELD_BACK = ['draft', 'withdrawn'] as const;

/** Whether this version is held back, and as what. An archived one is judged by the status it was archived from. */
function heldBackAs(pkg: PackageRecord): (typeof HELD_BACK)[number] | null {
    const status = pkg.status === 'archived' ? pkg.archivedFrom : pkg.status;
    return HELD_BACK.find(s => s === status) ?? null;
}

/**
 * The one visibility rule (plan doc-mvcn6c7e4e5q, V3.7): public to anyone, everything to its author,
 * 'members' and 'organism:<id>' to whom services/audience.ts admits, and private to nobody else.
 *
 * A draft and a withdrawn version are their author's (Jouni, 2026-12-26). Of the version's audience, an
 * account that has it installed still reads it, and so does a buyer when it is withdrawn: they keep what
 * they have. The operator, who may put a withdrawn version back, reads it on a path that passes `trail`.
 *
 * A closed author's public or members version is held back the same way (authorClosed); an organism's
 * version and a bought one are not.
 */
export async function packageVisibleTo(
    storage: Storage, pkg: PackageRecord, caller: PackageReadCaller, trail?: OperatorTrailConfig,
): Promise<boolean> {
    const name = authorNameOf(caller);
    if (name !== undefined && name === pkg.author) return true;
    const held = heldBackAs(pkg);
    if (!(await inAudience(storage, pkg, caller, name, held === 'draft' ? undefined : trail))) return false;
    if ((!held && !authorClosed(pkg)) || await holdsVersion(storage, pkg, caller, name)) return true;
    if (held === 'draft') return false;
    // Whom a private package's own rule admits is a buyer or the operator already.
    if (pkg.visibility === 'private') return true;
    return !!trail && typeof caller === 'object' && operatorOverride(storage, trail, caller as OperatorAuth, {
        ownerOf: pkg.author, area: 'package', action: 'read', subject: `${pkg.name} ${pkg.version}`,
    });
}

/** A version open to anyone, or to every account here, whose author's account is closed (services/moderation/withheld.ts). */
function authorClosed(pkg: PackageRecord): boolean {
    return (pkg.visibility === 'public' || parseAudience(pkg.visibility)?.level === 'members') && ownerWithheld(pkg.author);
}

/** Whether the version's own visibility admits this caller, whatever its status. */
async function inAudience(
    storage: Storage, pkg: PackageRecord, caller: PackageReadCaller, name: string | undefined, trail?: OperatorTrailConfig,
): Promise<boolean> {
    if (pkg.visibility === 'public') return true;
    const audience = parseAudience(pkg.visibility);
    if (audience?.level === 'private') return soldTo(storage, pkg, caller, name, trail);
    if (!audience || audience.level === 'public') return false;
    const auth: AudienceAuth | undefined = typeof caller === 'string' ? { sub: caller, owner: caller } : caller;
    return audienceAllows(storage, audience, auth);
}

/**
 * An account of this node with a copy of this very version installed, or with a purchase of its package when
 * the version is withdrawn or its author's account is closed. A draft is no part of what was bought.
 */
async function holdsVersion(
    storage: Storage, pkg: PackageRecord, caller: PackageReadCaller, name: string | undefined,
): Promise<boolean> {
    if (!name || name.includes('@') || (typeof caller === 'object' && !isNodeAccount(caller))) return false;
    const { instances } = await storage.listInstances({ owner: name, packageGroupId: pkg.packageGroupId, limit: 1000, offset: 0 });
    if (instances.some(i => i.packageVersion === pkg.version && i.status !== 'removed')) return true;
    const held = heldBackAs(pkg);
    return (held === 'withdrawn' || (!held && authorClosed(pkg))) && accountEntitled(storage, pkg.packageGroupId, name);
}

/**
 * A private package its author sells to accounts (sale/package-account-entitlement.ts): read by an
 * account of this node holding an active purchase, and by the node operator, who answers for what is
 * sold here. The content is the author's property, so the operator's read is admitted only on a path
 * that passes `trail`, and is written to the operator trail in the author's account
 * (operatorOverride). A visitor from another node, the anonymous identity and an account without a
 * purchase read nothing. A package that is not sold answers false without a second read.
 */
async function soldTo(
    storage: Storage, pkg: PackageRecord, caller: PackageReadCaller, name: string | undefined, trail?: OperatorTrailConfig,
): Promise<boolean> {
    if (!name || name.includes('@')) return false;
    if (typeof caller === 'object' && !isNodeAccount(caller)) return false;
    const sale = await readAccountSale(storage, pkg.packageGroupId);
    if (!sale) return false;
    if (await activePurchase(storage, sale, name)) return true;
    if (typeof caller !== 'object' || !trail) return false;
    return operatorOverride(storage, trail, caller as OperatorAuth, {
        ownerOf: pkg.author, area: 'package', action: 'read', subject: `${pkg.name} ${pkg.version}`,
    });
}

/**
 * May this account know that the package exists? Whoever may read it, whoever may see it offered for
 * sale, the operator, and an account that installed a copy while it could. The author-only acts ask
 * this before they refuse: a group id is `<name>::<author>`, so anyone can guess one, and a refusal
 * that names the author's right told a stranger that the guess was right. To them the package answers
 * as a missing one (Jouni, 2026-12-25). It is no right to read or change anything.
 */
export async function knowsPackage(
    storage: Storage, pkg: PackageRecord, caller: { owner: string; isOperator?: boolean },
): Promise<boolean> {
    if (caller.isOperator || await packageVisibleTo(storage, pkg, caller.owner)) return true;
    const sale = await readAccountSale(storage, pkg.packageGroupId);
    if (sale && sale.state !== 'ended' && currentPrice(sale) && !ownerWithheld(pkg.author)) return true;
    // A group may hold public and private versions: the one an install takes decides for the group.
    const latest = await storage.getLatestPublished(pkg.packageGroupId);
    if (latest && latest.id !== pkg.id && await packageVisibleTo(storage, latest, caller.owner)) return true;
    const mine = await storage.listInstances({ owner: caller.owner, packageGroupId: pkg.packageGroupId, limit: 1, offset: 0 });
    return mine.total > 0;
}

export interface PackageListQuery {
    author?: string;
    category?: string;
    status?: string;
    // No `visibility`: it is decided in listPackagesFor, never asked for. See the note there.
    search?: string;
    limit?: number;
    offset?: number;
}

/**
 * List packages, defaulting to what the public may see.
 *
 * ASKING FOR YOUR OWN PACKAGES DROPS THE VISIBILITY FILTER. `?author=alice` read by alice returns
 * her private packages too, because a filter that hid them would make her own list lie to her.
 *
 * EVERY OTHER LIST IS PUBLIC, AND THE CALLER DOES NOT GET A SAY IN IT. The sentence that stood here
 * said the filter "cannot be used to read somebody else's private work", and the line under it did
 * the opposite: `visibility: ownList ? undefined : query.visibility ?? 'public'` passed the caller's
 * own word into a storage filter that means `where visibility = ?`. So `GET /v1/packages` — a door
 * with no authentication on it at all — answered `?visibility=private` with every author's private
 * packages, `components` and all, which is their CONTENT and not merely their names. Found by the
 * AI triage of 2026-09-13 and reproduced on aimeat.io before this was written.
 *
 * The value is now decided here and never read from the request: your own list, or the public one.
 * A package is `private` or `public` and nothing else, so there is no third answer to lose.
 *
 * DRAFTS AND WITHDRAWN VERSIONS ARE LISTED TO THEIR AUTHOR ONLY. `?status=draft` answers the caller's own,
 * and another author's answers none. The public list of archived versions leaves out the ones that were a
 * draft or withdrawn when they were archived.
 */
export async function listPackagesFor(
    storage: Storage,
    caller: PackageReadCaller,
    query: PackageListQuery = {},
): Promise<{ packages: PackageRecord[]; total: number }> {
    const status = query.status ?? 'published';
    // A list is public or your own: a members or organism package is not listed to anyone but its
    // author (plan V3.7, "the public listing shows only public"); it is read and installed by id.
    const name = authorNameOf(caller);
    const heldBack = HELD_BACK.some(s => s === status);
    const author = heldBack ? query.author ?? name : query.author;
    const ownList = Boolean(name) && author === name;
    if (heldBack && !ownList) return { packages: [], total: 0 };

    const filter: PackageFilter = {
        author,
        category: query.category,
        status,
        ...(ownList ? {} : { notArchivedFrom: HELD_BACK }),
        visibility: ownList ? undefined : 'public',
        search: query.search,
        // One row per package, at the version an install takes; every version is GET .../versions.
        latestPerGroup: true,
        // 200 packages with their content are up to 200 times packageMaxSizeMb; a list shows none of it.
        withoutContent: true,
        limit: Math.min(200, Math.max(1, query.limit ?? 50)),
        offset: Math.max(0, query.offset ?? 0),
    };

    return storage.listPackages(filter);
}

/** The latest published version of a group, or null when there is none the caller may see. */
export async function getPackageFor(
    storage: Storage, groupId: string, caller: PackageReadCaller, trail?: OperatorTrailConfig,
): Promise<PackageRecord | null> {
    const pkg = await storage.getLatestPublished(groupId);
    if (!pkg) return null;
    return (await packageVisibleTo(storage, pkg, caller, trail)) ? pkg : null;
}

/** One named version of a group, or null when there is none the caller may see. */
export async function getPackageVersionFor(
    storage: Storage, groupId: string, version: string, caller: PackageReadCaller, trail?: OperatorTrailConfig,
): Promise<PackageRecord | null> {
    const pkg = await storage.getPackageByGroupAndVersion(groupId, version);
    if (!pkg) return null;
    return (await packageVisibleTo(storage, pkg, caller, trail)) ? pkg : null;
}

/**
 * The versions of a group the caller may see.
 *
 * `total` stays the storage layer's count of the whole group, which is what the route has always
 * returned; the array is what survived the filter. They differ for a stranger reading a group that
 * holds both public and private versions, and that is the honest pair: the page is what you may
 * read, the total is how the pager was built. A group with no version the caller may see answers 0.
 *
 * With `trail` the operator's list has the withdrawn versions too, as one read on the operator trail.
 */
export async function listPackageVersionsFor(
    storage: Storage, groupId: string, caller: PackageReadCaller,
    paging: { limit?: number; offset?: number } = {}, trail?: OperatorTrailConfig,
): Promise<{ versions: PackageRecord[]; total: number }> {
    const limit = Math.min(200, Math.max(1, paging.limit ?? 50));
    const offset = Math.max(0, paging.offset ?? 0);
    const result = await storage.listVersions(groupId, limit, offset, { withoutContent: true });
    const visible = new Set<string>();
    for (const v of result.versions) if (await packageVisibleTo(storage, v, caller)) visible.add(v.id);
    const taken: PackageRecord[] = [];
    for (const v of trail ? result.versions : []) {
        if (!visible.has(v.id) && heldBackAs(v) === 'withdrawn' && await inAudience(storage, v, caller, authorNameOf(caller))) taken.push(v);
    }
    if (trail && taken.length && typeof caller === 'object' && await operatorOverride(storage, trail, caller as OperatorAuth, {
        ownerOf: taken[0]!.author, area: 'package', action: 'read', subject: `${taken[0]!.name}: withdrawn versions`,
    })) for (const v of taken) visible.add(v.id);
    const versions = result.versions.filter(v => visible.has(v.id));
    // A group none of whose versions the caller may see counts none, as a missing group does. The
    // sample is a version off this page when the page itself is empty (an offset past the end).
    const sample = versions[0] ?? await storage.getLatestPublished(groupId) ?? (await storage.listVersions(groupId, 1, 0)).versions[0];
    const seen = versions.length > 0 || (!!sample && await packageVisibleTo(storage, sample, caller));
    return { versions, total: seen ? result.total : 0 };
}

/**
 * The owner's installed copies of packages. Only ever the caller's own: an install is filed under
 * the bare account name that installed it (package-install.ts), and nothing here takes another.
 * GET /v1/instances and the aimeat_package_instances MCP tool both read through this.
 */
export async function listInstancesFor(
    storage: Storage, owner: string,
    query: { packageGroupId?: string; status?: string; limit?: number; offset?: number } = {},
): Promise<{ instances: PackageInstanceRecord[]; total: number }> {
    const limit = Math.min(200, Math.max(1, query.limit ?? 50));
    const offset = Math.max(0, query.offset ?? 0);
    return storage.listInstances({
        owner, packageGroupId: query.packageGroupId, status: query.status, limit, offset,
    });
}
