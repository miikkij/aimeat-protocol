/**
 * @file src/services/help/internal/risk.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The content risk marks of Ask someone who knows: a question, an answer or a kept answer
 *   that another account wrote carries `content_risk` for an AI reader, as the same words do in the
 *   message that brought them (services/owner/mailbox-reads.ts) and on the home's waiting list. Every read
 *   of the feature that gives such words asks here. Marks only: no word is taken out.
 * @structure QuestionWords · withQuestionRisk · withAnswerRisk · withInboxRisk · withKeptRisk
 * @usage const kept = await withKeptRisk(deps, caller, rows);
 * @version-history
 *   v1.0.0 — 2026-12-26 — Initial (security review portion 79, lead 6).
 */
import type { CallerContext } from '../../caller-context.js';
import { withWrittenRisk, writtenByOther, type WrittenRow } from '../../content/written-rows.js';
import type { HelpDeps } from '../../help-record/rules.js';

export interface QuestionWords {
  question_id: string; subject: string; question: string; tried?: string; topics: string[];
  attachments?: ReadonlyArray<{ name: string | null }>;
}
interface AnswerWords { conversation_id: string; answer: string }

/** A question another account asked, as the helper or the shared list gives it. */
const asked = <Q extends QuestionWords>(q: Q): WrittenRow<Q> => ({
  row: q, outside: true, ref: `help:${q.question_id}`,
  words: [q.subject, q.question, q.tried, q.topics.join(', '), ...(q.attachments ?? []).map(a => a.name)],
});
/** A helper's answer to the caller's own question. */
const answered = <A extends AnswerWords>(a: A): WrittenRow<A> =>
  ({ row: a, outside: true, ref: `help:answer:${a.conversation_id}`, words: [a.answer] });

/** One question another account asked. */
export async function withQuestionRisk<Q extends QuestionWords>(deps: HelpDeps, caller: CallerContext, q: Q): Promise<Q> {
  return (await withWrittenRisk(deps, caller, [asked(q)]))[0]!;
}

/** The caller's own question, with the marks on each answer. */
export async function withAnswerRisk<A extends AnswerWords, Q extends { answers: A[] }>(deps: HelpDeps, caller: CallerContext, q: Q): Promise<Q> {
  return { ...q, answers: await withWrittenRisk(deps, caller, q.answers.map(answered)) };
}

/** The three lists of the inbox. One risk read for all of them. */
export async function withInboxRisk<Q extends QuestionWords, A extends AnswerWords, M extends { answers: A[] }, B extends QuestionWords>(
  deps: HelpDeps, caller: CallerContext, inbox: { asked_of_me: Q[]; mine: M[]; board: B[] },
): Promise<{ asked_of_me: Q[]; mine: M[]; board: B[] }> {
  const rows: Array<WrittenRow<Q | A | B>> = [...inbox.asked_of_me.map(asked), ...inbox.mine.flatMap(q => q.answers.map(answered)), ...inbox.board.map(asked)];
  const marked = await withWrittenRisk(deps, caller, rows);
  // The rows come back in their order, so each list takes its own part.
  let at = 0;
  const next = <T>(n: number): T[] => marked.slice(at, at += n) as unknown as T[];
  return {
    asked_of_me: next<Q>(inbox.asked_of_me.length),
    mine: inbox.mine.map(q => ({ ...q, answers: next<A>(q.answers.length) })),
    board: next<B>(inbox.board.length),
  };
}

/**
 * The kept answers. `askedBy` is who asked; an answer with no `answered_by` is of a helper whose account
 * is gone, which is not the caller's.
 */
export async function withKeptRisk<K extends { id: string; subject: string; question: string; answer: string; topics: string[]; answered_by: string | null }>(
  deps: HelpDeps, caller: CallerContext, kept: ReadonlyArray<{ row: K; askedBy: string }>,
): Promise<K[]> {
  return withWrittenRisk(deps, caller, kept.map(({ row, askedBy }) => ({
    row, outside: !row.answered_by || writtenByOther(caller, row.answered_by) || writtenByOther(caller, askedBy),
    ref: `help:kept:${row.id}`, words: [row.subject, row.question, row.answer, row.topics.join(', ')],
  })));
}
