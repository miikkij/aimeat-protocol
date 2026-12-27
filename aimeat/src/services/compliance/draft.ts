/**
 * @file src/services/compliance/draft.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The node writes the first draft of its own use-case register, out of what it already
 *   recorded.
 *
 *   WHY THIS EXISTS. The first version showed one proposal per MODEL and a button beside each. On a
 *   real installation that was fifteen rows and a hundred and eighty dropdowns, and the operator's
 *   answer was the correct one: nobody is going to do that, and a platform that accelerates work
 *   must not build an obstacle course out of its own bookkeeping. A model id is not a use of AI
 *   either — twelve models here are four purposes, and the node knows which agent and which app
 *   called each one.
 *
 *   IT GROUPS BY WHAT CALLED THE MODEL, NOT BY THE MODEL. An agent is a named thing with a
 *   description its owner wrote, which is most of a use-case entry already. The models it used
 *   become that entry's model list. An app that uses AI is its own entry, described by its data map
 *   and listing the models the provenance records say its calls ran on.
 *
 *   EVERY APP THAT USES AI, NOT ONLY THE ONES WITH A GAP. Until 2026-10-28 an app entered the draft
 *   only when its publish check had found a disclosure gap. On orgnode.example that left out
 *   TaskGrid and CV Tool, which send colleagues' and candidates' CV data to a model and say so in
 *   their data maps, so the register never showed the two uses most likely to be high-risk. An app
 *   enters now on any of its own statements (compliance-app-signals.ts).
 *
 *   IT FILLS IN WHAT IT CAN EVIDENCE, MARKS WHAT IT PROPOSES, AND NOTHING ELSE. From the record:
 *   whether this principal's generated content is readable by a visitor (for an app, whether the app
 *   is publicly served at all), and for one that publishes, whether a person was recorded reviewing
 *   it; those come back marked `evidence`. By rule: the Annex III area of an app that uses AI on
 *   employment or biometric data, marked `proposed`, with the reason in `proposals`. Every other
 *   answer is left empty rather than guessed, because a guessed answer that reads as considered is
 *   the one failure this whole feature exists to prevent.
 *
 *   NOTHING HERE IS STORED. It returns a proposal. The caller shows it, somebody approves it, and
 *   the existing write path stores it — so an operator sees what would go in before it goes in.
 * @structure
 *   - RegisterDraft — the proposal, plus what it could and could not derive
 *   - draftRegisterFromActivity(storage, config, opts) — the composer
 * @usage
 *   const draft = await draftRegisterFromActivity(storage, config, { sinceDays: 30 });
 *   res.json(success(config.nodeId, draft));
 * @version-history
 *   v1.7.0 — 2026-12-25 — "A person reviews before publishing" is a yes only when every public item was
 *     reviewed; when some were, the question stays open with both numbers in its note (security review,
 *     item 52.1).
 *   v1.6.0 — 2026-12-24 — "A person reviews before publishing" says how many of the public items were
 *     reviewed when it was not all, and an agent or AI function is recognised by its identity (`callers`),
 *     not its title; an older entry of a function also by its id (F-bb44c2fc69, F-5726d50de2). A maker's answer counts when it fits its question
 *     (register.ts answerFor, F-95aec2a29d; security review portion 52). An app whose data map cannot
 *     be read is named in the notes and the others are drafted, every app is read, and which app an
 *     entry or a call names is one rule (app-scan.ts, F-69c6e23fb5, F-1b810a1210, coherence C6).
 *   v1.5.1 — 2026-12-17 — Every drafted entry is cut to the register's limits (fitToRegister): an agent
 *     capability or an app statement over 300 characters made the entry impossible to take in.
 *   v1.5.0 — 2026-12-12 — Every AI function is its own entry, with its stated purpose, the models its runs used, and an
 *     Annex III area its purpose names proposed (ai-functions/register-feed.ts; AI functions phase 4).
 *   v1.4.0 — 2026-11-26 — The evidence of who generated, who published and which app ran which model
 *     is one grouped statement over the whole period (storage aiProvenanceActivity). It was the
 *     newest 2 000 records and the newest 2 000 public ones in eight pages: an agent whose public
 *     content was older than the sample was answered "does not publish" as evidence.
 *   v1.3.4 — 2026-11-26 — Every app's data map is read in one batch (report-reads.ts); it was one
 *     read an app.
 *   v1.3.3 — 2026-11-26 — The provenance pages are read without the count (`noTotal`): each page
 *     ran it again, and on the public read the count evaluates the public test over every record.
 *   v1.3.2 — 2026-11-20 — The data-map id comes from services/app-record/app-ref.ts (appDataMapId) instead of a regex of this file's own; no change in behaviour.
 *   v1.3.1 — 2026-11-05 — Moved unchanged from src/services/compliance-draft.ts to src/services/compliance/draft.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.3.0 — 2026-10-29 — An app that uses AI with no employment or biometric data in its map gets
 *     "none of these" proposed as its Annex III area, so only the transparency questions are asked
 *     of it (askedWhen); each entry carries its verdict, and the count left to answer is of the
 *     questions each entry is asked.
 *   v1.2.0 — 2026-10-28 — The maker's answers and notes from the app's data map (`aiAct`) enter the
 *     draft marked `maker`, below evidence and over a rule's proposal; an entry already stored gets
 *     them in `makerUpdates` for the questions it has not answered (Jouni: the maker answers for
 *     their own app, the administrator approves).
 *   v1.1.0 — 2026-10-28 — Every app that uses AI gets an entry, described from its data map, with its
 *     models from the provenance records its calls minted, and the Annex III area proposed when its
 *     map holds employment or biometric data. "Publishes publicly" is evidenced by content a visitor
 *     can read, not by a record existing: on orgnode.example, where every app is parked, it had
 *     answered yes. Entries the stored register already holds are not proposed again, as this header
 *     had promised and the code had not done. The provenance read pages past the storage's 500-row
 *     page instead of asking for 2000 and getting 500.
 *   v1.0.1 — 2026-08-23 — Ids are unique within a draft. Two agents sharing a display name slugged
 *     to the same id and the register refused the whole draft, so the button did nothing on any
 *     node where a name repeated.
 *   v1.0.0 — 2026-08-23 — BR-02. Replaces the per-model proposal list.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { ComplianceAnswerSource, ComplianceUseCase } from '../compliance-record/register.js';
import { answerFor, classifyUseCase, effectiveQuestionnaire, readUseCases, type ComplianceRiskVerdict } from '../compliance-record/register.js';
import { appAiSignals } from '../data-map-record/app-signals.js';
import { readAppDataMap } from '../data-map/data-map-store.js';
import { reportReads } from './report-reads.js';
import type { DataMap } from '../data-map-record/data-map-types.js';
import { aiAnswersOf, textOf } from '../data-map-record/map-read.js';
import { appsNamed, eachApp, scanApps } from './app-scan.js';
import { appDataMapId } from '../app-record/app-ref.js';
import { functionRegisterRows } from '../ai-functions/register-feed.js';

/** The question ids this can answer from the record or propose by rule. */
const Q = {
  publishesPublicly: 'q-publishes-publicly',
  humanReviews: 'q-human-reviews-before-publish',
  annex3: 'q-annex3-area',
} as const;

/** One answer the draft proposes by rule, with the reason a person reads before deciding. */
export interface DraftProposal {
  usecase_id: string;
  question: string;
  value: unknown;
  /** The reason in English, for a machine or a log. */
  reason: string;
  /**
   * The same reason as data, for a page that says it in its reader's language. Null for "none of
   * these areas", which rests on what the map does NOT hold: no employment or biometric data.
   */
  basis: { domain: string; source: 'evidence' | 'proposed'; rows: string[]; words: string[] } | null;
}

/** The reason beside a proposed "none of these" area. */
const NO_AREA_REASON = 'The data map holds no employment or biometric data, the two Annex III areas a data map can show. '
  + 'The other areas (education, credit, critical infrastructure and the rest) are a person\'s call.';

/**
 * The maker's answers for an entry the stored register already holds: the questions that entry has
 * not answered, and the notes it has none for. The caller merges them into the stored entry, never
 * over an answer somebody already saved.
 */
export interface MakerUpdate {
  usecase_id: string;
  answers: Record<string, unknown>;
  answerSources: Record<string, ComplianceAnswerSource>;
  answerNotes: Record<string, string>;
}

export interface RegisterDraft {
  /** The proposed entries, each with its verdict. Not stored: the caller shows these and somebody approves them. */
  usecases: Array<ComplianceUseCase & {
    risk: ComplianceRiskVerdict;
    /** The stored entry with the same title, when there is one: this entry is about another caller, or that entry names none. */
    sameTitleAs?: string;
  }>;
  /** Every `proposed` answer in `usecases`, with why. */
  proposals: DraftProposal[];
  /** The maker's answers that stored entries do not carry yet. */
  makerUpdates: MakerUpdate[];
  /** How many answers came from the record, from apps' makers and by rule, and how many are left. */
  counts: { entries: number; answeredFromEvidence: number; fromMaker: number; proposed: number; leftToAnswer: number };
  /** What this draft could NOT work out, in the same spirit as the report's own limits. */
  notes: string[];
}

/** What one principal's provenance rows say about it. */
interface PrincipalEvidence {
  /** It generated something during the period. */
  generated: boolean;
  /** Some of it is readable by an anonymous visitor now. */
  published: boolean;
  /** How many of its records an anonymous visitor can read now, and how many of those a person reviewed. */
  publicItems: number;
  reviewedItems: number;
}

/**
 * Publishing evidence per principal and models per app, read once for the whole draft.
 *
 * One grouped statement over every record of the period (storage aiProvenanceActivity). A record
 * existing says only that something was generated; whether anyone outside can read it is the
 * group's public flag, the same visibility rule the transparency report counts with.
 *
 * It was two samples, the newest 2 000 records and the newest 2 000 public ones, read 500 at a
 * time. On a node with more public records than that in the period, an agent whose public content
 * was older than the sample was answered "does not publish", marked as evidence, and the eight
 * pages, four of them evaluating the public test again, were most of the draft's time.
 */
async function readActivity(storage: Storage, since: string): Promise<{
  byPrincipal: Map<string, PrincipalEvidence>;
  /** By the app's name as its calls gave it (`pipeline`). */
  modelsByApp: Map<string, Set<string>>;
}> {
  const byPrincipal = new Map<string, PrincipalEvidence>();
  const modelsByApp = new Map<string, Set<string>>();
  for (const group of await storage.aiProvenanceActivity({ since })) {
    const e = byPrincipal.get(group.principal) ?? { generated: false, published: false, publicItems: 0, reviewedItems: 0 };
    byPrincipal.set(group.principal, e);
    e.generated = true;
    if (group.publiclyLinked) {
      e.published = true;
      // A review counts for the public part only: that is what the question asks about. Both numbers are
      // kept, because one reviewed item says nothing about the others (F-bb44c2fc69).
      e.publicItems += group.count;
      if (group.reviewed) e.reviewedItems += group.count;
    }
    // The node records the calling app as the generator's pipeline: `owner/filename` from the app's
    // grant, never a name the request body chose (services/ai/completion.ts).
    const { pipeline, model } = group;
    if (pipeline && model && pipeline.includes('/')) {
      const set = modelsByApp.get(pipeline) ?? new Set<string>();
      set.add(model);
      modelsByApp.set(pipeline, set);
    }
  }
  return { byPrincipal, modelsByApp };
}

/**
 * A stable, readable id from a name that may contain anything, unique within one draft.
 *
 * The name is NOT unique and the id has to be: two agents may carry the same display name, and on a
 * node where they did, every one of them slugged to `uc-ledgerbot` and the register refused the
 * whole draft as duplicate ids. So the caller keeps a set and a collision takes a numeric suffix.
 * Deterministic, because the callers are walked in a fixed order, and readable, which is the reason
 * the id comes from the name rather than from the GAII in the first place.
 */
function slugOf(prefix: string, raw: string, used: Set<string>): string {
  const slug = raw.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 60);
  const base = `${prefix}-${slug || 'unnamed'}`;
  let id = base;
  for (let n = 2; used.has(id); n++) id = `${base}-${n}`;
  used.add(id);
  return id;
}

/**
 * An app served to anyone who asks: not parked, not hidden by the operator, no access code, and no
 * `access` limit to signed-in accounts or one organism. The provenance rule's own definition of a
 * public app (PUBLICLY_LINKED_CONTAINERS) plus the access limit, which also keeps a stranger out.
 */
const publiclyServed = (app: { parked?: boolean; operatorHidden?: boolean; accessCode?: string; access?: string }): boolean =>
  !app.parked && !app.operatorHidden && !app.accessCode && !app.access;

/** Who one drafted entry is about: the caller's identity, and what a stored entry without one is compared by. */
interface DraftCaller { caller: string; title: string; ownerGhii: string | null; createdAt?: string }

/**
 * Which callers the stored register already holds. An entry names its callers (`callers`), and that is
 * what is compared: a title is a name the account chose, so an agent with the title of another entry
 * was left out of the draft (security review portion 52, F-5726d50de2). An entry stored before callers
 * were kept stands for the one caller of its own account that has its title and existed when it was
 * stored; any other caller with the title is drafted, beside the entry it shares the title with.
 */
function heldCallers(stored: readonly ComplianceUseCase[], callers: readonly DraftCaller[]): (c: DraftCaller) => boolean {
  const named = new Set(stored.flatMap(u => u.callers ?? []));
  const older = stored.filter(u => !u.callers?.length && !u.apps?.length);
  const alike = (a: DraftCaller, b: DraftCaller): boolean => a.title === b.title && a.ownerGhii === b.ownerGhii;
  return (c) => named.has(c.caller) || (callers.filter(o => alike(o, c)).length === 1 && older.some(u => u.title === c.title
    && !!c.ownerGhii && u.ownerGhii === c.ownerGhii && !(c.createdAt && u.updatedAt && c.createdAt > u.updatedAt)));
}

/**
 * Does the register hold an entry for this AI function? Its `callers` say so. An entry from before
 * callers were kept is known by its `systems`, or by the id it was drafted under when a person wrote
 * something else there; `all` are the ids of every function, so another one's entry is not taken for it.
 */
const holdsFunction = (stored: readonly ComplianceUseCase[], fnId: string, all: ReadonlySet<string>): boolean => stored.some((u) => {
  if (u.callers?.length) return u.callers.includes(fnId);
  if (!u.id.startsWith('uc-aifn-')) return false;
  const systems = u.systems ?? [];
  return systems.includes(fnId) || (u.id === slugOf('uc-aifn', fnId, new Set()) && !systems.some(s => all.has(s)));
});

/**
 * A drafted entry cut to the register's own limits (UseCaseSchema in register.ts). The text comes
 * from whoever wrote an agent's capabilities or an app's statements, and one line longer than the
 * register takes made the whole entry impossible to take in, one at a time or with the rest.
 */
const LINE = 300;
const NOTE = 2000;
const LIST = 100;
function fitToRegister<T extends ComplianceUseCase>(u: T): T {
  const lines = (v?: string[]) => (v ? v.slice(0, LIST).map(s => s.slice(0, LINE)) : v);
  return {
    ...u,
    title: u.title.slice(0, LINE),
    ...(u.systems ? { systems: lines(u.systems) } : {}),
    ...(u.models ? { models: lines(u.models) } : {}),
    ...(u.apps ? { apps: lines(u.apps) } : {}),
    ...(u.answerNotes ? {
      answerNotes: Object.fromEntries(Object.entries(u.answerNotes).map(([q, n]) => [q, String(n).slice(0, NOTE)])),
    } : {}),
  };
}

/**
 * Compose the draft.
 *
 * Existing entries are respected: an id, a caller (heldCallers), a function or an app the stored
 * register already holds is not proposed again, so running this after a partial register adds what is
 * missing rather than duplicating what is there.
 */
export async function draftRegisterFromActivity(
  storage: Storage, config: AimeatConfig, opts: { sinceDays?: number } = {},
): Promise<RegisterDraft> {
  const days = Math.min(Math.max(opts.sinceDays ?? 30, 1), 3650);
  const since = new Date(Date.now() - days * 86_400_000).toISOString();

  // Every app's data map is read below; the view reads them ahead in one batch (report-reads.ts).
  const reads = reportReads(storage, config);
  const [usage, agents, activity, questionnaire, apps, stored] = await Promise.all([
    storage.queryUsageDailyAllOwners({ from: since.slice(0, 10), to: new Date().toISOString().slice(0, 10) }),
    storage.listAgents(),
    readActivity(storage, since),
    effectiveQuestionnaire(storage, config.nodeId),
    reads.then(r => scanApps(r, config)),
    readUseCases(storage, config.nodeId),
  ]);
  const mapStore = await reads;

  const questionIds = new Set(questionnaire.questions.map(q => q.id));
  const agentByGaii = new Map(agents.map(a => [a.gaii, a]));
  const storedIds = new Set(stored.map(u => u.id));
  /** The stored entry with this title, which a drafted one is shown beside. */
  const titled = (title: string): { sameTitleAs?: string } => {
    const id = stored.find(u => u.title === title)?.id;
    return id ? { sameTitleAs: id } : {};
  };
  // Which app a stored entry or a call names is app-scan.ts's to say, as in the gap list.
  const installed = apps.map(a => a.ref);
  const byEntry = appsNamed(stored.flatMap(u => u.apps ?? []), installed);
  const storedByApp = new Map<string, ComplianceUseCase>();
  for (const u of stored) {
    for (const ref of u.apps ?? []) {
      const app = byEntry.get(ref);
      if (app) storedByApp.set(app, u);
    }
  }
  const modelsByApp = new Map<string, Set<string>>();
  for (const [call, app] of appsNamed(activity.modelsByApp.keys(), installed)) {
    modelsByApp.set(app, new Set([...(modelsByApp.get(app) ?? []), ...activity.modelsByApp.get(call)!]));
  }

  /**
   * The maker's answers the CURRENT question set can take: a yes/no for a yes/no question, one of the
   * options for a choice. An answer of the wrong shape is left out rather than coerced, because a
   * coerced answer reads as the maker's and is not.
   */
  const makerAnswers = (map: DataMap | null): { answers: Record<string, unknown>; notes: Record<string, string> } => {
    const given = aiAnswersOf(map);
    const answers: Record<string, unknown> = {};
    const notes: Record<string, string> = {};
    for (const q of questionnaire.questions) {
      const a = answerFor(q, given[q.id]);
      if (a !== undefined) answers[q.id] = a;
      const n = map?.aiAct?.notes?.[q.id];
      if (typeof n === 'string' && n.trim()) notes[q.id] = n.trim().slice(0, 2000);
    }
    return { answers, notes };
  };
  let fromMaker = 0;
  const makerUpdates: MakerUpdate[] = [];

  let answeredFromEvidence = 0;
  const usecases: Array<ComplianceUseCase & { sameTitleAs?: string }> = [];
  const proposals: DraftProposal[] = [];
  // Stored ids are taken: a drafted entry never reuses one, so a merge by id cannot overwrite.
  const usedIds = new Set(storedIds);

  /** Fill one answer, only when the CURRENT question set asks it: the set is data an operator edits. */
  const answer = (
    answers: Record<string, unknown>, sources: Record<string, ComplianceAnswerSource>,
    q: string, value: unknown, source: ComplianceAnswerSource,
  ): boolean => {
    if (!questionIds.has(q)) return false;
    answers[q] = value;
    sources[q] = source;
    if (source === 'evidence') answeredFromEvidence++;
    return true;
  };

  // ── Group the models by what called them ──────────────────────────────────────────────────
  const byCaller = new Map<string, { models: Set<string>; owner: string; calls: number }>();
  for (const row of usage) {
    // An unattributed row still happened, and hiding it would be the report under-reporting. It
    // lands in one entry the operator can name, rather than in no entry at all.
    const key = row.agentGaii || '(unattributed)';
    const g = byCaller.get(key) ?? { models: new Set<string>(), owner: row.ownerGhii, calls: 0 };
    if (row.model) g.models.add(row.model);
    g.calls += row.calls;
    byCaller.set(key, g);
  }

  const callers = new Map<string, DraftCaller>([...byCaller].map(([caller, group]) => {
    const agent = agentByGaii.get(caller);
    const title = agent?.displayName || agent?.name || (caller === '(unattributed)' ? 'AI use with no agent recorded' : caller);
    return [caller, { caller, title, ownerGhii: group.owner || null, ...(agent?.createdAt ? { createdAt: agent.createdAt } : {}) }];
  }));
  const isHeld = heldCallers(stored, [...callers.values()]);

  for (const [caller, group] of byCaller) {
    const agent = agentByGaii.get(caller);
    const who = callers.get(caller)!;
    const { title } = who;
    if (isHeld(who)) continue;
    const answerNotes: Record<string, string> = {};
    const ev = activity.byPrincipal.get(caller);
    const answers: Record<string, unknown> = {};
    const answerSources: Record<string, ComplianceAnswerSource> = {};
    // "Does it publish" is answered only when the record can say: generated content that a visitor
    // can read is a yes, generated content none of which is public is a no. No record is silence.
    if (ev?.generated) {
      answer(answers, answerSources, Q.publishesPublicly, ev.published, 'evidence');
      // Yes when a person reviewed every public item, no when a person reviewed none. For anything between,
      // the record says no practice: the question stays open, with both numbers in its note, and a person
      // answers it (security review, item 52.1; Jouni, 2026-12-24).
      if (ev.published && ev.reviewedItems > 0 && ev.reviewedItems < ev.publicItems) {
        if (questionIds.has(Q.humanReviews)) answerNotes[Q.humanReviews] = `A person reviewed ${ev.reviewedItems} of the ${ev.publicItems} public items of the last ${days} days.`;
      } else if (ev.published) {
        answer(answers, answerSources, Q.humanReviews, ev.reviewedItems > 0, 'evidence');
      }
    }
    usecases.push({
      id: slugOf('uc', title, usedIds),
      title,
      // The agent's own description, written by whoever created it. Better than anything derivable,
      // and left empty rather than invented when there is none.
      ...(agent?.description ? { description: agent.description } : {}),
      ownerGhii: group.owner || null,
      callers: [caller],
      models: [...group.models].sort(),
      ...(agent?.capabilities?.length ? { systems: agent.capabilities } : {}),
      answers,
      answerSources,
      ...(Object.keys(answerNotes).length ? { answerNotes } : {}),
      ...titled(title),
    });
  }

  // ── Apps that use AI, by their own statements ─────────────────────────────────────────────
  let proposed = 0;
  // An app that cannot be read is named in the notes, and the others are drafted.
  const unread: string[] = [];
  const read = await eachApp(apps, 'its drafted use case', async (a) => {
    const map = await readAppDataMap(mapStore, a.ownerGhii, appDataMapId(a.app.filename));
    return { a, map, maker: makerAnswers(map), signals: storedByApp.has(a.ref) ? null : appAiSignals(map, a.app.manifest?.aiPosture) };
  }, (a) => { unread.push(a.ref); return null; });
  for (const found of read) {
    if (!found) continue;
    const { a: { app, ref, ownerGhii }, map, maker, signals } = found;
    const storedEntry = storedByApp.get(ref);
    if (storedEntry) {
      // Already in the register: only what the maker answered and nobody saved yet, never over a
      // saved answer. A note the entry has none for comes with it.
      const u: MakerUpdate = { usecase_id: storedEntry.id, answers: {}, answerSources: {}, answerNotes: {} };
      for (const [q, a] of Object.entries(maker.answers)) {
        if (storedEntry.answers?.[q] !== undefined) continue;
        u.answers[q] = a;
        u.answerSources[q] = 'maker';
      }
      for (const [q, n] of Object.entries(maker.notes)) if (!storedEntry.answerNotes?.[q]) u.answerNotes[q] = n;
      if (Object.keys(u.answers).length || Object.keys(u.answerNotes).length) makerUpdates.push(u);
      continue;
    }
    if (!signals?.usesAi) continue;

    const title = app.manifest?.name || appDataMapId(app.filename);
    const id = slugOf('uc-app', ref, usedIds);
    const answers: Record<string, unknown> = {};
    const answerSources: Record<string, ComplianceAnswerSource> = {};
    // An app nobody outside can open publishes nothing to the public through itself: evidence. A
    // publicly served app may or may not show generated content to a visitor, so that stays open.
    if (!publiclyServed(app)) answer(answers, answerSources, Q.publishesPublicly, false, 'evidence');
    // The rule's proposal stays in `proposals` even when the maker answered the same question: a
    // maker's "none of these" beside a rule's "employment" is the pair the administrator decides on.
    if (signals.annex3) {
      proposals.push({ usecase_id: id, question: Q.annex3, value: signals.annex3.area, reason: signals.annex3.reason, basis: signals.annex3.basis });
      if (!(Q.annex3 in maker.answers) && answer(answers, answerSources, Q.annex3, signals.annex3.area, 'proposed')) proposed++;
    } else if (!(Q.annex3 in maker.answers) && questionnaire.questions.some(q => q.id === Q.annex3 && (q.options || []).some(o => o.value === 'none'))) {
      // No employment or biometric data in the map: "none of these" is proposed, so the full survey
      // is not asked until a person or the maker names an area (Jouni, 2026-10-29).
      proposals.push({ usecase_id: id, question: Q.annex3, value: 'none', reason: NO_AREA_REASON, basis: null });
      if (answer(answers, answerSources, Q.annex3, 'none', 'proposed')) proposed++;
    }
    // The maker's answers, below what the record evidences and over what a rule proposes.
    for (const [q, a] of Object.entries(maker.answers)) {
      if (answerSources[q] === 'evidence') continue;
      if (answer(answers, answerSources, q, a, 'maker')) fromMaker++;
    }
    const domains = signals.domains.map(d => `${d.domain} (${d.source === 'evidence' ? 'stated' : 'proposed'}: ${d.rows.join(', ')})`);
    usecases.push({
      id,
      title,
      description: (textOf(map?.what) || app.manifest?.description || '').slice(0, 4000) || undefined,
      ownerGhii,
      apps: [ref],
      models: [...(modelsByApp.get(ref) ?? [])].sort(),
      systems: signals.aiEvidence.slice(0, 100),
      ...(textOf(map?.usedFor) ? { purpose: textOf(map?.usedFor).slice(0, 2000) } : {}),
      ...(signals.personal ? {
        dataSubjects: `Personal data per the app's data map${domains.length ? `; domains: ${domains.join('; ')}` : ''}.`.slice(0, 2000),
      } : {}),
      answers,
      answerSources,
      ...(Object.keys(maker.notes).length ? { answerNotes: maker.notes } : {}),
    });
  }

  // ── AI functions, by their own statements (ai-functions/register-feed.ts) ─────────────────
  // Each function is its own use of AI: its purpose is the author's aiAct.purpose, its models the ones
  // its recent runs went to, and an Annex III area its purpose names is proposed, as an app's is.
  const functions = await functionRegisterRows(storage);
  const functionIds = new Set(functions.map(f => f.id));
  for (const fn of functions) {
    if (holdsFunction(stored, fn.id, functionIds)) continue;
    const id = slugOf('uc-aifn', fn.id, usedIds);
    const answers: Record<string, unknown> = {};
    const answerSources: Record<string, ComplianceAnswerSource> = {};
    if (fn.annex3) {
      const reason = `The function's stated purpose names ${fn.annex3}: "${(fn.purpose ?? '').slice(0, 200)}".`;
      proposals.push({ usecase_id: id, question: Q.annex3, value: fn.annex3, reason, basis: null });
      if (answer(answers, answerSources, Q.annex3, fn.annex3, 'proposed')) proposed++;
    }
    usecases.push({
      id, title: fn.title,
      ...(fn.what ? { description: fn.what.slice(0, 4000) } : {}),
      ownerGhii: fn.ownerGhii,
      callers: [fn.id],
      ...titled(fn.title),
      models: [...fn.models].sort(),
      systems: [fn.id],
      ...(fn.purpose || fn.usedFor ? { purpose: (fn.purpose ?? fn.usedFor ?? '').slice(0, 2000) } : {}),
      ...(fn.personalData.length ? { dataSubjects: `Personal data the function's input may hold: ${fn.personalData.join(', ')}.`.slice(0, 2000) } : {}),
      answers,
      answerSources,
    });
  }

  // Each entry with its verdict, so a page shows the questions asked of it and the class its answers
  // give; the register's write strips `risk`, which is derived on read.
  const withRisk = usecases.map(u => fitToRegister(u)).map(u => ({ ...u, risk: classifyUseCase(u, questionnaire) }));
  return {
    usecases: withRisk,
    proposals,
    makerUpdates,
    counts: {
      entries: usecases.length,
      answeredFromEvidence,
      fromMaker,
      proposed,
      // The questions still open, of the ones each entry is asked (askedWhen), not of all of them.
      leftToAnswer: withRisk.reduce((n, u) => n + u.risk.unanswered.length, 0),
    },
    notes: [
      'Grouped by what called the model, not by the model: an agent is a named thing with a purpose, '
        + 'and a model id is not a use of AI. Every app that uses AI is its own entry, described by its data map.',
      'The titles, descriptions and capabilities are the ones whoever created each agent or app wrote. '
        + 'Nothing here was invented.',
      'Answers read from the record are marked evidence. An app\'s Annex III area is marked proposed when its '
        + 'data map holds employment or biometric data and the app uses AI, and "none of these" is proposed when it '
        + 'holds neither; the reason is in proposals, and a person decides. Every other answer is left empty rather than guessed.',
      'Outside the Annex III areas only the area and the two transparency questions are asked; the rest of the set '
        + 'waits for an area (each question\'s askedWhen, and each entry\'s risk.notAsked).',
      'An app\'s maker answers the questions in the app\'s data map (aiAct), with a note each; those answers are marked '
        + 'maker, below what the record evidences and over what a rule proposes. A stored entry gets the maker\'s answers '
        + 'to the questions it has not answered, in makerUpdates, never over a saved answer.',
      'Entries the stored register already holds are not proposed again; an entry is recognised by its `callers`, never by its title.',
      ...withRisk.filter(u => u.sameTitleAs).map(u => `${u.id} (${(u.callers ?? []).join(', ')}) has the same name as a stored entry, ${u.sameTitleAs}. `
        + 'When that entry is about the same agent or function, set its `callers` to these; otherwise take this one in as its own entry.'),
      ...(unread.length ? [`The data map of these apps could not be read, so nothing is drafted for them: ${unread.join(', ')}.`] : []),
      'Nothing is stored until somebody saves it.',
    ],
  };
}
