/**
 * @file src/services/handover/topics.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A handover as its three readers see it, and the person's decision on one topic.
 *
 *   THE PERSON (listOwnTopics, decideTopic). Their topics are the `handover.<topic>` records under
 *   their own account (services/handover/contract.ts). The decision is theirs alone:
 *   - hand over: the draft becomes the organism's document (services/handover/place.ts), and the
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
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 *   v1.1.0 — 2026-12-07 — `handed_over_removed`: a handed-over topic whose place or document was deleted
 *     no longer reads as waiting ("no draft yet") to the person, the lead or the operator.
 */
import type { MemoryRecord, OrganismRecord, Storage } from '../../storage/interface.js';
import type { Locale } from '../../i18n.js';
import { localAccountName } from '../../utils/gaii.js';
import { emitChange } from '../event-bus.js';
import { organismNamespace } from '../organism/own-namespace.js';
import {
  HandoverError, TOPIC_PREFIX, isWaiting, parseTopic, topicKey, topicSlugOf,
  type HandedOverRef, type HandoverTopic, type PlaceState, type TopicStatus,
} from './contract.js';
import { ensureHandoverWorkspace, readPlaceState, recordPerson, writeHandedOverDocument, type HandoverDeps } from './place.js';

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

/** Did the organism's own state record this person's topic as handed over? */
function confirmed(state: PlaceState, ghii: string, slug: string): boolean {
  return !!state.people.find(p => p.ghii === ghii)?.topics.some(t => t.topic === slug);
}

/**
 * The status that counts: `handed_over` only when the organism's state says so, and
 * `handed_over_removed` when the record went there, kept no draft, and the organism no longer lists it.
 */
async function countedStatus(storage: Storage, ghii: string, own: OwnTopic, states: Map<string, PlaceState>): Promise<TopicViewStatus> {
  if (own.topic.status !== 'handed_over') return own.topic.status;
  const org = own.topic.handedOver?.organism;
  if (!org) return own.topic.markdown ? 'draft' : 'found';
  if (!states.has(org)) states.set(org, await readPlaceState(storage, org));
  if (confirmed(states.get(org)!, ghii, own.slug)) return 'handed_over';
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

/** Write the person's line into the state of every organism their topics name. */
async function syncPlaces(storage: Storage, caller: HandoverCaller, organismIds: Iterable<string>): Promise<void> {
  const own = await topicsOf(storage, caller.ownerGhii);
  const name = (await storage.getGHIIByOwner(caller.owner))?.displayName || caller.owner;
  for (const id of new Set(organismIds)) {
    const waiting = own.filter(o => o.topic.place === id && isWaiting(o.topic)).length;
    await recordPerson(storage, id, { ghii: caller.ownerGhii, name, waiting });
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
  const states = new Map<string, PlaceState>();
  const topics: TopicView[] = [];
  for (const o of own) {
    const status = await countedStatus(storage, caller.ownerGhii, o, states);
    const went = status === 'handed_over' || status === 'handed_over_removed';
    const placeId = went ? o.topic.handedOver!.organism : o.topic.place;
    topics.push({
      topic: o.slug, title: o.topic.title, summary: o.topic.summary, status,
      place: placeId ? { id: placeId, name: nameOf.get(placeId) ?? o.topic.handedOver?.organismName ?? placeId } : null,
      markdown: went ? null : o.topic.markdown,
      interviewed_at: o.topic.interviewedAt, decided_at: o.topic.decidedAt,
      handed_over: went ? o.topic.handedOver : null,
      updated_at: String(o.record.updatedAt),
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
}

/** The person's record after a decision, written on the version that was read. */
async function writeOwn(storage: Storage, own: OwnTopic, value: Record<string, unknown>): Promise<void> {
  const now = new Date().toISOString();
  const stored = await storage.setMemoryIfVersion({ ...own.record, value, version: own.record.version + 1, updatedAt: now }, own.record.version);
  if (!stored) throw new HandoverError(409, 'INVALID_INPUT', 'This topic changed while you decided. Open it again and decide on what it says now.');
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

  const status = await countedStatus(storage, caller.ownerGhii, own, new Map());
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
    ghii: caller.ownerGhii, name: fromName,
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

/** Topics that wait, per account, optionally only those naming one organism. One read of the node's topic records. */
async function waitingByAccount(deps: HandoverDeps, organismId?: string): Promise<Map<string, number>> {
  const { storage, config } = deps;
  const out = new Map<string, number>();
  const { items } = await storage.listAllMemory({ prefix: TOPIC_PREFIX, limit: 5000 });
  for (const r of items) {
    // A topic is the person's own record: an agent's or an app's namespace holds none.
    if (r.ownerGaii.includes('#') || !r.ownerGaii.endsWith(`@${config.nodeId}`)) continue;
    const topic = topicSlugOf(r.key) ? parseTopic(r.value) : null;
    if (!topic || !isWaiting(topic)) continue;
    if (organismId && topic.place !== organismId) continue;
    out.set(r.ownerGaii, (out.get(r.ownerGaii) ?? 0) + 1);
  }
  return out;
}

async function accountOf(storage: Storage, ghii: string): Promise<{ account: PersonHandoverView['account']; closed_at: string | null; name: string | null }> {
  const name = localAccountName(ghii);
  const owner = await storage.getOwner(name);
  if (!owner) return { account: 'gone', closed_at: null, name: null };
  const display = (await storage.getGHIIByOwner(name))?.displayName || null;
  return owner.disabledAt ? { account: 'closed', closed_at: owner.disabledAt, name: display } : { account: 'open', closed_at: null, name: display };
}

/**
 * An organism's handover for one of its members. `lead` is present for an owner or admin of the
 * organism only. The caller of this function has established that `caller` is signed in.
 */
export async function placeHandover(deps: HandoverDeps, caller: { owner: string }, organismId: string): Promise<{
  organism: string;
  workspace: { ws: string; name: string } | null;
  documents: HandedOverView[];
  lead?: { people: PersonHandoverView[]; handed_over: number; waiting: number };
}> {
  const { storage } = deps;
  const organism = await storage.getOrganism(organismId);
  if (!organism) throw new HandoverError(404, 'NOT_FOUND', 'Organism not found');
  const membership = await storage.getMembership(organism.id, caller.owner);
  if (!membership || membership.status !== 'active') throw new HandoverError(403, 'ACCESS_DENIED', 'Not an active member of this organism');
  const state = await readPlaceState(storage, organism.id);
  const documents: HandedOverView[] = state.people
    .flatMap(p => p.topics.map(t => ({ id: t.id, title: t.title, topic: t.topic, from: p.ghii, from_name: p.name, at: t.at })))
    .sort((a, b) => b.at.localeCompare(a.at));
  const base = { organism: organism.id, workspace: state.ws ? { ws: state.ws, name: state.wsName ?? state.ws } : null, documents };
  if (membership.role !== 'creator' && membership.role !== 'admin') return base;

  const waiting = await waitingByAccount(deps, organism.id);
  const ghiis = new Set<string>([...state.people.map(p => p.ghii), ...waiting.keys()]);
  const people: PersonHandoverView[] = [];
  for (const ghii of ghiis) {
    const stored = state.people.find(p => p.ghii === ghii);
    const acc = await accountOf(storage, ghii);
    // A person whose topics wait here but who is no member of this organism is not this lead's to see.
    if (!stored && !(await storage.getMembership(organism.id, localAccountName(ghii)))) continue;
    people.push({
      ghii, name: stored?.name ?? acc.name ?? localAccountName(ghii), account: acc.account, closed_at: acc.closed_at,
      handed_over: stored?.topics.length ?? 0,
      // An erased account has no topics left: what it did not hand over is gone.
      waiting: acc.account === 'gone' ? 0 : waiting.get(ghii) ?? 0,
    });
  }
  people.sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
  return { ...base, lead: { people, handed_over: documents.length, waiting: people.reduce((n, p) => n + p.waiting, 0) } };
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
  const { items } = await storage.listAllMemory({ prefix: TOPIC_PREFIX, limit: 5000 });
  const byAccount = new Map<string, OwnTopic[]>();
  for (const record of items) {
    if (record.ownerGaii.includes('#') || !record.ownerGaii.endsWith(`@${config.nodeId}`)) continue;
    const slug = topicSlugOf(record.key);
    const topic = slug ? parseTopic(record.value) : null;
    if (!slug || !topic) continue;
    byAccount.set(record.ownerGaii, [...(byAccount.get(record.ownerGaii) ?? []), { slug, topic, record }]);
  }
  if (owner) {
    const ghii = `${owner}@${config.nodeId}`;
    for (const key of [...byAccount.keys()]) if (key !== ghii) byAccount.delete(key);
    if (!byAccount.has(ghii)) byAccount.set(ghii, []);
  }
  const states = new Map<string, PlaceState>();
  const people: OperatorHandoverView[] = [];
  for (const [ghii, own] of byAccount) {
    const acc = await accountOf(storage, ghii);
    if (acc.account === 'gone') continue;
    const topics: OperatorHandoverView['topics'] = [];
    let waiting = 0;
    for (const o of own) {
      const status = await countedStatus(storage, ghii, o, states);
      if (status === 'handed_over') topics.push({ title: o.topic.title, organism: o.topic.handedOver!.organism, organism_name: o.topic.handedOver!.organismName, at: o.topic.handedOver!.at });
      else if (status === 'found' || status === 'draft') waiting++;
    }
    if (!owner && !topics.length && !waiting) continue;
    people.push({
      owner: localAccountName(ghii), ghii, name: acc.name ?? localAccountName(ghii), account: acc.account, closed_at: acc.closed_at,
      handed_over: topics.length, waiting, topics: topics.sort((a, b) => b.at.localeCompare(a.at)),
    });
  }
  people.sort((a, b) => b.waiting - a.waiting || a.name.localeCompare(b.name));
  return { people };
}
