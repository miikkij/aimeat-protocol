/**
 * @file src/services/team/unit-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a team and its unit see of each other (unit-links.ts).
 *
 *   UPWARDS a unit's lead sees, of each team that belongs to it, the blockers and risks the team's lead
 *   chose to show and, when they chose it, the latest decisions. Everything else of the team stays in it.
 *   DOWNWARDS every member of the team sees which unit it belongs to, who there took each blocker and what
 *   they answered, and the unit's decisions its lead marked for the teams, with this team's own answer.
 *
 *   The records are read by the node and pass the CALLER'S classification reader before anything is taken
 *   from them, so a matter above their clearance is not in the answer. The link stands in for membership
 *   for exactly the fields named here.
 *
 *   NO NAME-BY-NAME COMPARISON. The one figure is how many days it takes from a blocker being written to
 *   the unit taking it: the middle value over the unit's teams together, from three on.
 * @structure readMatters · readOwnMatters · readMatter · Blocker · UnitDecision · UnitView · readUnitView · takenRecordId ·
 *   answerRecordId · answerWords · decisionAnswer
 * @usage const view = await readUnitView(deps, caller, orgId);
 * @version-history
 *   v1.1.1 — 2026-12-26 — Only the lead's latest answer is read: a changed no no longer brought an older yes or
 *     a shared copy back, and a copy shared again no longer took the lead's yes away.
 *   v1.1.0 — 2026-12-26 — A team's answer to the unit's decision is what a lead of the team wrote; a member's
 *     hand-written no counted as the team's (security review portion 80, F-a1e852846d).
 *   v1.0.1 — 2026-12-24 — A member's own team is read by their right to its workspace, and a blocker whose
 *     record in the unit is withheld from the reader is shown as taken.
 *   2026-12-24 — A matter held from an AI for its content risk marks is not in what that AI reads (matters-read.ts withoutHeld).
 *   v1.0.0 — 2026-12-24 — Initial (wish-tieto-kulkee-projektista-tiimiin-ja-yksikk-n).
 */
import { createHash } from 'node:crypto';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import { localAccountOf } from '../../utils/gaii.js';
import type { CallerContext } from '../caller-context.js';
import { memoryTarget } from '../classification/labels.js';
import { readerFor, type ContentReader } from '../classification/reader.js';
import { recordWriter } from '../place/own-namespace.js';
import { isOrganismOwner } from '../place/owners.js';
import { identityOf, latestRecords, matterById, mayReadPlace, withoutHeld, type TeamMatter } from './internal/matters-read.js';
import { teamOfCaller } from './proposals.js';
import { readTeamRecord, teamDisplayName, type TeamRecord, type TeamShares } from '../team-record/record.js';
import { activeLink, teamUnitPath } from './unit-links.js';

type Deps = { storage: Storage; config: AimeatConfig };

const DAY = 86_400_000;
/** A finished blocker stays in sight this long, so that people see how it ended. */
const DONE_SHOWN_MS = 14 * DAY;
const DECISIONS_SHOWN = 10;
const UNMARKED_SHOWN = 30;
const TAKEN_WINDOW_MS = 90 * DAY;
/** The days figure needs this many taken blockers, so that it is about the unit. */
const MIN_TAKEN = 3;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

type Kind = 'items' | 'decisions';
const PLACE = { items: { ws: 'shared', ns: 'shared.items' }, decisions: { ws: 'decisions', ns: 'shared.decisions' } } as const;

const prefixOf = (orgId: string, team: TeamRecord, kind: Kind) => `organism.${orgId}.w.${team.workspaces[PLACE[kind].ws]}.${PLACE[kind].ns}.`;

/** What the reader gets of a team's items or decisions, and when each record that is there was first written, withheld ones included. */
async function mattersAndIds(deps: Deps, reader: ContentReader, orgId: string, team: TeamRecord, kind: Kind): Promise<{ matters: TeamMatter[]; stored: Map<string, string> }> {
  const prefix = prefixOf(orgId, team, kind);
  const { items } = await deps.storage.listAllMemory({ prefix, limit: 5000, excludeVersionRows: true });
  return {
    matters: await withoutHeld(deps, reader, latestRecords(await reader.show(items, r => memoryTarget(r.ownerGaii, r.key)), prefix)),
    stored: new Map(latestRecords(items, prefix).map(m => [m.id, m.created])),
  };
}

/** A team's items or decisions through the caller's classification reader. The caller of this function has settled the right to ask. */
export async function readMatters(deps: Deps, reader: ContentReader, orgId: string, team: TeamRecord, kind: Kind): Promise<TeamMatter[]> {
  return (await mattersAndIds(deps, reader, orgId, team, kind)).matters;
}

/** The same for the caller's OWN team: nothing for a member who may not read the workspace they are in. */
export async function readOwnMatters(deps: Deps, caller: CallerContext, reader: ContentReader, orgId: string, team: TeamRecord, kind: Kind): Promise<TeamMatter[]> {
  return await mayReadPlace(deps, identityOf(caller), orgId, team.workspaces[PLACE[kind].ws]) ? readMatters(deps, reader, orgId, team, kind) : [];
}

/** One item or decision by its id, as stored and as this reader gets it (matters-read.ts matterById). */
export const readMatter = (deps: Deps, reader: ContentReader, orgId: string, team: TeamRecord, kind: Kind, id: string) =>
  matterById(deps, reader, prefixOf(orgId, team, kind), id);

/** The unit's own record of a blocker it took: one id per team and matter, so it is taken once. */
export const takenRecordId = (teamId: string, itemId: string): string =>
  `from-${createHash('sha256').update(`${teamId}\n${itemId}`).digest('hex').slice(0, 20)}`;

export const answerRecordId = (unitId: string, decisionId: string, adopt: boolean): string =>
  `${adopt ? 'shared' : 'not-adopted'}-${unitId.slice(0, 8)}-${decisionId}`.slice(0, 120);

export type DecisionAnswer = { state: 'open' | 'adopted' | 'not_adopted'; reason: string };

/** A hash of what an answer says, as the team record keeps it (TeamRecord.unitAnswers). */
export const answerWords = (value: Record<string, unknown>): string =>
  createHash('sha256').update(JSON.stringify([str(value.status), str(value.why)])).digest('hex').slice(0, 32);

/** Whether the one who last wrote this record leads the team now. Every member writes in Decisions, and the text of a record says nothing about who wrote it. */
function writtenByLead(d: TeamMatter, organism: OrganismRecord): boolean {
  const writer = d.rec ? localAccountOf(recordWriter(d.rec)) : null;
  return !!writer && isOrganismOwner(organism, writer);
}

const OPEN: DecisionAnswer = { state: 'open', reason: '' };

/** What one record answers by its own words. */
function saidBy(d: TeamMatter | undefined): DecisionAnswer {
  if (!d || d.value.status === 'withdrawn') return OPEN;
  return d.value.status === 'not_adopted' ? { state: 'not_adopted', reason: str(d.value.why) } : { state: 'adopted', reason: '' };
}

/**
 * What a team answered to a decision of its unit. A lead answers for the team, and the lead's latest answer
 * is the only one that counts: nothing older is read, whatever became of its record.
 *
 *   The lead's yes  stands while its record says yes. A copy of the decision that a member shares takes the
 *                   same record, with the unit's words of that moment, and is a yes too.
 *   The lead's no   stands in the words the lead gave, because the unit reads them as the team's reason.
 *   Otherwise       (a member turned the yes, changed the no, or the record is gone) the lead is asked again.
 *   No answer       a copy shared to the team counts as adopted, whoever shared it; a no by a member does not.
 *
 * The team record names the answer (TeamRecord.unitAnswers). A record that a lead wrote by hand after it, or
 * before the team record kept answers, is an answer as well; a lead who withdrew the share gave none, and a
 * copy shared after that counts again.
 */
export function decisionAnswer(decisions: TeamMatter[], unitId: string, decisionId: string, organism: OrganismRecord, team: TeamRecord): DecisionAnswer {
  const about = decisions.filter(d => {
    const from = d.value.from as { organism_id?: unknown; decision_id?: unknown } | undefined;
    return (from?.organism_id === unitId && from.decision_id === decisionId) || d.id === answerRecordId(unitId, decisionId, true);
  }).sort((a, b) => b.created.localeCompare(a.created));
  const given = team.unitAnswers?.find(a => a.unit === unitId && a.decision === decisionId);
  const byHand = about.find(d => writtenByLead(d, organism) && (!given || (d.id !== given.record && d.created > given.at)));
  if (given && !byHand) {
    const record = decisions.find(d => d.id === given.record);
    if (!record) return OPEN;
    const now = saidBy(record);
    if (given.adopt && now.state === 'adopted') return now;
    return answerWords(record.value) === given.words || writtenByLead(record, organism) ? now : OPEN;
  }
  if (byHand && byHand.value.status !== 'withdrawn') return saidBy(byHand);
  return saidBy((byHand ? about.slice(0, about.indexOf(byHand)) : about).find(d => d.value.status !== 'not_adopted'));
}

export interface Blocker {
  id: string; kind: 'blocker' | 'risk'; title: string; notes: string; done: boolean; at: string;
  /** Who in the unit takes it forward, since when, and what they answered. Null while nobody has it; `who` is empty when somebody has it and you may not read their record. */
  taken: { who: string; at: string; answer: string } | null;
}
export interface UnitDecision { id: string; title: string; decision: string; why: string; date: string; /** When it was marked for the teams. */ at: string; state: DecisionAnswer['state']; reason: string }
export interface UnitTeam {
  organism_id: string; name: string; state: 'asked' | 'active'; by: string; at: string; shares: TeamShares;
  blockers: Blocker[]; decisions: { id: string; title: string; why: string; date: string }[];
}
export interface UnitView {
  organism_id: string; team: string; you_lead: boolean;
  /** The unit this team belongs to, or has asked to. `name` is null until the unit's lead accepts, unless you are in it. */
  unit: { organism_id: string; name: string | null; state: 'asked' | 'active' | 'declined'; reason: string; shares: TeamShares; blockers: Blocker[]; decisions: UnitDecision[] } | null;
  /** A unit lead's view: the teams in it and the ones that asked. */
  teams?: UnitTeam[];
  /** A unit lead's view: the decisions marked for the teams, and each team's answer. */
  for_teams?: { id: string; title: string; at: string; teams: { name: string; state: DecisionAnswer['state']; reason: string }[] }[];
  /** A unit lead's view: the unit's latest decisions that are not marked for the teams. */
  unmarked?: { id: string; title: string }[];
  /** A unit lead's view: days from a blocker being written to the unit taking it, the middle value of 90 days. Null under three. */
  days_to_taken?: number | null;
  url: string;
}

const finished = (m: TeamMatter) => m.value.status === 'done';

/** A team's blockers and risks, the open ones first, each with what the unit did with it. */
function blockersOf(teamId: string, items: TeamMatter[], unit: { matters: TeamMatter[]; stored: Map<string, string> }, now: number): Blocker[] {
  return items
    .filter(m => (m.value.kind === 'blocker' || m.value.kind === 'risk') && (!finished(m) || now - Date.parse(m.at) < DONE_SHOWN_MS))
    .map(m => {
      const record = takenRecordId(teamId, m.id);
      const mine = unit.matters.find(u => u.id === record);
      const withheld = mine ? undefined : unit.stored.get(record);
      return {
        id: m.id, kind: m.value.kind as Blocker['kind'], title: str(m.value.title), notes: str(m.value.notes), done: finished(m), at: m.created,
        taken: mine ? { who: str(mine.value.owner), at: mine.created, answer: str(mine.value.answer) } : withheld !== undefined ? { who: '', at: withheld, answer: '' } : null,
      };
    })
    .sort((a, b) => Number(a.done) - Number(b.done) || a.at.localeCompare(b.at));
}

const withdrawn = (d: TeamMatter) => ['withdrawn', 'not_adopted'].includes(str(d.value.status));
const words = (d: TeamMatter) => ({ id: d.id, title: str(d.value.title) || str(d.value.decision), decision: str(d.value.decision), why: str(d.value.why), date: str(d.value.date) || d.created.slice(0, 10) });

/** The middle value of the days it took the unit to take each blocker it took in the last 90 days. */
function daysToTaken(rows: { at: string; taken: string }[], now: number): number | null {
  const days = rows.filter(r => now - Date.parse(r.taken) < TAKEN_WINDOW_MS)
    .map(r => Math.max(0, Date.parse(r.taken) - Date.parse(r.at)) / DAY).sort((a, b) => a - b);
  if (days.length < MIN_TAKEN) return null;
  const mid = Math.floor(days.length / 2);
  return Math.round((days.length % 2 ? days[mid] : (days[mid - 1] + days[mid]) / 2) * 10) / 10;
}

async function unitOfTeam(deps: Deps, caller: CallerContext, reader: ContentReader, orgId: string, team: TeamRecord, locale: string | null, now: number): Promise<UnitView['unit']> {
  const { storage } = deps;
  const link = team.partOf;
  if (!link) return null;
  const shares = { blockers: link.blockers, decisions: link.decisions };
  const held = await activeLink(storage, orgId, link.organism_id);
  if (!held) {
    const [org, unit, membership] = await Promise.all([
      storage.getOrganism(link.organism_id), readTeamRecord(storage, link.organism_id), storage.getMembership(link.organism_id, caller.owner),
    ]);
    const part = unit?.parts?.find(p => p.organism_id === orgId);
    // The unit was deleted or closed, or it does not name this team: the team belongs to none.
    if (!org || org.archived || !part || part.state === 'active') return null;
    const name = membership?.status === 'active' ? teamDisplayName(unit, locale, org.name) : null;
    return { organism_id: link.organism_id, name, state: part.state, reason: part.reason ?? '', shares, blockers: [], decisions: [] };
  }
  // The unit's decisions are for the team's own Decisions: a member who may not read those gets none of them.
  const marked = await mayReadPlace(deps, identityOf(caller), orgId, team.workspaces.decisions) ? held.unit.forTeams ?? [] : [];
  const [items, unitItems, decisions, unitDecisions] = await Promise.all([
    link.blockers ? readOwnMatters(deps, caller, reader, orgId, team, 'items') : [],
    link.blockers ? mattersAndIds(deps, reader, link.organism_id, held.unit, 'items') : { matters: [], stored: new Map<string, string>() },
    marked.length ? readMatters(deps, reader, orgId, team, 'decisions') : [],
    marked.length ? readMatters(deps, reader, link.organism_id, held.unit, 'decisions') : [],
  ]);
  return {
    organism_id: link.organism_id, name: teamDisplayName(held.unit, locale, held.unitOrg.name), state: 'active', reason: '', shares,
    blockers: blockersOf(orgId, items, unitItems, now),
    decisions: marked.flatMap(m => {
      const d = unitDecisions.find(x => x.id === m.id);
      return d ? [{ ...words(d), at: m.at, ...decisionAnswer(decisions, link.organism_id, m.id, held.teamOrg, team) }] : [];
    }).sort((a, b) => b.date.localeCompare(a.date)),
  };
}

/** What the caller sees of the unit their team belongs to and, when they lead it, of the teams in it. */
export async function readUnitView(deps: Deps, caller: CallerContext, orgId: string, now = Date.now()): Promise<UnitView> {
  const { storage, config } = deps;
  const { organism, team, name } = await teamOfCaller(deps, caller, orgId);
  const locale = (await storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  const reader = readerFor(deps, caller.auth);
  const lead = isOrganismOwner(organism, caller.owner);
  const view: UnitView = {
    organism_id: orgId, team: name, you_lead: lead,
    unit: await unitOfTeam(deps, caller, reader, orgId, team, locale, now),
    url: `${config.baseUrl.replace(/\/$/, '')}${teamUnitPath(orgId)}`,
  };
  if (!lead) return view;
  const marked = team.forTeams ?? [];
  const parts = (team.parts ?? []).filter(p => p.state !== 'declined');
  // The lead manages the organism, so its workspaces are open to them; an agent it does not admit was refused above.
  const ownItems = parts.length ? await mattersAndIds(deps, reader, orgId, team, 'items') : { matters: [], stored: new Map<string, string>() };
  const ownDecisions = parts.length || marked.length ? await readMatters(deps, reader, orgId, team, 'decisions') : [];
  const teams: UnitTeam[] = [];
  const answers = new Map<string, { name: string; state: DecisionAnswer['state']; reason: string }[]>(marked.map(m => [m.id, []]));
  const took: { at: string; taken: string }[] = [];
  for (const part of parts) {
    const [org, child] = await Promise.all([storage.getOrganism(part.organism_id), readTeamRecord(storage, part.organism_id)]);
    // The team has left, or points at another unit: the entry stands for nothing.
    if (!org || org.archived || child?.partOf?.organism_id !== orgId) continue;
    const active = part.state === 'active';
    const shares = { blockers: child.partOf.blockers, decisions: child.partOf.decisions };
    const [items, decisions] = await Promise.all([
      active && shares.blockers ? readMatters(deps, reader, part.organism_id, child, 'items') : [],
      active && (shares.decisions || marked.length) ? readMatters(deps, reader, part.organism_id, child, 'decisions') : [],
    ]);
    const childName = teamDisplayName(child, locale, org.name);
    const blockers = blockersOf(part.organism_id, items, ownItems, now);
    took.push(...blockers.flatMap(b => (b.taken ? [{ at: b.at, taken: b.taken.at }] : [])));
    teams.push({
      organism_id: part.organism_id, name: childName, state: active ? 'active' : 'asked', by: part.by, at: part.at, shares, blockers,
      decisions: shares.decisions ? decisions.filter(d => !withdrawn(d)).sort((a, b) => b.created.localeCompare(a.created)).slice(0, DECISIONS_SHOWN)
        .map(words).map(({ id, title, why, date }) => ({ id, title, why, date })) : [],
    });
    if (active) for (const m of marked) answers.get(m.id)!.push({ name: childName, ...decisionAnswer(decisions, orgId, m.id, org, child) });
  }
  view.teams = teams.sort((a, b) => a.name.localeCompare(b.name));
  view.for_teams = marked.flatMap(m => {
    const d = ownDecisions.find(x => x.id === m.id);
    return d ? [{ id: m.id, title: words(d).title, at: m.at, teams: answers.get(m.id)!.sort((a, b) => a.name.localeCompare(b.name)) }] : [];
  });
  view.unmarked = teams.some(t => t.state === 'active') ? ownDecisions.filter(d => !withdrawn(d) && !marked.some(m => m.id === d.id))
    .sort((a, b) => b.created.localeCompare(a.created)).slice(0, UNMARKED_SHOWN).map(words).map(({ id, title }) => ({ id, title })) : [];
  view.days_to_taken = daysToTaken(took, now);
  return view;
}
