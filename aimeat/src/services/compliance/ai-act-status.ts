/**
 * @file src/services/compliance/ai-act-status.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI Act status: one table of obligation, evidence and gap, built from what the node
 *   already holds. It stores nothing. Two rings: the whole node for the operator
 *   (report.ai_act of services/compliance-report/report.ts) and one company for its owner
 *   (GET /v1/companies/:id/ai-act and aimeat_company_list { ai_act }).
 *
 *   WHAT IT READS. The recorded AI onboardings (the teams' records, services/team/onboarding.ts, and
 *   each person's own, services/ai-literacy/personal.ts), the AI rules and approvals of the shared
 *   places (services/place/agent-policy.ts, the team approval gate), the retention settings of the
 *   node's logs, the AI provenance roll-up (services/transparency/transparency-report.ts), the use-case register
 *   and its gaps, and each app's data map with its AI Act answers.
 *
 *   WHAT IT SAYS AND WHAT IT DOES NOT. Each row states what the node holds as evidence and what is
 *   missing. No row says that an organisation meets the Regulation, and `note` says the table is a
 *   list of evidence and no legal advice (ruling
 *   decision-tietosuojatodisteen-ja-ai-act-tilan-tekstit-lukee-juristi-en: a lawyer reads the texts
 *   before a customer gets them). The obligation texts a person reads are in the locale files under
 *   `aiAct.ob.*`; `ref.text` here is the same statement in English for a machine reader.
 *
 *   THE REGULATION AS READ ON 2026-12-05. Regulation (EU) 2024/1689 as amended by Regulation (EU)
 *   2026/1744 (in force 27 July 2026): Article 4 in its replaced wording (measures to support AI
 *   literacy, no guaranteed level), Article 26(2) and 26(6) unchanged, Article 50 with paragraph 7
 *   replaced, Article 111(4) added (Article 50(2) by 2 December 2026 for systems on the market before
 *   2 August 2026) and Article 113 point (c): Chapter III from 2 December 2027 for Annex III systems
 *   and from 2 August 2028 for Annex I systems.
 *
 *   WHO SEES NAMES. The node-wide ring holds counts only: an operator learns how many people have no
 *   recorded onboarding and in which team, never who. The company ring names the people only to a
 *   company owner who is also an owner of the linked shared place (or when the company has no
 *   shared place and its only person is the owner).
 * @structure AiActRow · AiActStatus · AI_ACT_DATES · SIX_MONTHS_DAYS · buildNodeAiActStatus ·
 *   buildCompanyAiActStatus · companyAiActForCaller · inviteMissingToOnboarding
 * @usage const ai_act = await buildNodeAiActStatus({ storage, config }, { usecases, gaps, transparency });
 * @version-history
 *   v1.1.0 — 2026-12-24 — A person is reminded at most once in REMIND_AGAIN_DAYS days per company, and
 *     the answer names who was left out (F-393689b31f); a company whose owner has left its linked place
 *     reads nothing of the place and says so (F-ff371686bb); every app is counted, and one that cannot
 *     be read is named (F-1b810a1210, F-69c6e23fb5; security review portion 52).
 *   v1.0.0 — 2026-12-05 — Initial (wish-ai-act-tila-yhdell-sivulla-velvoitteet-todisteet-ja-puutteet).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import type { AiTransparencyReport } from '../transparency/transparency-report.js';
import { buildAiTransparencyReport, DEFAULT_TREND_DAYS } from '../transparency/transparency-report.js';
import { localAccountName } from '../../utils/gaii.js';
import { readTeamRecord, teamDisplayName, teamGateOn, TEAM_ORGANISM_TYPES } from '../team-record/record.js';
import { readTeamLiteracy, teamSkillVersion, type LiteracyEntry } from '../team/onboarding.js';
import { nodeLiteracyByAccount, readOwnLiteracy, latestOf, nodeGuideVersion } from '../ai-literacy/personal.js';
import { readAgentPolicy, decideAgentAct, type AgentAct } from '../place/agent-policy.js';
import { isOrganismOwner } from '../place/owners.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { aiAnswersOf } from '../data-map-record/map-read.js';
import { appDataMapId } from '../app-record/app-ref.js';
import type { DataMap } from '../data-map-record/data-map-types.js';
import { appAiSignals, type AppAiSignals } from '../data-map-record/app-signals.js';
import { eachApp, scanApps } from './app-scan.js';
import { systemGhiiFor } from '../compliance-record/register.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { requireOwnCompany, CompanyError } from '../company-record/own-company.js';
import { notify } from '../notify.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** Article 26(6): at least six months. Counted as 183 days. */
export const SIX_MONTHS_DAYS = 183;
/** How many organisms one read looks through. */
const SCAN = 1000;
/** How many teams the node-wide breakdown lists. */
const TEAMS_LISTED = 100;
/** How many people of one company are read. */
const COMPANY_PEOPLE = 500;

/** The application dates the rows cite, from Article 113 and Article 111(4) as amended. */
export const AI_ACT_DATES = [
    { code: 'chapters-1-2', date: '2025-02-02', text: 'Chapters I and II apply, Article 4 (AI literacy) among them.' },
    { code: 'general', date: '2026-08-02', text: 'The Regulation applies in general, Article 50 (transparency) among the rest.' },
    { code: 'art-50-2-existing', date: '2026-12-02', text: 'A system placed on the market before 2 August 2026 meets Article 50(2) by this day (Article 111(4)).' },
    { code: 'high-risk-annex-3', date: '2027-12-02', text: 'Chapter III, with Article 26, applies to the high-risk systems of Annex III.' },
    { code: 'high-risk-annex-1', date: '2028-08-02', text: 'Chapter III applies to the high-risk systems under Article 6(1) and Annex I.' },
] as const;

export type AiActRowCode = 'ai-literacy' | 'human-oversight' | 'log-keeping' | 'transparency' | 'use-case-register' | 'app-statements';
/** The states the anti-money-laundering obligations also use (services/aml/report.ts). */
export type AiActRowStatus = 'evidence' | 'check' | 'missing' | 'not_applicable';

export interface AiActRow {
    code: AiActRowCode;
    ref: {
        act: 'Regulation (EU) 2024/1689';
        /** The article the row reads, so a reader can check it: "Art. 4", "Art. 26(2)". */
        article: string;
        /** The first day the article applies, or null when the row names no single article duty. */
        applies_from: string | null;
        /** True when the article concerns only a high-risk AI system. */
        high_risk_only: boolean;
        /** What the article asks, in English. People read the locale text `aiAct.ob.<code>.text`. */
        text: string;
    };
    status: AiActRowStatus;
    /** Which sentence the surfaces say (`aiAct.ev.<code>.<variant>`). */
    variant: string;
    /** The figures and facts the sentences turn on. Never a guess. */
    evidence: Record<string, unknown>;
    /** The evidence sentence in English. */
    text: string;
    /** The gap sentence in English, or null when the node finds none. */
    gap: string | null;
    /** Where the gap is fixed. */
    fix: { url: string; note: string } | null;
}

export interface AiActStatus {
    ring: 'node-wide' | 'company';
    company?: { id: string; name: string; organism_id: string | null; place: string | null };
    generated_at: string;
    regulation: { act: 'Regulation (EU) 2024/1689'; amended_by: 'Regulation (EU) 2026/1744'; read_on: '2026-12-05'; dates: typeof AI_ACT_DATES };
    rows: AiActRow[];
    totals: Record<AiActRowStatus, number>;
    /** Read first: what this table is and is not. */
    note: string;
}

const NOTE = 'This table lists the evidence this node holds for each obligation and what is missing. '
    + 'It is not legal advice, and it does not say that an organisation meets the Regulation. '
    + 'Whether an obligation applies to you, and whether the evidence is enough, is for you and your lawyer to decide.';

const OB: Record<AiActRowCode, AiActRow['ref']> = {
    'ai-literacy': {
        act: 'Regulation (EU) 2024/1689', article: 'Art. 4', applies_from: '2025-02-02', high_risk_only: false,
        text: 'A provider or deployer of AI systems takes measures to support the AI literacy of its staff and of other people who operate and use AI systems for it. The article does not ask it to guarantee a level of AI literacy for any one person. Applies since 2 February 2025, in this wording since 27 July 2026 (Regulation (EU) 2026/1744).',
    },
    'human-oversight': {
        act: 'Regulation (EU) 2024/1689', article: 'Art. 26(2)', applies_from: '2027-12-02', high_risk_only: true,
        text: 'A deployer of a high-risk AI system assigns human oversight to people who have the competence, the training and the authority for it, and the support they need. Applies to high-risk systems only: from 2 December 2027 for the uses in Annex III and from 2 August 2028 for those under Annex I.',
    },
    'log-keeping': {
        act: 'Regulation (EU) 2024/1689', article: 'Art. 26(6)', applies_from: '2027-12-02', high_risk_only: true,
        text: 'A deployer of a high-risk AI system keeps the logs the system generates automatically, as far as the logs are under its control, for a period that fits the purpose of the system and for at least six months, unless other Union or national law says otherwise. Applies to high-risk systems only, from the same days as Article 26(2).',
    },
    transparency: {
        act: 'Regulation (EU) 2024/1689', article: 'Art. 50', applies_from: '2026-08-02', high_risk_only: false,
        text: 'Article 50(2): a provider of an AI system that generates synthetic text, image, audio or video marks the output in a machine-readable format as artificially generated. Article 50(4): a deployer discloses a deep fake, and discloses AI-generated text it publishes to inform the public on matters of public interest, unless a person reviewed the text and someone holds editorial responsibility for it. Article 50(5): the information is given at the latest at the first interaction or exposure. Applies from 2 August 2026; a system on the market before that day meets Article 50(2) by 2 December 2026.',
    },
    'use-case-register': {
        act: 'Regulation (EU) 2024/1689', article: 'Art. 5, Art. 6(2), Annex III', applies_from: null, high_risk_only: false,
        text: 'Article 5 prohibits certain AI practices, and Article 6(2) with Annex III names the uses that are high-risk. Article 26 concerns high-risk systems only, so an organisation needs to know the risk class of each of its uses. The Regulation does not ask a deployer to keep this register: the register is how this node records the classification.',
    },
    'app-statements': {
        act: 'Regulation (EU) 2024/1689', article: 'Art. 6(2), Annex III, Art. 50', applies_from: null, high_risk_only: false,
        text: 'The maker of each app states where the app keeps its data, and for an app that uses AI answers the node\'s AI Act questions: whether the use is in an Annex III area and whether people are told they deal with AI. The Regulation does not ask for this statement by name: it is the evidence behind a risk class and the Article 50 answers.',
    },
};

function totalsOf(rows: AiActRow[]): Record<AiActRowStatus, number> {
    const out: Record<AiActRowStatus, number> = { evidence: 0, check: 0, missing: 0, not_applicable: 0 };
    for (const r of rows) out[r.status]++;
    return out;
}

function shell(ring: AiActStatus['ring'], rows: AiActRow[], company?: AiActStatus['company']): AiActStatus {
    return {
        ring, ...(company ? { company } : {}),
        generated_at: new Date().toISOString(),
        regulation: { act: 'Regulation (EU) 2024/1689', amended_by: 'Regulation (EU) 2026/1744', read_on: '2026-12-05', dates: AI_ACT_DATES },
        rows, totals: totalsOf(rows), note: NOTE,
    };
}

/* ── The rows both rings share ─────────────────────────────────────────────────────────────────── */

/** Article 50: what the provenance roll-up counted, and whether recording and the label are on. */
function transparencyRow(config: AimeatConfig, tr: Pick<AiTransparencyReport, 'public_total' | 'labelled' | 'unlabelled'>, fixUrl: string): AiActRow {
    const on = !!config.aiProvenance;
    const labelOn = config.aiLabelPublic !== 'off';
    const evidence = {
        provenance_on: on, label_policy: config.aiLabelPublic, public_total: tr.public_total, labelled: tr.labelled,
        unlabelled: tr.unlabelled, statement_url: '/v1/ai-transparency',
    };
    if (!on || !labelOn) {
        return {
            code: 'transparency', ref: OB.transparency, status: 'missing', variant: on ? 'labelOff' : 'off', evidence,
            text: on ? 'The node records how content was made, and the label on public content is switched off.'
                : 'Recording of how content was made is switched off on this node.',
            gap: on ? 'Public content a model produced is shown without a label.' : 'Nothing is recorded, so the node can show nothing for this row.',
            fix: { url: fixUrl, note: 'The operator switches the recording and the label on in the node settings (AIMEAT_AI_PROVENANCE, AIMEAT_AI_LABEL_PUBLIC).' },
        };
    }
    return {
        code: 'transparency', ref: OB.transparency, status: tr.unlabelled > 0 ? 'check' : 'evidence', variant: 'on', evidence,
        text: `Content a model produced gets a record of how it was made, and public content gets a label. Public items in the last ${DEFAULT_TREND_DAYS} days: ${tr.public_total}, with a label: ${tr.labelled}. The node's public statement is at /v1/ai-transparency.`,
        gap: tr.unlabelled > 0 ? `Public items a model produced that nobody recorded reviewing and that have no label: ${tr.unlabelled}.` : null,
        fix: tr.unlabelled > 0 ? { url: fixUrl, note: 'Open the items without a label and record the review, or let the label show.' } : null,
    };
}

interface AppCounts { apps: number; with_map: number; use_ai: number; with_answers: number; high_risk_area: number; without_map: string[]; without_answers: string[]; unread: string[] }

/** Each app's data map and its AI Act answers, for every app or one owner's. */
async function appCounts(storage: Storage, config: AimeatConfig, ownerGhii?: string): Promise<AppCounts> {
    const out: AppCounts = { apps: 0, with_map: 0, use_ai: 0, with_answers: 0, high_risk_area: 0, without_map: [], without_answers: [], unread: [] };
    const read = await eachApp<{ ref: string; map: DataMap | null; s: AppAiSignals | null }>(await scanApps(storage, config, { ownerGhii }), 'its AI Act statements', async ({ app, ownerGhii: of, ref }) => {
        const map = await readAppDataMap(storage, of, appDataMapId(app.filename));
        return { ref, map, s: appAiSignals(map, app.manifest?.aiPosture) };
    }, ({ ref }) => ({ ref, map: null, s: null }));
    for (const { ref, map, s } of read) {
        out.apps++;
        if (!s) { out.unread.push(ref); continue; }
        if (map && map.source !== 'none') out.with_map++; else out.without_map.push(ref);
        if (!s.usesAi) continue;
        out.use_ai++;
        if (s.annex3) out.high_risk_area++;
        if (Object.keys(aiAnswersOf(map)).length > 0) out.with_answers++; else out.without_answers.push(ref);
    }
    return out;
}

function appRow(c: AppCounts, fixUrl: string, named: boolean): AiActRow {
    const noMap = c.without_map.length;
    const noAnswers = c.use_ai - c.with_answers;
    const unread = c.unread.length;
    const evidence: Record<string, unknown> = {
        apps: c.apps, with_map: c.with_map, without_map: noMap, use_ai: c.use_ai, with_answers: c.with_answers,
        without_answers: noAnswers, high_risk_area: c.high_risk_area,
        ...(unread ? { unread } : {}),
        ...(named ? { apps_without_map: c.without_map.slice(0, 50), apps_without_answers: c.without_answers.slice(0, 50), ...(unread ? { apps_unread: c.unread.slice(0, 50) } : {}) } : {}),
    };
    if (c.apps === 0) {
        return { code: 'app-statements', ref: OB['app-statements'], status: 'not_applicable', variant: 'none', evidence, text: 'No app is published here.', gap: null, fix: null };
    }
    const status: AiActRowStatus = noMap + noAnswers + unread === 0 ? 'evidence' : c.with_map + unread === 0 ? 'missing' : 'check';
    const gapParts = [
        noMap > 0 ? `Apps without a data map: ${noMap}${named ? ` (${c.without_map.slice(0, 50).join(', ')})` : ''}.` : '',
        noAnswers > 0 ? `Apps that use AI without the AI Act answers: ${noAnswers}${named ? ` (${c.without_answers.slice(0, 50).join(', ')})` : ''}.` : '',
        unread > 0 ? `Apps whose data map could not be read: ${unread}${named ? ` (${c.unread.slice(0, 50).join(', ')})` : ''}.` : '',
    ].filter(Boolean);
    return {
        code: 'app-statements', ref: OB['app-statements'], status, variant: 'counts', evidence,
        text: `Apps with a data map: ${c.with_map} of ${c.apps}. Apps that use AI: ${c.use_ai}, with the maker's AI Act answers: ${c.with_answers}. Apps that point to an Annex III area: ${c.high_risk_area}.`,
        gap: gapParts.length ? gapParts.join(' ') : null,
        fix: gapParts.length ? { url: fixUrl, note: 'The maker of the app writes the data map and the answers: aimeat_datamap_get shows the questions, aimeat_datamap_set saves them.' } : null,
    };
}

/** The acts of an agent that wait for a person in a place, as words. */
const WATCHED_ACTS: AgentAct[] = ['send', 'pay', 'delete', 'publish'];

async function placeOversight(deps: Deps, organism: OrganismRecord): Promise<{ rules: boolean; held: AgentAct[]; team_gate: boolean; written_rules: number }> {
    const view = await readAgentPolicy(deps, organism.id);
    const held = view.declared ? WATCHED_ACTS.filter(a => decideAgentAct(view, a).hold) : [];
    const team = TEAM_ORGANISM_TYPES.has(String(organism.type ?? '')) ? await readTeamRecord(deps.storage, organism.id) : null;
    const teamGate = !!team && teamGateOn(team);
    // The team approval gate holds a delete, and a send or a payment by an agent that works for the team.
    const all = teamGate ? [...new Set<AgentAct>([...held, 'send', 'pay', 'delete'])] : held;
    return { rules: all.length > 0, held: all, team_gate: teamGate, written_rules: view.rules.length };
}

/* ── The node-wide ring ────────────────────────────────────────────────────────────────────────── */

export interface NodeAiActInputs {
    /** The register's use cases with their verdicts, as the report holds them. */
    usecases: Array<{ risk: { class: string } }>;
    /** The report's AI-use gaps. */
    gaps: Array<{ kind: string }>;
    transparency: Pick<AiTransparencyReport, 'public_total' | 'labelled' | 'unlabelled'>;
    /** The storage the report reads its apps through (the batched reader of report-reads.ts). */
    reads?: Storage;
}

async function nodeLiteracyRow(deps: Deps): Promise<AiActRow> {
    const { storage, config } = deps;
    // The reserved account `anonymous` is no person (services/app/isolation.ts counts people the same way).
    const people = (await storage.listGHIIs()).map(g => g.username).filter(name => name && name !== 'anonymous');
    const recorded = new Set<string>();
    const inTeam = new Set<string>();
    /** `names` is the team's name per language, so a page says it in its reader's language. */
    const byTeam: Array<{ organism_id: string; name: string; names: Partial<Record<string, string>>; members: number; recorded: number }> = [];
    const organisms = await storage.listOrganisms({ perPage: SCAN, archived: 'exclude' });
    for (const organism of organisms) {
        if (!TEAM_ORGANISM_TYPES.has(String(organism.type ?? ''))) continue;
        const team = await readTeamRecord(storage, organism.id);
        if (!team) continue;
        const accounts = (await storage.listMembers(organism.id)).filter(m => m.status === 'active').map(m => m.ghii);
        const done = new Set((await readTeamLiteracy(storage, organism.id)).map(e => e.account));
        let n = 0;
        for (const a of accounts) { inTeam.add(a); if (done.has(a)) { recorded.add(a); n++; } }
        byTeam.push({ organism_id: organism.id, name: teamDisplayName(team, null, organism.name), names: team.names ?? {}, members: accounts.length, recorded: n });
    }
    const personal = await nodeLiteracyByAccount(storage, config.nodeId);
    for (const account of personal.latest.keys()) recorded.add(account);
    const known = people.filter(p => recorded.has(p)).length;
    const missing = people.filter(p => !recorded.has(p));
    const outside = missing.filter(p => !inTeam.has(p)).length;
    const evidence = {
        people: people.length, recorded: known, missing: missing.length, missing_outside_teams: outside,
        teams: byTeam.length, recorded_outside_teams: [...personal.latest.keys()].filter(a => !inTeam.has(a)).length,
        by_team: byTeam.sort((a, b) => (b.members - b.recorded) - (a.members - a.recorded) || a.name.localeCompare(b.name)).slice(0, TEAMS_LISTED),
        complete: organisms.length < SCAN && personal.complete,
    };
    const status: AiActRowStatus = people.length === 0 ? 'not_applicable' : missing.length === 0 ? 'evidence' : known === 0 ? 'missing' : 'check';
    return {
        code: 'ai-literacy', ref: OB['ai-literacy'], status, variant: 'node', evidence,
        text: `${known} of ${people.length} people have a recorded AI onboarding: who, which version of the guide and when.`,
        gap: missing.length ? `Without a recorded onboarding: ${missing.length}. Of them in no team: ${outside}.` : null,
        fix: missing.length ? { url: '/v1/admin?tab=org-ownership', note: 'A person records their own onboarding with their AI: a team member through the team guide, anyone else through the node guide (skill aimeat-ai-onboarding). A team lead sees the names; this view holds counts only.' } : null,
    };
}

async function nodeOversightRow(deps: Deps): Promise<AiActRow> {
    const { storage, config } = deps;
    const organisms = await storage.listOrganisms({ perPage: SCAN, archived: 'exclude' });
    let withRules = 0;
    for (const organism of organisms) if ((await placeOversight(deps, organism)).rules) withRules++;
    const byOrg = organisms.length ? await storage.listPendingApprovalsForOrgs(organisms.map(o => o.id)) : {};
    const approvals = Object.values(byOrg).reduce((n, list) => n + list.length, 0);
    const nodeLevel = /^L[1-5]$/.test(config.agentPolicyLevel ?? '') ? config.agentPolicyLevel : null;
    const without = organisms.length - withRules;
    const evidence = { places: organisms.length, places_with_rules: withRules, places_without_rules: without, node_level: nodeLevel, approvals_recorded: approvals };
    if (organisms.length === 0) {
        return {
            code: 'human-oversight', ref: OB['human-oversight'], status: 'not_applicable', variant: 'none', evidence,
            text: 'No shared place exists on this node, so no AI rules are in use.', gap: null, fix: null,
        };
    }
    const status: AiActRowStatus = without === 0 ? 'evidence' : withRules === 0 ? 'missing' : 'check';
    return {
        code: 'human-oversight', ref: OB['human-oversight'], status, variant: 'node', evidence,
        text: `Shared places with AI rules in force: ${withRules} of ${organisms.length}. There an agent waits for a person before it sends, pays or deletes. Approvals on record: ${approvals}.`,
        gap: without ? `Shared places without AI rules: ${without}. An agent acts there without waiting for a person.` : null,
        fix: without ? { url: '/v1/admin?tab=config', note: 'The setting agents.policy_level sets a rule for every place on the node. The owners of a place set its own rules on their Shared places page.' } : null,
    };
}

function logRow(config: AimeatConfig): AiActRow {
    const logs = [
        { log: 'access', days: config.consentAuditRetentionDays, setting: 'consent.audit_retention_days' },
        { log: 'decisions', days: config.decideRetentionDays, setting: 'decide.retention_days' },
        { log: 'execution', days: config.executionLogRetentionDays, setting: 'tasks.execution_log_retention_days' },
        { log: 'ai-jobs', days: config.aiJobLogRetentionDays, setting: 'ai.job_log_retention_days' },
    ];
    const short = logs.filter(l => !(l.days >= SIX_MONTHS_DAYS));
    const status: AiActRowStatus = short.length === 0 ? 'evidence' : short.length === logs.length ? 'missing' : 'check';
    return {
        code: 'log-keeping', ref: OB['log-keeping'], status, variant: 'days',
        evidence: { logs, threshold_days: SIX_MONTHS_DAYS, short: short.map(l => l.log) },
        text: `The node keeps the access log ${logs[0]!.days} days, the decision records ${logs[1]!.days} days, the execution log of workflow and action runs ${logs[2]!.days} days and the AI job log ${logs[3]!.days} days.`,
        gap: short.length ? `${short.length} of these are kept for less than six months (${SIX_MONTHS_DAYS} days): ${short.map(l => `${l.log} (${l.setting})`).join(', ')}.` : null,
        fix: short.length ? { url: '/v1/admin?tab=config', note: `Set ${short.map(l => l.setting).join(', ')} to ${SIX_MONTHS_DAYS} or more.` } : null,
    };
}

function registerRow(inputs: NodeAiActInputs): AiActRow {
    const usecases = inputs.usecases.length;
    const unclassified = inputs.usecases.filter(u => u.risk.class === 'unclassified').length;
    const high = inputs.usecases.filter(u => u.risk.class === 'high').length;
    const apps = inputs.gaps.filter(g => g.kind === 'app-uses-ai-not-in-register').length;
    const models = inputs.gaps.filter(g => g.kind === 'undocumented-ai-activity').length;
    const evidence = { usecases, unclassified, high_risk: high, apps_not_in_register: apps, models_not_in_register: models };
    const open = unclassified + apps + models;
    if (usecases === 0 && open === 0) {
        return { code: 'use-case-register', ref: OB['use-case-register'], status: 'not_applicable', variant: 'none', evidence, text: 'The register is empty, and the node found no AI use to write into it.', gap: null, fix: null };
    }
    const gapParts = [
        unclassified ? `Use cases without a risk class: ${unclassified}.` : '',
        apps ? `Apps that use AI and that no use case names: ${apps}.` : '',
        models ? `Models that were used and that no use case names: ${models}.` : '',
    ].filter(Boolean);
    return {
        code: 'use-case-register', ref: OB['use-case-register'], status: open === 0 ? 'evidence' : usecases === 0 ? 'missing' : 'check', variant: 'counts', evidence,
        text: `Use cases in the register: ${usecases}. In the high-risk class: ${high}.`,
        gap: gapParts.length ? gapParts.join(' ') : null,
        fix: gapParts.length ? { url: '/v1/admin?tab=compliance#adm-cmp-04', note: 'The register on the Compliance page: let the node draft the missing entries, answer the open questions and save.' } : null,
    };
}

/** The whole node, for the operator. Counts only: no row names a person. */
export async function buildNodeAiActStatus(deps: Deps, inputs: NodeAiActInputs): Promise<AiActStatus> {
    const rows = [
        await nodeLiteracyRow(deps),
        await nodeOversightRow(deps),
        logRow(deps.config),
        transparencyRow(deps.config, inputs.transparency, '/v1/admin?tab=apps'),
        registerRow(inputs),
        appRow(await appCounts(inputs.reads ?? deps.storage, deps.config), '/v1/admin?tab=apps', false),
    ];
    return shell('node-wide', rows);
}

/* ── One company ───────────────────────────────────────────────────────────────────────────────── */

interface CompanyPeople {
    organism: OrganismRecord | null;
    place: string | null;
    /** The owner first, then the active members of the linked shared place. */
    accounts: string[];
    latest: Map<string, LiteracyEntry>;
    /** People whose newest entry is for an older version of the guide they went through. */
    old: string[];
    /** The company names a shared place its owner is not in any more, so nothing of the place is read. */
    leftPlace: boolean;
    showNames: boolean;
}

async function companyPeople(deps: Deps, ownerName: string, organismId: string | null): Promise<CompanyPeople> {
    const { storage, config } = deps;
    const organism = organismId ? await storage.getOrganism(organismId) : null;
    const linked = organism && !organism.archived ? organism : null;
    const roster = linked ? (await storage.listMembers(linked.id)).filter(m => m.status === 'active').map(m => m.ghii) : [];
    // The link stays on the company when its owner leaves the place or is removed from it. From then on
    // the place's people, its AI rules and its name are no longer this owner's to read.
    const inPlace = !!linked && (roster.includes(ownerName) || isOrganismOwner(linked, ownerName));
    const live = inPlace ? linked : null;
    const members = live ? roster : [];
    const accounts = [...new Set([ownerName, ...members])].slice(0, COMPANY_PEOPLE);
    const team = live ? await readTeamRecord(storage, live.id) : null;
    const teamVersion = team ? await teamSkillVersion(deps, team.skill?.ref ?? null, ownerName) : null;
    const nodeVersion = await nodeGuideVersion(deps, ownerName);
    const teamEntries = live && team ? await readTeamLiteracy(storage, live.id) : [];
    const latest = new Map<string, LiteracyEntry>();
    const old: string[] = [];
    for (const account of accounts) {
        const own = await readOwnLiteracy(storage, `${account}@${config.nodeId}`);
        const entry = latestOf([...teamEntries.filter(e => e.account === account), ...own]);
        if (!entry) continue;
        latest.set(account, entry);
        const current = entry.skill === team?.skill?.ref ? teamVersion : nodeVersion;
        if (current && entry.skill_version && entry.skill_version !== current) old.push(account);
    }
    // The place's name in the owner's own language (a team's translated name).
    const locale = (await storage.getGHIIByOwner(ownerName))?.locale ?? null;
    return {
        organism: live, place: live ? (team ? teamDisplayName(team, locale, live.name) : live.name) : null,
        accounts, latest, old, leftPlace: !!linked && !inPlace,
        // Names show to the company's owner when the owner also leads the linked place, or is the only person.
        showNames: !live || isOrganismOwner(live, ownerName),
    };
}

function companyLiteracyRow(p: CompanyPeople, ownerName: string): AiActRow {
    const recorded = p.accounts.filter(a => p.latest.has(a));
    const missing = p.accounts.filter(a => !p.latest.has(a));
    const evidence: Record<string, unknown> = {
        people: p.accounts.length, recorded: recorded.length, missing: missing.length, old_version: p.old.length,
        you: p.latest.get(ownerName)?.at ?? null, place: p.place, names_shown: p.showNames,
        ...(p.showNames ? {
            missing_people: missing,
            old_version_people: p.old,
            recorded_people: recorded.map(a => ({ account: a, at: p.latest.get(a)!.at, guide: p.latest.get(a)!.skill, guide_version: p.latest.get(a)!.skill_version })),
        } : {}),
    };
    const status: AiActRowStatus = missing.length === 0 && p.old.length === 0 ? 'evidence' : recorded.length === 0 ? 'missing' : 'check';
    const names = p.showNames && missing.length ? ` (${missing.join(', ')})` : '';
    const gapParts = [
        missing.length ? `Without a recorded onboarding: ${missing.length}${names}.` : '',
        p.old.length ? `Went through an older version of the guide: ${p.old.length}.` : '',
    ].filter(Boolean);
    const solo = p.accounts.length === 1;
    return {
        code: 'ai-literacy', ref: OB['ai-literacy'], status, variant: solo ? (recorded.length ? 'soloDone' : 'soloNone') : 'company', evidence,
        text: solo
            ? (recorded.length ? 'You have recorded your AI onboarding.' : 'This company has one person, you, and no AI onboarding is recorded.')
            : `${recorded.length} of the ${p.accounts.length} people of this company have a recorded AI onboarding: who, which version of the guide and when.`,
        gap: solo && !recorded.length ? 'Your own onboarding is not recorded.' : gapParts.length ? gapParts.join(' ') : null,
        fix: gapParts.length || (solo && !recorded.length)
            ? { url: p.organism ? '/v1/profile?tab=organisms' : '/v1/profile?tab=mcp', note: 'Each person records their own onboarding with their own AI: "Go through the AI onboarding with me". Nobody records it for another person. The owner can send the people without one a reminder.' }
            : null,
    };
}

async function companyOversightRow(deps: Deps, p: CompanyPeople): Promise<AiActRow> {
    if (p.leftPlace) {
        return {
            code: 'human-oversight', ref: OB['human-oversight'], status: 'missing', variant: 'leftPlace', evidence: { place: null, left_place: true },
            text: 'This company is linked to a shared place you are not a member of.',
            gap: 'Nothing of that place is counted here, neither its people nor its AI rules.',
            fix: { url: '/v1/profile?tab=companies', note: 'Join the place again, or link the company to a place you are in, in "Who acts in its name".' },
        };
    }
    if (!p.organism) {
        return {
            code: 'human-oversight', ref: OB['human-oversight'], status: 'missing', variant: 'noPlace', evidence: { place: null },
            text: 'This company is not linked to a shared place.',
            gap: 'AI rules are set on a shared place, so none are in force for this company.',
            fix: { url: '/v1/profile?tab=companies', note: 'Link the company to a shared place in "Who acts in its name", then set the AI rules of that place.' },
        };
    }
    const o = await placeOversight(deps, p.organism);
    const approvals = (await deps.storage.listPendingApprovals(p.organism.id)).length;
    const evidence = { place: p.place, organism_id: p.organism.id, rules: o.rules, acts_that_wait: o.held, team_gate: o.team_gate, written_rules: o.written_rules, approvals_recorded: approvals };
    if (!o.rules) {
        return {
            code: 'human-oversight', ref: OB['human-oversight'], status: 'missing', variant: 'noRules', evidence,
            text: `"${p.place}" has no AI rules. Approvals on record: ${approvals}.`,
            gap: 'An agent sends, pays and deletes there without waiting for a person.',
            fix: { url: '/v1/profile?tab=organisms', note: 'The owners of the place set its AI rules on the Shared places page, or ask their AI to (aimeat_organism_update).' },
        };
    }
    return {
        code: 'human-oversight', ref: OB['human-oversight'], status: 'evidence', variant: 'rules', evidence,
        text: `In "${p.place}" an agent waits for a person before these acts: ${o.held.join(', ')}. Approvals on record: ${approvals}.`,
        gap: null, fix: null,
    };
}

/** One company, for its owner. `ownerGhii` is the identity the route resolved, never a request value. */
export async function buildCompanyAiActStatus(deps: Deps, ownerGhii: string, companyId: string): Promise<AiActStatus> {
    const { storage, config } = deps;
    const company = await requireOwnCompany(storage, ownerGhii, companyId);
    const ownerName = localAccountName(ownerGhii);
    const people = await companyPeople(deps, ownerName, company.organismId);
    const transparency = await buildAiTransparencyReport(storage, { sinceDays: DEFAULT_TREND_DAYS, ownerGhii, labelPolicy: config.aiLabelPublic, config });
    const rows = [
        companyLiteracyRow(people, ownerName),
        transparencyRow(config, transparency, '/v1/profile?tab=ai'),
        appRow(await appCounts(storage, config, ownerGhii), '/v1/profile?tab=apps', true),
        await companyOversightRow(deps, people),
    ];
    return shell('company', rows, { id: company.id, name: company.name, organism_id: company.organismId, place: people.place });
}

type Failure = { ok: false; status: number; code: string; message: string };

function refusal(err: unknown): Failure {
    if (err instanceof CompanyError) return { ok: false, status: err.statusCode, code: err.code, message: err.message };
    throw err;
}

/** The company's status for the caller: the company's owner and what acts for that owner. Another owner's company is NOT_FOUND. */
export async function companyAiActForCaller(deps: Deps, caller: CallerContext, companyId: string): Promise<Failure | { ok: true; status: AiActStatus }> {
    if (!caller.owner || caller.visitor || caller.anonymous) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'A company belongs to an account of this node' };
    try {
        return { ok: true, status: await buildCompanyAiActStatus(deps, caller.ownerGhii, companyId) };
    } catch (err) { return refusal(err); }
}

/** Days before the same person is reminded again about the same company's onboarding. */
export const REMIND_AGAIN_DAYS = 7;
const REMINDERS_KEY = 'compliance.onboardingReminders';

/** When each person was last reminded: company id, account name, time. */
type ReminderTimes = Record<string, Record<string, string>>;
const reminderTimesOf = (v: unknown): ReminderTimes =>
    (v && typeof v === 'object' && !Array.isArray(v) ? structuredClone(v) as ReminderTimes : {});

const remindedLately = (at: string, now: number): boolean => now - Date.parse(at) < REMIND_AGAIN_DAYS * 86_400_000;

/** Drops what no longer holds a reminder back, so the record keeps no name longer than it needs to. */
function withoutOldReminders(cur: ReminderTimes, now: number): ReminderTimes {
    const companies = Object.entries(cur).map(([id, people]) =>
        [id, Object.fromEntries(Object.entries(people).filter(([, at]) => remindedLately(at, now)))] as const);
    return Object.fromEntries(companies.filter(([, people]) => Object.keys(people).length > 0));
}

/** The account's erasure: the times the person was reminded go with it. */
export async function forgetOnboardingRemindersOf(storage: Storage, nodeId: string, account: string): Promise<number> {
    const holds = (all: ReminderTimes): number => Object.values(all).filter(people => Object.hasOwn(people, account)).length;
    const found = holds(reminderTimesOf((await storage.getMemory(systemGhiiFor(nodeId), REMINDERS_KEY))?.value));
    if (!found) return 0;
    await updateRecord(storage, systemGhiiFor(nodeId), REMINDERS_KEY, reminderTimesOf, (cur) => {
        for (const people of Object.values(cur)) delete people[account];
        return withoutOldReminders(cur, Date.now());
    }, { tag: 'compliance' });
    return found;
}

export interface ReminderResult {
    /** The account names that got a reminder now. */
    invited: string[];
    already_recorded: number;
    /** The account names reminded less than REMIND_AGAIN_DAYS days ago, who got none now. */
    recently_reminded: string[];
    /** The account names whose reminder could not be stored; the next try reaches them. */
    not_sent?: string[];
}

/**
 * Remind the people of a company who have no recorded onboarding: one notification each, saying what
 * to ask their own AI. Records nothing for them. Only a company owner who sees the names sends it, and
 * one person gets at most one reminder per company in REMIND_AGAIN_DAYS days.
 */
export async function inviteMissingToOnboarding(deps: Deps, caller: CallerContext, companyId: string): Promise<Failure | { ok: true; result: ReminderResult }> {
    const { storage, config } = deps;
    if (!caller.owner || caller.visitor || caller.anonymous) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'A company belongs to an account of this node' };
    let company;
    try { company = await requireOwnCompany(storage, caller.ownerGhii, companyId); } catch (err) { return refusal(err); }
    const people = await companyPeople(deps, caller.owner, company.organismId);
    if (!people.showNames) return { ok: false, status: 403, code: 'FORBIDDEN', message: 'Only an owner of the linked shared place sees who has no recorded onboarding and reminds them' };
    const missing = people.accounts.filter(a => !people.latest.has(a) && a !== caller.owner);
    // Each person's turn is taken before the send, so two presses at the same moment send one reminder.
    const now = Date.now();
    const at = new Date(now).toISOString();
    let turn: string[] = [];
    if (missing.length) {
        await updateRecord(storage, systemGhiiFor(config.nodeId), REMINDERS_KEY, reminderTimesOf, (cur) => {
            const kept = withoutOldReminders(cur, now);
            const people = Object.hasOwn(kept, company.id) ? kept[company.id]! : {};
            turn = missing.filter(a => !Object.hasOwn(people, a));
            if (!turn.length) return UNCHANGED;
            return { ...kept, [company.id]: { ...people, ...Object.fromEntries(turn.map(a => [a, at])) } };
        }, { tag: 'compliance' });
    }
    const notSent: string[] = [];
    for (const account of turn) {
        const sent = await notify(storage, `${account}@${config.nodeId}`, {
            type: 'ai_onboarding_reminder',
            title: `${company.name}: go through the AI onboarding`,
            body: `${caller.owner} asks you to go through the AI onboarding of ${company.name}. Say to your own AI: "Go through the AI onboarding with me". Your AI records it when you say you understood it. Nobody can record it for you.`,
            link: '/v1/profile?tab=mcp',
            i18n: { key: 'ai_onboarding_reminder', vars: { from: caller.owner, company: company.name } },
        });
        // A person who muted these keeps the turn: the sender is not told, and asking again changes nothing.
        if (!sent.stored && !sent.muted) notSent.push(account);
    }
    if (notSent.length) {
        await updateRecord(storage, systemGhiiFor(config.nodeId), REMINDERS_KEY, reminderTimesOf, (cur) => {
            for (const a of notSent) if (cur[company.id]?.[a] === at) delete cur[company.id]![a];
            return cur;
        }, { tag: 'compliance' });
    }
    return {
        ok: true,
        result: {
            invited: turn.filter(a => !notSent.includes(a)),
            already_recorded: people.accounts.length - missing.length - (people.latest.has(caller.owner) ? 0 : 1),
            recently_reminded: missing.filter(a => !turn.includes(a)),
            ...(notSent.length ? { not_sent: notSent } : {}),
        },
    };
}
