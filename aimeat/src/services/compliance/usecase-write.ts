/**
 * @file src/services/compliance/usecase-write.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A whole write of the EU AI Act use-case register and of its question set, for REST
 *   (routes/admin/compliance.ts) and MCP (mcp/compliance.ts), and what the node says beside the
 *   answers of a use case (`answerSentBy`, doc-stamps.ts), which usecase-patch.ts uses too.
 *
 *   ON THE VERSION THE CALLER READ. A read answers `record_version`; a whole write that names it is
 *   refused (409 VERSION_CONFLICT, with the record as it is now) when another writer stored the record
 *   since. Without it the write replaces the record, as it always has.
 *
 *   `evidence` AND `maker` SENT BY AN AGENT are compared with the node's own draft, which is composed
 *   only when a call brings such an answer that is new or changed. A person signed in themselves is not
 *   checked: they are the one the register answers to, and the draft reads the whole node.
 * @structure UseCasePatchError · markUseCases() · replaceUseCases() · replaceQuestionnaire()
 * @usage
 *   const out = await replaceUseCases({ storage, config }, { usecases, record_version: 4 }, { by: 'alice@node', forSomeone: false });
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52: F-83690b617c, F-fdc741c9cb). A
 *     person who takes an answer over in a whole write clears who sent it (takenOver).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { stableStringify } from '../../utils/stable-json.js';
import { DocVersionConflict, markSenders, needsProof, type AnswerSender } from '../compliance-record/doc-stamps.js';
import { draftRegisterFromActivity } from './draft.js';
import {
  effectiveQuestionnaire, questionnaireRecord, readUseCasesVersioned, replaceQuestionnaireRecord, replaceUseCaseRecord, withStoredAppNames,
  type ComplianceQuestionnaire, type ComplianceUseCase,
} from '../compliance-record/register.js';
import { settleAnswers, unknownReply, type UnknownAnswer } from './usecase-answers.js';

type Deps = { storage: Storage; config: AimeatConfig };

/** A refusal with the HTTP status, the code and the details REST and MCP both answer. */
export class UseCasePatchError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: Record<string, unknown>) {
    super(message); this.name = 'UseCasePatchError';
  }
}

const answersOf = (u: ComplianceUseCase | undefined) => ({ answers: u?.answers ?? {}, sources: u?.answerSources ?? {}, sentBy: u?.answerSentBy ?? {} });

const withoutSender = ({ answerSentBy: _sent, ...rest }: ComplianceUseCase): ComplianceUseCase => rest;

/**
 * The answers whose mark the sent entry leaves out while it carries `answerSentBy`: that is how the
 * register page says that the person gives the answer themselves (markSenders reads it for a person
 * only). An entry without the field says nothing about the marks, so they stay.
 */
const takenOver = (stored: ComplianceUseCase | undefined, sent: ComplianceUseCase): string[] =>
  (sent.answerSentBy ? Object.keys(stored?.answerSentBy ?? {}).filter(q => !Object.hasOwn(sent.answerSentBy!, q)) : []);

/** The answers the node's draft holds, by use case: the drafted entries, and the makers' answers to stored ones. */
async function draftedAnswers(deps: Deps): Promise<Map<string, { answers: Record<string, unknown>; sources: Record<string, unknown> }>> {
  const draft = await draftRegisterFromActivity(deps.storage, deps.config);
  return new Map([
    ...draft.usecases.map(u => [u.id, answersOf(u)] as const),
    ...draft.makerUpdates.map(u => [u.usecase_id, { answers: u.answers, sources: u.answerSources }] as const),
  ]);
}

/**
 * The entries with `answerSentBy` as the node decides it; a value the caller sent there is dropped.
 * Answers a function of the stored entries, so a write that runs again on a newer record compares
 * with that record and reads the draft once.
 */
export async function markUseCases(
  deps: Deps, before: readonly ComplianceUseCase[], asked: readonly ComplianceUseCase[], sender: AnswerSender,
): Promise<(stored: readonly ComplianceUseCase[]) => ComplianceUseCase[]> {
  const was = new Map(before.map(u => [u.id, u]));
  const drafted = sender.forSomeone && asked.some(u => needsProof(answersOf(was.get(u.id)), answersOf(u))) ? await draftedAnswers(deps) : null;
  return (stored) => {
    const byId = new Map(stored.map(u => [u.id, u]));
    return asked.map((u) => {
      const own = drafted?.get(u.id);
      const kept = byId.get(u.id);
      const touched = new Set([...(sender.touched ?? []), ...takenOver(kept, u)]);
      const sentBy = markSenders(answersOf(kept), answersOf(u), { ...sender, touched }, (q, value, word) => !sender.forSomeone
        || (own?.sources[q] === word && stableStringify(own.answers[q]) === stableStringify(value)));
      return sentBy ? { ...withoutSender(u), answerSentBy: sentBy } : withoutSender(u);
    });
  };
}

function versionConflict(err: DocVersionConflict, what: string, field: 'usecases' | 'questionnaire'): UseCasePatchError {
  const now = err.doc as Record<string, unknown> | null;
  return new UseCasePatchError(409, 'VERSION_CONFLICT',
    `${what} changed after it was read, so nothing was stored. It is now at record_version ${err.version}: read it again, put your change into it and send it with that number.`,
    { record_version: err.version, [field]: field === 'usecases' ? now?.usecases ?? [] : now });
}

/** Replace the use-case register. Refuses with UseCasePatchError 409 on a version that is not the present one. */
export async function replaceUseCases(
  deps: Deps, doc: { usecases: ComplianceUseCase[]; record_version?: number }, sender: AnswerSender, opts: { dryRun?: boolean } = {},
): Promise<{ usecases: ComplianceUseCase[]; record_version: number; unknown_answers?: UnknownAnswer[]; unknown_note?: string }> {
  const { storage, config } = deps;
  try {
    const [stored, set] = await Promise.all([readUseCasesVersioned(storage, config.nodeId), effectiveQuestionnaire(storage, config.nodeId)]);
    if (doc.record_version !== undefined && doc.record_version !== stored.version) {
      throw new DocVersionConflict(stored.version, { usecases: stored.usecases });
    }
    const { usecases: asked, unknown } = settleAnswers(set, stored.usecases, doc.usecases);
    const mark = await markUseCases(deps, stored.usecases, asked, sender);
    if (opts.dryRun) return { usecases: await withStoredAppNames(storage, mark(stored.usecases)), record_version: stored.version, ...unknownReply(unknown) };
    const out = await replaceUseCaseRecord(storage, config.nodeId, mark, sender.by, doc.record_version);
    return { usecases: out.usecases, record_version: out.version, ...unknownReply(unknown) };
  } catch (err) {
    if (err instanceof DocVersionConflict) throw versionConflict(err, 'The use-case register', 'usecases');
    throw err;
  }
}

/** Replace the question set. Refuses as replaceUseCases does. */
export async function replaceQuestionnaire(
  deps: Deps, doc: Omit<ComplianceQuestionnaire, 'updatedAt'> & { updatedAt?: string; record_version?: number }, opts: { dryRun?: boolean } = {},
): Promise<{ questionnaire: ComplianceQuestionnaire; record_version: number }> {
  const { record_version, ...set } = doc;
  const { storage, config } = deps;
  try {
    if (opts.dryRun) {
      const now = await questionnaireRecord(storage, config.nodeId);
      if (record_version !== undefined && record_version !== now.version) throw new DocVersionConflict(now.version, now.value);
      return { questionnaire: set as ComplianceQuestionnaire, record_version: now.version };
    }
    const out = await replaceQuestionnaireRecord(storage, config.nodeId, set, record_version);
    return { questionnaire: out.questionnaire, record_version: out.version };
  } catch (err) {
    if (err instanceof DocVersionConflict) throw versionConflict(err, 'The question set', 'questionnaire');
    throw err;
  }
}
