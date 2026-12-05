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
 *   WHICH AI TOOLS THE PERSON USES AT WORK (2026-12-05). The onboarding asks it, and the answer
 *   counts once per person and team as sums by tool name in the node's inventory of AI tools
 *   (services/ai-tools-inventory/survey.ts), which holds no person. The team's own record keeps that
 *   the person answered and when (`ai_tools_at`), so a second answer is not counted again. It keeps
 *   WHICH tools they named (`ai_tools`) only when a lead asked for names (TeamRecord.aiToolNames);
 *   the person is told which of the two holds before they answer (status.ts, `ai_onboarding`). When a
 *   lead switches the names off again, the tools every member named are removed from the record
 *   (dropKeptToolNames); that they answered stays.
 * @structure LiteracyEntry · literacyKey · readTeamLiteracy · recordTeamOnboarding · literacySummary ·
 *   dropKeptToolNames
 * @usage const out = await recordTeamOnboarding(deps, caller, orgId, { aiTools: ['Claude', 'Cursor'] });
 * @version-history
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
import { siemEmit } from '../node-admin/siem-export.js';
import { resolveSkillRef } from '../skills.js';
import { logger } from '../../utils/logger.js';
import { readTeamRecordWithVersion, teamDisplayName } from './record.js';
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
    /** When the person answered which AI tools they use at work; the answer is counted once per person and team. */
    ai_tools_at?: string;
    /** The tools they named, kept only when a lead asked for names (TeamRecord.aiToolNames). */
    ai_tools?: string[];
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
interface LiteracyRecord { type: typeof LITERACY_TYPE; entries: LiteracyEntry[] }

export function literacyKey(orgId: string): string { return `organism.${orgId}.meta.ai-literacy`; }

function parse(v: unknown): LiteracyRecord {
    const entries = Array.isArray((v as LiteracyRecord | null)?.entries) ? (v as LiteracyRecord).entries : [];
    return { type: LITERACY_TYPE, entries: entries.filter(e => e && typeof e.account === 'string' && typeof e.at === 'string') };
}

/** Every onboarding line of the team, oldest first. */
export async function readTeamLiteracy(storage: Storage, orgId: string): Promise<LiteracyEntry[]> {
    const { items } = await storage.listAllMemory({ prefix: literacyKey(orgId), limit: 5 });
    const rec = items.filter(r => r.key === literacyKey(orgId)).sort((a, b) => b.version - a.version)[0];
    return parse(rec?.value).entries;
}

/** Per member of `accounts`: the latest line, or null when they have not gone through it. */
export function literacySummary(entries: LiteracyEntry[], accounts: string[], skillVersion: string | null): {
    done: number; current: number; of: number; latest: Map<string, LiteracyEntry>;
    /** The accounts that answered which AI tools they use, and the tools of those whose answer the team kept. */
    answered: Set<string>; tools: Map<string, string[]>;
} {
    const latest = new Map<string, LiteracyEntry>();
    const answered = new Set<string>();
    const tools = new Map<string, string[]>();
    for (const e of entries) {
        const was = latest.get(e.account);
        if (!was || was.at < e.at) latest.set(e.account, e);
        if (typeof e.ai_tools_at === 'string') answered.add(e.account);
        if (Array.isArray(e.ai_tools)) tools.set(e.account, e.ai_tools.filter(t => typeof t === 'string'));
    }
    const members = accounts.filter(a => latest.has(a));
    return {
        done: members.length,
        current: skillVersion ? members.filter(a => latest.get(a)!.skill_version === skillVersion).length : members.length,
        of: accounts.length, latest, answered, tools,
    };
}

/**
 * A lead stopped asking for names: remove the tools each member named from the team's record. The
 * line itself and the fact of the answer (`ai_tools_at`) stay. Answers how many lines lost their names.
 */
export async function dropKeptToolNames(storage: Storage, ownerGaii: string, orgId: string): Promise<number> {
    let dropped = 0;
    await updateRecord(storage, ownerGaii, literacyKey(orgId), parse, (cur) => {
        dropped = cur.entries.filter(e => Array.isArray(e.ai_tools)).length;
        if (!dropped) return UNCHANGED;
        return { type: LITERACY_TYPE, entries: cur.entries.map((e) => { const kept = { ...e }; delete kept.ai_tools; return kept; }) };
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

/**
 * The caller confirms they went through the team's AI onboarding. `aiTools` is their answer to
 * "which AI tools do you use at work" (an empty list is "none"); left out, nothing about tools is recorded.
 */
export async function recordTeamOnboarding(
    deps: Deps, caller: CallerContext, orgId: string, input: { aiTools?: unknown } = {},
): Promise<TeamDoorFailure | { ok: true; entry: LiteracyEntry; already: boolean; team: string; ai_tools?: ToolAnswerOutcome }> {
    const { storage } = deps;
    if (!caller.owner || caller.visitor) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Teams belong to an account of this node' };
    const membership = await storage.getMembership(orgId, caller.owner);
    const read = membership?.status === 'active' ? await readTeamRecordWithVersion(storage, orgId) : null;
    const organism = read ? await storage.getOrganism(orgId) : null;
    if (!read || !organism || organism.archived) return { ok: false, status: 404, code: 'NOT_FOUND', message: 'No team with that organism_id that you are in' };
    const skill = read.team.skill?.ref ?? null;
    const version = await teamSkillVersion(deps, skill, caller.owner);
    const entry: LiteracyEntry = {
        account: caller.owner, at: new Date().toISOString(), skill, skill_version: version,
        via: caller.inPerson ? 'person' : 'ai', by: caller.principal,
    };
    const tools = answeredTools(input.aiTools);
    const namesKept = read.team.aiToolNames === true;
    /** The fields an answer adds to the person's line. */
    const answer = tools ? { ai_tools_at: entry.at, ...(namesKept ? { ai_tools: tools.map(t => t.name) } : {}) } : null;
    let already = false;
    let answeredBefore = false;
    await updateRecord(storage, read.ownerGaii, literacyKey(orgId), parse, (cur) => {
        answeredBefore = cur.entries.some(e => e.account === entry.account && typeof e.ai_tools_at === 'string');
        const adds = answer && !answeredBefore ? answer : null;
        const same = cur.entries.find(e => e.account === entry.account && e.skill === skill && e.skill_version === version);
        already = !!same;
        if (same) {
            Object.assign(entry, same, adds ?? {});
            return adds ? { type: LITERACY_TYPE, entries: cur.entries.map(e => (e === same ? { ...same, ...adds } : e)) } : UNCHANGED;
        }
        return { type: LITERACY_TYPE, entries: [...cur.entries, { ...entry, ...(adds ?? {}) }].slice(-MAX_ENTRIES) };
    }, { tag: 'team-ai-literacy' });
    // The sums hold no person: only the tool names go on (services/ai-tools-inventory/survey.ts).
    const toolOutcome: ToolAnswerOutcome | undefined = tools
        ? { counted: answeredBefore ? 0 : await countToolAnswers(deps, tools), already_answered: answeredBefore, names_kept: namesKept }
        : undefined;
    if (answer && !answeredBefore) Object.assign(entry, answer);
    if (!already) {
        emitChange('organisms');
        siemEmit('team', { organism_id: orgId, action: 'team:ai-onboarding', account: caller.owner, skill: skill ?? '', skill_version: version ?? '', via: entry.via });
    }
    const locale = (await storage.getGHIIByOwner(caller.owner))?.locale ?? null;
    return { ok: true, entry, already, team: teamDisplayName(read.team, locale, organism.name), ...(toolOutcome ? { ai_tools: toolOutcome } : {}) };
}
