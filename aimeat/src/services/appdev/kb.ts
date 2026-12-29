/**
 * @file src/services/appdev/kb.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shared service layer of the learned AppDev knowledge base — the one place that
 *   knows the storage conventions of learned pitfalls (reserved knowledge package
 *   `packages/appdev-pitfalls/{category}/{slug}`, owner-scope aggregation, manifest upkeep)
 *   so the MCP tools (mcp/appdev-pitfalls.ts) and the profile-UI REST routes
 *   (routes/appdev-pitfalls.ts) can never drift. Owner scope = the owner GHII + every
 *   same-owner agent GAII, deduped by key GHII-first.
 * @structure listOwnerScopeMemory · listOwnerScopeShown · findOwnEntry · findEntryToChange · ownPitfallRecords ·
 *   sharedPitfallRecords · listLearnedPitfalls · queryLearnedPitfalls · pitfallIndex · filterPitfalls ·
 *   learnedRef · heldBackAnswer · pitfallFacets · setPitfallFlags · nodeNamesFor · deletePitfallEntry ·
 *   upsertPitfallManifest · pitfallEntryKey · PITFALL_* constants
 * @usage import { listLearnedPitfalls, setPitfallFlags } from './kb.js';
 * @version-history
 *   2026-12-30 -- nodeNamesFor reads the apps the caller may list and their own account's, so the one-app
 *     check confirms no app the catalogue does not show them.
 *   2026-12-29 -- filterPitfalls leaves out what a check enforces or a served text says
 *     (internal/pitfall-covers.ts) and names it under held_back; `enforced: true`, or an entry named by
 *     its id or key, lists it. pitfallIndex answers them as `enforced` and `covered`, as the overview
 *     does since 2026-11-21 (G0); the owner's page (queryLearnedPitfalls) lists everything by default.
 *     A learned entry carries its `way_out`, which the flags can set; a curated row its retired_by. The
 *     share flag reads this node's names for the one-app check (nodeNamesFor).
 *   2026-12-26 -- setPitfallFlags takes the caller's reader and view and answers a result: who may read
 *     an entry the caller reads as absent is the owner's to change (hiddenRecordRelabel), the answer
 *     about such an entry holds none of its words, and an entry about one app is not shared. The flags
 *     are written on the version that was read, and so is the package manifest, which lost the lines of
 *     entries reported at the same moment. A facet named like a property of every object
 *     (`constructor`) counts like any other. An own entry about one app says so (names_app), so a page
 *     offers no share the node refuses. findEntryToChange: the flags, the report and the delete change
 *     the copy the caller can read before a hidden copy under the same key (security review portion 84).
 *   2026-12-27 -- Other owners' shared entries leave out what the node withholds (consumer accounts phase 5).
 *   2026-11-21 -- reportLearnedPitfall moved to kb-report.ts (with its similarity check, fixed
 *     categories and severity cap). filterPitfalls and pitfallIndex take `areas`, the areas a draft
 *     uses; an index row says needs_recheck when it trails the node by more than two minor versions,
 *     and carries retired_by, and a curated row its enforced_by. setPitfallFlags takes retired_by and a
 *     severity, where critical needs a curator and is otherwise kept as requested_severity; setting an
 *     outdated entry active again records `reactivated`.
 *   2026-11-16 -- slugifyKb trims the edge dashes with a linear loop in place of /^-+|-+$/g, which
 *     CodeQL reads as polynomial on a user-supplied category; the slug it returns is unchanged.
 *   2026-11-08 -- Every index row carries `open`, the exact call that opens it: a real build read an
 *     own entry with the shared-entry tool, because the hint named both and the row did not say which.
 *   2026-11-04 -- A pitfall delete is announced with emitRecordChangePriorUnknown: the same streams hear
 *     it, and the read cache drops as before (codebase analysis 2026-11-03, item C4).
 *   2026-10-20 -- listOwnerScopeMemory and listOwnerScopeShown take an optional `view` (the reader's
 *     principal and whether it reads as the owner), applied with ownerScopeView before the GHII-first
 *     dedupe, so a copy the reader may not see does not hide the reader's own record. The MCP
 *     knowledge tools pass it: they listed the owner's and sibling agents' private packages to any
 *     agent (secaudit 2026-10, v56).
 *   2026-10-20 -- ownPitfallRecords and listLearnedPitfalls pass an optional `view` through to
 *     listOwnerScopeShown, so the app-development overview's learned section reads as the caller may
 *     (secaudit 2026-10, the v56 shape on services/appdev-overview.ts). pitfallIndex and
 *     queryLearnedPitfalls take the view too, and without one read as not reading as the owner: an
 *     agent without memory:read-as-owner listed its owner's and siblings' private learned entries
 *     through GET /v1/appdev/pitfalls/index, /learned and aimeat_appdev_pitfall_list.
 *   2026-10-21 -- OwnerScopeViewer.onOmitted: listOwnerScopeMemory says how many keys the visibility
 *     rule left out, so a surface can name the permission that shows them instead of answering a
 *     shorter list or "not found" with no reason (capability-loss review).
 *   v1.5.1 -- 2026-10-11 -- Deleting an entry kept to its owner tells that owner's streams only.
 *   v1.5.0 -- 2026-10-06 -- pitfallIndex(): the merged index (own, curated, shared by scope) that
 *     aimeat_appdev_pitfall_list built inline, moved here so GET /v1/appdev/pitfalls/index answers
 *     the same thing and the connector's tool can call it (secaudit 2026-10 follow-up, Part B).
 *   v1.4.0 -- 2026-09-29 -- TARGET-082 V4: every listing that returns entries to a caller takes the
 *     caller's classification reader (services/classification/reader.ts) instead of an identity and
 *     passes the records through presentMemories: listOwnerScopeShown, ownPitfallRecords,
 *     sharedPitfallRecords, listLearnedPitfalls, queryLearnedPitfalls. The MCP list tool reads its
 *     own and shared entries through the last two instead of its own copy of the shared-entry query.
 *     An entry shown with a warning label keeps `classificationWarning`. listOwnerScopeMemory and
 *     findOwnEntry stay unchecked: they serve the read-to-update of the report, flag and delete paths.
 *   v1.3.1 -- 2026-09-26 -- ownerOf() names the caller's account with localAccountOf, so a visitor
 *     from another node reads and writes its own learned pitfalls, never the local namesake's
 *     (secaudit 2026-09, A3-1).
 *   v1.3.0 -- 2026-09-13 -- filterPitfalls() takes preferModel: ordering inside a severity class,
 *     never a filter. The research overview now builds its learned section from this step instead of
 *     keeping only the entries the caller's own model had written. A learned entry carries
 *     `verified_at` / `verified_version` (verificationStamp()); setPitfallFlags() records a re-check.
 *   v1.2.0 -- 2026-09-03 -- filterPitfalls() and pitfallFacets(): the filter, sort, facet and page
 *     step the MCP list tool had inline, now shared with the REST route through
 *     queryLearnedPitfalls() (AppDev page, poster face). The page used to fetch every entry with
 *     its full body and filter in the browser; +q text search, +severity and shared filters,
 *     +status default, +the count of what other owners have shared.
 *   v1.1.0 -- 2026-08-11 -- deletePitfallEntry() is now the only delete: the MCP tool had its own
 *     copy (storage.deleteMemory + manifest cleanup) and emitted the live update, while this one,
 *     which the REST door calls, did not. Deleting an entry in the browser left it on every other
 *     screen until a reload. pitfallEntryKey() replaces the same key expression written out in
 *     three places (August 2026 audit step 8).
 *   v1.0.0 — 2026-07-19 — extracted from mcp/appdev-pitfalls.ts + extended with the UI
 *     management operations (share/status flags, full-body listing) (AppDev KB UI phase).
 */

import type { AimeatConfig } from '../../config.js';
import type { Storage, MemoryRecord } from '../../storage/interface.js';
import { isGEAI, localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { listingAudienceOf } from '../app/catalogue-page.js';
import { appDisplayName } from '../app-record/app-ref.js';
import { emitRecordChangePriorUnknown } from '../event-bus.js';
import type { ContentReader } from '../classification/reader.js';
import { presentMemories, presentMemory, classificationWarningOf } from '../classification/present-memory.js';
import { getAppdevPitfalls } from '../../data/appdev-pitfalls.js';
import { ownerScopeView, hiddenRecordRelabel, visibleToSameOwnerReader, READ_AS_OWNER_NOTE, READ_AS_OWNER_SCOPE } from '../owner-scope/scope-read.js';
import { updateMemoryRecord, UNCHANGED } from '../record-cas.js';
import { withoutWithheldRecords } from '../known/withheld.js';
import { getSoftwareVersion } from '../../utils/version.js';
import { logger } from '../../utils/logger.js';
import { needsRecheck, aboutOneApp, SHARED_NAMES_NO_APP, type PitfallWayOut, type NodeNames } from './internal/kb-quality.js';
import { heldBack, type HeldBack } from './internal/pitfall-covers.js';

/** Who reads an owner-scope listing, for ownerScopeView: the principal and whether it reads as the owner. */
export interface OwnerScopeViewer {
    principal: string;
    readsAll: boolean;
    /**
     * Told how many keys the visibility rule left out: keys some identity holds and this reader sees
     * no copy of. A surface passes it to say so, and which permission would show them (READ_AS_OWNER_NOTE).
     */
    onOmitted?: (keys: number) => void;
}

export const PITFALL_PACKAGE_ID = 'appdev-pitfalls';
export const PITFALL_PREFIX = `packages/${PITFALL_PACKAGE_ID}/`;
export const PITFALL_MANIFEST_KEY = `packages/${PITFALL_PACKAGE_ID}/manifest`;
export const PITFALL_SLUG_RE = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export interface LearnedPitfallValue {
    title: string;
    symptom: string;
    resolution: string;
    model: string;
    category: string;
    slug: string;
    applies_to: string[];
    severity: 'info' | 'warn' | 'critical';
    status: 'active' | 'outdated';
    app_ref?: string;
    reported_by: string;
    created: string;
    updated: string;
    /** When this entry was last checked against the platform, and the node version it was checked on. */
    verified_at?: string;
    verified_version?: string;
    /** A file:line, a doc URL or a reproduction that shows the claim, and the node version it was seen on. */
    evidence?: string;
    seen_version?: string;
    /** Free topic words; the category is one of PITFALL_CATEGORIES (kb-quality.ts). */
    tags?: string[];
    /** pitfall (default) or platform-defect: the platform could prevent this. */
    kind?: 'pitfall' | 'platform-defect';
    /** The severity the reporter asked for when it was more than a learned entry is stored with. */
    requested_severity?: 'critical';
    /** Set when a curator (a node operator) raised the entry to critical. */
    severity_raised_by?: string;
    /** What retired an outdated entry: a commit hash, a lint rule id or an SDK/library version. */
    retired_by?: string;
    /** Set when a report brought a retired entry back: when, on which version, and what had retired it. */
    reactivated?: { at: string; version: string; retired_by?: string };
    /** The curated id or another owner's entry this one replaces (an own entry is updated in place). */
    supersedes?: string;
    /** What will retire the entry (kb-quality.ts WAY_OUT_KINDS); `pending` while it is not known or its wish is not written. */
    way_out?: PitfallWayOut;
}

/** The stamp a report or an explicit re-check writes: now, on this node's software version. */
export function verificationStamp(version: string, at: Date = new Date()): { verified_at: string; verified_version: string } {
    return { verified_at: at.toISOString(), verified_version: version };
}

export function slugifyKb(s: string): string {
    const dashed = s.toLowerCase().replace(/[^a-z0-9]+/g, '-');
    let start = 0, end = dashed.length;
    while (start < end && dashed[start] === '-') start++;
    while (end > start && dashed[end - 1] === '-') end--;
    return dashed.slice(start, end).slice(0, 64) || 'entry';
}

/** The address of one learned entry. Category is slugified, slug is taken as given (lowercased). */
export function pitfallEntryKey(category: string, slug: string): string {
    return `${PITFALL_PREFIX}${slugifyKb(category)}/${slug.toLowerCase()}`;
}

/**
 * The account on this node behind the caller, or null. An ecosystem app names none, as it never has,
 * and an identity of another node names none either: a visitor then works in its own namespace,
 * never in the namesake's.
 */
function ownerOf(callerGaii: string, _config: AimeatConfig): string | null {
    return isGEAI(callerGaii) ? null : localAccountOf(callerGaii);
}

/**
 * Owner-scope memory aggregation (GHII + all same-owner agents), deduped by key GHII-first.
 *
 * A knowledge package may sit under the owner's GHII (imported through the web UI) or under any of
 * their agents, so "what does this account hold" is one query across the whole identity set rather
 * than a walk. mcp/knowledge.ts had its own copy of this, and of the priority ordering that decides
 * which duplicate key wins — the two agreeing is what made an agent and the browser list the same
 * packages, and there was nothing keeping them agreeing.
 */
export async function listOwnerScopeMemory(
    storage: Storage, config: AimeatConfig, callerGaii: string,
    opts: { prefix?: string; tags?: string[]; visibility?: string },
    view?: OwnerScopeViewer,
): Promise<MemoryRecord[]> {
    const owner = ownerOf(callerGaii, config);
    if (!owner) return storage.listMemory(callerGaii, opts);
    const ownerGhii = `${owner}@${config.nodeId}`;
    const agents = await storage.getAgentsByOwner(owner);
    const owners = [ownerGhii, ...agents.map(a => a.gaii)];
    const priority = new Map(owners.map((g, i) => [g, i]));
    // The visibility rule first, the dedupe after: a hidden owner copy must not shadow the reader's own.
    const listed = await storage.listMemoryForOwners(owners, opts);
    const rows = view ? ownerScopeView(listed, view.principal, view.readsAll) : listed;
    if (view?.onOmitted) {
        // A key counts as left out only when no copy of it is shown: a hidden owner copy beside the
        // reader's own is not something the reader is missing.
        const shownKeys = new Set(rows.map(r => r.key));
        view.onOmitted(new Set(listed.filter(r => !shownKeys.has(r.key)).map(r => r.key)).size);
    }
    rows.sort((x, y) => (priority.get(x.ownerGaii) ?? 0) - (priority.get(y.ownerGaii) ?? 0));
    const seen = new Set<string>();
    const out: MemoryRecord[] = [];
    for (const rec of rows) {
        if (!seen.has(rec.key)) { seen.add(rec.key); out.push(rec); }
    }
    return out;
}

/**
 * The owner-scope records this reader may see: listOwnerScopeMemory for the reader's own identity,
 * then the classification check and the credential mask (presentMemories). Every owner-scope
 * listing that hands records to a caller goes through this; listOwnerScopeMemory itself is for
 * the read-to-update paths.
 */
export async function listOwnerScopeShown(
    storage: Storage, config: AimeatConfig, reader: ContentReader,
    opts: { prefix?: string; tags?: string[]; visibility?: string },
    view?: OwnerScopeViewer,
): Promise<MemoryRecord[]> {
    return presentMemories(reader, await listOwnerScopeMemory(storage, config, reader.identity, opts, view));
}

/** The identity set (GHII + agent GAIIs) of the caller's owner — for own/other filtering. */
export async function ownIdentitySet(
    storage: Storage, config: AimeatConfig, callerGaii: string,
): Promise<Set<string>> {
    const owner = ownerOf(callerGaii, config);
    if (!owner) return new Set([callerGaii]);
    const agents = await storage.getAgentsByOwner(owner);
    return new Set([`${owner}@${config.nodeId}`, ...agents.map(a => a.gaii)]);
}

/** Find one of the caller's own KB records by exact key (across the owner identity set); with `view`, among those it may read. */
export async function findOwnEntry(
    storage: Storage, config: AimeatConfig, callerGaii: string, key: string, view?: OwnerScopeViewer,
): Promise<MemoryRecord | null> {
    const rows = await listOwnerScopeMemory(storage, config, callerGaii, { prefix: key }, view);
    return rows.find(r => r.key === key) ?? null;
}

/**
 * The record a write under this key changes: the copy the caller's own listing shows first, so a
 * hidden copy (its owner's or a sibling agent's private one) does not stand before the caller's own,
 * and the hidden copy when it is the only one. The report, the flags and the delete all ask this.
 */
export async function findEntryToChange(
    storage: Storage, config: AimeatConfig, callerGaii: string, key: string, view: OwnerScopeViewer,
): Promise<MemoryRecord | null> {
    return await findOwnEntry(storage, config, callerGaii, key, view) ?? await findOwnEntry(storage, config, callerGaii, key);
}

/** Keep the reserved package manifest's entries list in sync (add/replace/remove one ref). */
export async function upsertPitfallManifest(
    storage: Storage, config: AimeatConfig, callerGaii: string,
    entryKey: string, title: string, remove = false,
): Promise<void> {
    const holder = (await findOwnEntry(storage, config, callerGaii, PITFALL_MANIFEST_KEY))?.ownerGaii ?? callerGaii;
    type ManifestValue = { name: string; content_type: string; tags: string[]; entries: Array<{ key: string; title?: string }>; updated?: string };
    // On the version that was read: two reports at the same moment each keep their line.
    await updateMemoryRecord(storage, holder, PITFALL_MANIFEST_KEY, (rec) => {
        const value: ManifestValue = (rec?.value as ManifestValue | null) ?? {
            name: 'AppDev pitfalls (learned)',
            content_type: 'appdev-pitfalls',
            tags: ['pitfall'],
            entries: [],
        };
        const entries = Array.isArray(value.entries) ? [...value.entries] : [];
        const idx = entries.findIndex(e => e.key === entryKey);
        if (remove) {
            if (idx === -1) return UNCHANGED;
            entries.splice(idx, 1);
        } else if (idx === -1) {
            entries.push({ key: entryKey, title });
        } else {
            entries[idx] = { key: entryKey, title };
        }
        return {
            value: { ...value, entries, updated: new Date().toISOString() },
            ttlHours: null,
            ...(rec ? {} : { visibility: 'owner' as const, tags: ['knowledge-package', 'pitfall'] }),
        };
    });
}

export interface LearnedPitfallEntry extends Partial<LearnedPitfallValue> {
    key: string;
    shared: boolean;
    /** 'own' = the caller's owner scope; 'shared' = another owner's public entry. */
    source: 'own' | 'shared';
    owner?: string;
    /** Set on an own entry about one app, which share true does not make public (setPitfallFlags). */
    names_app?: true;
    /** Set when the entry was shown to an AI under a warning classification (reader.show). */
    classificationWarning?: { label: string; name: string; says: string };
}

function toEntry(rec: MemoryRecord, source: 'own' | 'shared'): LearnedPitfallEntry {
    const v = rec.value as Partial<LearnedPitfallValue> | null;
    const warning = classificationWarningOf(rec);
    return {
        key: rec.key,
        source,
        shared: rec.visibility === 'public',
        ...(source === 'shared' ? { owner: rec.ownerGaii } : {}),
        title: v?.title ?? rec.key,
        symptom: v?.symptom,
        resolution: v?.resolution,
        model: v?.model,
        category: v?.category,
        slug: v?.slug,
        applies_to: v?.applies_to ?? [],
        severity: v?.severity ?? 'warn',
        status: v?.status ?? 'active',
        app_ref: v?.app_ref,
        updated: v?.updated ?? rec.updatedAt,
        verified_at: v?.verified_at,
        verified_version: v?.verified_version,
        created: v?.created,
        ...(v?.retired_by ? { retired_by: v.retired_by } : {}),
        ...(v?.requested_severity ? { requested_severity: v.requested_severity } : {}),
        ...(v?.tags?.length ? { tags: v.tags } : {}),
        ...(v?.way_out ? { way_out: v.way_out } : {}),
        ...(source === 'own' && v && aboutOneApp(v) ? { names_app: true as const } : {}),
        ...(warning ? { classificationWarning: warning } : {}),
    };
}

/** The reader's own learned entries (any visibility, manifest left out), as this reader may see them. */
export async function ownPitfallRecords(
    storage: Storage, config: AimeatConfig, reader: ContentReader, view?: OwnerScopeViewer,
): Promise<MemoryRecord[]> {
    return (await listOwnerScopeShown(storage, config, reader, { prefix: PITFALL_PREFIX, tags: ['pitfall'] }, view))
        .filter(r => r.key !== PITFALL_MANIFEST_KEY);
}

/**
 * Other owners' public-shared learned entries, as this reader may see them. The one query for
 * them: the MCP list tool had its own copy of it.
 */
export async function sharedPitfallRecords(
    storage: Storage, config: AimeatConfig, reader: ContentReader,
): Promise<MemoryRecord[]> {
    const ownIds = await ownIdentitySet(storage, config, reader.identity);
    const { items } = await storage.listAllMemory({ prefix: PITFALL_PREFIX, visibility: 'public', limit: 500, leaveOutWithheld: true });
    return presentMemories(reader, withoutWithheldRecords(items)
        .filter(rec => rec.key !== PITFALL_MANIFEST_KEY)
        .filter(rec => !ownIds.has(rec.ownerGaii))
        .filter(rec => (rec.tags ?? []).includes('pitfall')));
}

/** Other owners' public-shared entries, as full entries (source 'shared', owner set). */
async function listSharedByOthers(
    storage: Storage, config: AimeatConfig, reader: ContentReader,
): Promise<LearnedPitfallEntry[]> {
    return (await sharedPitfallRecords(storage, config, reader)).map(rec => toEntry(rec, 'shared'));
}

/**
 * Full-body learned-pitfall listing for the UI: the caller's own entries (any visibility)
 * and, with includeShared, other owners' public entries. Curated registry entries are NOT
 * merged here — the UI reads them from GET /v1/appdev/pitfalls directly.
 */
export async function listLearnedPitfalls(
    storage: Storage, config: AimeatConfig, reader: ContentReader,
    opts: { includeShared?: boolean; view?: OwnerScopeViewer } = {},
): Promise<LearnedPitfallEntry[]> {
    const own = (await ownPitfallRecords(storage, config, reader, opts.view)).map(r => toEntry(r, 'own'));
    if (!opts.includeShared) return own;
    return [...own, ...await listSharedByOthers(storage, config, reader)];
}

/* ── One filter, sort, facet and page step for both doors ─────────────────────────────────────
 * The MCP list tool had pagination and facets and the REST route the profile page reads did not,
 * so the page fetched every entry with its full body (112 rows, about 150 kB on the production
 * node, growing with every build) and filtered in the browser. The step below is what both call
 * now; the tool still merges the curated registry in before it, which is why it takes anything
 * that carries the index fields rather than a LearnedPitfallEntry. */

export const SEVERITY_RANK: Record<string, number> = { critical: 0, warn: 1, info: 2 };
const LIST_MAX_LIMIT = 100;

/** The fields the step reads. Curated entries carry category null and an id; learned ones a key. */
export interface PitfallLike {
    id?: string;
    key?: string;
    title?: string;
    symptom?: string;
    resolution?: string;
    fix?: string;
    category?: string | null;
    slug?: string | null;
    model?: string | null;
    applies_to?: string[];
    severity?: string;
    status?: string;
    updated?: string;
    shared?: boolean;
    source?: string;
    app_ref?: string;
    verified_at?: string | null;
    verified_version?: string | null;
    /** A curated entry's publish check (data/appdev-pitfalls.ts enforcedBy). */
    enforced_by?: string;
    /** A learned entry's way out. */
    way_out?: PitfallWayOut;
    /** The call that opens the entry, on an index row. */
    open?: string;
}

/** One entry a list leaves out, named with the check or the text that says it instead. */
export type HeldBackRow = { ref: string; title: string; open?: string } & HeldBack;

export interface PitfallListQuery {
    /** Default 'active': outdated entries are kept but hidden. */
    status?: 'active' | 'outdated' | 'all';
    severity?: string;
    category?: string;
    /** A curated entry carries no model and passes any model filter. */
    model?: string;
    applies_to?: string;
    /**
     * The areas a draft uses (app, auth, data, ...): keeps an entry whose applies_to or category names
     * one of them. A research call passes the areas it will touch instead of reading every entry.
     */
    areas?: string[];
    /** Own entries only: true = shared platform-wide, false = private. */
    shared?: boolean;
    /** Case-insensitive text over title, symptom, resolution, app and model. */
    q?: string;
    /** Default 'updated' (newest first); 'severity' ranks critical first, newest first within a class. */
    sort?: 'updated' | 'severity';
    /**
     * Ordering only, never a filter: with sort 'severity', entries written by this model come first
     * inside each severity class. The research overview passes the builder's own model here, because
     * an entry is about the platform far more often than about the model that happened to hit it.
     */
    preferModel?: string;
    /**
     * true lists every entry. Without it an entry a publish check enforces, or a learned entry a
     * served skill or check covers (internal/pitfall-covers.ts), leaves the page and is named under
     * `held_back` instead; an entry named exactly by `category` (a curated id) or by `q` (its id or its
     * slug) stays.
     */
    enforced?: boolean;
    limit?: number;
    offset?: number;
}

/** The `category/slug` of a learned entry, read from its key; null for a curated one. */
export function learnedRef(e: PitfallLike): string | null {
    if (e.source === 'curated') return null;
    if (e.key?.startsWith(PITFALL_PREFIX)) return e.key.slice(PITFALL_PREFIX.length);
    return e.category && e.slug ? `${e.category}/${e.slug}` : null;
}

export interface PitfallFacets {
    severity: Record<string, number>;
    category: Record<string, number>;
    model: Record<string, number>;
    status: Record<string, number>;
    shared: Record<string, number>;
    source: Record<string, number>;
    /** Learned entries by the app they point at; '(none)' for the ones that name no app. */
    app: Record<string, number>;
}

export function pitfallFacets(entries: PitfallLike[]): PitfallFacets {
    const f: PitfallFacets = { severity: {}, category: {}, model: {}, status: {}, shared: {}, source: {}, app: {} };
    const bump = (m: Record<string, number>, k: string) => { m[k] = (Object.hasOwn(m, k) ? m[k] : 0) + 1; };
    for (const e of entries) {
        bump(f.severity, e.severity ?? 'warn');
        bump(f.category, e.category ?? '(curated)');
        if (e.model) bump(f.model, e.model);
        bump(f.status, e.status ?? 'active');
        if (e.source !== 'curated') {
            bump(f.shared, e.shared ? 'shared' : 'private');
            bump(f.app, e.app_ref || '(none)');
        }
        bump(f.source, e.source ?? 'own');
    }
    return f;
}

export function filterPitfalls<T extends PitfallLike>(entries: T[], query: PitfallListQuery): {
    pitfalls: T[]; total: number; offset: number; limit: number; facets: PitfallFacets; filtered_facets: PitfallFacets;
    held_back: HeldBackRow[];
} {
    const wantStatus = query.status ?? 'active';
    const model = query.model?.trim().toLowerCase();
    const category = query.category ? slugifyKb(query.category) : undefined;
    const area = query.applies_to?.trim().toLowerCase();
    const q = query.q?.trim().toLowerCase();
    let out = entries;
    if (wantStatus !== 'all') out = out.filter(e => (e.status ?? 'active') === wantStatus);
    if (query.severity) out = out.filter(e => (e.severity ?? 'warn') === query.severity);
    if (category) out = out.filter(e => e.category === category || e.id === query.category);
    if (model) out = out.filter(e => e.model == null || e.model === model);
    if (area) out = out.filter(e => (e.applies_to ?? []).includes(area));
    const areas = new Set((query.areas ?? []).map(a => a.trim().toLowerCase()).filter(Boolean));
    if (areas.size > 0) {
        out = out.filter(e => (e.applies_to ?? []).some(a => areas.has(String(a).toLowerCase()))
            || (e.category != null && areas.has(e.category)));
    }
    if (query.shared !== undefined) out = out.filter(e => e.source === 'curated' || !!e.shared === query.shared);
    if (q) {
        out = out.filter(e => [e.title, e.symptom, e.resolution, e.fix, e.app_ref, e.model, e.category, e.slug, e.id]
            .some(v => typeof v === 'string' && v.toLowerCase().includes(q)));
    }
    // What a check enforces or a served text says leaves the page, named under held_back, unless the
    // caller asked for everything or named the entry itself (internal/pitfall-covers.ts).
    const held_back: HeldBackRow[] = [];
    if (query.enforced !== true) {
        const named = new Set([query.category?.trim(), q].filter((v): v is string => !!v));
        const kept: T[] = [];
        for (const e of out) {
            const ref = learnedRef(e);
            const isNamed = [e.id, e.key, ref, e.slug].some(v => typeof v === 'string' && (named.has(v) || named.has(v.toLowerCase())));
            const why = isNamed ? null : heldBack({ source: e.source, enforced_by: e.enforced_by, ref, way_out: e.way_out });
            if (why) held_back.push({ ref: e.id ?? ref ?? String(e.key), title: String(e.title ?? e.id ?? e.key), ...(e.open ? { open: e.open } : {}), ...why });
            else kept.push(e);
        }
        out = kept;
    }
    const byUpdated = (a: PitfallLike, b: PitfallLike) => String(b.updated ?? '').localeCompare(String(a.updated ?? ''));
    const preferred = query.preferModel?.trim().toLowerCase();
    const byPreferred = (a: PitfallLike, b: PitfallLike) => preferred
        ? Number(b.model === preferred) - Number(a.model === preferred)
        : 0;
    out = [...out].sort(query.sort === 'severity'
        ? (a, b) => ((SEVERITY_RANK[a.severity ?? 'warn'] ?? 1) - (SEVERITY_RANK[b.severity ?? 'warn'] ?? 1))
            || byPreferred(a, b) || byUpdated(a, b)
        : byUpdated);
    const limit = Number.isFinite(query.limit) ? Math.min(Math.max(query.limit as number, 1), LIST_MAX_LIMIT) : 25;
    const offset = Number.isFinite(query.offset) && (query.offset as number) > 0 ? (query.offset as number) : 0;
    return {
        pitfalls: out.slice(offset, offset + limit),
        total: out.length,
        offset,
        limit,
        facets: pitfallFacets(entries),
        filtered_facets: pitfallFacets(out),
        held_back,
    };
}

/** How many held-back rows an answer names, each kind; the count says how many there are. */
const HELD_BACK_CAP = 100;

/**
 * The held-back rows of a list as an answer names them: `enforced` (a check names them when it fires)
 * and `covered` (a served text says them), each capped, with the note that says how to see them all.
 */
export function heldBackAnswer(rows: HeldBackRow[]): Record<string, unknown> {
    if (rows.length === 0) return {};
    const enforced = rows.filter(r => 'enforced_by' in r);
    const covered = rows.filter(r => 'covered_by' in r);
    return {
        held_back: rows.length,
        ...(enforced.length ? { enforced: enforced.slice(0, HELD_BACK_CAP) } : {}),
        ...(covered.length ? { covered: covered.slice(0, HELD_BACK_CAP) } : {}),
        held_back_note: 'Entries a check enforces (enforced, named by the publish answer when it fires) and entries a skill or a build section already says (covered, read there) are left out of pitfalls. '
            + 'Each still opens by its key; pass enforced: true to list them all.',
    };
}

/**
 * The learned list the profile page reads: one page of full entries with the counts around it.
 * `facets` count the whole scope (own, plus other owners' shared with includeShared) so filter
 * chips keep their numbers while a filter is on; `filtered_facets` count what the filter left;
 * `community` is how many entries other owners have shared, whether or not they are included, so
 * the page can say the number is zero instead of offering a toggle that shows nothing.
 */
export async function queryLearnedPitfalls(
    storage: Storage, config: AimeatConfig, reader: ContentReader,
    query: PitfallListQuery & { includeShared?: boolean },
    /** Who reads, for ownerScopeView. No view reads as not reading as the owner: shows less, never more. */
    view: OwnerScopeViewer = { principal: reader.identity, readsAll: false },
) {
    const own = await listLearnedPitfalls(storage, config, reader, { view });
    const shared = await listSharedByOthers(storage, config, reader);
    const scope = query.includeShared ? [...own, ...shared] : own;
    // The owner's page manages every entry it holds, so it lists the covered ones too unless asked not to.
    return { ...filterPitfalls(scope, { ...query, enforced: query.enforced ?? true }), community: shared.length };
}

/** One row of the merged index: no bodies, enough to choose which entry to open. */
function asIndexEntry(source: 'learned' | 'learned-shared', rec: MemoryRecord): PitfallLike & Record<string, unknown> {
    const v = rec.value as Partial<LearnedPitfallValue> | null;
    const warning = classificationWarningOf(rec);
    return {
        source,
        key: rec.key,
        title: v?.title ?? rec.key,
        category: v?.category ?? null,
        slug: v?.slug ?? null,
        model: v?.model ?? null,
        applies_to: v?.applies_to ?? [],
        severity: v?.severity ?? 'warn',
        status: v?.status ?? 'active',
        updated: v?.updated ?? rec.updatedAt,
        verified_at: v?.verified_at ?? null,
        verified_version: v?.verified_version ?? null,
        // Too far behind the node's version to trust without a look (kb-quality.ts STALE_MINOR_WINDOW).
        ...(needsRecheck({ verified_version: v?.verified_version, created: v?.created ?? rec.createdAt }, getSoftwareVersion()) ? { needs_recheck: true } : {}),
        ...(v?.retired_by ? { retired_by: v.retired_by } : {}),
        ...(v?.way_out ? { way_out: v.way_out } : {}),
        shared: rec.visibility === 'public',
        // Another owner's entry is read by naming its holder (aimeat_memory_read_public {gaii, key}).
        ...(source === 'learned-shared' ? { owner: rec.ownerGaii } : {}),
        // The exact call that opens this row. A real build on aimeat.io (2026-11-08) read an own
        // entry with the shared-entry tool and got "not found": the hint named both and the row
        // did not say which applied.
        open: source === 'learned-shared'
            ? `aimeat_memory_read_public ${JSON.stringify({ gaii: rec.ownerGaii, key: rec.key })}`
            : `aimeat_memory_read ${JSON.stringify({ key: rec.key, owner_scope: true })}`,
        ...(warning ? { classificationWarning: warning } : {}),
    };
}

export interface PitfallIndexQuery {
    /** own = the caller's owner scope; platform = the curated registry and other owners' shared entries; all = both. */
    scope?: 'own' | 'platform' | 'all';
    status?: 'active' | 'outdated' | 'all';
    category?: string;
    model?: string;
    applies_to?: string;
    /** The areas the draft uses; see PitfallListQuery.areas. */
    areas?: string[];
    /** true lists the entries a check enforces or a served text covers too; see PitfallListQuery.enforced. */
    enforced?: boolean;
    limit?: number;
    offset?: number;
}

/**
 * The merged index an agent reads before it builds: its own learned entries, the curated registry
 * (data/appdev-pitfalls.ts) and other owners' shared entries, chosen by scope, then filtered,
 * ranked by severity and paged by filterPitfalls(). aimeat_appdev_pitfall_list on the node's MCP
 * and GET /v1/appdev/pitfalls/index both answer with this; the connector's tool calls the route.
 */
export async function pitfallIndex(
    storage: Storage, config: AimeatConfig, reader: ContentReader, query: PitfallIndexQuery,
    /** Who reads, for ownerScopeView. No view reads as not reading as the owner: shows less, never more. */
    view: OwnerScopeViewer = { principal: reader.identity, readsAll: false },
): Promise<Record<string, unknown>> {
    const scope = query.scope ?? 'all';
    const wantStatus = query.status ?? 'active';
    const entries: PitfallLike[] = [];
    if (scope === 'own' || scope === 'all') {
        for (const rec of await ownPitfallRecords(storage, config, reader, view)) entries.push(asIndexEntry('learned', rec));
    }
    if (scope === 'platform' || scope === 'all') {
        for (const p of getAppdevPitfalls({ includeOutdated: wantStatus !== 'active' })) {
            entries.push({
                source: 'curated', id: p.id, title: p.title, category: null, slug: p.id,
                model: null, applies_to: p.appliesTo as string[], severity: p.severity,
                status: p.status ?? 'active', updated: p.updatedAt, shared: true,
                verified_at: p.verifiedAt ?? null, verified_version: p.verifiedVersion ?? null,
                ...(p.enforcedBy ? { enforced_by: p.enforcedBy } : {}),
                ...(p.retiredBy ? { retired_by: p.retiredBy } : {}),
                detail_url: `/v1/appdev/pitfalls/${p.id}`,
                open: `GET ${config.baseUrl.replace(/\/+$/, '')}/v1/appdev/pitfalls/${p.id}`,
            } as PitfallLike);
        }
        for (const rec of await sharedPitfallRecords(storage, config, reader)) entries.push(asIndexEntry('learned-shared', rec));
    }
    // Facets count what the filter left, as the MCP tool always did.
    const page = filterPitfalls(entries, {
        status: wantStatus, category: query.category, model: query.model?.trim().toLowerCase(),
        applies_to: query.applies_to, areas: query.areas, sort: 'severity', limit: query.limit, offset: query.offset,
        enforced: query.enforced,
    });
    return {
        pitfalls: page.pitfalls,
        total: page.total,
        offset: page.offset,
        limit: page.limit,
        facets: page.filtered_facets,
        // G0 (2026-12-29): what a check enforces or a served text says is named apart, as the overview does.
        ...heldBackAnswer(page.held_back),
        hint: 'Each row\'s `open` is the exact call that opens it in full.',
    };
}

/** The flags set on one entry. */
export interface PitfallFlags {
    share?: boolean;
    status?: 'active' | 'outdated';
    verified?: { version: string };
    /** With status outdated: what retired it (a commit hash, a lint rule id, an SDK/library version). */
    retired_by?: string;
    /** A new severity; `curator` is the operator principal, the only one that may set critical. */
    severity?: { value: 'info' | 'warn' | 'critical'; curator: string | null };
    /** A new way out, read by kb-quality.ts readWayOut: the review round puts a wish id on a pending entry this way. */
    way_out?: PitfallWayOut;
}

/** `entry` as the caller may see it; `scopeNeeded` is the permission a refusal asks for. */
export type PitfallFlagsResult =
    | { ok: true; entry: LearnedPitfallEntry & { note?: string } }
    | { ok: false; status: 400 | 403 | 404; code: string; message: string; scopeNeeded?: typeof READ_AS_OWNER_SCOPE };

/** The entry's words with the flags applied. A re-check changes no words, so it leaves `updated` alone. */
function withFlags(stored: LearnedPitfallValue, flags: PitfallFlags, now: string): LearnedPitfallValue {
    const value = { ...stored };
    if (flags.status) {
        if (flags.status === 'active' && value.status === 'outdated') {
            value.reactivated = { at: now, version: getSoftwareVersion(), ...(value.retired_by ? { retired_by: value.retired_by } : {}) };
            delete value.retired_by;
        }
        value.status = flags.status;
        value.updated = now;
    }
    if (flags.retired_by && value.status === 'outdated') value.retired_by = flags.retired_by;
    if (flags.severity) {
        // A learned entry is stored at most `warn`; critical waits as requested_severity until a curator
        // raises it (services/appdev/internal/kb-quality.ts, the overview's 25 places went to one app's bugs).
        if (flags.severity.value === 'critical' && !flags.severity.curator) {
            value.requested_severity = 'critical';
        } else {
            value.severity = flags.severity.value;
            delete value.requested_severity;
            if (flags.severity.value === 'critical') value.severity_raised_by = flags.severity.curator!;
            else delete value.severity_raised_by;
        }
    }
    if (flags.verified) Object.assign(value, verificationStamp(flags.verified.version));
    if (flags.way_out) value.way_out = flags.way_out;
    return value;
}

/** How many apps nodeNamesFor reads: every app of a node the size of the largest one today, with room. */
const NODE_NAMES_APP_LIMIT = 5000;

/**
 * This node's id and the names of the apps `reader` may list, for aboutOneApp's plain-word check
 * (internal/kb-quality.ts namesThisNode): the apps the catalogue lists to them (app/catalogue-page.ts,
 * the owner-only ones too for an operator) and every app of their own account. A text that names
 * another app is stored as any other, because a refusal would tell a guesser that the app is there. The
 * account address is judged by its shape alone. Read when an entry would become public: a report with
 * share true, or the share flag. A failure to list reads as no apps, so the check falls back to file names.
 */
export async function nodeNamesFor(storage: Storage, config: AimeatConfig, reader: ContentReader, operator = false): Promise<NodeNames> {
    try {
        const ownerGhii = ownerGhiiOf(reader.identity);
        const audience = await listingAudienceOf(storage, reader.auth, ownerGhii);
        const [listed, own] = await Promise.all([
            storage.listApps({
                viewerGhii: ownerGhii, includeCommunity: audience.signedIn, limit: NODE_NAMES_APP_LIMIT,
                ...(operator ? { includeOwnerOnly: true } : { audience }),
            }),
            storage.listApps({ ownerGaii: ownerGhii, viewerGhii: ownerGhii, limit: NODE_NAMES_APP_LIMIT }),
        ]);
        const apps = [...listed.apps, ...own.apps];
        return {
            nodeId: config.nodeId,
            appFiles: apps.map(a => appDisplayName(a.filename).toLowerCase()),
            appNames: apps.map(a => a.manifest?.name).filter((n): n is string => typeof n === 'string' && n.trim() !== ''),
        };
    } catch (err) {
        logger.warn('[appdev] the app names for the one-app check could not be read; file names are checked alone', { error: String(err) });
        return { nodeId: config.nodeId, appFiles: [], appNames: [] };
    }
}

/**
 * Toggle the share (visibility) and/or status flags on one of the caller's own entries, and/or
 * record that it was checked again (`verified`: the node's own version and now).
 *
 * An entry the caller reads as absent (its owner's or a sibling agent's private one) takes every flag
 * but the one that says who may read it, by the rule every write of a same-owner record asks
 * (hiddenRecordRelabel), and the answer then holds none of its words. An entry about one app is not
 * shared, as its report is not. Both are decided on the record the write replaces.
 */
export async function setPitfallFlags(
    storage: Storage, config: AimeatConfig, reader: ContentReader, view: OwnerScopeViewer,
    category: string, slug: string, flags: PitfallFlags,
    /** The caller is a node operator, whose app list holds the owner-only apps too (nodeNamesFor). */
    operator = false,
): Promise<PitfallFlagsResult> {
    const key = pitfallEntryKey(category, slug);
    const absent = { ok: false, status: 404, code: 'NOT_FOUND', message: 'No such learned pitfall in your scope' } as const;
    const found = await findEntryToChange(storage, config, reader.identity, key, view);
    if (!found) return absent;
    // Sharing reads this node's own names too: an account address or an app named in plain words.
    const names = flags.share === true ? await nodeNamesFor(storage, config, reader, operator) : undefined;
    const refused: { by?: PitfallFlagsResult } = {};
    const written = await updateMemoryRecord(storage, found.ownerGaii, key, (rec) => {
        delete refused.by;
        if (!rec) return UNCHANGED;
        const stored = rec.value as LearnedPitfallValue;
        const visibility = flags.share === undefined ? rec.visibility : flags.share ? 'public' : 'owner';
        const hidden = hiddenRecordRelabel(rec, view.principal, view.readsAll, visibility);
        if (hidden) refused.by = { ok: false, status: 403, code: 'SCOPE_DENIED', message: hidden, scopeNeeded: READ_AS_OWNER_SCOPE };
        else if (visibility === 'public' && rec.visibility !== 'public' && aboutOneApp(stored, names)) {
            refused.by = { ok: false, status: 400, code: 'INVALID_INPUT', message: SHARED_NAMES_NO_APP };
        }
        return refused.by ? UNCHANGED : { value: withFlags(stored, flags, new Date().toISOString()), visibility };
    });
    if (refused.by) return refused.by;
    if (!written) return absent;
    const readable = view.readsAll || visibleToSameOwnerReader(written, view.principal);
    const shown = readable ? await presentMemory(reader, written) : null;
    if (shown) return { ok: true, entry: toEntry(shown, 'own') };
    const v = written.value as LearnedPitfallValue;
    return {
        ok: true,
        entry: {
            key, source: 'own', shared: written.visibility === 'public', category: v.category, slug: v.slug, status: v.status, severity: v.severity,
            ...(readable ? {} : { note: READ_AS_OWNER_NOTE }),
        },
    };
}

// The report (reportLearnedPitfall) lives in kb-report.ts since 2026-11-21: with the similarity
// check, the fixed categories and the severity cap it would have taken this file past 800 lines.

/** Delete one of the caller's own entries (record + manifest ref). */
export async function deletePitfallEntry(
    storage: Storage, config: AimeatConfig, callerGaii: string,
    category: string, slug: string,
    /** Who reads the owner scope. Without it the caller reads as not reading as the owner. */
    view: OwnerScopeViewer = { principal: callerGaii, readsAll: false },
): Promise<boolean> {
    const key = pitfallEntryKey(category, slug);
    const existing = await findEntryToChange(storage, config, callerGaii, key, view);
    if (!existing) return false;
    await storage.deleteMemory(existing.ownerGaii, key);
    await upsertPitfallManifest(storage, config, callerGaii, key, '', true);
    // The record and the manifest both changed, so every screen holding the list is out of date.
    // The MCP tool used to emit this and the REST door did not, which is how a browser delete left
    // the entry visible until a reload. An entry kept to its owner is told to that owner's streams;
    // a shared one is told to everybody who may be reading the list.
    // The manifest changed too, at its own level, so the read cache drops as for any change
    // (event-bus.ts emitRecordChangePriorUnknown); the streams hear it as before.
    emitRecordChangePriorUnknown('memory', existing.ownerGaii, existing.visibility);
    return true;
}
