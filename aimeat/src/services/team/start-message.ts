/**
 * @file src/services/team/start-message.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The message that starts a team's shared work. A lead, or their AI on their word, sends each
 *   member one message with one real matter from the team's own records and a prompt that takes it
 *   forward in the member's own AI (start-text.ts). It goes to AIMEAT's messages in the lead's name, and
 *   to the member's confirmed email address unless they turned these emails off (`email.teamStart`).
 *
 *   THE EXAMPLE IS READABLE TO BOTH. It is chosen from records that the sender and the receiver may each
 *   read, because the message lies in both mailboxes: a record above either one's clearance is never named.
 *   The prompt goes to the receiver's AI, so it is also one that an AI of theirs may read (matters-read.ts
 *   forAiOf).
 *
 *   NO FLOOD. One message per person and team in seven days, held by a conditional write before anything
 *   is sent (start-store.ts). The weekly sending is off until a lead turns it on, leaves out a member who
 *   already brought something to the team that week, and stops after three messages with no result until
 *   they do.
 * @structure pickExample · sendStartMessages · setWeeklyStart · runWeeklyStartMessages
 * @version-history
 *   2026-12-29 — The holder of a computer's connection is left out (security reading of consumer accounts phase 9).
 *   2026-12-27 — The message waits while its account is read only, as while it is deactivated (account/paused.ts)
 *     (consumer accounts phase 7).
 *   v1.2.1 — 2026-12-26 — The weekly sending finds the teams by their stored record, not by the organism's type.
 *   v1.2.0 — 2026-12-26 — The example is never one held or hidden from the receiver's AI; an agent that turns
 *     the weekly sending on waits for a lead as for one sending; a deactivated lead's sending waits
 *     (security review portion 80, F-d26ad3ff99, F-24f403bf06, F-20ed89d5c1).
 *   v1.1.1 — 2026-12-24 — Sent through an AI, the example is one that AI may read as well.
 *   v1.1.0 — 2026-12-24 — Not sent when the permission keeps the team's material from the members' own AIs (ai-permission/in-short.ts).
 *   v1.0.0 — 2026-12-24 — Initial (wish-viesti-tai-s-hk-posti-her-tt-yhteiseen-ty-h-n).
 */
import type { Storage, OrganismRecord, GHIIRecord } from '../../storage/interface.js';
import type { AimeatConfig } from '../../config.js';
import type { CallerContext } from '../caller-context.js';
import { teamLang, type TeamLang } from '../../data/team-kit.js';
import { parseGaiiLoose, localAccountOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { pausedAccountSkip } from '../account/paused.js';
import { readerFor } from '../classification/reader.js';
import { emitChange } from '../event-bus.js';
import { sendDirectMessage } from '../message/send.js';
import { takeSendTurn, type SendTurn } from '../message-record/send-limit.js';
import { AS_OWNER_SCOPE } from '../message/reactions.js';
import { mintMessageProvenance } from '../message/provenance.js';
import { sendMail } from '../mail-gate.js';
import { nodeContext } from '../node/context.js';
import { appendMailLog, readNotificationSettings } from '../notifications/settings.js';
import { chatLimit, chatRefusal, chatRule } from '../ai-permission/in-short.js';
import { isOrganismOwner } from '../place/owners.js';
import { provenOwnerAddress } from '../email/owner-mail-address.js';
import { teamAgentGate } from '../team-record/action-gate.js';
import { forAiOf, identityOf, isOpenMatter, sameAccount, teamMatters, type TeamMatter, type TeamMatters } from './internal/matters-read.js';
import { teamOfCaller, teamProposalPath } from './proposals.js';
import { ProposalRefusal } from '../team-record/proposal-refusal.js';
import { readTeamRecord, readTeamRecordWithVersion, teamDisplayName, teamOrganisms, writeTeamRecord, type TeamRecord } from '../team-record/record.js';
import { giveWeekBack, sentThisWeek, startRecordOf, takeWeek, START_WEEK_MS } from '../team-record/start-store.js';
import { startMail, startMessageText, type StartExample, type StartExampleKind, type StartFacts } from './internal/start-text.js';
import { TOOLS_QUESTION_PAGE } from './tools-question.js';
import { withoutAnchors } from '../agent-record/anchor.js';

type Deps = { storage: Storage; config: AimeatConfig };

export const MAX_NOTE = 600;
/** The weekly sending stops for a person after this many messages they brought nothing after. */
export const MAX_UNANSWERED = 3;

/** Text of a record inside a prompt that is a code block: one line, and no mark that would end the block. */
const plain = (v: unknown, max: number): string => {
  const s = typeof v === 'string' ? v.replace(/\s+/g, ' ').replace(/`{3,}/g, "'''").trim() : '';
  return s.length > max ? `${s.slice(0, max - 1).trimEnd()}…` : s;
};
const isOpen = (m: TeamMatter) => isOpenMatter(m.value);

/** Matters tried as the example. When the AI may read none of them, the message goes without one. */
const EXAMPLES_TRIED = 50;

/** What the message can be about, the best first: what waits for the person, their own open matters, the ones nobody has taken, the decisions. */
function examplesFor(account: string, m: TeamMatters): { example: StartExample; matter: TeamMatter }[] {
  const titled = (list: TeamMatter[]) => list.filter(r => plain(r.value.title, 200));
  const as = (kind: StartExampleKind, list: TeamMatter[], detail: 'detail' | 'notes' | 'why') =>
    list.map(matter => ({ example: { kind, title: plain(matter.value.title, 200), detail: plain(matter.value[detail], 600) }, matter }));
  const open = titled(m.items).filter(isOpen);
  return [
    ...as('waiting', titled(m.waiting).filter(r => isOpen(r) && sameAccount(r.value.for, account)), 'detail'),
    ...as('yours', open.filter(r => sameAccount(r.value.owner, account)), 'notes'),
    ...as('open', open.filter(r => !r.value.owner), 'notes'),
    ...as('decision', titled(m.decisions).filter(r => r.value.status !== 'withdrawn'), 'why'),
  ];
}

/**
 * The one matter the message is about: something that waits for the person, their own open matter, the
 * newest matter nobody has taken, the latest decision. Null when the team has nothing written down.
 */
export const pickExample = (account: string, m: TeamMatters): StartExample | null => examplesFor(account, m)[0]?.example ?? null;

/** The same among the matters that an AI of the person may read: the message puts it in a prompt for one. */
async function exampleForAiOf(deps: Deps, account: string, m: TeamMatters): Promise<StartExample | null> {
  const tried = examplesFor(account, m).slice(0, EXAMPLES_TRIED);
  const may = await forAiOf(deps, account, tried.flatMap(t => t.matter.rec ?? []));
  return tried.find(t => t.matter.rec && may.has(t.matter.rec))?.example ?? null;
}

/** Only what the other one may read as well. */
function readableToBoth(mine: TeamMatters, theirs: TeamMatters): TeamMatters {
  const both = (a: TeamMatter[], b: TeamMatter[]) => { const ids = new Set(b.map(x => x.id)); return a.filter(x => ids.has(x.id)); };
  return { decisions: both(mine.decisions, theirs.decisions), items: both(mine.items, theirs.items), waiting: both(mine.waiting, theirs.waiting) };
}

/** The records an account of this node reads in person. */
function mattersOf(deps: Deps, account: string, orgId: string, team: TeamRecord): Promise<TeamMatters> {
  const ghii = `${account}@${deps.config.nodeId}`;
  return teamMatters(deps, readerFor(deps, { sub: account, owner: account, roles: ['owner'] }),
    { sub: ghii, ownerName: account, accessorGaii: ghii }, orgId, team.workspaces);
}

export type StartOutcome = 'would_send' | 'sent' | 'recently' | 'no_account' | 'refused';
export interface StartRow {
  account: string; name: string; result: StartOutcome;
  /** What the message is about; null when it asks the person to name the first matter. */
  example: { kind: StartExampleKind; title: string } | null;
  /** The text as it goes, in a dry run. */
  message?: { subject: string; body: string };
  /** Whether it goes, or went, to the person's email as well. */
  email: boolean;
  why?: string;
}

interface Sender { account: string; ghii: string; name: string; agent?: { gaii: string; name: string } }
interface Prepared { row: StartRow; facts: StartFacts; ghii: string; person: GHIIRecord }
/** One sending: whose, in which team, and what the sender may read of it. */
interface Sending { deps: Deps; organism: OrganismRecord; team: TeamRecord; sender: Sender; senderReads: TeamMatters; note: string; now: number; programs: string[] | null }

async function prepare(s: Sending, account: string): Promise<Prepared | null> {
  const { storage, config } = s.deps;
  const person = await storage.getGHIIByOwner(account);
  if (!person) return null;
  const { organism, team } = s;
  const ghii = `${account}@${config.nodeId}`;
  const lang: TeamLang = teamLang(person.locale) ?? team.language;
  const example = await exampleForAiOf(s.deps, account, readableToBoth(await mattersOf(s.deps, account, organism.id, team), s.senderReads));
  const connected = withoutAnchors((await storage.getAgentsByOwners([account]))[account] ?? []).some(a => a.mcpLastSeen);
  const base = config.baseUrl.replace(/\/$/, '');
  const mails = !!nodeContext().email?.enabled && !!provenOwnerAddress(person)
    && (await readNotificationSettings(storage, ghii)).email.teamStart !== false;
  return {
    ghii, person,
    facts: {
      lang, team: teamDisplayName(team, lang, organism.name), orgId: organism.id,
      about: plain(team.descriptionByLang?.[lang] ?? organism.description, 400), example, note: s.note, aiLimit: chatLimit(s.programs, lang), sender: s.sender.name,
      teamUrl: `${base}${teamProposalPath(organism.id)}`, connectUrl: connected ? null : `${base}${TOOLS_QUESTION_PAGE}`,
      settingsUrl: `${base}/v1/profile?tab=email`,
    },
    row: {
      account, name: person.displayName || account,
      result: sentThisWeek(await startRecordOf(storage, ghii, organism.id), s.now) ? 'recently' : 'would_send',
      example: example ? { kind: example.kind, title: example.title } : null, email: mails,
    },
  };
}

async function deliver(s: Sending, p: Prepared, turn: SendTurn, scopes: readonly string[]): Promise<StartRow> {
  const { storage, config } = s.deps;
  const { agent } = s.sender;
  const { taken, before } = await takeWeek(storage, p.ghii, p.facts.orgId, s.now);
  if (!taken) return { ...p.row, result: 'recently', email: false };
  const { subject, body } = startMessageText(p.facts);
  // The node writes the text. Only the sender's own words can come from an AI, and those are recorded as its.
  const prov = agent && p.facts.note
    ? await mintMessageProvenance(s.deps, { principal: agent.gaii, scopes: [...scopes], body, pipeline: 'team.start-message' }) : null;
  const sent = await sendDirectMessage({ storage, config, peers: new Map() }, {
    senderGhii: s.sender.ghii, recipientGhii: p.ghii, body, subject,
    ...(agent ? { actingGaii: agent.gaii, sentByAgent: agent.gaii, sentByAgentName: agent.name } : { senderInPerson: true }),
    ...(prov?.id ? { aiProvenanceId: prov.id } : {}), senderScopes: scopes, sendLimit: turn,
    // Both are members of the same team, and a block still refuses.
    skipContactGate: true,
  });
  if (!sent.ok) {
    await giveWeekBack(storage, p.ghii, p.facts.orgId, before);
    return { ...p.row, result: 'refused', email: false, why: sent.reason ?? sent.code };
  }
  await prov?.store();
  let mailed = false;
  const email = nodeContext().email;
  if (p.row.email && email) {
    try {
      const mail = startMail(p.facts);
      mailed = await sendMail(email, { kind: 'owner', account: p.person }, { form: 'html', ...mail }) === 'sent';
      if (mailed) await appendMailLog(storage, p.ghii, { kind: 'team_start', subject: mail.subject });
    } catch (err) {
      logger.warn('team: the start message was not mailed; it is in the person\'s messages', { error: String(err) });
    }
  }
  return { ...p.row, result: 'sent', email: mailed };
}

/** The lead who sends: in person, or through an agent that may send messages in their name. */
async function senderOf(deps: Deps, caller: CallerContext): Promise<Sender> {
  const person = await deps.storage.getGHIIByOwner(caller.owner);
  const base = { account: caller.owner, ghii: caller.ownerGhii, name: person?.displayName || caller.owner };
  if (caller.inPerson) return base;
  if (caller.kind !== 'agent') throw new ProposalRefusal(403, 'FORBIDDEN', 'A lead sends this in person or through their own agent.');
  if (!caller.has(AS_OWNER_SCOPE)) throw new ProposalRefusal(403, 'SCOPE_DENIED', `Sending in the owner's name needs the permission ${AS_OWNER_SCOPE}.`);
  const agent = await deps.storage.getAgent(caller.principal);
  return { ...base, agent: { gaii: caller.principal, name: agent?.displayName || parseGaiiLoose(caller.principal).agent || caller.principal } };
}

const othersIn = async (storage: Storage, orgId: string, account: string): Promise<string[]> =>
  (await storage.listMembers(orgId)).filter(m => m.status === 'active').map(m => m.ghii).filter(a => a !== account);

/** Send the message to the members named, or to everybody in the team. A dry run shows each text and sends nothing. */
export async function sendStartMessages(
  deps: Deps, caller: CallerContext, orgId: string, input: { to?: unknown; note?: unknown; dryRun: boolean },
): Promise<{ team: string; dry_run: boolean; people: StartRow[] }> {
  const { organism, team, name } = await teamOfCaller(deps, caller, orgId);
  if (!isOrganismOwner(organism, caller.owner)) throw new ProposalRefusal(403, 'LEADS_ONLY', 'A lead of the team sends this message.');
  const note = typeof input.note === 'string' ? input.note.replace(/`{3,}/g, "'''").trim() : '';
  if (note.length > MAX_NOTE) throw new ProposalRefusal(400, 'INVALID_INPUT', `note is ${note.length} characters; the most is ${MAX_NOTE}.`);
  const members = await othersIn(deps.storage, orgId, caller.owner);
  const named = Array.isArray(input.to) ? input.to.filter((x): x is string => typeof x === 'string').map(x => localAccountOf(x) ?? x) : members;
  const strangers = named.filter(a => !members.includes(a));
  if (strangers.length) throw new ProposalRefusal(404, 'NO_SUCH_MEMBER', `Not another member of this team: ${strangers.join(', ')}.`);
  const accounts = [...new Set(named)];
  if (!accounts.length) throw new ProposalRefusal(400, 'NOBODY_TO_SEND', 'The team has no other members yet.');
  const sender = await senderOf(deps, caller);
  const rule = await chatRule(deps.storage, deps.config, orgId, Object.values(team.workspaces));
  if (rule.refused) throw new ProposalRefusal(409, 'AI_NOT_ALLOWED', chatRefusal(rule.refused, teamLang((await deps.storage.getGHIIByOwner(caller.owner))?.locale ?? null) ?? team.language));
  // What the CALLER reads: the answer shows the texts, so an AI gets no matter in them that it may not read itself.
  const senderReads = await teamMatters(deps, readerFor(deps, caller.auth), identityOf(caller), orgId, team.workspaces);
  const sending: Sending = { deps, organism, team, sender, senderReads, note, now: Date.now(), programs: rule.programs };
  const none = (account: string): StartRow => ({ account, name: account, result: 'no_account', example: null, email: false });
  if (input.dryRun) {
    const people: StartRow[] = [];
    for (const account of accounts) {
      const p = await prepare(sending, account);
      if (!p) { people.push(none(account)); continue; }
      const { subject, body } = startMessageText(p.facts);
      people.push({ ...p.row, message: { subject, body } });
    }
    return { team: name, dry_run: true, people };
  }
  if (sender.agent) {
    const held = await teamAgentGate(deps, sender.agent.gaii, 'send', { team_start: orgId, to: accounts, note }, `send the team's start message to ${accounts.length} members in the owner's name`);
    if (held) throw new ProposalRefusal(held.status, held.code, held.message);
  }
  // One act of the sender, however many members it reaches, as a broadcast is.
  const turn = takeSendTurn(sender.ghii);
  if (!turn.ok) throw new ProposalRefusal(429, 'RATE_LIMITED', turn.message);
  const people: StartRow[] = [];
  for (const account of accounts) {
    const p = await prepare(sending, account);
    people.push(!p ? none(account) : p.row.result === 'recently' ? { ...p.row, email: false } : await deliver(sending, p, turn, caller.scopes));
  }
  emitChange('organisms');
  return { team: name, dry_run: false, people };
}

/** The weekly sending of a team, on or off. The lead who turns it on is the one the messages come from. */
export async function setWeeklyStart(deps: Deps, caller: CallerContext, orgId: string, on: boolean): Promise<{ team: string; weekly: boolean }> {
  const { storage, config } = deps;
  const { organism, name } = await teamOfCaller(deps, caller, orgId);
  if (!isOrganismOwner(organism, caller.owner)) throw new ProposalRefusal(403, 'LEADS_ONLY', 'A lead of the team decides this.');
  if (on) {
    const { agent } = await senderOf(deps, caller);
    // Turning it on sends every week from then on, so an agent whose single sending waits for a lead waits
    // here too. It is on in this lead's name already: nothing new is asked.
    if (agent && (await readTeamRecord(storage, orgId))?.startWeekly?.by !== caller.owner) {
      const held = await teamAgentGate(deps, agent.gaii, 'send', { team_start_weekly: orgId }, 'send the team\'s start message to its members every week in the owner\'s name');
      if (held) throw new ProposalRefusal(held.status, held.code, held.message);
    }
  }
  for (let attempt = 0; attempt < 5; attempt++) {
    const read = await readTeamRecordWithVersion(storage, orgId);
    if (!read) break;
    const next: TeamRecord = { ...read.team };
    if (on) next.startWeekly = { by: caller.owner, at: new Date().toISOString() };
    else delete next.startWeekly;
    if (await writeTeamRecord(storage, config, orgId, next, { version: read.version, ownerGaii: read.ownerGaii }, organism.creatorGhii)) {
      emitChange('organisms');
      return { team: name, weekly: on };
    }
  }
  throw new ProposalRefusal(409, 'VERSION_CONFLICT', 'The team changed at the same moment. Try again.');
}

/** One team's weekly sending: how many messages went. */
async function sendWeek(deps: Deps, organism: OrganismRecord, now: number): Promise<number | null> {
  const { storage, config } = deps;
  const team = await readTeamRecord(storage, organism.id);
  const by = team?.startWeekly?.by;
  // The lead whose name the messages carry has to lead the team still.
  if (!team || !by || !isOrganismOwner(organism, by)) return null;
  const lead = await storage.getGHIIByOwner(by);
  // A deactivated or read-only account sends nothing; the setting stays, so the sending goes on when it is active again.
  if (!lead || await pausedAccountSkip(storage, by)) return null;
  const sender: Sender = { account: by, ghii: `${by}@${config.nodeId}`, name: lead.displayName || by };
  // The message is made of prompts for the members' own AIs: with none allowed there is nothing to send this week.
  const rule = await chatRule(storage, config, organism.id, Object.values(team.workspaces));
  if (rule.refused) return null;
  const sending: Sending = { deps, organism, team, sender, senderReads: await mattersOf(deps, by, organism.id, team), note: '', now, programs: rule.programs };
  let sent = 0;
  for (const account of await othersIn(storage, organism.id, by)) {
    const last = await startRecordOf(storage, `${account}@${config.nodeId}`, organism.id);
    if (last?.acted_at && now - Date.parse(last.acted_at) < START_WEEK_MS) continue;
    if ((last?.unanswered ?? 0) >= MAX_UNANSWERED) continue;
    const p = await prepare(sending, account);
    if (p?.row.result !== 'would_send') continue;
    if ((await deliver(sending, p, { ok: true, account: sender.ghii }, [])).result === 'sent') sent++;
  }
  return sent;
}

/** The weekly sending of every team that has it on. Never throws per team. */
export async function runWeeklyStartMessages(storage: Storage, config: AimeatConfig, now = Date.now()): Promise<{ teams: number; sent: number }> {
  let teams = 0, sent = 0;
  for await (const organism of teamOrganisms(storage, 'exclude')) {
    try {
      const n = await sendWeek({ storage, config }, organism, now);
      if (n === null) continue;
      teams++; sent += n;
    } catch (err) {
      logger.warn('team: the weekly start messages failed for one team', { orgId: organism.id, error: String(err) });
    }
  }
  return { teams, sent };
}
