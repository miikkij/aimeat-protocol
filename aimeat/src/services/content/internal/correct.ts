/**
 * @file src/services/content/internal/correct.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A person, or their AI, corrects what the pipeline concluded about one item (Jouni,
 *   2026-10-21: "että voisin vaikuttaa siihen itse sen jälkeen, tai tekoälyllä vaikuttaa siihen ja
 *   korjata jos se on väärin"):
 *
 *   - THE CLASSES. `classes` is the item's whole list as the person says it is. A class the model
 *     gave and the person keeps stays as it was; a class the person adds is theirs (by 'owner',
 *     certainty 1); a class left out goes, and its extracted entity with it. The decision that the
 *     model made is then reviewed on the decision record (decide/service.ts reviewDecision):
 *     'confirmed' when the person kept exactly the model's classes, 'overridden' with the person's
 *     list otherwise, so the decision card shows that a person corrected it.
 *   - THE FIELDS. `fields` holds, per class, the property values the person sets (null removes one).
 *     They are merged onto the extracted values, the entity is built again with the class's
 *     properties (classes.ts entityFor), and the entity records which properties a person set
 *     (`corrected`). Extracting the class again keeps those values (pipeline.ts).
 *   - THE FINGERPRINT. `profile.sections` lists `{ n, genre?, mark? }`: the kind of text and the
 *     mark of a section as the person says they are. A workspace document's shared fingerprint is
 *     corrected in shared-profile.ts, which asks for the right to edit the document.
 *   - `extract: true` extracts the classes that have no entity yet (a class the person just added),
 *     which calls a model and so needs ai:use (service.ts asks it).
 *
 *   THE PERSON'S OWN CORRECTION STANDS ABOVE THEIR AGENT'S. Each correction names who made it. What the
 *   person set in person stays when an agent corrects the item, unless the agent may write as the owner
 *   (memory:write-as-owner); the rest of the agent's correction is stored, and the answer lists what
 *   stayed (`kept`). Nothing else changes for an agent: it corrects a model's conclusion, and an earlier
 *   correction of an agent, as before.
 *
 *   The change is made on the entry as it is stored at the write (facts-store.ts changeFacts), so what
 *   an inspection or the risk marks store meanwhile stays.
 * @structure CorrectInput · KeptCorrections · correctFacts
 * @usage const { facts, review } = await correctFacts(deps, caller, source, { classes: ['invoice'] });
 * @version-history
 *   v1.2.1 — 2026-12-23 — An app's correction reviews the model's decision under the app's own name, as the
 *     review route does, and no longer as the owner's verdict (coherence review of portion 42, C2).
 *   v1.2.0 — 2026-12-23 — The correction is made on the entry stored at the write (F-f930c0e47f), and what
 *     the person corrected in person stays above an agent's correction (F-2db910aeb6; security review
 *     portion 41).
 *   v1.1.0 — 2026-11-03 — `profile`: a person corrects a section's kind of text or mark in the
 *     fingerprint; the profile names who corrected which sections (profile.ts correctSections).
 *   v1.0.1 — 2026-10-31 — The model's decision is reviewed after the fields are checked and the facts
 *     are stored, not as soon as the classes are: a call whose fields were refused left the decision
 *     record saying a person had overridden the classes (secaudit 2026-10-31 inv-16).
 *   v1.0.0 — 2026-10-21 — Initial.
 */
import type { Storage } from '../../../storage/interface.js';
import type { AimeatConfig } from '../../../config.js';
import type { CallerContext } from '../../caller-context.js';
import { UNCHANGED } from '../../record-cas.js';
import { reviewDecision } from '../../decide/service.js';
import { emitChange } from '../../event-bus.js';
import { logger } from '../../../utils/logger.js';
import { callerPrincipal } from '../../../utils/gaii.js';
import { allowAddressFor } from '../../permission-ask.js';
import { getFacts, changeFacts, ownWriter, getProfileDetail, putProfileDetail, sourceIdOf } from '../../content-record/facts-store.js';
import { listClasses, entityFor } from '../../content-record/classes.js';
import { ContentError } from './pipeline.js';
import { fieldsOf } from './correct-fields.js';
import { correctSections, withSections } from './profile.js';
import type { ContentFacts, ContentProfile, ContentSource, ContentClass, ClassMembership, ProfileSection } from '../../content-record/types.js';

type Deps = { storage: Storage; config: AimeatConfig };
type FieldValue = string | number | boolean | null;

export interface CorrectInput {
  /** The fingerprint: `{ sections: [{ n, genre?, mark? }] }`, each section by its number. */
  profile?: unknown;
  classes?: string[];
  fields?: Record<string, Record<string, FieldValue>>;
}

/** What an agent's correction left as the person set it: the parts by name, and how to change them. */
export interface KeptCorrections { parts: string[]; why: string; needed: string[]; allow_url?: string }

/** The word with which an agent changes what its person corrected in person. */
const OVER_THE_PERSON = 'memory:write-as-owner';
/** How often a fingerprint's correction is made again when another write got between its read and its store. */
const ATTEMPTS = 5;

const bad = (message: string) => new ContentError('INVALID_INPUT', 400, message);

/** The class list as the person says it, checked against the classes that exist. */
function nextClasses(current: ClassMembership[], asked: unknown, known: Map<string, ContentClass>): ClassMembership[] {
  if (!Array.isArray(asked) || asked.length > 50 || !asked.every((x) => typeof x === 'string')) {
    throw bad('classes is a list of content class ids (at most 50); an empty list says the item is in none.');
  }
  const ids = [...new Set(asked as string[])];
  const unknown = ids.filter((id) => !known.has(id));
  if (unknown.length) throw bad(`No content class has the id ${unknown.map((x) => `"${x}"`).join(', ')}. aimeat_content_classes { action: "list" } lists them.`);
  return ids.map((id) => current.find((m) => m.id === id) ?? { id, confidence: 1, by: 'owner' as const });
}

/**
 * Review the model's decision after the person changed or kept its classes. Best-effort: the
 * correction stands whether the review could be recorded or not (an agent may not review a decision
 * it asked for itself), and the reason is logged. The reviewer is named as POST
 * /v1/ai/decisions/:id/review names it: an app by its GEAI, so its verdict is not taken for the owner's
 * own, which only the owner in person replaces.
 */
async function reviewModelDecision(
  deps: Deps, caller: CallerContext, before: ClassMembership[], after: ClassMembership[], appRef?: string,
): Promise<unknown> {
  const decisionId = before.find((m) => m.by === 'model' && m.decisionId)?.decisionId;
  if (!decisionId) return null;
  const modelIds = before.filter((m) => m.by === 'model').map((m) => m.id).sort();
  const nowIds = after.map((m) => m.id).sort();
  const same = modelIds.length === nowIds.length && modelIds.every((id, i) => id === nowIds[i]);
  const principal = appRef ? callerPrincipal({ ...caller.auth, app: appRef }, deps.config.nodeId) : caller.principal;
  try {
    return await reviewDecision(deps.storage, caller.ownerGhii, { principal, inPerson: caller.inPerson }, decisionId,
      same ? { outcome: 'confirmed' } : { outcome: 'overridden', override: { classes: nowIds }, note: `The content classes are ${nowIds.join(', ') || 'none'}.` });
  } catch (err) {
    logger.info('contentclass: the correction stands; the decision review was not recorded', { decision: decisionId, error: String((err as Error)?.message ?? err) });
    return null;
  }
}

/** Who corrects, as the change needs it. */
interface Corrector { principal: string; ownerGhii: string; isPerson: boolean; over: boolean; now: string }

type Corrected<T> = { by: string; byPerson?: T[] } | undefined;
/** The parts the person set in person. An entry from before each part named its author is of `by`. */
const personsOwn = <T>(c: Corrected<T>, all: T[], ownerGhii: string): T[] => (!c ? [] : c.byPerson ?? (c.by === ownerGhii ? all : []));
/** The person's parts after this correction: the person's grow, and an agent's that writes over them is the agent's. */
const personsAfter = <T>(before: T[], named: T[], who: Corrector): T[] =>
  (who.isPerson ? [...new Set([...before, ...named])] : before.filter((x) => !named.includes(x)));

/** The classes and the fields of one entry as the correction leaves them. Throws when a part is refused. */
function correctEntry(
  deps: Deps, found: ContentFacts, input: CorrectInput, known: Map<string, ContentClass>, who: Corrector,
): { facts: ContentFacts; kept: string[]; classesBefore: ClassMembership[] | null } {
  const facts = structuredClone(found);
  const kept: string[] = [];
  let classesBefore: ClassMembership[] | null = null;
  const valuesOfPerson = (classId: string): string[] => {
    const c = facts.entities?.[classId]?.corrected;
    return personsOwn(c, c?.properties ?? [], who.ownerGhii);
  };

  if (input.classes !== undefined) {
    const before = facts.classes ?? [];
    let next = nextClasses(before, input.classes, known);
    if (!who.over && facts.corrected?.classes?.by === who.ownerGhii) {
      if (JSON.stringify(next.map((m) => m.id).sort()) !== JSON.stringify(before.map((m) => m.id).sort())) kept.push('classes');
      next = before;
    } else if (!who.over) {
      // A class whose values the person corrected does not go with an agent's list.
      for (const m of before) if (!next.some((x) => x.id === m.id) && valuesOfPerson(m.id).length) { next.push(m); kept.push(`class ${m.id}`); }
    }
    if (!kept.includes('classes')) {
      classesBefore = before;
      facts.corrected = { ...facts.corrected, classes: { by: who.over || facts.corrected?.classes?.by !== who.ownerGhii ? who.principal : who.ownerGhii, at: who.now } };
    }
    facts.classes = next;
    const keep = new Set(next.map((m) => m.id));
    if (facts.entities) for (const id of Object.keys(facts.entities)) if (!keep.has(id)) delete facts.entities[id];
    // A class added without its fields leaves the extract step undone, so the next inspection with
    // the step on picks them out (the values a person corrected stay, pipeline.ts).
    if (next.some((m) => !facts.entities?.[m.id] && known.get(m.id)?.process && known.get(m.id)!.properties.length)) delete facts.stages.extract;
  }

  if (input.fields !== undefined) {
    if (!input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)) throw bad('fields is an object: per content class id, the property values to set.');
    for (const [classId, values] of Object.entries(input.fields)) {
      const cls = known.get(classId);
      if (!cls || !(facts.classes ?? []).some((m) => m.id === classId)) throw bad(`The item is not in the content class "${classId}"; correct its classes first.`);
      if (!values || typeof values !== 'object' || Array.isArray(values)) throw bad(`fields.${classId} is an object of property values.`);
      const props = new Set(cls.properties.map((p) => p.name));
      const unknown = Object.keys(values).filter((n) => !props.has(n));
      if (unknown.length) throw bad(`The class "${classId}" has no property ${unknown.map((x) => `"${x}"`).join(', ')}. Its properties: ${[...props].join(', ')}.`);
      const prev = facts.entities?.[classId];
      const merged = { ...fieldsOf(prev?.entity, classId) };
      const persons = valuesOfPerson(classId);
      const named: string[] = [];
      for (const [n, v] of Object.entries(values)) {
        const clears = v === null || v === '';
        if (!who.over && persons.includes(n)) {
          if (clears ? n in merged : merged[n] !== v) kept.push(`${classId}.${n}`);
          continue;
        }
        named.push(n);
        if (clears) delete merged[n]; else merged[n] = v;
      }
      if (!named.length && Object.keys(values).length) continue;
      facts.entities = { ...(facts.entities ?? {}) };
      facts.entities[classId] = {
        entity: entityFor(cls, merged, { sourceId: facts.sourceId, baseUrl: deps.config.baseUrl }),
        model: prev?.model ?? '', confidence: prev?.confidence ?? 1,
        ...(prev?.provenanceId ? { provenanceId: prev.provenanceId } : {}), at: prev?.at ?? who.now,
        corrected: {
          by: who.principal, at: who.now, properties: [...new Set([...(prev?.corrected?.properties ?? []), ...named])],
          byPerson: personsAfter(persons, named, who),
        },
      };
    }
  }
  return { facts, kept, classesBefore };
}

/**
 * The fingerprint with a section's kind of text or mark as the person says it is (profile.ts). The
 * sections' file is written before the facts name the correction, so the sections take their labels from
 * the facts first: they are what is stored, and a correction that did not get stored left none there.
 */
function correctProfile(p: ContentProfile, stored: ProfileSection[], raw: unknown, who: Corrector): { profile: ContentProfile; sections: ProfileSection[]; kept: string[] } {
  const asked = ((raw && typeof raw === 'object' ? raw : {}) as { sections?: unknown }).sections;
  const labelled = stored.map((s, i) => (p.sections[i] ? { ...s, genre: p.sections[i][0], mark: p.sections[i][3] } : s));
  const persons = personsOwn(p.corrected, p.corrected?.sections ?? [], who.ownerGhii);
  const kept: string[] = [];
  let mine = asked;
  if (!who.over && Array.isArray(asked)) {
    mine = asked.filter((c: { n?: unknown; genre?: unknown; mark?: unknown } | null) => {
      if (!persons.includes(c?.n as number)) return true;
      const s = labelled.find((x) => x.n === c!.n);
      if (s && ((c!.genre !== undefined && c!.genre !== s.genre) || (c!.mark !== undefined && c!.mark !== s.mark))) kept.push(`section ${s.n}`);
      return false;
    });
    if (asked.length && !(mine as unknown[]).length) return { ...withSections(p, labelled), kept };
  }
  try {
    const c = correctSections(p, labelled, mine, who.principal, who.now);
    const named = (mine as Array<{ n: number }>).map((x) => x.n);
    return {
      profile: { ...c.profile, corrected: { ...c.profile.corrected!, byPerson: personsAfter(persons, named, who) } }, sections: c.sections, kept,
    };
  } catch (err) {
    const e = err as { code?: string; message?: string };
    if (e.code === 'INVALID_INPUT') throw bad(String(e.message));
    throw err;
  }
}

/**
 * Apply a correction to one item's facts. Answers the facts as stored and the decision record after
 * its review (null when there was none to review), and for an agent what stayed as the person set it.
 * `appRef` is the app the credential names, when an app asks.
 */
export async function correctFacts(
  deps: Deps, caller: CallerContext, source: ContentSource, input: CorrectInput, appRef?: string,
): Promise<{ facts: ContentFacts; review: unknown; kept?: KeptCorrections }> {
  if (input.classes === undefined && input.fields === undefined && input.profile === undefined) throw bad('Send classes, fields, profile, or any of them.');
  const sourceId = sourceIdOf(source);
  const known = new Map((await listClasses(deps.storage, caller.ownerGhii)).map((c) => [c.id, c]));
  const isPerson = caller.principal === caller.ownerGhii;
  const who: Corrector = {
    principal: caller.principal, ownerGhii: caller.ownerGhii, isPerson, over: isPerson || caller.has(OVER_THE_PERSON), now: new Date().toISOString(),
  };
  const writer = ownWriter(caller.ownerGhii);
  const nothingRead = () => new ContentError('NOT_FOUND', 404, `Nothing has been read from ${source.kind} "${source.key}" yet. Inspect it first.`);

  for (let attempt = 1; ; attempt += 1) {
    const read = await getFacts(deps.storage, caller.ownerGhii, sourceId);
    if (!read) throw nothingRead();
    let fingerprint: ReturnType<typeof correctProfile> | null = null;
    if (input.profile !== undefined) {
      // The other parts are checked first, so a refused call has written nothing.
      correctEntry(deps, read, input, known, who);
      const p = read.profile;
      const sections = p?.detailKey ? await getProfileDetail(deps.storage, caller.ownerGhii, p.detailKey) : null;
      if (!p || !sections) throw new ContentError('NOT_FOUND', 404, `${source.kind} "${source.key}" has no fingerprint to correct yet.`);
      fingerprint = correctProfile(p, sections, input.profile, who);
      await putProfileDetail(deps, writer, sourceId, fingerprint.sections);
    }
    let moved = false;
    // The classes as the model left them, when this call changes them. The decision is reviewed only
    // after every part of the call is checked and the facts are stored: a call whose fields are
    // refused must not leave a decision record saying a person corrected the classes.
    let classesBefore = null as ClassMembership[] | null;
    let kept: string[] = [];
    const facts = await changeFacts(deps, writer, sourceId, (cur) => {
      if (!cur) throw nothingRead();
      moved = !!fingerprint && JSON.stringify(cur.profile) !== JSON.stringify(read.profile);
      if (moved) return UNCHANGED;
      const c = correctEntry(deps, cur, input, known, who);
      classesBefore = c.classesBefore;
      kept = [...c.kept, ...(fingerprint?.kept ?? [])];
      if (fingerprint) c.facts.profile = { ...fingerprint.profile, detailKey: cur.profile!.detailKey };
      c.facts.updatedAt = who.now;
      return c.facts;
    });
    if (moved) {
      if (attempt < ATTEMPTS) continue;
      throw new ContentError('CONFLICT', 409, 'The fingerprint changed while it was corrected. Read it again and correct it again.');
    }
    const review = classesBefore ? await reviewModelDecision(deps, caller, classesBefore, facts!.classes ?? [], appRef) : null;
    emitChange('contentclass', caller.ownerGhii);
    if (!kept.length) return { facts: facts!, review };
    const ask = allowAddressFor(deps.config.baseUrl, caller.principal, [OVER_THE_PERSON]);
    return {
      facts: facts!, review,
      kept: {
        parts: kept, needed: [OVER_THE_PERSON], ...(ask ? { allow_url: ask.allow_url } : {}),
        why: 'The person corrected these themselves, so they stay as the person set them. The person can change them, or allow you to write in their name.',
      },
    };
  }
}
