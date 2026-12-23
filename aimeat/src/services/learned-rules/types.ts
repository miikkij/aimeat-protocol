/**
 * @file src/services/learned-rules/types.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The shape, limits and refusals of a learned rule: one sentence that says how a person
 *   wants their work done, made from a correction they gave to one AI, and given to every AI they use
 *   after they approve it (services/learned-rules/).
 *
 *   A PROPOSED RULE IS NOT IN FORCE. Only `approved` rules reach the MCP instructions, the handbook and
 *   the agents' directives (index-line.ts). A rule an AI wrote is an instruction to every other AI, so
 *   its approval is checked here and not left to a memory record any AI may write.
 * @structure LearnedRule · RuleCase · RuleCheck · RuleBy · limits · RuleRefusal · answering · text · line · isRuleId
 * @version-history
 *   v1.0.0 — 2026-12-23 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { CheckResult } from '../../models/learned-rule-schemas.js';

export interface RuleDeps { storage: Storage; config: AimeatConfig }

/** One sentence every AI reads in every conversation, so it stays short. */
export const MAX_RULE = 300;
export const MAX_WHEN = 150;
export const MAX_WHY = 1000;
export const MAX_CASE = 1000;
export const MAX_CASES = 5;
export const MAX_CHECKS = 60;
export const MAX_NOTE = 500;
/** Rules in force at once. Past this an AI reads so many that none of them guides it. */
export const MAX_APPROVED = 40;
/** Proposals that wait for the person at once. */
export const MAX_PROPOSED = 20;
/** Every rule of one account, the declined ones included: each connection of an AI reads them. */
export const MAX_ALL = 200;
/** A proposal nobody decided is removed after this; a no is remembered longer, so it is not asked again. */
export const PROPOSED_TTL_HOURS = 90 * 24;
export const DECLINED_TTL_HOURS = 365 * 24;
/** An approved rule nobody confirmed for this long is asked about: does it still hold? */
export const LOOK_AGAIN_DAYS = 180;
/** So many times the rule did not suit the case, since it was last confirmed, asks the same. */
export const MISFITS_TO_LOOK = 2;

/** Who did something: the principal it came through, its shown name, and whether that was an AI. */
export interface RuleBy { via: string; name: string; ai: boolean; at: string }

/** The correction as a case to try again: what was asked, what the AI did, what the person wanted. */
export interface RuleCase { id: string; asked: string; wrong: string; right: string }

/** One time an AI worked by the rule: on a case of the rule (`case_id`), or in real work. */
export interface RuleCheck { by: RuleBy; result: CheckResult; case_id?: string; note?: string }

export interface LearnedRule {
  id: string;
  /** What to do, as one sentence. */
  text: string;
  /** When it applies ("offers to customers"). Empty: always. */
  when: string;
  /** What the person corrected. */
  why: string;
  cases: RuleCase[];
  state: 'proposed' | 'approved' | 'declined';
  /** The shared matter whose returned work this came from (services/matters/). */
  matter?: string;
  /** The approved rule this one takes the place of when it is approved. */
  replaces?: string;
  proposed: RuleBy;
  approved?: RuleBy;
  declined?: RuleBy & { reason?: string };
  /** When the person last said it holds: the approval, or a later confirmation. */
  confirmed_at?: string;
  checks: RuleCheck[];
  created_at: string;
  updated_at: string;
}

export interface RuleRefusalAnswer { ok: false; status: number; code: string; message: string }
export type RuleResult<T> = { ok: true; data: T } | RuleRefusalAnswer;

/** Thrown inside a conditional write, where it stops the write, and turned into an answer outside it. */
export class RuleRefusal extends Error {
  constructor(readonly status: number, readonly code: string, message: string) { super(message); }
}

/** Run one operation and answer its refusal; any other error passes through. */
export async function answering<T>(run: () => Promise<T>): Promise<RuleResult<T>> {
  try {
    return { ok: true, data: await run() };
  } catch (err) {
    if (err instanceof RuleRefusal) return { ok: false, status: err.status, code: err.code, message: err.message };
    throw err;
  }
}

/** A trimmed string; refused when it is longer than `max`, so nothing a person approves is cut unseen. */
export function text(raw: unknown, field: string, max: number, required = false): string {
  const s = typeof raw === 'string' ? raw.trim() : '';
  if (required && !s) throw new RuleRefusal(400, 'INVALID_INPUT', `${field} is needed.`);
  if (s.length > max) throw new RuleRefusal(400, 'INVALID_INPUT', `${field} is ${s.length} characters; the most is ${max}.`);
  return s;
}
/** The same, on one line: the rule is one line of the instructions, and a line break would start another. */
export const line = (raw: unknown, field: string, max: number, required = false): string =>
  text(typeof raw === 'string' ? raw.replace(/\s+/g, ' ') : raw, field, max, required);

export const isRuleId = (id: unknown): id is string => typeof id === 'string' && /^lr_[a-z2-7]{16}$/.test(id);
