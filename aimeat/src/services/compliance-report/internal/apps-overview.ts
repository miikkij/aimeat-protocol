/**
 * @file src/services/compliance-report/internal/apps-overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Every app on the node in one line each, for the operator's report: who can see its
 *   personal data (compliance-app-reach.ts), whether it uses AI, the Annex III area its map points
 *   to, and whether the publish check found that it shows people an AI label.
 *
 *   WHY IT EXISTS. The report printed an app wherever a gap named it: as an AI use, then again in
 *   three or four gap tables. On aimeat.io (195 apps, 2026-10-29) that was more than 180 pages, and
 *   no page said the one thing a reader wants first: which apps let someone other than their user see
 *   personal data. This list is that page; the gaps keep the detail.
 * @structure ComplianceAppRow · appsOverview()
 * @usage const { apps, by_reach } = await appsOverview({ storage, config });
 * @version-history
 *   v1.2.0 — 2026-12-24 — Every app is listed, not the first 1000, and an app that cannot be read keeps a
 *     line marked `unread` (app-scan.ts; security review portion 52, F-1b810a1210, F-69c6e23fb5).
 *   v1.1.0 — 2026-12-08 — A row names the organism an app belongs to (`organism`), the owner being its
 *     responsible person (app space phase 3b).
 *   v1.0.2 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead of a regex of this file's own; no change in behaviour.
 *   v1.0.1 — 2026-11-05 — Moved unchanged from src/services/compliance-apps-overview.ts to src/services/compliance-report/internal/apps-overview.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.0.0 — 2026-10-29 — Initial.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { eachApp, scanApps, type ScannedApp } from '../../compliance/app-scan.js';
import { readAppDataMap } from '../../data-map/data-map-store.js';
import { appAiSignals } from '../../data-map-record/app-signals.js';
import { appReach, REACH_ORDER, type AppReach } from '../../compliance/app-reach.js';
import { appDataMapId } from '../../app-record/app-ref.js';

export interface ComplianceAppRow {
  /** `owner/filename.html`. */
  app: string;
  /** The app's owner; for an organism's app, its responsible person. */
  owner: string;
  /** The organism the app belongs to, which answers for it; null for a personal app. */
  organism: { id: string; name: string } | null;
  title: string;
  reach: AppReach;
  /** The map marks a row personal that someone other than the app's user, or the user, keeps on the node. */
  personal: boolean;
  /** The app has a data map. */
  has_map: boolean;
  /** The app's records could not be read, so every other field but its name and owner is unsaid. */
  unread?: true;
  uses_ai: boolean;
  /** The Annex III area the map points to, or null. */
  annex3: string | null;
  /**
   * For an app that uses AI: the publish check found that it shows people an AI label (`true`), found
   * none (`false`), or recorded nothing (`null`). Null for an app that uses no AI.
   */
  tells_ai: boolean | null;
  /**
   * The regulated data domains its personal data falls in, stated or read from the map's words.
   * Such an app needs a record of processing even when only its user sees the data.
   */
  domains: string[];
  /** The key families someone other than the app's user can see, with who (no `self` rows). */
  rows: Array<{ what: string; reach: AppReach; personal: 'yes' | 'unstated' }>;
}

/** Every app, parked and hidden ones included, sorted by reach (widest first) and then by name. */
export async function appsOverview(deps: { storage: Storage; config: AimeatConfig }): Promise<{
  apps: ComplianceAppRow[]; by_reach: Record<AppReach, number>;
}> {
  const { storage, config } = deps;
  const organisms = new Map<string, { id: string; name: string } | null>();
  const readRow = async ({ app: a, owner, ownerGhii, ref }: ScannedApp): Promise<ComplianceAppRow> => {
    const map = await readAppDataMap(storage, ownerGhii, appDataMapId(a.filename));
    const organismId = (await storage.getAppIdentityByApp(ownerGhii, a.filename))?.organismId ?? null;
    if (organismId && !organisms.has(organismId)) {
      const o = await storage.getOrganism(organismId);
      organisms.set(organismId, o ? { id: o.id, name: o.name || o.id } : null);
    }
    const reach = appReach(map);
    const posture = a.manifest?.aiPosture;
    const ai = appAiSignals(map, posture);
    return {
      app: ref,
      owner,
      organism: organismId ? organisms.get(organismId) ?? null : null,
      title: a.manifest?.name || appDataMapId(a.filename),
      reach: reach.reach,
      personal: reach.personal,
      has_map: reach.hasMap,
      uses_ai: ai.usesAi,
      annex3: ai.annex3?.area ?? null,
      tells_ai: !ai.usesAi ? null
        : posture ? Boolean(posture.discloses || posture.disclosureCallFound) : null,
      domains: [...new Set(ai.domains.map(d => d.domain))],
      rows: reach.rows.filter(r => r.reach !== 'self').slice(0, 30),
    };
  };
  // An app that cannot be read keeps its line, with nothing said about its data: `unknown`, never "none".
  const rows = await eachApp<ComplianceAppRow>(await scanApps(storage, config), 'the apps overview', readRow, ({ app: a, owner, ref }) => ({
    app: ref, owner, organism: null, title: a.manifest?.name || appDataMapId(a.filename),
    reach: 'unknown', personal: false, has_map: false, unread: true, uses_ai: false, annex3: null, tells_ai: null, domains: [], rows: [],
  }));
  const rank = (r: AppReach) => REACH_ORDER.length - REACH_ORDER.indexOf(r);
  rows.sort((x, y) => rank(x.reach) - rank(y.reach) || x.title.localeCompare(y.title));
  const by_reach = Object.fromEntries(REACH_ORDER.map(r => [r, 0])) as Record<AppReach, number>;
  for (const r of rows) by_reach[r.reach]++;
  return { apps: rows, by_reach };
}
