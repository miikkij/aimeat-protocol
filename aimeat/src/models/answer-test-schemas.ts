/**
 * @file src/models/answer-test-schemas.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The record of the visibility answer test: what AI answer services said about the
 *   owner's company when they were asked the questions a customer asks (opening hours, services and
 *   prices, location, contact), compared with the company's own public facts.
 *
 *   ONE KEY PER MONTH, `signals.visibility.test.<YYYY-MM>`, in the owner's own namespace. A second
 *   run in the same month replaces the record, so a year of tests costs twelve keys. Months older
 *   than ANSWER_TEST_RETAIN_MONTHS are deleted when a new month is written.
 *
 *   `signals.` is a reserved owner prefix (utils/reserved-keys.ts): only the service in
 *   services/visibility/answer-test.ts writes these keys, never the memory API.
 *
 *   WHAT IS IN IT: the questions (made of public facts only), each service's answer as it came from
 *   the provider's API, the source the service named, the verdict and a proposed correction. No
 *   visitor data and nothing the company did not publish itself.
 * @structure keys · ANSWER_KINDS · ANSWER_VERDICTS · AnswerTestRecord · AnswerTestQuestion · AnswerTestAnswer
 * @usage import { answerTestKey, type AnswerTestRecord } from '../models/answer-test-schemas.js';
 * @version-history
 *   v1.0.0 — 2026-12-05 — Initial (wish-n-kyvyystesti-mit-teko-lyt-sanovat-yrityksest).
 */

export const ANSWER_TEST_PREFIX = 'signals.visibility.test.';
export const answerTestKey = (month: string): string => `${ANSWER_TEST_PREFIX}${month}`;
/** How many monthly records are kept: a year. */
export const ANSWER_TEST_RETAIN_MONTHS = 12;

/** What a question is about. A closed list, so every record ever written reads the same way. */
export const ANSWER_KINDS = ['hours', 'services', 'location', 'contact'] as const;
export type AnswerKind = (typeof ANSWER_KINDS)[number];

/**
 * `right`: the answer agrees with the public facts. `wrong`: it states something the facts
 * contradict. `none`: the service said it has no information. `failed`: the service could not be
 * asked (the provider refused, the balance ran out). `unchecked`: the answer came, and the
 * comparison could not run.
 */
export const ANSWER_VERDICTS = ['right', 'wrong', 'none', 'failed', 'unchecked'] as const;
export type AnswerVerdict = (typeof ANSWER_VERDICTS)[number];

/** What the owner can do about an answer that is not right. The page says each in the reader's language. */
export const ANSWER_SUGGESTIONS = ['fix_source', 'make_findable', 'publish_page'] as const;
export type AnswerSuggestionCode = (typeof ANSWER_SUGGESTIONS)[number];

export interface AnswerTestAnswer {
  /** The service's id (services/visibility/internal/answer-test-questions.ts ANSWER_SERVICES). */
  service: string;
  verdict: AnswerVerdict;
  /** What the service said, as it came from the provider's API, cut to 600 characters. Null when it could not be asked. */
  said: string | null;
  /** The page the service named as its source, when it named one. */
  source: string | null;
  /** The proposed correction for an answer that is wrong or has no information. */
  suggestion: { code: AnswerSuggestionCode; text: string } | null;
  /** Why the service could not be asked or the answer could not be compared, as a sentence. */
  note: string | null;
}

export interface AnswerTestQuestion {
  kind: AnswerKind;
  /** The question as it was sent. */
  question: string;
  /** The company's own public fact the answers are compared with, as one line. */
  fact: string;
  answers: AnswerTestAnswer[];
}

export interface AnswerTestServiceSummary {
  id: string;
  name: string;
  /** The model the answers came from, as the provider names it. */
  model: string;
  right: number;
  wrong: number;
  none: number;
  failed: number;
  unchecked: number;
}

export interface AnswerTestRecord {
  type: 'aimeat.visibility.answer_test';
  month: string;
  ran_at: string;
  /** Who started the run: the owner on the page or through a tool, or the monthly job. */
  by: 'owner' | 'monthly';
  company: { id: string; slug: string; name: string };
  /** When the public facts the answers were compared with were last changed. */
  facts_updated_at: string;
  /** The language the questions were asked in. */
  language: string;
  services: AnswerTestServiceSummary[];
  questions: AnswerTestQuestion[];
  totals: { asked: number; right: number; wrong: number; none: number; failed: number; unchecked: number };
  /** What the run cost the owner's AI balance, in USD, and whether every call reported its own charge. */
  cost_usd: number;
  cost_exact: boolean;
  /** The model that compared the answers with the facts. Null when no answer needed comparing. */
  compared_by: string | null;
  /** The sentence that travels with every result: the answers came from an API. */
  reading: string;
}
