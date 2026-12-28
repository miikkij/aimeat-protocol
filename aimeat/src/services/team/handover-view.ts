/**
 * @file src/services/team/handover-view.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What a member of a team sees of the work that goes between it and other teams
 *   (handovers.ts): the terms the team takes work in on, what came in, what the team has sent and how it
 *   went there, and the terms of another team before sending.
 *
 *   THE LIST IS LIGHT: a title, a state and names. The text, the answers to the terms and every return are
 *   read one work at a time. Everything passes the caller's own reader; a work they may not read is listed
 *   without its title and without the reason it came back. A member who may not read the team's shared
 *   knowledge may read none of its work.
 *
 *   THE FIGURES are about the team's intake, never about a sender: how large a share of the work of 90 days
 *   was taken without a return, from three on, and the term that was missing most often.
 * @structure HandoverRow · HandoverView · readHandovers · readIntake · readHandover · waitingWork · handoverWaiting
 * @version-history
 *   v1.2.0 — 2026-12-28 — The words of a return follow the receiving team's permission to use AI, as the copied
 *     prompt has them. The sending team reads the title the work was taken with when its own item is gone.
 *     Returned work of somebody who left the team waits for its leads (`waits_for_you`).
 *   v1.1.1 — 2026-12-26 — The sending team never reads the receiving team's own item, also when its own
 *     item is gone.
 *   v1.1.0 — 2026-12-26 — waitingWork: the entries that wait, for the prompt too (prompt-work.ts). Work has a
 *     title only when it and its entry name each other, whichever team reads it (handovers.ts workOf, sentItem).
 *   v1.0.2 — 2026-12-25 — What waits names the team in the caller's language, as every other read does.
 *   v1.0.1 — 2026-12-24 — The work of a team is read by the caller's right to its shared knowledge, and an
 *     agent the organism does not admit gets nothing of the team.
 *   2026-12-24 — A matter held from an AI for its content risk marks is not in what that AI reads (matters-read.ts withoutHeld).
 *   v1.0.0 — 2026-12-24 — Initial (wish-ty-siirtyy-tiimilt-toiselle-ilman-aukkoja).
 */
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { chatLimit, chatRefusal, chatRule, permissionLine, type PermissionLine } from '../ai-permission/in-short.js';
import { teamLang } from '../../data/team-kit.js';
import { externalAiFor } from '../classification/external-ai.js';
import { memoryTarget } from '../classification/labels.js';
import { permissionGate } from '../classification/permission-gate.js';
import { readerFor, type ContentReader } from '../classification/reader.js';
import { isOrganismOwner } from '../place/owners.js';
import { readItem, receiversOf, senderIsThere, sentItem, takenItemId, takenTitle, teamHandoverPath, workOf } from './handovers.js';
import { identityOf, isOpenMatter, matterById, mayReadPlace } from './internal/matters-read.js';
import { teamOfCaller } from './proposals.js';
import { itemsPrefix } from '../team-record/forget-handovers.js';
import { ProposalRefusal } from '../team-record/proposal-refusal.js';
import { readTeamRecord, teamDisplayName, type HandoverCheck, type IncomingWork, type TeamRecord } from '../team-record/record.js';
import { listTeamsOf, MAX_TEAMS_LISTED } from './status.js';
import { activeLink, organismIdFrom } from './unit-links.js';
import { readOwnMatters } from './unit-view.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Value = Record<string, unknown>;

const DAY = 86_400_000;
const SHOWN = 60;
const SENDABLE = 30;
/** A finished work stays in the list this long. */
const DONE_SHOWN_MS = 14 * DAY;
const FIGURE_MS = 90 * DAY;
const MIN_FOR_FIGURE = 3;

const str = (v: unknown) => (typeof v === 'string' ? v : '');

export type HandoverState = 'sent' | 'taken' | 'returned' | 'done';
export interface HandoverRow {
  id: string; state: HandoverState;
  /** The other team: who sent it, or where it went. */
  organism_id: string; team: string;
  /** Null when the caller may not read the work, or it is gone. */
  title: string | null;
  by: string; at: string; changed_at: string;
  /** The words of the terms the sender answered with "missing". */
  missing: string[];
  /** How many times it has come back. */
  returned: number;
  /** Who has it, once taken. */
  who?: string;
  /** The latest return's reason, while it waits for the sender. */
  reason?: string;
  /** In place of the reasons, for an AI that the permission of the team that wrote them bars: where the person reads them. */
  reason_withheld?: string;
  answer?: string;
  /** Work this team sent that came back, when the caller is the one who corrects it (waitsFor). */
  waits_for_you?: true;
}
export interface Intake { takes: string; terms: { id: string; text: string }[]; receivers: string[] }
export interface HandoverView {
  organism_id: string; team: string; you_lead: boolean; intake: Intake | null;
  incoming: HandoverRow[]; outgoing: HandoverRow[];
  /** Teams the caller can choose from: their own, the unit and earlier receivers, when they take work in. */
  targets: { organism_id: string; name: string }[];
  /** The team's open matters, which can become work for another team, the newest first. */
  sendable: { id: string; title: string; text: string }[];
  /** Share (0-1) of the work of 90 days that was taken without a return. Null under three. */
  first_time: number | null;
  most_missing: { text: string; count: number } | null;
  /** What the permission to use AI on the team's material says of a prompt copied into an AI of one's own: why none may be, or which programs may have it. */
  prompt_rule: { refused: string | null; limit: string | null };
  url: string;
}

const intakeOf = (t: TeamRecord): Intake | null => (t.intake ? { takes: t.intake.takes, terms: t.intake.terms, receivers: t.intake.receivers } : null);
/** The words of the terms the sender answered with "missing". */
export const missingIn = (v: Value | undefined) => (Array.isArray(v?.checks) ? (v.checks as Value[]).filter(c => c.state === 'missing').map(c => str(c.term)).filter(Boolean) : []);
const shown = (now: number) => (r: HandoverRow) => r.state !== 'done' || now - Date.parse(r.changed_at) < DONE_SHOWN_MS;
const ORDER: Record<HandoverState, number> = { returned: 0, sent: 1, taken: 2, done: 3 };
const mayReadWork = (deps: Deps, caller: CallerContext, orgId: string, team: TeamRecord) => mayReadPlace(deps, identityOf(caller), orgId, team.workspaces.shared);
/** The live entries first, the newest change first. */
const listed = (entries: IncomingWork[]) => [...entries].sort((a, b) => Number(!!a.done_at) - Number(!!b.done_at) || b.changed_at.localeCompare(a.changed_at)).slice(0, SHOWN);

/**
 * The words of a return are the receiving team's own and are kept in its record, outside its items, so an AI
 * gets them only where that team's permission to use AI on its shared knowledge lets it: the question the
 * reader asks about an item there (classification/permission-gate.ts). A person reads them all.
 */
function reasonGate(deps: Deps, caller: CallerContext, reader: ContentReader): (receiver: string, there: TeamRecord, e: IncomingWork) => Promise<boolean> {
  const who = { kind: reader.kind, principal: caller.principal };
  const gate = permissionGate(deps, { ...who, account: caller.owner }, externalAiFor(deps, who));
  const asked = new Map<string, Promise<boolean>>();
  return (receiver, there, e) => {
    if (!e.returns.length) return Promise.resolve(false);
    if (!asked.has(receiver)) {
      const target = memoryTarget(caller.ownerGhii, `${itemsPrefix(receiver, there)}${takenItemId(e.id)}`);
      asked.set(receiver, gate.barred([target]).then(why => why[0] !== null));
    }
    return asked.get(receiver)!;
  };
}
const withheldLine = (config: AimeatConfig, orgId: string) =>
  `The permission to use AI on the receiving team's material does not let this AI read why the work came back. Your person reads it on the team's page: ${config.baseUrl.replace(/\/$/, '')}${teamHandoverPath(orgId)}`;

/** Whether returned work waits for this person: whoever sent it, or a lead when that person has left the team. */
const waitsFor = async (storage: Storage, organism: OrganismRecord, owner: string, e: IncomingWork): Promise<boolean> =>
  e.state === 'returned' && (e.by === owner || (isOrganismOwner(organism, owner) && !await senderIsThere(storage, e)));

/**
 * What the sending team reads of its own work. When its item is gone, the title is the one the work was
 * taken with, never the receiving team's own (`taken`); an item withheld from this reader gives none.
 */
async function sentWork(deps: Deps, reader: ContentReader, orgId: string, team: TeamRecord, e: IncomingWork, taken: Value | undefined): Promise<{ value?: Value; title: string; gone: boolean }> {
  const value = (await sentItem(deps, reader, orgId, team, e))?.value;
  if (value) return { value, title: str(value.title), gone: false };
  const gone = !!taken && !(await matterById(deps, reader, itemsPrefix(orgId, team), e.item)).stored;
  return { title: gone ? takenTitle(taken) : '', gone };
}

/** `titled`: the title this reader gets. `withheld`: set when the reasons are kept from them. */
function rowOf(e: IncomingWork, other: { id: string; name: string }, titled: string, item: Value | undefined, taken: Value | undefined, withheld: string | null): HandoverRow {
  const done = !!e.done_at || (e.state === 'taken' && taken?.status === 'done');
  const title = titled || null;
  return {
    id: e.id, state: done ? 'done' : e.state, organism_id: other.id, team: other.name, title,
    by: e.by, at: e.at, changed_at: e.changed_at, missing: missingIn(item), returned: e.returned ?? 0,
    ...(e.decided ? { who: str(taken?.owner) || e.decided.who } : {}),
    ...(title && e.state === 'returned' && e.returns.length ? (withheld ? { reason_withheld: withheld } : { reason: e.returns[e.returns.length - 1].reason }) : {}),
    ...(str(taken?.answer) ? { answer: str(taken?.answer) } : {}),
  };
}

function figures(entries: IncomingWork[], now: number): Pick<HandoverView, 'first_time' | 'most_missing'> {
  const recent = entries.filter(e => now - Date.parse(e.changed_at) < FIGURE_MS);
  const settled = recent.filter(e => e.decided || e.returned);
  const counts = new Map<string, { text: string; count: number }>();
  for (const e of settled) {
    // A term counts once per work, however many times it came back for it.
    const found = new Map([...e.returns.flatMap(r => r.checks), ...(e.decided?.checks ?? [])].filter(c => c.state === 'missing').map(c => [c.term, c.text]));
    for (const [term, text] of found) counts.set(term, { text, count: (counts.get(term)?.count ?? 0) + 1 });
  }
  const top = [...counts.values()].sort((a, b) => b.count - a.count)[0];
  return {
    first_time: settled.length < MIN_FOR_FIGURE ? null : Math.round((settled.filter(e => !e.returned).length / settled.length) * 100) / 100,
    most_missing: settled.length >= MIN_FOR_FIGURE && top ? top : null,
  };
}

/** Each work this team has sent, with the team it went to. */
async function sentBy(storage: Storage, orgId: string, team: TeamRecord): Promise<{ org: OrganismRecord; there: TeamRecord; entry: IncomingWork }[]> {
  const all = await Promise.all((team.sentTo ?? []).map(async target => {
    const there = await readTeamRecord(storage, target);
    const mine = there?.incoming?.filter(e => e.organism_id === orgId) ?? [];
    const org = mine.length ? await storage.getOrganism(target) : null;
    return org && there ? mine.map(entry => ({ org, there, entry })) : [];
  }));
  return all.flat();
}

async function targetsOf(deps: Deps, caller: CallerContext, orgId: string, team: TeamRecord, locale: string | null): Promise<HandoverView['targets']> {
  const { storage } = deps;
  const out = new Map<string, string>();
  const add = (id: string, t: TeamRecord | null, org: OrganismRecord | null) => { if (id !== orgId && t?.intake && org && !org.archived) out.set(id, teamDisplayName(t, locale, org.name)); };
  for (const mine of await listTeamsOf(storage, caller.owner, MAX_TEAMS_LISTED, caller.principal)) add(mine.organism.id, mine.team, mine.organism);
  const unit = team.partOf ? await activeLink(storage, orgId, team.partOf.organism_id) : null;
  if (unit) add(unit.unitOrg.id, unit.unit, unit.unitOrg);
  for (const id of (team.sentTo ?? []).slice(0, 20)) if (!out.has(id)) add(id, await readTeamRecord(storage, id), await storage.getOrganism(id));
  return [...out].map(([organism_id, name]) => ({ organism_id, name })).sort((a, b) => a.name.localeCompare(b.name));
}

export async function readHandovers(deps: Deps, caller: CallerContext, orgId: string, now = Date.now()): Promise<HandoverView> {
  const { storage, config } = deps;
  const { organism, team, name } = await teamOfCaller(deps, caller, orgId);
  const locale = (await storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  const reader = readerFor(deps, caller.auth);
  const may = await mayReadWork(deps, caller, orgId, team);
  const names = new Map<string, Promise<string>>();
  const nameOf = (id: string) => {
    if (!names.has(id)) names.set(id, (async () => { const [o, t] = await Promise.all([storage.getOrganism(id), readTeamRecord(storage, id)]); return o ? teamDisplayName(t, locale, o.name) : ''; })());
    return names.get(id)!;
  };
  const taken = (e: IncomingWork, there: TeamRecord, id: string) => (may && e.state === 'taken' ? readItem(deps, reader, id, there, takenItemId(e.id)) : null);
  const barred = reasonGate(deps, caller, reader);
  const hidden = async (receiver: string, there: TeamRecord, e: IncomingWork) => (e.state === 'returned' && await barred(receiver, there, e) ? withheldLine(config, orgId) : null);
  const incoming = Promise.all(listed(team.incoming ?? []).map(async e => {
    const [work, own, from, withheld] = await Promise.all([may ? workOf(deps, reader, orgId, e) : null, taken(e, team, orgId), nameOf(e.organism_id), hidden(orgId, team, e)]);
    return rowOf(e, { id: e.organism_id, name: from }, str(work?.item.value.title) || str(own?.value.title), work?.item.value, own?.value, withheld);
  }));
  const sent = await sentBy(storage, orgId, team);
  const keep = new Set(listed(sent.map(s => s.entry)));
  const outgoing = Promise.all(sent.filter(s => keep.has(s.entry)).map(async ({ org, there, entry }) => {
    const own = (await taken(entry, there, org.id))?.value;
    const [work, withheld, yours] = await Promise.all([may ? sentWork(deps, reader, orgId, team, entry, own) : null, hidden(org.id, there, entry), waitsFor(storage, organism, caller.owner, entry)]);
    return { ...rowOf(entry, { id: org.id, name: teamDisplayName(there, locale, org.name) }, work?.title ?? '', work?.value, own, withheld), ...(yours ? { waits_for_you: true as const } : {}) };
  }));
  const sorted = (rows: HandoverRow[]) => rows.filter(shown(now)).sort((a, b) => ORDER[a.state] - ORDER[b.state] || a.changed_at.localeCompare(b.changed_at));
  const rule = await chatRule(storage, config, orgId, Object.values(team.workspaces));
  const lang = teamLang(locale) ?? team.language;
  return {
    organism_id: orgId, team: name, you_lead: isOrganismOwner(organism, caller.owner), intake: intakeOf(team),
    prompt_rule: { refused: rule.refused ? chatRefusal(rule.refused, lang) : null, limit: chatLimit(rule.refused ? null : rule.programs, lang) },
    incoming: sorted(await incoming).sort((a, b) => Number(b.state === 'sent') - Number(a.state === 'sent')), outgoing: sorted(await outgoing),
    targets: await targetsOf(deps, caller, orgId, team, locale),
    sendable: (await readOwnMatters(deps, caller, reader, orgId, team, 'items')).filter(m => isOpenMatter(m.value) && !m.value.from)
      .slice(0, SENDABLE).map(m => ({ id: m.id, title: str(m.value.title), text: str(m.value.notes) })), ...figures(team.incoming ?? [], now),
    url: `${config.baseUrl.replace(/\/$/, '')}${teamHandoverPath(orgId)}`,
  };
}

/** What another team takes in and on which terms, for somebody about to send it work. */
export async function readIntake(deps: Deps, caller: CallerContext, orgId: string, to: unknown): Promise<{ organism_id: string; team: string } & Omit<Intake, 'receivers'>> {
  await teamOfCaller(deps, caller, orgId);
  const target = organismIdFrom(to);
  const org = target ? await deps.storage.getOrganism(target) : null;
  const team = org && !org.archived ? await readTeamRecord(deps.storage, target) : null;
  if (!org || !team?.intake) throw new ProposalRefusal(404, 'NO_INTAKE', 'No team with that id or address takes work in here. Its lead turns that on and writes the terms.');
  const locale = (await deps.storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  return { organism_id: target, team: teamDisplayName(team, locale, org.name), takes: team.intake.takes, terms: team.intake.terms };
}

export interface HandoverDetail extends HandoverRow {
  direction: 'in' | 'out';
  text: string; refs: string[];
  /** The sender's answers to the terms, with the terms' words as they were then. */
  checks: { term: string; state: string; basis: string }[];
  returns: { at: string; by: string; reason: string; checks: HandoverCheck[] }[];
  /** The receiving team's terms now: what a corrected sending answers. */
  terms: Intake['terms'];
  /**
   * For work that came in: the permission to use AI on the sending team's material, or null when none is
   * written down there. It does not travel with the work, so the receiver writes the same one down.
   */
  sender_ai_permission?: PermissionLine | null;
}

/** One work whole, for a member of the team that sent it or of the team that got it. */
export async function readHandover(deps: Deps, caller: CallerContext, orgId: string, id: string): Promise<HandoverDetail> {
  const { storage } = deps;
  const { team, organism } = await teamOfCaller(deps, caller, orgId);
  const reader: ContentReader = readerFor(deps, caller.auth);
  const locale = (await storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  const mine = team.incoming?.find(e => e.id === id);
  const sent = mine ? undefined : (await sentBy(storage, orgId, team)).find(s => s.entry.id === id);
  const entry = mine ?? sent?.entry;
  if (!entry) throw new ProposalRefusal(404, 'NOT_FOUND', 'No handed-over work with that id in this team.');
  const may = await mayReadWork(deps, caller, orgId, team);
  const receiver = mine ? { id: orgId, team } : { id: sent!.org.id, team: sent!.there };
  const taken = may && entry.state === 'taken' ? (await readItem(deps, reader, receiver.id, receiver.team, takenItemId(id)))?.value : undefined;
  const ofIncoming = async () => { const value = (await workOf(deps, reader, orgId, entry))?.item.value; return { value, title: str(value?.title) || str(taken?.title), gone: false }; };
  const work = may ? await (mine ? ofIncoming() : sentWork(deps, reader, orgId, team, entry, taken)) : null;
  const withheld = await reasonGate(deps, caller, reader)(receiver.id, receiver.team, entry) ? withheldLine(deps.config, orgId) : null;
  const other = mine ? await storage.getOrganism(entry.organism_id) : sent!.org;
  const otherTeam = mine ? await readTeamRecord(storage, entry.organism_id) : sent!.there;
  // The taken item is the receiving team's, which writes its own words into it: the sending team gets its state only.
  const v = work?.value ?? (mine ? taken : undefined);
  const returns = v || work?.gone ? entry.returns : [];
  return {
    ...rowOf(entry, { id: other?.id ?? entry.organism_id, name: teamDisplayName(otherTeam, locale, other?.name ?? '') }, work?.title ?? '', work?.value, taken, withheld),
    ...(withheld && returns.length ? { reason_withheld: withheld } : {}),
    ...(!mine && await waitsFor(storage, organism, caller.owner, entry) ? { waits_for_you: true as const } : {}),
    direction: mine ? 'in' : 'out', text: str(v?.notes),
    refs: Array.isArray(v?.refs) ? (v.refs as unknown[]).map(str).filter(Boolean) : [],
    checks: Array.isArray(v?.checks) ? (v.checks as Value[]).map(c => ({ term: str(c.term), state: str(c.state), basis: str(c.basis) })) : [],
    returns: withheld ? returns.map(r => ({ ...r, reason: '', checks: r.checks.map(c => ({ ...c, basis: '' })) })) : returns, terms: receiver.team.intake?.terms ?? [],
    ...(mine ? { sender_ai_permission: await permissionLine(storage, entry.organism_id) } : {}),
  };
}

export interface HandoverWaiting { organism_id: string; team: string; needs: 'take' | 'fix'; count: number; first: string; at: string }

/** `other`: the team at the other end, which sent the work (`take`) or returned it (`fix`). */
export interface WaitingWork {
  organism: OrganismRecord; team: TeamRecord; needs: HandoverWaiting['needs'];
  list: { entry: IncomingWork; other: OrganismRecord; otherTeam: TeamRecord }[];
}

/**
 * The work that waits for this person, by team and need, the oldest first and never an empty list: work that
 * came to a team they receive for, and work that came back and is theirs to correct (waitsFor). Entries only:
 * the reader of the words asks for each one.
 */
export async function waitingWork(deps: Deps, caller: CallerContext, only?: string): Promise<WaitingWork[]> {
  const { storage } = deps;
  const out: WaitingWork[] = [];
  const add = (organism: OrganismRecord, team: TeamRecord, needs: WaitingWork['needs'], list: WaitingWork['list']) => {
    if (list.length) out.push({ organism, team, needs, list: [...list].sort((a, b) => a.entry.changed_at.localeCompare(b.entry.changed_at)) });
  };
  for (const { organism, team } of await listTeamsOf(storage, caller.owner, MAX_TEAMS_LISTED, caller.principal)) {
    if (only && organism.id !== only) continue;
    const waits = (team.incoming ?? []).filter(e => e.state === 'sent');
    if (waits.length && (await receiversOf(storage, organism, team)).includes(caller.owner)) {
      const live = await Promise.all(waits.map(async entry => {
        const [other, otherTeam] = await Promise.all([storage.getOrganism(entry.organism_id), readTeamRecord(storage, entry.organism_id)]);
        return other && otherTeam ? [{ entry, other, otherTeam }] : [];
      }));
      add(organism, team, 'take', live.flat());
    }
    if (team.sentTo?.length) {
      const sent = await sentBy(storage, organism.id, team);
      const mine = await Promise.all(sent.map(s => waitsFor(storage, organism, caller.owner, s.entry)));
      add(organism, team, 'fix', sent.filter((_, i) => mine[i]).map(s => ({ entry: s.entry, other: s.org, otherTeam: s.there })));
    }
  }
  return out;
}

/** What waits for this person in short: one row per team and need, with the oldest one's title. */
export async function handoverWaiting(deps: Deps, caller: CallerContext, only?: string): Promise<HandoverWaiting[]> {
  const reader = readerFor(deps, caller.auth);
  const locale = (await deps.storage.getGHIIByOwner(caller.owner))?.locale ?? null;
  return Promise.all((await waitingWork(deps, caller, only)).map(async ({ organism, team, needs, list }) => {
    const { entry } = list[0];
    const own = async () => (needs === 'take' ? (await workOf(deps, reader, organism.id, entry))?.item : sentItem(deps, reader, organism.id, team, entry));
    const item = await mayReadWork(deps, caller, organism.id, team) ? await own() : null;
    return { organism_id: organism.id, team: teamDisplayName(team, locale, organism.name), needs, count: list.length, first: str(item?.value.title), at: entry.changed_at };
  }));
}
