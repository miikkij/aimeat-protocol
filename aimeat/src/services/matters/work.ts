/**
 * @file src/services/matters/work.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Work one person hands to another as a shared matter: what the sender sees before it
 *   goes, what goes with it, and what a team sees of all of it.
 *
 *   A HANDOVER IS A PROPOSAL WITH `work`. The sender's yes is their sign-off: they stand behind the
 *   work and say in a sentence or two what it rests on. The receiver's yes takes the work forward, and
 *   a return names the reason. The revision, the hash, the copy both keep, the permissions and the
 *   erasure are the ones every matter has (actions.ts, store.ts).
 *
 *   THE SENDER SEES IT FIRST. Work starts as a `draft`, which only the sender's side reads. Its
 *   `claims` list what the work says, each with its source; one with no source is the sender's own
 *   word, and it is shown to both people. The sender's AI makes the list: the node reads no text here.
 *
 *   WHAT A TEAM SEES. Counts of the last DIGEST_DAYS days between its members: handed over, taken
 *   forward, returned, waiting, and the reasons of the returns. No name, no title, nothing about how
 *   much an AI did, and no numbers at all before there are DIGEST_MIN_WORKS from DIGEST_MIN_PEOPLE
 *   different senders, because a count of two is a statement about a person.
 * @structure workOf(raw) · readyToSend(work) · workWords(work) · whyOf(raw) · TeamWorkDigest ·
 *   teamWorkDigest(storage, people)
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { Storage } from '../../storage/interface.js';
import { RETURN_WHYS, type ReturnWhy } from '../../models/matter-schemas.js';
import { startedBy } from './store.js';
import { MatterRefusal, text, type Matter, type MatterWork } from './types.js';

const MAX_WORK_TEXT = 40_000;
const MAX_REFS = 10;
const MAX_CLAIMS = 60;
const MAX_RESTS_ON = 800;

const listOf = (raw: unknown, field: string, max: number): unknown[] => {
  const list = Array.isArray(raw) ? raw : [];
  if (list.length > max) throw new MatterRefusal(400, 'INVALID_INPUT', `${field}: at most ${max}.`);
  return list;
};

export function workOf(raw: unknown): MatterWork {
  const w = (raw && typeof raw === 'object' && !Array.isArray(raw) ? raw : {}) as Record<string, unknown>;
  const body = text(w.text, 'work.text', MAX_WORK_TEXT);
  const refs = listOf(w.refs, 'work.refs', MAX_REFS).map((r, i) => text(r, `work.refs[${i}]`, 1000, true));
  if (!body && !refs.length) throw new MatterRefusal(400, 'INVALID_INPUT', 'work needs the work itself: its words in `text`, or where it is in `refs`.');
  const claims = listOf(w.claims, 'work.claims', MAX_CLAIMS).map((r, i) => {
    const c = (r && typeof r === 'object' ? r : { text: r }) as Record<string, unknown>;
    const source = text(c.source, `work.claims[${i}].source`, 500);
    return { text: text(c.text, `work.claims[${i}].text`, 600, true), ...(source ? { source } : {}) };
  });
  return { ...(body ? { text: body } : {}), refs, claims, rests_on: text(w.rests_on, 'work.rests_on', MAX_RESTS_ON) };
}

/** Work goes to the other person only with the sender's own word on what it rests on. */
export function readyToSend(w: MatterWork): void {
  if (!w.rests_on) {
    throw new MatterRefusal(400, 'RESTS_ON_NEEDED', 'work.rests_on is needed before the work is sent: one or two sentences, in the owner\'s own words, on what it rests on. Show the owner the claims that have no source and ask them.');
  }
}

/** The kind of reason a return names; `other` when it names none. */
export function whyOf(raw: unknown): ReturnWhy {
  if (raw === undefined) return 'other';
  const why = RETURN_WHYS.find(w => w === raw);
  if (!why) throw new MatterRefusal(400, 'INVALID_INPUT', `why is one of ${RETURN_WHYS.join(', ')}.`);
  return why;
}

/** Every word of the work, for the check an AI reader gets of what another person wrote. */
export const workWords = (w: MatterWork): string[] =>
  [w.text ?? '', ...w.refs, w.rests_on, ...w.claims.flatMap(c => [c.text, c.source ?? ''])].filter(Boolean);

export const DIGEST_DAYS = 30;
export const DIGEST_MIN_WORKS = 5;
export const DIGEST_MIN_PEOPLE = 3;
const READ_AT_ONCE = 20;

export interface TeamWorkDigest {
  days: number;
  handed: number;
  taken: number;
  returned: number;
  waiting: number;
  /** Why work was returned, the most common first. */
  reasons: Array<{ why: ReturnWhy; n: number }>;
}

/** The team's counts, or null when there are too few to say anything about a team rather than a person. */
export async function teamWorkDigest(storage: Storage, people: readonly string[], now = Date.now()): Promise<TeamWorkDigest | null> {
  const inTeam = new Set(people);
  const since = now - DIGEST_DAYS * 86_400_000;
  const works: Matter[] = [];
  for (let i = 0; i < people.length; i += READ_AT_ONCE) {
    const read = await Promise.all(people.slice(i, i + READ_AT_ONCE).map(p => startedBy(storage, p)));
    works.push(...read.flat().filter(m => m.sent_at && Date.parse(m.sent_at) >= since && m.people.every(p => inTeam.has(p.ghii))));
  }
  if (works.length < DIGEST_MIN_WORKS || new Set(works.map(m => m.people[0].ghii)).size < DIGEST_MIN_PEOPLE) return null;
  const why = new Map<ReturnWhy, number>();
  for (const r of works.flatMap(m => m.returns ?? [])) why.set(r.why, (why.get(r.why) ?? 0) + 1);
  return {
    days: DIGEST_DAYS, handed: works.length,
    taken: works.filter(m => m.agreement?.work).length,
    returned: works.filter(m => m.returns?.length).length,
    waiting: works.filter(m => m.state === 'open' && m.proposal?.work && !m.proposal.returned).length,
    reasons: [...why].map(([w, n]) => ({ why: w, n })).sort((a, b) => b.n - a.n),
  };
}
