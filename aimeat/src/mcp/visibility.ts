/**
 * @file src/mcp/visibility.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI visibility tools on the node's MCP endpoint: the owner's report and the
 *   owner's switch. Neither does the work itself: the report is readVisibilityReport() and the
 *   switch is setVisibilitySettings(), the same functions GET /v1/visibility/report and PUT
 *   /v1/visibility/settings call (routes/visibility.ts), so the panel and the owner's AI read one
 *   answer. The scope words are applied where every tool is registered (TOOL_SCOPES).
 * @structure registerVisibilityTools(mcp, storage, config, caller)
 * @usage import { registerVisibilityTools } from './visibility.js';
 * @version-history
 *   2026-12-05 — aimeat_visibility_settings_set takes answer_test, answer_test_company and
 *     answer_test_run (the answer test, services/visibility/answer-test.ts).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   v1.3.0 — 2026-10-08 — aimeat_visibility_behaviour, _behaviour_set and _behaviour_fix (layer D).
 *   v1.2.0 — 2026-10-08 — aimeat_visibility_feed, over the same service functions as /v1/visibility/feed (layer E).
 *   v1.1.0 — 2026-10-08 — aimeat_visibility_settings_set takes the Clarity and GA4 ids (layer B).
 *   v1.0.0 — 2026-10-08 — Initial, for AI visibility (layer A).
 */
import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import type { CallerContext } from '../services/caller-context.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { toolError } from './tool-error.js';
import { readVisibilityReport } from '../services/visibility/visibility-report.js';
import { setVisibilitySettings, VisibilitySettingsError } from '../services/visibility/visibility-settings.js';
import { visibilitySettingsView } from '../services/visibility/analytics-tags.js';
import { runAnswerTest, AnswerTestError } from '../services/visibility/answer-test.js';
import {
  setFeedSettings, syncStripeCatalog, describeFeed, nodeAllowsFeeds, FeedSettingsError,
} from '../services/visibility/merchant-feed-settings.js';
import { readBehaviour } from '../services/visibility/behaviour-report.js';
import { setBehaviourSettings, BehaviourSettingsError } from '../services/visibility/behaviour-settings.js';
import { runBehaviourFix, behaviourSettingsView, BehaviourFixError } from '../services/visibility/behaviour-fixer.js';

const text = (value: unknown) => ({ content: [{ type: 'text' as const, text: JSON.stringify(value) }] });

export function registerVisibilityTools(
  mcp: McpServer,
  storage: Storage,
  config: AimeatConfig,
  caller: () => CallerContext,
): void {
  /** The account whose place this is. A visitor from another node has none here. */
  const ownerOf = (): string | null => {
    const c = caller();
    return c.visitor ? null : c.ownerGhii;
  };
  const NO_PLACE = 'A session from another node has no visibility report here.';

  mcp.registerTool(
    'aimeat_visibility_report',
    {
        description: descriptionFor('aimeat_visibility_report'),
        inputSchema: zodShapeFor('aimeat_visibility_report'),
        annotations: annotationsFor('aimeat_visibility_report'),
    },
    async ({ days }) => {
      const owner = ownerOf();
      if (!owner) return toolError('FORBIDDEN', NO_PLACE);
      return text(await readVisibilityReport(storage, config, owner, { days }));
    },
  );

  mcp.registerTool(
    'aimeat_visibility_settings_set',
    {
        description: descriptionFor('aimeat_visibility_settings_set'),
        inputSchema: zodShapeFor('aimeat_visibility_settings_set'),
        annotations: annotationsFor('aimeat_visibility_settings_set'),
    },
    async ({ enabled, clarity_project_id, ga4_measurement_id, answer_test, answer_test_company, answer_test_run }) => {
      const owner = ownerOf();
      if (!owner) return toolError('FORBIDDEN', NO_PLACE);
      try {
        const settings = await setVisibilitySettings(storage, owner, {
          enabled, clarityProjectId: clarity_project_id, ga4MeasurementId: ga4_measurement_id,
          answerTest: answer_test, answerTestCompany: answer_test_company,
        });
        const view = visibilitySettingsView(config, settings);
        // The run is runAnswerTest(), the function POST /v1/visibility/answer-test/run calls.
        if (answer_test_run !== true) return text(view);
        return text({ ...view, answer_test_result: await runAnswerTest(storage, config, owner, 'owner') });
      } catch (e) {
        if (e instanceof VisibilitySettingsError || e instanceof AnswerTestError) return toolError(e.code, e.message);
        throw e;
      }
    },
  );

  mcp.registerTool(
    'aimeat_visibility_feed',
    {
        description: descriptionFor('aimeat_visibility_feed'),
        inputSchema: zodShapeFor('aimeat_visibility_feed'),
        annotations: annotationsFor('aimeat_visibility_feed'),
    },
    async ({ enabled, brand, return_policy_label, store_url, product_links, stripe_profile_id, stripe_sync, currency, country, feeds }) => {
      const c = caller();
      if (c.visitor) return toolError('FORBIDDEN', 'A session from another node has no product feed here.');
      try {
        const change = { enabled, brand, returnPolicyLabel: return_policy_label, storeUrl: store_url, productLinks: product_links, stripeProfileId: stripe_profile_id, currency, country, feeds };
        if (Object.values(change).some((v) => v !== undefined)) await setFeedSettings(storage, c.ownerGhii, change);
        let stripe: unknown;
        if (stripe_sync) {
          if (!nodeAllowsFeeds(config)) return toolError('FEATURE_DISABLED', 'Product feeds are switched off on this node.');
          stripe = await syncStripeCatalog(storage, config, c.ownerGhii, { checkOnly: stripe_sync === 'check' });
        }
        const feed = await describeFeed(storage, config, c.ownerGhii, c.owner);
        return text(stripe ? { ...feed, stripe } : feed);
      } catch (e) {
        if (e instanceof FeedSettingsError) return toolError(e.code, e.message);
        throw e;
      }
    },
  );

  // ── On-page behaviour (layer D), over the functions routes/visibility-behaviour.ts calls ────
  mcp.registerTool(
    'aimeat_visibility_behaviour',
    {
        description: descriptionFor('aimeat_visibility_behaviour'),
        inputSchema: zodShapeFor('aimeat_visibility_behaviour'),
        annotations: annotationsFor('aimeat_visibility_behaviour'),
    },
    async ({ app, days }) => {
      const owner = ownerOf();
      if (!owner) return toolError('FORBIDDEN', NO_PLACE);
      return text(await readBehaviour(storage, config, owner, { app, days }));
    },
  );

  mcp.registerTool(
    'aimeat_visibility_behaviour_set',
    {
        description: descriptionFor('aimeat_visibility_behaviour_set'),
        inputSchema: zodShapeFor('aimeat_visibility_behaviour_set'),
        annotations: annotationsFor('aimeat_visibility_behaviour_set'),
    },
    async ({ app, app_enabled, fixer }) => {
      const owner = ownerOf();
      if (!owner) return toolError('FORBIDDEN', NO_PLACE);
      try {
        await setBehaviourSettings(storage, owner, { app, appEnabled: app_enabled, fixer });
        return text(await behaviourSettingsView(storage, config, owner));
      } catch (e) {
        if (e instanceof BehaviourSettingsError) return toolError(e.code, e.message);
        throw e;
      }
    },
  );

  mcp.registerTool(
    'aimeat_visibility_behaviour_fix',
    {
        description: descriptionFor('aimeat_visibility_behaviour_fix'),
        inputSchema: zodShapeFor('aimeat_visibility_behaviour_fix'),
        annotations: annotationsFor('aimeat_visibility_behaviour_fix'),
    },
    async ({ app }) => {
      const owner = ownerOf();
      if (!owner) return toolError('FORBIDDEN', NO_PLACE);
      try {
        return text(await runBehaviourFix(storage, config, owner, app, 'owner'));
      } catch (e) {
        if (e instanceof BehaviourFixError) return toolError(e.code, e.message);
        throw e;
      }
    },
  );
}
