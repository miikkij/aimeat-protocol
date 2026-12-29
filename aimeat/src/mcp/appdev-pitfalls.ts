/**
 * @file appdev-pitfalls.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP tools for the LEARNED appdev-pitfall knowledge base — what AI builders
 *   learn while building apps ON AIMEAT, model-attributed and owner-scoped with per-entry
 *   opt-in platform sharing. Entries live in the reserved knowledge package
 *   `appdev-pitfalls` (keys packages/appdev-pitfalls/{category}/{slug}) so the generic
 *   aimeat_knowledge_* tools can read them too. The LIST tool merges three sources by scope:
 *   own learned entries, the curated registry (data/appdev-pitfalls.ts), and other owners'
 *   public-shared entries. Model attribution is MANDATORY per entry and INDICATIVE only.
 * @structure registerAppdevPitfallTools() — aimeat_appdev_pitfall_report / _list / _delete
 * @usage registerAppdevPitfallTools(mcp, storage, config, () => agentGaii, emitResourceUpdated, scopes, caller);
 * @version-history
 *   2026-12-29 — The report passes way_out; the list passes `enforced` (both from the catalog's schema),
 *     and its answer names what a check enforces or a served text covers apart (services/appdev/kb.ts).
 *   2026-12-27 — The delete passes the session's view, so an agent's own entry is the one it deletes
 *     when its owner keeps a private one under the same key (security review portion 84).
 *   2026-11-21 — The report passes evidence, seen_version, tags, supersedes, confirm_new, kind and
 *     retired_by, the reader and view the similarity check reads through, and whether the caller is a
 *     curator; its answer carries warnings, notes and the platform-defect wish text, and a refusal
 *     over close matches lists them. The list passes `areas`.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-10-20 — SECURITY: aimeat_appdev_pitfall_list reads the owner-scope learned entries through the
 *     session's view (readsAsOwner): an agent without memory:read-as-owner listed its owner's and its
 *     siblings' private entries (secaudit 2026-10, the v56 shape).
 *   2026-10-06 — The list is services/appdev-kb.ts pitfallIndex(), which GET /v1/appdev/pitfalls/index
 *     answers with too, and takes the catalog's schema (secaudit 2026-10 follow-up, Part B).
 *   2026-10-05 — The caller is the session's CallerContext (services/caller-context.ts) instead of an object built here (secaudit 2026-10, C9).
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.4.0 -- 2026-09-29 -- TARGET-082 V4: the list reads own and shared learned entries through
 *     services/appdev-kb.ts ownPitfallRecords() and sharedPitfallRecords() with the session's
 *     classification reader, so an entry this agent may not see is left out and a warning-labelled
 *     one carries `classificationWarning`. The tool's own copy of the shared-entry query is gone.
 *   v1.3.1 -- 2026-09-13 -- A shared entry in the list carries its `owner`, and the hint names the
 *     doors that can open one entry instead of aimeat_knowledge_get, which could not. Every report
 *     stamps `verified_at` / `verified_version`, and every row of the list shows them (curated too).
 *   v1.3.0 -- 2026-09-03 -- The list's filter, sort, facet and page step is services/appdev-kb.ts
 *     filterPitfalls(), shared with the REST route the AppDev page reads; the tool keeps merging
 *     the curated registry in before it. Same output shape.
 *   v1.2.0 -- 2026-08-11 -- The delete calls services/appdev-kb.ts deletePitfallEntry(), the same
 *     function the REST door calls, instead of repeating the record delete and the manifest
 *     cleanup here. The live update moved into that function, so both doors now emit it.
 *   v1.1.0 -- 2026-08-11 -- The entry write goes through services/memory-write.ts: archive guard,
 *     value-size and key ceilings, byte quota and overage. Every {category, slug} is a new key on
 *     a tool built to be called repeatedly, and nothing bounded that.
 *   Limits raised -- 2026-07-30 -- symptom to 10 000, resolution to 40 000.
 *   v1.0.0 — 2026-07-19 — initial (AppDev KB Phase 4): report=upsert (+status outdated,
 *     +share→public), paginated merged list with facets, delete with manifest cleanup.
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import {
    PITFALL_PACKAGE_ID,
    pitfallEntryKey, deletePitfallEntry, pitfallIndex,
} from '../services/appdev/kb.js';
import { reportLearnedPitfall } from '../services/appdev/kb-report.js';
import { getSoftwareVersion } from '../utils/version.js';
import { readerForAgent } from '../services/classification/reader.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { agentSessionCaller, type CallerContext } from '../services/caller-context.js';
import { readsAsOwner } from '../services/owner-scope/scope-read.js';

export { PITFALL_PACKAGE_ID };

export function registerAppdevPitfallTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    emitResourceUpdated: (agentGaii: string, uri: string) => void,
    /** The session's own scopes, for the shared memory write in the report tool. */
    sessionScopes: string[] = [],
    /** The session's caller (services/caller-context.ts). register-all.ts passes it; a caller that
     *  does not (test/unit/classification-knowledge.test.ts) gets the same agent built from the
     *  arguments above. */
    caller: () => CallerContext = () => agentSessionCaller(getAgentGaii(), '', sessionScopes, config.nodeId, storage),
): void {
    const agentGaii = getAgentGaii();

    // ── aimeat_appdev_pitfall_report — upsert one learned pitfall ──
    mcp.registerTool(
        'aimeat_appdev_pitfall_report',
        {
            description: descriptionFor('aimeat_appdev_pitfall_report'),
            inputSchema: zodShapeFor('aimeat_appdev_pitfall_report'),
            annotations: annotationsFor('aimeat_appdev_pitfall_report'),
        },
        async ({
            model, category, title, symptom, resolution, slug, applies_to, severity, status, app_ref, share,
            evidence, seen_version, tags, supersedes, confirm_new, kind, retired_by, way_out,
        }) => {
            // The whole report is services/appdev/kb-report.ts reportLearnedPitfall(), the same function
            // POST /v1/appdev/pitfalls/learned calls and both connector doors reach through it. The
            // entry is a memory record and answers to memory's rules (archive guard, key and size
            // ceilings, byte quota) inside that function, and it stamps the verification.
            const c = caller();
            const r = await reportLearnedPitfall(storage, config,
                c.principalView,
                {
                    model, category, title, symptom, resolution, slug, applies_to, severity, status, app_ref, share,
                    evidence, seen_version, tags, supersedes, confirm_new, kind, retired_by, way_out,
                },
                getSoftwareVersion(),
                {
                    reader: readerForAgent({ storage, config }, agentGaii, sessionScopes),
                    view: { principal: c.principal, readsAll: readsAsOwner(c) },
                    curator: await c.operator(),
                });
            if (!r.ok) {
                // A refusal over close matches carries them, with the call that opens each.
                const details = r.details ? `\n${JSON.stringify(r.details)}` : '';
                return { content: [{ type: 'text' as const, text: `${r.code}: ${r.message}${details}` }], isError: true };
            }
            emitResourceUpdated(agentGaii, `aimeat://knowledge/${PITFALL_PACKAGE_ID}`);
            const answer: Record<string, unknown> = { ...r };
            delete answer.ok;

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({ ...answer, shared: r.visibility === 'public' }),
                }],
            };
        },
    );

    // ── aimeat_appdev_pitfall_list — merged, paginated, faceted ──
    mcp.registerTool(
        'aimeat_appdev_pitfall_list',
        {
            description: descriptionFor('aimeat_appdev_pitfall_list'),
            inputSchema: zodShapeFor('aimeat_appdev_pitfall_list'),
            annotations: annotationsFor('aimeat_appdev_pitfall_list'),
        },
        async (query) => {
            // The merge, filter and page is services/appdev/kb.ts pitfallIndex(), which
            // GET /v1/appdev/pitfalls/index answers with too. Learned entries are user-written memory
            // records, so what this agent is shown is the classification reader's decision.
            // The owner-scope entries read as this agent may (memory:read-as-owner), as
            // GET /v1/appdev/pitfalls/index reads them (secaudit 2026-10, v56 shape).
            const c = caller();
            const index = await pitfallIndex(storage, config, readerForAgent({ storage, config }, agentGaii, sessionScopes), query,
                { principal: c.principal, readsAll: readsAsOwner(c) });
            return { content: [{ type: 'text' as const, text: JSON.stringify(index) }] };
        },
    );

    // ── aimeat_appdev_pitfall_delete — remove one learned entry (+manifest ref) ──
    mcp.registerTool(
        'aimeat_appdev_pitfall_delete',
        {
            description: descriptionFor('aimeat_appdev_pitfall_delete'),
            inputSchema: zodShapeFor('aimeat_appdev_pitfall_delete'),
            annotations: annotationsFor('aimeat_appdev_pitfall_delete'),
        },
        async ({ category, slug }) => {
            // The delete itself (record + manifest ref + live update) is deletePitfallEntry, the
            // same function DELETE /v1/appdev/pitfalls/learned/:category/:slug calls. This tool had
            // its own copy of all three steps, and the two had already drifted on the third.
            const key = pitfallEntryKey(category, slug);
            const c = caller();
            const deleted = await deletePitfallEntry(storage, config, agentGaii, category, slug,
                { principal: c.principal, readsAll: readsAsOwner(c) });
            if (!deleted) {
                return { content: [{ type: 'text' as const, text: `Pitfall entry not found: ${key}` }], isError: true };
            }
            emitResourceUpdated(agentGaii, `aimeat://knowledge/${PITFALL_PACKAGE_ID}`);
            return { content: [{ type: 'text' as const, text: JSON.stringify({ deleted: true, key }) }] };
        },
    );
}
