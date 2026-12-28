/**
 * @file app.repository.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Storage contract for the App Catalog — versioned single-file HTML
 *   apps. Each publish inserts a new row with an incremented versionNumber; old
 *   versions are retained and queryable via listAppVersions. Implemented by the
 *   SQLite and MongoDB providers.
 * @structure AppRepository interface — createApp, getApp, getAppByOwnerName,
 *   listApps, listAppVersions, getLatestVersionNumber, deleteApp,
 *   updateAppAccessCode, setAppListing/setAppForkable, download counters,
 *   fork-lineage events (recordAppFork/countAppForks/listAppForks),
 *   normalizeAppOwnerNames.
 * @usage Implemented by SqliteStorage / MongoStorage; consumed by routes/apps.ts
 *   and mcp/apps.ts.
 * @version-history
 *   2026-12-28 — findClosedApps answers `keptFor` (security review portion 85, C-4).
 *   2026-12-26 — findGatedApps: the apps that open for some people only, by their `access` or a code.
 *   2026-12-26 — findOperatorHiddenApps is findClosedApps: it names the apps only their owner opens
 *     (`access` 'owner') as well, with the reason.
 *   2026-12-25 — listAppDrafts: an owner's drafts without the pages, for the data export (security review portion 60).
 *   2026-12-25 — deleteAppDraft keeps the stable id while a version or a draft holds it; createApp and the
 *     draft slot's writers take the app's write lock (security review portion 60, F-3153c657f7).
 *   2026-12-24 — listAppPublishes: when each app of one owner was published since a time, in one read,
 *     for the statistics of all the owner's apps.
 *   2026-12-17 — getAppForWrite: the live row read under the app's write lock, which every writer of
 *     the app's rows takes too (F-34f87f51fd).
 *   2026-12-17 — deleteAppDraft takes `ifUpdatedAt` (secaudit 2026-12, portion 24, F-7d50e9f90f).
 *   2026-12-16 — saveAppDraft takes `ifUpdatedAt` and answers whether it wrote (security review
 *     portion 23, F-78e98cad49).
 *   2026-12-16 — listAppForks takes an optional `limit`, so a request reads a bounded page of an
 *     app's fork events (security review portion 22, F-858d178ddc).
 *   2026-11-22 — updateAppMeta takes `tourInviteOff`, the owner's switch for the tour's invitation.
 *   2026-11-20 — appFilenamesAmong(): which candidate filenames an owner has, apps and drafts, without
 *     the payload, for the app reference resolver (wish-sovelluksen-nimi-ilman-html-p-tett-kaikkialla).
 *   v1.0.0 — pre-2026-06 — Initial app repository contract
 *   v1.1.0 — 2026-06-05 — Add normalizeAppOwnerNames() for legacy GHII ownerName
 *     cleanup so agent-published apps surface under the owner's "Published Apps".
 *   v1.2.0 — 2026-06-09 — Add mergeForkedAppBuckets() to consolidate ownerGaii
 *     buckets forked across an owner's identity forms (dashboard bare name vs
 *     MCP/PAT full GHII) into one canonical record with a unified version line.
 *   v1.3.0 — 2026-06-20 — Add setAppParked() for the parked-app state (hide from
 *     public listings while keeping the app usable by its owner).
 *   v1.4.0 — 2026-06-24 — Add setAppOperatorHidden() + AppListOptions.adminView for
 *     operator moderation (remove an app from every public surface; owner sees a
 *     badge but cannot lift it).
 *   v1.5.0 — 2026-06-26 — Add updateAppMeta() so an owner can rename an app (and
 *     edit its description) in place — without re-publishing or changing the URL.
 *   v1.6.0 — 2026-07-16 — Add getAppDownloadsForApps / countAppForksForApps batch
 *     primitives (collapse the per-app metric fan-out in the catalogue listing).
 *   v1.7.0 — 2026-07-16 — Add listAppDraftFilenames() so the catalogue listing can
 *     badge an owner's apps that have a pending staging draft in one query.
 *   v1.9.0 — 2026-08-29 — updateAppMeta takes `marks` (merged), `authorship` (whole-value, null
 *     withdraws) and `authorshipLog` — the owner's chrome switches and the named reviewer.
 *   v1.8.0 — 2026-08-19 — listApps returns AppSummaryRecord (no payload) and listAppsWithContent is the
 *     separate door for the operator copy-scan, the one caller that compares bytes.
 *   v1.9.0 — 2026-08-25 — Add listAppVersionSizes(): the version line without its payload, so the
 *     publish response can tell an author how fast their app is growing and how near the ceiling
 *     it is. Reading it through listAppVersions would cost a gigabyte on a long-lived app.
 *   v1.9.1 — 2026-09-26 — normalizeAppOwnerNames(nodeId) strips only this node's own suffix, so a
 *     visitor's app keeps its owner's home name (secaudit 2026-09, A6-4).
 *   v1.10.0 — 2026-10-02 — updateAppMeta takes `designSpec` (whole-value, null takes it off): the
 *     design spec's stamp follows every write of the spec (services/app-design-spec.ts).
 *   v1.11.0 — 2026-10-12 — setAppParked becomes setAppListing(listing): one write sets the `parked`
 *     and `community` pair, so an app is listed, listed to signed-in members only, or unlisted.
 *   v1.12.0 — 2026-10-17 — setAppAccess(access): who may open the app, on every version row
 *     (null anyone, 'signed-in', 'organism:<id>'). Migration 0104.
 *   2026-10-31 — updateAppMeta takes `screenshotPublic` (true sets it, false or null takes it off):
 *     the owner shows the screenshot of an access-limited app to everyone (secaudit2026oct31w2 round 10, W2-12).
 *   2026-11-06 — updateAppMeta takes `about`, the owner's text about the app (TARGET-093).
 *   2026-11-04 — Add listAppVersionSummaries(): the version list without the content (codebase
 *     analysis 2026-11-03, item A1).
 *   2026-11-04 — Add findOperatorHiddenApps(): which of the named apps the operator hid, for the public
 *     app-tool scan (codebase analysis 2026-11-03, item C7).
 */
import type { AppRecord, AppSummaryRecord, AppVersionSize, AppVersionSummary, AppPublish, AppDraftRecord, AppListOptions, AppForkRecord, AppListing } from '../interface.js';
import type { ClosedApp, GatedApp } from '../types/app-gates.js';

export interface AppRepository {
    createApp(record: AppRecord): Promise<AppRecord>;
    /**
     * Draft slot (staging). At most ONE draft per (ownerGaii, filename); saveAppDraft
     * upserts (overwrites) it. The live app's published versions are untouched while a
     * draft exists. getAppDraft returns it or null; deleteAppDraft removes it (returns
     * true if a row was deleted). A draft is owner-only — never listed, never public.
     * Publishing (routes/apps.ts POST .../publish-draft) promotes it to a new version
     * via createApp and then deletes the draft.
     *
     * `ifUpdatedAt` makes the save conditional on the draft read before it: a string writes only
     * while the stored draft's `updatedAt` is that time, null writes only while there is no draft.
     * Answers whether it wrote; without `ifUpdatedAt` it always writes and answers true. A writer that
     * read, changed and saved (an append, a replacement) loses no other writer's change this way.
     */
    saveAppDraft(record: AppDraftRecord, opts?: { ifUpdatedAt?: string | null }): Promise<boolean>;
    getAppDraft(ownerGaii: string, filename: string): Promise<AppDraftRecord | null>;
    /**
     * `ifUpdatedAt`: delete only while the stored draft's `updatedAt` is that time (a promotion of the draft it read).
     * The app's stable id goes too, but only when neither a version nor a draft is left under the name.
     */
    deleteAppDraft(ownerGaii: string, filename: string, opts?: { ifUpdatedAt?: string }): Promise<boolean>;
    /**
     * Batch: filenames of EVERY app owned by `ownerGaii` that currently has a draft
     * (staging) slot. Lets the catalogue listing badge an owner's apps with a pending
     * staging version in one query instead of a getAppDraft per app. Owner-only data —
     * callers must pass the viewer's own GHII.
     */
    listAppDraftFilenames(ownerGaii: string): Promise<string[]>;
    /** Every draft of `ownerGaii` without the page itself, by file name: what the account's data export lists. */
    listAppDrafts(ownerGaii: string): Promise<Array<Omit<AppDraftRecord, 'data'>>>;
    /**
     * Which of `candidates` name an app of this owner, published or held only as a draft, in one
     * read and without the payload. The owner is the bucket key (`ownerGaii`) or the account name
     * the URL carries (`ownerName`). services/app-record/app-ref.ts asks it to turn `lifecycle-central` into
     * the stored `lifecycle-central.html`; reading getApp for that would load the app's bytes twice.
     */
    appFilenamesAmong(owner: { ownerGaii: string } | { ownerName: string }, candidates: string[]): Promise<string[]>;
    getApp(ownerGaii: string, filename: string, version?: number): Promise<AppRecord | null>;
    /**
     * The latest version row of an app, read by a write that stores a new version on top of it. Call
     * it inside storage.transaction(). On PostgreSQL it first takes the app's write lock, held until
     * the transaction ends; every writer of the app's rows (createApp, saveAppDraft, deleteAppDraft, deleteApp, updateAppAccessCode,
     * updateAppMeta, setAppListing, setAppAccess, setAppForkable, setAppOperatorHidden,
     * setAppOperatorSeoBlocked, moveAppOwnership) takes the same lock, so none of them commits between
     * this read and the new version row and then misses that row (F-34f87f51fd). SQLite runs one
     * write transaction at a time and makes a write from outside it wait, so there it is getApp.
     */
    getAppForWrite(ownerGaii: string, filename: string): Promise<AppRecord | null>;
    getAppByOwnerName(ownerName: string, filename: string, version?: number): Promise<AppRecord | null>;
    /**
     * Catalogue listing: the latest version of each app, WITHOUT its bytes. A listing renders
     * names, descriptions and badges, so `data` is not selected at all — reading it turned the
     * production catalogue into a fixed 3.5 s query. Need an app's content? getApp().
     */
    listApps(opts?: AppListOptions): Promise<{ apps: AppSummaryRecord[]; total: number }>;
    /**
     * The same listing WITH each app's bytes — for content analysis (the operator copy-detection
     * scan), never for a catalogue. Reading the payload of every listed app is exactly the cost
     * listApps was changed to stop paying, so a caller has to ask for it by name.
     */
    listAppsWithContent(opts?: AppListOptions): Promise<{ apps: AppRecord[]; total: number }>;
    listAppVersions(ownerGaii: string, filename: string): Promise<AppRecord[]>;
    /**
     * The version line WEIGHED, newest first: version number, size, created-at, no payload.
     *
     * Separate from listAppVersions for the reason listApps is separate from listAppsWithContent.
     * The publish path asks this on every publish to say how fast the app is growing, and the app
     * that made the question worth asking has 369 versions of about 3 MB each — reading their
     * bytes to compare three numbers is a gigabyte of I/O per publish.
     */
    listAppVersionSizes(ownerGaii: string, filename: string): Promise<AppVersionSize[]>;
    /**
     * The version line as the version list shows it, newest first: the size line plus the
     * manifest's version string and the provenance id, no payload. GET .../versions answers
     * anybody, so it must not read every version's bytes; listAppVersions stays for the backup
     * export, which needs them.
     */
    listAppVersionSummaries(ownerGaii: string, filename: string): Promise<AppVersionSummary[]>;
    /**
     * Every kept version of every app of one owner published at or after `sinceIso`, newest first, at
     * most `limit` rows: filename, version number and time, no payload. One read for the whole
     * account, where a read of each app's version line is one query per app.
     */
    listAppPublishes(ownerName: string, sinceIso: string, limit: number): Promise<AppPublish[]>;
    /**
     * Which of `apps` are closed to everyone but their owner and an operator, and why: those whose
     * newest version row (getAppByOwnerName) is hidden by an operator ('hidden') or has `access`
     * 'owner' ('owner'), in one read and without the payload. `keptFor` names the organism whose active
     * members keep an app that only its owner's closed account hides. The public app-tool scan asks it once
     * per scan, for the apps whose manifests it read, instead of reading each manifest's app record
     * whole.
     */
    findClosedApps(apps: Array<{ ownerName: string; filename: string }>): Promise<ClosedApp[]>;
    /**
     * Which of `apps` do not open for everybody: those whose newest version row has an `access` setting
     * or an access code, with the two facts and without the payload or the code. An app hidden by an
     * operator is findClosedApps's answer.
     */
    findGatedApps(apps: Array<{ ownerName: string; filename: string }>): Promise<GatedApp[]>;
    getLatestVersionNumber(ownerGaii: string, filename: string): Promise<number>;
    deleteApp(ownerGaii: string, filename: string, version?: number): Promise<boolean>;
    updateAppAccessCode(ownerGaii: string, filename: string, accessCode?: string): Promise<boolean>;
    /**
     * Edit an app's display metadata (name and/or description) in place on its
     * LATEST version row — the version the catalogue/gallery surfaces. This lets
     * an owner rename an app without re-publishing, so the stable `owner/filename`
     * URL never changes (the name is display-only; the filename is the identity).
     * Only the fields present in `meta` are touched; omitted fields are left as-is.
     * Older version rows keep the name they were published under (historical).
     * `cortex` replaces the manifest's Agent-Bundled-Apps section (validated crew-defs
     * only — the route gates it); explicit null removes the section entirely.
     * Returns true if the latest row was updated.
     */
    updateAppMeta(
        ownerGaii: string,
        filename: string,
        meta: {
            name?: string;
            description?: string;
            descriptions?: Record<string, string>;
            protection?: import('../interface.js').AppProtection;
            cortex?: import('../interface.js').AppManifestCortex | null;
            /**
             * The data map's SUMMARY. Written here by the one-off backfill, which gives an app that
             * was published before the map existed something the listings can show without waiting
             * for its author to republish it. The publish path owns this field in every other case;
             * this is the second writer and it exists only because the first one cannot reach 169
             * apps that are already live.
             */
            dataMap?: import('../interface.js').AppManifest['dataMap'];
            /**
             * The OWNER's search-visibility decision and the wording that goes with it. Merged
             * field by field over whatever is there, so a route can flip `index` without having
             * to resend the title the owner wrote last month. The operator's half of the decision
             * is NOT here: `operatorSeoBlocked` is a column, set through
             * setAppOperatorSeoBlocked, precisely so the owner cannot reach it from this door.
             */
            seo?: Partial<import('../interface.js').AppSeo>;
            /**
             * The owner's badge and install-chip switches. Merged like `seo`, so flipping one
             * leaves the other where it was.
             */
            marks?: Partial<import('../types/apps.js').AppMarks>;
            /**
             * The named reviewer, or null to withdraw the declaration. Whole-value, never merged:
             * a declaration is one act by one person at one time. The log entry that goes with it
             * is appended by the service (app-marks.ts) through `authorshipLog`.
             */
            authorship?: import('../types/apps.js').AppAuthorship | null;
            authorshipLog?: import('../types/apps.js').AppAuthorshipLogEntry[];
            /**
             * The app's legal pages, by kind. Merged per kind: a kind set to a document replaces
             * that kind, null removes it, an absent kind is untouched.
             */
            legal?: Partial<Record<import('../types/apps.js').AppLegalKind, import('../types/apps.js').AppLegalDoc | null>>;
            /**
             * The design spec's stamp (services/app/design-spec.ts). Whole-value: every write of
             * the spec sends the new stamp, and null takes it off when the spec is removed.
             */
            designSpec?: import('../types/apps.js').AppManifest['designSpec'] | null;
            /**
             * The owner's "show the screenshot to everyone" for an app that opens for fewer people.
             * true sets it; false or null takes it off (the screenshot follows who may open the app).
             */
            screenshotPublic?: boolean | null;
            /**
             * The owner switched the tour's invitation off. true sets it; false or null takes it off
             * (the invitation shows again when the app has a tour).
             */
            tourInviteOff?: boolean | null;
            /** The owner's text about the app: replaced whole, null takes it off (TARGET-093). */
            about?: import('../interface.js').AppAbout | null;
        },
    ): Promise<boolean>;
    /**
     * Set where an app is listed, on EVERY version row of (ownerGaii, filename), by writing the
     * `parked` and `community` pair together: listed = (false, false), community = (true, true),
     * unlisted = (true, false). A parked app drops out of the public catalogue, gallery and search
     * but remains fully usable by the owner; a community one is also listed to signed-in members.
     * Returns true if any row was updated.
     */
    setAppListing(ownerGaii: string, filename: string, listing: AppListing): Promise<boolean>;
    /**
     * Set who may OPEN the app, on EVERY version row of (ownerGaii, filename). `null` means anyone;
     * otherwise 'signed-in' (any account of this node), 'organism:<organismId>' (the members of
     * one organism) or 'owner' (the app's owner only). Separate from the listing, which says where the app is shown. The string is
     * stored as given; the caller validates it. Mirrors setAppListing. Returns true if any row was
     * updated.
     */
    setAppAccess(ownerGaii: string, filename: string, access: string | null): Promise<boolean>;
    /**
     * Set the fork-permission flag on EVERY version row of (ownerGaii, filename).
     * When true, outsiders (users other than the owner and the owner's own agents)
     * may fork the app; when false (default), only the owner/their agents/operators
     * may. Mirrors setAppListing. Returns true if any row was updated.
     */
    setAppForkable(ownerGaii: string, filename: string, forkable: boolean): Promise<boolean>;
    /**
     * Operator moderation: hide or un-hide an app from EVERY public surface
     * (catalogue/gallery/search/discovery + public download). Sets the
     * `operatorHidden` flag (and audit fields) on EVERY version row of
     * (ownerGaii, filename). Unlike setAppListing, only an operator may call this
     * — the owner cannot lift it; they only see a "moderated by operator: hidden"
     * badge on their own copy. Pass meta on hide; cleared on un-hide. Returns
     * true if any row was updated.
     */
    setAppOperatorHidden(
        ownerGaii: string,
        filename: string,
        hidden: boolean,
        meta?: { by?: string; at?: string; reason?: string },
    ): Promise<boolean>;
    /**
     * Operator moderation of SEARCH VISIBILITY, and deliberately narrower than
     * setAppOperatorHidden: a blocked app stays published, listed, usable and
     * shareable by link, and only stops being findable through a search engine.
     * That is the proportionate answer to somebody farming keywords on the
     * operator's domain from an app origin; taking the app away from its users
     * is not. Sets `operatorSeoBlocked` and its audit fields on EVERY version row
     * of (ownerGaii, filename). Only an operator may call it — the owner's own
     * `manifest.seo.index` cannot override it, and republishing does not clear it.
     * Pass meta on block; cleared on unblock. Returns true if any row was updated.
     */
    setAppOperatorSeoBlocked(
        ownerGaii: string,
        filename: string,
        blocked: boolean,
        meta?: { by?: string; at?: string; reason?: string },
    ): Promise<boolean>;
    getAppDownloads(ownerGaii: string, filename: string): Promise<number>;
    incrementAppDownloads(ownerGaii: string, filename: string): Promise<void>;
    /**
     * Batch of getAppDownloads: download counts for MANY (ownerGaii, filename) apps in one query.
     * Returns a map keyed `${ownerGaii} ${filename}` — every input ref present (0 if none).
     * Collapses the per-app download+fork+screenshot fan-out in the catalogue listing.
     */
    getAppDownloadsForApps(refs: Array<{ ownerGaii: string; filename: string }>): Promise<Record<string, number>>;
    /**
     * Fork lineage (append-only). recordAppFork writes one immutable event when an
     * app is forked; countAppForks returns how many times (ownerGaii, filename) has
     * been forked (direct children); listAppForks returns the fork events where the
     * given app is the SOURCE (its direct descendants), newest first. These back the
     * fork-count column, the "who forked this" list, and the lineage graph.
     */
    recordAppFork(record: AppForkRecord): Promise<void>;
    countAppForks(sourceOwnerGaii: string, sourceFilename: string): Promise<number>;
    /**
     * Batch of countAppForks: fork counts for MANY apps in one grouped query.
     * Keyed `${sourceOwnerGaii} ${sourceFilename}` — every input ref present (0 if none).
     */
    countAppForksForApps(refs: Array<{ ownerGaii: string; filename: string }>): Promise<Record<string, number>>;
    /** `limit`: at most this many events, newest first; without it, every event (a caller that answers a request passes one). */
    listAppForks(sourceOwnerGaii: string, sourceFilename: string, limit?: number): Promise<AppForkRecord[]>;
    /**
     * Data hygiene: legacy publish paths stored `ownerName` as the full GHII
     * (`owner@node`) instead of the bare owner name. The catalog "my apps"
     * filter and the by-owner-name delete sweep both key on the bare name, so
     * those rows got stranded as un-manageable "community" apps. Rewrite any
     * `ownerName` that ends in THIS node's `@nodeId` to the name before it. A
     * name of another node (a visitor's own home GHII) is left whole, so it
     * never becomes the local account that shares its local part.
     * Idempotent — once normalized, no row matches. Returns the number of rows updated.
     */
    normalizeAppOwnerNames(nodeId: string): Promise<number>;
    /**
     * Data hygiene: legacy publish paths keyed an app's storage bucket
     * (`ownerGaii`) off the caller's raw `owner` claim, which varies by identity
     * form — the dashboard sends the bare owner name, MCP/PAT sends the full GHII
     * (`owner@node`). The same owner therefore forked into two `ownerGaii`
     * buckets for the same filename, each with its own version counter, so a
     * publish from one identity could not update the other's record. This merges
     * every stray bucket into the owner's canonical GHII bucket (resolved from
     * the identity table), appending stray versions after the canonical bucket's
     * max so version numbers never collide and the newest content stays latest.
     * Screenshots and download counters are moved/folded too. Idempotent — once
     * consolidated, no row is stray. Returns the number of app rows re-keyed.
     */
    mergeForkedAppBuckets(): Promise<number>;
}
