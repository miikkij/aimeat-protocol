/**
 * @file src/services/app-space/overview.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's own space holds, part by part, for the Application data section of App
 *   Catalog and the operator's dialog on the Apps page (app space phase 4, Development
 *   doc-mxf77ak15bjx; decision `decision-app-space-phase-4-who-sees-app-data-an-organisation-view-las`):
 *   the keys grouped by their first segment, the files by their first folder, the row spaces, each
 *   with who reads it as the data map declares it (the draft side is read by builders only), its
 *   count, bytes and last change; and the space's use against its limits, its last read and write,
 *   and its unused mark.
 *
 *   WHO. Read by the app's owner, its builders by level (an organism's owners and admins among them)
 *   and the operator, whose read goes in the app's audit log, as the usage read is
 *   (access.ts act `usage`). A plain user does not read it.
 * @structure spaceOverview
 * @usage const view = await spaceOverview({ storage, config }, { caller, appId, side: 'live' });
 * @version-history
 *   v1.0.1 — 2026-12-29 — Answers `deleted` of the usage read too (security review portion 92).
 *   v1.0.0 — 2026-12-08 — Initial (app space phase 4).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { AppSpaceGroup } from '../../storage/types/app-space-stats.js';
import { appSpaceOwner } from '../../utils/app-id.js';
import { decideAppSpace, type AppSpaceAsk, type AppSpaceSide } from './access.js';
import { spaceUsageView } from './usage.js';
import { audienceOfPart, type AppSpaceAudience, type AppSpaceParts } from '../data-map-record/app-space-parts.js';
import { rowSpaceOf } from '../data-map-record/app-space-rows.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { SPACE_FILE_PREFIX, SPACE_KEY_PREFIX } from '../app-space-record/prefixes.js';

type Deps = { storage: Storage; config: AimeatConfig };

const view = (g: AppSpaceGroup, audience: AppSpaceAudience) => ({ name: g.name, audience, count: g.count, bytes: g.bytes, changed_at: g.changedAt });

export async function spaceOverview(deps: Deps, ask: Omit<AppSpaceAsk, 'act' | 'part'> & { side?: AppSpaceSide }) {
  const { storage } = deps;
  // The usage read decides who may read this and writes an operator's read in the app's audit log.
  const usage = await spaceUsageView(deps, ask);
  if (!usage.ok) return usage;
  const d = await decideAppSpace(deps, { ...ask, act: 'usage' });
  if (!d.ok) return d;
  const side: AppSpaceSide = ask.side === 'draft' ? 'draft' : 'live';
  const owner = appSpaceOwner(d.app.appId, side);
  const map = side === 'live' ? (await readAppDataMap(storage, d.app.ownerGhii, appDataMapId(d.app.filename))) as { space?: AppSpaceParts & { rows?: unknown } } | null : null;
  const space = map?.space ?? null;
  const [keys, files] = await Promise.all([storage.appSpaceKeyGroups(owner, SPACE_KEY_PREFIX), storage.appSpaceFileGroups(owner, SPACE_FILE_PREFIX)]);
  const rowStats = (await storage.appRowStats(d.app.appId)).filter(r => r.side === side);
  return {
    ok: true as const, app_id: d.app.appId, app: usage.app, side,
    usage: usage.usage, limits: usage.limits, deleted: usage.deleted, owner_usage: usage.owner_usage, shared_by: usage.shared_by,
    last_read_at: d.app.lastReadAt ?? null, last_write_at: d.app.lastWriteAt ?? null, unused_at: d.app.unusedAt ?? null,
    keys: keys.map(g => view(g, side === 'live' ? audienceOfPart(space, { kind: 'keys', path: `${g.name}.` }) : 'builders')),
    files: files.map(g => view(g, side === 'live' ? audienceOfPart(space, { kind: 'files', path: g.name ? `${g.name}/` : '' }) : 'builders')),
    rows: rowStats.map(r => {
      const decl = side === 'live' ? rowSpaceOf(space, r.space) : null;
      return {
        name: r.space, audience: decl?.audience ?? 'builders', append: decl?.append ?? null,
        one_per_user: decl?.onePerUser ?? false, keep: decl?.keep ?? null,
        count: r.rows, bytes: r.bytes, changed_at: r.lastWriteAt,
      };
    }),
  };
}
