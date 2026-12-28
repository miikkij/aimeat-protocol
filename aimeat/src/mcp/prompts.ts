/**
 * @file prompts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description MCP handbook tool registration. Provides 1 tool for retrieving the agent
 *   operating handbook or managed prompts by tier. No resource -- fetched on-demand.
 * @structure
 *   - registerPromptsTools() — registers the prompts get tool on an McpServer instance
 * @usage
 *   import { registerPromptsTools } from './prompts.js';
 *   registerPromptsTools(mcp, storage, config, getAgentGaii, emitResourceUpdated, emitResourceListChanged);
 * @version-history
 *   2026-12-23 — The handbook begins with every rule the person approved for the AIs they use
 *     (services/learned-rules/index-line.ts).
 *   2026-12-14 — aimeat_handbook_get takes `module` and answers that module's text
 *     (services/prompts/handbook-module.ts). The catalog published the field and the CLI honoured it,
 *     while this schema dropped it and answered the whole surface handbook. A
 *     tier given with `surface` is served, in the CLI's order (tier, module, surface).
 *   2026-12-13 — The handbook's context lines ask the read rule for the agent by its identity and its
 *     memory:read-as-owner word, as the instructions do (security review 2026-12-13, C7).
 *   2026-12-10 — The handbook carries a new account's welcome while it is open: what to tell the
 *     person, then the `home.welcome` record that ends it (services/home/welcome.ts).
 *   2026-11-19 — tier "build-app" and "build-app/<id>" answer with the Atelier part or platform
 *     section the Classic id now has (classic-retired.ts); the Classic specification is retired.
 *   2026-11-19 — The Atelier part with the Design Book's map names the reader, so a genre grown out of
 *     an app opened to some people only is listed for those people alone (feature audit 1.2).
 *   2026-11-14 — The handbook carries the teams the person is in after their contexts
 *     (services/team/index-line.ts).
 *   2026-11-13 — The prompt tiers fill their {{variables}} from services/prompts/handbook-fill.ts, which
 *     GET /v1/agents/me/handbook fills from too (structure programme 2026-11, unit 2b).
 *   2026-11-08 — The handbook carries the person's context index (services/context/index-line.ts)
 *     for a session that holds memory:read, the same lines the handshake carries.
 *   2026-11-05 — aimeat_handbook_get's input schema is one module constant, so every server registers
 *     the same object and tools/list builds its JSON Schema once (codebase analysis 2026-11-03,
 *     decision 11b of 2026-11-05). The schema itself is unchanged.
 *   (2026-11-04) A new app is sent to the Atelier track; Classic stays for an app already on it.
 *   2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   2026-10-20 — Imports the MCP SDK v2 packages (@modelcontextprotocol/server, /node, /client) in place of @modelcontextprotocol/sdk, through the official codemod (SDK v2 migration step 4b).
 *   2026-10-20 — Tools register with mcp.registerTool(name, { description, inputSchema, annotations }, handler), the form the MCP SDK v2 keeps (plan doc-mvguy322f9se, step 3). No behaviour change.
 *   2026-12-13 -- tier "tours" and "tours/<id>": the guided tours of this node's own pages, with the
 *     link that starts each one (services/handbooks/page-tours.ts).
 *   v1.12.0 -- 2026-10-14 -- tier "places" and "places/admin": where things are on this node's own
 *     pages, with links (services/node-docs/places.ts), for "where do I find X".
 *   v1.11.0 -- 2026-10-11 -- tier "build-app/agent/<name>": the build instructions' section about
 *     one of the caller's own agents, for an app that shows that agent's work.
 *   v1.10.1 -- 2026-10-03 -- The `tier` description says "settings" also holds the system's words in
 *     plain language ("settings/concept.<id>"), the same meaning on every page and tool.
 *   v1.10.0 -- 2026-10-02 -- tier "settings" and "settings/<term>": the setting explanations the pages
 *     show behind a question mark, in English, Finnish and Spanish (services/node-docs/settings-explain.ts).
 *   v1.9.0 -- 2026-10-01 -- tier "features" and "features/<id>": what this node can do, in parts
 *     (services/node-docs/feature-map.ts), for an AI that knows the need and looks for the one thing to offer.
 *   v1.8.0 -- 2026-10-01 -- The handbook ends, while the owner's path is not walked, with where they
 *     stand on it and the guided-journey skill to load (services/situation/journey-state.ts).
 *   2026-09-27 — Agent-facing texts use industry terms: door, surface and the house became endpoint, tool, interface, page or this server (docs/coding-guidelines/shell-and-git.md).
 *   v1.7.1 -- 2026-09-26 -- The caller's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps a visitor from another node whole (secaudit 2026-09, F-1).
 *   2026-09-19 — aimeat_handbook_get serves the ATELIER specification in parts
 *     ("build-app-atelier", "build-app-atelier/<id>"). It had no MCP door at all, so a chat could
 *     not read the guide of the track a new app is built on.
 *   v1.0.0 -- 2026-03-21 -- Initial creation: 1 tool for managed system prompt retrieval via MCP
 *   v1.1.0 -- 2026-05-27 -- Rename tool from aimeat_prompts_get to aimeat_handbook_get
 *   v1.2.0 -- 2026-05-29 -- Add tool annotations (title + readOnlyHint) from shared
 *     annotations.ts for Connectors Directory compliance.
 *   v1.3.0 -- 2026-05-30 -- MCP audit Phase 1: tool descriptions sourced from canonical catalog via descriptionFor().
 *   v1.4.0 -- 2026-05-30 -- aimeat_handbook_get gains optional `surface` param → returns the v2
 *     per-role surface handbook (handbookForRole); tier now optional (defaults tier1).
 *   v1.6.0 -- 2026-09-18 -- A call with no arguments returns the handbook of the surface the session
 *     is on (`full` on /v1/mcp), followed by which of this node's skills fits which situation.
 *     It returned the REST tier-1 handbook with {{variables}} unfilled, which names no MCP tool;
 *     the server instructions send every agent here first, and five of nine cold-agent baseline
 *     tasks opened with it. `surface` takes all seven roles (it took four, so three handbooks
 *     could not be read over MCP), and a tier asked for by name has its variables filled.
 *   v1.7.0 -- 2026-09-18 -- `tier: "build-app"` returns the first of the four parts of the build
 *     specification every app needs, with an index of the rest; `"build-app/<id>"` returns one
 *     part or one section. It answered
 *     "Prompt not found", because the specification is code-built and this tool read managed
 *     prompts only.
 *   v1.5.0 -- 2026-08-22 -- The surface handbook carries the proactive guidance while the owner
 *     keeps that setting on (services/mcp/proactive-mode.ts). Tier prompts are left alone on purpose:
 *     that response reports a managed prompt's own content, and appending to it would misreport it.
 */

import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { INPUT_LIMITS } from '../models/input-limits.js';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { annotationsFor } from './annotations.js';
import { descriptionFor } from '../tool-catalog/shape.js';
import { handbookForRole } from '../services/handbooks/index.js';
import { proactiveGuidance } from '../services/mcp/proactive-mode.js';
import { contextIndexLine } from '../services/context/index-line.js';
import { readsAsOwner } from '../services/owner-scope/scope-read.js';
import { teamIndexLine } from '../services/team/index-line.js';
import { learnedRulesLine } from '../services/learned-rules/index-line.js';
import { skillsBySituation } from '../services/skill/skills-by-situation.js';
import { journeyHandbookFor } from '../services/situation/journey-state.js';
import { welcomeHandbookFor } from '../services/home/welcome.js';
import { substituteVariables } from '../services/prompts/variables.js';
import { handbookFill } from '../services/prompts/handbook-fill.js';
import { CLASSIC_RETIRED_NOTICE, retiredPieceId } from '../services/builder/classic-retired.js';
import { buildAppAgentContext } from '../services/builder/app-agent-context.js';
import { readerForAgent } from '../services/classification/reader.js';
import type { CallerContext } from '../services/caller-context.js';
import { buildAtelierPrompt } from '../services/builder/atelier-prompt.js';
import { atelierPieceIds } from '../services/builder/atelier-layers.js';
import { atelierPieceWithBook } from '../services/builder/atelier-book.js';
import { atelier2Piece, atelier2PieceIds } from '../services/builder/atelier-2-prompt.js';
import { isAnonymousPrincipal } from '../auth/anonymous-principal.js';
import { toolError } from './tool-error.js';
import { parseGaiiLoose, localAccountName } from '../utils/gaii.js';
import { V2_ROLES, toolsForSurface, type SurfaceRole } from '../tool-catalog/surfaces.js';
import { featureMapPiece, featureMapPieceIds } from '../services/node-docs/feature-map.js';
import { settingsExplainPiece, settingsExplainPieceIds } from '../services/node-docs/settings-explain.js';
import { placesPiece, placesPieceIds } from '../services/node-docs/places.js';
import { pageTourPiece, pageTourPieceIds } from '../services/handbooks/page-tours.js';
import { activeSystemPrompt } from '../services/prompts/prompt-read.js';
import { readHandbookModule } from '../services/prompts/handbook-module.js';

/**
 * The input of aimeat_handbook_get: one object for the process, not one per server, so tools/list
 * builds its JSON Schema once (mcp/tool-schema-cache.ts; codebase analysis 2026-11-03, decision 11b
 * of 2026-11-05).
 */
const HANDBOOK_GET_INPUT = z.object({
    tier: z.string().max(INPUT_LIMITS.id).optional().describe('A REST-style tier handbook or a managed prompt by id (e.g. "tier1", "tier2", or a custom prompt ID), for an agent that works over HTTP. Leave it out over MCP: the handbook for your own surface comes back. "build-app-atelier-2" is what a NEW app that keeps records (tasks, projects, bookings, customers) is built with: one short text, and "build-app-atelier-2/<id>" is a section it lists. "build-app-atelier" is the first part of the first Atelier specification, for every other app (a game, a page that keeps nothing) and for changing an app made with it, and "build-app-atelier/<id>" is one of the parts it lists or one of the platform sections "build-app-atelier/platform" lists. "features" lists what this node can do, by area, and "features/<id>" is one area: read it once you know what the person needs, to offer the one thing that fits. "places" says where each page of Settings & Controls is, with the sections inside it and a link to each, and "places/admin" does the same for the admin pages: read it when the person asks where to find something on the pages of this AIMEAT. "tours" lists the pages of this AIMEAT that have a guided tour, each with the link that opens the page and starts its tour, and "tours/<id>" is one tour\'s steps in English, Finnish and Spanish: read it when the person asks what is on a page or wants to be shown around it. "settings" lists, first, the words this system uses (organism, agent, morsel and others), each in plain language, then the settings the pages explain behind a question mark, by area. "settings/<term>" is one of them in English, Finnish and Spanish. "settings/concept.<id>" is a word, for example "settings/concept.organism": read it before you use the word with the person or when they ask what it is, and give the word that meaning, which every page and tool uses too. Any other term is a setting: read it when the person asks what it means or which value to pick.'),
    surface: z.enum(V2_ROLES as unknown as [SurfaceRole, ...SurfaceRole[]]).optional().describe('Read another interface\'s handbook than your own. Leave it out to get the one for the interface you are connected to.'),
    module: z.string().max(INPUT_LIMITS.id).optional().describe('Optional handbook module name, such as tasks or messages.'),
});

export function registerPromptsTools(
    mcp: McpServer,
    storage: Storage,
    config: AimeatConfig,
    getAgentGaii: () => string,
    _emitResourceUpdated: (agentGaii: string, uri: string) => void,
    _emitResourceListChanged: (agentGaii: string) => void,
    /** The surface this session is connected to. 'all' is /v1/mcp, which carries every tool. */
    role: SurfaceRole | 'all' = 'all',
    /** The session's caller (services/caller-context.ts): its scopes, for a tier that reads account data. */
    caller?: () => CallerContext,
): void {

    // ── Tool 1: aimeat_handbook_get ──
    mcp.registerTool(
        'aimeat_handbook_get',
        {
            description: descriptionFor('aimeat_handbook_get'),
            inputSchema: HANDBOOK_GET_INPUT,
            annotations: annotationsFor('aimeat_handbook_get'),
        },
        async ({ tier, surface, module }) => {
            // One module, in the order the CLI dispatch reads the fields: a tier first, then a
            // module, then a surface. The text is the one GET /v1/agents/me/handbook/:module serves.
            if (module && !tier) {
                const read = await readHandbookModule({ storage, config }, getAgentGaii(), module);
                if (!read.ok) return toolError(read.code, read.message);
                return { content: [{ type: 'text' as const, text: JSON.stringify({ tier: '1', module: read.module, content: read.content }) }] };
            }
            // The handbook an MCP agent gets when it asks for "the handbook", which is what the
            // server instructions tell it to do first: the one for the surface it is on, and the
            // whole-node one on /v1/mcp. Until 2026-09-18 a call with no arguments returned the
            // REST tier-1 handbook with its {{variables}} unfilled: a boot sequence of HTTP calls
            // and a cron watchdog, naming no MCP tool, which is what five of nine cold-agent
            // baseline tasks opened with. A tier is still served when it is asked for by name.
            // A tier asked for by name wins over `surface`, as in the CLI dispatch.
            if (!tier) {
                const which: SurfaceRole = surface ?? (role === 'all' ? 'full' : role);
                const ownerName = localAccountName(getAgentGaii()) || undefined;
                // The same guidance the handshake carried, for the agent that treats the handbook
                // as its operating guide and re-reads it when a task is new to it. Appended to the
                // markdown rather than to a managed prompt's `content`, which has to keep saying
                // what that prompt actually says.
                const guidance = await proactiveGuidance(storage, config, ownerName);
                // Which skill fits which situation, from this node's own registry. Only where the
                // surface carries the tool that loads one.
                const canLoadSkills = role === 'all' || toolsForSurface(role).has('aimeat_skill_get');
                const skills = canLoadSkills ? await skillsBySituation(storage, config, ownerName ?? null) : '';
                // Where the person stands on their path, while it is not walked: it names the
                // guided-journey skill, so an AI that read only this page still finds it.
                const journey = await journeyHandbookFor(storage, config, ownerName);
                // A new account's welcome, while no AI of theirs has acknowledged it: tell the
                // person where things are, then write the record that ends it (home/welcome.ts).
                const welcome = await welcomeHandbookFor(storage, config, ownerName);
                // The person's contexts, the same lines the handshake carried, for a client that
                // cut the instructions before them. Only to a session that can open them.
                const session = caller?.();
                const contexts = session && session.has('memory:read')
                    ? await contextIndexLine(storage, config, ownerName,
                        // An agent by its identity, so the lines name what its memory read admits (C7).
                        parseGaiiLoose(getAgentGaii()).agent !== '' ? { principal: getAgentGaii(), readsAll: readsAsOwner(session) } : false,
                        Date.now(),
                        readerForAgent({ storage, config }, getAgentGaii(), session.scopes))
                    : null;
                // The teams the person is in, the same lines the handshake carried.
                const teams = session && session.has('memory:read') ? await teamIndexLine(storage, ownerName, getAgentGaii()) : null;
                // Every rule the person approved for the AIs they use; the handshake carried those that fit.
                const rules = await learnedRulesLine(storage, config, ownerName, getAgentGaii(), { all: true });
                const text = [rules, handbookForRole(which), skills, welcome, journey, contexts, teams, guidance].filter(Boolean).join('\n\n');
                return { content: [{ type: 'text' as const, text }] };
            }
            const tierKey = tier;
            // The build specification is code-built, not a managed prompt, so the lookup below
            // never found it: every cold-agent build run asked for `build-app` here and was told
            // "Prompt not found", and then built without the text the app-builder skill calls law.
            // Served in pieces, because the whole of it is more than one tool result carries: even
            // the 66 kB core never reached the model in the first measured run (the client wrote
            // it to a file a chat cannot read). "build-app" is the first of four parts.
            // The agent section for an app that shows one agent's work, read from the caller's own
            // account (services/builder/app-agent-context.ts). Before the specification's own parts,
            // because its id begins with the same word.
            if (tierKey.startsWith('build-app/agent/')) {
                // The section describes a record of an agent's memory, so it takes the word the
                // REST route takes, asked of this session.
                const session = caller?.();
                if (!session || !session.has('memory:read')) {
                    return toolError('SCOPE_DENIED', 'Reading what one of the owner\'s agents produces takes memory:read, which this session does not hold.');
                }
                const ownerName = localAccountName(getAgentGaii());
                const ctx = await buildAppAgentContext({ config, storage }, ownerName, tierKey.slice('build-app/agent/'.length),
                    readerForAgent({ storage, config }, getAgentGaii(), session.scopes));
                if (!ctx.ok) return toolError(ctx.code, ctx.message);
                const next = 'Next: read the build specification, aimeat_handbook_get { tier: "build-app-atelier" }.';
                return { content: [{ type: 'text' as const, text: `${ctx.text}\n${next}\n` }] };
            }
            // The Classic specification is retired (2026-11-19): "build-app" and "build-app/<id>" answer
            // with the Atelier part or platform section the Classic id now has, the first part behind
            // the retired notice (services/builder/classic-retired.ts), as the REST routes do.
            if (tierKey === 'build-app' || tierKey.startsWith('build-app/')) {
                const asked = tierKey.slice('build-app/'.length) || 'start';
                const id = retiredPieceId(asked);
                const full = buildAtelierPrompt(config, { mode: 'new', lang: 'en' }).full;
                const piece = id ? await atelierPieceWithBook(full, id, config, storage,
                    isAnonymousPrincipal({ sub: getAgentGaii() }) ? null : getAgentGaii()) : null;
                if (piece) return { content: [{ type: 'text' as const, text: piece.id === 'start' ? CLASSIC_RETIRED_NOTICE + piece.text : piece.text }] };
                return toolError('NOT_FOUND', `The Classic build specification is retired, and "${asked}" has no place in the Atelier specification that replaced it. It has: ${atelierPieceIds().join(', ')}. Ask for "build-app-atelier" to read the first part, which lists the others.`);
            }
            // Atelier 2, for a new app that keeps records: a specification of its own (services/builder/atelier-2-prompt.ts).
            if (tierKey === 'build-app-atelier-2' || tierKey.startsWith('build-app-atelier-2/')) {
                const id = tierKey.slice('build-app-atelier-2/'.length) || 'start';
                const piece = await atelier2Piece(id, config, storage,
                    isAnonymousPrincipal({ sub: getAgentGaii() }) ? null : getAgentGaii());
                if (piece) return { content: [{ type: 'text' as const, text: piece.text }] };
                return toolError('NOT_FOUND', `The Atelier 2 build specification has no section "${id}". It has: ${atelier2PieceIds().join(', ')}. Ask for "build-app-atelier-2" to read the text that lists them.`);
            }
            // The Atelier specification had no MCP door at all until 2026-09-19: it is 68 kB, a
            // chat with no HTTP tool could not read it, and the track every app is meant to be
            // built on was therefore the one whose guide a chat could not open.
            if (tierKey === 'build-app-atelier' || tierKey.startsWith('build-app-atelier/')) {
                const full = buildAtelierPrompt(config, { mode: 'new', lang: 'en' }).full;
                const id = tierKey.slice('build-app-atelier/'.length) || 'start';
                // Part `book` arrives with the Design Book's map in it (build-atelier-book.ts).
                // The map names the reader: a genre grown out of an app opened to some people only is
                // on it for those people alone (design-book/grown-genre.ts).
                const piece = await atelierPieceWithBook(full, id, config, storage,
                    isAnonymousPrincipal({ sub: getAgentGaii() }) ? null : getAgentGaii());
                if (piece) return { content: [{ type: 'text' as const, text: piece.text }] };
                return toolError('NOT_FOUND', `The Atelier build specification has no part "${id}". It has: ${atelierPieceIds().join(', ')}. Ask for "build-app-atelier" to read the first part, which lists the others.`);
            }
            // What this node can do, in parts (services/node-docs/feature-map.ts): read after the need is
            // known, to offer the one thing that fits.
            if (tierKey === 'features' || tierKey.startsWith('features/')) {
                const id = tierKey.slice('features/'.length) || 'start';
                const piece = featureMapPiece(id);
                if (piece) return { content: [{ type: 'text' as const, text: piece.text }] };
                return toolError('NOT_FOUND', `The feature map has no part "${id}". It has: ${featureMapPieceIds().join(', ')}. Ask for "features" to read the list of areas.`);
            }
            // Where things are on this node's own pages, with links (services/node-docs/places.ts): read when
            // the person asks where to find something in Settings & Controls or on the admin pages.
            if (tierKey === 'places' || tierKey.startsWith('places/')) {
                const id = tierKey.slice('places/'.length) || 'start';
                const piece = placesPiece(id, config.baseUrl);
                if (piece) return { content: [{ type: 'text' as const, text: piece.text }] };
                return toolError('NOT_FOUND', `The list of places has no part "${id}". It has: ${placesPieceIds().map(p => p === 'start' ? 'places' : 'places/' + p).join(', ')}.`);
            }
            // The guided tours of this node's own pages (services/handbooks/page-tours.ts): read when the
            // person asks what is on a page or wants to be shown around it.
            if (tierKey === 'tours' || tierKey.startsWith('tours/')) {
                const id = tierKey.slice('tours/'.length) || 'start';
                const piece = pageTourPiece(id, config.baseUrl);
                if (piece) return { content: [{ type: 'text' as const, text: piece.text }] };
                return toolError('NOT_FOUND', `The guided tours have no part "${id}". They have: ${pageTourPieceIds().map(p => p === 'start' ? 'tours' : 'tours/' + p).join(', ')}.`);
            }
            // The setting explanations the pages show behind a question mark, in parts
            // (services/node-docs/settings-explain.ts): read when the person asks what a setting means.
            if (tierKey === 'settings' || tierKey.startsWith('settings/')) {
                const id = tierKey.slice('settings/'.length) || 'start';
                const piece = settingsExplainPiece(id);
                if (piece) return { content: [{ type: 'text' as const, text: piece.text }] };
                return toolError('NOT_FOUND', `The setting explanations have no part "${id}". They have: ${settingsExplainPieceIds().join(', ')}. Ask for "settings" to read the list of settings.`);
            }
            // Normalize tier aliases used in routes (tier1 → tier-1, etc.)
            const normalized = tierKey
                .replace(/^tier(\d)$/, 'tier-$1')
                .replace(/^(\d)$/, 'tier-$1');

            // Filled the way GET /v1/agents/me/handbook fills them. This door returned the raw
            // text, so an agent read "You are AIMEAT agent {{gaii}} on node {{node_id}}".
            // The values come from services/prompts/handbook-fill.ts, which that route fills from too.
            const { vars } = await handbookFill({ storage, config }, getAgentGaii());
            const fill = (content: string) => substituteVariables(content, vars);

            const record = await activeSystemPrompt(storage, normalized);
            if (!record) {
                // Try the original key as a fallback
                const fallback = await activeSystemPrompt(storage, tierKey);
                if (!fallback) {
                    return {
                        content: [{
                            type: 'text' as const,
                            text: `Prompt not found or not active: ${tierKey}`,
                        }],
                        isError: true,
                    };
                }

                return {
                    content: [{
                        type: 'text' as const,
                        text: JSON.stringify({
                            id: fallback.id,
                            name: fallback.name,
                            description: fallback.description,
                            content: fill(fallback.content),
                            group: fallback.group,
                            variables: fallback.variables,
                        }),
                    }],
                };
            }

            return {
                content: [{
                    type: 'text' as const,
                    text: JSON.stringify({
                        id: record.id,
                        name: record.name,
                        description: record.description,
                        content: fill(record.content),
                        group: record.group,
                        variables: record.variables,
                    }),
                }],
            };
        },
    );
}
