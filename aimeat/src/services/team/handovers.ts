/**
 * @file src/services/team/handovers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work goes from one team to another without a gap. The receiving team writes its TERMS: what
 *   it needs before it can take a piece of work. The sender answers every term (met, missing, not needed,
 *   and what the answer rests on) before the work goes. Somebody in the receiving team takes it and is its
 *   owner from then on, or returns it with the reason; the sender corrects it and sends it again.
 *
 *   WHERE IT IS. The work is an item of the SENDING team's shared knowledge until it is taken, so it stays
 *   under that workspace's rules, and the receiving team reads it through its own reader. The receiving
 *   team's record holds the entry: who sent it, its state and each return. The two name each other, and a
 *   work counts only while both do. Taking it writes the item into the RECEIVING team's shared knowledge.
 *
 *   TWO AT ONCE. The state changes in one conditional write of the receiving team's record, so a work is
 *   taken once, and it is not taken and withdrawn at the same time. A step that then fails is undone.
 *   The sending team's record holds an item while somebody sends it or takes it back, so two members do
 *   not send one matter to two teams.
 *
 *   No right is made here: each side writes only into its own workspaces, and a member of one team reads
 *   nothing of the other but the work that is on its way.
 * @structure MAX_OPEN_INCOMING · setIntake · sendWork · withdrawWork · takeWork · returnWork · finishWork ·
 *   readItem · workOf · sentItem · receiversOf · forgetHandovers · teamHandoverPath
 * @version-history
 *   2026-12-26 — A notice names whose words it repeats (notify.ts wordsBy; security review portion 80).
 *   v1.0.4 — 2026-12-26 — A sending is compared with the work the receivers were last told about, so a matter
 *     edited in the team and work the hourly limit gave no notice of give one at the next sending.
 *   v1.0.3 — 2026-12-26 — Work sent again without a change gives no second notice, and one sender causes at
 *     most WORK_NOTICE_LIMIT notices in one team in an hour. The work itself goes every time.
 *   v1.0.2 — 2026-12-26 — sentItem: the sending team reads its own work under the same mutual check as workOf.
 *   v1.0.1 — 2026-12-24 — One item moves one way at a time; whoever moves work may read the team's shared
 *     knowledge; a work the caller may not read is not taken back.
 *   2026-12-24 — A matter held from an AI for its content risk marks is not in what that AI reads (matters-read.ts withoutHeld).
 *   v1.0.0 — 2026-12-24 — Initial (wish-ty-siirtyy-tiimilt-toiselle-ilman-aukkoja).
 */
import { createHash, randomBytes } from 'node:crypto';
import type { Storage, OrganismRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { HandoverCheckState } from '../../models/team-handover-schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { accountLimiter } from '../account/limits.js';
import type { CallerContext } from '../caller-context.js';
import { readerFor, type ContentReader } from '../classification/reader.js';
import { emitChange } from '../event-bus.js';
import { notify } from '../notify.js';
import { isOrganismOwner, organismOwners } from '../place/owners.js';
import { workspaceCallerOf } from '../workspace/ops-caller.js';
import { writeWorkspaceDraftsOp } from '../workspace/tool-ops.js';
import { keepLabel } from './internal/copy-label.js';
import { identityOf, matterById, mayReadPlace, type TeamMatter } from './internal/matters-read.js';
import { ProposalRefusal, teamOfCaller } from './proposals.js';
import { readTeamRecord, teamDisplayName, updateTeamRecord, type HandoverCheck, type IncomingWork, type TeamRecord } from './record.js';
import { organismIdFrom, requireLead } from './unit-links.js';

type Deps = { storage: Storage; config: AimeatConfig };
type Value = Record<string, unknown>;

export const MAX_TERMS = 20;
/** Work that waits in one team at once. Past this nobody goes through it. */
export const MAX_OPEN_INCOMING = 40;
/** Of those, from one sending team. */
const MAX_OPEN_FROM_ONE = 10;
/** Notices of sent work that one sender causes in one team. Past this the work still goes; the team's list shows it. */
export const WORK_NOTICE_LIMIT = { windowMs: 3_600_000, max: 30 };
const workNotice = accountLimiter('limit:team-work-notice', WORK_NOTICE_LIMIT, () => '', key => key);
const MAX_TARGETS = 200;
const MAX_REFS = 10;
const DAY = 86_400_000;
/** A finished work leaves the record this long after its end, and one nobody has touched after two years. */
const KEPT_MS = 180 * DAY;
const UNTOUCHED_MS = 730 * DAY;

const str = (v: unknown) => (typeof v === 'string' ? v : '');
const text = (v: unknown, max: number) => str(v).trim().slice(0, max);
const oneLine = (v: unknown, max: number) => str(v).replace(/\s+/g, ' ').trim().slice(0, max);
const bad = (message: string) => new ProposalRefusal(400, 'INVALID_INPUT', message);
const noWork = () => new ProposalRefusal(404, 'NOT_FOUND', 'No handed-over work with that id in this team.');
const conflict = () => new ProposalRefusal(409, 'VERSION_CONFLICT', 'The team changed at the same moment. Try again.');

/** The page of a team, at its handed-over work. */
export const teamHandoverPath = (orgId: string) => `/v1/profile?tab=organisms&org=${encodeURIComponent(orgId)}#team-handovers`;

const itemsPrefix = (orgId: string, team: TeamRecord) => `organism.${orgId}.w.${team.workspaces.shared}.shared.items.`;

/** One item of a team through a reader, or null when it is gone or withheld. The caller has settled the right to ask. */
export async function readItem(deps: Deps, reader: ContentReader, orgId: string, team: TeamRecord, id: string): Promise<TeamMatter | null> {
  return (await matterById(deps, reader, itemsPrefix(orgId, team), id)).shown;
}

/**
 * Work goes between the shared knowledge of two teams, so a person or an AI moves it only when they may read
 * that workspace of their own team. A membership with no role there is not enough.
 */
async function requireShared(deps: Deps, caller: CallerContext, orgId: string, team: TeamRecord): Promise<void> {
  if (!await mayReadPlace(deps, identityOf(caller), orgId, team.workspaces.shared)) {
    throw new ProposalRefusal(403, 'FORBIDDEN', 'The work of this team is in a workspace you may not read. A lead of the team gives you access to it.');
  }
}

/** A sending or a taking back that never ended holds its item this long. */
const MOVING_MS = 2 * 60_000;

/** Run a step that moves one item of the team, alone: another one that moves the same item at that moment is refused. */
async function moving<T>(deps: Deps, orgId: string, item: string, step: () => Promise<T>): Promise<T> {
  const token = randomBytes(6).toString('hex');
  const live = (t: TeamRecord) => (t.moving ?? []).filter(m => Date.now() - Date.parse(m.at) < MOVING_MS);
  const held = await updateTeamRecord(deps.storage, deps.config, orgId, t => {
    const others = live(t);
    if (others.some(m => m.item === item)) throw new ProposalRefusal(409, 'VERSION_CONFLICT', 'Somebody is sending this matter or taking it back at this moment. Read it again.');
    t.moving = [...others, { item, token, at: new Date().toISOString() }];
  });
  if (!held) throw conflict();
  try { return await step(); } finally {
    try {
      await updateTeamRecord(deps.storage, deps.config, orgId, t => {
        const rest = live(t).filter(m => m.token !== token);
        if (rest.length) t.moving = rest; else delete t.moving;
      });
    } catch (err) {
      // The step has its own answer. The hold ends by itself after MOVING_MS.
      logger.warn('team: the hold of a moving item was not removed', { orgId, error: String(err) });
    }
  }
}

/** The record a receiving team makes of a work it took. */
export const takenItemId = (handover: string) => `work-in-${handover}`;

async function writeItem(deps: Deps, caller: CallerContext, orgId: string, team: TeamRecord, value: Value): Promise<void> {
  const opsCaller = workspaceCallerOf({ principal: caller.principal, ownerName: caller.owner, roles: [...caller.roles], scopes: caller.scopes }, deps.config);
  const got = await writeWorkspaceDraftsOp(deps, opsCaller, {
    organismId: orgId, ws: team.workspaces.shared, items: [{ space: 'item', id: str(value.id), value }], pipeline: 'team.handover',
  });
  if (!got.ok) throw new ProposalRefusal(got.status ?? 400, got.code ?? 'REFUSED', got.message ?? 'The team refused the write.');
}

/** The people who hear of incoming work: the ones the lead named who are still in the team, else the leads. */
export async function receiversOf(storage: Storage, organism: OrganismRecord, team: TeamRecord): Promise<string[]> {
  const named: string[] = [];
  for (const who of team.intake?.receivers ?? []) if ((await storage.getMembership(organism.id, who))?.status === 'active') named.push(who);
  return named.length ? named : organismOwners(organism);
}

/** The people of `to`, members of `home`, who may read the work it is about; the others hear that there is work, without its title. */
async function tellReaders(deps: Deps, caller: CallerContext, to: string[], home: { orgId: string; team: TeamRecord }, place: { orgId: string; team: TeamRecord; item: string }, title: string, send: (to: string[], title: string) => Promise<void>): Promise<void> {
  const may: string[] = [], not: string[] = [];
  for (const account of to) {
    if (account === caller.owner) continue;
    const ghii = `${account}@${deps.config.nodeId}`;
    const reader = readerFor(deps, { sub: account, owner: account, roles: ['owner'] });
    const reads = await mayReadPlace(deps, { sub: ghii, ownerName: account, accessorGaii: ghii }, home.orgId, home.team.workspaces.shared)
      && await readItem(deps, reader, place.orgId, place.team, place.item);
    (reads ? may : not).push(account);
  }
  await send(may, title);
  await send(not, '…');
}

async function tell(deps: Deps, caller: CallerContext, to: string[], orgId: string, key: string, vars: Record<string, string>, orgVars: Record<string, string>, title: string, body: string): Promise<void> {
  for (const account of new Set(to)) {
    if (account === caller.owner) continue;
    await notify(deps.storage, `${account}@${deps.config.nodeId}`, { type: key, title, body, link: teamHandoverPath(orgId), i18n: { key, vars, orgVars }, existingAccountOnly: true, wordsBy: caller.ownerGhii });
  }
}

const old = (e: IncomingWork) => Date.now() - Date.parse(e.changed_at) > (e.done_at ? KEPT_MS : UNTOUCHED_MS);

/** Change the live entry in one conditional write of the receiving team's record. What `change` throws writes nothing. */
async function changeEntry(deps: Deps, orgId: string, id: string, change: (e: IncomingWork, at: string) => void): Promise<{ team: TeamRecord; entry: IncomingWork }> {
  const next = await updateTeamRecord(deps.storage, deps.config, orgId, t => {
    const e = t.incoming?.find(x => x.id === id);
    if (!e) throw noWork();
    const at = new Date().toISOString();
    change(e, at);
    e.changed_at = at;
    t.incoming = t.incoming!.filter(x => x.id === id || !old(x));
  });
  if (!next) throw conflict();
  emitChange('organisms');
  return { team: next, entry: next.incoming!.find(x => x.id === id)! };
}

export interface IntakeInput { on: boolean; takes?: unknown; terms?: unknown; receivers?: unknown }

/** The receiving team's lead writes what the team takes in and on which terms, or stops taking work in. */
export async function setIntake(deps: Deps, caller: CallerContext, orgId: string, input: IntakeInput): Promise<{ team: string; intake: TeamRecord['intake'] | null }> {
  const { name } = await requireLead(deps, caller, orgId);
  const receivers: string[] = [];
  for (const raw of Array.isArray(input.receivers) ? input.receivers.slice(0, 20) : []) {
    const who = localAccountOf(oneLine(raw, INPUT_LIMITS.id)) ?? oneLine(raw, INPUT_LIMITS.id);
    if ((await deps.storage.getMembership(orgId, who))?.status !== 'active') throw new ProposalRefusal(400, 'NOT_A_MEMBER', `${who} is not a member of the team.`);
    if (!receivers.includes(who)) receivers.push(who);
  }
  const terms = (Array.isArray(input.terms) ? input.terms : []).map(t => oneLine(t, 300)).filter(Boolean);
  if (terms.length > MAX_TERMS) throw bad(`At most ${MAX_TERMS} terms.`);
  const next = await updateTeamRecord(deps.storage, deps.config, orgId, t => {
    if (!input.on) { delete t.intake; return; }
    const before = t.intake;
    const kept = Array.isArray(input.terms) ? terms : (before?.terms ?? []).map(x => x.text);
    if (!kept.length) throw bad('Write at least one term: what the team needs before it can take a piece of work.');
    // A term whose words stay keeps its id, so the counts and the answers on their way still mean it.
    const ids = new Map((before?.terms ?? []).map(x => [x.text, x.id]));
    t.intake = {
      takes: input.takes === undefined ? before?.takes ?? '' : text(input.takes, 500),
      terms: [...new Set(kept)].map(words => ({ id: ids.get(words) ?? `t${randomBytes(4).toString('hex')}`, text: words })),
      receivers: Array.isArray(input.receivers) ? receivers : before?.receivers ?? [],
      by: caller.owner, at: new Date().toISOString(),
    };
  });
  if (!next) throw conflict();
  emitChange('organisms');
  return { team: name, intake: next.intake ?? null };
}

const STATES: readonly string[] = ['met', 'missing', 'not_needed'];

/** The answers to a team's terms, each with what it rests on. `all`: every term must be answered. */
function checksOf(raw: unknown, terms: { id: string; text: string }[], all: boolean): HandoverCheck[] {
  const given = new Map<string, HandoverCheck>();
  for (const c of Array.isArray(raw) ? raw as Value[] : []) {
    const term = terms.find(t => t.id === c?.term);
    if (!term || !STATES.includes(str(c.state))) continue;
    given.set(term.id, { term: term.id, text: term.text, state: c.state as HandoverCheckState, basis: text(c.basis, 500) });
  }
  if (all) {
    const open = terms.filter(t => !given.get(t.id)?.basis);
    if (open.length) {
      throw new ProposalRefusal(400, 'TERMS_OPEN', `Answer every term with a state (met, missing or not_needed) and what the answer rests on. Without an answer: ${open.map(t => `${t.id} "${t.text}"`).join('; ')}`);
    }
  }
  return terms.flatMap(t => given.get(t.id) ?? []);
}

export interface SendInput { to?: unknown; id?: unknown; item?: unknown; title?: unknown; text?: unknown; refs?: unknown; checks?: unknown }

/** The team this team's work with that id went to, with the entry there. */
async function outgoing(storage: Storage, team: TeamRecord, orgId: string, id: string): Promise<{ orgId: string; organism: OrganismRecord; team: TeamRecord; entry: IncomingWork }> {
  for (const target of team.sentTo ?? []) {
    const there = await readTeamRecord(storage, target);
    const entry = there?.incoming?.find(e => e.id === id && e.organism_id === orgId);
    const organism = entry ? await storage.getOrganism(target) : null;
    if (there && entry && organism) return { orgId: target, organism, team: there, entry };
  }
  throw noWork();
}

/** Write the sender's item, then run the step that needs it; when the step fails, the item is put back as it was. */
async function withItem<T>(deps: Deps, caller: CallerContext, orgId: string, team: TeamRecord, next: Value, before: Value, step: () => Promise<T>): Promise<T> {
  await writeItem(deps, caller, orgId, team, next);
  try { return await step(); } catch (err) {
    await writeItem(deps, caller, orgId, team, before);
    throw err;
  }
}

/** The item as an open matter of its own team again. */
const backHome = (v: Value): Value => { const { to: _to, checks: _checks, ...rest } = v; void _to; void _checks; return { ...rest, status: 'open' }; };

/** Send a piece of work to another team, or a returned one again. */
export async function sendWork(deps: Deps, caller: CallerContext, orgId: string, input: SendInput): Promise<{ id: string; to: string; title: string; rev: number; missing: string[] }> {
  const { storage } = deps;
  const { team, name, organism } = await teamOfCaller(deps, caller, orgId);
  await requireShared(deps, caller, orgId, team);
  const again = oneLine(input.id, INPUT_LIMITS.id);
  const earlier = again ? await outgoing(storage, team, orgId, again) : null;
  if (earlier?.entry.state === 'taken') throw new ProposalRefusal(409, 'TAKEN', `${earlier.entry.decided?.who ?? 'Somebody'} has taken this work already.`);
  const target = earlier?.orgId ?? organismIdFrom(input.to);
  if (!target) throw bad('`to` names the receiving team: its organism_id or the address of its page.');
  if (target === orgId) throw bad('The work is in this team already.');
  const there = await storage.getOrganism(target);
  const receiver = there && !there.archived ? await readTeamRecord(storage, target) : null;
  if (!there || !receiver?.intake) throw new ProposalRefusal(404, 'NO_INTAKE', 'No team with that id or address takes work in here. Its lead turns that on and writes the terms.');
  const checks = checksOf(input.checks, receiver.intake.terms, true);
  const itemId = earlier?.entry.item ?? oneLine(input.item, INPUT_LIMITS.id);
  const send = () => sendItem(deps, caller, { orgId, team, name: organism.name || name }, { orgId: target, organism: there, team: receiver }, { itemId, earlier: earlier?.entry, checks, input });
  return itemId ? moving(deps, orgId, itemId, send) : send();
}

/** The sending itself, once the terms are answered. An item the team has already is read and written while nobody else moves it. */
async function sendItem(
  deps: Deps, caller: CallerContext, from: { orgId: string; team: TeamRecord; name: string }, to: { orgId: string; organism: OrganismRecord; team: TeamRecord },
  work: { itemId: string; earlier?: IncomingWork; checks: HandoverCheck[]; input: SendInput },
): Promise<{ id: string; to: string; title: string; rev: number; missing: string[] }> {
  const { storage, config } = deps;
  const { orgId, team } = from;
  const { orgId: target, organism: there, team: receiver } = to;
  const { itemId, earlier, checks, input } = work;
  const live = itemId ? await readItem(deps, readerFor(deps, caller.auth), orgId, team, itemId) : null;
  if (itemId && !live) throw new ProposalRefusal(404, 'NOT_FOUND', 'The team has no open matter with that id.');
  if (live && !earlier) {
    if (live.value.status === 'done') throw new ProposalRefusal(409, 'ALREADY_DONE', 'That matter is marked done.');
    if (live.value.to) throw new ProposalRefusal(409, 'ALREADY_SENT', 'That matter is on its way to a team already. Send it again with its id.');
  }
  const title = oneLine(input.title, 200) || str(live?.value.title);
  const words = text(input.text, 8000) || str(live?.value.notes);
  if (!title || !words) throw bad('The work needs a title and a text that a person in the other team understands without asking.');
  const refs = Array.isArray(input.refs) ? input.refs.map(r => oneLine(r, 500)).filter(Boolean).slice(0, MAX_REFS) : (live?.value.refs as string[] | undefined) ?? [];
  const id = earlier?.id ?? `ho${randomBytes(9).toString('hex')}`;
  const own = live?.id ?? `sent-${id}`;
  const base: Value = { ...(live?.value ?? {}), id: own, title, notes: words, status: 'open', owner: str(live?.value.owner) || caller.owner };
  const next: Value = { ...base, refs, checks: checks.map(c => ({ term: c.text, state: c.state, basis: c.basis })), to: { organism_id: target, team: teamDisplayName(receiver, team.language, there.name), handover: id } };

  let rev = 1, tellThem = true;
  const sent = createHash('sha256').update(JSON.stringify([title, words, refs, next.checks])).digest('hex');
  await withItem(deps, caller, orgId, team, next, live ? live.value : backHome(base), async () => {
    // The sender's own record names the receiver first: a deleted team is cleared from it there.
    const noted = await updateTeamRecord(storage, config, orgId, t => { t.sentTo = [target, ...(t.sentTo ?? []).filter(x => x !== target)].slice(0, MAX_TARGETS); });
    if (!noted) throw conflict();
    const done = await updateTeamRecord(storage, config, target, t => {
      if (!t.intake) throw new ProposalRefusal(409, 'NO_INTAKE', 'The team stopped taking work in.');
      const list = (t.incoming ?? []).filter(e => !old(e));
      const at = new Date().toISOString();
      const e = list.find(x => x.id === id);
      if (e?.state === 'taken') throw new ProposalRefusal(409, 'TAKEN', `${e.decided?.who ?? 'Somebody'} took this work at the same moment.`);
      if (earlier && !e) throw noWork();
      const open = list.filter(x => x.state === 'sent' && x.id !== id);
      if (open.length >= MAX_OPEN_INCOMING || open.filter(x => x.organism_id === orgId).length >= MAX_OPEN_FROM_ONE) {
        throw new ProposalRefusal(409, 'INTAKE_FULL', 'Too much work waits for that team. Agree with its lead what goes first.');
      }
      rev = (e?.rev ?? 0) + 1;
      // Told of already: the same work, sent and not returned since. Anything else is news, until they are told.
      tellThem = e?.state !== 'sent' || e.told !== sent;
      if (e && tellThem) delete e.told;
      if (e) Object.assign(e, { state: 'sent', rev, by: caller.owner, changed_at: at });
      else list.push({ id, organism_id: orgId, item: own, rev, state: 'sent', by: caller.owner, at, changed_at: at, returns: [] });
      t.incoming = list;
    });
    if (!done) throw conflict();
  });
  emitChange('organisms');
  if (tellThem && (await workNotice(`${caller.owner}>${target}`)).ok) {
    await tellReaders(deps, caller, await receiversOf(storage, there, receiver), { orgId: target, team: receiver }, { orgId, team, item: own }, title, (to, words) => tell(deps, caller, to, target, 'team_work_sent', { title: words }, { org: target, from: orgId },
      `Work for your team: ${words}`, `From ${from.name}. Take it, or return it with the reason.`));
    // Not stored, the next sending of the same work tells them once more.
    await updateTeamRecord(storage, config, target, t => { const e = t.incoming?.find(x => x.id === id); if (e?.rev === rev && e.state === 'sent') e.told = sent; });
  }
  return { id, to: teamDisplayName(receiver, team.language, there.name), title, rev, missing: checks.filter(c => c.state === 'missing').map(c => c.text) };
}

/** The sending team takes a work back before anybody took it: it is an open matter of its own team again. */
export async function withdrawWork(deps: Deps, caller: CallerContext, orgId: string, id: string): Promise<{ id: string; title: string; withdrawn: true }> {
  const { storage, config } = deps;
  const { team, organism } = await teamOfCaller(deps, caller, orgId);
  await requireShared(deps, caller, orgId, team);
  const sent = await outgoing(storage, team, orgId, id);
  if (sent.entry.by !== caller.owner && !isOrganismOwner(organism, caller.owner)) throw new ProposalRefusal(403, 'NOT_YOURS', 'Whoever sent the work, or a lead of the team, withdraws it.');
  if (sent.entry.state === 'taken') throw new ProposalRefusal(409, 'TAKEN', `${sent.entry.decided?.who ?? 'Somebody'} has taken this work already.`);
  const drop = async () => {
    const next = await updateTeamRecord(storage, config, sent.orgId, t => {
      const e = t.incoming?.find(x => x.id === id);
      if (!e) throw noWork();
      if (e.state === 'taken') throw new ProposalRefusal(409, 'TAKEN', 'Somebody took this work at the same moment.');
      t.incoming = t.incoming!.filter(x => x.id !== id);
    });
    if (!next) throw conflict();
  };
  return moving(deps, orgId, sent.entry.item, async () => {
    const { stored, shown } = await matterById(deps, readerFor(deps, caller.auth), itemsPrefix(orgId, team), sent.entry.item);
    // Taken back without its item, the work would be on its way nowhere and open in no team.
    if (stored && !shown) throw new ProposalRefusal(409, 'NOT_READABLE', 'You may not read this work, so it stays on its way. Somebody in the team who may read it takes it back.');
    const onItsWay = (shown?.value.to as { handover?: unknown } | undefined)?.handover === id;
    if (shown && onItsWay) await withItem(deps, caller, orgId, team, backHome(shown.value), shown.value, drop); else await drop();
    emitChange('organisms');
    return { id, title: str(shown?.value.title), withdrawn: true as const };
  });
}

/** The work of an entry of this team, read by somebody in it. Both sides must name each other. */
export async function workOf(deps: Deps, reader: ContentReader, orgId: string, entry: IncomingWork): Promise<{ from: TeamRecord; fromOrg: OrganismRecord; item: TeamMatter } | null> {
  const [fromOrg, from] = await Promise.all([deps.storage.getOrganism(entry.organism_id), readTeamRecord(deps.storage, entry.organism_id)]);
  if (!fromOrg || !from) return null;
  const item = await readItem(deps, reader, entry.organism_id, from, entry.item);
  const to = item?.value.to as { organism_id?: unknown; handover?: unknown } | undefined;
  return item && to?.organism_id === orgId && to.handover === entry.id ? { from, fromOrg, item } : null;
}

/** The work of an entry this team sent, read by somebody in it. Both sides must name each other here too. */
export async function sentItem(deps: Deps, reader: ContentReader, orgId: string, team: TeamRecord, entry: IncomingWork): Promise<TeamMatter | null> {
  const item = await readItem(deps, reader, orgId, team, entry.item);
  return (item?.value.to as { handover?: unknown } | undefined)?.handover === entry.id ? item : null;
}

const entryOf = (team: TeamRecord, id: string): IncomingWork => {
  const e = team.incoming?.find(x => x.id === id);
  if (!e) throw noWork();
  return e;
};
const mustWait = (e: IncomingWork) => {
  if (e.state === 'taken') throw new ProposalRefusal(409, 'TAKEN', `${e.decided?.who ?? 'Somebody'} has this work already.`);
  if (e.state === 'returned') throw new ProposalRefusal(409, 'RETURNED', 'The work was returned and has not been sent again.');
};

/** Somebody in the receiving team takes the work and is its owner from then on. */
export async function takeWork(deps: Deps, caller: CallerContext, orgId: string, id: string, input: { who?: unknown; checks?: unknown }): Promise<{ id: string; title: string; who: string; record: string }> {
  const { storage } = deps;
  const { team, organism, name } = await teamOfCaller(deps, caller, orgId);
  await requireShared(deps, caller, orgId, team);
  const entry = entryOf(team, id);
  mustWait(entry);
  const named = oneLine(input.who, INPUT_LIMITS.id);
  const who = named ? localAccountOf(named) ?? named : caller.owner;
  if (who !== caller.owner) {
    if (!isOrganismOwner(organism, caller.owner)) throw new ProposalRefusal(403, 'LEADS_ONLY', 'A lead of the team gives work to somebody else.');
    if ((await storage.getMembership(orgId, who))?.status !== 'active') throw new ProposalRefusal(400, 'NOT_A_MEMBER', 'who is a member of the team.');
  }
  const work = await workOf(deps, readerFor(deps, caller.auth), orgId, entry);
  if (!work) throw new ProposalRefusal(409, 'NOT_READABLE', 'The work cannot be read: the sending team removed it, or its classification hides it from you. Return it with that reason.');
  const v = work.item.value;
  const checks = checksOf(input.checks, team.intake?.terms ?? [], false);
  const { entry: taken } = await changeEntry(deps, orgId, id, (e, at) => {
    mustWait(e);
    if (e.rev !== entry.rev) throw new ProposalRefusal(409, 'CHANGED', 'The sender changed the work at the same moment. Read it again.');
    e.state = 'taken';
    e.decided = { by: caller.owner, who, at, ...(checks.length ? { checks } : {}) };
  });
  const record = takenItemId(id);
  try {
    await keepLabel(deps, { orgId: entry.organism_id, ws: work.from.workspaces.shared, ns: 'shared.items', id: entry.item }, { orgId, ws: team.workspaces.shared, ns: 'shared.items', id: record });
    await writeItem(deps, caller, orgId, team, {
      id: record, title: str(v.title), notes: str(v.notes), status: 'open', owner: who, refs: v.refs ?? [], checks: v.checks ?? [],
      from: { organism_id: entry.organism_id, team: teamDisplayName(work.from, team.language, work.fromOrg.name), item_id: entry.item },
    });
  } catch (err) {
    await changeEntry(deps, orgId, id, e => { if (e.state === 'taken' && e.decided?.at === taken.decided!.at) { e.state = 'sent'; delete e.decided; } });
    throw err;
  }
  const title = str(v.title);
  await tell(deps, caller, [entry.by], entry.organism_id, 'team_work_taken', { who, title }, { org: entry.organism_id, to: orgId },
    `${who} took the work: ${title}`, `It is now in ${name}.`);
  if (who !== caller.owner) {
    await tellReaders(deps, caller, [who], { orgId, team }, { orgId, team, item: record }, title, (to, words) => tell(deps, caller, to, orgId, 'team_work_given', { title: words }, { org: orgId, from: entry.organism_id }, `Work for you: ${words}`, `It is in ${name}.`));
  }
  return { id, title, who, record };
}

/** Somebody in the receiving team returns the work. The reason, and the terms they found missing, go to the sender. */
export async function returnWork(deps: Deps, caller: CallerContext, orgId: string, id: string, input: { reason?: unknown; checks?: unknown }): Promise<{ id: string; returned: true; missing: string[] }> {
  const { team, name } = await teamOfCaller(deps, caller, orgId);
  await requireShared(deps, caller, orgId, team);
  const reason = text(input.reason, 1000);
  if (!reason) throw bad('A return needs its reason: the sender corrects the work by it.');
  const checks = checksOf(input.checks, team.intake?.terms ?? [], false);
  const before = entryOf(team, id);
  mustWait(before);
  const { entry } = await changeEntry(deps, orgId, id, (e, at) => {
    mustWait(e);
    if (e.rev !== before.rev) throw new ProposalRefusal(409, 'CHANGED', 'The sender changed the work at the same moment. Read it again.');
    e.state = 'returned';
    e.returns = [...e.returns, { at, by: caller.owner, reason, checks }].slice(-5);
    e.returned = (e.returned ?? 0) + 1;
  });
  const title = str((await workOf(deps, readerFor(deps, caller.auth), orgId, before))?.item.value.title);
  await tell(deps, caller, [entry.by], entry.organism_id, 'team_work_returned', { title, reason }, { org: entry.organism_id, to: orgId },
    `Returned: ${title}`, `${name}: ${reason}`);
  return { id, returned: true, missing: checks.filter(c => c.state === 'missing').map(c => c.text) };
}

/** The work is done: its owner, or a lead, says how it ended, and the sender hears it. */
export async function finishWork(deps: Deps, caller: CallerContext, orgId: string, id: string, input: { answer?: unknown }): Promise<{ id: string; title: string; done: true }> {
  const { team, organism, name } = await teamOfCaller(deps, caller, orgId);
  await requireShared(deps, caller, orgId, team);
  const entry = entryOf(team, id);
  if (entry.state !== 'taken') throw new ProposalRefusal(409, 'NOT_TAKEN', 'Nobody has taken this work yet.');
  const item = await readItem(deps, readerFor(deps, caller.auth), orgId, team, takenItemId(id));
  if (!item) throw noWork();
  if (str(item.value.owner) !== caller.owner && !isOrganismOwner(organism, caller.owner)) throw new ProposalRefusal(403, 'NOT_YOURS', 'Whoever has the work, or a lead of the team, marks it done.');
  const answer = text(input.answer, 2000);
  const title = str(item.value.title);
  if (item.value.status === 'done' && (!answer || answer === item.value.answer)) return { id, title, done: true };
  await writeItem(deps, caller, orgId, team, { ...item.value, status: 'done', ...(answer ? { answer } : {}) });
  await changeEntry(deps, orgId, id, (e, at) => { e.done_at = at; });
  await tell(deps, caller, [entry.by], entry.organism_id, 'team_work_done', { title, answer: answer || '-' }, { org: entry.organism_id, to: orgId },
    `Done: ${title}`, answer ? `${name}: ${answer}` : `${name} finished it.`);
  return { id, title, done: true };
}

/**
 * A team was deleted. What it had sent leaves the teams that received it, and what others had sent to it and
 * it did not finish is an open matter of their own again. `team` was read before the deletion.
 */
export async function forgetHandovers(storage: Storage, config: AimeatConfig, orgId: string, team: Pick<TeamRecord, 'sentTo' | 'incoming'>): Promise<void> {
  for (const target of team.sentTo ?? []) {
    if (!(await readTeamRecord(storage, target))?.incoming?.some(e => e.organism_id === orgId)) continue;
    await updateTeamRecord(storage, config, target, t => { t.incoming = t.incoming?.filter(e => e.organism_id !== orgId); });
  }
  for (const e of (team.incoming ?? []).filter(x => !x.done_at)) {
    const from = await readTeamRecord(storage, e.organism_id);
    if (!from) continue;
    const { items } = await storage.listAllMemory({ prefix: `${itemsPrefix(e.organism_id, from)}${e.item}`, limit: 1000, excludeVersionRows: true });
    for (const row of items) {
      const v = row.value as Value | null;
      if ((v?.to as { handover?: unknown } | undefined)?.handover !== e.id) continue;
      await storage.setMemoryIfVersion({ ...row, value: backHome(v!), version: (row.version ?? 1) + 1, updatedAt: new Date().toISOString() }, row.version ?? 1);
    }
  }
}
