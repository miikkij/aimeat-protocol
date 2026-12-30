/**
 * @file src/services/team/internal/setup.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Set up one team or many at once, and add leads and members to a team that exists.
 *   The one implementation behind POST /v1/teams/setup and the MCP tool aimeat_team_setup.
 *
 *   A DRY RUN FIRST, AND NO QUESTIONS. The person's AI sends what it knows (a list, a table, an org
 *   chart read into names and addresses, or a sentence) and gets back what would be made. It shows
 *   that, the person says yes or corrects it in one sentence, and the same call runs with
 *   `dry_run: false`. Defaults stand in for every missing detail: the team's language is the
 *   caller's, a name with no translation is used in every language, and a person with no language
 *   gets the team's.
 *
 *   WHAT A NEW TEAM IS. An organism (invite only, private) made by createOrganismRecord, the three
 *   workspaces of TEAM_KIT applied by applyOrganismShape, the team context record in the shared
 *   workspace, a team skill readable by the organism's members and their agents, and the team record
 *   (record.ts). Anyone may set up a team: a team is an organism, and anyone may make one.
 *
 *   PEOPLE COME BY INVITATION, NEVER BY BEING ADDED. An address or an account name gets the
 *   invitation the organism page sends (services/invitations.ts), in that person's language, with a
 *   contributor grant on the three workspaces. A lead is invited as an admin and becomes an owner
 *   when they accept (leads.ts). A person already in the team who is named a lead becomes one at
 *   once (addOrganismOwner). Whether an address has an account is never told to the caller.
 *
 *   APPLYING TWICE MAKES NOTHING TWICE for people: an invitation pending or a member already there
 *   reads `already`. A team named again without `organism_id` is a new team; the plan says so.
 * @structure TeamSetupInput · parseTeamSetup · planOrApplyTeams
 * @usage
 *   const parsed = parseTeamSetup(req.body, callerLocale);
 *   const out = await planOrApplyTeams({ storage, config }, caller, parsed, dryRun);
 * @version-history
 *   2026-12-28 — A private organism answers a caller with no relation to it as a missing one (security review
 *     portion 87).
 *   v1.4.5 — 2026-12-27 — The team skill's publish names the session (`writer`), so a person's own setup makes
 *     room in their bin as their other writes do (security review portion 72, item 10; change-prover).
 *   v1.4.4 — 2026-12-26 — The leads to be and the last days are stored by updateTeamRecord, and a store that
 *     fails is said in `problems`; a member who joined with an address they have not confirmed reads `already`.
 *   v1.4.3 — 2026-12-26 — A typed account name is read in lower case, so the end day finds the account
 *     (security review portion 80, F-46bf4482e1).
 *   v1.4.2 — 2026-12-24 — An agent the organism does not admit changes nothing in its team.
 *   2026-12-15 — createEmailInvitation is imported from invitation/email.ts, where it moved.
 *   v1.4.1 — 2026-12-11 — The caller carries `inPerson`: `approval_gate: false` from an agent or an app
 *     waits for a lead's approval (changes.ts).
 *   v1.4.0 — 2026-12-05 — `ai_tool_names`: off for a new team; a lead turns it on (onboarding.ts).
 *   v1.3.0 — 2026-11-15 — `approval_gate`: on for a new team; a lead turns it off or on again (T7).
 *   v1.2.0 — 2026-11-14 — The team type (`type`, T18): its spaces in the shared workspace, its line in the skill.
 *   v1.1.0 — 2026-11-14 — A team keeps its workspaces' names in every language from the kit, and its
 *     description in every language the AI writes (`descriptions`), so every part of the team reads
 *     in its reader's language.
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T1, T2, T22, T24).
 */
import type { Storage, OrganismRecord } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import { logger } from '../../../utils/logger.js';
import { isValidEmail } from '../../../utils/email-validator.js';
import { createOrganismRecord } from '../../organism/lifecycle.js';
import { applyOrganismShape } from '../../organism/operations/shape-apply.js';
import { agentBarred, agentBarredMessage } from '../../place/agent-access.js';
import { knownOrganism } from '../../place/known-to.js';
import { addOrganismOwner } from '../../organism/ownership.js';
import { isOrganismOwner } from '../../place/owners.js';
import { createNameInvitation, InvitationError, inviteEmailHash } from '../../invitations.js';
import { createEmailInvitation } from '../../invitation/email.js';
import { publishSkill } from '../../skills.js';
import type { RoomWriter } from '../../quota/room.js';
import { parseDay } from '../../team-record/day.js';
import { parseDependsOn, applyTeamChanges, untilKeyOf, type TeamChanges } from './changes.js';
import { holderOfAddress } from '../end-day.js';
import {
    TEAM_KIT, TEAM_LANGS, TEAM_WS, TEAM_CONTEXT_ID, teamContextStart, teamLang, teamSkillMarkdown, teamKitFor, teamTypeOf, type TeamLang,
} from '../../../data/team-kit.js';
import {
    TEAM_RECORD_TYPE, readTeamRecordWithVersion, teamContextKey, teamDisplayName, updateTeamRecord, writeTeamRecord,
    type PendingLead, type TeamRecord,
} from '../../team-record/record.js';
import { trimEndOf, trimOf } from '../../../utils/trim-end.js';

export const MAX_TEAMS = 30;
export const MAX_PEOPLE = 200;
const ACCOUNT_RE = /^[a-z0-9][a-z0-9._-]{1,62}$/i;

/** `until`: the last day (YYYY-MM-DD) of a temporary membership (services/team/expiry.ts). */
export interface PersonInput { email: string | null; account: string | null; language: TeamLang | null; who: string; until: string | null }
export interface TeamInput {
    organismId: string | null;
    name: string;
    names: Partial<Record<TeamLang, string>>;
    language: TeamLang;
    kind: 'team' | 'virtual';
    /** The team type (data/team-kit.ts TEAM_TYPES): what spaces its work needs. */
    teamType: string;
    description: string;
    /** The description in other languages, written by the caller's AI. */
    descriptions: Partial<Record<TeamLang, string>>;
    leads: PersonInput[];
    members: PersonInput[];
    /** People to take out of a team that exists (changes.ts). */
    remove: PersonInput[];
    /** The team's last day; null clears it; undefined leaves it. */
    endsOn: string | null | undefined;
    /** Teams this one depends on, replacing the list when given. */
    dependsOn: { organism_id: string; what: string }[] | undefined;
    /** The approval gate on or off; undefined leaves it (a new team has it on). */
    approvalGate: boolean | undefined;
    /** Whether the onboarding record keeps which AI tools each member named; undefined leaves it (a new team has it off). */
    aiToolNames: boolean | undefined;
}
export type TeamSetupInput = { ok: true; teams: TeamInput[] } | { ok: false; message: string };

function person(raw: unknown): PersonInput | string {
    if (typeof raw === 'string') raw = raw.includes('@') ? { email: raw } : { account: raw };
    if (!raw || typeof raw !== 'object') return 'a person is an object with email or account';
    const r = raw as Record<string, unknown>;
    const email = typeof r.email === 'string' ? r.email.trim().toLowerCase() : null;
    // An account's name is lower case; a person or an AI may write it with a capital.
    const account = typeof r.account === 'string' ? r.account.trim().toLowerCase() : null;
    if (email && !isValidEmail(email)) return `"${email}" is not an email address`;
    if (account && !ACCOUNT_RE.test(account)) return `"${account}" is not an account name`;
    if (!email && !account) return 'a person needs an email or an account';
    const until = r.until === undefined || r.until === null ? null : parseDay(r.until);
    if (r.until !== undefined && r.until !== null && !until) return `"${String(r.until)}" is not a day (YYYY-MM-DD)`;
    return { email, account: email ? null : account, language: teamLang(r.language), who: email ?? account!, until };
}

/** Read the request body. Answers the first thing wrong with it, in words the AI can fix. */
export function parseTeamSetup(body: unknown, callerLocale: string | null | undefined): TeamSetupInput {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    if (!Array.isArray(b.teams) || b.teams.length === 0) return { ok: false, message: 'teams must be a non-empty array' };
    if (b.teams.length > MAX_TEAMS) return { ok: false, message: `at most ${MAX_TEAMS} teams in one call` };
    const fallbackLang = teamLang(callerLocale) ?? 'en';
    const teams: TeamInput[] = [];
    for (const [i, raw] of b.teams.entries()) {
        if (!raw || typeof raw !== 'object') return { ok: false, message: `teams[${i}] must be an object` };
        const t = raw as Record<string, unknown>;
        const organismId = typeof t.organism_id === 'string' && t.organism_id.trim() ? t.organism_id.trim() : null;
        const byLang = (raw: unknown, max: number): Partial<Record<TeamLang, string>> => {
            const out: Partial<Record<TeamLang, string>> = {};
            if (raw && typeof raw === 'object') {
                for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
                    const lang = teamLang(k);
                    if (lang && typeof v === 'string' && v.trim()) out[lang] = v.trim().slice(0, max);
                }
            }
            return out;
        };
        const names = byLang(t.names, 120);
        const descriptions = byLang(t.descriptions, 2000);
        const language = teamLang(t.language) ?? fallbackLang;
        const given = typeof t.name === 'string' ? t.name.trim() : '';
        const name = given || names[language] || Object.values(names)[0] || '';
        if (!organismId && !name) return { ok: false, message: `teams[${i}] needs a name, or organism_id for a team that exists` };
        // A new team's name stands in for its working language. A team that exists keeps the names it
        // has, so correcting one language changes that language alone.
        if (name && !names[language] && (!organismId || given)) names[language] = name.slice(0, 120);
        const people = (key: 'leads' | 'members' | 'remove'): PersonInput[] | string => {
            const list = t[key] === undefined ? [] : t[key];
            if (!Array.isArray(list)) return `teams[${i}].${key} must be an array`;
            const out: PersonInput[] = [];
            for (const p of list) { const parsed = person(p); if (typeof parsed === 'string') return `teams[${i}].${key}: ${parsed}`; out.push(parsed); }
            return out;
        };
        const leads = people('leads'); if (typeof leads === 'string') return { ok: false, message: leads };
        const members = people('members'); if (typeof members === 'string') return { ok: false, message: members };
        const remove = people('remove'); if (typeof remove === 'string') return { ok: false, message: remove };
        if (remove.length && !organismId) return { ok: false, message: `teams[${i}].remove needs organism_id: people are removed from a team that exists` };
        if (leads.length + members.length + remove.length > MAX_PEOPLE) return { ok: false, message: `teams[${i}]: at most ${MAX_PEOPLE} people in one call` };
        const endsOn = t.ends_on === undefined ? undefined : t.ends_on === null || t.ends_on === '' ? null : parseDay(t.ends_on);
        if (endsOn === null && t.ends_on !== null && t.ends_on !== '') return { ok: false, message: `teams[${i}].ends_on "${String(t.ends_on)}" is not a day (YYYY-MM-DD)` };
        const dependsOn = parseDependsOn(t.depends_on);
        if (typeof dependsOn === 'string') return { ok: false, message: `teams[${i}].depends_on: ${dependsOn}` };
        teams.push({
            organismId, name: name.slice(0, 120), names, language,
            kind: t.kind === 'virtual' ? 'virtual' : 'team',
            teamType: teamTypeOf(t.type).id,
            description: typeof t.description === 'string' ? t.description.trim().slice(0, 2000) : (descriptions[language] ?? ''),
            descriptions, leads, members, remove, endsOn, dependsOn,
            approvalGate: typeof t.approval_gate === 'boolean' ? t.approval_gate : undefined,
            aiToolNames: typeof t.ai_tool_names === 'boolean' ? t.ai_tool_names : undefined,
        });
    }
    return { ok: true, teams };
}

/** `accept_url` is the address an emailed invitation opens, as the organism's email invitation route answers it to the inviter. */
export interface PersonOutcome { who: string; lead: boolean; result: 'creator' | 'lead_now' | 'invite' | 'invited' | 'already' | 'refused'; language?: TeamLang; reason?: string; accept_url?: string; until?: string }
export interface TeamOutcome {
    organism_id: string | null;
    action: 'create' | 'update';
    name: string;
    names: Partial<Record<TeamLang, string>>;
    language: TeamLang;
    kind: 'team' | 'virtual';
    workspaces: string[];
    skill: string | null;
    context_key: string | null;
    people: PersonOutcome[];
    problems: string[];
    /** People taken out, the team's end day and its dependencies, as changes.ts made or would make them. */
    changes?: TeamChanges;
}

/** Who sets the team up. `inPerson`: the account holder with their own hands, not an agent or an app. */
interface Caller { owner: string; principal: string; locale: string | null; inPerson: boolean; writer?: RoomWriter }
type Deps = { storage: Storage; config: AimeatConfig };

/** The account a person is in this team: the one named, who holds the address now, or the member who joined with it and has not confirmed it. */
async function accountIn(storage: Storage, orgId: string, p: PersonInput): Promise<string | null> {
    if (p.account || !p.email) return p.account;
    const hash = inviteEmailHash(p.email);
    const holds = (await storage.getGHIIByEmailHash(hash))?.username;
    if (holds) return holds;
    const joined = await holderOfAddress(storage, orgId, hash);
    return joined.state === 'account' && joined.member ? joined.account : null;
}

/** What a person comes to in a team that exists or is planned (read only). */
async function personPlan(storage: Storage, org: OrganismRecord | null, p: PersonInput, lead: boolean, teamLanguage: TeamLang): Promise<PersonOutcome> {
    const base = { who: p.who, lead, language: p.language ?? teamLanguage };
    if (!org) return { ...base, result: 'invite' };
    const account = await accountIn(storage, org.id, p);
    const membership = account ? await storage.getMembership(org.id, account) : null;
    if (membership?.status === 'active') {
        if (!lead || isOrganismOwner(org, account!)) return { ...base, result: 'already' };
        return { ...base, result: 'lead_now' };
    }
    // An account's pending name invitation is in the roster; an address's pending invitation is
    // found when it is sent (ALREADY_INVITED). Neither tells the caller whether an account exists.
    if (membership?.status === 'invited') return { ...base, result: 'already' };
    return { ...base, result: 'invite' };
}

/** A team member's workspace grants: contributor in the three team workspaces. */
export function grantsOf(team: Pick<TeamRecord, 'workspaces'>) {
    return [team.workspaces.shared, team.workspaces.decisions, team.workspaces.waiting].map(ws => ({ ws, role: 'contributor' as const }));
}

/** Invite or promote one person; answers the outcome and, for a lead invitation, what to remember. */
async function applyPerson(deps: Deps, caller: Caller, orgId: string, team: TeamRecord, planned: PersonOutcome, p: PersonInput): Promise<{ out: PersonOutcome; pending?: PendingLead }> {
    const { storage, config } = deps;
    const organism = await storage.getOrganism(orgId);
    if (!organism) return { out: { ...planned, result: 'refused', reason: 'the team is gone' } };
    try {
        if (planned.result === 'already') return { out: planned };
        if (planned.result === 'lead_now') {
            const account = await accountIn(storage, orgId, p) ?? '';
            const done = await addOrganismOwner(storage, config, organism, account, { performedBy: caller.owner });
            return { out: done.ok || done.code === 'ALREADY_OWNER' ? planned : { ...planned, result: 'refused', reason: done.message } };
        }
        const role = planned.lead ? 'admin' : 'member';
        if (p.email) {
            const made = await createEmailInvitation(storage, config, {
                organism, inviterGhii: caller.owner, email: p.email, orgRole: role, workspaces: grantsOf(team),
                locale: planned.language,
            });
            return { out: { ...planned, result: 'invited', accept_url: made.acceptUrl }, ...(planned.lead ? { pending: { invitation: `email:${made.invitation.id}`, who: p.who } } : {}) };
        }
        const membership = await createNameInvitation(storage, config, {
            organism, inviterGhii: caller.owner, inviteeRaw: p.account!, role, workspaces: grantsOf(team),
        });
        return { out: { ...planned, result: 'invited' }, ...(planned.lead ? { pending: { invitation: `name:${membership.id}`, who: p.who } } : {}) };
    } catch (err) {
        if (err instanceof InvitationError) {
            if (err.code === 'ALREADY_INVITED' || err.code === 'ALREADY_MEMBER') return { out: { ...planned, result: 'already' } };
            return { out: { ...planned, result: 'refused', reason: `${err.code}: ${err.message}` } };
        }
        throw err;
    }
}

function slug(s: string): string {
    const base = trimOf(s.normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-'), '-');
    return trimEndOf((base || 'team').slice(0, 40), '-');
}

/**
 * Publish the team skill every member's AI reads, readable by the organism's members. The setup and
 * the organism import (services/team/transfer.ts) both publish it here. `writer` is the session, for the
 * storage limit.
 */
export async function publishTeamSkill(
    deps: Deps, caller: { owner: string; principal: string; writer?: RoomWriter },
    t: { orgId: string; teamName: string; lang: TeamLang; ws: TeamRecord['workspaces']; teamType: string },
): Promise<{ ok: true; skill: NonNullable<TeamRecord['skill']> } | { ok: false; message: string }> {
    const skillName = `team-${slug(t.teamName)}-${t.orgId.replace(/[^a-z0-9]/gi, '').slice(0, 6).toLowerCase()}`;
    const type = teamTypeOf(t.teamType);
    try {
        await publishSkill(deps.storage, deps.config, {
            scope: 'user', owner: caller.owner, publisher: caller.principal, writer: caller.writer, visibility: `organism:${t.orgId}`,
            files: new Map([['SKILL.md', teamSkillMarkdown({ lang: t.lang, skillName, teamName: t.teamName, orgId: t.orgId, ws: t.ws, typeLine: type.skillLine[t.lang] })]]),
        });
        return { ok: true, skill: { name: skillName, ref: `user:${caller.owner}/${skillName}` } };
    } catch (err) {
        logger.warn('team: the team skill was not published', { orgId: t.orgId, error: String(err) });
        return { ok: false, message: err instanceof Error ? err.message : String(err) };
    }
}

/** Make the organism, its workspaces, the context, the skill and the team record. */
async function createTeam(deps: Deps, caller: Caller, t: TeamInput, out: TeamOutcome): Promise<{ orgId: string; team: TeamRecord; version: number; ownerGaii: string } | null> {
    const { storage, config } = deps;
    const created = await createOrganismRecord(deps, caller.owner, {
        name: t.names[t.language] ?? t.name, description: t.description,
        type: t.kind === 'virtual' ? 'virtual team' : 'team', joinPolicy: 'invite_only', visibility: 'private', lang: t.language,
    });
    if (!created.ok) { out.problems.push(`${created.code}: ${created.message}`); return null; }
    const orgId = created.organism.id;
    out.organism_id = orgId;
    const type = teamTypeOf(t.teamType);
    const shaped = await applyOrganismShape(deps, orgId, caller.owner, teamKitFor(type), t.language);
    if (shaped.made.length !== TEAM_KIT.workspaces.length) {
        out.problems.push(...shaped.notCreated.map(n => `workspace "${n.name}" was not created: ${n.reason}`));
        return null;
    }
    const ws = { shared: shaped.made[TEAM_WS.shared].ws, decisions: shaped.made[TEAM_WS.decisions].ws, waiting: shaped.made[TEAM_WS.waiting].ws };
    out.workspaces = shaped.made.map(m => m.ws);
    const teamName = t.names[t.language] ?? t.name;
    const now = new Date().toISOString();
    const ownerGhii = `${caller.owner}@${config.nodeId}`;
    const contextKey = teamContextKey(orgId, ws.shared);
    await storage.setMemory({
        key: contextKey, ownerGaii: ownerGhii,
        value: { id: TEAM_CONTEXT_ID, name: teamName, summary: t.description.slice(0, 300), core: teamContextStart(t.language, teamName, t.description) },
        visibility: 'private', tags: ['team-context'], ttlHours: null, version: 1, createdAt: now, updatedAt: now,
    });
    out.context_key = contextKey;
    const published = await publishTeamSkill(deps, caller, { orgId, teamName, lang: t.language, ws, teamType: type.id });
    const skill: TeamRecord['skill'] = published.ok ? published.skill : null;
    if (published.ok) out.skill = published.skill.ref;
    else out.problems.push(`the team skill was not published: ${published.message}`);
    const workspaceNames = {
        [ws.shared]: TEAM_KIT.workspaces[TEAM_WS.shared].name,
        [ws.decisions]: TEAM_KIT.workspaces[TEAM_WS.decisions].name,
        [ws.waiting]: TEAM_KIT.workspaces[TEAM_WS.waiting].name,
    };
    const descriptions = t.description ? { ...t.descriptions, [t.language]: t.description } : t.descriptions;
    const team: TeamRecord = {
        type: TEAM_RECORD_TYPE, names: t.names, language: t.language, kind: t.kind, teamType: type.id, workspaces: ws, workspaceNames, descriptionByLang: descriptions, skill,
        leadsPending: [], approvalGate: t.approvalGate ?? true, ...(t.aiToolNames ? { aiToolNames: true } : {}), createdBy: caller.owner, createdAt: now, updatedAt: now,
    };
    if (!(await writeTeamRecord(storage, config, orgId, team, null, caller.owner))) {
        out.problems.push('the team record was written by someone else at the same moment');
        return null;
    }
    const read = await readTeamRecordWithVersion(storage, orgId);
    return read ? { orgId, team: read.team, version: read.version, ownerGaii: read.ownerGaii } : null;
}

/**
 * Plan (dry run) or make every team in the input. Teams are handled one by one: a refusal in one
 * team is reported in its `problems` and the others go on.
 */
export async function planOrApplyTeams(deps: Deps, caller: Caller, teams: TeamInput[], dryRun: boolean): Promise<TeamOutcome[]> {
    const { storage, config } = deps;
    const results: TeamOutcome[] = [];
    for (const t of teams) {
        const out: TeamOutcome = {
            organism_id: t.organismId, action: t.organismId ? 'update' : 'create',
            name: teamDisplayName({ names: t.names, language: t.language }, caller.locale, t.name), names: t.names,
            language: t.language, kind: t.kind,
            workspaces: TEAM_KIT.workspaces.map(w => w.name[t.language]), skill: null, context_key: null, people: [], problems: [],
        };
        results.push(out);
        let org: OrganismRecord | null = null;
        let read: Awaited<ReturnType<typeof readTeamRecordWithVersion>> = null;
        if (t.organismId) {
            // A private organism the caller has no relation to answers as a missing one (place/known-to.ts).
            org = await knownOrganism(storage, t.organismId, { principal: caller.principal, owner: caller.owner });
            read = org ? await readTeamRecordWithVersion(storage, org.id) : null;
            if (!org || org.archived) { out.problems.push('NOT_FOUND: no team with that organism_id'); continue; }
            if (agentBarred(org, caller.principal)) { out.problems.push(`AGENT_NOT_ADMITTED: ${agentBarredMessage(org, caller.principal)}`); continue; }
            if (!isOrganismOwner(org, caller.owner)) { out.problems.push('FORBIDDEN: only a lead of the team may change it'); continue; }
            if (!read) { out.problems.push('NOT_A_TEAM: that organism was not set up as a team'); continue; }
            out.names = { ...read.team.names, ...t.names };
            out.language = read.team.language; out.kind = read.team.kind;
            out.name = teamDisplayName({ names: out.names, language: out.language }, caller.locale, org.name);
            out.workspaces = [read.team.workspaces.shared, read.team.workspaces.decisions, read.team.workspaces.waiting];
            out.skill = read.team.skill?.ref ?? null;
            out.context_key = teamContextKey(org.id, read.team.workspaces.shared);
        }
        const language = out.language;
        if (!t.organismId) out.people.push({ who: caller.owner, lead: true, result: 'creator', language });
        const seen = new Set<string>(t.organismId ? [] : [caller.owner]);
        const planned: { p: PersonInput; plan: PersonOutcome }[] = [];
        for (const [list, lead] of [[t.leads, true], [t.members, false]] as const) {
            for (const p of list) {
                if (seen.has(p.who)) continue;
                seen.add(p.who);
                planned.push({ p, plan: await personPlan(storage, org, p, lead, language) });
            }
        }
        for (const x of planned) if (x.p.until) x.plan.until = x.p.until;
        if (dryRun) {
            out.people.push(...planned.map(x => x.plan));
            out.changes = await applyTeamChanges(deps, caller, org, t, true);
            continue;
        }

        if (!org) {
            const made = await createTeam(deps, caller, t, out);
            if (!made) continue;
            read = { team: made.team, version: made.version, ownerGaii: made.ownerGaii };
            org = await storage.getOrganism(made.orgId);
        } else if (read && (Object.keys(t.names).length || Object.keys(t.descriptions).length)) {
            const team = { ...read.team, names: out.names, descriptionByLang: { ...(read.team.descriptionByLang ?? {}), ...t.descriptions } };
            if (await writeTeamRecord(storage, config, org.id, team, read, read.team.createdBy)) read = await readTeamRecordWithVersion(storage, org.id);
        }
        if (!org || !read) continue;
        const pending: PendingLead[] = [];
        for (const { p, plan } of planned) {
            const r = await applyPerson(deps, caller, org.id, read.team, plan, p);
            out.people.push(r.out);
            if (r.pending) pending.push(r.pending);
        }
        // The people's end days, keyed so the end sweep finds them whether or not they accepted yet.
        const until: Record<string, string> = {};
        for (const { p } of planned) if (p.until) until[untilKeyOf(p)] = p.until;
        if (pending.length || Object.keys(until).length) {
            const stored = await updateTeamRecord(storage, config, org.id, team => {
                team.leadsPending = [...team.leadsPending, ...pending];
                team.until = { ...team.until, ...until };
            });
            if (!stored) out.problems.push('others changed the team at the same moment, so the last days and who becomes a lead on accepting were not stored: give the last days again, and make a person a lead when they have joined');
        }
        out.changes = await applyTeamChanges(deps, caller, await storage.getOrganism(org.id), t, false);
    }
    return results;
}

export { TEAM_LANGS };
