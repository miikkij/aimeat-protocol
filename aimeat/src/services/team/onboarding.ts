/**
 * @file src/services/team/onboarding.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The team's AI onboarding and its record (team setup T11, EU AI Act article 4). Since
 *   2 February 2025 an organisation that uses AI takes measures to support the AI literacy of the
 *   people who use it on its behalf (the wording of Regulation (EU) 2026/1744, in force 27 July 2026:
 *   no guaranteed level), and a supervisor may ask what it did. A team's skill holds how the
 *   team uses AI; the member's own AI goes through it with them (the onboarding section of the skill,
 *   data/team-kit.ts), and when the person confirms they went through it, the node writes who, which
 *   version of the team's guide and when. That entry is the organisation's evidence of one measure
 *   it took for that person. It is a record of the onboarding, not a training course or a test.
 *
 *   ONE RECORD PER TEAM, a collection read as a unit: `organism.<id>.meta.ai-literacy`, under the
 *   team record's owner, written on its version (services/record-cas.ts). One entry per person and
 *   guide version: going through a newer version adds a line, the old one stays. A person whose
 *   membership ends keeps their line, because it says what was done while they were in the team.
 *
 *   WHO WRITES. The person confirms for themselves: the account in person, or their own AI on their
 *   word (`via` records which). Nobody records another person's onboarding.
 *
 *   WHICH AI TOOLS THE PERSON USES AT WORK (2026-12-05). The onboarding asks it, and a person can
 *   also answer it signed in on the Connect your AI page (recordToolAnswer). The answer counts once
 *   per person and team as sums by tool name in the node's inventory of AI tools
 *   (services/ai-tools-inventory/survey.ts), which holds no person. The team's own record keeps
 *   that the person answered and when (`tool_answers`), so a second answer is not counted again. It
 *   keeps WHICH tools they named only while a lead asks for names (TeamRecord.aiToolNames); the
 *   person is told which of the two holds before they answer (status.ts, `ai_onboarding`). When a
 *   lead switches the names off again, the tools every member named are removed from the record
 *   (dropKeptToolNames); that they answered stays. An answer is its own line, not part of the
 *   onboarding line, so answering the question records no onboarding.
 * @structure LiteracyEntry · ToolAnswer · literacyKey · readTeamLiteracy · readTeamToolAnswers ·
 *   recordTeamOnboarding · recordToolAnswer · literacySummary · toolAnswerSummary · dropKeptToolNames
 * @usage const out = await recordTeamOnboarding(deps, caller, orgId, { aiTools: ['Claude', 'Cursor'] });
 * @version-history
 *   v1.1.1 — 2026-12-24 — An agent the organism does not admit records nothing in its team.
 *   v1.0.1 — 2026-12-05 — The description states Article 4 in its wording since 27 July 2026. A person
 *     in no team records against the node's guide (services/ai-literacy/personal.ts).
 *   v1.1.0 — 2026-12-05 — The answer to "which AI tools do you use at work" (wish-varjoagenttien-kartoitus).
 *   v1.0.0 — 2026-11-15 — Initial (wish-tiimipaketti-viisi-syyt-valita-aimeat-nopeasti-k-ytt-n, T11).
 */
import type { Storage } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';
import { emitChange } from '../event-bus.js';
import { siemEmit } from '../siem/siem-export.js';
import { agentBarred } from '../place/agent-access.js';
import { resolveSkillRef } from '../skills.js';
import { logger } from '../../utils/logger.js';
import { readTeamRecordWithVersion, teamDisplayName } from '../team-record/record.js';
import { answeredTools, countToolAnswers } from '../ai-tools-inventory/survey.js';
type Deps = { storage: Storage; config: AimeatConfig };
type TeamDoorFailure = { ok: false; status: number; code: string; message: string };

export const LITERACY_TYPE = 'aimeat.team-ai-literacy/v1' as const;
/** At most this many lines in one team's record; the oldest go first past it. */
const MAX_ENTRIES = 2000;

export interface LiteracyEntry {
    account: string;
    /** When the person confirmed it. */
    at: string;
    /** The team guide that was gone through: the team skill's ref and version. */
    skill: string | null;
    skill_version: string | null;
    /** `person`: confirmed signed in; `ai`: the person's own AI recorded it on their word. */
    via: 'person' | 'ai';
    /** The exact principal that wrote it. */
    by: string;
}
/** One person's answer to "which AI tools do you use at work": counted once per person and team. */
export interface ToolAnswer {
    account: string;
    at: string;
    /** The tools they named, kept only while a lead asks for names (TeamRecord.aiToolNames). */
    tools?: string[];
}
/** What became of the answer about AI tools in one call. */
export interface ToolAnswerOutcome {
    /** How many named tools were added to the node's sums; 0 for an answer given before, or the answer "none". */
    counted: number;
    /** True when this person's answer for this team was counted before, so this one changed nothing. */
    already_answered: boolean;
    /** Whether this team's record keeps which tools the person named. */
    names_kept: boolean;
}
interface LiteracyRecord { type: typeof LITERACY_TYPE; entries: LiteracyEntry[]; tool_answers?: ToolAnswer[] }

export function literacyKey(orgId: string): string { return `organism.${orgId}.meta.ai-literacy`; }

function parse(v: unknown): LiteracyRecord {
    const raw = v as LiteracyRecord | null;
    const entries = Array.isArray(raw?.entries) ? raw.entries : [];
    const answers = Array.isArray(raw?.tool_answers) ? raw.tool_answers : [];
    return {
        type: LITERACY_TYPE,
        entries: entries.filter(e => e && typeof e.account === 'string' && typeof e.at === 'string'),
        tool_answers: answers.filter(a => a && typeof a.account === 'string' && typeof a.at === 'string'),
    };
}

/**
 * The onboarding record the members themselves wrote: the copy under the team record's holder, which
 * is where recordTeamOnboarding and keepToolAnswer write. It was the highest version of any copy, so
 * an admin could store one that marked the whole team as onboarded (secaudit2026nov23, team copies).
 */
async function readRecord(storage: Storage, orgId: string): Promise<LiteracyRecord> {
    const team = await readTeamRecordWithVersion(storage, orgId);
    if (!team) return parse(null);
    return parse((await storage.getMemory(team.ownerGaii, literacyKey(orgId)))?.value);
}

/** Every onboarding line of the team, oldest first. */
export async function readTeamLiteracy(storage: Storage, orgId: string): Promise<LiteracyEntry[]> {
    return (await readRecord(storage, orgId)).entries;
}

/** Every answer to the AI tools question the team's record holds, oldest first. */
export async function readTeamToolAnswers(storage: Storage, orgId: string): Promise<ToolAnswer[]> {
    return (await readRecord(storage, orgId)).tool_answers ?? [];
}

/** Per member of `accounts`: the latest line, or null when they have not gone through it. */
export function literacySummary(entries: LiteracyEntry[], accounts: string[], skillVersion: string | null): { done: number; current: number; of: number; latest: Map<string, LiteracyEntry> } {
    const latest = new Map<string, LiteracyEntry>();
    for (const e of entries) {
        const was = latest.get(e.account);
        if (!was || was.at < e.at) latest.set(e.account, e);
    }
    const members = accounts.filter(a => latest.has(a));
    return {
        done: members.length,
        current: skillVersion ? members.filter(a => latest.get(a)!.skill_version === skillVersion).length : members.length,
        of: accounts.length, latest,
    };
}

/** Who answered the AI tools question, when, and the tools of those whose answer the team kept. */
export function toolAnswerSummary(answers: ToolAnswer[]): { answered: Map<string, string>; tools: Map<string, string[]> } {
    const answered = new Map<string, string>();
    const tools = new Map<string, string[]>();
    for (const a of answers) {
        answered.set(a.account, a.at);
        if (Array.isArray(a.tools)) tools.set(a.account, a.tools.filter(t => typeof t === 'string'));
    }
    return { answered, tools };
}

/**
 * A lead stopped asking for names: remove the tools each member named from the team's record. That
 * they answered, and when, stays. Answers how many answers lost their names.
 */
export async function dropKeptToolNames(storage: Storage, ownerGaii: string, orgId: string): Promise<number> {
    let dropped = 0;
    await updateRecord(storage, ownerGaii, literacyKey(orgId), parse, (cur) => {
        const answers = cur.tool_answers ?? [];
        dropped = answers.filter(a => Array.isArray(a.tools)).length;
        if (!dropped) return UNCHANGED;
        return { ...cur, tool_answers: answers.map(a => ({ account: a.account, at: a.at })) };
    }, { tag: 'team-ai-literacy' });
    return dropped;
}

/** The team skill's current version, or null when it cannot be read. */
export async function teamSkillVersion(deps: Deps, ref: string | null, ownerName: string): Promise<string | null> {
    if (!ref) return null;
    try {
        const s = await resolveSkillRef(deps.storage, deps.config, ref, { ownerName }, { manifestOnly: true });
        return s.version ?? null;
    } catch (err) {
        // A skill that cannot be read is recorded without a version; the onboarding still counts.
        logger.warn('team onboarding: the team skill version could not be read', { ref, error: String(err) });
        return null;
    }
}

/** The team the caller is an active member of, or the refusal. */
async function teamOfCaller(storage: Storage, caller: CallerContext, orgId: string) {
    if (!caller.owner || caller.visitor) return { ok: false as const, status: 403, code: 'FORBIDDEN', message: 'Teams belong to an account of this node' };
    const membership = await storage.getMembership(orgId, caller.owner);
    const read = membership?.status === 'active' ? await readTeamRecordWithVersion(storage, orgId) : null;
    const organism = read ? await storage.getOrganism(orgId) : null;
    if (!read || !organism || organism.archived || agentBarred(organism, caller.principal)) return { ok: false as const, status: 404, code: 'NOT_FOUND', message: 'No team with that organism_id that you are in' };
    return { ok: true as const, read, organism, owner: caller.owner };
}

/** Write one person's answer into the team's record, once, and add it to the node's sums. */
async function keepToolAnswer(
    deps: Deps, read: { team: { aiToolNames?: boolean }; ownerGaii: string }, orgId: string, account: string, tools: { id: string; name: string }[],
): Promise<ToolAnswerOutcome> {
    const namesKept = read.team.aiToolNames === true;
    const answer: ToolAnswer = { account, at: new Date().toISOString(), ...(namesKept ? { tools: tools.map(t => t.name) } : {}) };
    let before = false;
    await updateRecord(deps.storage, read.ownerGaii, literacyKey(orgId), parse, (cur) => {
        const answers = cur.tool_answers ?? [];
        before = answers.some(a => a.account === account);
        return before ? UNCHANGED : { ...cur, tool_answers: [...answers, answer].slice(-MAX_ENTRIES) };
    }, { tag: 'team-ai-literacy' });
    // The sums hold no person: only the tool names go on (services/ai-tools-inventory/survey.ts).
    const counted = before ? 0 : await countToolAnswers(deps, tools);
    if (!before) emitChange('organisms');
    return { counted, already_answered: before, names_kept: namesKept };
}

/**
 * The caller answers "which AI tools do you use at work" for one of their teams, without recording
 * an onboarding. An empty list is the answer "none".
 */
export async function recordToolAnswer(
    deps: Deps, caller: CallerContext, orgId: string, aiTools: unknown,
): Promise<TeamDoorFailure | { ok: true; team: string; ai_tools: ToolAnswerOutcome }> {
    const mine = await teamOfCaller(deps.storage, caller, orgId);
    if (!mine.ok) return mine;
    const tools = answeredTools(aiTools);
    if (!tools) return { ok: false, status: 400, code: 'INVALID_INPUT', message: 'ai_tools is required: the tools the person uses at work, as a list of names. An empty list is the answer "none".' };
    const outcome = await keepToolAnswer(deps, mine.read, orgId, mine.owner, tools);
    const locale = (await deps.storage.getGHIIByOwner(mine.owner))?.locale ?? null;
    return { ok: true, team: teamDisplayName(mine.read.team, locale, mine.organism.name), ai_tools: outcome };
}

/**
 * The caller confirms they went through the team's AI onboarding. `aiTools` is their answer to
 * "which AI tools do you use at work" (an empty list is "none"); left out, nothing about tools is recorded.
 */
export async function recordTeamOnboarding(
    deps: Deps, caller: CallerContext, orgId: string, input: { aiTools?: unknown } = {},
): Promise<TeamDoorFailure | { ok: true; entry: LiteracyEntry; already: boolean; team: string; ai_tools?: ToolAnswerOutcome }> {
    const { storage } = deps;
    const mine = await teamOfCaller(storage, caller, orgId);
    if (!mine.ok) return mine;
    const { read, organism } = mine;
    const skill = read.team.skill?.ref ?? null;
    const version = await teamSkillVersion(deps, skill, mine.owner);
    const entry: LiteracyEntry = {
        account: mine.owner, at: new Date().toISOString(), skill, skill_version: version,
        via: caller.inPerson ? 'person' : 'ai', by: caller.principal,
    };
    let already = false;
    await updateRecord(storage, read.ownerGaii, literacyKey(orgId), parse, (cur) => {
        const same = cur.entries.find(e => e.account === entry.account && e.skill === skill && e.skill_version === version);
        if (same) { already = true; Object.assign(entry, same); return UNCHANGED; }
        already = false;
        return { ...cur, entries: [...cur.entries, entry].slice(-MAX_ENTRIES) };
    }, { tag: 'team-ai-literacy' });
    const tools = answeredTools(input.aiTools);
    const toolOutcome = tools ? await keepToolAnswer(deps, read, orgId, mine.owner, tools) : undefined;
    if (!already) {
        emitChange('organisms');
        siemEmit('team', { organism_id: orgId, action: 'team:ai-onboarding', account: mine.owner, skill: skill ?? '', skill_version: version ?? '', via: entry.via });
    }
    const locale = (await storage.getGHIIByOwner(mine.owner))?.locale ?? null;
    return { ok: true, entry, already, team: teamDisplayName(read.team, locale, organism.name), ...(toolOutcome ? { ai_tools: toolOutcome } : {}) };
}
