/**
 * @file src/services/handover/topics.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A handover as its three readers see it, and the person's decision on one topic.
 *
 *   THE PERSON (listOwnTopics, decideTopic). Their topics are the `handover.<topic>` records under
 *   their own account (services/handover/contract.ts). The decision is theirs alone:
 *   - hand over: the draft becomes the organism's document (services/handover/internal/place.ts), and the
 *     person's record keeps the title and where it went, without the text;
 *   - keep: the record stays as it is, marked kept; nobody else ever reads it;
 *   - delete: the record goes to the person's memory bin, as any deleted memory record does.
 *   The caller of decideTopic has established that the person acts in person (the route's
 *   requireOwnerPrincipal); an agent, an app and the operator reach none of these three.
 *
 *   THE TEAM (placeHandover). Every active member gets the handed-over documents, which they read in
 *   the workspace anyway. An owner or admin of the organism also gets, per person, how many topics
 *   were handed over and how many wait: a count read from the people's own records at that moment,
 *   never a title, a draft or a kept topic.
 *
 *   THE OPERATOR (operatorHandover). Per account with a handover: what was handed over and where,
 *   how many topics wait, and whether the account is open or closed. The same limit: no title of a
 *   waiting topic, no draft, nothing kept.
 *
 *   A `handed_over` status in a person's record counts only when the organism's own state lists it:
 *   the record is the person's memory, which their AI writes, and the status alone proves nothing.
 *   A record that says `handed_over`, names where it went and holds no draft, while the organism no
 *   longer lists it (the organism or its handover state was deleted), reads `handed_over_removed`:
 *   the text left the person at the handover and the team's copy is gone, so nothing waits. Counting
 *   it as waiting asked the person for a draft they no longer had; a record written that way by hand
 *   reaches nothing a delete of the record does not reach.
 * @structure TopicView · listOwnTopics · decideTopic · placeHandover · operatorHandover
 * @usage const out = await decideTopic(deps, { owner, ownerGhii, principal }, 'backups', { decision: 'hand_over', organismId, lang: 'fi' });
 * @version-history
 *   v1.2.0 — 2026-12-26 — A decision may name the version of the topic that was read. The team's side refuses
 *     an agent the organism does not admit, and its titles go through the caller's reader. A lead's counts
 *     read the active members' topics, the operator's every page of them. Only a member, or a person with a
 *     line there, writes into an organism's state, and a line belongs to its account, not to its name.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 *   v1.1.0 — 2026-12-07 — `handed_over_removed`: a handed-over topic whose place or document was deleted
 *     no longer reads as waiting ("no draft yet") to the person, the lead or the operator.
 */
import type { MemoryRecord, OrganismRecord, Storage } from '../../storage/interface.js';
import type { Locale } from '../../i18n.js';
import { localAccountName } from '../../utils/gaii.js';
import { memoryTarget } from '../classification/labels.js';
import type { ContentReader } from '../classification/reader.js';
import { emitChange } from '../event-bus.js';
import { agentBarred, agentBarredMessage } from '../place/agent-access.js';
import { organismNamespace } from '../place/own-namespace.js';
import {
  HANDOVER_SPACE, HandoverError, TOPIC_PREFIX, isLineOf, isWaiting, parseTopic, topicKey, topicSlugOf,
  type HandedOverRef, type HandoverTopic, type PlaceState, type TopicStatus,
} from './contract.js';
import { ensureHandoverWorkspace, readPlaceState, recordPerson, writeHandedOverDocument, type HandoverDeps } from './internal/place.js';

/** The account a handover call acts for. */
export interface HandoverCaller { owner: string; ownerGhii: string; principal: string }

/** A topic's status as it is read: the stored status, or a handed-over topic the place no longer holds. */
export type TopicViewStatus = TopicStatus | 'handed_over_removed';

/** A topic as its own person reads it. */
export interface TopicView {
  topic: string;
  title: string;
  summary: string;
  status: TopicViewStatus;
  /** The organism the topic names, with its name when the person is a member of it. */
  place: { id: string; name: string } | null;
  /** The draft, as the team would read it. The person's own text; null once it was handed over. */
  markdown: string | null;
  interviewed_at: string | null;
  decided_at: string | null;
  handed_over: HandedOverRef | null;
  updated_at: string;
  /** The record's version: sent back with the decision, it says which text the person decided on. */
  version: number;
}

interface OwnTopic { slug: string; topic: HandoverTopic; record: MemoryRecord }

/** Every topic record of one account, newest change first. */
async function topicsOf(storage: Storage, ownerGhii: string): Promise<OwnTopic[]> {
  const rows = await storage.listMemory(ownerGhii, { prefix: TOPIC_PREFIX, limit: 500 });
  const out: OwnTopic[] = [];
  for (const record of rows) {
    const slug = topicSlugOf(record.key);
    const topic = slug ? parseTopic(record.value) : null;
    if (slug && topic) out.push({ slug, topic, record });
  }
  return out.sort((a, b) => String(b.record.updatedAt).localeCompare(String(a.record.updatedAt)));
}

/** An account's identity with the time it was registered: what a line in an organism's state is matched by. */
interface Account { ghii: string; since: string | null }

/** Did the organism's own state record this person's topic as handed over? */
function confirmed(state: PlaceState, who: Account, slug: string): boolean {
  return !!state.people.find(p => isLineOf(p, who.ghii, who.since))?.topics.some(t => t.topic === slug);
}

/**
 * The status that counts: `handed_over` only when the organism's state says so, and
 * `handed_over_removed` when the record went there, kept no draft, and the organism no longer lists it.
 */
async function countedStatus(storage: Storage, who: Account, own: OwnTopic, states: Map<string, PlaceState>): Promise<TopicViewStatus> {
  if (own.topic.status !== 'handed_over') return own.topic.status;
  const org = own.topic.handedOver?.organism;
  if (!org) return own.topic.markdown ? 'draft' : 'found';
  if (!states.has(org)) states.set(org, await readPlaceState(storage, org));
  if (confirmed(states.get(org)!, who, own.slug)) return 'handed_over';
  return own.topic.markdown ? 'draft' : 'handed_over_removed';
}

/** The organisms this account is an active member of. */
async function placesOf(storage: Storage, owner: string): Promise<OrganismRecord[]> {
  const rows = (await storage.listMembershipsByGhii(owner)).filter(m => m.status === 'active');
  const out: OrganismRecord[] = [];
  for (const m of rows) {
    const organism = await storage.getOrganism(m.organismId);
    if (organism && !organism.archived) out.push(organism);
  }
  return out.sort((a, b) => a.name.localeCompare(b.name));
}

/** The caller's account, as its line in an organism's state is matched. */
async function accountOfCaller(storage: Storage, caller: HandoverCaller): Promise<Account> {
  return { ghii: caller.ownerGhii, since: (await storage.getOwner(caller.owner))?.createdAt ?? null };
}

/**
 * Write the person's line into the state of every organism their topics name. A topic names any organism;
 * the line is written where the person is an active member, or has a line already, so that one who left
 * still brings their count to zero.
 */
async function syncPlaces(storage: Storage, caller: HandoverCaller, organismIds: Iterable<string>): Promise<void> {
  const own = await topicsOf(storage, caller.ownerGhii);
  const who = await accountOfCaller(storage, caller);
  const name = (await storage.getGHIIByOwner(caller.owner))?.displayName || caller.owner;
  for (const id of new Set(organismIds)) {
    const active = (await storage.getMembership(id, caller.owner))?.status === 'active';
    if (!active && !(await readPlaceState(storage, id)).people.some(p => isLineOf(p, who.ghii, who.since))) continue;
    const waiting = own.filter(o => o.topic.place === id && isWaiting(o.topic)).length;
    await recordPerson(storage, id, { ...who, name, waiting });
  }
}

/** The person's own view: every topic, the organisms they can hand over to, and the counts. */
export async function listOwnTopics(deps: HandoverDeps, caller: HandoverCaller): Promise<{
  topics: TopicView[];
  places: Array<{ id: string; name: string }>;
  counts: { waiting: number; handed_over: number; kept: number };
}> {
  const { storage } = deps;
  const own = await topicsOf(storage, caller.ownerGhii);
  const places = await placesOf(storage, caller.owner);
  const nameOf = new Map(places.map(p => [p.id, p.name]));
  const who = await accountOfCaller(storage, caller);
  const states = new Map<string, PlaceState>();
  const topics: TopicView[] = [];
  for (const o of own) {
    const status = await countedStatus(storage, who, o, states);
    const went = status === 'handed_over' || status === 'handed_over_removed';
    const placeId = went ? o.topic.handedOver!.organism : o.topic.place;
    topics.push({
      topic: o.slug, title: o.topic.title, summary: o.topic.summary, status,
      place: placeId ? { id: placeId, name: nameOf.get(placeId) ?? o.topic.handedOver?.organismName ?? placeId } : null,
      markdown: went ? null : o.topic.markdown,
      interviewed_at: o.topic.interviewedAt, decided_at: o.topic.decidedAt,
      handed_over: went ? o.topic.handedOver : null,
      updated_at: String(o.record.updatedAt), version: o.record.version,
    });
  }
  return {
    topics,
    places: places.map(p => ({ id: p.id, name: p.name })),
    counts: {
      waiting: topics.filter(t => t.status === 'found' || t.status === 'draft').length,
      handed_over: topics.filter(t => t.status === 'handed_over').length,
      kept: topics.filter(t => t.status === 'kept').length,
    },
  };
}

export interface DecideInput {
  decision: 'hand_over' | 'keep' | 'delete';
  /** The organism to hand over to; the topic's own `place` when left out. */
  organismId?: string;
  /** The language of the line that names the author, and of a workspace made now. */
  lang: Locale;
  /** The version of the topic the person read (TopicView.version). Left out, the topic as it is now. */
  version?: number;
}

const changedMeanwhile = () => new HandoverError(409, 'INVALID_INPUT', 'This topic changed while you decided. Open it again and decide on what it says now.');

/** The person's record after a decision, written on the version that was read. */
async function writeOwn(storage: Storage, own: OwnTopic, value: Record<string, unknown>): Promise<void> {
  const now = new Date().toISOString();
  const stored = await storage.setMemoryIfVersion({ ...own.record, value, version: own.record.version + 1, updatedAt: now }, own.record.version);
  if (!stored) throw changedMeanwhile();
}

/**
 * The person's decision on one topic. The caller has established that the account holder acts in
 * person. Answers the topic as it stands after the decision (null after a delete).
 */
export async function decideTopic(
  deps: HandoverDeps, caller: HandoverCaller, slug: string, input: DecideInput,
): Promise<{ topic: string; decision: DecideInput['decision']; status: TopicViewStatus | 'deleted'; handed_over?: HandedOverRef }> {
  const { storage } = deps;
  if (!topicSlugOf(topicKey(slug))) throw new HandoverError(400, 'INVALID_INPUT', 'A topic is named with lower-case letters, digits and hyphens, at most 64 characters.');
  const record = await storage.getMemory(caller.ownerGhii, topicKey(slug));
  const topic = record ? parseTopic(record.value) : null;
  if (!record || !topic) throw new HandoverError(404, 'NOT_FOUND', `You have no handover topic "${slug}".`);
  if (input.version !== undefined && input.version !== record.version) throw changedMeanwhile();
  const own: OwnTopic = { slug, topic, record };
  const raw = record.value as Record<string, unknown>;
  const now = new Date().toISOString();
  const touched = new Set<string>(topic.place ? [topic.place] : []);

  if (input.decision === 'delete') {
    await storage.deleteMemory(caller.ownerGhii, topicKey(slug), caller.principal);
    emitChange('memory', caller.ownerGhii);
    await syncPlaces(storage, caller, touched);
    return { topic: slug, decision: 'delete', status: 'deleted' };
  }

  const who = await accountOfCaller(storage, caller);
  const status = await countedStatus(storage, who, own, new Map());
  if (status === 'handed_over') {
    throw new HandoverError(409, 'ALREADY_HANDED_OVER', `"${topic.title}" was handed over already. It is the team's document now; you can delete your own line about it.`);
  }
  if (status === 'handed_over_removed') {
    throw new HandoverError(409, 'ALREADY_HANDED_OVER', `"${topic.title}" is no longer in ${topic.handedOver?.organismName ?? 'the shared place'}: the place or the document was removed, and the draft left your memory at the handover. You can delete your own line about it.`);
  }

  if (input.decision === 'keep') {
    await writeOwn(storage, own, { ...raw, status: 'kept', decidedAt: now, handedOver: null });
    emitChange('memory', caller.ownerGhii);
    await syncPlaces(storage, caller, touched);
    return { topic: slug, decision: 'keep', status: 'kept' };
  }

  // Hand over. Everything is checked before anything is written.
  if (!topic.markdown) throw new HandoverError(409, 'NO_DRAFT', `"${topic.title}" has no draft yet. Let your AI interview you about it first; there is nothing to hand over.`);
  const organismId = input.organismId ?? topic.place;
  if (!organismId) throw new HandoverError(400, 'PLACE_NEEDED', 'Choose the shared place this topic goes to.');
  const organism = await storage.getOrganism(organismId);
  const membership = organism ? await storage.getMembership(organism.id, caller.owner) : null;
  if (!organism || organism.archived || !membership || membership.status !== 'active') {
    throw new HandoverError(403, 'NOT_ORGANISM_MEMBER', 'You can hand a topic over only to a shared place you are an active member of.');
  }
  touched.add(organism.id);
  const fromName = (await storage.getGHIIByOwner(caller.owner))?.displayName || caller.owner;
  const { ws, wsName } = await ensureHandoverWorkspace(deps, organism, input.lang);
  const doc = await writeHandedOverDocument(deps, organism, ws, {
    from: caller.ownerGhii, fromName, topic: slug, title: topic.title, markdown: topic.markdown,
    ...(record.aiProvenanceId ? { aiProvenanceId: record.aiProvenanceId } : {}),
  }, input.lang);
  const handedOver: HandedOverRef = { organism: organism.id, organismName: organism.name, ws, wsName, id: doc.id, at: doc.at };
  try {
    // What stays with the person: the title and where it went. The text is the team's now.
    await writeOwn(storage, own, {
      type: topic.type, title: topic.title, summary: topic.summary, status: 'handed_over', place: organism.id,
      sources: topic.sources, interviewedAt: topic.interviewedAt, decidedAt: now, handedOver,
    });
  } catch (err) {
    // The person's record changed under the decision: the document just written is taken back.
    await storage.bulkDeleteMemory([{ ownerGaii: organismNamespace(organism.id), key: doc.key }]);
    throw err;
  }
  const own2 = await topicsOf(storage, caller.ownerGhii);
  await recordPerson(storage, organism.id, {
    ...who, name: fromName,
    waiting: own2.filter(o => o.topic.place === organism.id && isWaiting(o.topic)).length,
    added: { topic: slug, title: topic.title, id: doc.id, at: doc.at },
  });
  touched.delete(organism.id);
  await syncPlaces(storage, caller, touched);
  emitChange('memory', caller.ownerGhii);
  emitChange('organisms');
  return { topic: slug, decision: 'hand_over', status: 'handed_over', handed_over: handedOver };
}

/** A handed-over document as the team lists it. */
export interface HandedOverView { id: string; title: string; topic: string; from: string; from_name: string; at: string }

/** One person's handover as a lead or an operator sees it: counts, never a waiting topic's content. */
export interface PersonHandoverView {
  ghii: string;
  name: string;
  /** `open`: the account works. `closed`: deactivated, its memory kept. `gone`: erased. */
  account: 'open' | 'closed' | 'gone';
  closed_at: string | null;
  handed_over: number;
  waiting: number;
}

/** Accounts read at the same time, and topic records in one page of the node's list. */
const READ_AT_ONCE = 20;
const TOPIC_PAGE = 200;

/** Topics of these accounts that wait and name this organism, per account. Reads nobody else's. */
async function waitingOf(storage: Storage, organismId: string, ghiis: readonly string[]): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  for (let i = 0; i < ghiis.length; i += READ_AT_ONCE) {
    await Promise.all(ghiis.slice(i, i + READ_AT_ONCE).map(async ghii => {
      const n = (await topicsOf(storage, ghii)).filter(o => isWaiting(o.topic) && o.topic.place === organismId).length;
      if (n) out.set(ghii, n);
    }));
  }
  return out;
}

/** Every person's topics on the node, or one person's (`only`), one page in memory at a time. */
async function* everyTopic(deps: HandoverDeps, only?: string): AsyncGenerator<{ ghii: string; own: OwnTopic }> {
  const { storage, config } = deps;
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const { items } = await storage.listAllMemory({ prefix: TOPIC_PREFIX, limit: TOPIC_PAGE, ...(only ? { ownerPrefix: only } : {}), ...(after ? { after } : {}) });
    for (const record of items) {
      if (only && record.ownerGaii !== only) continue;
      // A topic is the person's own record: an agent's or an app's namespace holds none.
      if (record.ownerGaii.includes('#') || !record.ownerGaii.endsWith(`@${config.nodeId}`)) continue;
      const slug = topicSlugOf(record.key);
      const topic = slug ? parseTopic(record.value) : null;
      if (slug && topic) yield { ghii: record.ownerGaii, own: { slug, topic, record } };
    }
    const last = items.at(-1);
    if (!last || items.length < TOPIC_PAGE) return;
    after = { key: last.key, ownerGaii: last.ownerGaii };
  }
}

async function accountOf(storage: Storage, ghii: string): Promise<{ account: PersonHandoverView['account']; closed_at: string | null; name: string | null; since: string | null }> {
  const name = localAccountName(ghii);
  const owner = await storage.getOwner(name);
  if (!owner) return { account: 'gone', closed_at: null, name: null, since: null };
  const display = (await storage.getGHIIByOwner(name))?.displayName || null;
  const since = owner.createdAt ?? null;
  return owner.disabledAt ? { account: 'closed', closed_at: owner.disabledAt, name: display, since } : { account: 'open', closed_at: null, name: display, since };
}

/**
 * An organism's handover for one of its members. `lead` is present for an owner or admin of the
 * organism only. The caller of this function has established that `caller` is signed in. The refusal of
 * an agent the organism does not admit is here because this route is mounted before the organism routes,
 * whose shared check (routes/organisms.ts) it therefore does not pass.
 */
export async function placeHandover(deps: HandoverDeps, caller: { owner: string; principal: string; reader: ContentReader }, organismId: string): Promise<{
  organism: string;
  workspace: { ws: string; name: string } | null;
  documents: HandedOverView[];
  lead?: { people: PersonHandoverView[]; handed_over: number; waiting: number };
}> {
  const { storage, config } = deps;
  const organism = await storage.getOrganism(organismId);
  if (!organism) throw new HandoverError(404, 'NOT_FOUND', 'Organism not found');
  if (agentBarred(organism, caller.principal)) throw new HandoverError(403, 'AGENT_NOT_ADMITTED', agentBarredMessage(organism, caller.principal));
  const membership = await storage.getMembership(organism.id, caller.owner);
  if (!membership || membership.status !== 'active') throw new HandoverError(403, 'ACCESS_DENIED', 'Not an active member of this organism');
  const state = await readPlaceState(storage, organism.id);
  const all: HandedOverView[] = state.people
    .flatMap(p => p.topics.map(t => ({ id: t.id, title: t.title, topic: t.topic, from: p.ghii, from_name: p.name, at: t.at })))
    .sort((a, b) => b.at.localeCompare(a.at));
  // A title follows its document's label, as everywhere else a title is listed.
  const documents = await caller.reader.show(all, d => memoryTarget(organismNamespace(organism.id), `organism.${organism.id}.w.${state.ws}.${HANDOVER_SPACE}.${d.id}.latest`));
  const base = { organism: organism.id, workspace: state.ws ? { ws: state.ws, name: state.wsName ?? state.ws } : null, documents };
  if (membership.role !== 'creator' && membership.role !== 'admin') return base;

  // A person whose topics wait here but who is no active member and has no line is not this lead's to see.
  const here = `@${config.nodeId}`;
  const members = (await storage.listMembers(organism.id, { status: 'active' }))
    .map(m => (m.ghii.includes('@') ? m.ghii : m.ghii + here)).filter(g => g.endsWith(here));
  const waiting = await waitingOf(storage, organism.id, [...new Set([...state.people.map(p => p.ghii), ...members])]);
  const people: PersonHandoverView[] = [];
  const listed = new Set<string>();
  for (const line of state.people) {
    const acc = await accountOf(storage, line.ghii);
    const current = acc.account !== 'gone' && isLineOf(line, line.ghii, acc.since);
    if (current) listed.add(line.ghii);
    people.push({
      ghii: line.ghii, name: line.name, account: current ? acc.account : 'gone', closed_at: current ? acc.closed_at : null,
      handed_over: line.topics.length,
      // An erased account has no topics left: what it did not hand over is gone.
      waiting: current ? waiting.get(line.ghii) ?? 0 : 0,
    });
  }
  for (const ghii of new Set(members)) {
    const n = waiting.get(ghii);
    if (!n || listed.has(ghii)) continue;
    const acc = await accountOf(storage, ghii);
    if (acc.account !== 'gone') people.push({ ghii, name: acc.name ?? localAccountName(ghii), account: acc.account, closed_at: acc.closed_at, handed_over: 0, waiting: n });
  }
  people.sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
  return { ...base, lead: { people, handed_over: all.length, waiting: people.reduce((n, p) => n + p.waiting, 0) } };
}

/** One account's handover as the operator reads it. */
export interface OperatorHandoverView extends PersonHandoverView {
  owner: string;
  /** What was handed over and where: the titles are the team's documents by now. */
  topics: Array<{ title: string; organism: string; organism_name: string; at: string }>;
}

/**
 * Every account with a handover, or one account's (`owner`). The caller has established that an
 * operator asks. An account with no topic at all answers zeros, so a page can say "nothing started".
 */
export async function operatorHandover(deps: HandoverDeps, owner?: string): Promise<{ people: OperatorHandoverView[] }> {
  const { storage, config } = deps;
  type Counted = { acc: Awaited<ReturnType<typeof accountOf>>; topics: OperatorHandoverView['topics']; waiting: number };
  const byAccount = new Map<string, Counted>();
  const countedOf = async (ghii: string): Promise<Counted> => {
    const known = byAccount.get(ghii) ?? { acc: await accountOf(storage, ghii), topics: [], waiting: 0 };
    byAccount.set(ghii, known);
    return known;
  };
  const asked = owner ? `${owner}@${config.nodeId}` : undefined;
  if (asked) await countedOf(asked);
  const states = new Map<string, PlaceState>();
  // The drafts are read page by page, and only what is counted stays.
  for await (const { ghii, own: o } of everyTopic(deps, asked)) {
    const mine = await countedOf(ghii);
    if (mine.acc.account === 'gone') continue;
    const status = await countedStatus(storage, { ghii, since: mine.acc.since }, o, states);
    if (status === 'handed_over') mine.topics.push({ title: o.topic.title, organism: o.topic.handedOver!.organism, organism_name: o.topic.handedOver!.organismName, at: o.topic.handedOver!.at });
    else if (status === 'found' || status === 'draft') mine.waiting++;
  }
  const people: OperatorHandoverView[] = [];
  for (const [ghii, { acc, topics, waiting }] of byAccount) {
    if (acc.account === 'gone') continue;
    if (!owner && !topics.length && !waiting) continue;
    people.push({
      owner: localAccountName(ghii), ghii, name: acc.name ?? localAccountName(ghii), account: acc.account, closed_at: acc.closed_at,
      handed_over: topics.length, waiting, topics: topics.sort((a, b) => b.at.localeCompare(a.at)),
    });
  }
  people.sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
  return { people };
}
