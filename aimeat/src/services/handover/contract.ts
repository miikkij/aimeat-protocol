/**
 * @file src/services/handover/contract.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shapes and keys of a handover: what a leaving person hands to a team (an
 *   organism) and what stays theirs.
 *
 *   THE PERSON'S SIDE. One memory record per topic under the person's own account,
 *   `handover.<topic>`, visibility `owner`: the topic the person's AI found, the draft it wrote from
 *   the interview, and the person's decision. The built-in skill `aimeat-handover`
 *   (data/builtin-skills.handover.ts) writes these with the ordinary memory tool. Nobody but the
 *   account reads them; the account's erasure deletes them with the rest of its memory.
 *
 *   THE TEAM'S SIDE. A handed-over topic is a document the ORGANISM holds (services/organism/
 *   own-namespace.ts), in a workspace the organism holds too, and one state record,
 *   `organism.<id>.meta.handover`, in the same namespace. services/handover/internal/place.ts writes all three.
 * @structure TOPIC_PREFIX · TOPIC_TYPE · TopicStatus · HandoverTopic · topicKey · topicSlugOf ·
 *   parseTopic · isWaiting · STATE_TYPE · PlaceState · PlacePerson · isLineOf · HandedOverRef · HandoverError
 * @usage const topic = parseTopic(record.value);
 * @version-history
 *   v1.0.1 — 2026-12-26 — isLineOf: a line in an organism's state belongs to the account it was written for,
 *     also when another person has the name later. Two more refusals: CLASSIFIED and AGENT_NOT_ADMITTED.
 *   v1.0.0 — 2026-12-05 — Initial (NextGen 2026-12, feature 18: handing knowledge over to a team).
 */

/** The key prefix of a person's handover topics. */
export const TOPIC_PREFIX = 'handover.';
/** The `type` a topic record carries; a record under the prefix without it is not a topic. */
export const TOPIC_TYPE = 'aimeat.handover/v1';
/** The `type` of the organism's state record. */
export const STATE_TYPE = 'aimeat.handover-state/v1';
/** The document space of the organism's handover workspace. */
export const HANDOVER_SPACE = 'shared.handover';

/**
 * Where a topic stands. `found`: the AI named the topic and has not written a draft. `draft`: a draft
 * waits for the person's decision. `kept`: the person keeps it. `handed_over`: the draft became the
 * organism's document, and this record is what is left of it on the person's side.
 */
export type TopicStatus = 'found' | 'draft' | 'kept' | 'handed_over';
const STATUSES: readonly TopicStatus[] = ['found', 'draft', 'kept', 'handed_over'];

/** Where a handed-over topic went. */
export interface HandedOverRef {
  organism: string;
  organismName: string;
  ws: string;
  wsName: string;
  /** The document's id in the workspace's handover space. */
  id: string;
  at: string;
}

/** A topic as the person's record holds it. Fields the skill adds beyond these are kept untouched. */
export interface HandoverTopic {
  type: typeof TOPIC_TYPE;
  title: string;
  /** One line: what the team gets from this topic. */
  summary: string;
  status: TopicStatus;
  /** The organism the topic would go to, when the AI or the person named one. */
  place: string | null;
  /** The draft the team would read, as Markdown. Absent until the interview produced one. */
  markdown: string | null;
  /** Where the AI found the topic: `context:<slug>`, `organism:<id>`, `help:<question id>`. */
  sources: string[];
  interviewedAt: string | null;
  decidedAt: string | null;
  handedOver: HandedOverRef | null;
}

const TOPIC_SLUG = /^[a-z0-9][a-z0-9-]{0,63}$/;

/** The memory key of a topic. */
export function topicKey(topic: string): string {
  return `${TOPIC_PREFIX}${topic}`;
}

/** The topic a memory key names, or null when the key is not one topic's key. */
export function topicSlugOf(key: string): string | null {
  if (!key.startsWith(TOPIC_PREFIX)) return null;
  const slug = key.slice(TOPIC_PREFIX.length);
  return TOPIC_SLUG.test(slug) ? slug : null;
}

const text = (v: unknown, max: number): string | null => (typeof v === 'string' && v.trim() ? v.trim().slice(0, max) : null);

/** Read a stored value as a topic; null for anything that is not one. */
export function parseTopic(value: unknown): HandoverTopic | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const v = value as Record<string, unknown>;
  if (v.type !== TOPIC_TYPE) return null;
  const title = text(v.title, 200);
  if (!title) return null;
  const status = STATUSES.includes(v.status as TopicStatus) ? v.status as TopicStatus : 'found';
  const markdown = typeof v.markdown === 'string' && v.markdown.trim() ? v.markdown : null;
  const ho = v.handedOver && typeof v.handedOver === 'object' ? v.handedOver as Record<string, unknown> : null;
  const handedOver: HandedOverRef | null = ho && typeof ho.organism === 'string' && typeof ho.id === 'string' && typeof ho.ws === 'string'
    ? { organism: ho.organism, organismName: text(ho.organismName, 200) ?? ho.organism, ws: ho.ws, wsName: text(ho.wsName, 200) ?? ho.ws, id: ho.id, at: text(ho.at, 40) ?? '' }
    : null;
  return {
    type: TOPIC_TYPE, title, summary: text(v.summary, 500) ?? '',
    // A record that says `draft` without a draft is a topic the interview has not reached.
    status: status === 'draft' && !markdown ? 'found' : status,
    place: text(v.place, 128), markdown,
    sources: Array.isArray(v.sources) ? v.sources.filter((s): s is string => typeof s === 'string').slice(0, 20) : [],
    interviewedAt: text(v.interviewedAt, 40), decidedAt: text(v.decidedAt, 40), handedOver,
  };
}

/**
 * Is this memory record a person's handover topic? The operator's read of other people's memory
 * (routes/admin/memory.ts) asks it: a topic is the person's alone until they hand it over, so that
 * read neither opens one nor searches inside one.
 */
export function isTopicRecord(key: string, value: unknown): boolean {
  return topicSlugOf(key) !== null && parseTopic(value) !== null;
}

/** Does the topic still wait for the person's decision? */
export function isWaiting(topic: HandoverTopic): boolean {
  return topic.status === 'found' || topic.status === 'draft';
}

/** One person's line in an organism's state record. */
export interface PlacePerson {
  ghii: string;
  /** The person's display name when they handed over; it stays after the account is gone. */
  name: string;
  topics: Array<{ topic: string; title: string; id: string; at: string }>;
  /** How many of the person's topics named this organism and waited, when they last acted. */
  waiting: number;
  updatedAt: string;
}

/**
 * Is this line the one of the account that has the name `ghii` now, registered at `since`? A name is free
 * again after an erasure, and a line last written before the registration is about the former person. A
 * missing time answers true, as services/account/instance.ts does.
 */
export function isLineOf(line: PlacePerson, ghii: string, since: string | null | undefined): boolean {
  return line.ghii === ghii && !(Date.parse(line.updatedAt) < Date.parse(since ?? ''));
}

/** The organism's handover state: which workspace holds the documents, and who handed over what. */
export interface PlaceState {
  type: typeof STATE_TYPE;
  ws: string | null;
  wsName: string | null;
  people: PlacePerson[];
}

/** Read a stored value as the organism's state; an empty state for anything else. */
export function parsePlaceState(value: unknown): PlaceState {
  const v = value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
  const people = Array.isArray(v.people) ? v.people.flatMap((raw): PlacePerson[] => {
    const p = raw && typeof raw === 'object' ? raw as Record<string, unknown> : null;
    if (!p || typeof p.ghii !== 'string') return [];
    const topics = Array.isArray(p.topics) ? p.topics.flatMap((t) => {
      const o = t && typeof t === 'object' ? t as Record<string, unknown> : null;
      return o && typeof o.topic === 'string' && typeof o.id === 'string'
        ? [{ topic: o.topic, title: text(o.title, 200) ?? o.topic, id: o.id, at: text(o.at, 40) ?? '' }] : [];
    }) : [];
    return [{ ghii: p.ghii, name: text(p.name, 200) ?? p.ghii, topics, waiting: typeof p.waiting === 'number' ? p.waiting : 0, updatedAt: text(p.updatedAt, 40) ?? '' }];
  }) : [];
  return { type: STATE_TYPE, ws: text(v.ws, 64), wsName: text(v.wsName, 200), people };
}

/** A refusal with the status and code every door answers with. */
export class HandoverError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: 'NOT_FOUND' | 'INVALID_INPUT' | 'ACCESS_DENIED' | 'NOT_ORGANISM_MEMBER' | 'NO_DRAFT' | 'ALREADY_HANDED_OVER' | 'PLACE_NEEDED' | 'CLASSIFIED' | 'AGENT_NOT_ADMITTED',
    message: string,
  ) {
    super(message);
    this.name = 'HandoverError';
  }
}
