/**
 * @file src/services/compliance/internal/app-scan.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node's apps as the compliance reads walk them: every app, one failure kept to its
 *   own app, and the one rule for which app a reference in the use-case register names.
 *
 *   EVERY APP. Each reader asked for the first 1000 apps and compared nothing with the total, so on a
 *   node with more apps the oldest ones were missing from the report and nothing said so. scanApps
 *   reads page after page until the list ends. The first page has the options every reader has always
 *   used, so the reads a report makes ahead (report-reads.ts) still answer it.
 *
 *   ONE APP'S FAILURE. A map is a record its owner writes. An app whose records cannot be read is
 *   reported as that, and the other apps keep their answers.
 *
 *   WHICH APP A REFERENCE NAMES. The register stores `owner/filename`. The exact name comes first; a
 *   name without its extension, or in other letter case, stands for an app only when no app of the
 *   owner has exactly that name (services/app/app-ref.ts THE RULE, and usecase-app-removal.ts, which
 *   applies the same to a deleted app). Three readers each had a rule of their own, so one entry
 *   counted as registered in one gap and as missing in another.
 * @structure ScannedApp · scanApps() · eachApp() · appsNamed()
 * @usage
 *   const apps = await scanApps(storage, config);
 *   const rows = await eachApp(apps, 'the apps overview', readRow, a => unreadRow(a));
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, F-1b810a1210, F-69c6e23fb5 and coherence C6).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { AppSummaryRecord } from '../../../storage/types/apps.js';
import { appFilenameCandidates, appOwnerName, splitAppRef } from '../../app/app-ref.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';

/** How many apps one page of the scan asks for. */
export const APP_PAGE = 1000;

export interface ScannedApp {
  app: AppSummaryRecord;
  /** The owner's account name. */
  owner: string;
  /** `owner@node`. */
  ownerGhii: string;
  /** `owner/filename`. */
  ref: string;
}

/** Every app of the node, parked and hidden ones included, or every app of one owner. An app with no owner is left out. */
export async function scanApps(
  storage: Pick<Storage, 'listApps'>, config: Pick<AimeatConfig, 'nodeId'>, opts: { ownerGhii?: string } = {},
): Promise<ScannedApp[]> {
  // An app published while the pages are read moves the later ones by a place: each app counts once.
  const out = new Map<string, ScannedApp>();
  for (let offset = 0; ; offset += APP_PAGE) {
    const { apps } = await storage.listApps({ adminView: true, limit: APP_PAGE, ...(offset ? { offset } : {}) });
    for (const app of apps) {
      const owner = localAccountName(app.ownerName ?? app.ownerGaii ?? '');
      const ownerGhii = `${owner}@${config.nodeId}`;
      if (!owner || (opts.ownerGhii && ownerGhii !== opts.ownerGhii)) continue;
      const ref = `${owner}/${app.filename}`;
      if (!out.has(ref)) out.set(ref, { app, owner, ownerGhii, ref });
    }
    if (apps.length < APP_PAGE) return [...out.values()];
  }
}

/** Read one answer per app, in the order given. An app whose read fails is logged and answered by `failed`. */
export async function eachApp<T>(
  apps: readonly ScannedApp[], what: string, read: (a: ScannedApp) => Promise<T>, failed: (a: ScannedApp) => T,
): Promise<T[]> {
  const out: T[] = [];
  for (const a of apps) {
    try {
      out.push(await read(a));
    } catch (err) {
      logger.warn('compliance: one app could not be read', { app: a.ref, reading: what, error: String(err) });
      out.push(failed(a));
    }
  }
  return out;
}

/**
 * Which installed app each reference names: reference to `owner/filename`. A reference that names no
 * installed app, or that could mean two, is not in the answer.
 */
export function appsNamed(refs: Iterable<string>, installed: Iterable<string>): Map<string, string> {
  const exact = new Set(installed);
  const byFolded = new Map<string, string[]>();
  for (const ref of exact) byFolded.set(ref.toLowerCase(), [...(byFolded.get(ref.toLowerCase()) ?? []), ref]);
  const out = new Map<string, string>();
  for (const ref of refs) {
    const { owner, name } = splitAppRef(ref);
    if (!owner) continue;
    const names = appFilenameCandidates(name).map(n => `${appOwnerName(owner)}/${n}`);
    const hit = names.find(n => exact.has(n))
      ?? names.map(n => byFolded.get(n.toLowerCase()) ?? []).find(list => list.length === 1)?.[0];
    if (hit) out.set(ref, hit);
  }
  return out;
}
