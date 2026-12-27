/**
 * @file src/services/app/version-retention.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description How long an app's published versions are kept. Every publish stores a whole new
 *   version row, and nothing removed old ones: on aimeat.io one app held 503 versions (1041 MB). The
 *   node now keeps the newest `apps.version_keep` versions of each app (50 by default) and, when
 *   `apps.version_max_age_days` is above 0, removes versions older than that many days (no age limit by
 *   default). Both are the operator's, on the Config tab, through chat or in the environment.
 *
 *   NEVER REMOVED, whatever the rule says:
 *   - the live version (the highest number), which is what the app is;
 *   - the version its owner kept for the Design Book (design-book-record/reasons.ts keptState), which a grown
 *     genre serves by number (design-book/grown-genre.ts);
 *   - the first version, whose date is the app's first publish: Cultivar counts the app's age from
 *     the oldest version (cultivar/copies.ts, cultivar/overview.ts);
 *   - every version somebody took a single licence at, because a single licence opens the version
 *     bought (routes/apps/read.ts, the app store), also one bought under a name the app had before it
 *     moved to another owner (transfer/former-names.ts).
 *
 *   WHEN. Right after each publish for that app (services/app/publish.ts), so the count never grows
 *   past the limit, and once a day for every app (core job app-version-retention), which is what an
 *   age limit needs and what tidies apps nobody publishes. A removal is one site change log line per
 *   app naming how many versions went and why. A version removed is gone: a rollback to it is no
 *   longer possible, and the owner's backup export holds only the versions still kept.
 * @structure VersionRule · retentionRule · versionsToRemove · pruneAppVersions · sweepAppVersions
 * @usage await pruneAppVersions(storage, config, { ownerGaii, ownerName, filename });
 * @version-history
 *   v1.0.0 — 2026-12-20 — Initial (wish-sovellusten-versiohistorian-s-ilytys).
 */
import { randomBytes } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppVersionSize } from '../../storage/types/apps.js';
import { DesignBookReasons } from '../design-book-record/reasons.js';
import { formerNamesOf } from '../app-rights/former-names.js';
import { logger } from '../../utils/logger.js';

/** keep: the newest versions kept, 0 = no count limit. maxAgeDays: older versions go, 0 = no age limit. */
export interface VersionRule { keep: number; maxAgeDays: number }

type RetentionConfig = Pick<AimeatConfig, 'nodeId' | 'appVersionKeep' | 'appVersionMaxAgeDays'>;

export function retentionRule(config: Pick<AimeatConfig, 'appVersionKeep' | 'appVersionMaxAgeDays'>): VersionRule {
  return { keep: Math.max(0, config.appVersionKeep | 0), maxAgeDays: Math.max(0, config.appVersionMaxAgeDays | 0) };
}

/**
 * The version numbers the rule removes from one app's version line, oldest first. `protect` holds
 * the numbers never removed besides the live and the first version, which are always kept.
 */
export function versionsToRemove(
  versions: ReadonlyArray<Pick<AppVersionSize, 'versionNumber' | 'createdAt'>>, rule: VersionRule,
  protect: ReadonlySet<number> = new Set(), nowMs = Date.now(),
): number[] {
  if (versions.length < 2 || (!rule.keep && !rule.maxAgeDays)) return [];
  const newestFirst = [...versions].sort((a, b) => b.versionNumber - a.versionNumber);
  const live = newestFirst[0]!.versionNumber;
  const first = newestFirst[newestFirst.length - 1]!.versionNumber;
  const cutoff = rule.maxAgeDays ? nowMs - rule.maxAgeDays * 86_400_000 : null;
  const out: number[] = [];
  newestFirst.forEach((v, i) => {
    if (v.versionNumber === live || v.versionNumber === first || protect.has(v.versionNumber)) return;
    const pastCount = rule.keep > 0 && i >= rule.keep;
    const created = Date.parse(v.createdAt);
    const pastAge = cutoff !== null && Number.isFinite(created) && created < cutoff;
    if (pastCount || pastAge) out.push(v.versionNumber);
  });
  return out.sort((a, b) => a - b);
}

/**
 * Removes the versions of one app the rule no longer keeps. Answers the removed version numbers.
 * Never throws for a single failed removal: the rest go, and the next run tries the one left again.
 */
export async function pruneAppVersions(
  storage: Storage, config: RetentionConfig,
  app: { ownerGaii: string; ownerName: string; filename: string }, opts: { nowMs?: number } = {},
): Promise<number[]> {
  const rule = retentionRule(config);
  if (!rule.keep && !rule.maxAgeDays) return [];
  const versions = await storage.listAppVersionSizes(app.ownerGaii, app.filename);
  if (versions.length < 2) return [];
  // The cheap test first: nothing to read about the Design Book when the line is inside the rule.
  if (!versionsToRemove(versions, rule, new Set(), opts.nowMs).length) return [];
  // An unreadable Design Book note or purchase list stops the removal (the error reaches the caller,
  // which logs it): a version that may be protected is never removed on a guess.
  const kept = await new DesignBookReasons(storage, config).keptState(app.ownerGaii, app.filename);
  const licensed = await storage.listSingleLicenseVersions(app.ownerGaii, app.filename);
  // A licence bought under a name the app had before a move still opens its version
  // (transfer/former-names.ts), counted up to that name's move as hasLicenseUnderAnyName counts it.
  for (const n of await formerNamesOf(storage, app.ownerGaii, app.filename)) {
    licensed.push(...await storage.listSingleLicenseVersions(n.ownerGhii, n.filename, n.movedAt));
  }
  const protect = new Set<number>([...(kept.version !== null ? [kept.version] : []), ...licensed]);
  const doomed = versionsToRemove(versions, rule, protect, opts.nowMs);
  const removed: number[] = [];
  for (const v of doomed) {
    try {
      if (await storage.deleteApp(app.ownerGaii, app.filename, v)) removed.push(v);
    } catch (err) {
      logger.warn('[app-version-retention] a version was not removed; the next run tries again', { filename: app.filename, version: v, error: String(err) });
    }
  }
  if (removed.length) {
    const why = [rule.keep ? `the newest ${rule.keep} are kept` : '', rule.maxAgeDays ? `versions older than ${rule.maxAgeDays} days go` : '']
      .filter(Boolean).join(', ');
    await storage.addSiteChangeLog({
      id: `site-${Date.now()}-${randomBytes(4).toString('hex')}`,
      action: 'app_delete',
      summary: `Removed ${removed.length} old version${removed.length === 1 ? '' : 's'} of app "${app.filename}" (${removed[0]}${removed.length > 1 ? `-${removed[removed.length - 1]}` : ''}): ${why} (apps.version_keep, apps.version_max_age_days)`,
      changedBy: 'system',
      changedAt: new Date().toISOString(),
    }).catch(err => logger.warn('[app-version-retention] change log line not written', { error: String(err) }));
  }
  return removed;
}

/** The daily run over every app on the node. Answers how many apps lost versions and how many went. */
export async function sweepAppVersions(
  storage: Storage, config: RetentionConfig, opts: { nowMs?: number } = {},
): Promise<{ apps: number; removed: number }> {
  const rule = retentionRule(config);
  if (!rule.keep && !rule.maxAgeDays) return { apps: 0, removed: 0 };
  let apps = 0;
  let removed = 0;
  const PAGE = 200;
  for (let offset = 0; ; offset += PAGE) {
    const { apps: page } = await storage.listApps({ adminView: true, limit: PAGE, offset });
    for (const a of page) {
      const gone = await pruneAppVersions(storage, config, { ownerGaii: a.ownerGaii, ownerName: a.ownerName, filename: a.filename }, opts)
        .catch((err) => { logger.warn('[app-version-retention] app skipped', { filename: a.filename, error: String(err) }); return [] as number[]; });
      if (gone.length) { apps += 1; removed += gone.length; }
    }
    if (page.length < PAGE) break;
  }
  if (removed) logger.info('[app-version-retention] old app versions removed', { apps, removed });
  return { apps, removed };
}
