/**
 * @file src/services/kyc/internal/card-screening.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Screening of one customer card: its subjects (the customer and each beneficial owner)
 *   against the lists, what the answer is, and which earlier decisions still hold. Pure: the caller reads
 *   the lists (screening/store.ts currentLists) and writes the version (cards.ts).
 *
 *   "CLEAR" MEANS COMPARED. A screening is `clear` only when every source the operator configured was
 *   read, none was too old, and every name could be compared. Otherwise it is `not-screened` and `gaps`
 *   says which list or name is missing and what to do; `not-screened` stops the onboarding (risk.ts).
 *   A hit that was found counts all the same, so an old list still gives `possible`.
 *
 *   A VERDICT BELONGS TO A PERSON. A person decided that this customer is not that listed one. The
 *   decision is carried over only for the same facts (personHash), wherever on the card the person now
 *   stands; another name, birth date or listed name is another question, and the hit is open again.
 *   A later screening that finds the birth date or the year equal where the decided hit did not is a new
 *   ground, and opens it too.
 *
 *   NOTHING DECIDED VANISHES. A confirmed hit that is no longer found (the card was renamed, the list
 *   changed) stays on the card, open, for a person to look at again. A hit of a source that cannot be
 *   read now stays as it was.
 * @structure subjectsOf · personHash · statusOf · screenCard · sameOutcome · samePerson
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial, taken out of cards.ts and corrected (security review portion 44: F-1b8b02d8e2,
 *     F-b9a5756897, F-fdaef7f706, F-dd539c5c20).
 */
import { createHash } from 'node:crypto';
import { MAX_DECIDED, MAX_HITS, type CustomerVersion, type Screening, type ScreeningGap, type ScreeningHit } from '../contract.js';
import { normaliseName, screenSubject, type Subject } from '../screening/internal/index.js';
import type { CurrentLists } from '../screening/store.js';

type Facts = Pick<CustomerVersion, 'kind' | 'name' | 'aliases' | 'birthDate' | 'country' | 'beneficialOwners'>;
interface CardSubject { key: ScreeningHit['subject']; subject: Subject }

/** The subjects a card screens: the customer and each beneficial owner. */
export function subjectsOf(v: Facts): CardSubject[] {
  const out: CardSubject[] = [
    { key: 'customer', subject: { kind: v.kind, name: v.name, aliases: v.aliases, birthDate: v.birthDate, country: v.country } },
  ];
  v.beneficialOwners.forEach((o, i) => out.push({ key: `owner:${i}`, subject: { kind: 'person', name: o.name, birthDate: o.birthDate, country: o.country } }));
  return out;
}

/** A name as the verdicts compare it: accents, case and punctuation aside, as samePerson does; one with no letter left as it is. */
const asCompared = (name: string): string => normaliseName(name) || name.trim();
/** Who was screened. */
const whoOf = (s: Subject): string => JSON.stringify([s.kind, asCompared(s.name), s.birthDate ?? '']);

/** Whom a verdict is about: who was screened, by which of the names, and which listed name. */
export function personHash(s: Subject, matchedName: string, listedName: string): string {
  return createHash('sha256')
    .update(JSON.stringify([whoOf(s), asCompared(matchedName), asCompared(listedName)])).digest('hex').slice(0, 24);
}

/** The reason of a confirmed hit that the screening does not find any more. */
const GONE = 'confirmed earlier, not found any more';
/** Grounds that a decision must have seen: when one is new, the decision is asked again. */
const STRONG = ['birth date equal', 'birth year equal'];

/** The answer of a screening, from its hits and its gaps. */
export function statusOf(s: Pick<Screening, 'hits' | 'gaps' | 'moreHits'>): Screening['status'] {
  if (s.hits.some(h => h.verdict === 'confirmed')) return 'confirmed';
  if (s.moreHits || s.hits.some(h => h.verdict === 'open')) return 'possible';
  return s.gaps?.length ? 'not-screened' : 'clear';
}

/**
 * The hits so far, each with the hash of the person it was decided for. A hit from before the hash gets it
 * from the facts it was found on, and `who` as well: that comparison picked the listed name another way, so
 * its decision holds for the same person and the same entry, whichever of the entry's names matches now, as
 * long as the card's name that matches was on the card then (`names`).
 */
function decidedHits(hits: ScreeningHit[], facts: CustomerVersion): Array<{ hit: ScreeningHit & { person: string }; who?: string; names?: Set<string> }> {
  const by = new Map(subjectsOf(facts).map(s => [s.key, s.subject]));
  return hits.map(h => {
    if (h.person !== undefined) return { hit: { ...h, person: h.person } };
    const subject = by.get(h.subject);
    if (!subject) return { hit: { ...h, person: '' } };
    return {
      hit: { ...h, person: personHash(subject, h.matchedName, h.listedName) }, who: whoOf(subject),
      names: new Set([subject.name, ...(subject.aliases ?? [])].map(asCompared)),
    };
  });
}

function nameGap(key: string, name: string): ScreeningGap {
  const what = key === 'customer'
    ? 'Write the name in Latin letters as an alias of the card (as in the passport), and the card is screened again.'
    : 'Write this beneficial owner\'s name in Latin letters (as in the passport), and the card is screened again.';
  return { kind: 'name-not-comparable', subject: key, name: name.slice(0, 300), text: `This name could not be compared with the sanctions lists, which write names in Latin letters. ${what}` };
}

/** The order in which hits are kept and shown: what a person must see first, a hit that was confirmed before the others that wait. */
const keepOrder = (h: ScreeningHit): number => (h.verdict === 'confirmed' ? 0 : h.verdict !== 'open' ? 3 : h.reasons.includes(GONE) ? 1 : 2);

/**
 * Screen a card's subjects.
 * @param v The version being built. Its own hits are the ones so far, with their decisions.
 * @param prev The version before it: the facts those hits were found on. The same one when only the lists changed.
 */
export function screenCard(v: CustomerVersion, prev: CustomerVersion, current: CurrentLists, at: string): Screening {
  const { lists } = current;
  const decided = decidedHits(v.screening.hits, prev);
  const subjects = subjectsOf(v);
  const gaps: ScreeningGap[] = [...current.gaps];
  const hits: ScreeningHit[] = [];
  const read = new Set<string>(lists.map(l => l.source));
  const carried = new Set<ScreeningHit>();

  for (const { key, subject } of lists.length ? subjects : []) {
    const r = screenSubject(subject, lists);
    if (!r.compared) gaps.push(nameGap(key, subject.name));
    for (const h of r.hits) {
      const id = h.id.slice(0, 120); const matchedName = h.matchedName.slice(0, 300); const listedName = h.listedName.slice(0, 300);
      const person = personHash(subject, matchedName, listedName);
      const reasons = h.reasons.slice(0, 12);
      const was = decided.find(({ hit: x, who, names }) => x.source === h.source && x.id === id
        && (x.person === person || (who === whoOf(subject) && !!names?.has(asCompared(matchedName))))
        && !STRONG.some(g => reasons.includes(g) && !x.reasons.includes(g)))?.hit;
      if (was) carried.add(was);
      hits.push({
        source: h.source, id, kind: h.kind, matchedName, listedName, score: h.score, reasons, programme: h.programme.slice(0, 300), subject: key, person,
        verdict: was?.verdict ?? 'open', decidedBy: was?.decidedBy, decidedAt: was?.decidedAt, note: was?.note,
      });
    }
  }

  for (const { hit: h } of decided) {
    if (carried.has(h) || hits.some(x => x.source === h.source && x.id === h.id && x.subject === h.subject)) continue;
    // A source that is not read now said this earlier. It stands while the person is still on the card.
    if (!read.has(h.source)) {
      const now = subjects.find(s => personHash(s.subject, h.matchedName, h.listedName) === h.person);
      if (now) hits.push({ ...h, subject: now.key });
      if (now || h.verdict !== 'confirmed') continue;
    }
    // Asked once already: it waits, or carries the answer.
    if (h.reasons.includes(GONE)) { hits.push(h); continue; }
    if (h.verdict !== 'confirmed') continue;
    hits.push({
      ...h, subject: subjects.some(s => s.key === h.subject) ? h.subject : 'customer', reasons: [...h.reasons.slice(0, 11), GONE], verdict: 'open',
      decidedBy: undefined, decidedAt: undefined, note: `Confirmed by ${h.decidedBy ?? 'a person'}${h.decidedAt ? ` on ${h.decidedAt.slice(0, 10)}` : ''}: ${h.note ?? ''}`.slice(0, 1000),
    });
  }

  hits.sort((a, b) => keepOrder(a) - keepOrder(b) || b.score - a.score);
  // Every decision stays, and beside them as many open hits as a version holds: when one is decided, the
  // next open one takes its place, so a card with many hits can be cleared hit by hit.
  const open = hits.filter(h => h.verdict === 'open').slice(0, MAX_HITS);
  const stored = hits.filter(h => h.verdict !== 'open' || open.includes(h)).slice(0, MAX_HITS + MAX_DECIDED);
  const out: Omit<Screening, 'status'> = {
    lists: Object.fromEntries(lists.map(l => [l.source, l.version])), hits: stored,
    ...(lists.length ? { screenedAt: at, listDates: Object.fromEntries(lists.filter(l => l.fetchedAt).map(l => [l.source, l.fetchedAt!])) } : {}),
    ...(hits.length > stored.length ? { moreHits: hits.length - stored.length } : {}),
    ...(gaps.length ? { gaps: gaps.slice(0, 60) } : {}),
  };
  // With no list at all nothing was compared, whatever the reason.
  const status = statusOf(out);
  return { ...out, status: status === 'clear' && lists.length === 0 ? 'not-screened' : status };
}

/** Whether two screenings say the same, so that no new version is needed (the times and the lists' versions aside). */
export function sameOutcome(a: Screening, b: Screening): boolean {
  const say = (s: Screening) => JSON.stringify([
    s.status, s.moreHits ?? 0, s.hits.map(h => `${h.source}|${h.id}|${h.subject}|${h.matchedName}|${h.listedName}|${h.verdict}`).sort(),
    (s.gaps ?? []).map(g => `${g.kind}|${g.source ?? ''}|${g.subject ?? ''}`).sort(),
  ]);
  return say(a) === say(b);
}

/**
 * Whether the card still speaks of the same customer: the kind, the name (accents, case and
 * punctuation aside), and a birth date or business id that was there and is another one now. A birth
 * date or a business id that is filled in later is more detail, no other person.
 */
export function samePerson(a: CustomerVersion, b: CustomerVersion): boolean {
  const kept = (was?: string, is?: string): boolean => !was?.trim() || was.trim() === (is ?? '').trim();
  return a.kind === b.kind && normaliseName(a.name) === normaliseName(b.name) && kept(a.birthDate, b.birthDate) && kept(a.businessId, b.businessId);
}
