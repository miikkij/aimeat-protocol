/**
 * @file src/tool-catalog/definitions/teams.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description aimeat_team_setup and aimeat_team_status: set up one or many teams with a dry run
 *   first, and read where the person's teams stand. On all three surfaces: the node's MCP endpoint
 *   (src/mcp/teams.ts), the connector MCP and the CLI dispatch (src/tool-dispatch/tool-call-defs-teams.ts),
 *   the last two over POST /v1/teams/setup and GET /v1/teams/status. One implementation:
 *   services/team/.
 * @structure teamTools
 * @usage imported by tool-catalog/definitions.ts
 * @version-history
 *   2026-12-30 -- AI first: the text says when an agent acts without a new question (Jouni, 2026-12-30).
 *   2026-12-26 — aimeat_team_waiting: a lead also gets what names somebody who is not in the team.
 *   2026-12-25 — Every entry says whether its answer can hold another account's text (othersText).
 *   v1.3.1 — 2026-12-11 — aimeat_team_setup says that `approval_gate: false` from an agent waits for a lead.
 *   v1.3.0 — 2026-12-05 — aimeat_team_onboarding_done without `organism_id` records the node's own
 *     onboarding of a person in no team, over POST /v1/ai-onboarding.
 *   v1.3.0 — 2026-12-05 — aimeat_team_onboarding_done takes `ai_tools`; aimeat_team_setup names `ai_tool_names`.
 *   v1.2.0 — 2026-11-15 — aimeat_team_onboarding_done (T11), over POST /v1/teams/:id/onboarding.
 *   v1.1.0 — 2026-11-15 — aimeat_team_decision_share (T19), over POST /v1/teams/:id/decisions/:decision/share.
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n).
 */
import { z } from 'zod';
import { agentEverywhere, type AimeatToolDefinition } from './types.js';
import { TeamSetupTeams, TeamDecisionShareBody } from '../../models/write-body-schemas.js';

/** The same bounded shape POST /v1/teams/setup validates its body with. */
const teamsShape = TeamSetupTeams;

export const teamTools = [
    {
        name: 'aimeat_team_setup',
        description: 'Set up one team or many in one call, or add leads and members to a team you lead. A team is an organism with three workspaces (shared knowledge with the team context, decisions, waiting for you), a team skill that every member\'s AI reads, and one or more leads. Send what you know (names, addresses, who leads) and fill nothing else in: the defaults cover the rest. ALWAYS call first with dry_run true (the default). Call again with dry_run false when the person\'s request or your task covers what it would make; otherwise show it to them and ask first; a correction is one more dry run. Write the team name in fi, en and es under `names`, and the description under `descriptions`, so a member who reads English does not see Finnish; the workspaces are named in every language by the node. People are invited, never added; a lead becomes a lead on accepting. Whether an address has an account is not told. Each team in the answer has `people` with a result each (creator, lead_now, invite, invited, already, refused) and `problems` when something in it failed. A lead may set `ai_tool_names: true` on a team so that its onboarding record keeps which AI tools each member names; off, the default, only sums by tool name are kept. `approval_gate: false` asked by an agent waits for a lead: the answer\'s `changes.approval_gate_held` names the approval, the gate stays on, and the same call turns it off after a lead approved it.',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Set Up Teams', readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: true },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            teams: { type: 'array', required: true, description: 'The teams, at most 30, each with at most 200 people.', zod: teamsShape },
            dry_run: { type: 'boolean', description: 'True (the default) shows what would be made and makes nothing. False makes it; inviting people then also needs organism:invite.' },
        },
    },
    {
        name: 'aimeat_team_waiting',
        description: 'Everything that waits for the person across their teams, in one read: the open records of each team\'s "Waiting for you" workspace that name them, or name nobody who is in the team when they lead it, the team approvals they may decide, and under `to_decide` what another tool decides: work that came from another team or came back to them, what a lead decides between a unit and its teams, and what you proposed to a team. Use it when the person asks "what waits for me". To decide a waiting record, write its status (approved, rejected or done) with aimeat_workspace_write in that workspace\'s `waiting` space; a team approval is decided by the person signed in, at its `decide_url`. A row of `to_decide` has how many (`count`), the title of the oldest (`first`) and the tool that reads and decides them (`act_with`).',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'What Waits for You', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {},
    },
    {
        name: 'aimeat_team_decision_share',
        description: 'Share one decision of a team with other teams the person is in, or withdraw such a share. The node writes a copy into each named team\'s Decisions that says which team and decision it came from; a withdrawal is a new record marked withdrawn, nothing is deleted. A team the person is not in is refused with the reason: then ask one of its members or leads to share it there. ALWAYS call first with dry_run true (the default). Call again with dry_run false when the person\'s request or your task covers those teams; otherwise tell them which teams get it and ask first. The decision id is the record id in the team\'s Decisions (from aimeat_workspace_read).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Share a Team Decision', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', required: true, description: 'The team the decision is in.' },
            decision: { type: 'string', required: true, description: 'The decision\'s record id in that team\'s Decisions.' },
            to: { type: 'array', required: true, description: 'The organism_id of each team to share it with, at most 20.', zod: TeamDecisionShareBody.shape.to },
            withdraw: { type: 'boolean', description: 'True withdraws an earlier share from those teams.' },
            dry_run: { type: 'boolean', description: 'True (the default) shows what would be written and writes nothing.' },
        },
    },
    {
        name: 'aimeat_team_onboarding_done',
        description: 'Record that the person went through an AI onboarding, for themselves. With `organism_id`: the team\'s onboarding, the team skill\'s section on how this team uses AI, which you went through with them. Without `organism_id`: the node\'s own onboarding for a person who is in no team, the built-in skill `aimeat-ai-onboarding` (aimeat_skill_get), which you went through with them. Call it only after they said they understood it, in their own words; never on their behalf without asking, and never for another person: the record is always the caller\'s own. The node keeps who, which version of the guide and when, as a record of one measure taken to support AI literacy (EU AI Act article 4). Calling it again for the same version records nothing new. aimeat_team_status says under `ai_onboarding` whether a team member has done it. A team\'s onboarding (with `organism_id`) also asks which AI tools the person uses at work: pass their answer as `ai_tools`. Before you ask, tell them what happens to the answer, from `ai_onboarding.tool_names_kept` of aimeat_team_status: when it is false, the server keeps only that they answered, and the tool names count as sums no person is named in; when it is true, their team lead asked for names, so the team\'s record also keeps which tools they named and the leads see it. They may decline; then leave `ai_tools` out. An answer counts once per person and team (`ai_tools.already_answered` says a later one changed nothing).',
        caller: 'agent', othersText: 'none',
        visibility: agentEverywhere,
        annotations: { title: 'Team AI Onboarding Done', readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:write',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', description: 'The team. Leave it out for a person who is in no team: the node\'s own onboarding is recorded.' },
            ai_tools: { type: 'array', description: 'With organism_id: the AI tools the person said they use at work, by their common names, such as ["Claude", "ChatGPT", "Cursor"]; at most 20. An empty list records the answer "none". Leave it out when they did not answer.', zod: z.array(z.string().max(80)).max(20) },
        },
    },
    {
        name: 'aimeat_team_status',
        description: 'Where the person\'s teams stand, or one team: its name in the person\'s language, the leads, every member and whether their own AI is connected, the AI onboarding (`ai_onboarding`: who did it, whether you answered which AI tools you use, and whether the team keeps the tool names per member), the team context (what the team does and what is open), the team skill to load with aimeat_skill_get, and the three workspaces. For one team also `work`: how much finished work the members handed to each other in the last 30 days and why some came back, as counts that name nobody; null while there is too little to count. A lead also sees the invitations still open. Read it before you answer or write anything about a team, and when the person asks who has not connected an AI yet.',
        caller: 'agent', othersText: 'always',
        visibility: agentEverywhere,
        annotations: { title: 'Team Status', readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false },
        scope: 'organism:read',
        surfaces: ['agent', 'service'],
        input: {
            organism_id: { type: 'string', description: 'One team. Leave out for all of the person\'s teams.' },
        },
    },
] as const satisfies readonly AimeatToolDefinition[];
