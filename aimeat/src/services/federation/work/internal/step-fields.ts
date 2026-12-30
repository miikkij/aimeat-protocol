/**
 * @file src/services/federation/work/internal/step-fields.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The form of a signed step's optional fields. The step is JSON inside a text field, so the
 *   guard on request bodies (middleware/input-junk.ts) does not read it: the same test runs here on the
 *   parsed step, and each field has its own type. A field the step does not carry, a null one and a
 *   field this version does not know are taken as they are; what a value means is the receiver's to judge.
 * @structure stepFieldsProblem()
 * @usage const problem = stepFieldsProblem(step); if (problem) return refuse(400, 'VALIDATION_ERROR', problem);
 * @version-history
 *   v1.0.0 — 2026-12-30 — Initial (security review portion 98, V3-5).
 */
import { findJunk } from '../../../../middleware/input-junk.js';
import { INPUT_LIMITS } from '../../../../models/input-limits.js';
import { deeperThan } from '../../../../utils/json-depth.js';
import { numberValue, objectValue } from '../../../../utils/stored-value.js';

/** A name, an id or a time. An empty one is the receiver's to refuse, with its own words. */
const isName = (v: unknown): boolean => typeof v === 'string' && v.length <= INPUT_LIMITS.key;
/** A person's words. Their length is the step's (WORK_STEP_MAX_BYTES); each reader cuts them where it stores them. */
const isWords = (v: unknown): boolean => typeof v === 'string';
const isNumber = (v: unknown): boolean => numberValue(v) !== undefined;
const isObject = (v: unknown): boolean => objectValue(v) !== undefined;
const isNames = (v: unknown): boolean => Array.isArray(v) && v.every(isName);

const FORM: Readonly<Record<string, readonly [(v: unknown) => boolean, string]>> = {
  ...Object.fromEntries(['action_id', 'requester', 'provider', 'ttl_expires_at', 'priority', 'status', 'event', 'dispute_id', 'pseudonym', 'of', 'now', 'code']
    .map(name => [name, [isName, `a text of at most ${INPUT_LIMITS.key} characters`] as const])),
  ...Object.fromEntries(['reason', 'comment'].map(name => [name, [isWords, 'a text'] as const])),
  ...Object.fromEntries(['toll', 'score', 'to_requester', 'burned', 'http'].map(name => [name, [isNumber, 'a number'] as const])),
  ...Object.fromEntries(['input', 'output', 'settlement'].map(name => [name, [isObject, 'a JSON object'] as const])),
  ...Object.fromEntries(['tracking_codes', 'open'].map(name => [name, [isNames, 'a list of texts'] as const])),
};

/** What is wrong with the form of a parsed step's optional fields, or null. */
export function stepFieldsProblem(step: object): string | null {
  if (deeperThan(step)) return 'The work step is nested too deeply.';
  const [junk] = findJunk(step, 1);
  if (junk) return `The work step holds a character no text may hold, in \`${junk.path.slice(0, 200)}\`.`;
  const fields = step as Record<string, unknown>;
  for (const [name, [fits, what]] of Object.entries(FORM)) {
    const value = fields[name];
    if (value !== undefined && value !== null && !fits(value)) return `The work step's \`${name}\` is ${what}.`;
  }
  return null;
}
