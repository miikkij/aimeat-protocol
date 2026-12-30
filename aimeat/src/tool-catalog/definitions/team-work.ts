/**
 * @file src/tool-catalog/definitions/team-work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Catalog entries of how members' work reaches their team: aimeat_team_proposal (what an AI
 *   noticed in its owner's work that belongs to a team) and aimeat_team_start_message (a lead asks the
 *   members for a first matter, with a real one and a prompt). Over /v1/teams/:id/proposals and
 *   /v1/teams/:id/start-message (routes/organisms/team-work.ts).
 *
 *   WHY THEY ARE TOOLS. A plain workspace write already puts a decision into a team. The proposal is the
 *   step before it: compared with what the team has, kept from everybody but its owner, remembered when
 *   refused. The start message reads several people's teams and mailboxes, which no memory record does.
 * @structure TEAM_PROPOSAL_ACTION_SCOPES · teamWorkTools
 * @usage imported by tool-catalog/definitions.ts into the catalog
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.0.0 — 2026-12-24 — Initial.
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { startMessageTo, teamProposalItems } from '../../models/team-proposal-schemas.js';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';

export const TEAM_PROPOSAL_ACTIONS = ['list', 'propose', 'accept', 'dismiss', 'mode'] as const;
/** The word each action needs, as the routes ask it; tool-catalog/action-scopes.ts reads it. */
export const TEAM_PROPOSAL_ACTION_SCOPES: Record<string, string> = Object.fromEntries(
    TEAM_PROPOSAL_ACTIONS.map(a => [a, a === 'list' ? 'organism:read' : 'organism:write']));

export const teamWorkTools = [
    {
        name: 'aimeat_team_proposal',
        description: 'Bring what happened in your owner\'s work to their team without them writing it a second time. When a conversation, a mail or their notes hold something a team of theirs should know (a decision, an open matter, a task somebody took, something that waits for a person, a blocker that stops the work), propose it here. Only your owner sees a proposal; it becomes the team\'s when they say yes. '
            + 'Actions: "list" (what waits for their yes in one team) · "propose" { items: [{ kind, title, detail?, who?, source? }], accept? } (the node compares each with the team\'s records and answers under `left_out` what the team already has or your owner said no to; `like` names a record that resembles one, so ask whether it is the same matter) · '
            + '"accept" { ids, title?, detail? } (their yes; the words can change at the same time, for one id) · "dismiss" { ids, reason? } (their no; the same matter is not proposed again) · "mode" { direct } (true: what you propose to this team is written at once, false: it waits for a yes each time). '
            + 'Show your owner the proposals as a short list and ask once; send `accept: true` only when they already said yes to these words, and change "mode" only on their word. Propose what concerns the team, in words a member understands without the conversation, and leave out what is private or about a person. Read aimeat_team_status first when you do not know the team. '
            + 'To see what belongs to a team at the end of a conversation, the skill aimeat-team-work has the whole way of working.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Bring Work to the Team', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {
            action: { type: 'string', enum: [...TEAM_PROPOSAL_ACTIONS], description: 'What to do. Default "list".' },
            organism_id: { type: 'string', required: true, description: 'The team (from aimeat_team_status).' },
            items: { type: 'array', description: 'For propose: 1 to 20, each { kind: "decision" | "open" | "task" | "waiting" | "blocker" | "risk", title, detail?, who?, source? }.', zod: teamProposalItems },
            accept: { type: 'boolean', description: 'For propose: true when your owner already said yes to exactly these; they are written into the team at once.' },
            ids: { type: 'array', description: 'For accept and dismiss: the proposals (tp_…), from "list" or "propose".', zod: z.array(z.string().max(INPUT_LIMITS.id)).min(1).max(50) },
            title: { type: 'string', description: 'For accept with one id: the title in your owner\'s changed words.', zod: z.string().max(300) },
            detail: { type: 'string', description: 'For accept with one id: the detail in your owner\'s changed words.', zod: z.string().max(2000) },
            reason: { type: 'string', description: 'For dismiss: why, in a few words. Only your owner sees it.', zod: z.string().max(300) },
            direct: { type: 'boolean', description: 'For mode: true writes what you propose to this team at once, false asks each time.' },
        },
    },
    {
        name: 'aimeat_team_start_message',
        description: 'For a lead: ask the members to start working together, with something real in their hands. Each member gets one message in the lead\'s name, and an email when their address is confirmed: one matter from the team\'s own records that waits for them or that nobody has taken, and a ready prompt for their own AI that takes it forward, or finds their first matter by looking at their work or by interviewing them. Use it when the lead says that nothing happens in the team, or that people have not started. '
            + 'ALWAYS call first with dry_run true (the default): it answers the exact text for each person and sends nothing. Call again with dry_run false when the lead\'s request or your task covers sending them; otherwise show who gets one and one of the texts, and ask first. One person gets at most one in seven days for one team; `result` says "recently" for one who had it. '
            + '`weekly` true sends it every Monday to the members who brought nothing to the team that week, and stops for a person after three with no result; false ends it. aimeat_team_status tells a lead under `start` how many were written to and how many of them brought something, as counts without names. '
            + 'Sending in the lead\'s name needs the permission messages:send-as-owner, and the team\'s approval gate holds a send by an agent that works for the team.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Get the Team Started', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The team your owner leads.' },
            to: { type: 'array', description: 'The account names to write to. Leave it out for every other member.', zod: startMessageTo },
            note: { type: 'string', description: 'The lead\'s own words, first in the message, at most 600 characters.', zod: z.string().max(600) },
            dry_run: { type: 'boolean', description: 'True (the default) shows each text and sends nothing.' },
            weekly: { type: 'boolean', description: 'Turn the weekly sending on or off, instead of sending now. The other fields are then not read.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
