/**
 * @file src/services/app/error-overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The uncaught page errors of many apps in one read (error-reports.ts keeps one record
 *   per app): every app of one owner that has errors, for the owner (`GET /v1/apps/errors` without a
 *   filename, `aimeat_app_manage` action `errors` without one, the box over Your apps), and every app
 *   of the node that has errors, for the operator (`GET /v1/admin/app-errors`,
 *   `aimeat_admin_app_errors`, the Applications page). Each app comes with its counts, when its last
 *   error was seen, and its newest errors without their stacks; the app's own read has the stacks.
 *
 *   WHERE IT BREAKS FIRST. Apps are ordered by their last error, newest first, so the app that broke
 *   a minute ago heads the list whatever its name; inside an app, the errors are newest first too.
 *
 *   SIZE. One record holds at most MAX_KINDS errors of about a kilobyte each. The owner's read loads
 *   their own records, one per app with errors. The node's read takes the most recently written
 *   NODE_LIMIT records (listAllMemory newestFirst), and says when there were more.
 *
 *   THE OPERATOR'S LIST differs from the owner's in two ways (Jouni, 2026-12-23). An app the operator
 *   marked as looked at (error-review.ts) is left out until an error is seen after the mark, and then
 *   shows only the errors seen after it; `reviewed_apps` counts the ones left out. And the errors only
 *   robots met are under `robots`, apart from the errors a person's browser met, which are `items`.
 *
 *   The records carry no person's data (error-reports.ts says what is taken out), so the operator's
 *   view shows nothing of a visitor; it names each app's owner, as the operator's app list does.
 * @structure APP_ITEMS · NODE_LIMIT · appErrorSummary · operatorSummary · ownerAppErrorsOverview · nodeAppErrorsOverview
 * @usage const view = await ownerAppErrorsOverview(storage, config, ownerGhii);
 * @version-history
 *   2026-12-30 — A stored record is read with parseRecord (error-reports.ts), so one of a wrong shape stops
 *     neither list (security review portion 98, V2-7).
 *   v1.1.0 — 2026-12-23 — The operator's list leaves out what was marked as looked at and puts robots'
 *     errors apart; errors older than 30 days are in neither list.
 *   v1.0.0 — 2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountName } from '../../utils/gaii.js';
import { objectValue, wholeValue } from '../../utils/stored-value.js';
import { APP_ERRORS_PREFIX, dropOld, isRobotLabel, parseRecord, type AppErrorItem } from './error-reports.js';

/** How many of an app's newest errors the overview carries. */
export const APP_ITEMS = 5;
/** How many error records the node's read takes, the most recently written first, and the most apps it answers. */
export const NODE_LIMIT = 200;

/** One app in the overview. */
export interface AppErrorSummary {
  owner: string;
  app: string;
  total: number;
  distinct: number;
  last_seen: string | null;
  /** The app's errors section in the App Catalog (the owner's own page). */
  url: string;
  items: Array<Omit<AppErrorItem, 'stack'>>;
}

/** One app in the operator's list: `total`, `distinct` and `items` are what people's browsers met, `robots` what only robots met. */
export interface OperatorAppErrors extends AppErrorSummary {
  robots: { total: number; distinct: number; last_seen: string | null; items: AppErrorSummary['items'] };
}

type StoredErrors = Pick<MemoryRecord, 'ownerGaii' | 'key' | 'value'>;

const reportsOf = (items: AppErrorItem[]): number => items.reduce((n, i) => n + (Number(i.count) || 0), 0);
const newestFirst = (items: AppErrorItem[]): AppErrorItem[] => [...items].sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
const withoutStacks = (items: AppErrorItem[]): AppErrorSummary['items'] => items.slice(0, APP_ITEMS).map(({ stack: _stack, ...rest }) => rest);

/** The errors a stored record holds that are not past their age, with their total. */
function heldErrors(rec: StoredErrors): { total: number; items: AppErrorItem[]; reviewedAt: string | null } {
  const { items, reviewed_at: reviewedAt = null } = parseRecord(rec.key.slice(APP_ERRORS_PREFIX.length))(rec.value);
  // A record without a total answers the sum of its errors.
  const kept = dropOld({ total: wholeValue(objectValue(rec.value)?.total) ?? reportsOf(items), items });
  return { ...kept, reviewedAt };
}

/** Whether every browser an error was counted in is a robot's. An error from before the browsers were counted is a person's. */
function onlyRobots(item: AppErrorItem): boolean {
  const labels = Object.keys(item.browsers ?? {});
  return labels.length > 0 && labels.every(isRobotLabel);
}

/** One stored record for the operator: null with no error, 'reviewed' when no error was seen after the operator's mark. */
export function operatorSummary(rec: StoredErrors, config: Pick<AimeatConfig, 'baseUrl'>): OperatorAppErrors | 'reviewed' | null {
  const base = appErrorSummary(rec, config);
  if (!base) return null;
  const { items, reviewedAt } = heldErrors(rec);
  const open = newestFirst(reviewedAt ? items.filter(i => i.last_seen > reviewedAt) : items);
  if (!open.length) return 'reviewed';
  const people = open.filter(i => !onlyRobots(i));
  const robots = open.filter(onlyRobots);
  return {
    ...base,
    total: reportsOf(people),
    distinct: people.length,
    last_seen: open[0]!.last_seen,
    items: withoutStacks(people),
    robots: { total: reportsOf(robots), distinct: robots.length, last_seen: robots[0]?.last_seen ?? null, items: withoutStacks(robots) },
  };
}

/** One stored record as a summary, or null for a record that holds no error. */
export function appErrorSummary(rec: StoredErrors, config: Pick<AimeatConfig, 'baseUrl'>): AppErrorSummary | null {
  if (!rec.key.startsWith(APP_ERRORS_PREFIX)) return null;
  const { total, items } = heldErrors(rec);
  if (!items.length) return null;
  const app = rec.key.slice(APP_ERRORS_PREFIX.length);
  const owner = localAccountName(rec.ownerGaii);
  const newest = newestFirst(items);
  return {
    owner,
    app,
    total,
    distinct: items.length,
    last_seen: newest[0]!.last_seen,
    url: `${config.baseUrl.replace(/\/+$/, '')}/v1/appcat?app=${encodeURIComponent(`${owner}/${app}`)}&section=errors`,
    items: withoutStacks(newest),
  };
}

const byLastError = (a: AppErrorSummary, b: AppErrorSummary): number => ((a.last_seen ?? '') < (b.last_seen ?? '') ? 1 : -1);

/** Every app of one owner that has errors, the one that broke last first. */
export async function ownerAppErrorsOverview(storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<{ apps: AppErrorSummary[]; total_apps: number }> {
  const recs = await storage.listMemory(ownerGhii, { prefix: APP_ERRORS_PREFIX });
  const apps = recs.map(r => appErrorSummary(r, config)).filter((s): s is AppErrorSummary => !!s).sort(byLastError);
  return { apps, total_apps: apps.length };
}

/** Every app of the node that has errors the operator has not marked as looked at, the one that broke last first, from the NODE_LIMIT newest records; `limit` answers fewer apps, counted after the marked ones are left out. */
export async function nodeAppErrorsOverview(storage: Storage, config: AimeatConfig, limit = NODE_LIMIT): Promise<{ apps: OperatorAppErrors[]; total_apps: number; reviewed_apps: number; records: number; truncated: boolean }> {
  const take = Math.max(1, Math.min(NODE_LIMIT, Math.floor(limit)));
  const page = await storage.listAllMemory({ prefix: APP_ERRORS_PREFIX, newestFirst: true, limit: NODE_LIMIT });
  // Only an owner's own record: an agent's namespace holds no app.
  const all = page.items.filter(r => !r.ownerGaii.includes('#')).map(r => operatorSummary(r, config));
  const apps = all.filter((s): s is OperatorAppErrors => !!s && s !== 'reviewed').sort(byLastError);
  return {
    apps: apps.slice(0, take), total_apps: apps.length, reviewed_apps: all.filter(s => s === 'reviewed').length,
    records: page.total, truncated: page.total > page.items.length || apps.length > take,
  };
}
