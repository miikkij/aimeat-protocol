/**
 * @file src/services/team/status.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where a person's teams stand: the one implementation behind GET /v1/teams/status and
 *   the MCP tool aimeat_team_status, and the read an AI makes before it answers about a team.
 *
 *   For each team the caller is an active member of: its name in the caller's language, the leads,
 *   every member and whether that member's own AI is connected (an agent of theirs that has opened
 *   an MCP session, the node's own test for connected: services/agent/mcp-touch.ts), the team
 *   context, the team skill and the three workspaces. A lead also sees the invitations still open
 *   and which of them make a lead, so "who has not joined yet" is answered in one call.
 *
 *   A member sees the roster of a team they are in, as the organism members route shows it to an
 *   active member. Nobody outside the team gets anything: a team the caller is not in is NOT_FOUND.
 * @structure TeamStatus · listTeamsOf · teamContextRecord · teamStatusFor
 * @usage const teams = await teamStatusFor(storage, config, ownerName, locale, orgId);
 * @version-history
 *   2026-12-29 — The holder of a computer's connection is left out (security reading of consumer accounts phase 9).
 *   2026-12-28 — `ai_permission` names only the workspaces the reader may read (security review portion 88).
 *   2026-12-28 — The apps a team uses carry content risk marks for an AI reader (security review portion 88, F-4).
 *   2026-12-26 — teamContextRecord: the prompt asks of the same record whether AI may have it (prompt.ts).
 *   v1.12.2 — 2026-12-25 — An AI's last_seen is null when its owner hides their presence from the reader.
 *   v1.12.1 — 2026-12-24 — An agent the organism does not admit gets no team of it, as in the organism list.
 *   v1.12.0 — 2026-12-24 — `ai_permission` on the read of one team: what is written down about using AI on its material.
 *   v1.11.0 — 2026-12-24 — `tools` on the read of one team: the apps it uses (tools.ts).
 *   v1.10.0 — 2026-12-24 — `handover_waiting` on the read of one team (handover-view.ts).
 *   v1.9.0 — 2026-12-24 — `unit` and `unit_waiting` on the read of one team (unit-view.ts, unit-waiting.ts).
 *   v1.8.0 — 2026-12-24 — `week.from_work`, and for a lead `start`: the start message's weekly sending and
 *     its result as counts (start-message.ts).
 *   2026-12-23 — A team context held from an AI reader for its content risk marks is given by its key,
 *     `held`, with no summary and no core (security review portion 41).
 *   v1.7.0 — 2026-12-23 — `work`: what the members handed to each other, as counts without names.
 *   v1.6.2 — 2026-12-23 — An open invitation is shown as a lead's only while it still makes one (leads.ts
 *     leadInvitationHolds; security review portion 37).
 *   v1.6.1 — 2026-12-11 — The team context is the freshest copy the reader may see, as a workspace read
 *     shows a document, not the first copy the store returned.
 *   v1.6.0 — 2026-12-05 — `ai_onboarding.tool_names_kept` and `tools_answered`; a lead sees each member's named AI tools when the team keeps them.
 *   v1.5.0 — 2026-11-15 — `ai_onboarding`: who went through the team's AI onboarding (T11).
 *   v1.4.0 — 2026-11-15 — `approval_gate` (T7).
 *   v1.3.0 — 2026-11-14 — `week`: this week's decisions, open matters and what waits, as counts (T15).
 *   v1.2.0 — 2026-11-14 — `team_type`.
 *   v1.1.0 — 2026-11-14 — The team's last day, its dependencies, and for a lead each temporary member's day.
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T5, T13).
 */
import type { Storage, MemoryRecord, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { decideWorkspaceRead } from '../access-guard.js';
import { agentBarred } from '../place/agent-access.js';
import { presence } from '../contact/presence.js';
import { isOrganismOwner, organismOwners } from '../place/owners.js';
import { leadInvitationHolds } from './leads.js';
import { readTeamRecord, teamContextKey, teamDisplayName, teamGateOn, type TeamRecord } from '../team-record/record.js';
import { memoryTarget } from '../classification/labels.js';
import type { ContentReader } from '../classification/reader.js';
import { localAccountOf, ownerGhiiOf } from '../../utils/gaii.js';
import { teamWorkDigest, type TeamWorkDigest } from '../matters/work.js';
import { riskReaderOfContent } from '../content/risk-read.js';
import type { RiskFields } from '../content/app-words-risk.js';
import { heldRecords } from '../content/risk-titles.js';
import { teamWeekRecords } from './weekly-report.js';
import type { UnitView } from './unit-view.js';
import { startResult } from '../team-record/start-store.js';
import { permissionLine, type PermissionLine } from '../ai-permission/in-short.js';
import { withoutAnchors } from '../agent-record/anchor.js';
import { readTeamLiteracy, readTeamToolAnswers, literacySummary, toolAnswerSummary, teamSkillVersion } from './onboarding.js';

export const MAX_TEAMS_LISTED = 50;

export interface TeamMemberStatus {
    account: string;
    lead: boolean;
    ai: { connected: boolean; agents: { name: string; client: string | null; last_seen: string | null }[] };
}
export interface TeamStatus {
    organism_id: string;
    name: string;
    names: TeamRecord['names'];
    language: TeamRecord['language'];
    kind: TeamRecord['kind'];
    /** The team type (data/team-kit.ts TEAM_TYPES); "general" for a team made before types existed. */
    team_type: string;
    you_lead: boolean;
    leads: string[];
    members: TeamMemberStatus[];
    ai_connected: number;
    workspaces: TeamRecord['workspaces'];
    skill: string | null;
    /** On the read of one team: the permission to use AI on its material, or null when none is written down. */
    ai_permission?: PermissionLine | null;
    /** `held`: kept back from this AI reader for its content risk marks; the summary and the core are then empty. */
    context: { key: string; summary: string; core: string; updated_at: string | null; held?: true } | null;
    invitations?: { who: string; lead: boolean; sent_at: string }[];
    /** The team's last day (a project team), when it has one. */
    ends_on: string | null;
    /** The teams this one needs something from (the team map). */
    depends_on: { organism_id: string; what: string }[];
    /** A lead's view: the last day of each temporary membership, by account (or address hash before they join). */
    member_until?: Record<string, string>;
    /** Counts only: decisions made in the last seven days, open matters, what waits for a person, and what the members brought from their work in those days. */
    week: { decided: number; open: number; waiting: number; from_work: number };
    /**
     * A lead's view of the start message (start-message.ts): whether it goes weekly, and of the members
     * written to in 30 days, how many brought something to the team within a week. Null under three.
     */
    start?: { weekly: boolean; result: { sent: number; brought: number } | null };
    /**
     * On the read of one team: the unit it belongs to, with its decisions for the teams and who there took
     * which blocker (unit-view.ts), and what waits for you as a lead between a unit and its teams.
     */
    unit?: UnitView['unit'];
    unit_waiting?: { needs: 'ask' | 'blocker' | 'decision'; count: number; first: string }[];
    /** On the read of one team: work from other teams you can take, and your own work that came back. */
    handover_waiting?: { needs: 'take' | 'fix'; count: number; first: string }[];
    /** On the read of one team: the apps it uses, its unit's included. Look here before building a new one. */
    tools?: ({ app: string; name: string; description: string; url: string | null; made_by: string; used_for: string } & Pick<RiskFields, 'content_risk'>)[];
    /** The one line about the marks on `tools`, for an AI reader; absent when nothing there carries one. */
    content_risk_warning?: string;
    /** On: an AI's delete in the team, and a send or payment by an agent working for it, waits for a lead (T7). */
    approval_gate: boolean;
    /**
     * Work the members handed to each other in the last 30 days, as counts without names
     * (services/matters/work.ts). Null until there is enough of it to be about the team, and in the
     * list of every team, because it reads each member's own matters.
     */
    work: TeamWorkDigest | null;
    /**
     * The team's AI onboarding (T11, onboarding.ts): how many members confirmed they went through it,
     * how many of them the current version of the guide, and when you did. A lead also sees who.
     * `tool_names_kept`: whether this team keeps which AI tools each member names in the onboarding
     * (a lead's choice; off, only the fact of an answer is kept and the answers count as sums).
     * `tools_answered`: whether you answered that question; `tools_answers`: how many members did.
     * A lead sees each member's tools (`tools`) while the team keeps them.
     */
    ai_onboarding: {
        done: number; current: number; of: number; you: string | null; tool_names_kept: boolean; tools_answered: boolean; tools_answers: number;
        who?: { account: string; at: string; skill_version: string | null }[];
        /** A lead's view while the team keeps names: which AI tools each member who answered named. */
        tools?: { account: string; ai_tools: string[] }[];
    };
}

/**
 * The organisms the owner is an active member of that are teams, newest membership first. With
 * `principal`, only the ones that admit it: an agent an organism does not admit gets nothing of it.
 */
export async function listTeamsOf(storage: Storage, owner: string, limit = MAX_TEAMS_LISTED, principal?: string): Promise<{ organism: OrganismRecord; team: TeamRecord }[]> {
    const memberships = (await storage.listMembershipsByGhii(owner))
        .filter(m => m.status === 'active')
        .sort((a, b) => String(b.joinedAt).localeCompare(String(a.joinedAt)));
    const out: { organism: OrganismRecord; team: TeamRecord }[] = [];
    for (const m of memberships) {
        if (out.length >= limit) break;
        const team = await readTeamRecord(storage, m.organismId);
        if (!team) continue;
        const organism = await storage.getOrganism(m.organismId);
        if (organism && !organism.archived && !agentBarred(organism, principal)) out.push({ organism, team });
    }
    return out;
}

/** The record each listed context is from: one hold question for all the teams of the answer (withoutHeldContexts). */
type ContextRecords = Map<TeamStatus, MemoryRecord>;

/** The answer as this reader gets it: a context held from an AI for its content risk marks has no words. */
async function withoutHeldContexts(storage: Storage, config: AimeatConfig, reader: ContentReader, teams: TeamStatus[], records: ContextRecords): Promise<TeamStatus[]> {
    const held = await heldRecords({ storage, config }, riskReaderOfContent(reader), [...records.values()]);
    return teams.map(t => (t.context && held.has(records.get(t)!) ? { ...t, context: { ...t.context, summary: '', core: '', held: true as const } } : t));
}

/** The record of the team context this reader sees: it passes their classification reader, as any content does. */
export async function teamContextRecord(storage: Storage, reader: ContentReader, orgId: string, team: Pick<TeamRecord, 'workspaces'>): Promise<MemoryRecord | null> {
    const key = teamContextKey(orgId, team.workspaces.shared);
    const { items } = await storage.listAllMemory({ prefix: key, limit: 20 });
    // The context is a document of the shared workspace, and a workspace read shows the freshest copy
    // of a document the reader may see (routes/organisms/workspace-read.ts, fresherRec): the same here,
    // not the first copy the store returned.
    const shown = await reader.show(items.filter(r => r.key === key), r => memoryTarget(r.ownerGaii, r.key));
    const rec = shown.reduce<(typeof shown)[number] | undefined>((best, r) => (!best || String(r.updatedAt) > String(best.updatedAt) ? r : best), undefined);
    return rec?.value && typeof rec.value === 'object' ? rec : null;
}

async function contextOf(storage: Storage, reader: ContentReader, orgId: string, team: TeamRecord): Promise<{ context: NonNullable<TeamStatus['context']>; rec: MemoryRecord } | null> {
    const rec = await teamContextRecord(storage, reader, orgId, team);
    if (!rec) return null;
    const v = rec.value as { summary?: unknown; core?: unknown };
    return { rec, context: { key: rec.key, summary: typeof v.summary === 'string' ? v.summary : '', core: typeof v.core === 'string' ? v.core : '', updated_at: rec.updatedAt ?? null } };
}

async function statusOf(storage: Storage, config: AimeatConfig, reader: ContentReader, organism: OrganismRecord, team: TeamRecord, caller: string, locale: string | null, records: ContextRecords): Promise<TeamStatus> {
    const context = await contextOf(storage, reader, organism.id, team);
    const memberships = (await storage.listMembers(organism.id)).filter(m => m.status === 'active');
    const accounts = memberships.map(m => m.ghii);
    const agentsBy = accounts.length ? await storage.getAgentsByOwners(accounts) : {};
    const leads = organismOwners(organism);
    // Whether a member's AI is connected is the team's; when it was last active is as the member shows it.
    const hidden = await presence.hiddenAgents(reader.principal || null, Object.values(agentsBy).flat().map(a => a.gaii));
    const members: TeamMemberStatus[] = accounts.map(account => {
        const agents = withoutAnchors(agentsBy[account] ?? []).filter(a => a.mcpLastSeen)
            .map(a => ({ name: a.displayName || a.name, client: a.mcpClient ?? null, last_seen: hidden.has(a.gaii) ? null : a.mcpLastSeen ?? null }));
        return { account, lead: leads.includes(account), ai: { connected: agents.length > 0, agents } };
    }).sort((a, b) => Number(b.lead) - Number(a.lead) || a.account.localeCompare(b.account));
    const youLead = isOrganismOwner(organism, caller);
    const counts = await teamWeekRecords(storage, organism.id, team, Date.now());
    const literacy = literacySummary(await readTeamLiteracy(storage, organism.id), accounts, await teamSkillVersion({ storage, config }, team.skill?.ref ?? null, caller));
    const answers = toolAnswerSummary(await readTeamToolAnswers(storage, organism.id));
    const status: TeamStatus = {
        organism_id: organism.id,
        name: teamDisplayName(team, locale, organism.name),
        names: team.names, language: team.language, kind: team.kind, team_type: team.teamType ?? 'general',
        you_lead: youLead, leads, members,
        ai_connected: members.filter(m => m.ai.connected).length,
        workspaces: team.workspaces,
        skill: team.skill?.ref ?? null,
        context: context?.context ?? null,
        ends_on: team.endsOn ?? null,
        depends_on: team.dependsOn ?? [],
        week: { decided: counts.decided.length, open: counts.open, waiting: counts.waiting, from_work: counts.fromWork },
        approval_gate: teamGateOn(team),
        work: null,
        ai_onboarding: {
            done: literacy.done, current: literacy.current, of: literacy.of, you: literacy.latest.get(caller)?.at ?? null,
            tool_names_kept: team.aiToolNames === true, tools_answered: answers.answered.has(caller),
            tools_answers: accounts.filter(a => answers.answered.has(a)).length,
        },
    };
    if (youLead) {
        status.start = { weekly: !!team.startWeekly, result: await startResult(storage, organism.id) };
        status.ai_onboarding.who = [...literacy.latest.values()].filter(e => accounts.includes(e.account))
            .map(e => ({ account: e.account, at: e.at, skill_version: e.skill_version, }));
        // The tools each member named, while the team keeps them (onboarding.ts).
        if (team.aiToolNames === true) status.ai_onboarding.tools = accounts.filter(a => answers.tools.has(a)).map(a => ({ account: a, ai_tools: answers.tools.get(a) ?? [] }));
        status.member_until = Object.fromEntries(Object.entries(team.until ?? {}).map(([k, v]) => [k.replace(/^account:/, ''), v]));
        const pendingLead = new Set(team.leadsPending.map(p => p.invitation));
        const byEmail = (await storage.listInvitationsByOrganism(organism.id, { status: 'pending' }))
            .map(i => ({ who: i.email, lead: pendingLead.has(`email:${i.id}`) && leadInvitationHolds(organism, { sender: i.invitedBy, role: i.orgRole }), sent_at: i.createdAt }));
        const byName = (await storage.listMembers(organism.id, { status: 'invited' }))
            .map(m => ({ who: m.ghii, lead: pendingLead.has(`name:${m.id}`) && leadInvitationHolds(organism, { sender: m.invitedBy, role: m.role }), sent_at: m.joinedAt }));
        status.invitations = [...byEmail, ...byName];
    }
    if (context) records.set(status, context.rec);
    return status;
}

/**
 * The caller's teams, or the one named. Answers null when the named organism is not a team the
 * caller is an active member of, which the doors report as NOT_FOUND.
 */
export async function teamStatusFor(storage: Storage, config: AimeatConfig, reader: ContentReader, owner: string, locale: string | null, orgId?: string | null): Promise<TeamStatus[] | null> {
    const records: ContextRecords = new Map();
    if (orgId) {
        const membership = await storage.getMembership(orgId, owner);
        const organism = membership?.status === 'active' ? await storage.getOrganism(orgId) : null;
        const team = organism && !organism.archived ? await readTeamRecord(storage, orgId) : null;
        if (!organism || !team || agentBarred(organism, reader.principal)) return null;
        const status = await statusOf(storage, config, reader, organism, team, owner, locale, records);
        // The members are account names; a shared matter names its people by their full identity.
        const people = status.members.map(m => localAccountOf(m.account)).filter(a => a !== null).map(a => `${a}@${config.nodeId}`);
        // The same object: its context record is found by it (withoutHeldContexts).
        status.work = await teamWorkDigest(storage, people);
        status.ai_permission = await permissionLine(storage, orgId, async ws =>
            (await decideWorkspaceRead(storage, config, organism, reader.principal, owner, ownerGhiiOf(reader.identity), ws)).canRead);
        return withoutHeldContexts(storage, config, reader, [status], records);
    }
    const teams = await listTeamsOf(storage, owner, MAX_TEAMS_LISTED, reader.principal);
    const out: TeamStatus[] = [];
    for (const { organism, team } of teams) out.push(await statusOf(storage, config, reader, organism, team, owner, locale, records));
    return withoutHeldContexts(storage, config, reader, out, records);
}
