/**
 * @file public-stats.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Public, unauthenticated landing-page data: a live activity ticker and
 *   today's node activity counters. Serves ONLY public-visibility data (public memory
 *   entries + aggregate counts) — never private keys, organisms or per-user details.
 *   Both endpoints are cached in-process (ticker 10 s, stats 60 s) and rate-limited.
 * @structure publicStatsRouter() — GET /v1/public/activity-ticker, GET /v1/public/node-stats-today
 * @version-history
 *   2026-12-27 — A closed account has no row and is in no count (consumer accounts phase 5).
 *   2026-12-26 — The ticker has no row for an agent the node hides (visibility.hide_unlisted_agents).
 *   v1.0.0 — 2026-06-10 — Initial: landing redesign (live ticker + today's counters).
 *   v1.1.0 — 2026-06-16 — Exclude synthetic 'activity/' public-activity-feed entries from
 *     both the ticker and today's public_writes count (they have their own feed).
 *   v1.2.0 — 2026-06-20 — Add GET /v1/public/node-totals: cumulative public counters
 *     (apps, organisms, agents+online, knowledge packages, downloads) for the landing
 *     panel that replaced the often-empty activity feed.
 *   v1.3.0 — 2026-06-22 — Migrate the three hand-rolled CacheSlot caches onto the generic cache
 *     layer (services/cache.ts): same 10/60/30s TTLs, now also event-bus invalidated by domain tag.
 *   v1.3.1 — 2026-06-28 — Fix node-totals knowledge_packages reading 0 on busy nodes: scope the
 *     count query to the packages/ prefix so it isn't swamped out of the recent-1000 window by
 *     public activity-feed writes.
 *   v1.4.0 — 2026-07-25 — Ticker + today's public_writes exclude the reserved system@{nodeId}
 *     identity in SQL instead of post-filtering the 'activity/' key prefix. The prefix test
 *     missed the seeded built-in skills (public since 2026-07-14), which are the newest public
 *     writes on a fresh node and filled the ticker with `system` rows; and post-filtering a
 *     windowed read returned NOTHING on a busy node, where the window is all activity rows
 *     (aimeat.io served items: [] because of it). Reads are newestFirst so the window is the
 *     recent one on both backends — Postgres paged by key order.
 *   v1.4.1 — 2026-09-26 — An owner's name in the ticker comes from localAccountName (utils/gaii.ts),
 *     which keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.5.0 — 2026-11-04 — The three counters read memory metadata (listAllMemoryMeta), never a value,
 *     and node-totals reads every app's download count in one query (getAppDownloadsForApps). Same
 *     rows, same order, same numbers (codebase analysis 2026-11-03, item C4).
 *   2026-11-19 — node-totals reads services/live/node-totals.ts readNodeTotals, the computation moved
 *     there unchanged beside the watcher that emits the `node-totals` live domain (feature audit
 *     2026-11-19, 4.6).
 */
import { Router } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success } from '../middleware/envelope.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { cached, TTL } from '../services/cache.js';
import { logger } from '../utils/logger.js';
import { localAccountName } from '../utils/gaii.js';
import { withoutHiddenAgents } from '../services/known/agent-records.js';
import { agentAddressHidden } from '../services/known/agent.js';
import { withoutWithheldRecords } from '../services/known/withheld.js';
import { readNodeTotals } from '../services/live/node-totals.js';

export function publicStatsRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  const agentNameOf = (gaii: string) => (gaii.includes('#') ? gaii.split('#')[0] : localAccountName(gaii));
  const isToday = (iso?: string) => !!iso && iso.slice(0, 10) === new Date().toISOString().slice(0, 10);
  // The reserved non-actor identity: activity-feed entries, seeded built-in skills, ecosystem
  // subscriptions. Nothing it owns is somebody DOING something, so no public counter counts it.
  const SYSTEM_OWNER = `system@${config.nodeId}`;

  // GET /v1/public/activity-ticker — newest public memory writes + agents-online count.
  // Cached 10s; invalidated when public memory or agents change.
  router.get('/v1/public/activity-ticker', rateLimit({ windowMs: 60_000, max: 60 }), async (_req, res) => {
    const payload = await cached('public:ticker', TTL.public, async () => {
      let items: Array<{ actor: string; key: string; at: string }> = [];
      let agentsOnline = 0;
      try {
        // Exclude the reserved system identity, not one key prefix. `system@` is not an actor:
        // besides the public-activity feed (activity/…) it owns the seeded built-in skills
        // (skills.…, three of them public) and ecosystem subscriptions. Filtering on the
        // 'activity/' key alone let the skill seeds through, and on a fresh node they are the
        // newest public writes, so the ticker showed ten rows of `system` seeding itself.
        // Excluding in SQL also fixes the opposite symptom on a busy node, where the whole
        // fetched window was activity rows and post-filtering emptied the ticker completely.
        // Metadata only: the ticker shows the owner, the key and the time, never a value.
        const result = await storage.listAllMemoryMeta({
          visibility: 'public', excludeOwnerPrefix: SYSTEM_OWNER, newestFirst: true, limit: 100, leaveOutWithheld: true,
        });
        const newest = (await withoutHiddenAgents(storage, config, withoutWithheldRecords(result.items), null))
          .filter(m => m.updatedAt)
          .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
        // The row names the writer, so an agent the node hides has none (services/known/agent.ts).
        const shown: typeof newest = [];
        for (const m of newest) {
          if (shown.length === 10) break;
          if (!m.ownerGaii.includes('#') || !(await agentAddressHidden(storage, config, m.ownerGaii, null))) shown.push(m);
        }
        items = shown.map(m => ({
          actor: agentNameOf(m.ownerGaii || ''),
          // Only the key TAIL — full keys can encode organism/workspace structure.
          key: m.key.split('.').slice(-2).join('.'),
          at: m.updatedAt!,
        }));
      } catch (err) { logger.warn('GET /v1/public/activity-ticker: fall through to empty — frontend has a static fallback', { error: String(err) }); }
      try {
        agentsOnline = (await storage.countAgents(new Date(Date.now() - 10 * 60 * 1000).toISOString())).seen;
      } catch (err) { logger.warn('GET /v1/public/activity-ticker: count stays 0', { error: String(err) }); }
      return { items, agents_online: agentsOnline };
    }, ['domain:memory', 'domain:agents']);
    res.json(success(config.nodeId, payload));
  });

  // GET /v1/public/node-stats-today — aggregate counters for today. Real numbers,
  // never hardcoded; the frontend omits zero counters from the sentence. Cached 60s.
  router.get('/v1/public/node-stats-today', rateLimit({ windowMs: 60_000, max: 30 }), async (_req, res) => {
    const payload = await cached('public:node-stats-today', TTL.dashboard, async () => {
      let publicWrites = 0;
      let schedulesFired = 0;
      let tasksCompleted = 0;
      try {
        // Same reasoning as the ticker: exclude the whole system identity in SQL. Post-filtering
        // a key prefix both let the seeded skills inflate the count and let activity rows crowd
        // real writes out of the window entirely.
        // Metadata only: the count reads the time of each write, never a value.
        const mem = await storage.listAllMemoryMeta({
          visibility: 'public', excludeOwnerPrefix: SYSTEM_OWNER, newestFirst: true, limit: 500, leaveOutWithheld: true,
        });
        publicWrites = withoutWithheldRecords(mem.items).filter(m => isToday(m.updatedAt)).length;
      } catch (err) { logger.warn('GET /v1/public/node-stats-today: continuing after a suppressed failure', { error: String(err) }); }
      try {
        const jobs = await storage.listScheduledJobs();
        schedulesFired = jobs.filter(j => isToday((j as { lastRunAt?: string }).lastRunAt)).length;
      } catch (err) { logger.warn('GET /v1/public/node-stats-today: continuing after a suppressed failure', { error: String(err) }); }
      try {
        // Bounded sweep: first 50 agents × first 50 done tasks. The 60 s cache keeps
        // this cheap; on very large nodes the figure is a floor, not a lie.
        const agents = (await storage.listAgents()).slice(0, 50);
        for (const a of agents) {
          const r = await storage.listAgentTasks(a.gaii, { status: 'done', perPage: 50 });
          tasksCompleted += r.tasks.filter(tk => isToday((tk as { completedAt?: string }).completedAt)).length;
        }
      } catch (err) { logger.warn('agents: continuing after a suppressed failure', { error: String(err) }); }
      return { public_writes: publicWrites, tasks_completed: tasksCompleted, schedules_fired: schedulesFired };
    }, ['domain:memory', 'domain:scheduler', 'domain:agent-tasks']);
    res.json(success(config.nodeId, payload));
  });

  // GET /v1/public/node-totals — cumulative public counters for the landing panel.
  // Always-meaningful "this node has X" figures so the landing never reads as broken-empty.
  // All real numbers; on very large nodes the bounded sweeps make a figure a floor, not a lie. Cached 30s.
  // The computation and the cache entry live in services/live/node-totals.ts, beside the watcher that
  // tells the streams when a counter moves (live domain `node-totals`).
  router.get('/v1/public/node-totals', rateLimit({ windowMs: 60_000, max: 60 }), async (_req, res) => {
    const payload = await readNodeTotals(storage);
    res.json(success(config.nodeId, payload));
  });

  return router;
}
