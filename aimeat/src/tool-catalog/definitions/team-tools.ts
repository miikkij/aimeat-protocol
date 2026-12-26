/**
 * @file src/tool-catalog/definitions/team-tools.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entry of aimeat_team_tools: the apps a team uses, and how one person's app becomes
 *   the whole unit's. Over /v1/teams/:id/tools (routes/organisms/team-tools.ts).
 *
 *   WHY IT IS A TOOL. The state of an app is counted over teams the reader is not in, and an app is taken
 *   into use only when the whole team can open it. A memory or workspace write does neither.
 * @structure TEAM_TOOLS_CANDIDATES · TEAM_TOOLS_ACTION_SCOPES · teamToolsTools
 * @usage imported by tool-catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-26 — remove: only a lead ends what all the unit's teams use.
 *   v1.1.0 — 2026-12-25 — `q`, and at most TEAM_TOOLS_CANDIDATES candidates in one answer.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const TEAM_TOOLS_ACTIONS = ['read', 'add', 'remove', 'everyone'] as const;
/** Candidates in one answer to an AI, on both MCP surfaces. The page's choice lists more. */
export const TEAM_TOOLS_CANDIDATES = 20;
/** The word each action needs, as the routes ask it; tool-catalog/action-scopes.ts reads it. */
export const TEAM_TOOLS_ACTION_SCOPES: Record<string, string> = Object.fromEntries(
    TEAM_TOOLS_ACTIONS.map(a => [a, a === 'read' ? 'organism:read' : 'organism:write']));

export const teamToolsTools = [
    {
        name: 'aimeat_team_tools',
        description: 'The apps a team uses, so that what one person made becomes everybody\'s tool and nobody builds it twice. Use it when your owner asks what tools the team has, says an app turned out useful for the others too, or is about to build something the team may already have. '
            + 'An app\'s state follows from use: "none" while no team uses it, "team" from the first team on, "everyone" when a unit took it into use for all its teams. '
            + 'Anybody in the team: "read" (each app with its address, who made it, what the team uses it for, its state and how many teams use it; `candidates` are apps the whole team can open and does not use yet, the ones used by the most teams of the same unit first, at most 20; when `more_candidates` is true, look for one with `q`) · "add" { app, note? } (take an app into the team\'s use; `note` says what for; call again to change the note) · "remove" { app } (whoever added it, or a lead; only a lead while all the unit\'s teams use it; the app itself stays). '
            + 'The lead of a unit: "everyone" { app, on? } (into use for all the unit\'s teams, their leads are told; on: false ends it). '
            + 'The whole team must be able to open the app: NOT_OPEN_TO_TEAM names who can open it to them. Its maker is told that a team took it into use, not which team. Say to your owner what you will add or remove, and where, before you do it.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Apps a Team Uses', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', enum: [...TEAM_TOOLS_ACTIONS], description: 'What to do. Default "read".' },
            organism_id: { type: 'string', required: true, description: 'Your owner\'s team, or for "everyone" the unit (from aimeat_team_status).' },
            app: { type: 'string', description: 'For add, remove and everyone: "<owner>/<app>", or the address the app opens at.', zod: z.string().max(2000) },
            q: { type: 'string', description: 'For read: list only the candidates whose name, file name or description contains this text.', zod: z.string().max(200) },
            note: { type: 'string', description: 'For add: what the team uses it for, in one sentence. An empty text clears it.', zod: z.string().max(300) },
            on: { type: 'boolean', description: 'For everyone: true (the default) takes it into use for all the unit\'s teams, false ends that.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
