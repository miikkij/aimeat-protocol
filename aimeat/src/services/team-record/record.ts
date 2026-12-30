/**
 * @file src/services/team-record/record.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team record: one memory record per team at `organism.{id}.meta.team`, which marks
 *   an organism as a team and says what the team setup made for it. Its names in every language,
 *   the working language, the three workspaces, where the team context is, the team skill, and the
 *   invitations that make their accepter a lead.
 *
 *   WHY A META RECORD. A team is an organism; nothing about the organism changes. The organism's
 *   meta namespace is written by its owners and admins only (services/place/namespace-access.ts),
 *   which is the rule the names and the pending leads need: a member's AI must not rename the team
 *   or make itself a lead. The record is owned by the organism's creator, as the README is
 *   (services/organism/operations/readme.ts), and written on its version.
 * @structure TEAM_RECORD_TYPE · TeamRecord · PendingLead · teamRecordKey · readTeamRecord ·
 *   writeTeamRecord · updateTeamRecord · teamOrganisms · teamDisplayName · teamContextKey
 * @usage
 *   const team = await readTeamRecord(storage, orgId);
 *   const name = team ? teamDisplayName(team, 'en', organism.name) : organism.name;
 * @version-history
 *   v1.7.0 — 2026-12-30 — asTeam reads every list and map of the record by the type its readers need
 *     (security review portion 98).
 *   v1.6.0 — 2026-12-27 — readTeamRecordWithVersion takes `archived`: the record of an archived team
 *     (security review portion 80).
 *   v1.5.2 — 2026-12-26 — storedTeamGateOn: whether a value written as the team record leaves the approval
 *     gate on (gate-hold.ts; security review portion 80).
 *   v1.5.1 — 2026-12-26 — unitAnswers: the lead's latest answer to each decision of the unit
 *     (security review portion 80, F-a1e852846d).
 *   v1.5.0 — 2026-12-26 — untilFor: the invitation or the membership a last day was given for (end-day.ts), and
 *     the digest of the work its receivers were told about (handovers.ts).
 *   v1.4.2 — 2026-12-26 — teamOrganisms lists the teams by their stored record; a record's names are read as
 *     one line each and its skill only when the ref is one (security review portion 80, F-79ccd60603, F-b10dff3f13).
 *     A last day kept under a name typed with a capital letter is read by the account's name.
 *   v1.4.1 — 2026-12-24 — moving: the items somebody sends or takes back at this moment (handovers.ts).
 *   v1.4.0 — 2026-12-24 — partOf, parts and forTeams: the unit a team belongs to and what each side
 *     chose to show the other (unit-links.ts); updateTeamRecord changes the live record on its version.
 *   v1.3.1 — 2026-12-11 — The team record is read from an owner's own copy, then the organism's own, and
 *     for a team organism the oldest copy when neither exists; it was the first copy the store
 *     returned, whoever wrote it (secaudit2026nov23, team copies). An admin's or an agent's copy
 *     never decides it.
 *   v1.3.0 — 2026-12-05 — aiToolNames: the onboarding record keeps which AI tools each member named (onboarding.ts).
 *   v1.2.0 — 2026-11-15 — approvalGate and teamGateOn: the lead's approval for an AI's delete, send or payment (T7).
 *   v1.1.0 — 2026-11-14 — The record keeps each workspace's name and the description in every
 *     language (workspaceNames, descriptionByLang); teamNamesFor serves them, so a page shows the whole
 *     team in its reader's language. A team made before has its workspace names from the kit.
 *   v1.0.0 — 2026-11-14 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n).
 */
import type { Storage, MemoryRecord, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { TEAM_CONTEXT_ID, TEAM_CONTEXT_SPACE, TEAM_KIT, TEAM_LANGS, TEAM_WS, type TeamLang } from '../../data/team-kit.js';
import { objectValue } from '../../utils/stored-value.js';
import { readOrganismMetaCopy } from '../place/record-helpers.js';
import { parseSkillRef } from '../skill/refs.js';

export const TEAM_RECORD_TYPE = 'aimeat.team/v1';

/** An invitation whose accepter becomes a lead: `email:<invitation id>` or `name:<membership id>`. */
export interface PendingLead { invitation: string; who: string }

/**
 * The emailed invitation or the membership (its row id) a last day was given for, and when it was tied to
 * it. It speaks of the day it names: another day under the same key was given later. With neither id, the
 * day named nobody at `at`, and what was made after that moment is not what it was given for.
 */
export interface EndDayFor { day: string; at: string; invitation?: string; seat?: string }

export interface TeamRecord {
    type: typeof TEAM_RECORD_TYPE;
    names: Partial<Record<TeamLang, string>>;
    language: TeamLang;
    kind: 'team' | 'virtual';
    workspaces: { shared: string; decisions: string; waiting: string };
    /** Each workspace's name in every language, by workspace id (data/team-kit.ts). */
    workspaceNames?: Record<string, Partial<Record<TeamLang, string>>>;
    /** The team's description in every language the AI wrote it in; the working language's is the organism's own. */
    descriptionByLang?: Partial<Record<TeamLang, string>>;
    skill: { name: string; ref: string } | null;
    leadsPending: PendingLead[];
    /** The day (YYYY-MM-DD) a person's membership ends, keyed `account:<name>` or `email:<hash>` (expiry.ts). */
    until?: Record<string, string>;
    /** What each day of `until` was given for, under the same key (end-day.ts). A day from before this field has none. */
    untilFor?: Record<string, EndDayFor>;
    /** The day the whole team ends and is archived (expiry.ts). */
    endsOn?: string;
    /** The day it ended, once the sweep archived it. */
    endedOn?: string;
    /** Which endings the leads were already told about, so each is told once. */
    noticed?: Record<string, string>;
    /** Teams this team depends on, by organism id, with what it needs from each (the team map). */
    dependsOn?: { organism_id: string; what: string }[];
    /**
     * The weekly message that asks each member to bring a matter to the team (start-message.ts), and the
     * lead it comes from. Absent unless a lead turned it on.
     */
    startWeekly?: { by: string; at: string };
    /** The team type the setup made it as (data/team-kit.ts TEAM_TYPES). */
    teamType?: string;
    /**
     * Whether a delete in the team's workspaces, and a send or a payment by an agent that works for
     * the team, waits for a lead's approval when an AI asks for it (action-gate.ts, T7). On unless
     * a lead turned it off: a team made before the gate existed has it on too.
     */
    approvalGate?: boolean;
    /**
     * Whether the team's onboarding record keeps which AI tools each member named (onboarding.ts).
     * Off unless a lead turned it on: then only the fact of an answer is kept, and the answers count
     * as sums by tool name in the node's inventory.
     */
    aiToolNames?: boolean;
    /**
     * The unit this team belongs to and what its lead chose to show there (unit-links.ts). It holds only
     * while the unit's own record names this team as an active part.
     */
    partOf?: TeamPartOf;
    /** On a unit: the teams that asked to belong to it, and its lead's answer to each. */
    parts?: TeamPart[];
    /** On a unit: its decisions that the teams in it are asked to adopt, by decision id. */
    forTeams?: { id: string; by: string; at: string }[];
    /**
     * A lead's latest answer to each decision of the unit, the latest last (unit-acts.ts): yes or no, when,
     * the record of Decisions that holds it and the hash of what it said. Any member may write a record
     * there, and change one that is not published.
     */
    unitAnswers?: { unit: string; decision: string; adopt: boolean; at: string; record: string; words: string }[];
    /** The work this team takes in from other teams, and on which terms (handovers.ts). Absent: it takes none. */
    intake?: TeamIntake;
    /** Work other teams sent to this one. The work itself is in the sender's workspace until it is taken. */
    incoming?: IncomingWork[];
    /** The teams this team has sent work to, the latest first. */
    sentTo?: string[];
    /** Items somebody is sending or taking back at this moment, so that one item goes one way at a time (handovers.ts). */
    moving?: { item: string; token: string; at: string }[];
    createdBy: string;
    createdAt: string;
    updatedAt: string;
}

/** What a team shows its unit: its blockers and risks, and its latest decisions. */
export interface TeamShares { blockers: boolean; decisions: boolean }
export interface TeamPartOf extends TeamShares { organism_id: string; by: string; at: string }
export interface TeamPart { organism_id: string; state: 'asked' | 'active' | 'declined'; by: string; at: string; reason?: string }

export interface TeamIntake { takes: string; terms: { id: string; text: string }[]; receivers: string[]; by: string; at: string }
/** An answer to one term, with the term's words as they were then. */
export interface HandoverCheck { term: string; text: string; state: 'met' | 'missing' | 'not_needed'; basis: string }
export interface IncomingWork {
    id: string;
    /** The team that sent it, and the item in its shared knowledge. */
    organism_id: string; item: string;
    /** Counts the sendings: 1 is the first. */
    rev: number;
    state: 'sent' | 'taken' | 'returned';
    by: string; at: string; changed_at: string;
    /** The digest of the work the receivers were last told about (handovers.ts). Absent: not told of what waits now. */
    told?: string;
    /** The latest returns, with the terms the receiver answered, and how many there were in all. */
    returns: { at: string; by: string; reason: string; checks: HandoverCheck[] }[];
    returned?: number;
    decided?: { by: string; who: string; at: string; checks?: HandoverCheck[] };
    /** When the receiving team said how it ended. */
    done_at?: string;
}

export function teamRecordKey(orgId: string): string {
    return `organism.${orgId}.meta.team`;
}

/** The key of the team context record in the shared-knowledge workspace. */
export function teamContextKey(orgId: string, sharedWs: string): string {
    return `organism.${orgId}.w.${sharedWs}.${TEAM_CONTEXT_SPACE}.${TEAM_CONTEXT_ID}`;
}

/**
 * The copy of the team record that counts. Any admin may store a copy of an organism's meta key, so
 * the first copy the store returned could be an admin's, which named who becomes an owner on
 * accepting: only an owner's own copy, or the organism's own, decides (readOrganismMetaCopy
 * `owners`). For an organism a team setup made, a team older than the move of departing members'
 * records keeps its oldest copy (`legacyOldest`); any other organism has a team record only from an
 * owner, so an admin's copy in it is never read as one.
 */
async function findRecord(storage: Storage, orgId: string, archived: boolean): Promise<MemoryRecord | null> {
    const organism = await storage.getOrganism(orgId);
    const legacyOldest = TEAM_ORGANISM_TYPES.has(String(organism?.type ?? ''));
    return readOrganismMetaCopy(storage, orgId, 'meta.team', { writers: 'owners', legacyOldest, archived });
}

/** The longest team name a setup stores (setup.ts), and the longest one read from any record. */
export const TEAM_NAME_MAX = 120;

/**
 * An owner may store this record through memory too, past the setup's checks, and its names and skill
 * reach the AIs of every member (index-line.ts). So each name is read as one line of the setup's
 * length, and the skill only when its ref is one (skill/refs.ts). An entry of a list that has not the
 * texts its readers ask for is left out, and the other entries are read as they are.
 */
export function asTeam(value: unknown): TeamRecord | null {
    if (!value || typeof value !== 'object') return null;
    const v = value as Partial<TeamRecord>;
    if (v.type !== TEAM_RECORD_TYPE || !v.workspaces || !v.language) return null;
    const names: TeamRecord['names'] = {};
    for (const lang of TEAM_LANGS) {
        const name = oneLine((v.names as Record<string, unknown> | undefined)?.[lang], TEAM_NAME_MAX);
        if (name) names[lang] = name;
    }
    const skill = typeof v.skill?.ref === 'string' && parseSkillRef(v.skill.ref) ? v.skill : null;
    const team = { ...v, leadsPending: entriesWith(v.leadsPending, ['who']) ?? [], names, skill } as TeamRecord;
    const parts: Partial<TeamRecord> = {
        until: byAccountName(v.until, anyText), untilFor: byAccountName(v.untilFor, tieOf), noticed: byAccountName(v.noticed, anyText),
        dependsOn: entriesWith(v.dependsOn, ['organism_id']),
        partOf: entryWith(v.partOf, ['organism_id']), parts: entriesWith(v.parts, ['organism_id']),
        startWeekly: entryWith(v.startWeekly, ['by']), forTeams: entriesWith(v.forTeams, ['id']),
        unitAnswers: entriesWith(v.unitAnswers, ['unit', 'decision']),
        intake: intakeOf(v.intake), incoming: Array.isArray(v.incoming) ? v.incoming.flatMap(workOf) : undefined,
        sentTo: Array.isArray(v.sentTo) ? v.sentTo.filter(id => typeof id === 'string') : undefined,
        moving: entriesWith(v.moving, ['item', 'token', 'at']),
    };
    // A part that is absent, or is no part of its kind, is absent from the answer too.
    for (const [part, read] of Object.entries(parts)) {
        if (read === undefined) delete (team as unknown as Record<string, unknown>)[part];
        else (team as unknown as Record<string, unknown>)[part] = read;
    }
    return team;
}

const anyText = (raw: unknown): string | undefined => (typeof raw === 'string' ? raw : undefined);
const tieOf = (raw: unknown): EndDayFor | undefined => entryWith(raw, ['day', 'at']);

/** The value as it is when it is an object whose `texts` fields are texts, else undefined. */
function entryWith<T>(raw: unknown, texts: readonly string[]): T | undefined {
    const entry = objectValue(raw);
    return entry && texts.every(f => typeof entry[f] === 'string') ? entry as T : undefined;
}

/** The entries of a list that `entryWith` takes, or undefined when it is no list. */
function entriesWith<T>(raw: unknown, texts: readonly string[]): T[] | undefined {
    return Array.isArray(raw) ? raw.flatMap(e => entryWith<T>(e, texts) ?? []) : undefined;
}

/** What the team takes in, only with a list of receivers. */
function intakeOf(raw: unknown): TeamIntake | undefined {
    const intake = objectValue(raw);
    if (!intake || !Array.isArray(intake.receivers)) return undefined;
    return {
        ...intake, takes: anyText(intake.takes) ?? '', terms: entriesWith(intake.terms, ['id', 'text']) ?? [],
        receivers: intake.receivers.filter(r => typeof r === 'string'),
    } as TeamIntake;
}

/** One work another team sent, in a list of its own so that `flatMap` leaves out what is none. */
function workOf(raw: unknown): IncomingWork[] {
    const work = entryWith<IncomingWork>(raw, ['id', 'organism_id', 'item', 'changed_at']);
    if (!work) return [];
    const checksOf = (checks: unknown): HandoverCheck[] => entriesWith(checks, ['term', 'text']) ?? [];
    const { decided: stored, ...rest } = work;
    const decided = entryWith<NonNullable<IncomingWork['decided']>>(stored, ['who']);
    return [{
        ...rest, returns: (entriesWith<IncomingWork['returns'][number]>(work.returns, []) ?? []).map(r => ({ ...r, checks: checksOf(r.checks) })),
        ...(decided ? { decided: decided.checks === undefined ? decided : { ...decided, checks: checksOf(decided.checks) } } : {}),
    }];
}

/**
 * The last days with each `account:<name>` in lower case, as an account's name is: a setup once kept the
 * name as it was typed, and that day then named nobody. A day under the name itself is the later one.
 */
function byAccountName<T>(raw: unknown, read: (day: unknown) => T | undefined): Record<string, T> | undefined {
    const days = objectValue(raw);
    if (!days) return undefined;
    const out: Record<string, T> = {};
    for (const [key, stored] of Object.entries(days)) {
        const day = read(stored);
        if (day === undefined) continue;
        const name = key.replace(/(^|:)account:.+$/, m => m.toLowerCase());
        if (name === key || !(name in days)) out[name] = day;
    }
    return out;
}

/** Text somebody typed as one line of at most `max` characters; empty for anything but text. */
export function oneLine(raw: unknown, max: number): string {
    const flat = typeof raw === 'string' ? raw.replace(/[\s\p{Cc}\p{Zl}\p{Zp}]+/gu, ' ').trim() : '';
    return flat.length > max ? `${flat.slice(0, max - 1).trimEnd()}…` : flat;
}

/**
 * The team record of an organism with its version, or null when the organism is not a team. An archived team
 * answers null too, unless `archived` asks for its record.
 */
export async function readTeamRecordWithVersion(
    storage: Storage, orgId: string, opts: { archived?: boolean } = {},
): Promise<{ team: TeamRecord; version: number; ownerGaii: string } | null> {
    const rec = await findRecord(storage, orgId, opts.archived === true);
    const team = rec ? asTeam(rec.value) : null;
    return rec && team ? { team, version: rec.version ?? 1, ownerGaii: rec.ownerGaii } : null;
}

export async function readTeamRecord(storage: Storage, orgId: string): Promise<TeamRecord | null> {
    return (await readTeamRecordWithVersion(storage, orgId))?.team ?? null;
}

/**
 * Write the team record. A new record is owned by the organism's creator; an update keeps the
 * stored owner and is written on the version it was read at, so two writers never overwrite each
 * other's pending leads. Answers false when the version moved.
 */
export async function writeTeamRecord(
    storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, orgId: string, team: TeamRecord,
    prev: { version: number; ownerGaii: string } | null, creatorOwner: string,
): Promise<boolean> {
    const now = new Date().toISOString();
    const record = {
        key: teamRecordKey(orgId),
        ownerGaii: prev?.ownerGaii ?? (creatorOwner.includes('@') ? creatorOwner : `${creatorOwner}@${config.nodeId}`),
        value: { ...team, updatedAt: now },
        visibility: 'private' as const,
        tags: ['team'],
        ttlHours: null,
        version: (prev?.version ?? 0) + 1,
        createdAt: team.createdAt,
        updatedAt: now,
    };
    if (!prev) return (await storage.createMemoryIfAbsent(record)) !== null;
    return (await storage.setMemoryIfVersion(record, prev.version)) !== null;
}

/**
 * Change the live team record, on the version it was read at. `change` edits the copy it is given and
 * may run again on a newer record, so it reads nothing but its argument; what it throws writes nothing.
 * Answers the written record, or null when there is no team or other writers kept winning.
 */
export async function updateTeamRecord(storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, orgId: string, change: (team: TeamRecord) => void): Promise<TeamRecord | null> {
    for (let attempt = 0; attempt < 8; attempt++) {
        const read = await readTeamRecordWithVersion(storage, orgId);
        if (!read) return null;
        const next = structuredClone(read.team);
        change(next);
        if (await writeTeamRecord(storage, config, orgId, next, read, read.team.createdBy)) return next;
    }
    return null;
}

/** The organism types a team setup writes (setup.ts); only these are read for a team record. */
export const TEAM_ORGANISM_TYPES = new Set(['team', 'virtual team']);

/**
 * Every organism that has a team record, whatever its type says now. The type is a word that any admin
 * may change, so a duty (a last day, an erasure) finds the teams by the record itself.
 */
export async function* teamOrganisms(storage: Storage, archived: 'exclude' | 'include'): AsyncGenerator<OrganismRecord> {
    const PAGE = 200;
    // A list with no member filter is paged by the storage layer, so every page is read.
    for (let page = 1; ; page++) {
        const list = await storage.listOrganisms({ archived, page, perPage: PAGE });
        const teams = new Set((await storage.getMemoryByKeysAnyOwner(list.map(o => teamRecordKey(o.id)))).map(r => r.key));
        for (const organism of list) if (teams.has(teamRecordKey(organism.id))) yield organism;
        if (list.length < PAGE) return;
    }
}

/** The approval gate is on unless a lead turned it off (TeamRecord.approvalGate). */
export function teamGateOn(team: Pick<TeamRecord, 'approvalGate'>): boolean {
    return team.approvalGate !== false;
}

/** The same of a value as it would be stored: one that is no team record leaves no gate. */
export function storedTeamGateOn(value: unknown): boolean {
    const team = asTeam(value);
    return !!team && teamGateOn(team);
}

/** Each team workspace's name in every language: the stored map, or, for a team set up before it was
 *  stored, the kit's names by the workspace's place. */
export function teamWorkspaceNames(team: Pick<TeamRecord, 'workspaces' | 'workspaceNames'>): Record<string, Partial<Record<TeamLang, string>>> {
    if (team.workspaceNames && Object.keys(team.workspaceNames).length) return team.workspaceNames;
    return {
        [team.workspaces.shared]: TEAM_KIT.workspaces[TEAM_WS.shared].name,
        [team.workspaces.decisions]: TEAM_KIT.workspaces[TEAM_WS.decisions].name,
        [team.workspaces.waiting]: TEAM_KIT.workspaces[TEAM_WS.waiting].name,
    };
}

/** What a page needs to show a team in its reader's language. */
export interface TeamNames {
    names: TeamRecord['names'];
    language: TeamLang;
    workspaces: Record<string, Partial<Record<TeamLang, string>>>;
    descriptions: Partial<Record<TeamLang, string>>;
}

/**
 * The team names of the listed organisms that are teams, by organism id: the team's name, its
 * workspaces' names and its description in every language. Organisms of other types cost no read.
 */
export async function teamNamesFor(storage: Storage, organisms: readonly { id: string; type?: string | null }[]): Promise<Map<string, TeamNames>> {
    const out = new Map<string, TeamNames>();
    for (const o of organisms) {
        if (!TEAM_ORGANISM_TYPES.has(String(o.type ?? ''))) continue;
        const team = await readTeamRecord(storage, o.id);
        if (team) out.set(o.id, { names: team.names, language: team.language, workspaces: teamWorkspaceNames(team), descriptions: team.descriptionByLang ?? {} });
    }
    return out;
}

/** The team's name in the reader's language, then the working language, then the organism's name. */
export function teamDisplayName(team: Pick<TeamRecord, 'names' | 'language'> | null, lang: string | null | undefined, fallback: string): string {
    if (!team) return fallback;
    const two = (lang ?? '').slice(0, 2).toLowerCase() as TeamLang;
    return (TEAM_LANGS.includes(two) ? team.names[two] : undefined) ?? team.names[team.language] ?? fallback;
}
