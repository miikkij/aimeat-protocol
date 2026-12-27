/**
 * @file src/services/compliance-record/register.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The written half of the operator's compliance picture: what this node is used for,
 *   and how each use is classified. The derived half — provenance, consent, AI usage — lives in
 *   services/compliance-report/report.ts, and the report is the difference between the two.
 *
 *   THE QUESTION SET IS DATA, AND THE CLASSIFIER PROVES IT. `classifyUseCase` knows no question id
 *   and no class name: it reads `implies` off whatever set it was handed, picks the most severe hit
 *   by `severity`, and stops. Adding a question is therefore an edit to a memory record, not a
 *   release — which is the whole point, because regulatory reading moves and a set that needed a
 *   deploy to follow it would not follow it.
 *
 *   UNANSWERED IS NOT MINIMAL. A use case with a question it has not answered comes back
 *   `unclassified` and lands in the report's gap list. Defaulting it to the mildest class would be
 *   the single most dangerous shortcut available here: it would turn "nobody has looked at this"
 *   into "this was looked at and found fine", in a document handed to an auditor.
 *
 *   BOTH RECORDS LIVE UNDER `system@{nodeId}`. They are the node's own configuration rather than
 *   anyone's content, so they are not charged against an owner's key quota and do not appear in an
 *   owner's memory listing. Same namespace and the same getMemory/setMemory pair as
 *   services/ecosystem/events.ts, which is the established shape for a registry the server itself
 *   trusts.
 * @structure
 *   - Types: ComplianceQuestionnaire · ComplianceUseCase · ComplianceRiskVerdict
 *   - Zod: QuestionnaireSchema · UseCasesSchema — one definition, used by the route and the tool
 *   - classifyUseCase(useCase, questionnaire) — the pure function; no ids, no class names
 *   - answerFor / fits(question, value) — the answer as the question takes it, undefined when it is none
 *   - askedQuestions(questionnaire, answers) — which questions a use is asked, from `askedWhen`
 *   - openQuestions(questionnaire, given, saved) — the asked ones that are not answered
 *   - readQuestionnaire / writeQuestionnaire / readUseCases / writeUseCases
 *   - withStoredAppNames(storage, usecases) — each `apps` entry as the app's stored `owner/filename`
 *   - effectiveQuestionnaire(storage, nodeId) — the stored set, or the seed; never null
 *   - effectiveQuestionnaireVersioned(storage, nodeId) — the same with its record's version
 *   - reportKeyFor / storedReportKind / snapshotIdFor — the id shapes of a stored report
 *   - writeStoredReport / readStoredReport / listStoredReports — the stored reports themselves
 * @usage
 *   const q = await readQuestionnaire(storage, config.nodeId);
 *   const verdict = classifyUseCase(useCase, q);
 * @version-history
 *   2026-12-25 — listStoredReports pages by the last row read (security review portion 59, F-bc9dc1a667).
 *   v1.6.0 — 2026-12-24 — Security review portion 52: the register, the question set and a stored report
 *     are written on the version of their record, and a caller may name the one it read (F-83690b617c;
 *     effectiveQuestionnaireVersioned answers the question set and its version from one read);
 *     the node stamps the entries that changed (F-cc64fdb73d); `answerSentBy` (F-fdc741c9cb); an answer
 *     the question does not know leaves it open (answerFor, F-95aec2a29d), and openQuestions() is the one
 *     list of what is open (coherence C4). listStoredReports reads every page (F-5563219743).
 *   v1.5.2 — 2026-12-07 — A use case's `apps` takes `owner/name` without `.html` and is stored as the
 *     app's `owner/filename`, which the gap report matches exactly (withStoredAppNames;
 *     wish-app-name-without-html-close-it-for-good-every-input-a-covera).
 *   v1.5.1 — 2026-11-05 — Moved unchanged from src/services/compliance-register.ts to src/services/compliance-record/register.ts (codebase analysis 2026-11-03, item D-h).
 *   v1.5.0 — 2026-10-29 — A question may carry `askedWhen`, a condition on another question's
 *     answer; one whose condition is not met is not asked (`notAsked` in the verdict, askedQuestions).
 *     A stored set takes the shipped conditions for the questions it holds as shipped. Jouni: the
 *     full AI Act survey only in the Annex III areas, the transparency questions of every use.
 *   v1.4.0 — 2026-10-28 — An answer's source may be `maker` (the app's maker answered it in the data
 *     map), and an entry carries `answerNotes`, a reason per answer.
 *   v1.3.0 — 2026-10-28 — An answer's source may be `proposed` (ComplianceAnswerSource): the node
 *     matched an app's data map to it by rule, and a person decides.
 *   v1.2.0 — 2026-10-27 — Every string field has a length limit from models/input-limits.ts (wish wish-sy-tteiden-validointi-pituusrajat-ja-roskan-torjunta-palveli).
 *   v1.1.0 — 2026-08-23 — A stored report can also be a moment somebody kept, not only a month the
 *     schedule wrote. The index says which kind each one is.
 *   v1.0.0 — 2026-08-23 — BR-02, ring 1 (node-wide).
 */
import { z } from 'zod';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { Storage } from '../../storage/interface.js';
import type { MemoryMetaRow } from '../../storage/repositories/memory.repository.js';
import { emitChange } from '../event-bus.js';
import { updateMemoryRecord } from '../record-cas.js';
import { resolveOwnerAppRef } from '../app-record/app-ref.js';
import { DocVersionConflict, stampChanged, type Entry } from './doc-stamps.js';

export const QUESTIONNAIRE_KEY = 'compliance.questionnaire';
export const USECASES_KEY = 'compliance.usecases';

/** The system identity both records belong to. Not an actor — the node itself. */
export const systemGhiiFor = (nodeId: string): string => `system@${nodeId}`;

// ── Types ────────────────────────────────────────────────────────────────────────────────────

export interface ComplianceRiskClass {
  id: string;
  label: string;
  /** Higher wins. The classifier orders by this alone, so a new class slots in without code. */
  severity: number;
  note?: string;
}

export interface ComplianceQuestionOption {
  value: string;
  label: string;
}

export interface ComplianceQuestion {
  id: string;
  text: string;
  help?: string;
  type: 'boolean' | 'choice';
  options?: ComplianceQuestionOption[];
  /**
   * Answer → class id. A `boolean` question keys on the strings `'true'` / `'false'`; a `choice`
   * question keys on the option value. An answer with no entry implies nothing, which is how a
   * question can be asked for the record without moving the class.
   */
  implies: Record<string, string>;
  /**
   * When this question is asked: only when another question's answer is `in` the list, or is not
   * `notIn` it, keyed as `implies` keys them (`'true'`, `'false'`, an option value). Absent means it
   * is asked of every use. A question whose condition is not met is not asked, and the verdict lists
   * it under `notAsked` instead of `unanswered`; one whose condition question is still open waits.
   * An answer already given always counts, asked or not.
   */
  askedWhen?: { question: string; in?: string[]; notIn?: string[] };
}

export interface ComplianceQuestionnaire {
  version: string;
  updatedAt: string;
  note: string;
  classes: ComplianceRiskClass[];
  defaultClass: string;
  questions: ComplianceQuestion[];
}

/** Who produced one answer; see ComplianceUseCase.answerSources. */
export type ComplianceAnswerSource = 'human' | 'ai' | 'evidence' | 'proposed' | 'maker';

export interface ComplianceUseCase {
  id: string;
  title: string;
  description?: string;
  /** The account this use runs under, when it is one account's. `null` means the node's own. */
  ownerGhii?: string | null;
  /** What it runs on, in the operator's words. Matched loosely against the derived trail. */
  systems?: string[];
  /** Model ids as they appear in the usage ledger, e.g. `anthropic/claude-opus-5`. */
  models?: string[];
  /** Published app filenames, as `owner/filename.html`. */
  apps?: string[];
  /**
   * What makes the AI calls, by identity: an agent (`name#owner@node`) or an AI function's id. The
   * node's draft writes it and compares it, so a caller whose account gave it the title of another
   * entry is still drafted. Absent on an entry stored before 2026-12-24.
   */
  callers?: string[];
  purpose?: string;
  dataSubjects?: string;
  /** questionId → the answer. `boolean` questions store a boolean; `choice` questions a string. */
  answers?: Record<string, unknown>;
  /**
   * questionId → who produced that answer.
   *
   * `evidence` means the node read it out of what it recorded and nobody decided anything. `ai`
   * means a model drafted it. `human` means a person answered. An auditor's whole question is which
   * of the three, and a register that could not tell them apart would answer it wrongly by omission:
   * the confident-sounding ones would all read as considered.
   *
   * Absent for an answer that predates this field, which reads as unknown rather than as human.
   *
   * `proposed` means the node matched an app's data map to it by rule (compliance-app-signals.ts):
   * the Annex III area of an app that uses AI on employment data. It is neither a recorded fact nor
   * a model's judgement, and a person who saves it without changing it saves it marked so.
   *
   * `maker` means the app's maker answered it in the app's data map (`aiAct`), and the administrator
   * saved it: the person who knows the app gave the answer, the person who keeps the register approved it.
   */
  answerSources?: Record<string, ComplianceAnswerSource>;
  /**
   * questionId → why that answer, in one or two sentences: the maker's note from the data map, or
   * the administrator's own. An answer is the conclusion; this is what an auditor checks it against.
   */
  answerNotes?: Record<string, string>;
  /**
   * questionId → who sent an answer whose source the node cannot confirm (doc-stamps.ts markSenders):
   * an agent that marks an answer `human`, or a value marked `evidence` or `maker` that the node's
   * draft does not hold. Written by the node, never read from a request.
   */
  answerSentBy?: Record<string, string>;
  updatedAt?: string;
  updatedBy?: string;
}

export interface ComplianceRiskVerdict {
  /** A class id from the set, or `unclassified` when a question has not been answered. */
  class: string;
  label: string;
  /** Which answers produced the class, in the question's own words. Empty for the default class. */
  reasons: Array<{ questionId: string; question: string; answer: string; impliesClass: string }>;
  /** Question ids with no answer. Non-empty means `unclassified`, whatever the answered ones said. */
  unanswered: string[];
  /** Question ids not asked of this use, because their `askedWhen` condition is not met. */
  notAsked: string[];
  /** The version of the set this verdict was computed against. */
  questionnaireVersion: string;
}

/** The class id a use case carries while a question is still unanswered. Never a real class. */
export const UNCLASSIFIED = 'unclassified';

// ── Validation ───────────────────────────────────────────────────────────────────────────────
// One definition. The HTTP route and the MCP tool both validate through these, so the two doors
// cannot come to disagree about what a valid register looks like.

const OptionSchema = z.object({
  value: z.string().min(1).max(120),
  label: z.string().min(1).max(300),
});

const QuestionSchema = z.object({
  id: z.string().min(1).max(120),
  text: z.string().min(1).max(2000),
  help: z.string().max(2000).optional(),
  type: z.enum(['boolean', 'choice']),
  options: z.array(OptionSchema).max(50).optional(),
  implies: z.record(z.string(), z.string().max(INPUT_LIMITS.id)),
  askedWhen: z.object({
    question: z.string().min(1).max(120),
    in: z.array(z.string().max(120)).max(50).optional(),
    notIn: z.array(z.string().max(120)).max(50).optional(),
  }).optional(),
});

export const QuestionnaireSchema = z.object({
  version: z.string().min(1).max(60),
  updatedAt: z.string().max(INPUT_LIMITS.id).optional(),
  note: z.string().max(4000).default(''),
  classes: z.array(z.object({
    id: z.string().min(1).max(60),
    label: z.string().min(1).max(200),
    severity: z.number().int(),
    note: z.string().max(2000).optional(),
  })).min(1).max(20),
  defaultClass: z.string().min(1).max(60),
  questions: z.array(QuestionSchema).max(200),
  // The version of the stored record (usecase-write.ts); `version` above is the set's own.
  record_version: z.number().int().min(0).optional(),
}).superRefine((q, ctx) => {
  const ids = new Set(q.classes.map(c => c.id));
  // A class id that does not exist would make the verdict name something the reader cannot look up.
  // Caught here rather than at classification time, where it would surface as a silent default.
  if (!ids.has(q.defaultClass)) {
    ctx.addIssue({ code: 'custom', path: ['defaultClass'], message: `defaultClass "${q.defaultClass}" is not one of the classes` });
  }
  for (const [qi, question] of q.questions.entries()) {
    if (question.type === 'choice' && !question.options?.length) {
      ctx.addIssue({ code: 'custom', path: ['questions', qi, 'options'], message: 'a choice question needs options' });
    }
    for (const [answer, cls] of Object.entries(question.implies)) {
      if (!ids.has(cls)) {
        ctx.addIssue({ code: 'custom', path: ['questions', qi, 'implies', answer], message: `implies "${cls}", which is not one of the classes` });
      }
    }
  }
  const seen = new Set<string>();
  for (const [qi, question] of q.questions.entries()) {
    if (seen.has(question.id)) {
      ctx.addIssue({ code: 'custom', path: ['questions', qi, 'id'], message: `duplicate question id "${question.id}"` });
    }
    seen.add(question.id);
  }
  // A condition on a question that does not exist would leave its question waiting forever.
  for (const [qi, question] of q.questions.entries()) {
    const on = question.askedWhen?.question;
    if (on !== undefined && (!seen.has(on) || on === question.id)) {
      ctx.addIssue({ code: 'custom', path: ['questions', qi, 'askedWhen', 'question'], message: `askedWhen names "${on}", which is not another question of the set` });
    }
  }
});

export const UseCaseSchema = z.object({
  id: z.string().min(1).max(120),
  title: z.string().min(1).max(300),
  description: z.string().max(4000).optional(),
  ownerGhii: z.string().max(300).nullable().optional(),
  systems: z.array(z.string().max(300)).max(100).optional(),
  models: z.array(z.string().max(300)).max(100).optional(),
  apps: z.array(z.string().max(300)).max(100).optional(),
  callers: z.array(z.string().max(300)).max(100).optional(),
  purpose: z.string().max(2000).optional(),
  dataSubjects: z.string().max(2000).optional(),
  answers: z.record(z.string(), z.unknown()).optional(),
  answerSources: z.record(z.string(), z.enum(['human', 'ai', 'evidence', 'proposed', 'maker'])).optional(),
  answerNotes: z.record(z.string().max(80), z.string().max(2000)).optional(),
  answerSentBy: z.record(z.string(), z.string().max(300)).optional(),
  updatedAt: z.string().max(INPUT_LIMITS.id).optional(),
  updatedBy: z.string().max(300).optional(),
});

/** The version of the record a whole write was made from, as the read answered it. */
const recordVersion = z.number().int().min(0).optional();

/** The most use cases the register holds, whole or added one at a time (usecase-patch.ts). */
export const USE_CASES_MAX = 500;

export const UseCasesSchema = z.object({
  usecases: z.array(UseCaseSchema).max(USE_CASES_MAX),
  record_version: recordVersion,
}).superRefine((v, ctx) => {
  const seen = new Set<string>();
  for (const [i, uc] of v.usecases.entries()) {
    if (seen.has(uc.id)) {
      ctx.addIssue({ code: 'custom', path: ['usecases', i, 'id'], message: `duplicate use case id "${uc.id}"` });
    }
    seen.add(uc.id);
  }
});

// ── The classifier ───────────────────────────────────────────────────────────────────────────

/**
 * An answer as its question takes it: true or false, or one of the listed options. Undefined for
 * anything else, a missing answer included. This is the one test of whether a question is answered: a
 * value the set does not know says nothing about the use, so it never counts as a mild answer
 * (security review portion 52, F-95aec2a29d).
 */
export function answerFor(question: Pick<ComplianceQuestion, 'type' | 'options' | 'implies'>, value: unknown): boolean | string | undefined {
  if (question.type === 'boolean') {
    if (typeof value === 'boolean') return value;
    return value === 'true' ? true : value === 'false' ? false : undefined;
  }
  const word = typeof value === 'number' ? String(value) : value;
  if (typeof word !== 'string') return undefined;
  return question.options?.some(o => o.value === word) || Object.hasOwn(question.implies, word) ? word : undefined;
}

/** Does this value answer this question? */
export const fits = (question: Pick<ComplianceQuestion, 'type' | 'options' | 'implies'>, value: unknown): boolean => answerFor(question, value) !== undefined;

/** How an answer is keyed into `implies`. Booleans become the strings the set is written with. */
function answerKey(question: ComplianceQuestion | undefined, value: unknown): string | null {
  const answer = question ? answerFor(question, value) : undefined;
  return answer === undefined ? null : String(answer);
}

/** The answers of one use: the ones its register entry holds first, then the ones given with the app. */
export function answersOver(set: Pick<ComplianceQuestionnaire, 'questions'>, given: Record<string, unknown>, saved: Record<string, unknown>): Record<string, unknown> {
  const own = (from: Record<string, unknown>, id: string): unknown => (Object.hasOwn(from, id) ? from[id] : undefined);
  return Object.fromEntries(set.questions.map(q => [q.id, fits(q, own(saved, q.id)) ? own(saved, q.id) : own(given, q.id)]));
}

/** The questions of one use that are asked and not answered (answersOver). Every read of what is open asks this. */
export function openQuestions(set: Pick<ComplianceQuestionnaire, 'questions'>, given: Record<string, unknown>, saved: Record<string, unknown> = {}): string[] {
  const answers = answersOver(set, given, saved);
  const asked = askedQuestions(set, answers);
  return set.questions.filter(q => asked.get(q.id) === 'asked' && !fits(q, answers[q.id])).map(q => q.id);
}

/**
 * Run one use case through one question set.
 *
 * Pure, and deliberately ignorant: it never names a question or a class, so the set can grow, shrink
 * or be rewritten entirely without this function changing. That is what makes acceptance criterion 1
 * true rather than merely claimed.
 *
 * An unanswered question wins over every answered one. See the file header: defaulting it would
 * turn "nobody looked" into "looked at and fine", inside a compliance artefact.
 */
export function classifyUseCase(
  useCase: ComplianceUseCase, questionnaire: ComplianceQuestionnaire,
): ComplianceRiskVerdict {
  const byId = new Map(questionnaire.classes.map(c => [c.id, c]));
  const answers = useCase.answers ?? {};
  const reasons: ComplianceRiskVerdict['reasons'] = [];
  const unanswered: string[] = [];
  const notAsked: string[] = [];
  const asked = askedQuestions(questionnaire, answers);
  let best: ComplianceRiskClass | null = null;

  for (const question of questionnaire.questions) {
    const key = answerKey(question, answers[question.id]);
    if (key === null) {
      const state = asked.get(question.id);
      if (state === 'asked') unanswered.push(question.id);
      else if (state === 'not-asked') notAsked.push(question.id);
      continue;
    }
    const impliedId = question.implies[key];
    if (!impliedId) continue;
    const implied = byId.get(impliedId);
    if (!implied) continue;
    reasons.push({ questionId: question.id, question: question.text, answer: key, impliesClass: impliedId });
    if (!best || implied.severity > best.severity) best = implied;
  }

  const version = questionnaire.version;
  // A question still waiting for its condition's answer makes the verdict unclassified too, through
  // the condition question itself, which is then among the unanswered.
  if (unanswered.length) {
    return { class: UNCLASSIFIED, label: 'Not yet classified', reasons, unanswered, notAsked, questionnaireVersion: version };
  }
  const fallback = byId.get(questionnaire.defaultClass);
  const chosen = best ?? fallback;
  return {
    class: chosen?.id ?? questionnaire.defaultClass,
    label: chosen?.label ?? questionnaire.defaultClass,
    reasons, unanswered, notAsked, questionnaireVersion: version,
  };
}

/**
 * Which questions are asked of one use, from their `askedWhen` conditions and its answers: `asked`,
 * `not-asked` (the condition's answer rules it out) or `waiting` (the condition is not answered
 * yet). Pure, and as ignorant of ids as the classifier: the conditions are the set's own data.
 */
export function askedQuestions(
  questionnaire: Pick<ComplianceQuestionnaire, 'questions'>, answers: Record<string, unknown>,
): Map<string, 'asked' | 'not-asked' | 'waiting'> {
  const byId = new Map(questionnaire.questions.map(q => [q.id, q]));
  const out = new Map<string, 'asked' | 'not-asked' | 'waiting'>();
  const stateOf = (id: string, depth: number): 'asked' | 'not-asked' | 'waiting' => {
    const known = out.get(id);
    if (known) return known;
    const cond = byId.get(id)?.askedWhen;
    let state: 'asked' | 'not-asked' | 'waiting' = 'asked';
    // A chain deeper than the set, or a loop an edit made, asks the question rather than hiding it.
    if (cond && byId.has(cond.question) && depth < byId.size) {
      const parent = stateOf(cond.question, depth + 1);
      const key = answerKey(byId.get(cond.question), answers[cond.question]);
      if (parent === 'not-asked') state = 'not-asked';
      else if (key === null) state = 'waiting';
      else if (cond.in) state = cond.in.includes(key) ? 'asked' : 'not-asked';
      else if (cond.notIn) state = cond.notIn.includes(key) ? 'not-asked' : 'asked';
    }
    out.set(id, state);
    return state;
  };
  for (const q of questionnaire.questions) stateOf(q.id, 0);
  return out;
}

// ── Reading and writing ──────────────────────────────────────────────────────────────────────

/**
 * Write one of the compliance records, and tell the live stream.
 *
 * The emit lives HERE rather than at each door, so the HTTP route and the MCP tool cannot come to
 * differ about whether an operator watching the tab sees a change. A tool that hands its write to a
 * silent service is the same defect as a tool that never emitted, and it hides better.
 *
 * The scheduled monthly report writes through here too and emits with everything else: a report
 * appearing while somebody has the tab open is exactly the case the stream exists for.
 *
 * ON ITS VERSION, as every write of these records: `build` gets the stored value and runs again when
 * another writer was first. With `expectVersion`, the version the caller read, a record written since
 * is refused (DocVersionConflict). Answers the value as stored and its version.
 */
async function writeSystemRecord<T>(
  storage: Storage, nodeId: string, key: string, tag: string, build: (stored: unknown) => T | Promise<T>, expectVersion?: number,
): Promise<{ value: T; version: number }> {
  const rec = await updateMemoryRecord(storage, systemGhiiFor(nodeId), key, async (cur) => {
    const version = cur?.version ?? 0;
    if (expectVersion !== undefined && expectVersion !== version) throw new DocVersionConflict(version, cur?.value ?? null);
    return { value: await build(cur?.value), visibility: 'private', tags: ['compliance', tag], ttlHours: null };
  });
  emitChange('compliance');
  return { value: rec!.value as T, version: rec!.version };
}

/** The question set's record as stored: its value, null when the node has none, and its version, 0 then. */
export async function questionnaireRecord(storage: Storage, nodeId: string): Promise<{ value: unknown; version: number }> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), QUESTIONNAIRE_KEY);
  return { value: rec?.value ?? null, version: rec?.version ?? 0 };
}

/** The stored question set, or null when the node has none yet. */
export async function readQuestionnaire(
  storage: Storage, nodeId: string,
): Promise<ComplianceQuestionnaire | null> {
  return asQuestionnaire((await questionnaireRecord(storage, nodeId)).value);
}

const asQuestionnaire = (value: unknown): ComplianceQuestionnaire | null =>
  (value && Array.isArray((value as ComplianceQuestionnaire).questions) ? value as ComplianceQuestionnaire : null);

/**
 * `updatedAt` is optional on the way IN and always present on the way out: this function stamps it,
 * so a caller handing over a freshly validated document does not have to invent one — and cannot
 * backdate it either.
 */
export async function writeQuestionnaire(
  storage: Storage, nodeId: string,
  questionnaire: Omit<ComplianceQuestionnaire, 'updatedAt'> & { updatedAt?: string },
): Promise<ComplianceQuestionnaire> {
  return (await replaceQuestionnaireRecord(storage, nodeId, questionnaire)).questionnaire;
}

/** writeQuestionnaire on the version its caller read, with the version it is stored at. */
export async function replaceQuestionnaireRecord(
  storage: Storage, nodeId: string, questionnaire: Omit<ComplianceQuestionnaire, 'updatedAt'> & { updatedAt?: string }, expectVersion?: number,
): Promise<{ questionnaire: ComplianceQuestionnaire; version: number }> {
  const stamped = { ...questionnaire, updatedAt: new Date().toISOString() };
  const out = await writeSystemRecord(storage, nodeId, QUESTIONNAIRE_KEY, 'questionnaire', () => stamped, expectVersion);
  return { questionnaire: out.value, version: out.version };
}

const useCasesOf = (value: unknown): ComplianceUseCase[] => {
  const list = (value as { usecases?: ComplianceUseCase[] } | null | undefined)?.usecases;
  return Array.isArray(list) ? list : [];
};

export async function readUseCases(storage: Storage, nodeId: string): Promise<ComplianceUseCase[]> {
  return (await readUseCasesVersioned(storage, nodeId)).usecases;
}

/** The use cases with the version of their record, 0 when nothing is stored. */
export async function readUseCasesVersioned(storage: Storage, nodeId: string): Promise<{ usecases: ComplianceUseCase[]; version: number }> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), USECASES_KEY);
  return { usecases: useCasesOf(rec?.value), version: rec?.version ?? 0 };
}

/**
 * The use cases with each `apps` entry as the app's stored `owner/filename`: `alice/shop` is
 * `alice/shop.html` (services/app-record/app-ref.ts). The gap report matches the register exactly, so a name
 * kept as sent would leave the app reported as missing. An entry that names no app stays as sent. The
 * write and both previews (REST and MCP) call this, so a preview shows what the write stores.
 */
export async function withStoredAppNames(
  storage: Pick<Storage, 'appFilenamesAmong'>, usecases: ComplianceUseCase[],
): Promise<ComplianceUseCase[]> {
  return Promise.all(usecases.map(async uc => (Array.isArray(uc.apps)
    ? { ...uc, apps: await Promise.all(uc.apps.map(a => resolveOwnerAppRef(storage, a))) }
    : uc)));
}

export async function writeUseCases(
  storage: Storage, nodeId: string, asked: ComplianceUseCase[], updatedBy: string,
): Promise<ComplianceUseCase[]> {
  return (await replaceUseCaseRecord(storage, nodeId, () => asked, updatedBy)).usecases;
}

/**
 * Replace the register with what `build` makes of the stored one, on the version it is read at. The
 * node stamps each entry that is new or changed (doc-stamps.ts); a stamp in the request is not read.
 */
export async function replaceUseCaseRecord(
  storage: Storage, nodeId: string, build: (stored: ComplianceUseCase[]) => ComplianceUseCase[] | Promise<ComplianceUseCase[]>, updatedBy: string, expectVersion?: number,
): Promise<{ usecases: ComplianceUseCase[]; version: number }> {
  const out = await writeSystemRecord(storage, nodeId, USECASES_KEY, 'usecases', async (value) => {
    const stored = useCasesOf(value);
    const named = await withStoredAppNames(storage, await build(stored));
    return { usecases: stampChanged(stored as unknown as Entry[], named as unknown as Entry[], updatedBy, new Date().toISOString()) as unknown as ComplianceUseCase[] };
  }, expectVersion);
  return { usecases: out.value.usecases, version: out.version };
}

// ── The scheduled monthly snapshots ──────────────────────────────────────────────────────────

/** One key per stored report: twelve a year from the schedule, plus whatever a person saves. */
export const reportKeyFor = (id: string): string => `compliance.report.${id}`;
const REPORT_PREFIX = 'compliance.report.';
/** How many report names one page of the list asks for. */
const REPORT_PAGE = 500;

/** A month the schedule wrote. */
const MONTHLY_ID = /^\d{4}-(0[1-9]|1[0-2])$/;
/** A moment a person saved, to the minute. */
const MANUAL_ID = /^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])-([01]\d|2[0-3])[0-5]\d$/;

/** Whether an id is one the store recognises at all, and which kind of thing wrote it. */
export function storedReportKind(id: string): 'monthly' | 'manual' | null {
  if (MONTHLY_ID.test(id)) return 'monthly';
  if (MANUAL_ID.test(id)) return 'manual';
  return null;
}

/**
 * The id for a snapshot taken now, to the minute.
 *
 * Minute precision on purpose: a double-click writes one record rather than two identical ones a
 * second apart, and a person who deliberately saves twice in a minute meant the second one.
 */
export function snapshotIdFor(now: Date): string {
  const p = (n: number, w = 2) => String(n).padStart(w, '0');
  return `${now.getUTCFullYear()}-${p(now.getUTCMonth() + 1)}-${p(now.getUTCDate())}`
    + `-${p(now.getUTCHours())}${p(now.getUTCMinutes())}`;
}

/** Store one report. Overwrites, because re-running the same id must not leave two answers. */
export async function writeStoredReport(
  storage: Storage, nodeId: string, id: string, report: unknown,
): Promise<void> {
  await writeSystemRecord(storage, nodeId, reportKeyFor(id), 'report', () => report);
}

export async function readStoredReport(
  storage: Storage, nodeId: string, id: string,
): Promise<unknown | null> {
  const rec = await storage.getMemory(systemGhiiFor(nodeId), reportKeyFor(id));
  return rec?.value ?? null;
}

export interface StoredReportEntry {
  id: string;
  /** `monthly` came from the schedule; `manual` is a moment somebody chose to keep. */
  kind: 'monthly' | 'manual';
  generated_at: string;
}

/**
 * Which reports are stored, newest first — the index, never the bodies.
 *
 * Every page of the list is read: the keys come in name order, so one page of a long list held the
 * oldest reports and left the newest out (security review portion 52, F-5563219743).
 *
 * Listing metadata rather than values on purpose: a year of reports is a large read, and the caller
 * wants to know what exists before choosing one. Sorting on the id rather than on `generated_at`
 * keeps a re-run month in its own place in the year instead of jumping to the top of the list.
 */
export async function listStoredReports(
  storage: Storage, nodeId: string,
): Promise<StoredReportEntry[]> {
  const items: MemoryMetaRow[] = [];
  for (let after: { key: string; ownerGaii: string } | undefined; ;) {
    const page = await storage.listAllMemoryMeta({
      ownerPrefix: systemGhiiFor(nodeId), prefix: REPORT_PREFIX, limit: REPORT_PAGE, after, excludeVersionRows: true,
    });
    items.push(...page.items);
    if (page.items.length < REPORT_PAGE) break;
    after = page.items.at(-1);
  }
  return items
    .map(r => {
      const id = r.key.slice(REPORT_PREFIX.length);
      // A `.version.N` row would otherwise appear as a report called "2026-08.version.3".
      const kind = storedReportKind(id);
      return kind ? { id, kind, generated_at: r.updatedAt } : null;
    })
    .filter((r): r is StoredReportEntry => r !== null)
    .sort((a, b) => b.id.localeCompare(a.id));
}

/**
 * The set to classify against: the stored one, or the seed when nothing has been stored.
 *
 * Never null, because a report that could not classify would have to explain why, and "nothing has
 * been written yet" is not a sentence an auditor should ever have to read.
 *
 * NOTHING SEEDS THIS AT BOOT, deliberately. This fallback IS the mechanism: a node whose operator
 * never opens the compliance surface never gains a record, and the first save is what materialises
 * one. Seeding at boot would write a record onto every node in the world — most of them run by
 * somebody with no interest in this — to save a read that already has an answer.
 */
export async function effectiveQuestionnaire(
  storage: Storage, nodeId: string,
): Promise<ComplianceQuestionnaire> {
  return (await effectiveQuestionnaireVersioned(storage, nodeId)).questionnaire;
}

/**
 * The same set with the version of the record it was read from, 0 when the node has none. Both come
 * from one read: a version read afterwards may belong to a set another writer stored meanwhile, and a
 * write that names it would replace that set.
 */
export async function effectiveQuestionnaireVersioned(
  storage: Storage, nodeId: string,
): Promise<{ questionnaire: ComplianceQuestionnaire; version: number }> {
  const { value, version } = await questionnaireRecord(storage, nodeId);
  return { questionnaire: await withShippedConditions(asQuestionnaire(value)), version };
}

/** A stored set as it is asked: the seed without one, and the shipped conditions where it lacks them. */
async function withShippedConditions(stored: ComplianceQuestionnaire | null): Promise<ComplianceQuestionnaire> {
  const { COMPLIANCE_QUESTIONNAIRE_SEED, builtInQuestionIds } = await import('../../data/compliance-questionnaire.js');
  if (!stored) return COMPLIANCE_QUESTIONNAIRE_SEED;
  // A set stored before the shipped questions had conditions (2026-10-29) takes them for every
  // question it still holds as shipped. A question somebody reworded keeps what they wrote, and
  // without a condition of its own it is asked of every use, as before.
  const shipped = new Set(builtInQuestionIds(stored));
  const seed = new Map(COMPLIANCE_QUESTIONNAIRE_SEED.questions.map(q => [q.id, q]));
  const ids = new Set(stored.questions.map(q => q.id));
  return {
    ...stored,
    questions: stored.questions.map((q) => {
      const cond = seed.get(q.id)?.askedWhen;
      return !q.askedWhen && cond && shipped.has(q.id) && ids.has(cond.question) ? { ...q, askedWhen: cond } : q;
    }),
  };
}
