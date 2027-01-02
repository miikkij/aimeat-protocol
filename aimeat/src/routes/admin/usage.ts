/**
 * @file src/routes/admin/usage.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's cross-owner usage surface: node-wide reports off the precomputed
 *   layer, a per-owner drill, the raw call list, and the two maintenance actions (rebuild a rollup
 *   range, prune the archive). Design: docs/internal/telemetria/02-design.md
 *
 *   WHY THE OPERATOR SEES PER-USER DETAIL AT ALL. The operator carries liability for what happens
 *   on this node, so anything that can become a legal matter has to be visible to them. That is a
 *   decision about consequences, not about convenience, and it is why this router exposes the raw
 *   call level rather than only aggregates.
 *
 *   AND WHY LOOKING IS ITSELF AN EVENT. GET /v1/admin/usage/calls writes a UsageCall of its own —
 *   surface 'operator', the inspected owner as the counterparty — which folds into the same rollups
 *   as everything else. So an owner can see that their activity was inspected, and the operator's
 *   access history is a first-class record instead of a line in a log file that rotates. No new
 *   table for it: the same fact in the same stream is the whole reason there is one stream.
 * @structure
 *   - GET  /v1/admin/usage/summary        -- any node report, or one owner's slice of it
 *   - GET  /v1/admin/usage/calls          -- raw call rows (audited); ?days=; with surface=mcp-remote also `gateway`
 *   - GET  /v1/admin/usage/status         -- fold freshness + hot-window settings
 *   - GET  /v1/admin/usage/page           -- the Usage page in one read, by whose money it is
 *   - GET  /v1/admin/usage/keys           -- what the PROVIDER says the operator's own keys spent
 *   - POST /v1/admin/usage/rollup/rebuild -- clear a bucket range and re-fold it
 *   - POST /v1/admin/usage/archive/prune  -- destroy archived rows before an explicit date
 * @usage
 *   import { adminUsageRouter } from './routes/admin/usage.js';
 *   app.use(adminUsageRouter(config, storage));
 * @version-history
 *   v1.7.2 — 2027-01-02 — The archive prune takes only a day that exists: the timestamps are compared as
 *     text, so 2026-13-01 covered every row of 2026.
 *   v1.7.1 — 2026-12-30 — /summary passes the config, which the value report asks a workspace's read gate with.
 *   v1.6.2 — 2026-12-22 — /house: a call an agent reports is under `own`, never under `node`
 *     (services/usage-read/key-scope.ts; security review portion 31).
 *   v1.7.0 — 2026-12-23 — The audit row of /calls names the person behind ?actor=, a summary of one person
 *     writes the same row, and the archive prune and the rollup rebuild write who ran them (security
 *     review portion 45, F-1639105c76, F-6e1a27491e).
 *   v1.6.1 — 2026-12-07 — /calls ?app_id= takes `owner/name` without `.html` (wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.6.0 — 2026-12-06 — GET /v1/admin/usage/calls takes ?days=, reads its rows through
 *     services/usage/calls-read.ts, and with surface=mcp-remote answers the gateway's view as
 *     `gateway`, made of the same one read (it replaces GET /v1/mcp-servers/node/calls).
 *   v1.5.0 — 2026-11-14 — The summary route's argument handling moved to services/value/usage-summary.ts,
 *     unchanged, so aimeat_admin_usage reads the same reports with the same validation.
 *   v1.4.1 — 2026-11-01 — free_fallback_model is null in eu-only (ai.region_mode), where the free router does not run.
 *   v1.4.0 — 2026-10-25 — The hot window and the hour-rollup window come from the config
 *     (usage.hot_days, usage.hour_rollup_days), so the admin Config tab shows and changes them.
 *   v1.3.0 — 2026-10-05 — The operator routes ask requireOperator (askOperator with operator:admin), so the operator's agent holding operator:admin passes as on MCP (secaudit 2026-10, C2). The raw-calls audit row names the calling agent as the actor when an agent reads.
 *   v1.2.0 — 2026-10-02 — chat_agent.metered_here is true on the node route (no shared chat key).
 *   v1.1.0 — 2026-09-12 — The Usage page's own read, and the one route that asks the provider what
 *     the operator's own keys have spent. The chat agent's key is spent by a child process and no
 *     figure this node counts had ever included a cent of it.
 *   v1.0.0 — 2026-08-14 — Initial: the operator usage surface.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../../config.js';
import type { Storage, UsageSurface, UsageOutcome, UsageCallRecord } from '../../storage/interface.js';
import { requireAuth, requireOperator } from '../../auth/middleware.js';
import { success, error } from '../../middleware/envelope.js';
import { resolveIdentity, ownerGhiiOf } from '../../utils/gaii.js';
import {
  NODE_REPORTS, OWNER_REPORTS, usageComputedThrough, dayNDaysAgo,
} from '../../services/usage/usage-read.js';
import { readUsageSummary } from '../../services/value/usage-summary.js';
import { rebuildUsageRollup } from '../../services/usage/rollup-engine.js';
import { readUsageCalls, recordOperatorCallsRead } from '../../services/usage/calls-read.js';
import { resolveOwnerAppRef } from '../../services/app-record/app-ref.js';
import { nodeGatewayView, type NodeGatewayView } from '../../services/mcp-client/gateway-view.js';
import { buildUsagePage } from '../../services/usage/page.js';
import { chatUsesSharedKey } from '../../services/ai-record/chat-shared-key.js';
import { isRealDay } from '../../services/finance/business-day.js';
import { freeModelOf } from '../../services/ai/openrouter-region.js';
import { nodeOpenRouterKey } from '../../services/ai/node-openrouter-key.js';
import { logger } from '../../utils/logger.js';
import { operatorTrail } from './operator-trail.js';

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function adminUsageRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const trail = operatorTrail(config, storage);

  // ── GET /v1/admin/usage/summary ── node-wide, or scoped to one owner.
  //
  // `owner` is what makes this two endpoints in one: absent, it reads a cross-owner cut; present,
  // it reads the owner-scoped cut for that person. The operator role is the gate on BOTH — there is
  // no shape of this request a non-operator can reach.
  router.get('/v1/admin/usage/summary',
    requireAuth(), requireOperator(storage),
    async (req: Request, res: Response) => {
      // The argument handling is services/value/usage-summary.ts, which aimeat_admin_usage calls too.
      const q = (name: string) => typeof req.query[name] === 'string' ? req.query[name] as string : undefined;
      const result = await readUsageSummary(storage, config, resolveIdentity(req.auth!, config.nodeId), {
        report: q('report'), owner: q('owner'), from: q('from'), to: q('to'),
        grain: q('grain'), series: q('series'), limit: q('limit'),
      });
      if (!result.ok) return res.status(400).json(error(config.nodeId, result.code, result.message));
      res.json(success(config.nodeId, result.data, [
        { description: 'Raw calls behind these numbers', method: 'GET', url: '/v1/admin/usage/calls' },
        { description: 'How fresh the serving layer is', method: 'GET', url: '/v1/admin/usage/status' },
      ]));
    });

  // ── GET /v1/admin/usage/reports ── what may be asked for, in both scopes.
  router.get('/v1/admin/usage/reports',
    requireAuth(), requireOperator(storage),
    (_req: Request, res: Response) => {
      res.json(success(config.nodeId, {
        node: Object.keys(NODE_REPORTS),
        per_owner: Object.keys(OWNER_REPORTS),
        note: 'Pass ?owner=<name|ghii> to read a per_owner report for one person; omit it for a node report.',
      }));
    });

  // ── GET /v1/admin/usage/calls ── the raw drill. Audited, because this is where an operator reads
  // one identifiable person's activity.
  router.get('/v1/admin/usage/calls',
    requireAuth(), requireOperator(storage),
    async (req: Request, res: Response) => {
      const ownerParam = typeof req.query.owner === 'string' && req.query.owner ? req.query.owner : '';
      const ownerGhii = ownerParam
        ? (ownerParam.includes('@') ? ownerParam : `${ownerParam}@${config.nodeId}`)
        : undefined;
      const filter = {
        ownerGhii,
        actorGaii: typeof req.query.actor === 'string' ? req.query.actor : undefined,
        surface: typeof req.query.surface === 'string' ? req.query.surface as UsageSurface : undefined,
        // The rows carry the stored `owner/filename`; `alice/shop` finds `alice/shop.html` (services/app-record/app-ref.ts).
        appId: typeof req.query.app_id === 'string' ? await resolveOwnerAppRef(storage, req.query.app_id) : undefined,
        outcome: typeof req.query.outcome === 'string' ? req.query.outcome as UsageOutcome : undefined,
        from: typeof req.query.from === 'string' ? req.query.from : undefined,
        to: typeof req.query.to === 'string' ? req.query.to : undefined,
        limit: Number(req.query.limit) || 200,
      };

      // `days`: the window ends now and began that many days ago, when `from` is not given.
      const days = Number(req.query.days);
      if (!filter.from && Number.isFinite(days) && days > 0) filter.from = new Date(Date.now() - Math.min(days, 90) * 86_400_000).toISOString();
      const max = Math.min(Math.max(filter.limit, 1), 2000);

      // Reader and writer share a process, so a call made seconds ago is shown rather than made to
      // wait out a flush interval (services/usage/calls-read.ts). An operator who cannot see the event
      // they are investigating reasonably concludes the system is not recording it.
      // The calls passed to attached MCP servers are also answered as the gateway's view (`gateway`:
      // the settings, the counts, the reasons; services/mcp-client/gateway-view.ts), made of the same
      // one read of the rows: the operator's Security page and aimeat_mcp_registry_list read it here.
      let calls: UsageCallRecord[];
      let gateway: NodeGatewayView | undefined;
      if (filter.surface === 'mcp-remote') {
        const read = await nodeGatewayView(storage, config, {
          ...(Number.isFinite(days) && days > 0 ? { days } : {}),
          ...(filter.from ? { from: filter.from } : {}), ...(filter.to ? { to: filter.to } : {}),
          ...(ownerGhii ? { ownerGhii } : {}), ...(filter.actorGaii ? { actorGaii: filter.actorGaii } : {}),
          limit: Math.min(max, 200),
        });
        gateway = read.view;
        calls = read.rows
          .filter((r) => (!filter.outcome || r.outcome === filter.outcome) && (!filter.appId || r.appId === filter.appId))
          .slice(0, max);
      } else {
        calls = await readUsageCalls(storage, { ...filter, limit: max });
      }

      // The audit row. Written BEFORE the response is sent, so an inspection cannot be performed
      // and then have its record fail to exist because the operator disconnected.
      // The actor is the caller itself: the operator's GHII in person, or the operator's agent's GAII.
      const actorIdentity = resolveIdentity(req.auth!, config.nodeId);
      const operatorGhii = ownerGhiiOf(actorIdentity);
      // Whose calls they are: the owner asked for, or the person behind the actor asked for (F-1639105c76).
      const inspected = ownerGhii ?? (filter.actorGaii ? ownerGhiiOf(filter.actorGaii) : undefined);
      recordOperatorCallsRead(actorIdentity, { ...(inspected ? { inspected } : {}), returned: calls.length, from: filter.from, to: filter.to });
      logger.info('admin-usage: operator read raw calls', {
        operator: operatorGhii, inspected: inspected ?? '(all owners)', returned: calls.length,
      });

      res.json(success(config.nodeId, {
        count: calls.length,
        hot_window_days: config.usageHotDays,
        note: `Raw calls are kept ${config.usageHotDays} days here; older ones are in the archive and are not served by this endpoint.`,
        audited: true,
        calls,
        ...(gateway ? { gateway } : {}),
      }));
    });

  // ── GET /v1/admin/usage/status ── how fresh the serving layer is, and what the windows are.
  router.get('/v1/admin/usage/status',
    requireAuth(), requireOperator(storage),
    async (_req: Request, res: Response) => {
      const [llm, call, computedThrough] = await Promise.all([
        storage.getUsageCursor('llm'),
        storage.getUsageCursor('call'),
        usageComputedThrough(storage),
      ]);
      res.json(success(config.nodeId, {
        computed_through: computedThrough,
        streams: {
          llm: llm ? { last_ts: llm.lastTs, updated_at: llm.updatedAt } : null,
          call: call ? { last_ts: call.lastTs, updated_at: call.updatedAt } : null,
        },
        hot_window_days: config.usageHotDays,
        hour_rollup_days: config.usageHourRollupDays,
      }));
    });

  // ── GET /v1/admin/usage/house ── the money question, answered in one read.
  //
  // WHAT AN OPERATOR ACTUALLY WANTS TO KNOW and could not find anywhere: is the house key set, what
  // does the house grant a newcomer, how much of the spend is the house's rather than people's own
  // keys, and — the one nobody could see at all — which spending is NOT metered here.
  //
  // The split is `apiKeyScope`, the same field the monthly billing rollup splits on: `own` is the
  // person's own OpenRouter account and costs the operator nothing, `node` is the house key. A call an
  // agent reports is never under `node`, whatever its report says (services/usage-read/key-scope.ts). The
  // chat agent is reported beside them and deliberately NOT summed with them: it is a `goose acp`
  // child with one process-wide provider key, so its turns never pass prepareAiCall, never land in
  // the ledger, and are invisible to every figure on this page. Stating that plainly here is the
  // difference between an operator who knows their exposure is bounded by the key's own cap and one
  // who thinks these totals are the whole bill.
  router.get('/v1/admin/usage/house',
    requireAuth(), requireOperator(storage),
    async (req: Request, res: Response) => {
      const to = typeof req.query.to === 'string' ? req.query.to : dayNDaysAgo(0);
      const from = typeof req.query.from === 'string' ? req.query.from : dayNDaysAgo(29);

      const rows = await storage.queryUsageDailyAllOwners({ from, to });
      const scopes: Record<string, { cost_usd: number; calls: number; owners: Set<string> }> = {
        node: { cost_usd: 0, calls: 0, owners: new Set() },
        own: { cost_usd: 0, calls: 0, owners: new Set() },
      };
      const nodeByOwner = new Map<string, { owner_ghii: string; cost_usd: number; calls: number }>();
      for (const r of rows) {
        const bucket = scopes[r.apiKeyScope === 'node' ? 'node' : 'own'];
        bucket.cost_usd += r.costUsd || 0;
        bucket.calls += r.calls || 0;
        bucket.owners.add(r.ownerGhii);
        if (r.apiKeyScope !== 'node') continue;
        const seen = nodeByOwner.get(r.ownerGhii)
          ?? { owner_ghii: r.ownerGhii, cost_usd: 0, calls: 0 };
        seen.cost_usd += r.costUsd || 0;
        seen.calls += r.calls || 0;
        nodeByOwner.set(r.ownerGhii, seen);
      }

      res.json(success(config.nodeId, {
        from,
        to,
        house_key_configured: !!nodeOpenRouterKey(config),
        free_allowance_usd: config.chatFreeAllowanceUsd,
        free_fallback_model: freeModelOf(config) || null,
        by_key_scope: {
          node: { cost_usd: scopes.node.cost_usd, calls: scopes.node.calls, people: scopes.node.owners.size },
          own: { cost_usd: scopes.own.cost_usd, calls: scopes.own.calls, people: scopes.own.owners.size },
        },
        top_house_spenders: [...nodeByOwner.values()]
          .sort((a, b) => b.cost_usd - a.cost_usd)
          .slice(0, 10),
        chat_agent: {
          enabled: !!(config.gooseBin || '').trim(),
          model: config.gooseModel || null,
          key_configured: !!config.gooseProviderApiKey,
          // Not metered per person only on the shared chat key. On the node route each turn's calls
          // go through /v1/llm and are already in the figures above.
          metered_here: !chatUsesSharedKey(config),
        },
      }));
    });

  // ── GET /v1/admin/usage/page ── the Usage page in one read, organised by whose money it is.
  //
  // The three routes above each answer a piece of "what is this costing me" and the page had to
  // fetch all of them and decide how they relate, which it did not. This one composes the same
  // services — nothing is counted a second time — and states the relation the surfaces could not:
  // which money is the operator's, which is not, and which key the node cannot see at all.
  //
  // It makes NO outbound call. Asking the provider what a key spent is the route below, behind an
  // explicit press, because a page that reaches a third party on every render stops loading when
  // that third party is slow.
  router.get('/v1/admin/usage/page',
    requireAuth(), requireOperator(storage),
    async (req: Request, res: Response) => {
      const rawFrom = typeof req.query.from === 'string' ? req.query.from : undefined;
      const rawTo = typeof req.query.to === 'string' ? req.query.to : undefined;
      // A LONE DATE IS REFUSED, not quietly completed. The two are a period, and answering a caller
      // who named one boundary with thirty days ending today hands them a number under a label they
      // chose and a range they did not.
      if ((rawFrom === undefined) !== (rawTo === undefined)) {
        res.status(400).json(error(config.nodeId, 'BAD_RANGE',
          'Give both `from` and `to`, or neither for the trailing thirty days. One alone would answer a different question than the one asked.'));
        return;
      }
      const to = rawTo ?? dayNDaysAgo(0);
      const from = rawFrom ?? dayNDaysAgo(29);
      if (!ISO_DAY.test(from) || !ISO_DAY.test(to)) {
        res.status(400).json(error(config.nodeId, 'BAD_RANGE', '`from` and `to` are days, as YYYY-MM-DD.'));
        return;
      }
      if (from > to) {
        res.status(400).json(error(config.nodeId, 'BAD_RANGE', `\`from\` (${from}) is after \`to\` (${to}).`));
        return;
      }
      res.json(success(config.nodeId, await buildUsagePage(config, storage, { from, to })));
    });

  // ── GET /v1/admin/usage/keys ── what the provider says the operator's own keys have spent.
  //
  // THE ONLY PLACE THIS NODE ASKS SOMEBODY ELSE WHAT IT OWES. Every other money figure here is
  // something the node counted itself, and two keys are spent where it cannot count: the chat
  // agent's key is handed to a child process, and the house key's own account may hold calls that
  // never reached the metering. The provider knows both. → services/ai/openrouter-key.ts
  //
  // Its own route rather than a flag on the one above, because it costs a round trip to a third
  // party and the page must load without one.
  router.get('/v1/admin/usage/keys',
    requireAuth(), requireOperator(storage),
    async (_req: Request, res: Response) => {
      const page = await buildUsagePage(config, storage, {
        from: dayNDaysAgo(0), to: dayNDaysAgo(0), includeKeySpend: true,
      });
      res.json(success(config.nodeId, { keys: page.keys }));
    });

  // ── POST /v1/admin/usage/rollup/rebuild ── recompute a bucket range from raw.
  //
  // Needed after a new cut is declared (its history is otherwise empty, which on a chart is
  // indistinguishable from "this was never used"). Clears the range first, because the fold ADDS.
  router.post('/v1/admin/usage/rollup/rebuild',
    requireAuth(), requireOperator(storage),
    async (req: Request, res: Response) => {
      const from = typeof req.body?.from === 'string' ? req.body.from : '';
      if (!ISO_DAY.test(from)) {
        return res.status(400).json(error(config.nodeId, 'INVALID_INPUT', 'from is required, as YYYY-MM-DD'));
      }
      const HOT_DAYS = config.usageHotDays;
      const hotStart = dayNDaysAgo(HOT_DAYS);
      if (from < hotStart) {
        // Refuse before doing anything. A rebuild reaching past the hot window would DELETE rollup
        // rows it then cannot refill, because the raw behind them is in the archive — turning a
        // correction into permanent data loss. Named rather than silently clamped, so the operator
        // decides what they actually want.
        return res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
          `Raw data only goes back to ${hotStart} (${HOT_DAYS}-day hot window). Rebuilding from ${from} would delete rollups that cannot be recomputed.`));
      }

      const grain = req.body?.grain === 'hour' ? 'hour' : req.body?.grain === 'day' ? 'day' : undefined;
      const result = await rebuildUsageRollup(storage, { from, grain });
      trail.node(req.auth!, 'usage', 'rollup-rebuild', { from, grain: grain ?? 'all', cleared: result.cleared });
      res.json(success(config.nodeId, {
        from, grain: grain ?? 'all',
        cleared_rows: result.cleared,
        folded: result.folded,
      }));
    });

  // ── POST /v1/admin/usage/archive/prune ── destroy archived rows before a date.
  //
  // Deliberately NOT a scheduled job. These rows are what answers a billing dispute or a legal
  // question months later, and a cron that quietly destroys them is a cron nobody remembers
  // approving. The date is required and is never defaulted.
  router.post('/v1/admin/usage/archive/prune',
    requireAuth(), requireOperator(storage),
    async (req: Request, res: Response) => {
      const before = typeof req.body?.before === 'string' ? req.body.before : '';
      if (!isRealDay(before)) {
        return res.status(400).json(error(config.nodeId, 'INVALID_INPUT',
          'before is required, as YYYY-MM-DD, and has to be a day that exists. This destroys archived usage records and is never defaulted.'));
      }
      if (req.body?.confirm !== true) {
        return res.status(400).json(error(config.nodeId, 'CONFIRMATION_REQUIRED',
          `This permanently deletes archived usage records before ${before}. Repeat with confirm: true.`));
      }
      const deleted = await storage.pruneUsageArchive(`${before}T00:00:00.000Z`);
      logger.warn('admin-usage: archive pruned by operator', {
        before, calls: deleted.usageCalls, events: deleted.usageEvents,
      });
      trail.node(req.auth!, 'usage', 'archive-prune', { before, calls: deleted.usageCalls, events: deleted.usageEvents });
      res.json(success(config.nodeId, { before, deleted }));
    });

  return router;
}
