/**
 * @file src/services/app-space/usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What an app's own space holds and what it may hold, for its owner, its co-developers
 *   and the operator: keys, files and bytes of the app (both sides together, as the quota counts
 *   them), every app space of the owner together, and the limits the operator set.
 * @structure spaceUsageView(deps, ask)
 * @usage const view = await spaceUsageView({ storage, config }, { caller, appId });
 * @version-history
 *   v1.3.0 — 2026-12-29 — `deleted`: the deleted keys the node still keeps, and how many and how long
 *     (security review portion 92).
 *   v1.2.0 — 2026-12-08 — An organism's app reads the organism's shared ceiling in `owner_usage` and
 *     `owner_bytes`, and `shared_by` says whose (app space phase 3b).
 *   v1.1.0 — 2026-12-08 — The rows: their count and bytes, each row space that holds rows, and the row limits.
 *   v1.0.0 — 2026-12-08 — Initial (wish-sovelluksen-oma-tila-muisti-tiedostot-ja-rivit-ilman-laajenn).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { decideAppSpace, type AppSpaceAsk } from './access.js';
import { appSpaceUsage, sharedAppSpaceUsage } from '../quota/app-space.js';
import { recordSpaceOperatorRead } from './audit.js';
import { deletedKeysLimits, SPACE_KEY_PREFIX } from './memory.js';
import { appSpaceOwner } from '../../utils/app-id.js';

const MB = 1024 * 1024;

export async function spaceUsageView(
  deps: { storage: Storage; config: AimeatConfig }, ask: Omit<AppSpaceAsk, 'act' | 'part'>,
): Promise<{
  ok: true; app_id: string; app: string;
  usage: { keys: number; files: number; rows: number; bytes: number; memory_bytes: number; file_bytes: number; row_bytes: number };
  limits: {
    app_bytes: number; app_keys: number; owner_bytes: number; file_bytes: number; value_bytes: number;
    rows_per_space: number; rows_per_minute: number; row_bytes: number;
  };
  /** Each row space that holds rows, per side. */
  row_spaces: Array<{ side: string; space: string; rows: number; bytes: number; last_write_at: string | null }>;
  /**
   * The keys deleted from each side that the node still keeps, and the most of them it keeps a side: past
   * `max_keys` or `max_bytes` the oldest go for good, and after `kept_days` each one does. They count in no quota.
   */
  deleted: {
    live: { keys: number; bytes: number }; draft: { keys: number; bytes: number };
    max_keys: number; max_bytes: number; kept_days: number;
  };
  owner_usage: { bytes: number };
  /** Whose shared ceiling `owner_usage` and `limits.owner_bytes` are: the owner's, or the organism's the app is bound to. */
  shared_by: { kind: 'owner' | 'organism'; organism_id?: string; setting: string };
} | { ok: false; status: number; code: string; message: string }> {
  const d = await decideAppSpace(deps, { ...ask, act: 'usage' });
  if (!d.ok) return d;
  if (d.operatorRead) await recordSpaceOperatorRead(deps.storage, d.app, ask.caller.principal);
  const { config } = deps;
  const { appId } = d.app;
  const deletedOn = (side: 'live' | 'draft') => deps.storage.sumBinnedMemory(appSpaceOwner(appId, side), SPACE_KEY_PREFIX);
  const [u, owner, stats, live, draft] = await Promise.all([
    appSpaceUsage(deps.storage, appId), sharedAppSpaceUsage(config, deps.storage, d.app), deps.storage.appRowStats(appId),
    deletedOn('live'), deletedOn('draft'),
  ]);
  const kept = deletedKeysLimits(config);
  return {
    ok: true, app_id: d.app.appId, app: `${d.app.ownerName}/${d.app.filename}`,
    usage: {
      keys: u.keys, files: u.files, rows: u.rows, bytes: u.bytes, memory_bytes: u.memoryBytes, file_bytes: u.fileBytes, row_bytes: u.rowBytes,
    },
    limits: {
      app_bytes: config.appSpaceQuotaMb * MB, app_keys: config.appSpaceMaxKeys, owner_bytes: owner.quotaBytes,
      file_bytes: config.storageMaxFileSizeMb * MB, value_bytes: config.memoryMaxValueSizeKb * 1024,
      rows_per_space: config.appSpaceMaxRows, rows_per_minute: config.appSpaceRowsPerMinute, row_bytes: config.wsRowsMaxRowKb * 1024,
    },
    row_spaces: stats.map(s => ({ side: s.side, space: s.space, rows: s.rows, bytes: s.bytes, last_write_at: s.lastWriteAt })),
    deleted: { live, draft, max_keys: kept.maxKeys, max_bytes: kept.maxBytes, kept_days: config.memoryDeleteGraceDays },
    owner_usage: { bytes: owner.bytes },
    shared_by: owner.organismId
      ? { kind: 'organism', organism_id: owner.organismId, setting: owner.setting }
      : { kind: 'owner', setting: owner.setting },
  };
}
