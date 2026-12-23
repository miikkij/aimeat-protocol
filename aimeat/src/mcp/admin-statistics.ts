/**
 * @file src/mcp/admin-statistics.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The operator's Statistics page over MCP: one read of what this node counted, the day
 *   tallies behind it, and the gauges that are neither.
 *
 *   THE DOOR EXISTS BECAUSE THE PAGE PROMISED IT. The Statistics page tells an operator to hand
 *   these numbers to their own AI, and the tool it named — aimeat_admin_stats — answers a different
 *   question entirely: how many agents, actions, boards and morsels this node holds. Not one
 *   counter, no day tallies, no period. The operator following the page's own advice got an answer
 *   that could not contain what they asked about. This is the read the page actually makes.
 *
 *   NOT A SECOND NAME FOR aimeat_admin_stats. That tool keeps its meaning and its callers; this one
 *   is the counters. Two tools, two questions, and the descriptions say which is which.
 *
 *   It calls services/stats-page.ts, the ONE implementation GET /v1/stats calls. Nothing here reads
 *   storage or the collector directly: building this payload twice is precisely how the older name
 *   came to mean three different things on three surfaces.
 *   IT HONOURS THE SAME SWITCH as the route. `statsEnabled: false` means an operator turned these
 *   numbers off on this node, and a door that ignores that is a door the switch does not cover.
 *   THE USAGE READ IS HERE TOO, for the same reason and with the same fault behind it: the Usage
 *   page tells an operator to hand its numbers to their AI, and no tool could read them. Two reads
 *   of the same shape — a period of numbers about this node, operator-gated, calling the one service
 *   the HTTP route calls — so they share a file rather than each having one.
 * @structure registerAdminStatisticsTools(mcp, storage, config, getAgentGaii, scopes) — three reads.
 * @usage registerAdminStatisticsTools(mcp, storage, config, () => agentGaii, scopes);
 * @version-history
 *   2026-12-23 — aimeat_admin_usage with an owner writes the operator's audit row, as the route does
 *     (security review portion 45, F-1639105c76).
 *   2026-12-23 — aimeat_admin_app_errors_review: the operator's agent marks an app's errors as looked at (services/app/error-review.ts).
 *   2026-12-21 — aimeat_admin_app_errors: every app of the node with page errors (services/app/error-overview.ts).
 *   2026-11-14 — aimeat_admin_usage reads any node usage report (report, owner, from, to, grain,
 *     series, limit) through services/usage/usage-summary.ts, the function GET
 *     /v1/admin/usage/summary calls; with none of them it answers the cost page as before.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.2.0 — 2026-09-24 — SECURITY (audit A8-1): the operator test asks the operator:admin word as
 *     well as the account (services/owner-lifecycle.ts resolveOperatorAgentName).
 *   v1.1.0 — 2026-09-12 — aimeat_admin_usage: what AI costs here and whose money paid, including
 *     the key the node cannot meter and, on request, what the provider says it spent.
 *   v1.0.0 — 2026-09-12 — Initial: aimeat_admin_statistics.
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { getStats } from '../services/stats.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { resolveOperatorAgentName, OPERATOR_AGENT_REFUSAL } from '../services/owner/lifecycle.js';
import { buildStatsSnapshot } from '../services/stats-page.js';
import { buildUsagePage } from '../services/usage/page.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { readUsageSummary } from '../services/usage/usage-summary.js';
import { USAGE_REPORT_PARAMS } from '../models/tool-input-vocabulary.js';
import { toolError } from './tool-error.js';
import { NODE_LIMIT, nodeAppErrorsOverview } from '../services/app/error-overview.js';

import { reviewAppErrors } from '../services/app/error-review.js';

const text = (payload: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(payload) }] });
const refuse = (message: string) => ({ content: [{ type: 'text' as const, text: message }], isError: true });

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

export function registerAdminStatisticsTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  getAgentGaii: () => string,
  /** This session's granted scopes: operator:admin is asked of them at call time. */
  scopes: readonly string[] = [],
): void {
  const agentGaii = getAgentGaii();
  const operatorName = () => resolveOperatorAgentName(storage, agentGaii, scopes);

  mcp.registerTool('aimeat_admin_statistics', { description: descriptionFor('aimeat_admin_statistics'),
    inputSchema: zodShapeFor('aimeat_admin_statistics'),
    annotations: annotationsFor('aimeat_admin_statistics') },
    async ({ from, to }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      if (!config.statsEnabled) return refuse('Statistics are switched off on this node.');
      const stats = getStats();
      if (!stats) return refuse('The counters are not running on this node yet.');

      // A malformed date would be compared as a string against the day keys and silently match
      // nothing, which reads back as "the period was quiet" rather than as a mistake.
      for (const [label, value] of [['from', from], ['to', to]] as const) {
        if (value !== undefined && !ISO_DAY.test(value)) {
          return refuse(`\`${label}\` must be a day as YYYY-MM-DD; got "${value}".`);
        }
      }
      // Both or neither, and say which happened rather than quietly answering the other question.
      if ((from === undefined) !== (to === undefined)) {
        return refuse('Give both `from` and `to` for a period, or neither for the whole life of this node. One alone would answer a different question than the one asked.');
      }
      if (from && to && from > to) return refuse(`\`from\` (${from}) is after \`to\` (${to}).`);

      const range = from && to ? { from, to } : undefined;
      return text(await buildStatsSnapshot(config, storage, stats, range));
    });

  // The service GET /v1/admin/app-errors calls (services/app/error-overview.ts).
  mcp.registerTool('aimeat_admin_app_errors', { description: descriptionFor('aimeat_admin_app_errors'),
    inputSchema: zodShapeFor('aimeat_admin_app_errors'),
    annotations: annotationsFor('aimeat_admin_app_errors') },
    async ({ limit }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const take = typeof limit === 'number' && Number.isFinite(limit) && limit > 0 ? limit : NODE_LIMIT;
      return text(await nodeAppErrorsOverview(storage, config, take));
    });

  // The service POST /v1/admin/app-errors/review calls (services/app/error-review.ts).
  mcp.registerTool('aimeat_admin_app_errors_review', { description: descriptionFor('aimeat_admin_app_errors_review'),
    inputSchema: zodShapeFor('aimeat_admin_app_errors_review'),
    annotations: annotationsFor('aimeat_admin_app_errors_review') },
    async ({ owner, app, until }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);
      const out = await reviewAppErrors(storage, config, { owner, app, until });
      return 'refusal' in out ? toolError(out.refusal.code, out.refusal.message) : text(out.answer);
    });

  mcp.registerTool('aimeat_admin_usage', { description: descriptionFor('aimeat_admin_usage'),
    inputSchema: zodShapeFor('aimeat_admin_usage'),
    annotations: annotationsFor('aimeat_admin_usage') },
    async ({ from, to, ask_provider, report, owner, grain, series, limit }) => {
      if (!(await operatorName())) return refuse(OPERATOR_AGENT_REFUSAL);

      // A report parameter reads GET /v1/admin/usage/summary's report through the service that route
      // calls, so the report names, the days and the defaults are checked in one place.
      const given = { report, owner, grain, series, limit };
      if (USAGE_REPORT_PARAMS.some((k) => given[k] !== undefined)) {
        if (ask_provider === true) {
          return toolError('INVALID_INPUT', 'ask_provider reads the cost page; leave out report, owner, grain, series and limit to use it.');
        }
        const result = await readUsageSummary(storage, config.nodeId, agentGaii, { report, owner, from, to, grain, series, limit });
        return result.ok ? text(result.data) : toolError(result.code, result.message);
      }

      for (const [label, value] of [['from', from], ['to', to]] as const) {
        if (value !== undefined && !ISO_DAY.test(value)) {
          return refuse(`\`${label}\` must be a day as YYYY-MM-DD; got "${value}".`);
        }
      }
      if ((from === undefined) !== (to === undefined)) {
        return refuse('Give both `from` and `to` for a period, or neither for the trailing thirty days.');
      }
      if (from && to && from > to) return refuse(`\`from\` (${from}) is after \`to\` (${to}).`);

      return text(await buildUsagePage(config, storage, {
        ...(from && to ? { from, to } : {}),
        includeKeySpend: ask_provider === true,
      }));
    });
}
