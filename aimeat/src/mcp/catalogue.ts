/**
 * @file catalogue.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP catalogue tools. Provides 3 read-only discovery tools for browsing
 *   the agent directory, public boards, and the people directory.
 * @structure
 *   - registerCatalogueTools() — registers all catalogue tools on an McpServer instance
 * @usage
 *   import { registerCatalogueTools } from './catalogue.js';
 *   registerCatalogueTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged);
 * @version-history
 *   2026-12-25 — aimeat_catalogue_agents answers last_seen null for an agent whose owner hides their
 *     presence from the caller (services/contact/presence.ts hiddenAgents).
 *   2026-12-14 — aimeat_catalogue_agents filters through matchDirectoryAgents (services/catalogue/catalogue-read.ts),
 *     the function GET /v1/catalogue/agents now applies too.
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-12-26 — aimeat_catalogue_directory names its reader as an account of this node or not, so a
 *     place kept to signed-in accounts is answered to those only (security review portion 63).
 *   2026-11-13 — aimeat_catalogue_directory filters by country and interests, as GET
 *     /v1/catalogue/directory does (structure programme 2026-11, unit 3b).
 *   2026-10-20 — SECURITY: aimeat_catalogue_directory refuses the shared anonymous principal by
 *     identity (AUTH_REQUIRED), as GET /v1/catalogue/directory does (secaudit 2026-10,
 *     jwt.ts:issueJWT:anonymous-claim-not-signed).
 *   2026-10-20 — SECURITY: aimeat_catalogue_directory answers from the node's DirectoryService, so it
 *     lists only people holding an active federation consent, as GET /v1/catalogue/directory does;
 *     aimeat_catalogue_agents drops `unlisted` agents, as GET /v1/catalogue/agents does
 *     (secaudit 2026-10, two doors on one listing with two opt-in policies).
 *   2026-10-19 — aimeat_catalogue_agents carries each agent's `avatar` (services/agent-avatar.ts), one batched read per call.
 *   2026-10-05 — The input schemas are the catalog's: zodShapeFor(name) (secaudit 2026-10, M3).
 *   v1.0.0 — 2026-03-21 — Initial creation: 3 tools for agent directory, public boards, and people directory
 *   v1.1.0 -- 2026-05-29 -- Add tool annotations (title + read/destructive/idempotent/openWorld hints)
 *     from shared annotations.ts for Connectors Directory compliance.
 *   v1.2.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.3.0 — 2026-07-16 — directory reads profile.location/interests in 2 IN queries (was getMemory per owner)
 */

import { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { readAvatarsOrEmpty } from '../services/agent/avatar.js';
import { nodeDirectory } from '../services/catalogue/directory.js';
import { presence } from '../services/contact/presence.js';
import { toolError } from './tool-error.js';
import { isAnonymousPrincipal, ANONYMOUS_PRINCIPAL_REFUSAL } from '../auth/anonymous-principal.js';
import { logger } from '../utils/logger.js';
import { localAccountOf } from '../utils/gaii.js';
import { listListedAgents, listPublicBoards, matchDirectoryAgents } from '../services/catalogue/catalogue-read.js';

export function registerCatalogueTools(
    mcp: McpServer,
    storage: Storage,
    _config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
): void {

    // ── Tool 1: aimeat_catalogue_agents ──
    mcp.registerTool(
        'aimeat_catalogue_agents',
        {
            description: descriptionFor('aimeat_catalogue_agents'),
            inputSchema: zodShapeFor('aimeat_catalogue_agents'),
            annotations: annotationsFor('aimeat_catalogue_agents'),
        },
        async ({ search, category }) => {
            // An agent tagged `unlisted` (the per-owner Secretary, for one) is out of the public
            // directory, as it is on GET /v1/catalogue/agents. This door had not applied the rule,
            // so the same listing hid an agent on REST and named it over MCP (secaudit 2026-10).
            // The two filters are the route's too (services/catalogue/catalogue-read.ts).
            const filtered = matchDirectoryAgents(await listListedAgents(storage), { search, category });
            // The agent's picture is public like its description (services/agent/avatar.ts): one read for the list.
            const avatars = await readAvatarsOrEmpty(storage, filtered.map(a => a.gaii), logger.warn.bind(logger), 'aimeat_catalogue_agents');
            const viewer = getAgentGaii();
            const hidden = await presence.hiddenAgents(isAnonymousPrincipal({ sub: viewer }) ? null : viewer, filtered.map(a => a.gaii));

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(filtered.map(a => ({
                        gaii: a.gaii,
                        display_name: a.displayName ?? a.name,
                        avatar: avatars.get(a.gaii) ?? null,
                        description: a.description,
                        capabilities: a.capabilities,
                        trust_score: a.trustScore,
                        last_seen: hidden.has(a.gaii) ? null : a.lastSeen,
                    }))),
                }],
            };
        },
    );

    // ── Tool 2: aimeat_catalogue_boards ──
    mcp.registerTool(
        'aimeat_catalogue_boards',
        {
            description: descriptionFor('aimeat_catalogue_boards'),
            inputSchema: zodShapeFor('aimeat_catalogue_boards'),
            annotations: annotationsFor('aimeat_catalogue_boards'),
        },
        async () => {
            const listed = await listPublicBoards(storage);

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(listed.map(b => ({
                        id: b.id,
                        name: b.name,
                        description: b.description,
                        created_at: b.createdAt,
                    }))),
                }],
            };
        },
    );

    // ── Tool 3: aimeat_catalogue_directory ──
    mcp.registerTool(
        'aimeat_catalogue_directory',
        {
            description: descriptionFor('aimeat_catalogue_directory'),
            inputSchema: zodShapeFor('aimeat_catalogue_directory'),
            annotations: annotationsFor('aimeat_catalogue_directory'),
        },
        async ({ city, interest, country, interests }) => {
            // ONE LISTING, ONE OPT-IN. GET /v1/catalogue/directory answers from the DirectoryService,
            // which indexes a person only while they hold an active `federation` consent and reads
            // their profile under `profile.<username>.location` and `.interests`. This tool had its
            // own listing over listGHIIs: it published every GHII whose bare `profile.location` or
            // `profile.interests` record was public, with their display name and bio, consent or no
            // consent. So the same people directory had two doors and two opt-in policies, and the
            // MCP one listed people the REST one kept out (secaudit 2026-10). It now reads the same
            // service, which also drops a person whose consent was revoked before the index was
            // rebuilt (directory.ts stillConsented).
            // Signed-in members only, as on GET /v1/catalogue/directory. A session opened with the token
            // POST /v1/auth/anonymous mints is the shared anonymous principal, and that token carries
            // no anonymous claim, so it is recognised by identity (auth/anonymous-principal.ts).
            if (isAnonymousPrincipal({ sub: getAgentGaii() })) return { ...toolError('AUTH_REQUIRED', ANONYMOUS_PRINCIPAL_REFUSAL) };
            const directory = nodeDirectory();
            if (!directory) return { ...toolError('FEATURE_DISABLED', 'This node runs no people directory.') };

            // country and interests are the filters GET /v1/catalogue/directory reads too (unit 3b).
            // A place or an interest its person keeps to signed-in accounts is for this node's accounts.
            const accountReader = localAccountOf(getAgentGaii()) !== null;
            const result = await directory.search({ type: 'people', city, interest, country, interests, perPage: 100, accountReader });
            const entries = result.entries.map(e => ({
                ghii: e.ghii,
                display_name: e.displayName,
                bio: e.bio,
                city: e.city,
                interests: e.interests,
            }));

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify(entries),
                }],
            };
        },
    );
}
