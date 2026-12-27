/**
 * @file src/services/decide/internal/answers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The options of a choice question on their way to the decision model and back.
 *
 *   An option may be a person's name, and it leaves the node scrubbed like everything else. The answer
 *   comes back in the names that were sent, and the caller gets its own.
 *
 *   A CACHED ANSWER BELONGS TO ANOTHER CALL'S NAMES. The cache key is what was SENT, and two people scrub to
 *   the same placeholder, so a question about bob and carol and one about dave and erin have one key. The
 *   record keeps the names of the first call, and the second caller was told to act on a person it never
 *   named (security review portion 42, F-fa71ee9fb4). The record now says which sent name each of its names
 *   was (`optionNames`), so a hit is read back to what was sent and from there to this call's own names. A
 *   record without that, written before, is used only when its names are the ones that were sent.
 * @structure OptionNames · scrubQuestions · toRecordAnswer · optionNamesOf · answersForCaller
 * @usage
 *   const { sent, optionBack } = scrubQuestions(questions, scrubber);
 *   const answers = answersForCaller(hit.record, optionBack);   // null: ask the model
 * @version-history
 *   v1.0.0 — 2026-12-23 — scrubQuestions and toRecordAnswer moved from service.ts; the names of a cached
 *     answer (security review portion 42).
 */
import type { AiDecisionAnswer, AiDecisionRecord } from '../../../storage/interface.js';
import { DecideError } from '../../decide-record/errors.js';
import type { JevQuestion } from '../limits.js';
import type { createScrubber } from '../scrub.js';
import type { SystemOneAnswer } from './systemone-client.js';

/** Per choice question: the option name as sent → the caller's own. */
export type OptionNames = Map<string, Map<string, string>>;

/** Build the scrubbed question map and the reverse map for choice option names. */
export function scrubQuestions(
  questions: Record<string, JevQuestion>, scrub: ReturnType<typeof createScrubber> | null,
): { sent: Record<string, JevQuestion>; optionBack: OptionNames } {
  const sent: Record<string, JevQuestion> = {};
  const optionBack: OptionNames = new Map();
  for (const [id, q] of Object.entries(questions)) {
    const instructions = scrub ? scrub.value(q.instructions) : q.instructions;
    if (q.type === 'choice' && q.criteria && typeof q.criteria === 'object' && !Array.isArray(q.criteria)) {
      const back = new Map<string, string>();
      const criteria: Record<string, unknown> = {};
      for (const [opt, desc] of Object.entries(q.criteria as Record<string, unknown>)) {
        const s = scrub ? scrub.text(opt) : opt;
        if (back.has(s)) {
          throw new DecideError('INVALID_REQUEST', 400,
            `Choice question '${id}' has two options that are the same once personal data is removed. Name the options by role, not by person.`);
        }
        back.set(s, opt);
        criteria[s] = scrub ? scrub.value(desc) : desc;
      }
      optionBack.set(id, back);
      sent[id] = { type: q.type, instructions, criteria };
    } else {
      sent[id] = {
        type: q.type, instructions,
        ...(q.criteria !== undefined ? { criteria: scrub ? scrub.value(q.criteria) : q.criteria } : {}),
      };
    }
  }
  return { sent, optionBack };
}

/** One answer in the record's shape, with the real option names put back. */
export function toRecordAnswer(a: SystemOneAnswer, back: Map<string, string> | undefined): AiDecisionAnswer {
  const name = (k: string): string => back?.get(k) ?? k;
  if (a.type === 'noul') return { type: 'noul', value: a.noul ?? 0 };
  const probabilities = a.probabilities
    ? Object.fromEntries(Object.entries(a.probabilities).map(([k, p]) => [a.type === 'choice' ? name(k) : k, p]))
    : undefined;
  return {
    type: a.type,
    value: a.type === 'choice' ? name(a.choice ?? '') : (a.score ?? 0),
    ...(probabilities ? { probabilities } : {}),
    ...(typeof a.confidence === 'number' ? { confidence: a.confidence } : {}),
    ...(a.legend ? { legend: a.legend } : {}),
  };
}

const namesIn = (a: AiDecisionAnswer): string[] => [String(a.value), ...Object.keys(a.probabilities ?? {})];

/** For the record: per choice question, the sent name of every option in its answer that was sent under another one. */
export function optionNamesOf(answers: Record<string, AiDecisionAnswer>, optionBack: OptionNames): Pick<AiDecisionRecord, 'optionNames'> {
  const out: Record<string, Record<string, string>> = {};
  for (const [id, back] of optionBack) {
    const a = Object.hasOwn(answers, id) ? answers[id] : undefined;
    if (!a) continue;
    const named = new Set(namesIn(a));
    const other = [...back].filter(([sent, real]) => sent !== real && named.has(real)).map(([sent, real]) => [real, sent]);
    if (other.length) out[id] = Object.fromEntries(other) as Record<string, string>;
  }
  return Object.keys(out).length ? { optionNames: out } : {};
}

/** The answers of a cached decision in this caller's own option names, or null when they cannot be told. */
export function answersForCaller(cached: Pick<AiDecisionRecord, 'answers' | 'optionNames'>, optionBack: OptionNames): Record<string, AiDecisionAnswer> | null {
  const out: Record<string, AiDecisionAnswer> = {};
  for (const [id, a] of Object.entries(cached.answers)) {
    const back = optionBack.get(id);
    if (!back || a.type !== 'choice') { out[id] = a; continue; }
    const sentAs = cached.optionNames?.[id] ?? {};
    const sentOf = (name: string): string => (Object.hasOwn(sentAs, name) ? sentAs[name] : name);
    if (namesIn(a).some(n => !back.has(sentOf(n)))) return null;
    const mine = (name: string): string => back.get(sentOf(name)) as string;
    out[id] = {
      ...a, value: mine(String(a.value)),
      ...(a.probabilities ? { probabilities: Object.fromEntries(Object.entries(a.probabilities).map(([k, p]) => [mine(k), p])) } : {}),
    };
  }
  return out;
}
