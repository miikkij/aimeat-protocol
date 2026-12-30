/**
 * @file src/utils/schema-pattern.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The one way a JSON schema's `pattern` (and a `patternProperties` or `propertyNames`
 *   pattern) runs on this node: checked where a schema is written, and bounded in time where it runs
 *   (secaudit 2026-12, portion 25, F-266b9b6454 and the coherence review's C1).
 *
 *   WHY. A schema is written by one account and enforced against what another sends: an app tool's
 *   inputSchema against every caller, a lock on a key against every write under it, a workspace's
 *   schemas against every member, a receiver's schema against the outside program. Ajv compiled each
 *   pattern into a native RegExp and ran it on the node's main thread with no limit, so `^(a+)+$`
 *   against 30 characters held every request on the node for seconds, and 40 characters for hours.
 *   The node already had the two defences for an account's regular expression
 *   (utils/regex-safety.ts); a schema's pattern did not go through them.
 *
 *   WHERE A SCHEMA IS WRITTEN: schemaPatternReason() and unsafeSchemaPatterns() refuse a pattern with
 *   a shape that can take exponential time (a repeat inside a repeat, overlapping alternatives under a
 *   repeat, adjacent overlapping repeats; unsafeRegexReason) or a back reference, with the code
 *   SCHEMA_PATTERN_UNSAFE, the pattern and the reason in the words. validateSchemaItself
 *   (services/schema-validator.ts) asks it, and so do the other places a schema is stored
 *   (an app's tool manifest, a workspace's spaces, a cortex's components).
 *
 *   WHERE IT RUNS: schemaRegExp() is Ajv's `code.regExp` engine for both validators in
 *   schema-validator.ts, so every schema path follows, and intake.ts asks the same answer.
 *   - A pattern that passes the check runs natively on an input short enough that its worst case is
 *     small: regexDegree() gives the power of the length that bounds one match (a pattern the check
 *     passes can still be polynomial: `.*a.*a.*b` took 24 s on 1 024 characters), and the input may
 *     be as long as PLAIN_STEPS allows at that power, at most PLAIN_MAX. A pattern with no open repeat
 *     has a most of steps of its own (regexStepBound) and runs natively whatever the input's length,
 *     so an ordinary list's answer does not depend on how busy the machine is. A longer input runs
 *     under testWithin with MATCH_LIMIT_MS.
 *   - A pattern stored before this check that fails it is not refused and does not stop compiling:
 *     every match runs under testWithin, and the owner's log hears of the pattern once. Its ordinary
 *     inputs match in microseconds, so the tool, the lock or the receiver keeps working; only the input
 *     that would have held the node is cut off. The next write of that schema is refused with the reason.
 *   - A match that reaches its limit has no answer, so it gives none: it throws SchemaPatternUndecided,
 *     and the caller that ran the validator refuses the whole value, saying which text could not be
 *     checked against which pattern in time (undecidedPatternRefusal). A boolean would be wrong in one
 *     direction or the other: "does not match" under `not`, `anyOf`, `oneOf` or `if` lets through a
 *     value the schema forbids. One validation (withPatternBudget, which schema-validator.ts wraps
 *     around every run) has VALUE_BUDGET_MS of timed matching, and one turn of the event loop
 *     TURN_BUDGET_MS whatever it validates; past either, a match that would need the time limit
 *     throws at once, so a value or a batch with thousands of hostile strings cannot multiply the
 *     limit. A native match on a short input is not counted: its length already bounds it, and an
 *     ordinary batch of five hundred rows is never cut short. A timed match decided within its limit
 *     keeps its true answer.
 * @structure SCHEMA_PATTERN_UNSAFE · schemaPatternReason() · unsafeSchemaPatterns() · schemaPatternRefusal() ·
 *   schemaRegExp() (Ajv's code.regExp engine) · withPatternBudget() · withDeadline() · SchemaRegExp ·
 *   SchemaPatternUndecided · undecidedPatternRefusal()
 * @usage
 *   new Ajv({ code: { regExp: schemaRegExp } });
 *   const refused = schemaPatternRefusal(schema, 'The schema'); if (refused) return fail(refused.status, refused.code, refused.message);
 *   try { ok = withPatternBudget(() => validate(value)); }
 *   catch (err) { if (!(err instanceof SchemaPatternUndecided)) throw err; const { path, message } = undecidedPatternRefusal(err, value); … }
 * @version-history
 *   v1.2.0 — 2026-12-30 — schemaPatternRefusal also refuses a schema whose branches multiply
 *     (utils/schema-cost.ts), and withDeadline lets a match run inside a function that has a time limit of
 *     its own (security review portion 98, V8-3).
 *   v1.1.3 — 2026-12-26 — A pattern of fixed size (an address, a date with a time) runs without a time limit;
 *     a list of three thousand of them was refused when the budget ran out (security review portion 76).
 *   v1.1.2 — 2026-12-26 — The length a pattern runs natively on is also bounded by the choices written in
 *     it (regexChoiceFactor), so one with many of them runs under the time limit (portion 76, F-3661965e20).
 *   v1.1.1 — 2026-12-23 — A match that reached its time limit while the thread got no processor time is
 *     tried again: on a machine at full load a long ordinary text was refused as undecided.
 *   v1.1.0 — 2026-12-17 — A match past its time limit or past the budget throws SchemaPatternUndecided
 *     instead of answering "does not match": under `not`, `anyOf`, `oneOf` or `if` that answer let a
 *     forbidden value through once a few long strings had spent the budget (security review portion 25,
 *     fix FY4). undecidedPatternRefusal() gives the caller the path and the words of the refusal.
 *   v1.0.1 — 2026-12-17 — Moved from services/ to utils/ with regex-safety.ts, so the classification
 *     family's index reaches it without an import cycle; the budget is charged with the thread's CPU
 *     time.
 *   v1.0.0 — 2026-12-17 — Initial (secaudit 2026-12, portion 25, F-266b9b6454).
 */
import { logger } from './logger.js';
import { regexBackReferences, regexChoiceFactor, regexDegree, regexStepBound, testWithin, unsafeRegexReason } from './regex-safety.js';
import { schemaBranchesRefusal, type SCHEMA_TOO_BRANCHED } from './schema-cost.js';

/** The code a refused pattern is named with, in every message that refuses one. */
export const SCHEMA_PATTERN_UNSAFE = 'SCHEMA_PATTERN_UNSAFE' as const;

/** The work one native match may do: the input length to the pattern's degree stays under this. */
const PLAIN_STEPS = 50_000;
/** The longest input any pattern runs natively on. */
const PLAIN_MAX = 4096;
/** The time limit of one timed match, in milliseconds. */
const MATCH_LIMIT_MS = 25;
/** How many times one match may run when it reached the limit without getting that CPU time. */
const STARVED_TRIES = 4;
/**
 * The share of the limit, as CPU time, at which a match counts as having used it. Windows counts a
 * thread's time in steps of 15.6 ms, so one step (0.63 of the limit) says nothing about the match.
 */
const USED_SHARE = 0.8;
/** The timed matching one validation may do, in milliseconds. */
const VALUE_BUDGET_MS = 100;
/** The timed matching one turn of the event loop may do, in milliseconds, whatever validations it runs. */
const TURN_BUDGET_MS = 500;
/** How much of a pattern a message or a log line quotes. */
const QUOTE_MAX = 200;

const quote = (pattern: string): string => JSON.stringify(pattern.length > QUOTE_MAX ? `${pattern.slice(0, QUOTE_MAX)}…` : pattern);

/**
 * Why a schema's pattern may not be stored, as the end of a sentence that starts with "The pattern",
 * or null when it may. `flags` are the ones Ajv compiles with. The empty pattern matches everything
 * and is allowed.
 */
export function schemaPatternReason(pattern: string, flags = 'u'): string | null {
  if (pattern === '') return null;
  const why = unsafeRegexReason(pattern, flags);
  if (why) return why;
  const refs = regexBackReferences(pattern, flags);
  if (refs === null) return 'could not be read by the safety check, so it is not run.';
  if (refs > 0) return 'uses a back reference (\\1 or \\k<name>), which can take a very long time. Match the repeated text without one.';
  return null;
}

/** One pattern in a schema that may not be stored: where it is, the pattern, and why. */
export interface SchemaPatternProblem { at: string; pattern: string; reason: string }

/** Keys whose values are data or annotations, never a schema, so a `pattern` under them is not one. */
const NOT_SCHEMA = new Set(['enum', 'const', 'default', 'examples', 'example', 'description', 'title', '$comment']);
/** The most schema nodes one walk reads; a schema past it has its first part checked (the run time still bounds the rest). */
const WALK_MAX = 50_000;

/**
 * Every pattern in `schema` that schemaPatternReason refuses: the `pattern` keyword at any depth and
 * every key of a `patternProperties`. Data and annotations (`enum`, `default`, `x-messages` and the
 * other `x-` keys) are not read.
 */
export function unsafeSchemaPatterns(schema: unknown): SchemaPatternProblem[] {
  const out: SchemaPatternProblem[] = [];
  const stack: Array<{ v: unknown; at: string }> = [{ v: schema, at: '' }];
  let seen = 0;
  while (stack.length && seen++ < WALK_MAX) {
    const { v, at } = stack.pop() as { v: unknown; at: string };
    if (!v || typeof v !== 'object') continue;
    if (Array.isArray(v)) {
      v.forEach((child, i) => stack.push({ v: child, at: `${at}/${i}` }));
      continue;
    }
    for (const [key, child] of Object.entries(v as Record<string, unknown>)) {
      if (NOT_SCHEMA.has(key) || key.startsWith('x-')) continue;
      if (key === 'pattern' && typeof child === 'string') {
        const reason = schemaPatternReason(child);
        if (reason) out.push({ at: `${at}/pattern`, pattern: child, reason });
        continue;
      }
      if (key === 'patternProperties' && child && typeof child === 'object' && !Array.isArray(child)) {
        for (const p of Object.keys(child)) {
          const reason = schemaPatternReason(p);
          if (reason) out.push({ at: `${at}/patternProperties`, pattern: p, reason });
        }
      }
      stack.push({ v: child, at: `${at}/${key}` });
    }
  }
  return out.reverse();
}

/**
 * The refusal for storing `schema`, naming the first pattern that may not be stored, or null when
 * every pattern may. Every place that stores a schema asks this function, so it also refuses a schema
 * whose branches multiply (SCHEMA_TOO_BRANCHED, utils/schema-cost.ts). `what` names the schema for the
 * reader ("The schema", "The inputSchema of tool \"search\""). A caller with a code of its own for a bad
 * schema puts `code` in front of `message`.
 */
export function schemaPatternRefusal(schema: unknown, what = 'The schema'): { status: 400; code: typeof SCHEMA_PATTERN_UNSAFE | typeof SCHEMA_TOO_BRANCHED; message: string } | null {
  const problems = unsafeSchemaPatterns(schema);
  if (problems.length === 0) return schemaBranchesRefusal(schema, what);
  const first = problems[0] as SchemaPatternProblem;
  const more = problems.length > 1 ? ` ${problems.length - 1} more pattern${problems.length > 2 ? 's' : ''} in it ${problems.length > 2 ? 'have' : 'has'} the same problem.` : '';
  return {
    status: 400,
    code: SCHEMA_PATTERN_UNSAFE,
    message: `${what} has the pattern ${quote(first.pattern)} at ${first.at || '/'}, which ${first.reason}`
      + ` The node runs a schema's patterns against what other people send, so such a pattern could stop it for everyone.`
      + ` Rewrite the pattern and send the schema again.${more}`,
  };
}

// ─── Running a pattern ──────────────────────────────────────────────────────────────────────────

/** What Ajv needs of a compiled pattern. */
export interface SchemaRegExp {
  test(s: string): boolean;
  readonly source: string;
  readonly flags: string;
  toString(): string;
}

// process-local: the budget bounds this process's own main thread; a second process has its own thread and budget, so nothing breaks.
let turnSpentMs = 0;
// process-local: whether this thread's budget reset is queued; per thread by design.
let resetQueued = false;
// process-local: one log line per turn of this thread; a second process logs its own.
let overBudgetNoted = false;
/** The timed matching of the validation running now (withPatternBudget), or null outside one. */
// process-local: lives only while one synchronous validation runs on this thread.
let scope: { spentMs: number; until?: number } | null = null;

/**
 * Runs one validation with its own share of timed matching, VALUE_BUDGET_MS, inside the turn's
 * TURN_BUDGET_MS. Validation is synchronous, so the share is the module's while `fn` runs.
 */
export function withPatternBudget<T>(fn: () => T): T {
  const outer = scope;
  scope = { spentMs: 0 };
  try { return fn(); } finally { scope = outer; }
}

/**
 * Runs `fn` with the moment (performance.now()) at which the time limit around it ends. A timed match
 * inside a function that has a time limit of its own (utils/run-within.ts) can take that limit's stop for
 * itself, and the function would go on with a wrong answer. So after each timed match the deadline is asked
 * too, and past it the match throws. Set here, outside the limited run, because a stopped run does not
 * reach its own `finally`.
 */
export function withDeadline<T>(until: number, fn: () => T): T {
  const outer = scope;
  scope = { spentMs: outer?.spentMs ?? 0, until };
  try { return fn(); } finally {
    if (outer) outer.spentMs = scope.spentMs;
    scope = outer;
  }
}

/** The timed matching left now: the smaller of this validation's share and this turn's. */
function timeLeft(): number {
  return Math.min(TURN_BUDGET_MS - turnSpentMs, scope ? VALUE_BUDGET_MS - scope.spentMs : TURN_BUDGET_MS);
}

/** Adds `ms` of timed matching; the turn's count starts again on the next turn of the event loop. */
function charge(ms: number): void {
  turnSpentMs += ms;
  if (scope) scope.spentMs += ms;
  if (resetQueued) return;
  resetQueued = true;
  setImmediate(() => { turnSpentMs = 0; resetQueued = false; overBudgetNoted = false; }).unref();
}

/** The patterns already logged as stored before the check, so each is logged once per process. */
// process-local: each process logs a stored unsafe pattern once; a second process logs it once more, nothing breaks.
const noted = new Set<string>();
const NOTED_MAX = 1000;

function noteOnce(pattern: string, what: string, extra: Record<string, unknown> = {}): void {
  const key = `${what}\u0000${pattern}`;
  if (noted.has(key)) return;
  if (noted.size >= NOTED_MAX) noted.clear();
  noted.add(key);
  logger.warn(`schema pattern: ${what}`, { pattern: pattern.slice(0, QUOTE_MAX), ...extra });
}

/**
 * Thrown by a compiled schema pattern (schemaRegExp) whose match could not be decided in time: the
 * match reached MATCH_LIMIT_MS, or the validation's or the turn's budget was spent before it could run.
 * Every caller of an Ajv validator built with this engine catches exactly this class and refuses the
 * value (undecidedPatternRefusal); anything else thrown keeps its own handling.
 */
export class SchemaPatternUndecided extends Error {
  /** The schema's pattern. */
  readonly pattern: string;
  /** The text the pattern was matched against: a string in the value, or a property name. */
  readonly input: string;
  /** 'limit': the match ran out of its own time; 'budget': the value's or the turn's time was spent. */
  readonly why: 'limit' | 'budget';
  constructor(pattern: string, input: string, why: 'limit' | 'budget') {
    super(`schema pattern ${quote(pattern)} could not be checked in time (${why})`);
    this.name = 'SchemaPatternUndecided';
    this.pattern = pattern;
    this.input = input;
    this.why = why;
  }
}

const pointerPart = (key: string | number): string => String(key).replace(/~/g, '~0').replace(/\//g, '~1');

/**
 * Where in `value` the undecided text is, as a JSON pointer: the first string equal to it, or the
 * first property name equal to it. '/' when the walk does not find it (the walk reads at most
 * WALK_MAX nodes, as unsafeSchemaPatterns does).
 */
function pathOfText(value: unknown, text: string): string {
  if (value === text) return '/';
  // Breadth first, so the shallowest place is named; `next` reads the queue without shifting it.
  const queue: Array<{ v: unknown; at: string }> = [{ v: value, at: '' }];
  for (let next = 0; next < queue.length && next < WALK_MAX; next++) {
    const { v, at } = queue[next] as { v: unknown; at: string };
    if (!v || typeof v !== 'object') continue;
    const entries: Array<[string | number, unknown]> = Array.isArray(v) ? v.map((c, i) => [i, c]) : Object.entries(v as Record<string, unknown>);
    for (const [key, child] of entries) {
      const here = `${at}/${pointerPart(key)}`;
      if (key === text || child === text) return here;
      if (child && typeof child === 'object') queue.push({ v: child, at: here });
    }
  }
  return '/';
}

/**
 * The refusal for a value whose check met SchemaPatternUndecided: the path of the text in `value`
 * and a message that says what happened and what to do. Never "must match pattern": the pattern's
 * answer is not known, and the value is refused because it could not be checked.
 */
export function undecidedPatternRefusal(err: SchemaPatternUndecided, value: unknown): { path: string; message: string } {
  return {
    path: pathOfText(value, err.input),
    message: `could not be checked against the schema's pattern ${quote(err.pattern)} in time, so the value is refused`
      + ' (the text is long, or the value holds many long texts to check). Send shorter texts, or ask whoever wrote the schema for a simpler pattern.',
  };
}

/**
 * The input length a pattern may run natively on. A pattern of fixed size has a most of steps of its
 * own (regexStepBound), from its start, or from each place of the input when it does not begin with `^`.
 * Any other is bounded by its degree, when the pattern itself multiplies the work by regexChoiceFactor.
 */
function plainMaxFor(pattern: string, flags: string): number {
  const steps = regexStepBound(pattern, flags);
  const starts = pattern.startsWith('^') && !flags.includes('m') && steps <= PLAIN_STEPS ? PLAIN_MAX : Math.floor(PLAIN_STEPS / steps);
  const degree = regexDegree(pattern, flags);
  const factor = regexChoiceFactor(pattern, flags);
  const byLength = degree === null || factor === null || factor > PLAIN_STEPS ? 0 : Math.floor((PLAIN_STEPS / factor) ** (1 / Math.max(1, degree)));
  return Math.min(PLAIN_MAX, Math.max(starts, byLength));
}

/**
 * Ajv's `code.regExp` engine: a schema pattern compiled once, matched natively on a short input and
 * under a time limit on a longer one, and always under the limit when the pattern fails the check
 * (a pattern stored before it existed). An invalid pattern throws, as Ajv's default engine does, so a
 * schema that did not compile still does not. A match that cannot be decided in time throws
 * SchemaPatternUndecided: it never answers a boolean it does not know.
 */
export function schemaRegExp(pattern: string, flags: string): SchemaRegExp {
  const re = new RegExp(pattern, flags);
  const unsafe = schemaPatternReason(pattern, flags) !== null;
  const plainMax = unsafe ? 0 : plainMaxFor(pattern, flags);
  return {
    source: re.source,
    flags: re.flags,
    toString: () => re.toString(),
    test(s: string): boolean {
      if (s.length <= plainMax) return re.test(s);
      if (unsafe) noteOnce(pattern, 'a stored schema has a pattern the safety check refuses; it runs under a time limit until the schema is written again');
      const left = timeLeft();
      if (left < 1) {
        if (!overBudgetNoted) {
          overBudgetNoted = true;
          logger.warn('schema pattern: the time for pattern matches is spent; a value that needs one more is refused', { pattern: pattern.slice(0, QUOTE_MAX), budgetMs: TURN_BUDGET_MS });
        }
        throw new SchemaPatternUndecided(pattern, s, 'budget');
      }
      // The budget is charged with this thread's CPU time, not the wall clock: a busy machine must
      // not spend a caller's budget on time the thread did not run (check:load-dependent-timing).
      // testWithin's limit is the wall clock, so a match that reached it without using that much CPU
      // time was not slow: the machine gave the thread no turn. It is tried again, STARVED_TRIES at most.
      const limit = Math.min(MATCH_LIMIT_MS, left);
      let hit: boolean | null = null;
      let spent = 0;
      for (let tries = 0; hit === null && tries < STARVED_TRIES && spent < limit * USED_SHARE; tries++) {
        const started = process.threadCpuUsage();
        try {
          // A longer wall limit each time, so a turn of the thread is likely to fall inside it.
          hit = testWithin(re, s, limit * 2 ** tries);
        } finally {
          const used = process.threadCpuUsage(started);
          const ms = (used.user + used.system) / 1000;
          spent += ms;
          charge(ms);
        }
      }
      if (scope?.until !== undefined && performance.now() >= scope.until) throw new SchemaPatternUndecided(pattern, s, 'budget');
      if (hit === null) {
        noteOnce(pattern, 'a match reached its time limit; the value is refused', { length: s.length, limitMs: MATCH_LIMIT_MS });
        throw new SchemaPatternUndecided(pattern, s, 'limit');
      }
      return hit;
    },
  };
}
// Ajv reads `code` when it writes standalone validation code, which this node never does; it is set
// so that Ajv's code generation has a name to hold.
(schemaRegExp as unknown as { code: string }).code = 'schemaRegExp';
