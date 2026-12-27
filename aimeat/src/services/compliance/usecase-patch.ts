/**
 * @file src/services/compliance/usecase-patch.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One entry of the EU AI Act use-case register changed in place, added (from the node's
 *   draft or as a new one), or removed, without sending the whole register.
 *
 *   WHY IT EXISTS. The register was written only as a whole document (PUT
 *   /v1/admin/compliance/usecases, aimeat_compliance_register_write part "usecases" with value). On a
 *   node with 62 entries that is about 100 kB, so an AI in a chat could not answer one open question
 *   of one entry, or take one entry from the draft, without copying every other entry back; one
 *   slip in the copy erased the rest. The records documents already took item_id with set
 *   (docs-ops.ts patchItemOp); this is the same for the register (2026-12-16, wish
 *   wish-compliance-register-edit-one-ai-use-case-at-a-time-drop-dele).
 *
 *   WHAT `set` DOES. A field in `set` replaces the stored field, and null removes it. `answers`,
 *   `answerSources` and `answerNotes` merge one question at a time instead, because answering one
 *   question must not drop the others; null removes that question's answer. Every answer `set`
 *   gives names its source in `set.answerSources` (human, ai, evidence, proposed or maker): an
 *   auditor's question is who answered, and an answer without one would read as unknown. `id`,
 *   `updatedAt` and `updatedBy` are the node's. `{ "remove": true }` alone removes the entry.
 *
 *   AN ID THE REGISTER DOES NOT HOLD is looked up in the node's draft (draft.ts): the drafted entry,
 *   with `set` applied, is added. That is how a draft is taken into the register one entry at a time.
 *   A use the node does not draft, such as a feature of the node itself, is added with
 *   `{ "add": true, "title": … }`: without `add` an unknown id is refused, so a mistyped id adds nothing,
 *   and with it an id the register already holds is refused, so an entry is never replaced by accident.
 *
 *   ON ITS VERSION. The register is one record; the change is read and written on its version
 *   (record-cas.ts updateRecord), so two writers at once do not lose each other's entry.
 * @structure UseCasePatchBodySchema · UseCasePatchError (from usecase-write.ts) · UseCasePatchResult · patchUseCase()
 * @usage
 *   await patchUseCase(storage, config, { id: 'uc-app-alice-shop-html', set: { answers: { 'q-publishes-publicly': false },
 *     answerSources: { 'q-publishes-publicly': 'human' } }, by: 'alice@node' });
 * @version-history
 *   v1.2.0 — 2026-12-24 — `{ "add": true }` adds a use case that neither the register nor the draft holds.
 *     Until now that took a write of the whole register.
 *   v1.1.0 — 2026-12-24 — Security review portion 52: who sent an answer the node cannot confirm is stored
 *     beside its source (F-fdc741c9cb), an entry that did not change keeps its stamp (F-cc64fdb73d), and
 *     an entry is added only while the register has room for it (coherence C7). An answer its question
 *     does not know is named in the reply (F-95aec2a29d).
 *   v1.0.0 — 2026-12-16 — Initial: change, add from the draft, or remove one use case.
 */
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import type { Storage } from '../../storage/interface.js';
import { emitChange } from '../event-bus.js';
import { actsForSomeone } from '../operator/principal.js';
import { UNCHANGED, updateRecord } from '../record-cas.js';
import { draftRegisterFromActivity } from './draft.js';
import { stampOne, type Entry } from '../compliance-record/doc-stamps.js';
import {
  USECASES_KEY, USE_CASES_MAX, UseCaseSchema, classifyUseCase, effectiveQuestionnaire, readUseCases, systemGhiiFor,
  withStoredAppNames, type ComplianceRiskVerdict, type ComplianceUseCase,
} from '../compliance-record/register.js';
import { settleAnswers, unknownReply, type UnknownAnswer } from './usecase-answers.js';
import { UseCasePatchError, markUseCases } from './usecase-write.js';

/**
 * The body of PATCH /v1/admin/compliance/usecases/:id: `set`, an object of the fields to change. What
 * `set` may hold is decided by checkSet below, with the reason named, on REST and MCP alike.
 */
export const UseCasePatchBodySchema = z.object({
  set: z.record(z.string().max(INPUT_LIMITS.id), z.unknown()),
});

export { UseCasePatchError };

export interface UseCasePatchResult {
  /** The entry as stored (or as it would be, on a dry run). Absent when it was removed. */
  usecase?: ComplianceUseCase;
  /** The entry's risk class after the change. */
  risk?: ComplianceRiskVerdict;
  /** True when the entry came from the node's draft. */
  added_from_draft?: true;
  /** True when the entry is new and the node's draft does not hold it (`set` with `add`). */
  added?: true;
  removed?: true;
  stored: boolean;
  total: number;
  /** The answers of this change that their question does not know: kept, and the question stays open. */
  unknown_answers?: UnknownAnswer[];
  unknown_note?: string;
}

/** The fields the node keeps for itself. */
const FIXED = new Set(['id', 'updatedAt', 'updatedBy', 'answerSentBy']);
/** The fields that merge one question at a time. */
const PER_QUESTION = new Set(['answers', 'answerSources', 'answerNotes']);
const SOURCES = new Set(['human', 'ai', 'evidence', 'proposed', 'maker']);

const isObject = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

/** Check what `set` asks before anything is read, so a wrong call costs nothing. */
function checkSet(set: unknown): Record<string, unknown> {
  if (!isObject(set) || !Object.keys(set).length) {
    throw new UseCasePatchError(400, 'INVALID_INPUT', 'set is an object of the fields to change, e.g. { "answers": { "q-publishes-publicly": false }, "answerSources": { "q-publishes-publicly": "human" } }, or { "remove": true }.');
  }
  if ('remove' in set) {
    if (set.remove !== true || Object.keys(set).length > 1) {
      throw new UseCasePatchError(400, 'INVALID_INPUT', 'remove takes true and nothing beside it: { "remove": true } removes the entry.');
    }
    return set;
  }
  if ('add' in set && set.add !== true) {
    throw new UseCasePatchError(400, 'INVALID_INPUT', 'add takes true: { "add": true, "title": "Drafting replies" } adds a new use case.');
  }
  const fixed = Object.keys(set).filter(k => FIXED.has(k));
  if (fixed.length) throw new UseCasePatchError(400, 'INVALID_INPUT', `set cannot change ${fixed.join(', ')}: the node keeps them.`);
  for (const k of PER_QUESTION) {
    if (k in set && set[k] !== null && !isObject(set[k])) {
      throw new UseCasePatchError(400, 'INVALID_INPUT', `${k} is an object keyed by question id, e.g. { "q-publishes-publicly": false }.`);
    }
  }
  const answers = isObject(set.answers) ? set.answers : {};
  const sources = isObject(set.answerSources) ? set.answerSources : {};
  const unsourced = Object.entries(answers).filter(([q, v]) => v !== null && !(q in sources)).map(([q]) => q);
  if (unsourced.length) {
    throw new UseCasePatchError(400, 'INVALID_INPUT', `Name who answered ${unsourced.join(', ')} in set.answerSources: human, ai, evidence, proposed or maker.`);
  }
  const wrong = Object.entries(sources).filter(([, v]) => v !== null && !SOURCES.has(String(v))).map(([q]) => q);
  if (wrong.length) {
    throw new UseCasePatchError(400, 'INVALID_INPUT', `answerSources for ${wrong.join(', ')} is one of human, ai, evidence, proposed or maker.`);
  }
  return set;
}

/** `set` applied to one entry: fields replaced, the three answer maps merged per question, null removes. */
function applySet(entry: ComplianceUseCase, set: Record<string, unknown>): Record<string, unknown> {
  const next: Record<string, unknown> = { ...entry };
  for (const [k, v] of Object.entries(set)) {
    if (k === 'add') continue; // what the call does, not a field of the entry
    if (PER_QUESTION.has(k)) {
      if (v === null) { delete next[k]; continue; }
      const merged: Record<string, unknown> = { ...(isObject(next[k]) ? next[k] as Record<string, unknown> : {}) };
      for (const [q, a] of Object.entries(v as Record<string, unknown>)) {
        if (a === null) delete merged[q]; else merged[q] = a;
      }
      next[k] = merged;
    } else if (v === null) {
      delete next[k];
    } else {
      next[k] = v;
    }
  }
  // An answer removed takes its source and note with it, so nothing is left naming a missing answer.
  if (isObject(set.answers)) {
    for (const [q, a] of Object.entries(set.answers)) {
      if (a !== null) continue;
      if (isObject(next.answerSources)) delete (next.answerSources as Record<string, unknown>)[q];
      if (isObject(next.answerNotes)) delete (next.answerNotes as Record<string, unknown>)[q];
    }
  }
  return next;
}

/** The entry validated as the whole register's writes validate it, with its apps as stored names. */
async function validEntry(storage: Storage, raw: Record<string, unknown>): Promise<ComplianceUseCase> {
  const parsed = UseCaseSchema.safeParse(raw);
  if (!parsed.success) {
    throw new UseCasePatchError(400, 'VALIDATION_ERROR', 'That change was not stored: '
      + parsed.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('; '));
  }
  const [named] = await withStoredAppNames(storage, [parsed.data as ComplianceUseCase]);
  return named!;
}

const parseRegister = (v: unknown): { usecases: ComplianceUseCase[] } => {
  const list = isObject(v) && Array.isArray(v.usecases) ? v.usecases as ComplianceUseCase[] : [];
  return { usecases: list };
};

const alreadyThere = (id: string): UseCasePatchError => new UseCasePatchError(409, 'ALREADY_EXISTS',
  `The register already holds a use case ${id}. Leave add out to change it, or choose another id.`);

/**
 * Change, add, or remove one use case of the node's register.
 * Refuses with UseCasePatchError: 400 for a wrong `set`, and for an added entry the full register has no
 * room for, 404 for an id neither the register nor the draft holds when `set` has no `add`, 409 for
 * `add` with an id the register holds. `forSomeone` says that the writer
 * acts for a person (an agent, an app); without it the writer's name decides.
 */
export async function patchUseCase(
  storage: Storage, config: AimeatConfig,
  input: { id: unknown; set: unknown; by: string; forSomeone?: boolean; dryRun?: boolean },
): Promise<UseCasePatchResult> {
  const id = typeof input.id === 'string' ? input.id.trim() : '';
  if (!id) throw new UseCasePatchError(400, 'INVALID_INPUT', 'item_id names the use case to change, e.g. uc-app-alice-shop-html.');
  const set = checkSet(input.set);
  const remove = set.remove === true;
  const nodeId = config.nodeId;

  const stored = await readUseCases(storage, nodeId);
  const inRegister = stored.some(u => u.id === id);
  const add = set.add === true;
  if (add && inRegister) throw alreadyThere(id);
  // The entry an id outside the register starts from: the node's draft of it, or an empty one.
  let fresh: ComplianceUseCase | null = null;
  let fromDraft = false;
  if (!inRegister) {
    if (remove) throw new UseCasePatchError(404, 'NOT_FOUND', `The register holds no use case ${id}.`);
    const draft = await draftRegisterFromActivity(storage, config);
    const found = draft.usecases.find(u => u.id === id);
    if (!found && !add) {
      throw new UseCasePatchError(404, 'NOT_FOUND', `Neither the register nor the node's draft holds a use case ${id}. part "usecases" lists the register, part "draft" the draft. To add a new one under this id, put "add": true and a title in set.`);
    }
    // The draft's verdict is not part of an entry; the classification is computed again after the change.
    const entry: Record<string, unknown> = found ? { ...found } : { id };
    delete entry.risk;
    fresh = entry as unknown as ComplianceUseCase;
    fromDraft = !!found;
  }
  const how = fromDraft ? { added_from_draft: true as const } : { added: true as const };

  const questionnaire = await effectiveQuestionnaire(storage, nodeId);
  const now = new Date().toISOString();
  const sender = {
    by: input.by, forSomeone: input.forSomeone ?? actsForSomeone({ sub: input.by }),
    touched: new Set(Object.keys(isObject(set.answers) ? set.answers : {})),
  };
  // A drafted entry is compared with itself: what the node's draft holds is what the node confirmed.
  // The answers this change gives that their question does not know; the ones stored before are not of this change.
  let unknown: UnknownAnswer[] = [];
  const build = async (base: ComplianceUseCase, inStore: boolean): Promise<ComplianceUseCase> => {
    const settled = settleAnswers(questionnaire, [base], [await validEntry(storage, { ...applySet(base, set), id })]);
    const next = settled.usecases[0]!;
    unknown = settled.unknown.filter(u => sender.touched.has(u.question));
    const [marked] = (await markUseCases({ storage, config }, [base], [next], sender))([base]);
    return stampOne(inStore ? base as unknown as Entry : undefined, marked as unknown as Entry, input.by, now) as unknown as ComplianceUseCase;
  };
  // The whole write takes USE_CASES_MAX entries; more than that, added one at a time, would make a
  // register that could never be written whole again. An entry already there is still changed and removed.
  const roomFor = (count: number): void => {
    if (count > USE_CASES_MAX) {
      throw new UseCasePatchError(400, 'VALIDATION_ERROR', `The register holds ${count - 1} use cases, and ${USE_CASES_MAX} is the most it takes. Remove one that is no longer in use, then add this one.`);
    }
  };

  if (input.dryRun) {
    if (remove) return { removed: true, stored: false, total: stored.length - 1 };
    if (fresh) roomFor(stored.length + 1);
    const next = await build(fresh ?? stored.find(u => u.id === id)!, !fresh);
    return {
      usecase: next, risk: classifyUseCase(next, questionnaire), ...(fresh ? how : {}),
      stored: false, total: stored.length + (fresh ? 1 : 0), ...unknownReply(unknown),
    };
  }

  let result: ComplianceUseCase | undefined;
  let added = false;
  let gone = false;
  const saved = await updateRecord(storage, systemGhiiFor(nodeId), USECASES_KEY, parseRegister, async (cur) => {
    const at = cur.usecases.findIndex(u => u.id === id);
    if (remove) {
      if (at < 0) return UNCHANGED;
      gone = true;
      return { usecases: cur.usecases.filter((_, i) => i !== at) };
    }
    // The draft entry is added only while the register still lacks it; one written meanwhile is changed
    // instead, unless the call asked for a new entry.
    if (add && at >= 0) throw alreadyThere(id);
    const base = at >= 0 ? cur.usecases[at]! : fresh;
    if (!base) return UNCHANGED;
    if (at < 0) roomFor(cur.usecases.length + 1);
    result = await build(base, at >= 0);
    added = at < 0;
    return { usecases: at >= 0 ? cur.usecases.map((u, i) => (i === at ? result! : u)) : [...cur.usecases, result] };
  }, { tag: 'usecases', tags: ['compliance', 'usecases'] });

  if (remove) {
    if (!gone) throw new UseCasePatchError(404, 'NOT_FOUND', `The register holds no use case ${id}.`);
    emitChange('compliance');
    return { removed: true, stored: true, total: saved.usecases.length };
  }
  if (!result) throw new UseCasePatchError(404, 'NOT_FOUND', `The register holds no use case ${id}.`);
  emitChange('compliance');
  return {
    usecase: result, risk: classifyUseCase(result, questionnaire), ...(added ? how : {}),
    stored: true, total: saved.usecases.length, ...unknownReply(unknown),
  };
}
