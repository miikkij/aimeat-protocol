/**
 * @file src/services/compliance/usecase-answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The answers of the EU AI Act register as a write takes them and as a read of one app asks
 *   for them. Which value answers a question is register.ts answerFor.
 *
 *   A WRITE takes `yes` and `no` in words as true and false. Another value the question does not know is
 *   stored as it came, because the register holds what the operator said, and named in the reply: the
 *   question stays open in the report. An answer that was stored before is never rewritten.
 * @structure UnknownAnswer · settleAnswers() · unknownReply() · savedAnswersOf()
 * @usage
 *   const { usecases, unknown } = settleAnswers(await effectiveQuestionnaire(storage, nodeId), stored, asked);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (security review portion 52, F-95aec2a29d and coherence C4). An
 *     entry of another app whose name differs in letter case gives no answers (savedAnswersOf).
 */
import type { Storage } from '../../storage/interface.js';
import { stableStringify } from '../../utils/stable-json.js';
import { appsNamed } from './app-scan.js';
import { fits, readUseCases, type ComplianceQuestionnaire, type ComplianceUseCase } from '../compliance-record/register.js';

/** An answer the question does not know, with the ones it takes. */
export interface UnknownAnswer { usecase_id: string; question: string; value: unknown; accepted: string[] }

/** How many unknown answers one reply names: a register of 500 entries in one wrong form would fill the caller's context. */
const UNKNOWN_NAMED = 50;

const WORDS: Record<string, boolean> = { yes: true, no: false, true: true, false: false };

/** The entries with the words yes and no as true and false where they are new, and the answers no question knows. */
export function settleAnswers(
  set: Pick<ComplianceQuestionnaire, 'questions'>, stored: readonly ComplianceUseCase[], asked: readonly ComplianceUseCase[],
): { usecases: ComplianceUseCase[]; unknown: UnknownAnswer[] } {
  const byId = new Map(stored.map(u => [u.id, u]));
  const unknown: UnknownAnswer[] = [];
  const usecases = asked.map((u) => {
    if (!u.answers) return u;
    const was = byId.get(u.id)?.answers ?? {};
    const answers = { ...u.answers };
    for (const q of set.questions) {
      const value = answers[q.id];
      if (value === undefined || value === null) continue;
      const fresh = !Object.hasOwn(was, q.id) || stableStringify(was[q.id]) !== stableStringify(value);
      const word = typeof value === 'string' ? WORDS[value.trim().toLowerCase()] : undefined;
      if (fresh && q.type === 'boolean' && word !== undefined) { answers[q.id] = word; continue; }
      if (!fits(q, value) && unknown.length < UNKNOWN_NAMED) {
        unknown.push({ usecase_id: u.id, question: q.id, value, accepted: q.type === 'boolean' ? ['true', 'false'] : (q.options ?? []).map(o => o.value) });
      }
    }
    return { ...u, answers };
  });
  return { usecases, unknown };
}

/** The reply's part about unknown answers; nothing when every answer fits. */
export const unknownReply = (unknown: readonly UnknownAnswer[]): { unknown_answers?: UnknownAnswer[]; unknown_note?: string } => (unknown.length ? {
  unknown_answers: [...unknown],
  unknown_note: 'These answers were kept as they came, and their questions stay open: the question set does not know them. Send each again with one of the values it accepts.',
} : {});

/**
 * The answers the register holds for one app, `owner/filename`; none when no entry names it. An entry
 * that writes the name another way is read beside the owner's other apps, as in the gap list: it may
 * be the exact name of one of them.
 */
export async function savedAnswersOf(storage: Storage, nodeId: string, ref: string): Promise<Record<string, unknown>> {
  const usecases = await readUseCases(storage, nodeId);
  const refs = usecases.flatMap(u => u.apps ?? []);
  let named = appsNamed(refs, [ref]);
  if ([...named.keys()].some(a => a !== ref)) {
    const ownerName = ref.slice(0, ref.indexOf('/'));
    const { apps } = await storage.listApps({ ownerGaii: `${ownerName}@${nodeId}`, limit: 1000, adminView: true });
    named = appsNamed(refs, [ref, ...apps.map(a => `${ownerName}/${a.filename}`)]);
  }
  return usecases.filter(u => (u.apps ?? []).some(a => named.get(a) === ref)).at(-1)?.answers ?? {};
}
