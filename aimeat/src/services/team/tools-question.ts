/**
 * @file src/services/team/tools-question.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The question "which AI tools do you use at work" outside the onboarding conversation
 *   (onboarding.ts keeps the answers): where the question stands across the node's teams, as counts
 *   for the operator; the operator's "ask again", which sends one notification to every team member
 *   who has not answered; and the person's own view, the teams that ask them and the operator's
 *   invitations to connect a program (services/ai-tools-inventory/invite.ts), which the Connect
 *   your AI page shows.
 *
 *   COUNTS ONLY FOR THE OPERATOR. The standing is how many memberships there are and how many have
 *   an answer. Who answered stays in each team's own record.
 * @structure ToolsQuestionStanding · toolsQuestionStanding · askToolsQuestionAgain · MyToolsQuestion ·
 *   myToolsQuestion
 * @usage const standing = await toolsQuestionStanding(storage);
 * @version-history
 *   2026-12-24 — myToolsQuestion names no team whose organism does not admit the agent that asks.
 *   v1.0.0 — 2026-12-05 — Initial (wish-varjoagenttien-kartoitus).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { notify } from '../notify.js';
import { readInvitations, type ToolInvitation } from '../ai-tools-inventory/invite.js';
import { readTeamRecord, teamDisplayName, TEAM_ORGANISM_TYPES } from '../team-record/record.js';
import { readTeamToolAnswers, toolAnswerSummary } from './onboarding.js';
import { listTeamsOf, MAX_TEAMS_LISTED } from './status.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** How many organisms one scan looks through, as the operator's teams view does. */
const TEAMS_SCAN = 1000;
/** Where a person answers the question signed in. */
export const TOOLS_QUESTION_PAGE = '/v1/profile?tab=mcp';

export interface ToolsQuestionStanding {
    /** Teams on this node. */
    teams: number;
    /** Active memberships in those teams: a person in two teams is asked in both. */
    memberships: number;
    /** Memberships that have an answer. */
    answers: number;
    /** False when the node has more organisms than one scan reads. */
    complete: boolean;
}

/** The standing, and per account the teams that still wait for their answer. */
async function scan(storage: Storage): Promise<ToolsQuestionStanding & { waiting: Map<string, string[]> }> {
    const organisms = await storage.listOrganisms({ perPage: TEAMS_SCAN, archived: 'exclude' });
    const waiting = new Map<string, string[]>();
    let teams = 0;
    let memberships = 0;
    let answers = 0;
    for (const organism of organisms) {
        if (!TEAM_ORGANISM_TYPES.has(String(organism.type ?? ''))) continue;
        if (!(await readTeamRecord(storage, organism.id))) continue;
        teams++;
        const accounts = (await storage.listMembers(organism.id)).filter(m => m.status === 'active').map(m => m.ghii);
        const { answered } = toolAnswerSummary(await readTeamToolAnswers(storage, organism.id));
        memberships += accounts.length;
        for (const account of accounts) {
            if (answered.has(account)) { answers++; continue; }
            waiting.set(account, [...(waiting.get(account) ?? []), organism.id]);
        }
    }
    return { teams, memberships, answers, complete: organisms.length < TEAMS_SCAN, waiting };
}

/** Where the question stands across the node's teams, as counts. */
export async function toolsQuestionStanding(storage: Storage): Promise<ToolsQuestionStanding> {
    const { teams, memberships, answers, complete } = await scan(storage);
    return { teams, memberships, answers, complete };
}

/** Send one notification to every team member who has not answered. Answers the standing and how many were asked. */
export async function askToolsQuestionAgain(deps: Deps): Promise<ToolsQuestionStanding & { asked: number }> {
    const { waiting, ...standing } = await scan(deps.storage);
    for (const account of waiting.keys()) {
        await notify(deps.storage, `${account}@${deps.config.nodeId}`, {
            type: 'ai_tools_question',
            title: 'Which AI tools do you use at work?',
            body: 'Your team asks which AI tools you use at work. Tell your own AI, or answer on the page Connect your AI. The answer counts as a sum by tool name.',
            link: TOOLS_QUESTION_PAGE,
            i18n: { key: 'ai_tools_question', vars: {} },
        });
    }
    return { ...standing, asked: waiting.size };
}

export interface MyToolsQuestion {
    /** The caller's teams and where the question stands in each. */
    teams: { organism_id: string; name: string; tool_names_kept: boolean; answered_at: string | null; ai_tools?: string[] }[];
    /** The operator's open invitations to connect a program. */
    invitations: ToolInvitation[];
    connect_url: string;
}

/** The question in the caller's own teams, and the operator's invitations to them. */
export async function myToolsQuestion(deps: Deps, caller: CallerContext): Promise<{ ok: false; status: 403; code: 'FORBIDDEN'; message: string } | ({ ok: true } & MyToolsQuestion)> {
    if (!caller.owner || caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Teams belong to an account of this node' };
    const locale = (await deps.storage.getGHIIByOwner(caller.owner))?.locale ?? null;
    const teams: MyToolsQuestion['teams'] = [];
    for (const { organism, team } of await listTeamsOf(deps.storage, caller.owner, MAX_TEAMS_LISTED, caller.principal)) {
        const { answered, tools } = toolAnswerSummary(await readTeamToolAnswers(deps.storage, organism.id));
        const mine = tools.get(caller.owner);
        teams.push({
            organism_id: organism.id, name: teamDisplayName(team, locale, organism.name),
            tool_names_kept: team.aiToolNames === true, answered_at: answered.get(caller.owner) ?? null,
            ...(mine ? { ai_tools: mine } : {}),
        });
    }
    return { ok: true, teams, invitations: await readInvitations(deps, caller.owner), connect_url: TOOLS_QUESTION_PAGE };
}
