/**
 * @file services/packages/compose/package-create.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Writing a package version: normalise the components, hold the ceilings, pick the
 *   version string, build the record, persist it. Two acts — the first version of a new group, and
 *   a new version of a group that already exists.
 *
 *   WHY THIS IS A SERVICE AND NOT A ROUTE BODY. The same sequence was written three times inside
 *   routes/packages.ts (create, versions, import), each with its own copy of the size arithmetic and
 *   its own hash function, and the composer added in the same work would have made a fourth. Lifting
 *   it here means one ceiling, one hash, one record shape, and a refusal that reads the same on
 *   every door — the HTTP route, the MCP tool, and the composer that builds a package out of the
 *   owner's own apps.
 *
 *   REFUSALS ARE RETURNED, NOT THROWN, in the same union shape package-install.ts uses. Every status
 *   code and message below is the one the route already answered; the route maps the union back to a
 *   response and changed none of them.
 * @structure PackageWriteResult · RawComponentInput · normalizeComponents · wellFormed · hashContent ·
 *   nextPackageVersion · createPackageGroup(deps, caller, input) · addPackageVersion(deps, caller, input)
 *   · setPackageVersionStatus · updatePackageGroup(deps, caller, input)
 * @usage
 *   import { createPackageGroup } from './package-create.js';
 *   const out = await createPackageGroup({ storage, config }, caller, { name, components });
 *   if (!out.ok) return res.status(out.status).json(error(nodeId, out.code, out.message));
 * @version-history
 *   2026-12-26 — A version its author withdrew and serves again leaves the list of withdrawn versions other
 *     nodes read (package-withdrawal-record.ts liftOwnWithdrawal; change-prover).
 *   2026-12-26 — setPackageVersionStatus: a version an operator withdrew is put back only by an operator
 *     (package-withdrawal-record.ts; security review portion 63, decision U4-3).
 *   2026-12-26 — The version pages a write walks carry no component content (F-a0f1331112, security review
 *     portion 63).
 *   2026-12-26 — A new version's extension keeps an ODPS address the stored version has (package-validate.ts).
 *   2026-12-26 — While the operator has packages turned off nothing is created, published or shown to more
 *     readers; archiving and making private stay (services/feature-switch/switch.ts; security review portion U8).
 *   2026-12-25 — A version, a status and a group change of a package the caller has no relation to answer
 *     as on a missing one (package-read.ts knowsPackage; consumer accounts phase 1, row 7).
 *   2026-12-25 — A package version is stored only while its author's account stands, 410 ACCOUNT_GONE
 *     (services/account/late-write.ts); `accounts` on the caller is that account as it was read before a
 *     wait (security review portion 60).
 *   2026-12-25 — nextPackageVersion gives a version that sorts after every one of the package, with the
 *     rule the seeder has (package-version.ts). The tenth version of one minute, and one published after
 *     the clock went back, sorted before an older one, and installs took the older (security review
 *     portion 61b, D6).
 *   2026-12-21 — Create and a new version hold the count and size ceilings before the content checks: a
 *     real write over one is refused before any component is linted or probed, and a dry run lists the
 *     ceiling without them (F-08c2ce89b0). updatePackageGroup writes every version of the group, a page
 *     at a time; it wrote the newest 1000 (F-8ae9d5a119). Both security review portion 29.
 *   v1.9.0 — 2026-12-03 — Create and a new version run the content checks the install runs
 *     (package-validate.ts) before the ceilings, the quota and any write: problems refuse the write with
 *     400 PACKAGE_INVALID and `problems`. `dryRun` on either input writes nothing and answers the record
 *     it would write with every problem, the ceiling, catalogue, quota and conflict refusals listed among
 *     them (aimeat-apps RELEASE.md V1).
 *   v1.8.0 — 2026-12-03 — Create and a new version take `catalog`, the fields the Apps view shows
 *     (catalogue/package-catalog.ts), kept in the manifest record; a version that names none keeps the
 *     previous version's (wish-sovelluskatalogi-sovellukset-n-kym-oletusrepository-ja-asenn, B2).
 *   v1.7.0 — 2026-10-31 — updatePackageGroup refuses any visibility but private while the group is on
 *     sale to accounts (409 PACKAGE_PRICED; sale/package-account-entitlement.ts saleVisibilityRefusal).
 *   2026-10-31 — updatePackageGroup checks every visibility it writes (`!== undefined`), so an empty
 *     string, false or null is 400 INVALID_INPUT; only a non-empty one was checked and any other was
 *     written to every version (secaudit 2026-10-31 inv-25).
 *   v1.6.0 — 2026-10-18 — updatePackageGroup: the body of PATCH /v1/packages/:groupId, moved here so an
 *     approved publish request makes a group public through the same function (plan doc-mvcn6c7e4e5q, V4).
 *   v1.5.0 — 2026-10-17 — Two more visibilities: 'members' (every account of this node) and
 *     'organism:<id>' (that organism's active members); packageVisibilityRefusal refuses an organism
 *     the author is not in with 400 NOT_ORGANISM_MEMBER before the write (plan doc-mvcn6c7e4e5q, V3.7).
 *   v1.4.0 — 2026-10-10 — checkCeilings is exported and checkAuthorQuota takes how many groups the
 *     caller adds, so the set composer checks every write before the first (secaudit 2026-10-10, I20).
 *   v1.3.0 — 2026-10-02 — The per-author quota counts package groups that are not archived
 *     (storage.countPackageGroups), not version rows.
 *   v1.2.0 — 2026-09-28 — The `beta` status: a version on a repository's beta channel only.
 *   v1.1.0 — 2026-09-12 — PackageCreateCaller loses `sub`. Its own comment said the field existed
 *     only as the fallback resolveGhii took, and that fallback was the bare account name on an owner
 *     session; the helper composes the GHII from the node now, so five doors and two MCP tools stop
 *     carrying the value. wish-identity-gate-sees-resolveghii.
 *   v1.0.0 — 2026-09-05 — Extraction out of routes/packages.ts (create + versions), with three
 *     deliberate changes to what the create act does, each named here because a reader of the diff
 *     will otherwise take them for extraction slips:
 *     (1) `status` defaults to 'published', not 'draft'. A created package was unreachable: the
 *         list route defaults to status=published, GET reads getLatestPublished, and install refuses
 *         anything else — while no MCP or CLI tool exposed the PATCH that flips it. An agent could
 *         publish a package and then neither see it nor install it.
 *     (2) `visibility` defaults to 'private', not 'public'. The connector's own published tool
 *         description already said "default private", and creating is now an owner's act rather than
 *         an operator's, so a package must not become world-visible by omission.
 *     (3) `status` and `visibility` are validated. The create route accepted any string and stored
 *         it; the PATCH route has always answered 400 for the same value.
 */
import { randomUUID, createHash } from 'node:crypto';
import type { AimeatConfig } from '../../../config.js';
import { featureOff } from '../../feature-switch/switch.js';
import type {
    Storage,
    PackageRecord,
    PackageComponent,
    PackageComponentType,
} from '../../../storage/interface.js';
import { resolveGhii } from '../../../utils/ghii-resolver.js';
import { checkAudienceWrite, writerAuthOf } from '../../publishing/audience-write.js';
import { emitChange } from '../../event-bus.js';
import { accountsNow, AccountGoneError, type AccountsNow } from '../../account/late-write.js';
import { saleVisibilityRefusal } from '../sale/package-account-entitlement.js';
import { parseCatalog, catalogOf, withCatalog } from '../catalogue/package-catalog.js';
import { validatePackageComponents, packageInvalidRefusal } from './internal/package-validate.js';
import { knowsPackage } from './package-read.js';
import { liftOwnWithdrawal, liftWithdrawal, operatorWithdrawal, type Withdrawal } from './internal/package-withdrawal-record.js';
import { generateVersion, nextSeedVersion } from './internal/package-version.js';

/**
 * The manifest record a write stores: `base` with the catalogue the caller sent (`raw`), or, when
 * they sent none, with the one `base` already holds or else the previous version's. A refusal is
 * returned, not thrown, like every other refusal here.
 */
function manifestWithCatalog(base: string, raw: unknown, previousManifest: string | null): { ok: true; manifest: string } | Extract<PackageWriteResult, { ok: false }> {
    const parsed = parseCatalog(raw);
    if (!parsed.ok) return { ok: false, status: 400, code: 'INVALID_CATALOG', message: parsed.problems.join(' ') };
    const catalog = raw !== undefined ? parsed.catalog : (catalogOf(base) ?? (previousManifest ? catalogOf(previousManifest) : null));
    if (raw === undefined && (!catalog || catalogOf(base))) return { ok: true, manifest: base };
    const manifest = withCatalog(base, catalog);
    if (manifest === null) {
        return { ok: false, status: 400, code: 'INVALID_MANIFEST', message: 'The manifest is a JSON object when the package has a catalogue, so the catalogue can be kept beside it.' };
    }
    return { ok: true, manifest };
}

/** The per-author ceiling when config carries none. config.packageMaxPerAuthor normally wins. */
const MAX_PACKAGES_PER_AUTHOR = 100;
/** The versions updatePackageGroup reads in one page. */
const VERSION_PAGE = 500;

/**
 * The only statuses and visibilities a package may hold. One list, read by every door.
 * `beta` is a version released on a repository's beta channel only (package-entitlements.ts): it is
 * served to the nodes whose entitlement follows beta, and to nobody else, until the author sets it
 * `published`.
 */
export const VALID_STATUSES = ['draft', 'published', 'beta', 'archived'] as const;
/**
 * The visibilities spelled as words. `organism:<id>` is the fourth (services/audience.ts): the
 * active members of one organism. 'members' is every account of this node. Both are decided by
 * audienceAllows on every read (package-read.ts packageVisibleTo).
 */
export const VALID_VISIBILITIES = ['private', 'members', 'public'] as const;
/** How a refusal names the four. */
export const VISIBILITY_WORDS = 'private, members, organism:<id>, public';

export type PackageStatus = (typeof VALID_STATUSES)[number];
export type PackageVisibility = (typeof VALID_VISIBILITIES)[number] | `organism:${string}`;

/**
 * Why this author may not give a package this visibility, or null. A value that is none of the four
 * is 400 INVALID_INPUT; an organism the author is not an active member of is 400 NOT_ORGANISM_MEMBER
 * (services/publishing/audience-write.ts). Asked before anything is written.
 */
export async function packageVisibilityRefusal(
    storage: Storage, value: unknown, owner: string,
): Promise<Extract<PackageWriteResult, { ok: false }> | null> {
    const checked = await checkAudienceWrite(storage, value, writerAuthOf(owner), ['private', 'members', 'organism', 'public']);
    if (checked.ok) return null;
    return { ok: false, status: checked.status, code: checked.code, message: checked.code === 'INVALID_INPUT' ? `visibility must be one of: ${VISIBILITY_WORDS}` : checked.message };
}

/** Raw, client-supplied component shape from a request body or a parsed ZIP (pre-validation). */
export interface RawComponentInput {
    id: string;
    type: string;
    label?: string;
    content?: string;
    contentHash?: string;
    dependencies?: string[];
    meta?: Record<string, unknown>;
}

/**
 * A write's answer. A dry run (`dryRun` on the input) answers `dryRun: true` with the record it would
 * have written and every content problem (package-validate.ts), and writes nothing. A refusal for
 * content problems is 400 PACKAGE_INVALID and carries them in `problems`.
 */
export type PackageWriteResult =
    | { ok: true; package: PackageRecord; dryRun?: undefined }
    | { ok: true; dryRun: true; problems: string[]; package: PackageRecord }
    | { ok: false; status: number; code: string; message: string; problems?: string[] };

export interface PackageCreateDeps {
    storage: Storage;
    config: AimeatConfig;
}

/**
 * Who is writing. The bare account name is all of it: the author a package records is the owner's
 * GHII, and resolveGhii composes that from the node itself. The raw principal used to travel here
 * too, as the fallback identity that helper took, and on an owner session it was the bare account
 * name — the one value a stored record must never carry (2026-09-12).
 */
export interface PackageCreateCaller {
    owner: string;
    /** The owner's account, read by a caller that did other work first (a pull from another node). Absent: read when the write starts. */
    accounts?: AccountsNow;
}

export interface PackageCreateInput {
    name: string;
    components: RawComponentInput[];
    description?: string;
    category?: string;
    tags?: string[];
    visibility?: string;
    status?: string;
    changelog?: string;
    manifest?: string;
    /** The catalogue fields (package-catalog.ts), checked before anything is written. */
    catalog?: unknown;
    /** Run every check and write nothing; the answer lists the content problems (package-validate.ts). */
    dryRun?: boolean;
}

export interface PackageVersionInput {
    groupId: string;
    /** Omitted keeps the previous version's components, which is what the route has always done. */
    components?: RawComponentInput[];
    changelog?: string;
    manifest?: string;
    status?: string;
    /** Omitted keeps the previous version's catalogue; null removes it. */
    catalog?: unknown;
    /** Run every check and write nothing; the answer lists the content problems (package-validate.ts). */
    dryRun?: boolean;
}

export interface PackageStatusInput {
    groupId: string;
    /** Omitted means the newest version in the group. Both providers order by version descending. */
    version?: string;
    /** Omitted keeps the status it has, which is what a PATCH with an empty body has always done. */
    status?: string;
}

/** SHA-256 of content, for change detection. The one hash function packages use. */
export function hashContent(content: string): string {
    return createHash('sha256').update(content).digest('hex');
}

/**
 * Client shape → stored shape.
 *
 * THE HASH IS ALWAYS COMPUTED FROM THE CONTENT, never taken from the caller. A supplied hash used to
 * win, and a caller that fetched a package, edited one component and posted it back as a new version
 * sent the OLD hash with the NEW bytes — after which the update diff compared hash to hash, saw no
 * change, and the new version was invisible to every installed copy. Nothing needs the caller's
 * value: the ZIP path computes it from the file bytes anyway, so this costs one hash per component
 * and removes a whole class of silently wrong answers downstream.
 */
export function normalizeComponents(raw: RawComponentInput[]): PackageComponent[] {
    return raw.map(c => ({
        id: c.id,
        type: c.type as PackageComponentType,
        label: c.label ?? '',
        content: c.content ?? '',
        contentHash: hashContent(c.content ?? ''),
        dependencies: c.dependencies ?? [],
        ...(c.meta && Object.keys(c.meta).length > 0 ? { meta: c.meta } : {}),
    }));
}

/**
 * The components a dry run can still normalise: objects only, with string content. What is dropped
 * or emptied here is already a problem in the dry run's list (package-validate.ts), and a real write
 * with such a component was refused before this is called.
 */
export function wellFormed(raw: RawComponentInput[]): RawComponentInput[] {
    return raw
        .filter(c => c !== null && typeof c === 'object')
        .map(c => (c.content === undefined || typeof c.content === 'string' ? c : { ...c, content: '' }));
}

/**
 * The next version string for a group: this minute, with a `-002`, `-003` counter when the group already
 * has a version of this minute or of a later one (package-version.ts). It sorts after every version the
 * group has, because the highest one is the version an install takes.
 */
export async function nextPackageVersion(storage: Storage, groupId: string): Promise<string> {
    const existing = await storage.listVersions(groupId, 100, 0, { withoutContent: true });
    return nextSeedVersion(generateVersion(), existing.versions.map(v => v.version));
}

/**
 * Component count and total byte size against the node's ceilings. Exported for the set composer,
 * which checks every package it will write before it writes the first (package-compose-set.ts).
 */
export function checkCeilings(config: AimeatConfig, components: PackageComponent[]): PackageWriteResult | null {
    if (components.length > config.packageMaxComponents) {
        return {
            ok: false, status: 413, code: 'COMPONENT_LIMIT_EXCEEDED',
            message: `Package has ${components.length} components, max is ${config.packageMaxComponents}`,
        };
    }
    const totalSizeBytes = components.reduce((sum, c) => sum + Buffer.byteLength(c.content ?? '', 'utf-8'), 0);
    const maxSizeBytes = config.packageMaxSizeMb * 1024 * 1024;
    if (totalSizeBytes > maxSizeBytes) {
        return {
            ok: false, status: 413, code: 'SIZE_EXCEEDED',
            message: `Total component size ${(totalSizeBytes / 1024 / 1024).toFixed(1)}MB exceeds limit of ${config.packageMaxSizeMb}MB`,
        };
    }
    return null;
}

/**
 * How many package groups this author already holds, against the per-author ceiling. A group counts
 * once however many versions it has, and an archived group does not count, which is what the refusal
 * tells the author to do. It used to read `listPackages(...).total`, a count of version rows.
 * `adding` is how many new groups the caller will create; the set composer asks for all of its own at
 * once (package-compose-set.ts).
 */
export async function checkAuthorQuota(
    deps: PackageCreateDeps, owner: string, adding = 1,
): Promise<PackageWriteResult | null> {
    const maxPerAuthor = deps.config.packageMaxPerAuthor ?? MAX_PACKAGES_PER_AUTHOR;
    const groups = await deps.storage.countPackageGroups(owner);
    if (groups + adding > maxPerAuthor) {
        return {
            ok: false, status: 413, code: 'QUOTA_EXCEEDED',
            message: `Maximum ${maxPerAuthor} packages per author. Archive unused packages first.`,
        };
    }
    return null;
}

/** The one place a package row is written, so the storage layer's uniqueness error reads the same. */
async function persist(storage: Storage, accounts: AccountsNow, record: PackageRecord, name: string): Promise<PackageWriteResult> {
    try {
        const created = await accounts.write(() => storage.createPackage(record));
        emitChange('packages');
        return { ok: true, package: created };
    } catch (e) {
        if (e instanceof AccountGoneError) return { ok: false, status: e.status, code: e.code, message: e.message };
        const err = e as { message?: string; code?: string };
        if (err.message === 'PACKAGE_EXISTS' || err.code === 'SQLITE_CONSTRAINT_UNIQUE' || err.code === 'P2002') {
            return {
                ok: false, status: 409, code: 'CONFLICT',
                message: `Package "${name}" already exists for this author`,
            };
        }
        throw e;
    }
}

/**
 * Create the FIRST version of a package group.
 *
 * Refuses when this author already has a group of this name, and names the door that publishes a new
 * version instead. Authorisation happened before this call.
 */
export async function createPackageGroup(
    deps: PackageCreateDeps,
    caller: PackageCreateCaller,
    input: PackageCreateInput,
): Promise<PackageWriteResult> {
    const { storage, config } = deps;
    const off = featureOff(config, 'packages');
    if (off) return off;
    const { owner } = caller;
    const accounts = caller.accounts ?? await accountsNow(storage, owner);

    if (!input.name || typeof input.name !== 'string') {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'name is required and must be a string' };
    }
    if (!Array.isArray(input.components) || input.components.length === 0) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'components must be an array with at least 1 item' };
    }

    const status = (input.status ?? 'published') as PackageStatus;
    if (!VALID_STATUSES.includes(status)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `status must be one of: ${VALID_STATUSES.join(', ')}` };
    }
    const visibility = (input.visibility ?? 'private') as PackageVisibility;
    const refused = await packageVisibilityRefusal(storage, visibility, owner);
    if (refused) return refused;

    const packageGroupId = `${input.name}::${owner}`;
    // The count and size ceilings first: they cost one pass over the list, and the content checks below
    // lint, probe and walk every component (F-08c2ce89b0). Over a ceiling, a real write is refused here,
    // and a dry run lists the ceiling and skips the content checks, whose work is the cost bounded.
    // A malformed component is left out of the count here and named by the content checks.
    const components = normalizeComponents(wellFormed(input.components));
    const ceilingHit = checkCeilings(config, components);
    if (ceilingHit && !ceilingHit.ok && !input.dryRun) return ceilingHit;
    // The content checks the install will run, before the quota and any write (package-validate.ts).
    // A real write with problems is refused; a dry run collects the refusals below as problems too, so
    // one answer lists everything that would stop the write.
    const problems = ceilingHit && !ceilingHit.ok ? [`${ceilingHit.code}: ${ceilingHit.message}`]
        : await validatePackageComponents(deps, input.components, { owner, packageName: input.name });
    if (problems.length && !input.dryRun) return packageInvalidRefusal(problems);
    const orProblem = (r: PackageWriteResult | Extract<PackageWriteResult, { ok: false }> | null): PackageWriteResult | null => {
        if (!r || r.ok) return null;
        if (!input.dryRun) return r;
        problems.push(`${r.code}: ${r.message}`);
        return null;
    };

    const withCat = manifestWithCatalog(input.manifest ?? '', input.catalog, null);
    const catalogRefused = orProblem(withCat.ok ? null : withCat);
    if (catalogRefused) return catalogRefused;

    const quota = orProblem(await checkAuthorQuota(deps, owner));
    if (quota) return quota;

    const existingGroup = await storage.listVersions(packageGroupId, 1, 0);
    const conflict = orProblem(existingGroup.total > 0 ? {
        ok: false, status: 409, code: 'CONFLICT',
        message: `Package "${input.name}" already exists for this author. Use POST /v1/packages/${encodeURIComponent(packageGroupId)}/versions to publish a new version.`,
    } : null);
    if (conflict) return conflict;

    const now = new Date().toISOString();
    const record: PackageRecord = {
        id: randomUUID(),
        packageGroupId,
        name: input.name,
        author: owner,
        authorGhii: await resolveGhii(storage, owner, config),
        version: generateVersion(),
        changelog: input.changelog ?? '',
        description: input.description ?? '',
        category: input.category ?? 'other',
        tags: input.tags ?? [],
        visibility,
        status,
        components,
        manifest: withCat.ok ? withCat.manifest : (input.manifest ?? ''),
        createdAt: now,
        updatedAt: now,
    };

    if (input.dryRun) return { ok: true, dryRun: true, problems, package: record };
    return persist(storage, accounts, record, input.name);
}

/**
 * Publish a NEW VERSION of a group that already exists.
 *
 * The group's author is the only principal that may add to it, and that check reads the author on the
 * stored record rather than anything the caller supplied. No quota check: the group already counts
 * against it, so a new version of a package the author already holds costs nothing.
 */
export async function addPackageVersion(
    deps: PackageCreateDeps,
    caller: PackageCreateCaller,
    input: PackageVersionInput,
): Promise<PackageWriteResult> {
    const { storage, config } = deps;
    const off = featureOff(config, 'packages');
    if (off) return off;
    const { groupId } = input;
    const accounts = caller.accounts ?? await accountsNow(storage, caller.owner);

    const latest = await storage.getLatestPublished(groupId);
    const anyVersion = latest ?? (await storage.listVersions(groupId, 1, 0)).versions[0];
    if (!anyVersion || !(await knowsPackage(storage, anyVersion, caller))) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Package group not found: ${groupId}` };
    }
    if (anyVersion.author !== caller.owner) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only the package author can publish new versions' };
    }

    const status = (input.status ?? 'draft') as PackageStatus;
    if (!VALID_STATUSES.includes(status)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `status must be one of: ${VALID_STATUSES.join(', ')}` };
    }

    // Omitted components mean "the same parts, new version": the stored ones are already normalised,
    // so they pass through rather than being re-hashed.
    const given: unknown = input.components;
    const components = given === undefined || given === null
        ? anyVersion.components
        : normalizeComponents(wellFormed(Array.isArray(given) ? given as RawComponentInput[] : []));

    // The count and size ceilings before the content checks, as createPackageGroup does (F-08c2ce89b0):
    // over one, a real write is refused here and a dry run lists it and skips the content checks.
    const ceiling = checkCeilings(config, components);
    const over = !!ceiling && !ceiling.ok;
    if (over && !input.dryRun) return ceiling;
    // The content checks on the components handed in, before anything is written (package-validate.ts).
    // Omitted components carry the stored ones, which this write does not change, so they are not checked.
    const problems = over ? [`${ceiling.code}: ${ceiling.message}`]
        : given === undefined || given === null ? []
            : Array.isArray(given) ? await validatePackageComponents(deps, given, { owner: anyVersion.author, packageName: anyVersion.name, storedComponents: anyVersion.components })
                : ['components is a list of components, or omitted to keep the previous version\'s.'];
    if (problems.length && !input.dryRun) return packageInvalidRefusal(problems);

    const withCat = manifestWithCatalog(input.manifest ?? anyVersion.manifest, input.catalog, anyVersion.manifest);
    if (!withCat.ok) {
        if (!input.dryRun) return withCat;
        problems.push(`${withCat.code}: ${withCat.message}`);
    }

    const now = new Date().toISOString();
    const record: PackageRecord = {
        id: randomUUID(),
        packageGroupId: groupId,
        name: anyVersion.name,
        author: anyVersion.author,
        authorGhii: anyVersion.authorGhii,
        version: await nextPackageVersion(storage, groupId),
        changelog: input.changelog ?? '',
        description: anyVersion.description,
        category: anyVersion.category,
        tags: anyVersion.tags,
        visibility: anyVersion.visibility,
        status,
        components,
        manifest: withCat.ok ? withCat.manifest : (input.manifest ?? anyVersion.manifest),
        createdAt: now,
        updatedAt: now,
    };

    if (input.dryRun) return { ok: true, dryRun: true, problems, package: record };
    return persist(storage, accounts, record, anyVersion.name);
}

/**
 * Move one version between draft, published and archived.
 *
 * THE ACT THAT MADE PUBLISHING POSSIBLE. A package is created private and, before this had a door on
 * any MCP surface, the status could only be changed by PATCHing an exact version over HTTP. An agent
 * could therefore author a package and then neither see it (the read doors default to published) nor
 * install it (install refuses anything else).
 *
 * Omitting the version takes the newest one, which is what a person means by "publish it". The
 * author check reads the author on the stored record.
 *
 * A version an operator withdrew goes back only by an operator, to the status it had (Jouni,
 * 2026-12-26); its author may archive it. An operator changes no other status of another author.
 */
export async function setPackageVersionStatus(
    deps: PackageCreateDeps,
    caller: PackageCreateCaller & { isOperator?: boolean },
    input: PackageStatusInput,
): Promise<PackageWriteResult> {
    const { storage } = deps;
    const { groupId } = input;

    // Read, then author, then validate — the order the PATCH route has always used.
    const pkg = input.version
        ? await storage.getPackageByGroupAndVersion(groupId, input.version)
        : (await storage.listVersions(groupId, 1, 0)).versions[0] ?? null;

    if (!pkg || !(await knowsPackage(storage, pkg, caller))) {
        const which = input.version ? `Version ${input.version} not found for package ${groupId}` : `Package not found: ${groupId}`;
        return { ok: false, status: 404, code: 'NOT_FOUND', message: which };
    }
    const held = await operatorWithdrawal(storage, pkg);
    if (pkg.author !== caller.owner && !(caller.isOperator && held)) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only the package author can update version status' };
    }
    if (input.status !== undefined && !VALID_STATUSES.includes(input.status as PackageStatus)) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `status must be one of: ${VALID_STATUSES.join(', ')}` };
    }

    const status = input.status ?? pkg.status;
    const off = status === 'published' || status === 'beta' ? featureOff(deps.config, 'packages') : null;
    if (off) return off;
    const updated = held && caller.isOperator && input.status !== undefined
        ? await putBack(storage, pkg, held, caller.owner, input.status as PackageStatus)
        : await setOwnVersionStatus(storage, pkg, held, input.status as PackageStatus | undefined);
    if (!updated) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Version ${pkg.version} not found for package ${groupId}` };
    }
    if ('ok' in updated) return updated;
    emitChange('packages');
    return { ok: true, package: updated };
}

type StatusRefusal = Extract<PackageWriteResult, { ok: false }>;

/** The author's own change. An operator's withdrawal, also one that lands beside this write, leaves only `archived`. */
async function setOwnVersionStatus(
    storage: Storage, pkg: PackageRecord, held: Withdrawal | null, status: PackageStatus | undefined,
): Promise<PackageRecord | StatusRefusal | null> {
    const refused = (w: Withdrawal): StatusRefusal => ({
        ok: false, status: 403, code: 'WITHDRAWN_BY_OPERATOR',
        message: `The operator of this AIMEAT withdrew version ${pkg.version}: ${w.reason} Only an operator puts it back. You can publish a new version.`,
    });
    if (status === 'archived') return await storage.archivePackage(pkg.id) ? storage.getPackage(pkg.id) : null;
    if (held && status !== undefined && status !== pkg.status) return refused(held);
    const updated = await storage.updatePackage(pkg.id, { ...(status ? { status } : {}), updatedAt: new Date().toISOString() });
    const landed = status && !held ? await operatorWithdrawal(storage, pkg) : null;
    if (!landed) {
        // Served again, so other nodes are no longer told that it is withdrawn.
        if (updated && (status === 'published' || status === 'beta')) await liftOwnWithdrawal(storage, pkg);
        return updated;
    }
    await storage.updatePackage(pkg.id, { status: 'withdrawn', updatedAt: new Date().toISOString() });
    return refused(landed);
}

/** An operator puts a withdrawn version back to the status it had. One its author archived since stays archived, and is the author's again. */
async function putBack(
    storage: Storage, pkg: PackageRecord, held: Withdrawal, by: string, status: PackageStatus,
): Promise<PackageRecord | StatusRefusal | null> {
    const was = held.was ?? 'published';
    if (status !== was) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `Version ${pkg.version} was ${was} when it was withdrawn. An operator puts it back to that status.` };
    }
    await liftWithdrawal(storage, pkg.packageGroupId, pkg.version, by);
    const archivedSince = pkg.status === 'archived';
    return storage.updatePackage(pkg.id, { ...(archivedSince ? { archivedFrom: was } : { status: was }), updatedAt: new Date().toISOString() });
}

export interface PackageGroupUpdateInput {
    groupId: string;
    description?: unknown;
    tags?: unknown;
    /** private, members, organism:<id> or public; omitted keeps the group's. */
    visibility?: unknown;
}

/**
 * Change a group's description, tags or visibility on every version of it. The body of PATCH
 * /v1/packages/:groupId, and what an approved publish request calls to make the group public
 * (services/publish-decisions/internal/apply-package.ts), so both take the same author check and the same
 * visibility check. Answers the newest published version, else the newest one, as the route did.
 */
export async function updatePackageGroup(
    deps: PackageCreateDeps,
    caller: PackageCreateCaller,
    input: PackageGroupUpdateInput,
): Promise<PackageWriteResult> {
    const { storage } = deps;
    const { groupId } = input;
    const newest = await storage.listVersions(groupId, 1, 0);
    if (newest.versions.length === 0 || !(await knowsPackage(storage, newest.versions[0], caller))) {
        return { ok: false, status: 404, code: 'NOT_FOUND', message: `Package group not found: ${groupId}` };
    }
    if (newest.versions[0].author !== caller.owner) {
        return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only the package author can update group metadata' };
    }
    // Making it private, or keeping what it has, opens nothing.
    const opens = input.visibility !== undefined && input.visibility !== 'private' && input.visibility !== newest.versions[0].visibility;
    const off = opens ? featureOff(deps.config, 'packages') : null;
    if (off) return off;
    // private, members, organism:<id> or public; an organism the author is not in is 400 before any write.
    // Asked of every visibility the write below stores, an empty or false one included (secaudit 2026-10-31 inv-25).
    const refused = input.visibility !== undefined ? await packageVisibilityRefusal(storage, input.visibility, caller.owner) : null;
    if (refused) return refused;
    // A package on sale to accounts stays private, or its content reaches readers who did not buy it.
    const priced = await saleVisibilityRefusal(storage, groupId, input.visibility);
    if (priced) return priced;

    const updates: Partial<PackageRecord> = { updatedAt: new Date().toISOString() };
    if (input.description !== undefined) updates.description = input.description as string;
    if (input.tags !== undefined) updates.tags = input.tags as string[];
    if (input.visibility !== undefined) updates.visibility = input.visibility as PackageVisibility;
    // Every version of the group, a page at a time: a visibility written to the newest 1000 only left the
    // older ones readable under the old one (F-8ae9d5a119). The update leaves the version order as it is.
    for (let offset = 0; ; offset += VERSION_PAGE) {
        const page = await storage.listVersions(groupId, VERSION_PAGE, offset, { withoutContent: true });
        for (const ver of page.versions) await storage.updatePackage(ver.id, updates);
        if (page.versions.length < VERSION_PAGE) break;
    }
    const updated = await storage.getLatestPublished(groupId)
        ?? (await storage.listVersions(groupId, 1, 0)).versions[0];
    emitChange('packages');
    return { ok: true, package: updated };
}
