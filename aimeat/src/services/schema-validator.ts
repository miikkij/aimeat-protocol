/**
 * @file schema-validator.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Schema-lock validation service — compiles JSON Schemas (Ajv, cached) and
 *   validates memory writes against the applicable lock. Also validates schemas themselves
 *   before they are registered (validateSchemaItself). Since v1.2.0 every memory write is
 *   also checked against the workspace manifest's write guards (services/place/write-guards.ts)
 *   here, so one call site covers the REST, MCP and publish surfaces alike.
 * @version-history
 *   2026-12-31 — The list of violations has a limit of its own (toViolations): 250 kB of refused items got an
 *     answer of 59 MB. The size of a value is asked as a schema (smallEnoughToList) before the validator
 *     that lists every violation sees it, and each validator is called where it is chosen (code scanning #1998, #1999).
 *   2026-12-30 — One check of a value has a time limit (runCheck); a small value under a schema whose work is
 *     bounded runs without it, as before. `uniqueItems` takes one pass (utils/unique-items.ts), and a schema
 *     whose branches multiply is refused where it is written (security review portion 98, V8-3).
 *   2026-12-30 — schemaUrlOf: a refusal by a write guard names no schema address (it read `undefined`).
 *   2026-12-26 — The validator that lists every violation is called in one place, after the size of the value
 *     is asked. Under a stored schema that is too wide it read a value of any size (code scanning #1975).
 *   2026-12-26 — Whether a schema is too wide is counted (TOO_MANY_FIELDS). It was read from a stack overflow
 *     at compile time, which on another machine came at the first write or not at all.
 *   2026-12-26 — A schema with too many fields at one level for the first-violation validator is refused
 *     where it is set, and a stored one governs its writes through the full validator; every write under
 *     such a lock failed (security review portion 72).
 *   2026-12-26 — The two caches of compiled schemas are bounded by the size of the schemas too, not by
 *     their number alone (security review portion 72, F-7e4aeccbbb).
 *   2026-12-26 — The validator that stops at the first violation and the one that lists every violation
 *     are each made in a function of their own, so no reader takes one for the other (code scanning #1973).
 *   2026-12-26 — Each schema is compiled in a validator of its own (compileForEvery), so a $id is a name in
 *     its own schema only and a schema that left the cache is released (security review portion 65).
 *     schemaCompileError(): the compile half of validateSchemaItself, which a cortex manifest reads.
 *   2026-12-25 — validateMemoryWrite takes the namespace the record is stored in, whose account's own
 *     locks govern beside the node-wide ones (Core 6.6).
 *   2026-12-20 — strictCloseNote(): the strict-lock sentence on its own, for the row path, which lists
 *     each row's fields and says why once. The memory write path's words are unchanged.
 *   2026-12-18 — validateMemoryWrite asks the first-violation validator first too, and builds the full
 *     list only for a value under 256 kB, as validateValueAgainstSchema did: a memory value of up to
 *     1 MB with a refused field in every slot built one error object per slot (code scanning #1899).
 *     Both doors share the two passes (violationsOf), and each validator is compiled at its own call
 *     site, so the first-violation pass is no longer read as the full one (#1897).
 *   2026-12-17 — A pattern match that cannot be decided in time (SchemaPatternUndecided,
 *     utils/schema-pattern.ts) refuses the value on both doors, validateValueAgainstSchema and
 *     validateMemoryWrite, with a violation (rule `pattern_undecided`) that names the path and the
 *     pattern; it answered "does not match", which under `not`, `anyOf`, `oneOf` or `if` let a forbidden
 *     value through (security review portion 25, fix FY4).
 *   2026-12-17 — Both validators compile a schema's patterns with schemaRegExp (utils/schema-pattern.ts):
 *     a short input runs natively and a longer one, or any input of a pattern stored with an unsafe
 *     shape, under a time limit; validateSchemaItself refuses such a shape with SCHEMA_PATTERN_UNSAFE
 *     (secaudit 2026-12, portion 25, F-266b9b6454).
 *   2026-12-13 — explainStrictClose() folds the extra fields a strict lock closed into one refusal that
 *     names them all and says once what the writer can do; it named a schemaMode "open" no tool takes.
 *   2026-12-08 — fromCache returns a cached entry only when it is a function (CodeQL alerts 1865-1867).
 *   2026-11-21 — explainStrictClose(): a refused extra field under a strict lock whose schema says
 *     additionalProperties: true says the lock closed it, on the write path and the batch publish.
 *   2026-11-08 — validateMemoryWrite takes the writer: the lock row a CSM owns does not govern a writer
 *     the CSM's visibility refuses, so the answer neither names the CSM's lock nor lists its fields
 *     (secaudit2026nov08b round 15, memory-write-violations-describe-unreadable-csm-lock).
 *   2026-11-07 — effectiveSchemaOf(): the schema a lock enforces, with its strict mode applied, taken
 *     out of validateMemoryWrite unchanged so the workspace row path validates a row body against
 *     the same compiled schema (services/workspace-rows/row-schema.ts; developer ruling 2026-11-07).
 *   v1.5.0 — 2026-10-05 — Both validators know the AIMEAT formats (fi-business-id, fi-personal-id,
 *     iban, fi-postal-code, phone) and the keywords x-hint, x-messages and x-same-as
 *     (input-formats.ts), so a schema an app's form checks with aimeat-validate can lock a space.
 *   v1.4.0 — 2026-09-20 — validateValueAgainstSchema asks a validator WITHOUT allErrors first, and
 *     builds the full violation list only for a value under 256 kB. The depth bound added earlier
 *     the same day did not answer the finding, and CodeQL was right to keep it open: the cost is
 *     in the WIDTH, not the depth. Measured on 40 000 refused fields: 40 001 error objects, each
 *     carrying a copy of its data because this validator is `verbose`, against two. A value over
 *     the ceiling gets the first violation and a line saying the rest was not counted, which is
 *     enough to fix a record (CodeQL resource-exhaustion-from-deep-object-traversal, alert 1643).
 *   v1.3.0 — 2026-09-13 — A violation names the property it is about (`must NOT have additional
 *     properties: "b"`, the accepted values of an enum), on both validators, and
 *     validateValueAgainstSchema also returns `violations` with path, rule and params. The batch
 *     publish kept only the generic message, so a publish refused by one new field repeated
 *     "/ must NOT have additional properties" per record and never said which field.
 *   v1.2.0 — 2026-07-07 — TARGET-009 S1: validateMemoryWrite runs checkWriteGuard first
 *     (create_only / requires_expected_version manifest policies); optional writeCtx carries
 *     the publish path's expected_version.
 *   v1.1.0 — 2026-06-10 — Register "x-default" as a no-op annotation keyword (UI pre-fill
 *     hint, e.g. "currentUser") so strict-mode schema locks accept generated schemas.
 */
import { createRequire } from 'node:module';
import type { ValidateFunction } from 'ajv';
import type { Storage } from '../storage/interface.js';
import { getStats } from './stats.js';
import { logger } from '../utils/logger.js';
import { registerInputFormats } from './schema-lock/input-formats.js';
import type { AudienceAuth } from './audience.js';
import { csmLockHiddenFromWriter } from './csm/readers.js';
import { accountOfNamespace } from './schema-lock/account.js';
import { SchemaPatternUndecided, schemaPatternRefusal, schemaRegExp, undecidedPatternRefusal, withDeadline, withPatternBudget } from '../utils/schema-pattern.js';
import { isCheapCheck, schemaCost, type SchemaCost } from '../utils/schema-cost.js';
import { runWithin } from '../utils/run-within.js';
import { registerUniqueItems } from '../utils/unique-items.js';

// CJS-ESM interop: ajv and ajv-formats are CJS packages
const require = createRequire(import.meta.url);
 
const ajvPkg = require('ajv');
const formatsPkg = require('ajv-formats');
 

const AjvClass = ajvPkg.default ?? ajvPkg;
const addFormats = formatsPkg.default ?? formatsPkg;


// Every `pattern`, `patternProperties` key and `propertyNames` pattern a schema holds is compiled by
// schemaRegExp (utils/schema-pattern.ts), not by a native RegExp: a schema is written by one account
// and run against what another sends, and a pattern with a nested repeat held the main thread for
// seconds on 30 characters (F-266b9b6454). Every validator below takes it.
interface Validator {
  compile: (schema: object) => ValidateFunction;
  validateSchema: (schema: object, throwError?: boolean) => unknown;
  addKeyword: (def: Record<string, unknown>) => void;
  removeKeyword: (keyword: string) => void;
  getKeyword: (keyword: string) => unknown;
  addFormat: (name: string, format: { type: 'string'; validate: (value: string) => boolean }) => void;
}

/**
 * What a new validator of either kind is told about the schema it compiles. It logs nothing: the library
 * prints all the code it made of a schema that fails, 400 kB for a wide one, and the error is thrown anyway.
 */
const VALIDATOR_BASE = { verbose: true, logger: false, code: { regExp: schemaRegExp } };

/**
 * A validator that lists every violation. It and firstViolationValidator are made in two functions,
 * with the option written in each: one function that took the option as a parameter made the two
 * validators one thing to a reader and to CodeQL (code scanning #1897, #1973).
 */
function everyViolationValidator(validateSchema = true): Validator {
  const v = new AjvClass({ ...VALIDATOR_BASE, allErrors: true, validateSchema }) as Validator;
  addOwnVocabulary(v);
  return v;
}

/**
 * A validator that stops at the first violation, so its cost does not grow with the number of things
 * wrong in the value. See getFirstErrorValidator for why a value somebody else chose meets it first.
 */
function firstViolationValidator(validateSchema = true): Validator {
  const v = new AjvClass({ ...VALIDATOR_BASE, allErrors: false, validateSchema }) as Validator;
  addOwnVocabulary(v);
  return v;
}

/** The formats and keywords every validator here knows beside the library's own. */
function addOwnVocabulary(v: Validator): void {
  addFormats(v);
  // "x-default" is a UI annotation (e.g. "currentUser" pre-fills the signed-in identity in
  // workspace record forms). Register it as a no-op keyword so strict-mode compile accepts it.
  v.addKeyword({ keyword: 'x-default' });
  // The formats and keywords the served aimeat-validate library checks in the browser, so a schema
  // an app's form uses can lock a workspace space unchanged (input-formats.ts).
  registerInputFormats(v);
  registerUniqueItems(v);
}

// Whether a schema is a valid draft-07 schema, asked of one validator per kind for the whole process:
// that check keeps nothing of the schema it is asked about, and compiling the draft-07 schema itself
// takes longer than compiling most schemas.
const everySchemaError = everyViolationValidator();
const firstSchemaError = firstViolationValidator();
const DRAFT_07: readonly unknown[] = [undefined, 'http://json-schema.org/draft-07/schema', 'http://json-schema.org/draft-07/schema#'];

/** A schema that names another `$schema` is checked where it is compiled, so nothing of it is kept. */
function isDraft07(schema: Record<string, unknown>): boolean {
  return !!schema && typeof schema === 'object' && DRAFT_07.includes(schema.$schema);
}

/**
 * Compile one schema in a validator of its own. The library keeps every schema it compiles, and what it
 * was compiled to, for as long as the validator lives, and it reads each `$id` as one name for all of
 * them. Schemas come from many accounts, so in a shared validator one account's `$id` was taken for
 * everybody (the next schema with it did not compile), a `$ref` could reach another account's schema,
 * and the memory of every schema ever checked stayed. What this returns holds its own schema only.
 */
function compileForEvery(schema: Record<string, unknown>): ValidateFunction {
  const draft07 = isDraft07(schema);
  if (draft07) everySchemaError.validateSchema(schema, true);
  return everyViolationValidator(!draft07).compile(schema);
}

/** compileForEvery for the validator that stops at the first violation. */
function compileForFirst(schema: Record<string, unknown>): ValidateFunction {
  const draft07 = isDraft07(schema);
  if (draft07) firstSchemaError.validateSchema(schema, true);
  return firstViolationValidator(!draft07).compile(schema);
}

// Compiled validator cache — key = JSON.stringify(schema). Bounded as an LRU (memory audit
// 2026-08-17): the values are COMPILED FUNCTIONS with closures, the keys arrive from
// user-authored workflow schemas, and an unbounded map of generated code is the most
// expensive kind of heap growth there is. Map iteration order is insertion order, so
// delete+set on hit makes the first key the least recently used.
const validatorCache = new Map<string, ValidateFunction>();
const firstErrorCache = new Map<string, ValidateFunction>();
const VALIDATOR_CACHE_MAX = 200;
// The schemas of one cache together, in characters: each entry keeps its schema and the code made of it, so
// a number alone lets 200 large schemas keep hundreds of MB. 200 ordinary ones of 2 kB are 0.4 million.
const VALIDATOR_CACHE_MAX_CHARS = 8_000_000;

/**
 * How big a value may be before the full violation list is worth building for it.
 *
 * A quarter of the per-value memory ceiling (1024 kB, src/config.ts). Above it the caller gets the
 * first violation and a line saying so, which is enough to fix a record and cannot be turned into
 * a denial of service by a caller who sends a wide one.
 */
const FULL_ERRORS_MAX_BYTES = 256 * 1024;

// THE TWO CACHES ARE READ AND WRITTEN ONLY IN THEIR OWN FUNCTION. A validator that went through a
// shared helper could come back out of the other cache as far as a reader (and CodeQL) can tell, and
// the first-violation pass would read as the full one (code scanning #1897). The shared helper only
// drops a key. The key is a schema a caller chose; each cache only ever holds compiled validators,
// and the `typeof` says so to every caller of the returned function (CodeQL
// unvalidated-dynamic-method-call).
function getValidator(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  const hit = validatorCache.get(key);
  if (typeof hit === 'function') {
    validatorCache.delete(key);
    validatorCache.set(key, hit);
    return hit;
  }
  const compiled = compileForEvery(schema);
  costOf.set(compiled, schemaCost(schema));
  makeRoom(validatorCache, key);
  validatorCache.set(key, compiled);
  return compiled;
}

/**
 * The same schema compiled to stop at the FIRST violation.
 *
 * `allErrors` is what makes a violation list worth reading, and ajv's own documentation says not to
 * use it on untrusted data: the validator walks the whole value and can build an error object per
 * violation, so a value with a hundred thousand refused fields costs a hundred thousand objects
 * (CodeQL js/resource-exhaustion-from-deep-object-traversal). A depth bound does not answer that,
 * because the cost is in the WIDTH. So the untrusted door asks this one first: it stops at the
 * first violation whatever arrives, and the full list is compiled only for a value small enough
 * that the list is worth having.
 */
function getFirstErrorValidator(schema: Record<string, unknown>): ValidateFunction {
  const key = JSON.stringify(schema);
  const hit = firstErrorCache.get(key);
  if (typeof hit === 'function') {
    firstErrorCache.delete(key);
    firstErrorCache.set(key, hit);
    return hit;
  }
  const compiled = compileForFirst(schema);
  costOf.set(compiled, schemaCost(schema));
  makeRoom(firstErrorCache, key);
  firstErrorCache.set(key, compiled);
  return compiled;
}

// The schemas getFirstErrorValidator does not compile, so a write under one does not try again each time.
// process-local: a memo of this process's own compile attempts; a second process finds out for itself.
const tooWideForFirst = new Map<string, true>();

/**
 * The most fields one level of a schema may have. The library nests the code of a first-violation
 * validator one block per field, and from about a thousand fields the engine does not read it. Where
 * exactly depends on the stack that is left, so the fields are counted and the engine is not asked.
 */
const TOO_MANY_FIELDS = 800;

/** Whether an object in the schema has more than TOO_MANY_FIELDS fields at one level. */
function hasTooManyFields(schema: unknown): boolean {
  const open: unknown[] = [schema];
  for (let node = open.pop(); node !== undefined; node = open.pop()) {
    if (!node || typeof node !== 'object') continue;
    const { properties } = node as { properties?: unknown };
    if (properties && typeof properties === 'object' && Object.keys(properties).length > TOO_MANY_FIELDS) return true;
    for (const child of Object.values(node)) if (child && typeof child === 'object') open.push(child);
  }
  return false;
}

/**
 * getFirstErrorValidator, or null for a schema the engine does not read the code of (RangeError): too
 * many fields at one level, or nested too deep. A stored one a little over TOO_MANY_FIELDS often
 * compiles, so it is tried. Any other compile error is thrown, as before.
 */
function firstErrorValidatorOrNull(schema: Record<string, unknown>): ValidateFunction | null {
  const key = JSON.stringify(schema);
  if (tooWideForFirst.has(key)) return null;
  try {
    return getFirstErrorValidator(schema);
  } catch (err) {
    if (!(err instanceof RangeError)) throw err;
  }
  makeRoom(tooWideForFirst, key);
  tooWideForFirst.set(key, true);
  return null;
}

/** Drop the least recently used keys until `next` fits. It reads keys only, never a validator. */
function makeRoom(cache: Map<string, unknown>, next: string): void {
  let chars = next.length;
  for (const key of cache.keys()) chars += key.length;
  for (const key of cache.keys()) {
    if (cache.size < VALIDATOR_CACHE_MAX && chars <= VALIDATOR_CACHE_MAX_CHARS) return;
    cache.delete(key);
    chars -= key.length;
  }
}

export function clearValidatorCache(): void {
  validatorCache.clear();
}

/** What a check with each compiled validator can cost, measured once, when the schema is compiled. */
const costOf = new WeakMap<ValidateFunction, SchemaCost>();

/** The time limit of one check, in milliseconds. A 1 MB value under a schema of 300 fields takes some 50. */
const CHECK_LIMIT_MS = 500;
/** How many times a check may run when it reached the limit without getting that much processor time. */
const STARVED_TRIES = 3;
/** The share of the limit, as processor time, at which a check counts as having used it (utils/schema-pattern.ts USED_SHARE). */
const USED_SHARE = 0.8;
/** The processor time one validator may take in one turn of the event loop, whatever values it checks, in milliseconds. */
const CHECK_TURN_MS = 1500;
// process-local: the time spent bounds this process's own main thread; a second process has its own.
let turnSpent = new WeakMap<ValidateFunction, number>();
// process-local: whether this thread's reset of turnSpent is queued; per thread by design.
let turnResetQueued = false;

function chargeTurn(validate: ValidateFunction, ms: number): void {
  turnSpent.set(validate, (turnSpent.get(validate) ?? 0) + ms);
  if (turnResetQueued) return;
  turnResetQueued = true;
  setImmediate(() => { turnSpent = new WeakMap(); turnResetQueued = false; }).unref();
}

/** Thrown when a value could not be checked against its schema in time. The value is refused. */
class SchemaCheckUndecided extends Error {}

/**
 * Run a compiled validator on a value. The schema comes from one account and the value from another, and a
 * schema that applies itself several times over takes exponential time in the depth of the value. So the
 * check has a time limit, except where the schema and the value together are small (isCheapCheck): nearly
 * every record is, and the limit alone would cost each write 0.2 ms. `run` is the call itself, written by the
 * caller: a call in here would be one place for both validators, the one that lists everything included.
 */
function runCheck(validate: ValidateFunction, value: unknown, run: () => boolean): boolean {
  const cost = costOf.get(validate);
  if (cost && isCheapCheck(cost, value)) return run();
  let spent = 0;
  for (let tries = 0; tries < STARVED_TRIES && spent < CHECK_LIMIT_MS * USED_SHARE; tries++) {
    if ((turnSpent.get(validate) ?? 0) >= CHECK_TURN_MS) break;
    const limit = CHECK_LIMIT_MS * 2 ** tries;
    const started = process.threadCpuUsage();
    try {
      // The timer counts whole milliseconds, so it can end the run a little before the limit.
      const out = withDeadline(performance.now() + limit - 2, () => runWithin(run, limit));
      if (out) return out.value;
    } finally {
      const used = process.threadCpuUsage(started);
      const ms = (used.user + used.system) / 1000;
      spent += ms;
      chargeTurn(validate, ms);
    }
  }
  // Said only for a check that ran: past the turn's budget a batch would write one line a value.
  if (spent > 0) logger.warn('schema-validator: a value could not be checked against its schema in time and is refused', { limitMs: CHECK_LIMIT_MS });
  throw new SchemaCheckUndecided('the value could not be checked in time');
}

const UNDECIDED: SchemaViolation = {
  path: '/',
  message: 'the value could not be checked against its schema in time, so it is refused. Send a smaller value, '
    + 'or ask whoever wrote the schema for a simpler one (definitions that name each other several times over take the longest).',
  schema_rule: 'check_undecided',
};

/** One schema violation, in the shape every door hands back. */
export interface SchemaViolation {
  path: string;
  message: string;
  schema_rule: string;
  params?: Record<string, unknown>;
}

type AjvError = NonNullable<ValidateFunction['errors']>[number];

/**
 * Ajv's message with the name it is about. Ajv puts the offending property of an
 * `additionalProperties` refusal, and the accepted values of an `enum`, in `params` and leaves the
 * message generic, so a caller reading only the message saw "must NOT have additional properties"
 * once per record and nothing saying which property. `required` and `type` already name theirs.
 */
function namedMessage(err: AjvError): string {
  const base = err.message ?? 'Unknown validation error';
  const p = (err.params ?? {}) as Record<string, unknown>;
  if (typeof p.additionalProperty === 'string') return `${base}: "${p.additionalProperty}"`;
  if (typeof p.unevaluatedProperty === 'string') return `${base}: "${p.unevaluatedProperty}"`;
  if (Array.isArray(p.allowedValues)) return `${base}: ${JSON.stringify(p.allowedValues)}`;
  if ('allowedValue' in p) return `${base}: ${JSON.stringify(p.allowedValue)}`;
  return base;
}

/**
 * The violation for a value whose check met a pattern match that could not be decided in time
 * (utils/schema-pattern.ts), naming the path and the pattern, or whose whole check could not be finished in
 * time (runCheck). Anything else thrown is thrown again, so it keeps the handling it had.
 */
function undecidedViolation(err: unknown, value: unknown): SchemaViolation {
  if (err instanceof SchemaCheckUndecided) return { ...UNDECIDED };
  if (!(err instanceof SchemaPatternUndecided)) throw err;
  const { path, message } = undecidedPatternRefusal(err, value);
  return { path, message, schema_rule: 'pattern_undecided', params: { pattern: err.pattern } };
}

/** The most violations one answer lists, and the most characters they take together. */
const LISTED_MAX = 1000;
const LISTED_MAX_CHARS = 256 * 1024;

/**
 * The violations as the caller reads them. The value and the schema each choose how many there are, and an
 * `enum` repeats its values in each, so the list ends at a limit and its last entry says how many are left.
 */
function toViolations(errors: ValidateFunction['errors']): SchemaViolation[] {
  const found = errors ?? [];
  const listed: SchemaViolation[] = [];
  let chars = 0;
  for (const err of found) {
    if (listed.length >= LISTED_MAX || chars >= LISTED_MAX_CHARS) {
      const left = found.length - listed.length;
      listed.push({ path: '/', message: `${left} more violations are not listed. Correct these first, and the next answer lists the rest.`, schema_rule: 'more_violations' });
      break;
    }
    const violation: SchemaViolation = {
      path: err.instancePath || '/',
      message: namedMessage(err),
      schema_rule: err.keyword,
      params: err.params as Record<string, unknown>,
    };
    chars += JSON.stringify(violation).length;
    listed.push(violation);
  }
  return listed;
}

/**
 * Validate a value against a JSON Schema using the shared (cached) ajv. Returns ok + one message per
 * violation (path first, then what is wrong and the name it is about), and `violations` with the path,
 * rule and params beside each message, which is what the single-write door has always returned.
 * If the schema itself is invalid, ok:false with the compile error (a bad schema must not pass).
 * Used by the workflow `json_schema` signal leaf — see services/workflow/internal/eval-context.ts.
 */
export function validateValueAgainstSchema(
  value: unknown, schema: Record<string, unknown>,
): { ok: boolean; errors?: string[]; violations?: SchemaViolation[] } {
  // THE FIRST PASS STOPS AT THE FIRST VIOLATION, whatever arrives. The four callers all pass a
  // value somebody else chose — a workspace record draft, an app tool's input, an offer's
  // prerequisites, a workflow signal — and a full violation list costs an object per violation, so
  // a value with a hundred thousand refused fields is a hundred thousand objects this node builds
  // on a stranger's say-so (CodeQL resource-exhaustion-from-deep-object-traversal, alert 1643).
  try { if (!firstErrorValidatorOrNull(schema)) getValidator(schema); }
  catch (err) { return { ok: false, errors: [`invalid schema: ${(err as Error).message}`] }; }
  if (exceedsMaxDepth(value, 64)) {
    return { ok: false, errors: ['/ value is nested too deeply (max 64 levels)'] };
  }
  // One share of timed pattern matching for both passes over this value (utils/schema-pattern.ts).
  return withPatternBudget(() => {
    const checked = violationsOf(value, schema);
    if (checked.ok) return { ok: true };
    const errors = checked.violations.map(v => `${v.path} ${v.message}`);
    if (checked.firstOnly) errors.push(`(only the first violation is listed: the value is over ${FULL_ERRORS_MAX_BYTES / 1024} kB)`);
    return { ok: false, errors, violations: checked.violations };
  });
}

/**
 * The two passes over a value somebody else chose, for both doors (validateValueAgainstSchema and
 * validateMemoryWrite). The first stops at the first violation, whatever arrives. Only when the value
 * is wrong and small enough that the answer cannot be turned into a denial of service does the second
 * list every violation; above the ceiling the first violation is the answer (`firstOnly`). A pattern
 * match that cannot be decided in time refuses the value (undecidedViolation). Runs inside the
 * caller's withPatternBudget; a schema that does not compile throws, as it did on both doors. A schema
 * too wide for the first validator, which only a lock stored before 2026-12-26 is, gets the second alone,
 * and there a value over the ceiling is refused unread (UNCHECKED_WIDE).
 */
function violationsOf(value: unknown, schema: Record<string, unknown>): Checked {
  const first = firstErrorValidatorOrNull(schema);
  if (!first) return everyViolationOf(value, schema, null);
  let firstOk: boolean;
  try { firstOk = runCheck(first, value, () => first(value) as boolean); }
  catch (err) {
    // The engine reads the code at the first call, so a stack too short for it is met here.
    if (err instanceof RangeError) return everyViolationOf(value, schema, null);
    return { ok: false, violations: [undecidedViolation(err, value)], firstOnly: false };
  }
  return firstOk ? { ok: true } : everyViolationOf(value, schema, toViolations(first.errors));
}

type Checked = { ok: true } | { ok: false; violations: SchemaViolation[]; firstOnly: boolean };

/** The answer for a value over the ceiling under a schema that only the unbounded validator can check. */
const UNCHECKED_WIDE: SchemaViolation = {
  path: '/',
  message: `the value is over ${FULL_ERRORS_MAX_BYTES / 1024} kB, and its schema has too many fields at one level `
    + `to check a value of that size. Set the schema again with at most ${TOO_MANY_FIELDS} fields in one object.`,
  schema_rule: 'schema_too_wide',
};

/**
 * The second pass, and the one place that calls the validator that lists every violation. The size is
 * asked before it runs, always. `found` is what the first pass found, or null when it could not run.
 */
function everyViolationOf(value: unknown, schema: Record<string, unknown>, found: SchemaViolation[] | null): Checked {
  if (!smallEnoughToList(value)) {
    return { ok: false, violations: found ?? [UNCHECKED_WIDE], firstOnly: found !== null };
  }
  const firstViolations = found ?? [];
  const validate = getValidator(schema);
  let ok: boolean;
  // The value after the size was asked: the call below reads this one.
  const listed = value;
  try { ok = runCheck(validate, listed, () => validate(listed) as boolean); }
  catch (err) {
    // The first pass found a real violation; the full list could not be finished in time.
    return { ok: false, violations: [...firstViolations, undecidedViolation(err, value)], firstOnly: false };
  }
  if (ok) return { ok: true };
  return { ok: false, violations: toViolations(validate.errors), firstOnly: false };
}

/**
 * How many bytes the value is as JSON, and Infinity when it will not serialise.
 *
 * Infinity is the honest answer rather than a fallback: JSON.stringify throws on a cycle or a
 * BigInt, and a value the node cannot even write down is exactly the one not to build a full
 * violation list for. The caller reads it as "over the ceiling", which is the safe side.
 */
function sizeOf(value: unknown): number {
  try {
    return JSON.stringify(value)?.length ?? 0;
  } catch (err) {
    logger.debug('schema-validator: value does not serialise, so it counts as over the listing ceiling',
      { error: String(err) });
    return Infinity;
  }
}

/**
 * Whether a value is small enough for the full violation list: sizeOf against the ceiling, as a schema of
 * one keyword. A value that passed a schema is what CodeQL reads as checked; a comparison of a length is not.
 */
const smallEnoughToList = sizeValidator().compile({ maxJsonBytes: FULL_ERRORS_MAX_BYTES });

function sizeValidator(): Validator {
  const v = firstViolationValidator();
  v.addKeyword({ keyword: 'maxJsonBytes', schemaType: 'number', errors: false, validate: (max: number, value: unknown) => sizeOf(value) <= max });
  return v;
}

export function removeFromCache(schema: Record<string, unknown>): void {
  const key = JSON.stringify(schema);
  validatorCache.delete(key);
  firstErrorCache.delete(key);
  tooWideForFirst.delete(key);
}

/**
 * The schema a lock enforces: its JSON Schema with the lock's mode applied. A 'strict' lock on an
 * object schema adds `additionalProperties: false`, so a field the schema does not declare is a
 * violation. The memory write path and the workspace row path (services/workspace-rows/row-schema.ts)
 * both validate against this, so one lock means the same thing on both.
 */
export function effectiveSchemaOf(lock: { schemaJson: Record<string, unknown>; schemaMode?: string }): Record<string, unknown> {
  const schema: Record<string, unknown> = { ...lock.schemaJson };
  if (lock.schemaMode === 'strict' && schema.type === 'object') schema.additionalProperties = false;
  return schema;
}

/**
 * A strict lock over an object schema that itself says `additionalProperties: true`. The lock wins
 * (effectiveSchemaOf), so a field the schema does not list is refused although the schema reads as
 * open. The refusal names that, rather than leaving the writer to compare the schema they wrote with
 * an answer that contradicts it (services/workspace/operations/gate.ts, the batch publish, and the write path).
 */
function strictClosesOpenSchema(lock: { schemaJson: Record<string, unknown>; schemaMode?: string }): boolean {
  return lock.schemaMode === 'strict' && lock.schemaJson.type === 'object' && lock.schemaJson.additionalProperties === true;
}

/**
 * What the writer can do about fields a strict lock closed, said once. A workspace's lock comes from
 * the space's schema in the workspace (services/workspace/provision.ts, always strict), and a manager
 * of the workspace changes that schema with aimeat_workspace_update `schemas`; isWorkspaceLock in
 * services/workspace/operations/schema-relock.ts reads the key pattern the same way. Any other lock is its
 * holder's. No tool takes a lock mode, so the sentence names none.
 */
function strictClosesWords(keyPattern: string | undefined): string {
  return ` (${strictClosesSentence(keyPattern, 'the lock on this key', 'record')})`;
}

/** The sentence itself: `lockOn` names what the lock is on, `thing` what it closes. */
function strictClosesSentence(keyPattern: string | undefined, lockOn: string, thing: string): string {
  const head = `${lockOn} is strict, which closes the ${thing} to fields its schema does not list, `
    + `although the schema says additionalProperties: true. Write the ${thing} without these fields`;
  return /^organism\.[^.]+\.w\.[^.]+\.[^.]/.test(keyPattern ?? '')
    ? `${head}, or a manager of the workspace lists them in the space's schema with aimeat_workspace_update \`schemas\`.`
    : `${head}, or whoever set the lock lists them in its schema.`;
}

/**
 * The same sentence on its own, for a refusal that lists the fields itself and says why once: the row
 * path (services/workspace-rows/row-schema.ts) names each row's fields. Null when the lock does not
 * close an open schema.
 */
export function strictCloseNote(lock: { schemaJson: Record<string, unknown>; schemaMode?: string; keyPattern?: string }): string | null {
  if (!strictClosesOpenSchema(lock)) return null;
  return strictClosesSentence(lock.keyPattern, 'The lock on this space', 'row');
}

/**
 * The violations, with the top-level extra-field refusals folded into one when a strict lock closed an
 * open schema: one message names every refused field and then says, once, what to do. Each refusal
 * carried the whole explanation, so a caller that shortens the answer (an app tool that keeps the first
 * 300 characters) saw one field per try and found the rest one batch at a time.
 */
export function explainStrictClose<V extends { path?: string; message: string; schema_rule?: string; params?: Record<string, unknown> }>(
  violations: V[], lock: { schemaJson: Record<string, unknown>; schemaMode?: string; keyPattern?: string },
): V[] {
  if (!strictClosesOpenSchema(lock)) return violations;
  const isExtra = (v: V) => v.schema_rule === 'additionalProperties' && (v.path ?? '/') === '/';
  const extras = violations.filter(isExtra);
  if (extras.length === 0) return violations;
  const names = extras.map(v => v.params?.additionalProperty).filter((n): n is string => typeof n === 'string');
  const message = (names.length === extras.length
    ? `must NOT have additional properties: ${names.map(n => JSON.stringify(n)).join(', ')}`
    : extras.map(v => v.message).join('; ')) + strictClosesWords(lock.keyPattern);
  const folded = {
    ...extras[0], message,
    ...(names.length ? { params: { ...(extras[0].params ?? {}), additionalProperties: names } } : {}),
  } as V;
  // The folded refusal stands where the first extra field stood; the other violations keep their order.
  const at = violations.indexOf(extras[0]);
  const rest = violations.filter(v => !isExtra(v));
  return [...rest.slice(0, at), folded, ...rest.slice(at)];
}

export interface ValidationResult {
  valid: boolean;
  errors?: SchemaViolation[];
  /** The lock that refused the value. Absent when a write guard refused it: no schema stands behind that. */
  schemaKey?: string;
}

/** The `schema_url` detail of a refusal: the address of the lock that refused, or nothing when no lock did. */
export function schemaUrlOf(refused: ValidationResult): { schema_url?: string } {
  return refused.schemaKey ? { schema_url: `/v1/memory/${encodeURIComponent(refused.schemaKey)}/schema` } : {};
}

/**
 * Check one memory write against the lock that governs its key. `writer` is who writes (null: nobody
 * signed in); a door that knows it passes it. Under a CSM's keys (`csm.<name>…`), a lock under `csm.`
 * does not govern a writer who may not read that CSM: a CSM the caller may not read answers as a missing
 * one (ruling 2 of 2026-11-07), so such a write is answered as a write under no lock, and the answer never
 * names the CSM's lock or lists its fields (secaudit2026nov08b round 15). Without `writer` every lock
 * governs, as before.
 *
 * `namespace` is where the record is stored (its ownerGaii): the locks of that account govern beside the
 * node-wide ones (services/schema-lock/account.ts). A caller leaves it out only for a key under
 * `organism.`, whose locks are all node-wide.
 */
export async function validateMemoryWrite(
  memoryKey: string,
  value: unknown,
  storage: Storage,
  writeCtx?: import('./place/write-guards.js').WriteGuardCtx,
  writer?: AudienceAuth | null,
  namespace?: string,
): Promise<ValidationResult> {
  // Write guards run first: a conflicting write in a guarded namespace is refused before any
  // schema work, whatever surface it came through (REST memory write, MCP, publish).
  const { checkWriteGuard } = await import('./place/write-guards.js');
  const guard = await checkWriteGuard(memoryKey, value, storage, writeCtx);
  if (!guard.valid) return guard;

  const schemaRecord = await storage.findApplicableSchema(memoryKey, accountOfNamespace(namespace));

  if (!schemaRecord) {
    return { valid: true }; // No schema = no validation
  }
  if (writer !== undefined && await csmLockHiddenFromWriter(storage, memoryKey, schemaRecord.keyPattern, writer)) {
    return { valid: true };
  }

  const schemaToValidate = effectiveSchemaOf(schemaRecord);

  // A schema lock is registered by the principal, and a self-referential `$ref` compiled against a
  // deeply-nested value can recurse the validator to a stack overflow (CodeQL
  // resource-exhaustion-from-deep-object-traversal, AI-triage 2026-08-23). The value is size-capped
  // upstream but not depth-capped, so bound the nesting BEFORE validation, measured iteratively so
  // the check itself cannot overflow. 64 is far past any legitimate memory record.
  if (exceedsMaxDepth(value, 64)) {
    return {
      valid: false,
      errors: [{ path: '/', message: 'value is nested too deeply (max 64 levels)', schema_rule: 'maxDepth' }],
      schemaKey: schemaRecord.keyPattern,
    };
  }

  // The same two passes as validateValueAgainstSchema: the value is the writer's, up to the memory
  // value ceiling, so the full violation list is built only for a value under FULL_ERRORS_MAX_BYTES.
  // A pattern match that cannot be decided in time refuses the write (undecidedViolation).
  const checked = withPatternBudget(() => violationsOf(value, schemaToValidate));

  getStats()?.increment('schema_validations');
  if (!checked.ok) getStats()?.increment('schema_validation_failures');

  if (checked.ok) {
    return { valid: true };
  }

  return {
    valid: false,
    errors: explainStrictClose(checked.violations, schemaRecord),
    schemaKey: schemaRecord.keyPattern,
  };
}

/**
 * Validate a schema itself — is the given object a valid JSON Schema?
 * Returns null if ok, error message if not.
 */
/**
 * True if `value` nests deeper than `max` levels of objects/arrays. Iterative (explicit stack) so
 * measuring the depth of a pathological value cannot itself overflow the call stack.
 */
export function exceedsMaxDepth(value: unknown, max: number): boolean {
  const stack: Array<{ v: unknown; d: number }> = [{ v: value, d: 0 }];
  while (stack.length) {
    const { v, d } = stack.pop() as { v: unknown; d: number };
    if (v === null || typeof v !== 'object') continue;
    if (d > max) return true;
    for (const child of Array.isArray(v) ? v : Object.values(v as Record<string, unknown>)) {
      stack.push({ v: child, d: d + 1 });
    }
  }
  return false;
}

/**
 * Why a schema does not compile, in the library's words, or null. Nothing of the schema is kept. The
 * cortex manifest reads it on its own, because there it is a warning and an unsafe pattern an error.
 * It compiles both validators, because a value is checked with the first-violation one before the other
 * (firstErrorValidatorOrNull says which schema passes only one of them).
 */
export function schemaCompileError(schema: Record<string, unknown>): string | null {
  const tooWide = 'the schema has too many fields at one level, or is nested too deeply, to be checked. '
    + `One object holds at most ${TOO_MANY_FIELDS} fields: group related fields in objects of their own.`;
  try {
    compileForEvery(schema);
    if (hasTooManyFields(schema)) return tooWide;
    compileForFirst(schema);
  } catch (err: unknown) {
    return err instanceof RangeError ? tooWide : (err as Error).message;
  }
  return null;
}

/**
 * Why a schema may not be stored, or null: it does not compile, it holds a pattern whose shape can
 * take exponential time (SCHEMA_PATTERN_UNSAFE, utils/schema-pattern.ts), or its definitions name each
 * other so often that it is too large written out (SCHEMA_TOO_BRANCHED, utils/schema-cost.ts). Asked
 * where a schema is written (a lock on a key, an app's workspace schemas and config, an AI function),
 * never where a stored one runs: a stored schema keeps compiling and runs under a time limit.
 */
export function validateSchemaItself(schema: Record<string, unknown>): string | null {
  const broken = schemaCompileError(schema);
  if (broken !== null) return broken;
  const unsafe = schemaPatternRefusal(schema);
  return unsafe ? `${unsafe.code}: ${unsafe.message}` : null;
}
