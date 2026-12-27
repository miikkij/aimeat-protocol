/**
 * @file src/routes/admin/storage-stats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Operator storage-growth telemetry for the admin Database tab. Serves the LIVE per-table
 *   row counts (so the current picture is always fresh) plus the recent hourly snapshots captured by the
 *   `storage-stats-snapshot` core job, from which the frontend derives per-table growth over time. The
 *   per-table count is backend-specific (pg_stat estimate on Postgres, count(*) on SQLite, collection
 *   counts on Mongo) — this route only reads the generic Storage surface. Operator-only.
 * @version-history
 *   v1.3.0 -- 2026-12-22 -- `over_quota`: the accounts past their memory or file quota
 *     (services/quota/over-quota.ts; Jouni, 2026-12-22).
 *   v1.2.0 -- 2026-10-05 -- The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2).
 *   v1.1.0 -- 2026-07-16 -- current gains memoryVersionRows + memoryArchivedRows (memory-table
 *     composition: workspace `.version.N` history + archived rows — the invisible inflators).
 *   v1.0.0 -- 2026-07-16 -- Initial: GET /v1/admin/storage-stats (live counts + snapshot timeline).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { accountsOverQuota } from '../../services/quota/over-quota.js';

export function adminStorageStatsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  // GET /v1/admin/storage-stats?limit=168 — live counts + recent snapshots (newest first).
  router.get('/v1/admin/storage-stats', requireAuth(), requireOperator(storage), async (req, res) => {
    const limit = Math.min(Math.max(parseInt((req.query.limit as string) || '168', 10) || 168, 1), 1000);
    try {
      const [counts, snapshots, memory, overQuota] = await Promise.all([
        storage.getTableRowCounts(),
        storage.listStorageStatsSnapshots({ limit }),
        // Composition of the memory table: `.version.N` workspace history + archived rows — the two
        // invisible inflators the retention window / archive flags produce.
        storage.getMemoryRowBreakdown(),
        // Who is past their memory or file quota: a write that adds is refused for them.
        accountsOverQuota(storage, config),
      ]);
      const totalRows = Object.values(counts).reduce((a, b) => a + b, 0);
      res.json(success(config.nodeId, {
        current: {
          capturedAt: new Date().toISOString(), counts, totalRows, tableCount: Object.keys(counts).length,
          memoryVersionRows: memory.versionRows, memoryArchivedRows: memory.archivedRows,
        },
        snapshots,   // newest first: [{ id, capturedAt, counts, totalRows }]
        over_quota: overQuota,
      }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'STORAGE_STATS_FAILED', `Could not read storage stats: ${(err as Error).message}`));
    }
  });

  // POST /v1/admin/storage-stats/snapshot — capture one snapshot now (the hourly job also does this).
  router.post('/v1/admin/storage-stats/snapshot', requireAuth(), requireOperator(storage), async (_req, res) => {
    try {
      const { runStorageStatsSnapshotJob } = await import('../../services/core-jobs/core-jobs.js');
      await runStorageStatsSnapshotJob(storage);
      const [latest] = await storage.listStorageStatsSnapshots({ limit: 1 });
      res.json(success(config.nodeId, { captured: latest ?? null }));
    } catch (err) {
      res.status(500).json(error(config.nodeId, 'STORAGE_STATS_FAILED', `Could not capture snapshot: ${(err as Error).message}`));
    }
  });

  return router;
}
