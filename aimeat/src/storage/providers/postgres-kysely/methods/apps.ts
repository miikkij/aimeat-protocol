/**
 * @file src/storage/providers/postgres-kysely/methods/apps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App Catalog domain for the Postgres+Kysely backend: versioned single-file HTML apps
 *   (App), the one-per-(owner,filename) draft slot (AppDraft), download counters (AppDownload), and
 *   append-only fork lineage (AppFork). Translated 1:1 from the Prisma implementation against the same
 *   tables — getApp with no version returns the latest row; listApps dedups to the latest version per
 *   (owner,filename), filters, and paginates returning {apps,total}; downloads live in a separate
 *   AppDownload row keyed (ownerGaii,filename); the data-hygiene sweeps (normalizeAppOwnerNames,
 *   mergeForkedAppBuckets) replicate the Prisma migration logic exactly.
 * @version-history
 *   2026-12-28 — An app that only its owner's closed account hides is named and listed for the organism it
 *     is opened to (closedAppOf, keptForMembers; security review portion 85, C-4).
 *   2026-12-27 — A list has an order of its own: a row written again moved in it.
 *   2026-12-27 — findClosedApps names a closed account's name without an app row too (consumer accounts phase 5).
 *   2026-12-27 — An app of a closed account, or one a moderator decided against, reads as operator-hidden
 *     (../../../withheld-state.ts; consumer accounts phase 5).
 *   2026-12-26 — findGatedApps: the apps that open for some people only, by their `access` or a code.
 *   2026-12-26 — findOperatorHiddenApps is findClosedApps: the apps only their owner opens too, with the
 *     reason. A listing leaves those apps out for everyone but their owner (ownerOnlyLeftOut).
 *   2026-12-25 — deleteAppDraft removes the stable id only when neither a version nor a draft is left, in one
 *     transaction under the app's write lock, which createApp and saveAppDraft now take too (F-3153c657f7).
 *     The tag filter answers for an app whose manifest has no tags list (F-0bf231ced5). Security review portion 60.
 *   2026-12-24 — listAppPublishes: when an owner's apps were published since a time, in one read.
 *   2026-12-17 — getAppForWrite: the live row read under the app's write lock (../helpers.ts
 *     lockAppWrites), and every writer of the app's rows (deleteApp, the access code, updateAppMeta, the
 *     listing, the audience, forking, the operator's hide and search block) takes that lock in its own
 *     transaction first, so a change made while a publish runs reaches the new version row
 *     (F-34f87f51fd).
 *   2026-12-17 — A search reads a manifest without a name or a description as not matching, instead
 *     of throwing (CI run 50065983769).
 *   2026-12-17 — deleteAppDraft takes `ifUpdatedAt`: a promotion deletes only the draft it published
 *     (secaudit 2026-12, portion 24, F-7d50e9f90f).
 *   2026-12-16 — saveAppDraft takes `ifUpdatedAt` and answers whether it wrote: a conditional save on
 *     the draft that was read (security review portion 23, F-78e98cad49).
 *   2026-12-16 — listApps and listAppsWithContent take `audience` (types/apps.ts appListedTo): an app
 *     opened to signed-in people or to one organism is listed to the readers it admits (decision 2026-12-17).
 *   2026-12-16 — listAppForks takes an optional `limit` (security review portion 22, F-858d178ddc).
 *   2026-12-08 — createApp gives the app its stable id (ensureAppIdentity, AppIdentity).
 *   2026-11-20 — appFilenamesAmong: which candidate filenames an owner has, apps and drafts, no payload.
 *   v1.0.0 — 2026-07-15 — Phase 5: app catalog on Postgres+Kysely.
 *   v1.1.0 — 2026-08-19 — listApps stops reading the payload column. It used to SELECT every version row of every
 *     app, bytes included, and dedupe in JS — a flat 3.5 s per catalogue request on the
 *     production node whatever `limit` said. DISTINCT ON dedupes in SQL, the select names the
 *     metadata columns, and listAppsWithContent is the separate door for the copy-scan.
 *   v1.2.0 — 2026-08-25 — listAppVersionSizes: the version line without its payload, for the size
 *     trend the publish response now states.
 *   v1.3.0 — 2026-08-29 — updateAppMeta merges `marks`, replaces or withdraws `authorship` and
 *     writes `authorshipLog` (the owner's chrome switches and the named reviewer).
 *   v1.4.0 — 2026-08-29 — updateAppMeta merges `legal` per kind (mergeLegal).
 *   v1.4.1 — 2026-09-26 — normalizeAppOwnerNames strips only this node's own `@nodeId` suffix, so a
 *     visitor's app keeps its owner's home name (secaudit 2026-09, A6-4).
 *   v1.5.0 — 2026-10-02 — updateAppMeta replaces or takes off `designSpec`, the design spec's stamp.
 *   2026-10-31 — updateAppMeta sets or takes off `screenshotPublic` (secaudit2026oct31w2 round 10, W2-12).
 *   2026-11-06 — updateAppMeta replaces or takes off `about`, the owner's text about the app (TARGET-093).
 *   2026-11-22 — updateAppMeta sets or takes off `tourInviteOff`, the owner's switch for the tour's invitation.
 *   v1.6.0 — 2026-10-11 — Every manifest read (app, listing row, draft) goes through
 *     normalizeAppManifestPacing: a stored `priceMorsels` is the app's pacing amount `tollMorsels`.
 *   v1.7.0 — 2026-10-12 — setAppParked becomes setAppListing (the `parked` and `community` pair in
 *     one write); the readers carry `community`, and includeCommunity lets a signed-in viewer's
 *     listing return other owners' community apps (migration 0102).
 *   v1.8.0 — 2026-10-17 — `access` (who may open the app): createApp writes it, both readers carry
 *     it, and setAppAccess sets it on every version row (migration 0104).
 *   v1.8.1 — 2026-10-23 — getApp, getAppByOwnerName, getLatestVersionNumber and updateAppMeta read
 *     with LIMIT 1. executeTakeFirst() adds no LIMIT, so each read fetched every version row with its
 *     content: 503 versions and 1 041 MB for one app, which stalled aimeat.io at 06:56 that day.
 *   2026-12-26 — Every manifest read (app, listing row, draft) goes through storedAppManifest: a field
 *     that is not in its shape is left out, so one row cannot stop a list (security review portion 63).
 *   2026-11-20 — listApps and listAppsWithContent take `access`: the apps opened to one organism (its app wall).
 *   2026-11-04 — listAppVersionSummaries: the version list without the content; GET .../versions
 *     read every version's payload through listAppVersions (codebase analysis 2026-11-03, item A1).
 *   2026-11-04 — findOperatorHiddenApps: which of the named apps the operator hid, without the payload
 *     (codebase analysis 2026-11-03, item C7).
 */
import { sql } from 'kysely';
import { mergeLegal, appListedTo, manifestHasTag, ownerOnlyLeftOut } from '../../../types/apps.js';
import type { ClosedApp, GatedApp } from '../../../types/app-gates.js';
import { newAppId } from '../../../../utils/app-id.js';
import type { Selectable } from 'kysely';
import type {
  AppRecord, AppSummaryRecord, AppVersionSize, AppVersionSummary, AppPublish, AppDraftRecord, AppListOptions, AppForkRecord, AppManifest, AppManifestCortex, AppProtection, AppSeo,
  AppMarks, AppAuthorship, AppAuthorshipLogEntry, AppLegalKind, AppLegalDoc, AppListing, Storage,
} from '../../../interface.js';
import type { App, AppDraft, AppFork } from '../db-types.js';
import type { PostgresKyselyStorage } from '../index.js';
import { jsonb, lockAppWrites } from '../helpers.js';
import { storedAppManifest } from '../../../app-manifest-shape.js';
import { appKeptFor, appWithheld, closedAppOf } from '../../../withheld-state.js';

const iso = (t: Date | string): string => (t instanceof Date ? t : new Date(t)).toISOString();
const isoOpt = (t: Date | string | null | undefined): string | undefined => (t == null ? undefined : iso(t));
const ms = (t: Date | string): number => (t instanceof Date ? t : new Date(t)).getTime();

/** The hide of the row, or the one its owner's closed account or a decision against the app gives it. */
function hideOf(r: Pick<Selectable<App>, 'ownerName' | 'filename' | 'operatorHidden'>): Pick<AppRecord, 'operatorHidden' | 'withheld'> {
  if (r.operatorHidden) return { operatorHidden: true };
  return appWithheld(r.ownerName, r.filename) ? { operatorHidden: true, withheld: true } : {};
}

function toApp(r: Selectable<App>): AppRecord {
  return {
    ownerGaii: r.ownerGaii,
    ownerName: r.ownerName,
    filename: r.filename,
    versionNumber: r.versionNumber,
    manifest: storedAppManifest(r.manifest),
    mimeType: r.mimeType,
    size: r.size,
    data: Buffer.from(r.data),
    accessCode: r.accessCode ?? undefined,
    parked: r.parked ? true : undefined,
    community: r.parked && r.community ? true : undefined,
    access: r.access ?? undefined,
    forkable: r.forkable ? true : undefined,
    ...hideOf(r),
    operatorHiddenBy: r.operatorHiddenBy ?? undefined,
    operatorHiddenAt: isoOpt(r.operatorHiddenAt),
    operatorHideReason: r.operatorHideReason ?? undefined,
    operatorSeoBlocked: r.operatorSeoBlocked ? true : undefined,
    operatorSeoBlockedBy: r.operatorSeoBlockedBy ?? undefined,
    operatorSeoBlockedAt: isoOpt(r.operatorSeoBlockedAt),
    operatorSeoBlockReason: r.operatorSeoBlockReason ?? undefined,
    aiProvenanceId: r.aiProvenanceId ?? undefined,
    createdAt: iso(r.createdAt),
  };
}

/**
 * The columns a LISTING needs — every field of AppRecord except `data`.
 *
 * `data` is the whole app's bytes. Selecting it here meant a catalogue request read the payload of
 * every version row of every app on the node before it deduplicated or paginated: 3.5 s and tens of
 * megabytes on the production node, for the same 130 names whether the caller asked for 1 or 200.
 */
const SUMMARY_COLUMNS = [
  'ownerGaii', 'ownerName', 'filename', 'versionNumber', 'manifest', 'mimeType', 'size',
  'accessCode', 'parked', 'community', 'access', 'forkable', 'operatorHidden', 'operatorHiddenBy', 'operatorHiddenAt',
  'operatorHideReason', 'operatorSeoBlocked', 'operatorSeoBlockedBy', 'operatorSeoBlockedAt',
  'operatorSeoBlockReason', 'aiProvenanceId', 'createdAt',
] as const;

type AppSummaryRow = Pick<Selectable<App>, (typeof SUMMARY_COLUMNS)[number]>;

function toAppSummary(r: AppSummaryRow): AppSummaryRecord {
  return {
    ownerGaii: r.ownerGaii,
    ownerName: r.ownerName,
    filename: r.filename,
    versionNumber: r.versionNumber,
    manifest: storedAppManifest(r.manifest),
    mimeType: r.mimeType,
    size: r.size,
    accessCode: r.accessCode ?? undefined,
    parked: r.parked ? true : undefined,
    community: r.parked && r.community ? true : undefined,
    access: r.access ?? undefined,
    forkable: r.forkable ? true : undefined,
    ...hideOf(r),
    operatorHiddenBy: r.operatorHiddenBy ?? undefined,
    operatorHiddenAt: isoOpt(r.operatorHiddenAt),
    operatorHideReason: r.operatorHideReason ?? undefined,
    operatorSeoBlocked: r.operatorSeoBlocked ? true : undefined,
    operatorSeoBlockedBy: r.operatorSeoBlockedBy ?? undefined,
    operatorSeoBlockedAt: isoOpt(r.operatorSeoBlockedAt),
    operatorSeoBlockReason: r.operatorSeoBlockReason ?? undefined,
    aiProvenanceId: r.aiProvenanceId ?? undefined,
    createdAt: iso(r.createdAt),
  };
}

function toDraft(r: Selectable<AppDraft>): AppDraftRecord {
  return {
    ownerGaii: r.ownerGaii,
    ownerName: r.ownerName,
    filename: r.filename,
    manifest: storedAppManifest(r.manifest),
    mimeType: r.mimeType,
    size: r.size,
    data: Buffer.from(r.data),
    updatedAt: iso(r.updatedAt),
  };
}

function toFork(r: Selectable<AppFork>): AppForkRecord {
  return {
    id: r.id,
    sourceOwnerGaii: r.sourceOwnerGaii,
    sourceOwnerName: r.sourceOwnerName,
    sourceFilename: r.sourceFilename,
    sourceVersion: r.sourceVersion,
    childOwnerGaii: r.childOwnerGaii,
    childOwnerName: r.childOwnerName,
    childFilename: r.childFilename,
    forkedByGaii: r.forkedByGaii,
    forkedAt: iso(r.forkedAt),
  };
}

/**
 * The half of a listing that is the same whether or not the rows carry their bytes: manifest
 * filters, the parked/operator-hidden visibility rules, the sort and the page slice.
 *
 * Generic over the row shape so listApps (summaries) and listAppsWithContent (full records) share
 * one implementation — the two differ only in which columns the query selected.
 */
async function finishAppListing<T extends AppSummaryRecord>(
  self: PostgresKyselyStorage,
  rows: T[],
  opts?: AppListOptions,
): Promise<{ apps: T[]; total: number }> {
  let apps = rows;
  if (opts?.category) apps = apps.filter(a => a.manifest.category === opts.category);
  if (opts?.tag) apps = apps.filter(a => manifestHasTag(a.manifest, opts.tag!));
  if (opts?.q) {
    const query = opts.q.toLowerCase();
    // A stored manifest may lack a name or a description (an older app), and one such row must not stop the search.
    const has = (v: unknown) => typeof v === 'string' && v.toLowerCase().includes(query);
    apps = apps.filter(a => has(a.filename) || has(a.manifest.name) || has(a.manifest.description));
  }
  // The rows were mapped through storedAppManifest, so an old `priceMorsels` is `tollMorsels` here.
  if (opts?.freeOnly) apps = apps.filter(a => !a.manifest.tollMorsels);
  // Parked + operator-hidden apps are hidden from everyone EXCEPT their owner (viewerGhii). A scoped
  // ownerGaii query already returns only that owner's apps, so skip the filters there. adminView sees all.
  // A community app is parked, so every public listing skips it; the signed-in member listing
  // (includeCommunity) lets it through as well.
  if (!opts?.ownerGaii && !opts?.adminView) {
    apps = apps.filter(a => !a.parked || (opts?.viewerGhii && (a.ownerGaii === opts.viewerGhii || (opts.includeCommunity && a.community))));
    // `withheld` says that the row stores no hide of an operator, so its owner's closed account is the only one.
    const keptForReader = (a: T): boolean => opts?.keptForMembers === true && a.withheld === true && appKeptFor(a) !== undefined;
    apps = apps.filter(a => !a.operatorHidden || keptForReader(a) || (opts?.viewerGhii && a.ownerGaii === opts.viewerGhii));
    apps = apps.filter(a => !ownerOnlyLeftOut(a, opts));
    // An app opened to signed-in people or to one organism is listed to the readers that audience admits.
    if (opts?.audience) apps = apps.filter(a => appListedTo(a, opts.audience));
  }
  const total = apps.length;
  // 'popular' was accepted and then ignored here: every caller asking for it got the newest
  // apps instead, silently. SQLite has always ordered by the download count, so the two
  // backends disagreed about what the same query means. One row per downloaded app makes the
  // whole counter table cheap to read, and it has to be read before the slice or the ordering
  // would only shuffle whichever page the newest-first cut happened to produce.
  if (opts?.sort === 'popular') {
    const counts = new Map<string, number>();
    const rows = await self.db.selectFrom('AppDownload').select(['ownerGaii', 'filename', 'count']).execute();
    for (const r of rows) counts.set(`${r.ownerGaii} ${r.filename}`, r.count ?? 0);
    const of = (a: T) => counts.get(`${a.ownerGaii} ${a.filename}`) ?? 0;
    // Newest first among apps nobody has opened yet, so the tail stays meaningful.
    apps.sort((a, b) => (of(b) - of(a)) || b.createdAt.localeCompare(a.createdAt));
  } else {
    apps.sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  }
  const offset = opts?.offset ?? 0;
  const limit = opts?.limit ?? 50;
  return { apps: apps.slice(offset, offset + limit), total };
}

/** Run `fn` holding the app's write lock (../helpers.ts lockAppWrites), in the caller's transaction or a new one. */
function underAppLock<T>(s: PostgresKyselyStorage, ownerGaii: string, filename: string, fn: () => Promise<T>): Promise<T> {
  return s.transaction(async () => {
    await lockAppWrites(s.db, ownerGaii, filename);
    return fn();
  });
}

type AppMetaPatch = Parameters<Storage['updateAppMeta']>[2];

/** The body of updateAppMeta, run under the app's write lock. */
async function writeAppMeta(s: PostgresKyselyStorage, ownerGaii: string, filename: string, meta: AppMetaPatch): Promise<boolean> {
  // Rename/re-describe in place on the LATEST version (the one the catalogue shows). Read the current
  // manifest, merge only the supplied fields, write it back — the URL (owner/filename) is untouched.
  const latest = await s.db.selectFrom('App').selectAll().where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).orderBy('versionNumber', 'desc').limit(1).executeTakeFirst();
  if (!latest) return false;
  const manifest = { ...(latest.manifest as unknown as AppManifest) };
  if (meta.name !== undefined) manifest.name = meta.name;
  if (meta.description !== undefined) manifest.description = meta.description;
  if (meta.descriptions !== undefined) manifest.descriptions = meta.descriptions;
  if (meta.protection !== undefined) manifest.protection = meta.protection;
  if (meta.dataMap !== undefined) manifest.dataMap = meta.dataMap;
  // MERGED, not replaced: a route flipping the search-visibility switch must not silently drop
  // the title and keywords the owner wrote on a previous visit.
  if (meta.seo !== undefined) manifest.seo = { ...manifest.seo, ...meta.seo };
  // The chrome switches merge like `seo`; the reviewer is one declaration, replaced whole or
  // withdrawn with null; the log is written as the service assembled it.
  if (meta.marks !== undefined) manifest.marks = { ...manifest.marks, ...meta.marks };
  if (meta.authorship !== undefined) {
    if (meta.authorship === null) delete manifest.authorship;
    else manifest.authorship = meta.authorship;
  }
  if (meta.authorshipLog !== undefined) manifest.authorshipLog = meta.authorshipLog;
  // Legal pages merge per kind: a document replaces that kind, null removes it, absent leaves it.
  if (meta.legal !== undefined) manifest.legal = mergeLegal(manifest.legal, meta.legal);
  // Agent-Bundled Apps: replace the crew-def section in place (null clears it).
  if (meta.cortex !== undefined) {
    if (meta.cortex === null || !meta.cortex.agents?.length) delete manifest.cortex;
    else manifest.cortex = meta.cortex;
  }
  // The design spec's stamp: replaced whole by every write of the spec, taken off with null.
  if (meta.designSpec !== undefined) {
    if (meta.designSpec === null) delete manifest.designSpec;
    else manifest.designSpec = meta.designSpec;
  }
  // The owner's "show the screenshot to everyone": stored only when on.
  if (meta.screenshotPublic !== undefined) {
    if (meta.screenshotPublic === true) manifest.screenshotPublic = true;
    else delete manifest.screenshotPublic;
  }
  // The owner's "no invitation to the tour": stored only when on.
  if (meta.tourInviteOff !== undefined) {
    if (meta.tourInviteOff === true) manifest.tourInviteOff = true;
    else delete manifest.tourInviteOff;
  }
  // The owner's text about the app: replaced whole, taken off with null.
  if (meta.about !== undefined) {
    if (meta.about === null) delete manifest.about;
    else manifest.about = meta.about;
  }
  await s.db.updateTable('App')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    .set({ manifest: jsonb(manifest) } as any)
    .where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).where('versionNumber', '=', latest.versionNumber).execute();
  return true;
}

/** The body of saveAppDraft, run under the app's write lock. */
async function writeAppDraft(s: PostgresKyselyStorage, record: AppDraftRecord, opts?: { ifUpdatedAt?: string | null }): Promise<boolean> {
  const shared = {
    ownerName: record.ownerName, manifest: jsonb(record.manifest), mimeType: record.mimeType,
    size: record.size, data: record.data, updatedAt: new Date(record.updatedAt),
  };
  const ifAt = opts?.ifUpdatedAt;
  if (ifAt === null) {
    // Only while there is no draft: a draft another writer saved meanwhile stays.
    const r = await s.db.insertInto('AppDraft')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .values({ ownerGaii: record.ownerGaii, filename: record.filename, ...shared } as any)
      .onConflict(oc => oc.columns(['ownerGaii', 'filename']).doNothing()).executeTakeFirst();
    if (Number(r.numInsertedOrUpdatedRows ?? 0n) === 0) return false;
  } else if (typeof ifAt === 'string') {
    // Only while the stored draft is the one that was read.
    const r = await s.db.updateTable('AppDraft')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .set(shared as any)
      .where('ownerGaii', '=', record.ownerGaii).where('filename', '=', record.filename)
      .where('updatedAt', '=', new Date(ifAt)).executeTakeFirst();
    if (Number(r.numUpdatedRows ?? 0n) === 0) return false;
  } else {
    // Upsert: at most one draft per (ownerGaii, filename); a re-save overwrites it.
    await s.db.insertInto('AppDraft')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .values({ ownerGaii: record.ownerGaii, filename: record.filename, ...shared } as any)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .onConflict(oc => oc.columns(['ownerGaii', 'filename']).doUpdateSet(shared as any)).execute();
  }
  // A first draft gets the app's stable id too, so its preview can use the app space before the
  // first publish; the publish keeps the same id.
  await s.ensureAppIdentity({
    ownerGhii: record.ownerGaii, ownerName: record.ownerName, filename: record.filename,
    appId: newAppId(), createdAt: new Date().toISOString(),
  });
  return true;
}

export const appMethods = {
  // ── App Catalog ──
  async createApp(this: PostgresKyselyStorage, record: AppRecord): Promise<AppRecord> {
    // The version and its stable id are one write, under the lock deleteAppDraft and a move take.
    return underAppLock(this, record.ownerGaii, record.filename, async () => {
      await this.db.insertInto('App').values({
        ownerGaii: record.ownerGaii, ownerName: record.ownerName, filename: record.filename,
        versionNumber: record.versionNumber, manifest: jsonb(record.manifest), mimeType: record.mimeType,
        size: record.size, data: record.data, accessCode: record.accessCode ?? null,
        parked: record.parked ?? false, community: !!(record.parked && record.community), forkable: record.forkable ?? false,
        access: record.access ?? null,
        operatorHidden: record.operatorHidden ?? false, operatorHiddenBy: record.operatorHiddenBy ?? null,
        operatorHiddenAt: record.operatorHiddenAt ? new Date(record.operatorHiddenAt) : null,
        operatorHideReason: record.operatorHideReason ?? null, createdAt: new Date(record.createdAt),
        operatorSeoBlocked: record.operatorSeoBlocked ?? false,
        operatorSeoBlockedBy: record.operatorSeoBlockedBy ?? null,
        operatorSeoBlockedAt: record.operatorSeoBlockedAt ? new Date(record.operatorSeoBlockedAt) : null,
        operatorSeoBlockReason: record.operatorSeoBlockReason ?? null,
        aiProvenanceId: record.aiProvenanceId ?? null,
        // eslint-disable-next-line @typescript-eslint/no-explicit-any
      } as any).execute();
      // Every app has a stable id from its first version on, whoever made it (publish, fork, import):
      // given here so no creator can forget it, and kept, not replaced, by every later version.
      await this.ensureAppIdentity({
        ownerGhii: record.ownerGaii, ownerName: record.ownerName, filename: record.filename,
        appId: newAppId(), createdAt: new Date().toISOString(),
      });
      return record;
    });
  },

  // ── App drafts (staging slot; one per owner+filename) ──
  async saveAppDraft(this: PostgresKyselyStorage, record: AppDraftRecord, opts?: { ifUpdatedAt?: string | null }): Promise<boolean> {
    // The draft and its stable id are one write, under the lock deleteAppDraft takes.
    return underAppLock(this, record.ownerGaii, record.filename, () => writeAppDraft(this, record, opts));
  },

  async getAppDraft(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<AppDraftRecord | null> {
    const r = await this.db.selectFrom('AppDraft').selectAll().where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
    return r ? toDraft(r) : null;
  },

  async deleteAppDraft(this: PostgresKyselyStorage, ownerGaii: string, filename: string, opts?: { ifUpdatedAt?: string }): Promise<boolean> {
    // Under the app's write lock, which a publish and a draft save hold too: the stable id is removed only
    // when neither a version nor a draft is left, and neither can arrive between the two statements.
    return underAppLock(this, ownerGaii, filename, async () => {
      let q = this.db.deleteFrom('AppDraft').where('ownerGaii', '=', ownerGaii).where('filename', '=', filename);
      // Only while the stored draft is the one that was read: a draft saved meanwhile stays.
      if (typeof opts?.ifUpdatedAt === 'string') q = q.where('updatedAt', '=', new Date(opts.ifUpdatedAt));
      const r = await q.executeTakeFirst();
      // A draft that was never published takes the stable id its first save gave it.
      await this.db.deleteFrom('AppIdentity').where('ownerGhii', '=', ownerGaii).where('filename', '=', filename)
        .where(eb => eb.not(eb.exists(eb.selectFrom('App').select('App.id').where('App.ownerGaii', '=', ownerGaii).where('App.filename', '=', filename))))
        .where(eb => eb.not(eb.exists(eb.selectFrom('AppDraft').select('AppDraft.filename').where('AppDraft.ownerGaii', '=', ownerGaii).where('AppDraft.filename', '=', filename))))
        .execute();
      return Number(r.numDeletedRows ?? 0) > 0;
    });
  },

  async listAppDraftFilenames(this: PostgresKyselyStorage, ownerGaii: string): Promise<string[]> {
    const rows = await this.db.selectFrom('AppDraft').select('filename').where('ownerGaii', '=', ownerGaii).orderBy('filename').execute();
    return rows.map(r => r.filename);
  },

  async listAppDrafts(this: PostgresKyselyStorage, ownerGaii: string): Promise<Array<Omit<AppDraftRecord, 'data'>>> {
    const rows = await this.db.selectFrom('AppDraft').select(['ownerGaii', 'ownerName', 'filename', 'manifest', 'mimeType', 'size', 'updatedAt'])
      .where('ownerGaii', '=', ownerGaii).orderBy('filename').execute();
    return rows.map(r => ({ ...r, manifest: storedAppManifest(r.manifest), updatedAt: iso(r.updatedAt) }));
  },

  async appFilenamesAmong(this: PostgresKyselyStorage, owner: { ownerGaii: string } | { ownerName: string }, candidates: string[]): Promise<string[]> {
    const names = [...new Set(candidates)].filter(Boolean);
    if (names.length === 0) return [];
    const byGaii = 'ownerGaii' in owner;
    const val = byGaii ? owner.ownerGaii : owner.ownerName;
    const col = byGaii ? 'ownerGaii' : 'ownerName';
    const rows = await this.db.selectFrom('App').select('filename').where(col, '=', val).where('filename', 'in', names)
      .union(this.db.selectFrom('AppDraft').select('filename').where(col, '=', val).where('filename', 'in', names))
      .execute();
    return rows.map(r => r.filename);
  },

  async getApp(this: PostgresKyselyStorage, ownerGaii: string, filename: string, version?: number): Promise<AppRecord | null> {
    let q = this.db.selectFrom('App').selectAll().where('ownerGaii', '=', ownerGaii).where('filename', '=', filename);
    if (version !== undefined) q = q.where('versionNumber', '=', version);
    const r = await q.orderBy('versionNumber', 'desc').limit(1).executeTakeFirst();
    return r ? toApp(r) : null;
  },

  async getAppForWrite(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<AppRecord | null> {
    // Inside the caller's transaction (joined): the lock is held until it ends, and the read is a new
    // statement after the lock, so it sees every change committed before the lock was granted.
    return this.transaction(async () => {
      await lockAppWrites(this.db, ownerGaii, filename);
      return this.getApp(ownerGaii, filename);
    });
  },

  async getAppByOwnerName(this: PostgresKyselyStorage, ownerName: string, filename: string, version?: number): Promise<AppRecord | null> {
    let q = this.db.selectFrom('App').selectAll().where('ownerName', '=', ownerName).where('filename', '=', filename);
    if (version !== undefined) q = q.where('versionNumber', '=', version);
    const r = await q.orderBy('versionNumber', 'desc').limit(1).executeTakeFirst();
    return r ? toApp(r) : null;
  },

  async listApps(this: PostgresKyselyStorage, opts?: AppListOptions): Promise<{ apps: AppSummaryRecord[]; total: number }> {
    // Latest version per (owner, filename), WITHOUT the bytes — see SUMMARY_COLUMNS. DISTINCT ON
    // does the deduplication in the database: this used to read every version row of every app into
    // memory (payload included) and pick the latest in JS, which cost the production node a flat
    // 3.5 s per catalogue request regardless of `limit`.
    let q = this.db.selectFrom('App')
      .select([...SUMMARY_COLUMNS])
      .distinctOn(['ownerGaii', 'filename']);
    if (opts?.ownerGaii) q = q.where('ownerGaii', '=', opts.ownerGaii);
    // setAppAccess writes `access` on every version row, so filtering before DISTINCT ON keeps the latest.
    if (opts?.access) q = q.where('access', '=', opts.access);
    // DISTINCT ON requires the leading ORDER BY terms to match its expressions; versionNumber DESC
    // then decides WHICH row of each group survives. The presentation sort happens below.
    const latestRows = await q
      .orderBy('ownerGaii')
      .orderBy('filename')
      .orderBy('versionNumber', 'desc')
      .execute();
    return finishAppListing(this, latestRows.map(toAppSummary), opts);
  },

  async listAppsWithContent(this: PostgresKyselyStorage, opts?: AppListOptions): Promise<{ apps: AppRecord[]; total: number }> {
    let q = this.db.selectFrom('App').selectAll().distinctOn(['ownerGaii', 'filename']);
    if (opts?.ownerGaii) q = q.where('ownerGaii', '=', opts.ownerGaii);
    if (opts?.access) q = q.where('access', '=', opts.access);
    const latestRows = await q
      .orderBy('ownerGaii')
      .orderBy('filename')
      .orderBy('versionNumber', 'desc')
      .execute();
    return finishAppListing(this, latestRows.map(toApp), opts);
  },

  async listAppVersions(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<AppRecord[]> {
    const rows = await this.db.selectFrom('App').selectAll().where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).orderBy('versionNumber', 'desc').execute();
    return rows.map(toApp);
  },

  async listAppVersionSizes(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<AppVersionSize[]> {
    // Three columns by name. `selectAll()` here would read every version's payload, which is the
    // whole reason this method exists next to listAppVersions.
    const rows = await this.db.selectFrom('App')
      .select(['versionNumber', 'size', 'createdAt'])
      .where('ownerGaii', '=', ownerGaii).where('filename', '=', filename)
      .orderBy('versionNumber', 'desc').execute();
    return rows.map(r => ({
      versionNumber: r.versionNumber,
      size: Number(r.size),
      createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : String(r.createdAt),
    }));
  },

  async findClosedApps(this: PostgresKyselyStorage, apps: Array<{ ownerName: string; filename: string }>): Promise<ClosedApp[]> {
    // getAppByOwnerName's row is the highest versionNumber of (ownerName, filename); the app is closed
    // when that row says so. Names and flags only, never the payload (codebase analysis 2026-11-03, C7).
    const out: ClosedApp[] = [];
    for (let i = 0; i < apps.length; i += 200) {
      const chunk = apps.slice(i, i + 200);
      const withheld = chunk.filter(p => appWithheld(p.ownerName, p.filename));
      const rows = await this.db.selectFrom('App as a')
        .select(['a.ownerName', 'a.filename', 'a.operatorHidden', 'a.access']).distinct()
        .where(eb => eb.or([
          eb('a.operatorHidden', '=', true), eb('a.access', '=', 'owner'),
          eb('a.ownerName', 'in', withheld.length ? withheld.map(p => p.ownerName) : ['']),
        ]))
        .where(eb => eb.or(chunk.map(p => eb.and([eb('a.ownerName', '=', p.ownerName), eb('a.filename', '=', p.filename)]))))
        .where(sql<boolean>`a."versionNumber" = (SELECT MAX(b."versionNumber") FROM "App" b WHERE b."ownerName" = a."ownerName" AND b."filename" = a."filename")`)
        .execute();
      out.push(...rows.map(r => closedAppOf({ ownerName: r.ownerName, filename: r.filename, hidden: r.operatorHidden === true, access: r.access }))
        .filter(a => a.operatorHidden || a.ownerOnly));
      // A name with no app here (a tool manifest, a draft) is closed with its owner's account too.
      out.push(...withheld.filter(p => !rows.some(r => r.ownerName === p.ownerName && r.filename === p.filename))
        .map(p => ({ ownerName: p.ownerName, filename: p.filename, operatorHidden: true, ownerOnly: false })));
    }
    return out;
  },

  async findGatedApps(this: PostgresKyselyStorage, apps: Array<{ ownerName: string; filename: string }>): Promise<GatedApp[]> {
    // The same row and the same shape of read as findClosedApps. The code itself never leaves the table.
    const out: GatedApp[] = [];
    const coded = sql<boolean>`(a."accessCode" IS NOT NULL AND a."accessCode" <> '')`;
    for (let i = 0; i < apps.length; i += 200) {
      const chunk = apps.slice(i, i + 200);
      const rows = await this.db.selectFrom('App as a')
        .select(['a.ownerName', 'a.ownerGaii', 'a.filename', 'a.access', coded.as('coded')]).distinct()
        .where(eb => eb.or([eb('a.access', 'is not', null), coded]))
        .where(eb => eb.or(chunk.map(p => eb.and([eb('a.ownerName', '=', p.ownerName), eb('a.filename', '=', p.filename)]))))
        .where(sql<boolean>`a."versionNumber" = (SELECT MAX(b."versionNumber") FROM "App" b WHERE b."ownerName" = a."ownerName" AND b."filename" = a."filename")`)
        .execute();
      out.push(...rows.map(r => ({ ownerName: r.ownerName, ownerGaii: r.ownerGaii, filename: r.filename, access: r.access ?? null, coded: r.coded === true })));
    }
    return out;
  },

  async listAppVersionSummaries(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<AppVersionSummary[]> {
    // The columns the version list shows, by name, and the manifest's version string out of the
    // JSONB in SQL. GET .../versions answers anybody; listAppVersions read every version's payload
    // for it (codebase analysis 2026-11-03, item A1).
    const rows = await this.db.selectFrom('App')
      .select(['versionNumber', 'size', 'createdAt', 'aiProvenanceId', sql<unknown>`"manifest"->'version'`.as('manifestVersion')])
      .where('ownerGaii', '=', ownerGaii).where('filename', '=', filename)
      .orderBy('versionNumber', 'desc').execute();
    return rows.map(r => ({
      versionNumber: r.versionNumber,
      size: Number(r.size),
      createdAt: iso(r.createdAt),
      version: (r.manifestVersion ?? undefined) as string | undefined,
      aiProvenanceId: r.aiProvenanceId ?? undefined,
    }));
  },

  async listAppPublishes(this: PostgresKyselyStorage, ownerName: string, sinceIso: string, limit: number): Promise<AppPublish[]> {
    // Three columns by name, never the payload; App_ownerName_filename_idx finds the owner's rows.
    const rows = await this.db.selectFrom('App')
      .select(['filename', 'versionNumber', 'createdAt'])
      .where('ownerName', '=', ownerName).where('createdAt', '>=', new Date(sinceIso))
      .orderBy('createdAt', 'desc').orderBy('filename', 'asc')
      .limit(Math.max(1, Math.floor(limit))).execute();
    return rows.map(r => ({ filename: r.filename, versionNumber: r.versionNumber, createdAt: iso(r.createdAt) }));
  },

  async getLatestVersionNumber(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<number> {
    const r = await this.db.selectFrom('App').select('versionNumber').where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).orderBy('versionNumber', 'desc').limit(1).executeTakeFirst();
    return r?.versionNumber ?? 0;
  },

  async deleteApp(this: PostgresKyselyStorage, ownerGaii: string, filename: string, version?: number): Promise<boolean> {
    return underAppLock(this, ownerGaii, filename, async () => {
      if (version !== undefined) {
        const r = await this.db.deleteFrom('App').where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).where('versionNumber', '=', version).executeTakeFirst();
        return Number(r.numDeletedRows ?? 0) > 0;
      }
      const r = await this.db.deleteFrom('App').where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
      await this.db.deleteFrom('AppDownload').where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).execute();
      return Number(r.numDeletedRows ?? 0) > 0;
    });
  },

  async updateAppAccessCode(this: PostgresKyselyStorage, ownerGaii: string, filename: string, accessCode?: string): Promise<boolean> {
    return underAppLock(this, ownerGaii, filename, async () => {
      const r = await this.db.updateTable('App').set({ accessCode: accessCode ?? null }).where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    });
  },

  async updateAppMeta(
    this: PostgresKyselyStorage, ownerGaii: string, filename: string,
    meta: {
      name?: string; description?: string; descriptions?: Record<string, string>; protection?: AppProtection;
      cortex?: AppManifestCortex | null; dataMap?: AppManifest['dataMap']; seo?: Partial<AppSeo>;
      marks?: Partial<AppMarks>; authorship?: AppAuthorship | null; authorshipLog?: AppAuthorshipLogEntry[];
      legal?: Partial<Record<AppLegalKind, AppLegalDoc | null>>;
      designSpec?: AppManifest['designSpec'] | null;
      screenshotPublic?: boolean | null;
      tourInviteOff?: boolean | null;
      about?: AppManifest['about'] | null;
    },
  ): Promise<boolean> {
    // Under the app's write lock: the latest row is read after a publish in flight committed, so the
    // merge lands on the new version and not on the one before it.
    return underAppLock(this, ownerGaii, filename, () => writeAppMeta(this, ownerGaii, filename, meta));
  },

  async setAppListing(this: PostgresKyselyStorage, ownerGaii: string, filename: string, listing: AppListing): Promise<boolean> {
    // The listing applies to the whole app — flag every version row, both columns in one write.
    return underAppLock(this, ownerGaii, filename, async () => {
      const r = await this.db.updateTable('App').set({ parked: listing !== 'listed', community: listing === 'community' }).where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    });
  },

  async setAppAccess(this: PostgresKyselyStorage, ownerGaii: string, filename: string, access: string | null): Promise<boolean> {
    // Who may open the app applies to the whole app — every version row. Stored as given.
    return underAppLock(this, ownerGaii, filename, async () => {
      const r = await this.db.updateTable('App').set({ access }).where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    });
  },

  async setAppForkable(this: PostgresKyselyStorage, ownerGaii: string, filename: string, forkable: boolean): Promise<boolean> {
    // Fork-permission applies to the whole app — flag every version row.
    return underAppLock(this, ownerGaii, filename, async () => {
      const r = await this.db.updateTable('App').set({ forkable }).where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    });
  },

  async setAppOperatorHidden(
    this: PostgresKyselyStorage, ownerGaii: string, filename: string, hidden: boolean,
    meta?: { by?: string; at?: string; reason?: string },
  ): Promise<boolean> {
    // Operator moderation applies to the whole app — flag every version row. On un-hide, clear the
    // audit fields so a stale "hidden by" never lingers.
    return underAppLock(this, ownerGaii, filename, async () => {
      const r = await this.db.updateTable('App').set({
        operatorHidden: hidden,
        operatorHiddenBy: hidden ? (meta?.by ?? null) : null,
        operatorHiddenAt: hidden ? (meta?.at ? new Date(meta.at) : null) : null,
        operatorHideReason: hidden ? (meta?.reason ?? null) : null,
      }).where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    });
  },

  async setAppOperatorSeoBlocked(
    this: PostgresKyselyStorage, ownerGaii: string, filename: string, blocked: boolean,
    meta?: { by?: string; at?: string; reason?: string },
  ): Promise<boolean> {
    // Applies to the whole app — flag every version row, as the other three do. On unblock, clear
    // the audit fields so a stale "blocked by" never lingers next to a live app.
    return underAppLock(this, ownerGaii, filename, async () => {
      const r = await this.db.updateTable('App').set({
        operatorSeoBlocked: blocked,
        operatorSeoBlockedBy: blocked ? (meta?.by ?? null) : null,
        operatorSeoBlockedAt: blocked ? (meta?.at ? new Date(meta.at) : null) : null,
        operatorSeoBlockReason: blocked ? (meta?.reason ?? null) : null,
      }).where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
      return Number(r.numUpdatedRows ?? 0) > 0;
    });
  },

  async getAppDownloads(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<number> {
    const r = await this.db.selectFrom('AppDownload').select('count').where('ownerGaii', '=', ownerGaii).where('filename', '=', filename).executeTakeFirst();
    return r?.count ?? 0;
  },

  async incrementAppDownloads(this: PostgresKyselyStorage, ownerGaii: string, filename: string): Promise<void> {
    await this.db.insertInto('AppDownload')
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .values({ ownerGaii, filename, count: 1 } as any)
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      .onConflict(oc => oc.columns(['ownerGaii', 'filename']).doUpdateSet({ count: sql`"AppDownload"."count" + 1` } as any)).execute();
  },

  async getAppDownloadsForApps(this: PostgresKyselyStorage, refs: Array<{ ownerGaii: string; filename: string }>): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const r of refs) out[`${r.ownerGaii} ${r.filename}`] = 0;
    if (refs.length === 0) return out;
    const rows = await this.db.selectFrom('AppDownload').select(['ownerGaii', 'filename', 'count'])
      .where(eb => eb.or(refs.map(r => eb.and([eb('ownerGaii', '=', r.ownerGaii), eb('filename', '=', r.filename)])))).execute();
    for (const row of rows) out[`${row.ownerGaii} ${row.filename}`] = row.count ?? 0;
    return out;
  },

  // ── Fork lineage (append-only) ──
  async recordAppFork(this: PostgresKyselyStorage, record: AppForkRecord): Promise<void> {
    await this.db.insertInto('AppFork').values({
      id: record.id, sourceOwnerGaii: record.sourceOwnerGaii, sourceOwnerName: record.sourceOwnerName,
      sourceFilename: record.sourceFilename, sourceVersion: record.sourceVersion,
      childOwnerGaii: record.childOwnerGaii, childOwnerName: record.childOwnerName,
      childFilename: record.childFilename, forkedByGaii: record.forkedByGaii, forkedAt: new Date(record.forkedAt),
    }).execute();
  },

  async countAppForks(this: PostgresKyselyStorage, sourceOwnerGaii: string, sourceFilename: string): Promise<number> {
    const r = await this.db.selectFrom('AppFork').select(sql<number>`count(*)`.as('n')).where('sourceOwnerGaii', '=', sourceOwnerGaii).where('sourceFilename', '=', sourceFilename).executeTakeFirst();
    return Number(r?.n ?? 0);
  },

  async countAppForksForApps(this: PostgresKyselyStorage, refs: Array<{ ownerGaii: string; filename: string }>): Promise<Record<string, number>> {
    const out: Record<string, number> = {};
    for (const r of refs) out[`${r.ownerGaii} ${r.filename}`] = 0;
    if (refs.length === 0) return out;
    const rows = await this.db.selectFrom('AppFork')
      .select(['sourceOwnerGaii', 'sourceFilename', sql<number>`count(*)`.as('n')])
      .where(eb => eb.or(refs.map(r => eb.and([eb('sourceOwnerGaii', '=', r.ownerGaii), eb('sourceFilename', '=', r.filename)]))))
      .groupBy(['sourceOwnerGaii', 'sourceFilename']).execute();
    for (const row of rows) out[`${row.sourceOwnerGaii} ${row.sourceFilename}`] = Number(row.n ?? 0);
    return out;
  },

  async listAppForks(this: PostgresKyselyStorage, sourceOwnerGaii: string, sourceFilename: string, limit?: number): Promise<AppForkRecord[]> {
    let q = this.db.selectFrom('AppFork').selectAll().where('sourceOwnerGaii', '=', sourceOwnerGaii).where('sourceFilename', '=', sourceFilename).orderBy('forkedAt', 'desc');
    if (limit !== undefined) q = q.limit(Math.max(0, Math.floor(limit)));
    const rows = await q.execute();
    return rows.map(toFork);
  },

  // ── Data hygiene sweeps ──
  async normalizeAppOwnerNames(this: PostgresKyselyStorage, nodeId: string): Promise<number> {
    // Find rows whose ownerName still carries THIS node's `@node` suffix and rewrite each to the name
    // before it. A name of another node (a visitor's own home GHII) stays whole, so it never becomes
    // the local account that shares its local part, nor joins that account's bucket in
    // mergeForkedAppBuckets. Idempotent: a second pass finds nothing.
    const suffix = `@${nodeId}`;
    const rows = await this.db.selectFrom('App').select(['ownerGaii', 'filename', 'versionNumber', 'ownerName']).where('ownerName', 'like', '%@%').execute();
    let count = 0;
    for (const r of rows) {
      if (!r.ownerName.endsWith(suffix)) continue;
      const bare = r.ownerName.slice(0, r.ownerName.length - suffix.length);
      if (!bare) continue;
      await this.db.updateTable('App').set({ ownerName: bare }).where('ownerGaii', '=', r.ownerGaii).where('filename', '=', r.filename).where('versionNumber', '=', r.versionNumber).execute();
      count++;
    }
    return count;
  },

  async mergeForkedAppBuckets(this: PostgresKyselyStorage): Promise<number> {
    // Consolidate ownerGaii buckets forked across an owner's identity forms into the owner's canonical
    // GHII bucket. Run AFTER normalizeAppOwnerNames() so grouping by the bare ownerName is reliable.
    let reKeyed = 0;

    // Canonical map: bare ownerName -> GHII bucket key.
    const ghiis = await this.db.selectFrom('Ghii').select(['ownerName', 'ghii']).execute();
    const canonByOwner = new Map<string, string>();
    for (const g of ghiis) if (g.ownerName && g.ghii) canonByOwner.set(g.ownerName, g.ghii);
    if (canonByOwner.size === 0) return 0;

    type AppKeyRow = { ownerGaii: string; ownerName: string; filename: string; versionNumber: number; createdAt: Date | string };
    const rows = await this.db.selectFrom('App').select(['ownerGaii', 'ownerName', 'filename', 'versionNumber', 'createdAt']).execute() as AppKeyRow[];

    // Group by ownerName + filename (only owners we can canonicalize).
    const groups = new Map<string, AppKeyRow[]>();
    for (const r of rows) {
      if (!canonByOwner.has(r.ownerName)) continue;
      const key = `${r.ownerName} ${r.filename}`;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key)!.push(r);
    }

    for (const [key, groupRows] of groups) {
      const sep = key.indexOf(' ');
      const ownerName = key.slice(0, sep);
      const filename = key.slice(sep + 1);
      const ghii = canonByOwner.get(ownerName)!;

      const strays = groupRows
        .filter(r => r.ownerGaii !== ghii)
        .sort((a, b) => {
          const t = ms(a.createdAt) - ms(b.createdAt);
          return t !== 0 ? t : a.versionNumber - b.versionNumber;
        });
      if (strays.length === 0) continue;

      let maxV = groupRows
        .filter(r => r.ownerGaii === ghii)
        .reduce((m, r) => Math.max(m, r.versionNumber), 0);

      for (const s of strays) {
        maxV += 1;
        await this.db.updateTable('App').set({ ownerGaii: ghii, versionNumber: maxV })
          .where('ownerGaii', '=', s.ownerGaii).where('filename', '=', filename).where('versionNumber', '=', s.versionNumber).execute();
        reKeyed += 1;
      }

      const strayBuckets = [...new Set(strays.map(s => s.ownerGaii))];
      const ssKey = `apps/screenshots/${filename}`;

      // Move one stray screenshot into the canonical bucket if it lacks one, then drop remaining strays.
      const canonSs = await this.db.selectFrom('StorageFile').select('ownerGaii').where('ownerGaii', '=', ghii).where('key', '=', ssKey).executeTakeFirst();
      if (!canonSs) {
        for (const b of strayBuckets) {
          const existing = await this.db.selectFrom('StorageFile').select('ownerGaii').where('ownerGaii', '=', b).where('key', '=', ssKey).executeTakeFirst();
          if (existing) {
            await this.db.updateTable('StorageFile').set({ ownerGaii: ghii }).where('ownerGaii', '=', b).where('key', '=', ssKey).execute();
            break;
          }
        }
      }
      for (const b of strayBuckets) {
        await this.db.deleteFrom('StorageFile').where('ownerGaii', '=', b).where('key', '=', ssKey).execute();
      }

      // Fold stray download counters into the canonical row, then remove them.
      for (const b of strayBuckets) {
        const d = await this.db.selectFrom('AppDownload').select('count').where('ownerGaii', '=', b).where('filename', '=', filename).executeTakeFirst();
        if (d && d.count > 0) {
          await this.db.insertInto('AppDownload')
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .values({ ownerGaii: ghii, filename, count: d.count } as any)
            // eslint-disable-next-line @typescript-eslint/no-explicit-any
            .onConflict(oc => oc.columns(['ownerGaii', 'filename']).doUpdateSet({ count: sql`"AppDownload"."count" + ${d.count}` } as any)).execute();
        }
        await this.db.deleteFrom('AppDownload').where('ownerGaii', '=', b).where('filename', '=', filename).execute();
      }
    }
    return reKeyed;
  },
};
