/**
 * @file signal-eval.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Pure, deterministic-first evaluator for the Agent Workflows signal grammar
 *   (workflow-schemas.ts §Signal). Given a signal tree and an injected I/O context (memory reads,
 *   {var} params, an optional node-OpenRouter `llm` judge, and an optional JSON-schema validator),
 *   it returns { ok, observed } — `observed` is the expected-vs-observed payload the inspector and
 *   the run UI surface. NO server, NO storage import: every side effect is injected, so this is
 *   unit-testable in isolation. Used by the workflow engine for both the input gate
 *   (required_to_function) and the output check (success_signal). See
 *   docs/plans/2026-06-13-agent-workflows-node-plan.md §3.
 * @structure
 *   - evaluateSignal(signal, ctx) — the entry point; evaluateNode recurses under it
 *   - extractProgress(observed) — sum count_nonempty progress for slow-vs-stuck (watchdog)
 *   - SignalEvalCtx — the injected I/O surface
 *   - templateKey / globToRegExp / getByPath / isNonEmpty — internal helpers
 *   - SignalTemplateError — thrown when {var} templating would escape the owner namespace
 * @usage
 *   import { evaluateSignal } from '../workflow/signal-eval.js';
 *   const { ok, observed } = await evaluateSignal(step.success_signal, ctx);
 * @version-history
 *   2026-12-26 — An `llm` leaf with a glob judges no record the node keeps for itself (security review
 *     portion 76, coherence C2).
 *   2026-12-26 — One evaluation reads one key, and one key pattern, once (security review U8, F-ada593150c).
 *   2026-12-23 — SignalEvalCtx.readInput: a record that becomes the step's input, read for the run's principal
 *     (security review portion 39, coherence C3).
 *   2026-12-23 — signalKeyRefusal: the rule of a key that cannot be built, in one place for the evaluation and for
 *     the start of a run; an llm leaf's observation says what it was judged on (`of`) and whether the model was asked
 *     (security review portion 39, F-19cbc959ce, F-d0051034e2).
 *   2026-12-17 — globToRegExp's walk moved to utils/glob-match.ts unchanged, so the data map's families
 *     and the consent's domain globs use it too (secaudit 2026-12, portion 25, coherence review C2).
 *   2026-12-08 — SignalEvalCtx.sequential: a composite's children one at a time, so each judge call of a paid loop
 *     or fan-out is held against the cap after the one before it (security review of L4b, F2).
 *   v1.0.0 — 2026-06-13 — Initial: deterministic ops + llm leaf (degrades when disabled) + composites.
 *   v1.1.0 — 2026-07-05 — Add extractProgress(observed) — sums count_nonempty progress for the
 *     watchdog's slow-vs-stuck decision (resume-on-retry).
 *   v1.2.0 — 2026-10-27 — globToRegExp matches without a backtracking RegExp, in time bounded by the
 *     glob and string lengths, with the same answers (secaudit2026oct26, globToRegExp:catastrophic-backtracking).
 *   v1.2.1 — 2026-10-29 — Those lengths have a bound: a glob longer than a key (1 024) and a string
 *     longer than a text (100 000) match nothing (code scanning 1768, 1769 js/loop-bound-injection).
 *   v1.2.2 — 2026-12-05 — isKeyPattern: whether a key names many records (it holds a star) or one.
 */
import { createHash } from 'node:crypto';
import type { Signal, DeterministicSignal } from '../../models/workflow-schemas.js';
import { INPUT_LIMITS } from '../../models/input-limits.js';
import { lit, starPart, walkGlob } from '../../utils/glob-match.js';
import { isReservedServerKey } from '../../utils/reserved-keys.js';

/** A value read from owner memory (just the parts the evaluator needs). */
export interface MemoryValue {
  key: string; value: unknown;
  /** Which record this is and how it stood when it was read (its keyspace, version and time), never its content. */
  stamp?: string;
}

/**
 * What the node's judge said of one `llm` leaf. `unjudged`: the model did not answer the question, so the verdict is
 * not kept and the judge is asked again at the next check. `held`: the judge may not be asked now
 * (dispatch-authority.ts askFirst), so the check has no verdict at all.
 */
export interface LlmVerdict { ok: boolean; reason: string; unjudged?: boolean; held?: boolean }

/** The verdicts a step keeps (engine-observe.ts), by what was judged: the question, the record and how it stood. */
export interface KeptVerdicts { get: (of: string) => { ok: boolean; reason: string } | undefined; set: (of: string, ok: boolean) => void }

/** The injected I/O surface — the caller binds these to the owner namespace. */
export interface SignalEvalCtx {
  /** Read one exact owner-memory key (already namespaced by the caller). */
  read: (key: string) => Promise<MemoryValue | null>;
  /**
   * Read one record whose content goes into the run's work (the list of a fan-out): `read`, asked for the
   * principal the run acts for. It throws when the record is hidden from that principal, or held from
   * their AIs for its content risk marks. `member`: the account whose AI does the step, in a workspace
   * workflow. Absent: `read`.
   */
  readInput?: (key: string, member?: string) => Promise<MemoryValue | null>;
  /** List owner-memory records whose key matches a glob (caller maps glob → listMemory). */
  listGlob: (glob: string) => Promise<MemoryValue[]>;
  /** Run params for {var} templating. */
  vars: Record<string, string>;
  /**
   * The node-OpenRouter judge for `llm` leaves, or null when disabled (OpenRouter not configured,
   * or the owner has not approved node-LLM use for this workflow). When null, an `llm` leaf
   * DEGRADES to ok (it does not fail the gate) — the cheap deterministic `when` gate that normally
   * guards it has already done the hard check.
   */
  llm: ((args: { key: string; content: unknown; ask: string }) => Promise<LlmVerdict>) | null;
  /** The verdicts the step already has: a record that did not change is not judged, nor paid for, again. */
  verdicts?: KeptVerdicts;
  /** Optional JSON-schema validator (ajv-backed in production). Absent ⇒ json_schema falls back to json_valid. */
  validateJsonSchema?: (value: unknown, schema: Record<string, unknown>) => { ok: boolean; errors?: string[] };
  /** Judge a composite's children one at a time (a run of a paid loop or fan-out, eval-context.ts); absent: side by side. */
  sequential?: boolean;
}

export interface SignalResult { ok: boolean; observed: unknown; }

/** Thrown when {var} templating would let a value escape the owner namespace. */
export class SignalTemplateError extends Error {
  constructor(message: string) { super(message); this.name = 'SignalTemplateError'; }
}

// ── {var} templating ───────────────────────────────────────────────────────────
// Replace {name} with vars[name]. A memory key lives in the owner namespace; '::' is the
// namespace separator, so neither the template nor any substituted value may contain it (that
// would target another owner's keys). An unknown {var} is also rejected.
function templateKey(template: string, vars: Record<string, string>): string {
  const refused = signalKeyRefusal(template, vars);
  if (refused) throw new SignalTemplateError(refused);
  return template.replace(/\{([a-zA-Z0-9_]+)\}/g, (_m, name: string) => String(vars[name]));
}

/**
 * Why a signal's key cannot be built from these variables, or null when it can. The one rule for the
 * evaluation (templateKey) and for the start of a run (start-keys.ts). `open`: a variable that is not
 * there yet (a fan-out branch's item) is left out of the question instead of refused.
 */
export function signalKeyRefusal(template: string, vars: Record<string, string>, open = false): string | null {
  if (template.includes('::')) return `signal key "${template}" must not contain "::" (namespace escape)`;
  for (const [, name] of template.matchAll(/\{([a-zA-Z0-9_]+)\}/g)) {
    if (!(name! in vars)) { if (open) continue; return `signal key references undeclared var "{${name}}"`; }
    if (String(vars[name!]).includes('::')) return `var "{${name}}" value must not contain "::" (namespace escape)`;
  }
  return null;
}

// ── helpers ────────────────────────────────────────────────────────────────────
/** What globToRegExp answers: one question, does the whole string match the glob. */
export interface GlobMatcher { test(s: string): boolean }

/**
 * Match a `key_glob` ('*' is the only wildcard) against a whole string. Exported so the engine's
 * `listGlob` implementation (Phase 4, over listMemory) matches keys exactly the same way.
 *
 * It answers what the anchored RegExp `^...$` with `.*` per star answered (a star matches any run of
 * characters except a line end), but by walking the glob's positions over the string once: time is
 * at most the glob length times the string length. The RegExp backtracked over every split of the
 * string among the stars, so a glob of many stars and a missing literal held the node's event loop
 * for seconds per match (secaudit2026oct26, globToRegExp:catastrophic-backtracking).
 */
/** A key with a star names many records, not one: a step's result is written to a key without one. */
export const isKeyPattern = (key: string): boolean => key.indexOf('*') !== -1;

export function globToRegExp(glob: string): GlobMatcher {
  // A glob comes from a workflow, an event filter or an offer: a key pattern, never longer than a key.
  // Anything else, or anything longer, matches nothing, so the walk below has a known bound.
  if (typeof glob !== 'string' || glob.length > INPUT_LIMITS.key) return { test: () => false };
  // The walk is utils/glob-match.ts, shared with the data map's families and the consent's domain
  // globs: a star is a run of anything but a line end, every other character itself.
  const parts = glob.replace(/\*{2,}/g, '*').split('').map(ch => (ch === '*' ? starPart : lit(ch)));
  return {
    test(s: string): boolean {
      if (typeof s !== 'string' || s.length > INPUT_LIMITS.text) return false;
      return walkGlob(parts, s);
    },
  };
}

function isNonEmpty(value: unknown): boolean {
  if (value === null || value === undefined) return false;
  if (typeof value === 'string') return value.trim().length > 0;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === 'object') return Object.keys(value as object).length > 0;
  return true; // numbers, booleans
}

/** Parse a string value as JSON; pass-through objects/arrays (memory often stores parsed JSON). */
function asJson(value: unknown): { ok: boolean; parsed?: unknown } {
  if (value !== null && typeof value === 'object') return { ok: true, parsed: value };
  if (typeof value === 'string') {
    try { return { ok: true, parsed: JSON.parse(value) }; } catch { return { ok: false }; }
  }
  return { ok: false };
}

/** Dot-path traversal: "a.b.0.c" over an object/array tree. */
function getByPath(obj: unknown, path: string): unknown {
  let cur: unknown = obj;
  for (const seg of path.split('.')) {
    if (cur === null || cur === undefined) return undefined;
    if (typeof cur !== 'object') return undefined;
    cur = (cur as Record<string, unknown>)[seg];
  }
  return cur;
}

// ── deterministic leaf ───────────────────────────────────────────────────────────
async function evalDeterministic(sig: DeterministicSignal, ctx: SignalEvalCtx): Promise<SignalResult> {
  // count_nonempty counts either KEYS matching a glob, or ENTRIES inside one record at `path`.
  //
  // The path form exists because counting keys is what forced a pipeline to shard. A step that says
  // "at least 12 articles" used to be expressible only as "at least 12 keys matching article.*", so
  // consolidating those twelve keys into one record broke the step's own gate and the pipeline could
  // not be fixed without breaking its verification. Same op on purpose rather than a new one: the
  // watchdog's slow-vs-stuck rule sums `count_nonempty` leaves to tell "still filling" from "stuck",
  // and a consolidated pipeline must not lose that signal just for changing shape.
  if (sig.op === 'count_nonempty') {
    if (sig.path) {
      const keyTmpl = sig.key ?? sig.key_glob;
      if (!keyTmpl) return { ok: false, observed: { error: 'count_nonempty with path requires key' } };
      const key = templateKey(keyTmpl, ctx.vars);
      const rec = sig.key ? await ctx.read(key) : (await ctx.listGlob(key))[0] ?? null;
      if (!rec) return { ok: false, observed: { op: 'count_nonempty', key, path: sig.path, min: sig.min, count: 0, error: 'missing' } };
      const j = asJson(rec.value);
      if (!j.ok) return { ok: false, observed: { op: 'count_nonempty', key, path: sig.path, min: sig.min, count: 0, error: 'invalid json' } };
      const at = getByPath(j.parsed, sig.path);
      // An object counts its non-empty VALUES (articles keyed by category); an array counts its
      // non-empty elements. Anything else is not a collection and counts as nothing, rather than
      // silently passing a step that was meant to check for twelve of something.
      const count = Array.isArray(at)
        ? at.filter(isNonEmpty).length
        : (at && typeof at === 'object' ? Object.values(at as Record<string, unknown>).filter(isNonEmpty).length : 0);
      return { ok: count >= sig.min, observed: { op: 'count_nonempty', key, path: sig.path, min: sig.min, count } };
    }
    const glob = sig.key_glob ?? sig.key;
    if (!glob) return { ok: false, observed: { error: 'count_nonempty requires key_glob or path' } };
    const recs = await ctx.listGlob(templateKey(glob, ctx.vars));
    const count = recs.filter(r => isNonEmpty(r.value)).length;
    return { ok: count >= sig.min, observed: { op: 'count_nonempty', min: sig.min, count } };
  }

  const keyTmpl = sig.key ?? sig.key_glob;
  if (!keyTmpl) return { ok: false, observed: { error: `${sig.op} requires key or key_glob` } };
  const key = templateKey(keyTmpl, ctx.vars);

  // If a glob was given (non count op), evaluate against the first match.
  const rec = sig.key
    ? await ctx.read(key)
    : (await ctx.listGlob(key))[0] ?? null;
  const exists = rec !== null;

  switch (sig.op) {
    case 'exists':
      return { ok: exists, observed: { op: 'exists', key, exists } };
    case 'nonempty':
      return { ok: exists && isNonEmpty(rec!.value), observed: { op: 'nonempty', key, exists, nonempty: exists && isNonEmpty(rec!.value) } };
    case 'json_valid': {
      const j = exists ? asJson(rec!.value) : { ok: false };
      return { ok: j.ok, observed: { op: 'json_valid', key, valid: j.ok } };
    }
    case 'json_schema': {
      if (!exists) return { ok: false, observed: { op: 'json_schema', key, error: 'missing' } };
      const j = asJson(rec!.value);
      if (!j.ok) return { ok: false, observed: { op: 'json_schema', key, error: 'invalid json' } };
      if (!ctx.validateJsonSchema) {
        // No validator injected → degrade to json_valid (don't hard-fail on a missing tool).
        return { ok: true, observed: { op: 'json_schema', key, note: 'validator absent → json_valid only' } };
      }
      const v = ctx.validateJsonSchema(j.parsed, sig.schema);
      return { ok: v.ok, observed: { op: 'json_schema', key, valid: v.ok, errors: v.errors } };
    }
    case 'json_field': {
      if (!exists) return { ok: false, observed: { op: 'json_field', key, path: sig.path, error: 'missing' } };
      const j = asJson(rec!.value);
      if (!j.ok) return { ok: false, observed: { op: 'json_field', key, path: sig.path, error: 'invalid json' } };
      const fieldVal = getByPath(j.parsed, sig.path);
      let ok = fieldVal !== undefined;
      if (ok && sig.nonempty) ok = isNonEmpty(fieldVal);
      if (ok && sig.equals !== undefined) ok = JSON.stringify(fieldVal) === JSON.stringify(sig.equals);
      if (ok && sig.min !== undefined) {
        const n = typeof fieldVal === 'number' ? fieldVal : Array.isArray(fieldVal) ? fieldVal.length : NaN;
        ok = !Number.isNaN(n) && n >= sig.min;
      }
      return { ok, observed: { op: 'json_field', key, path: sig.path, value: fieldVal } };
    }
    default:
      return { ok: false, observed: { error: `unknown deterministic op` } };
  }
}

// ── progress extraction (slow-vs-stuck) ────────────────────────────────────────────
/**
 * Sum the `count_nonempty` progress across a signal's `observed` payload (the tree returned by
 * evaluateSignal). Returns { count, min } summed over every count_nonempty leaf found — the watchdog
 * uses a rising `count` as "the crew is still filling keys" (in-progress) and a flat one as "stuck".
 * Returns null when the signal has no countable leaf (exists / nonempty / json_*), so those signals
 * recover on the plain re-check but never extend their deadline. Pure — walks the observed object.
 */
export function extractProgress(observed: unknown): { count: number; min: number } | null {
  let count = 0, min = 0, found = false;
  const walk = (o: unknown): void => {
    if (o === null || typeof o !== 'object') return;
    const rec = o as Record<string, unknown>;
    if (rec.op === 'count_nonempty' && typeof rec.count === 'number' && typeof rec.min === 'number') {
      count += rec.count; min += rec.min; found = true;
      return;
    }
    if (Array.isArray(rec.all)) rec.all.forEach(walk);
    if (Array.isArray(rec.any)) rec.any.forEach(walk);
    if ('when' in rec) walk(rec.when);
    if ('then' in rec) walk(rec.then);
  };
  walk(observed);
  return found ? { count, min } : null;
}

/** A composite's children: side by side, or one at a time when the context says `sequential` (each judge call then sees the last one's cost). */
async function each(children: Signal[], ctx: SignalEvalCtx): Promise<SignalResult[]> {
  if (!ctx.sequential) return Promise.all(children.map(s => evaluateNode(s, ctx)));
  const out: SignalResult[] = [];
  for (const s of children) out.push(await evaluateNode(s, ctx));
  return out;
}

/** `read`, asked once for one argument: the next call with the same argument gets the first one's answer. */
function once<T>(read: (arg: string) => Promise<T>): (arg: string) => Promise<T> {
  const asked = new Map<string, Promise<T>>();
  return (arg) => {
    let answer = asked.get(arg);
    if (!answer) asked.set(arg, answer = read(arg));
    return answer;
  };
}

/**
 * Evaluate one whole signal. Each key and each key pattern is read once: a pattern reads every record it
 * matches, and a signal may name the same one in many conditions. The next evaluation reads again.
 */
export async function evaluateSignal(signal: Signal, ctx: SignalEvalCtx): Promise<SignalResult> {
  return evaluateNode(signal, { ...ctx, read: once(k => ctx.read(k)), listGlob: once(g => ctx.listGlob(g)) });
}

// ── the recursion ─────────────────────────────────────────────────────────────────
async function evaluateNode(signal: Signal, ctx: SignalEvalCtx): Promise<SignalResult> {
  // Composite: all
  if ('all' in signal) {
    const results = await each(signal.all, ctx);
    return { ok: results.every(r => r.ok), observed: { all: results.map(r => r.observed) } };
  }
  // Composite: any
  if ('any' in signal) {
    const results = await each(signal.any, ctx);
    return { ok: results.some(r => r.ok), observed: { any: results.map(r => r.observed) } };
  }
  // Composite: when → then (the cheap gate guards the expensive/LLM check).
  if ('when' in signal) {
    const w = await evaluateNode(signal.when, ctx);
    if (!w.ok) return { ok: true, observed: { notApplicable: true, when: w.observed } }; // gate closed ⇒ not applicable ⇒ passes
    const t = await evaluateNode(signal.then, ctx);
    return { ok: t.ok, observed: { when: w.observed, then: t.observed } };
  }
  // Leaf: deterministic
  if ('kind' in signal && signal.kind === 'deterministic') {
    return evalDeterministic(signal, ctx);
  }
  // Leaf: llm
  if ('kind' in signal && signal.kind === 'llm') {
    const keyTmpl = signal.key ?? signal.key_glob;
    if (!keyTmpl) return { ok: false, observed: { error: 'llm leaf requires key or key_glob' } };
    const key = templateKey(keyTmpl, ctx.vars);
    if (!ctx.llm) {
      // Disabled (no OpenRouter / no owner consent) → degrade to pass; never break the workflow.
      return { ok: true, observed: { op: 'llm', key, disabled: true } };
    }
    // A key the node keeps for itself is refused by name (store.ts reservedStepKeys); a glob that grows
    // over one (`part*` over `parties`) skips it, because what this leaf reads goes to an AI model.
    const rec = signal.key ? await ctx.read(key) : (await ctx.listGlob(key)).find(r => !isReservedServerKey(r.key)) ?? null;
    const content = rec?.value ?? null;
    // The same question of the same record as it stood: the verdict the step has is the answer. The
    // watchdog asks every minute, and each question is a paid call (security review portion 39, F-d0051034e2).
    const stamp = rec ? rec.stamp : 'missing';
    const of = ctx.verdicts && stamp ? createHash('sha256').update(`${key}\n${signal.ask}\n${stamp}`).digest('hex').slice(0, 24) : undefined;
    const kept = of ? ctx.verdicts!.get(of) : undefined;
    const verdict: LlmVerdict = kept ?? await ctx.llm({ key, content, ask: signal.ask });
    const judged = !verdict.unjudged && !verdict.held;
    if (of && !kept && judged) ctx.verdicts!.set(of, verdict.ok);
    return { ok: verdict.ok, observed: { op: 'llm', key, reason: verdict.reason, ...(of && judged ? { ok: verdict.ok, of } : {}) } };
  }
  return { ok: false, observed: { error: 'unrecognized signal node' } };
}
