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
 *   The records carry no person's data (error-reports.ts says what is taken out), so the operator's
 *   view shows nothing of a visitor; it names each app's owner, as the operator's app list does.
 * @structure APP_ITEMS · NODE_LIMIT · appErrorSummary · ownerAppErrorsOverview · nodeAppErrorsOverview
 * @usage const view = await ownerAppErrorsOverview(storage, config, ownerGhii);
 * @version-history
 *   v1.0.0 — 2026-12-21 — Initial (wish-appivirheisiin-selain-kirjautumistila-ja-lataamatta-j-neet-s).
 */
import type { MemoryRecord, Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountName } from '../../utils/gaii.js';
import { APP_ERRORS_PREFIX, type AppErrorItem } from './error-reports.js';

/** How many of an app's newest errors the overview carries. */
export const APP_ITEMS = 5;
/** How many apps the node's read takes, the most recently written first. */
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

/** One stored record as a summary, or null for a record that holds no error. */
export function appErrorSummary(rec: Pick<MemoryRecord, 'ownerGaii' | 'key' | 'value'>, config: Pick<AimeatConfig, 'baseUrl'>): AppErrorSummary | null {
  if (!rec.key.startsWith(APP_ERRORS_PREFIX)) return null;
  const v = rec.value && typeof rec.value === 'object' ? rec.value as { total?: unknown; items?: unknown } : null;
  const items = Array.isArray(v?.items) ? (v.items as AppErrorItem[]).filter(i => i && typeof i === 'object' && typeof i.last_seen === 'string') : [];
  if (!items.length) return null;
  const app = rec.key.slice(APP_ERRORS_PREFIX.length);
  const owner = localAccountName(rec.ownerGaii);
  const newest = [...items].sort((a, b) => (a.last_seen < b.last_seen ? 1 : -1));
  return {
    owner,
    app,
    total: typeof v?.total === 'number' ? v.total : items.reduce((n, i) => n + (Number(i.count) || 0), 0),
    distinct: items.length,
    last_seen: newest[0]!.last_seen,
    url: `${config.baseUrl.replace(/\/+$/, '')}/v1/appcat?app=${encodeURIComponent(`${owner}/${app}`)}&section=errors`,
    items: newest.slice(0, APP_ITEMS).map(({ stack: _stack, ...rest }) => rest),
  };
}

const byLastError = (a: AppErrorSummary, b: AppErrorSummary): number => ((a.last_seen ?? '') < (b.last_seen ?? '') ? 1 : -1);

/** Every app of one owner that has errors, the one that broke last first. */
export async function ownerAppErrorsOverview(storage: Storage, config: AimeatConfig, ownerGhii: string): Promise<{ apps: AppErrorSummary[]; total_apps: number }> {
  const recs = await storage.listMemory(ownerGhii, { prefix: APP_ERRORS_PREFIX });
  const apps = recs.map(r => appErrorSummary(r, config)).filter((s): s is AppErrorSummary => !!s).sort(byLastError);
  return { apps, total_apps: apps.length };
}

/** Every app of the node that has errors, the one that broke last first, from the NODE_LIMIT newest records. */
export async function nodeAppErrorsOverview(storage: Storage, config: AimeatConfig, limit = NODE_LIMIT): Promise<{ apps: AppErrorSummary[]; total_apps: number; records: number; truncated: boolean }> {
  const take = Math.max(1, Math.min(NODE_LIMIT, Math.floor(limit)));
  const page = await storage.listAllMemory({ prefix: APP_ERRORS_PREFIX, newestFirst: true, limit: take });
  // Only an owner's own record: an agent's namespace holds no app.
  const apps = page.items.filter(r => !r.ownerGaii.includes('#')).map(r => appErrorSummary(r, config)).filter((s): s is AppErrorSummary => !!s).sort(byLastError);
  return { apps, total_apps: apps.length, records: page.total, truncated: page.total > page.items.length };
}
