/**
 * @file src/storage/providers/sqlite/methods/apps-listing.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The catalogue-listing query for the SQLite backend, extracted from methods/apps.ts
 *   (max-file-lines). One query serves both doors: listApps reads metadata only, listAppsWithContent
 *   adds the bytes, and the select clause is the single difference between them.
 * @structure SUMMARY_COLUMNS (every AppRecord column except `data`) · runAppListing(self, selectClause, opts, deserialize)
 * @usage import { SUMMARY_COLUMNS, runAppListing } from './apps-listing.js';
 * @version-history
 *   2026-12-28 — keptForMembers: the apps a closed account opened to one organism, for its members
 *     (security review portion 85, C-4).
 *   2026-12-27 — A public listing leaves out the apps of a closed account and those a moderator decided
 *     against (../../../withheld-state.ts; consumer accounts phase 5).
 *   2026-12-26 — An app only its owner opens is left out for everybody else (ownerOnlyLeftOut).
 *   2026-12-25 — The tag filter reads the entries of the manifest's tags list, not the whole manifest, so it
 *     answers what PostgreSQL answers (security review portion 60, F-f9c1576189).
 *   v1.0.0 — 2026-08-19 — Extracted with the listApps payload fix: a listing no longer reads the
 *     apps' bytes, which is what made the production catalogue a flat 3.5 s request.
 *   v1.1.0 — 2026-10-11 — A morsel is pacing, never a price: every listed manifest goes through
 *     normalizeAppManifestPacing, and `freeOnly` means no pacing amount under either key.
 *   v1.2.0 — 2026-10-12 — Selects `community`; with includeCommunity a signed-in viewer's listing
 *     also returns other owners' parked apps marked community.
 *   v1.3.0 — 2026-10-17 — Selects `access` (who may open the app), so a listing row carries it.
 *   v1.4.0 — 2026-11-20 — `access` filters the listing to the apps opened to one organism (the organism's app wall).
 *   2026-12-16 — `audience` lists an app opened to signed-in people or to one organism only to the
 *     readers that audience admits, before the count and the page (decision 2026-12-17).
 */
import type { AppListOptions, AppManifest } from '../../../interface.js';
import type { SqliteStorage } from '../index.js';
import { normalizeAppManifestPacing } from '../../../app-manifest-pacing.js';
import { withheldApps } from '../../../withheld-state.js';

/** The rows of no closed account and with no decision against them, as two JSON lists (withheldParams). */
const NOT_WITHHELD = `a.ownerName NOT IN (SELECT value FROM json_each(?)) AND a.ownerName || '/' || a.filename NOT IN (SELECT value FROM json_each(?))`;
/** For the members of the organism `access` names, a closed account hides nothing it opened to them (withheld-state.ts appKeptFor). */
const withheldParams = (opts: AppListOptions | undefined): [string, string] => {
  const { owners, apps } = withheldApps();
  const kept = opts?.keptForMembers === true && opts.access?.startsWith('organism:') === true;
  return [JSON.stringify(kept ? [] : owners), JSON.stringify(apps)];
};

/**
 * The `apps` columns a LISTING selects — every AppRecord field except `data`, the app's own bytes.
 * A catalogue card renders a name, a description and some badges; carrying the payload of 130 apps
 * through the row mapper for that is pure cost. Kept as one string so the COUNT(*) rewrite in
 * listApps can swap the exact same select clause.
 */
export const SUMMARY_COLUMNS = [
  'a.ownerGaii', 'a.ownerName', 'a.filename', 'a.versionNumber', 'a.manifest', 'a.mimeType',
  'a.size', 'a.accessCode', 'a.parked', 'a.community', 'a.access', 'a.forkable', 'a.operatorHidden', 'a.operatorHiddenBy',
  'a.operatorHiddenAt', 'a.operatorHideReason',
  'a.operatorSeoBlocked', 'a.operatorSeoBlockedBy', 'a.operatorSeoBlockedAt', 'a.operatorSeoBlockReason',
  'a.aiProvenanceId', 'a.createdAt',
].join(', ');

/**
 * One listing query, shared by listApps (metadata only) and listAppsWithContent (bytes included).
 * `selectClause` is the ONLY difference between them, and the COUNT(*) rewrite below swaps that
 * exact clause — so the two doors can never drift into two different filter sets.
 */
export async function runAppListing<T extends { manifest: AppManifest }>(
  self: SqliteStorage,
  selectClause: string,
  opts: AppListOptions | undefined,
  deserialize: (row: Record<string, unknown>) => T,
): Promise<{ apps: T[]; total: number }> {
  // Get latest version of each app
  let query = `SELECT ${selectClause} FROM apps a
    INNER JOIN (SELECT ownerGaii, filename, MAX(versionNumber) as maxVer FROM apps GROUP BY ownerGaii, filename) latest
    ON a.ownerGaii = latest.ownerGaii AND a.filename = latest.filename AND a.versionNumber = latest.maxVer`;
  const conditions: string[] = [];
  const params: unknown[] = [];

  if (opts?.ownerGaii) {
    conditions.push(`a.ownerGaii = ?`);
    params.push(opts.ownerGaii);
  }
  if (opts?.access) {
    conditions.push(`a.access = ?`);
    params.push(opts.access);
  }
  if (opts?.category) {
    conditions.push(`json_extract(a.manifest, '$.category') = ?`);
    params.push(opts.category);
  }
  if (opts?.tag) {
    // The entries of the tags list only (the JS twin is manifestHasTag); a manifest without a list has no tag.
    conditions.push(`json_type(a.manifest, '$.tags') = 'array' AND EXISTS (SELECT 1 FROM json_each(a.manifest, '$.tags') t WHERE t.value = ?)`);
    params.push(opts.tag);
  }
  if (opts?.q) {
    conditions.push(`(a.filename LIKE ? OR json_extract(a.manifest, '$.name') LIKE ? OR json_extract(a.manifest, '$.description') LIKE ?)`);
    const like = `%${opts.q}%`;
    params.push(like, like, like);
  }
  if (opts?.freeOnly) {
    // No pacing amount under either key: `tollMorsels`, or the 3.x `priceMorsels` a manifest stored
    // before 2026-10-11 still carries (read as tollMorsels by normalizeAppManifestPacing).
    conditions.push(`COALESCE(json_extract(a.manifest, '$.tollMorsels'), 0) = 0`);
    conditions.push(`COALESCE(json_extract(a.manifest, '$.priceMorsels'), 0) = 0`);
  }
  // Parked + operator-hidden apps are hidden from everyone EXCEPT their owner
  // (viewerGhii) — decided purely from who is authenticated. The owner sees their
  // own (operator-hidden ones carry operator_hidden=true so the client can badge
  // them); everyone else does not. An explicit ownerGaii filter already scopes to
  // one owner, so skip the clause there. adminView sees EVERYTHING.
  // A community app is parked, so every public listing skips it; the signed-in member listing
  // (includeCommunity) lets it through as well.
  if (!opts?.ownerGaii && !opts?.adminView) {
    if (opts?.viewerGhii) {
      conditions.push(opts.includeCommunity
        ? `(a.parked = 0 OR a.community = 1 OR a.ownerGaii = ?)`
        : `(a.parked = 0 OR a.ownerGaii = ?)`);
      params.push(opts.viewerGhii);
      conditions.push(`((a.operatorHidden = 0 AND ${NOT_WITHHELD}) OR a.ownerGaii = ?)`);
      params.push(...withheldParams(opts), opts.viewerGhii);
    } else {
      conditions.push(`a.parked = 0`);
      conditions.push(`a.operatorHidden = 0`, NOT_WITHHELD);
      params.push(...withheldParams(opts));
    }
    // An app only its owner opens is nobody else's listing, whatever its listing setting says and
    // whether or not the scan names an audience (the JS twin is ownerOnlyLeftOut).
    if (!opts?.includeOwnerOnly) {
      conditions.push(opts?.viewerGhii ? `(COALESCE(a.access, '') <> 'owner' OR a.ownerGaii = ?)` : `COALESCE(a.access, '') <> 'owner'`);
      if (opts?.viewerGhii) params.push(opts.viewerGhii);
    }
    // An app opened to signed-in people or to one organism is listed to the readers that audience
    // admits, and always to its owner (AppListOptions.audience; the JS twin is appListedTo).
    if (opts?.audience) {
      const audience = opts.audience;
      const ids = [...new Set(audience.organismIds)].map(id => `organism:${id}`);
      const closed = [
        ...(audience.signedIn ? [] : [`COALESCE(a.access, '') = 'signed-in'`]),
        `(COALESCE(a.access, '') LIKE 'organism:%'${ids.length ? ` AND a.access NOT IN (${ids.map(() => '?').join(', ')})` : ''})`,
      ];
      conditions.push(`(${audience.ownerGhii ? 'a.ownerGaii = ? OR ' : ''}NOT (${closed.join(' OR ')}))`);
      if (audience.ownerGhii) params.push(audience.ownerGhii);
      params.push(...ids);
    }
  }

  if (conditions.length > 0) {
    query += ' WHERE ' + conditions.join(' AND ');
  }

  // Count total before pagination
  const countQuery = query.replace(`SELECT ${selectClause}`, 'SELECT COUNT(*) as cnt');
  const countRow = self.db.prepare(countQuery).get(...params) as { cnt: number };
  const total = countRow.cnt;

  // Sort
  if (opts?.sort === 'popular') {
    query += ` ORDER BY (SELECT COALESCE(d.downloads, 0) FROM app_downloads d WHERE d.ownerGaii = a.ownerGaii AND d.filename = a.filename) DESC, a.createdAt DESC`;
  } else {
    query += ' ORDER BY a.createdAt DESC';
  }

  // Pagination
  const limit = opts?.limit ?? 50;
  const offset = opts?.offset ?? 0;
  query += ' LIMIT ? OFFSET ?';
  params.push(limit, offset);

  const rows = self.db.prepare(query).all(...params) as Record<string, unknown>[];
  return {
    apps: rows.map(row => {
      const app = deserialize(row);
      return { ...app, manifest: normalizeAppManifestPacing(app.manifest) };
    }),
    total,
  };
}
