/**
 * @file src/services/compliance/internal/doc-stamps.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the node itself says about an entry of a compliance document: who wrote it and when,
 *   whether the node wrote it, and who sent an answer whose source the node cannot confirm. Decided here
 *   from the stored entry and the caller, never taken from the request, for every write of a document
 *   (docs.ts, docs-ops.ts) and of the AI use-case register (register.ts, usecase-write.ts,
 *   usecase-patch.ts). Security review portion 52.
 *
 *   THE STAMP (`updatedAt`, `updatedBy`) moves only with the content. A whole write sends every entry
 *   back; the ones that say the same as the stored ones keep the writer and the time they have.
 *
 *   `auto` ON A DATA SUBJECT REQUEST says that the node carried it out and logged it. Only
 *   docs.ts appendRequest sets it. It stays while the facts the node wrote stay, whoever adds a note,
 *   and goes when one of them changes, because the entry is then a person's.
 *
 *   `answerSentBy` BESIDE `answerSources`. The caller says where an answer came from: a person, an AI,
 *   the node's own records. An agent may pass on what its person said, so the word is kept as sent. For
 *   a new or changed answer the node adds who sent it when it cannot confirm the word: `human` from
 *   something that acts for a person, and `evidence` or `maker` with a value the node's own draft does
 *   not hold. No mark means that the node confirmed the word or that the person gave it themselves.
 * @structure Entry · DocVersionConflict · sameContent() · stampChanged() · stampOne() · keepAuto() · AnswerSender · markSenders()
 * @usage items = stampChanged(stored.items, incoming.items, 'alice@node', new Date().toISOString());
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52: F-67e7586eb4, F-cc64fdb73d, F-816947c890, F-fdc741c9cb).
 */
import { stableStringify } from '../../../utils/stable-json.js';

export type Entry = Record<string, unknown>;

/**
 * Another writer stored the record after the caller read it, so a write that names the version it read
 * is refused: the version and the value as they are now.
 */
export class DocVersionConflict extends Error {
  constructor(public version: number, public doc: unknown) { super('The document changed after it was read.'); this.name = 'DocVersionConflict'; }
}

const withoutStamps = ({ updatedAt: _at, updatedBy: _by, ...rest }: Entry): Entry => rest;
const withoutAuto = ({ auto: _auto, ...rest }: Entry): Entry => rest;

/** Do two entries say the same, what the node itself adds apart: the stamps, and who confirmed a container (domain-floor.ts)? */
export function sameContent(a: Entry, b: Entry): boolean {
  const bare = (e: Entry): string => {
    const rest = withoutStamps(e);
    return stableStringify(Array.isArray(rest.containers) ? { ...rest, containers: rest.containers.map(({ confirmed: _c, ...c }: Entry) => c) } : rest);
  };
  return bare(a) === bare(b);
}

/** One entry as it is stored: the stored stamp when nothing changed, else the writer and the time. */
export function stampOne<T extends Entry>(stored: Entry | undefined, incoming: T, by: string, now: string): T {
  if (stored && sameContent(stored, incoming)) {
    return {
      ...withoutStamps(incoming), ...(stored.updatedAt !== undefined ? { updatedAt: stored.updatedAt } : {}), ...(stored.updatedBy !== undefined ? { updatedBy: stored.updatedBy } : {}),
    } as unknown as T;
  }
  return { ...incoming, updatedAt: now, updatedBy: by };
}

/** Every entry of a whole write, each stamped by comparison with the stored entry of the same id. */
export function stampChanged<T extends Entry>(stored: readonly Entry[], incoming: readonly T[], by: string, now: string): T[] {
  const byId = new Map(stored.map(e => [e.id, e]));
  return incoming.map(e => stampOne(byId.get(e.id), e, by, now));
}

/** What the node wrote in an entry of its own. Another value makes the entry a person's. */
const AUTO_FACTS = ['kind', 'subject', 'receivedAt', 'status', 'closedAt', 'channel'] as const;

/** A data subject request with `auto` as the node decides it (see the file header). */
export function keepAuto<T extends Entry>(stored: Entry | undefined, incoming: T): T {
  const own = stored?.auto === true && AUTO_FACTS.every(k => stored[k] === incoming[k]);
  if (own) return incoming.auto === true ? incoming : { ...incoming, auto: true };
  return incoming.auto === undefined ? incoming : withoutAuto(incoming) as T;
}

export interface AnswerSender {
  /** The principal that sends the answers. */
  by: string;
  /** True when it acts for a person (an agent, an app); false for the person signed in themselves. */
  forSomeone: boolean;
  /** The answers this call names one by one or takes over: a person who gives one again makes it their own statement. */
  touched?: ReadonlySet<string>;
}

type AnswerMap = Record<string, unknown>;

/**
 * Who sent each answer whose source the node cannot confirm, as an entry stores it: null when there
 * is none. `proven` says whether the node's own reading holds this value for this answer.
 */
export function markSenders(
  stored: { answers: AnswerMap; sources: AnswerMap; sentBy: AnswerMap },
  incoming: { answers: AnswerMap; sources: AnswerMap },
  sender: AnswerSender, proven: (key: string, value: unknown, word: string) => boolean,
): Record<string, string> | null {
  const out: Record<string, string> = {};
  for (const [key, word] of Object.entries(incoming.sources)) {
    const value = incoming.answers[key];
    if (value === undefined) continue;
    const same = stored.sources[key] === word && stableStringify(stored.answers[key]) === stableStringify(value);
    if (same && !(sender.touched?.has(key) && !sender.forSomeone)) {
      if (typeof stored.sentBy[key] === 'string') out[key] = stored.sentBy[key];
      continue;
    }
    if (word === 'human' ? sender.forSomeone : (word === 'evidence' || word === 'maker') && !proven(key, value, word)) out[key] = sender.by;
  }
  return Object.keys(out).length ? out : null;
}

/** Is there an answer that is new or changed and whose source word only the node's own reading can confirm? */
export function needsProof(stored: { answers: AnswerMap; sources: AnswerMap }, incoming: { answers: AnswerMap; sources: AnswerMap }): boolean {
  return Object.entries(incoming.sources).some(([key, word]) => (word === 'evidence' || word === 'maker') && incoming.answers[key] !== undefined
    && !(stored.sources[key] === word && stableStringify(stored.answers[key]) === stableStringify(incoming.answers[key])));
}
