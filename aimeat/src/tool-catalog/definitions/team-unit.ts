/**
 * @file src/tool-catalog/definitions/team-unit.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entry of aimeat_team_unit: a team belongs to a unit, its blockers go up to somebody
 *   who takes them, and the unit's decisions come down to be adopted. Over /v1/teams/:id/unit
 *   (routes/organisms/team-unit.ts).
 *
 *   WHY IT IS A TOOL. A plain workspace read reaches only the teams a person is a member of. The link shows
 *   the unit's lead the chosen matters of a team they are not in, which no memory or workspace call does.
 * @structure TEAM_UNIT_ACTION_SCOPES · teamUnitTools
 * @usage imported by tool-catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const TEAM_UNIT_ACTIONS = ['read', 'ask', 'shares', 'leave', 'answer', 'take', 'for_teams', 'adopt'] as const;
/** The word each action needs, as the routes ask it; tool-catalog/action-scopes.ts reads it. */
export const TEAM_UNIT_ACTION_SCOPES: Record<string, string> = Object.fromEntries(
    TEAM_UNIT_ACTIONS.map(a => [a, a === 'read' ? 'organism:read' : 'organism:write']));

const id = z.string().max(INPUT_LIMITS.id);

export const teamUnitTools = [
    {
        name: 'aimeat_team_unit',
        description: 'A project belongs to a team, a team to a department: a team\'s blockers go up to somebody who takes them forward, and the unit\'s decisions come down to be adopted. Use it when your owner says a project is stuck on something their team cannot settle, asks what the teams of their unit need, or wants a decision to reach every team. Both are teams; the unit\'s lead gets no access to a team\'s workspaces and sees only what the team chose to show. '
            + 'Anybody in the team: "read" (the unit, who there took each blocker and what they answered, the unit\'s decisions; for a lead also the teams in it, the blockers nobody has taken and each team\'s answer to a decision). '
            + 'The team\'s lead: "ask" { unit, blockers?, decisions? } (the unit\'s id or the address of its page; its lead says yes or no) · "shares" { blockers?, decisions? } (what the team shows there) · "leave" · "adopt" { decision, adopt, reason? } (adopt: true copies the unit\'s decision into the team\'s decisions; false needs the reason, which the unit reads). '
            + 'The unit\'s lead: "answer" { team, accept, reason? } (a team that asked; accept: false also ends a link, with the reason) · "take" { team, item, who?, note?, answer? } (your owner or a member of the unit takes the blocker, the team sees who; call again with `answer` when it is settled) · "for_teams" { decision, on } (ask the teams to adopt a decision of the unit). '
            + 'Say to your owner what will be shown or written and to whom before every action but "read". To put a blocker in a team, propose it with aimeat_team_proposal, kind "blocker".',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Teams and Their Unit', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', enum: [...TEAM_UNIT_ACTIONS], description: 'What to do. Default "read".' },
            organism_id: { type: 'string', required: true, description: 'Your owner\'s team: the team for "ask", "shares", "leave" and "adopt", the unit for "answer", "take" and "for_teams" (from aimeat_team_status).' },
            unit: { type: 'string', description: 'For ask: the unit\'s organism_id, or the address of its page, which its lead can give.', zod: z.string().max(2000) },
            blockers: { type: 'boolean', description: 'For ask and shares: whether the unit\'s lead sees the team\'s blockers and risks. True for ask when left out.' },
            decisions: { type: 'boolean', description: 'For ask and shares: whether the unit\'s lead sees the team\'s latest decisions. False for ask when left out.' },
            team: { type: 'string', description: 'For answer and take: the team in the unit, from "read".', zod: id },
            accept: { type: 'boolean', description: 'For answer: true takes the team into the unit, false says no or ends the link.' },
            item: { type: 'string', description: 'For take: the blocker\'s id, from "read".', zod: id },
            who: { type: 'string', description: 'For take: the member of the unit who takes it, by account name. Your owner when left out.', zod: id },
            note: { type: 'string', description: 'For take: what the unit\'s own record of it should say.', zod: z.string().max(2000) },
            answer: { type: 'string', description: 'For take: how it was settled, for the team to read.', zod: z.string().max(2000) },
            decision: { type: 'string', description: 'For for_teams and adopt: the decision\'s id, from "read" or the unit\'s decisions.', zod: id },
            on: { type: 'boolean', description: 'For for_teams: true asks the teams to adopt it, false takes the mark away.' },
            adopt: { type: 'boolean', description: 'For adopt: true adopts the unit\'s decision, false says no.' },
            reason: { type: 'string', description: 'For answer with accept false and adopt with adopt false: why, in a sentence the other lead reads.', zod: z.string().max(1000) },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
