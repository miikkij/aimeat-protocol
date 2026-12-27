/**
 * @file src/services/evals-record/eval-sets.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description A stored eval set for one crew, skill or library pack, and the runs made of it: the
 *   cases (a prompt and what a good answer does), and per run the revision it ran against, the score
 *   and the score of the revision before. services/evals/internal/eval-run.ts runs a set.
 *
 *   WHY. A crew had a demo (aimeat_crew_try runs one prompt and stores nothing) and no regression
 *   suite; a skill's measurement ran only in this repository and only through one vendor's command
 *   line. The paper this was asked from (Google, "The New SDLC With Vibe Coding", May 2026): "A working
 *   demo proves an agent can succeed once. A passing eval suite proves it succeeds reliably."
 *
 *   ONE CASE is an id, a prompt, and one to five expectations, each one of: `contains` (the answer
 *   holds the words, any case), `not_contains`, or `judge` (a rubric the caller's own AI reads beside
 *   the answer and answers true or false; the node calls no model). No pattern of the builder's own
 *   runs on the node: a regular expression from outside against model output is a way to stall the
 *   process.
 *
 *   WHERE. One record per set in the account's service namespace (`svc:<owner>@<node>`,
 *   services/service-records.ts), which no principal can write through a memory route, so a score is
 *   only ever what the node measured. The set is still the account's: its data export carries it and
 *   the account's erasure removes it with the rest of that namespace (services/owner/erasure.ts).
 *   Readable, writable and removable by the account the target belongs to (the owner and the owner's
 *   agents). The newest RUNS_KEPT runs are kept. A set outlives the skill or crew it names, as a test
 *   file outlives a deleted function: the account removes it with removeEvalSet.
 * @structure EvalTarget · EvalCase · EvalRun · EvalSet · checkCases · readEvalSet · updateEvalSet ·
 *   writeEvalSet · removeEvalSet (a run is changed on the set's version in eval-run.ts)
 * @version-history
 *   v1.3.0 — 2026-12-12 — Kind `function`: an AI function of the account, a case's prompt being its
 *     input as JSON (AI functions phase 1).
 *   v1.2.0 — 2026-11-27 — A run can be open, waiting for the caller's own AI: `awaiting`, `pending`,
 *     `answered_by` (wish-eval-runs-answered-by-the-caller-s-own-ai-not-by-the-node).
 *   v1.1.0 — 2026-11-26 — The sets moved from a node namespace no one could address into the account's
 *     service namespace, so the account's export and erasure reach them; removeEvalSet.
 *   v1.0.0 — 2026-11-26 — Initial (wish-stored-eval-sets-for-crews-skills-and-library-packs-scored-p).
 */
import type { Storage } from '../../storage/interface.js';
import { serviceNamespaceOf } from '../../utils/service-namespace.js';

export const CASES_MAX = 10;
export const REPEATS_MAX = 5;
export const RUNS_KEPT = 10;
const TEXT_MAX = 2000;
const ID_RE = /^[a-z0-9][a-z0-9-]{0,39}$/;

/** `function` is one of the account's AI functions (services/ai-functions/), by its name. */
export type EvalTargetKind = 'crew' | 'skill' | 'pack' | 'function';
export const EVAL_TARGET_KINDS: readonly EvalTargetKind[] = ['crew', 'skill', 'pack', 'function'];
export const EXPECT_KINDS = ['contains', 'not_contains', 'judge'] as const;
export type ExpectKind = typeof EXPECT_KINDS[number];

export interface EvalTarget { kind: EvalTargetKind; name: string }

export interface EvalCase {
  id: string;
  prompt: string;
  expect: Array<{ kind: ExpectKind; value: string }>;
}

export interface CaseResult { id: string; passed: number; of: number; failures: string[] }
export interface ArmResult { score: number; cases: CaseResult[] }

export interface EvalRun {
  id: string;
  at: string;
  by: string;
  /**
   * running: a crew's trials are being collected on its runtime. open: the run waits for the caller's
   * own AI (`awaiting` says for what). done or failed: ended.
   */
  status: 'running' | 'open' | 'done' | 'failed';
  /** An open run's wait: the answers to a skill's or pack's cases, or the verdicts on a crew's answers. */
  awaiting?: 'answers' | 'verdicts';
  /** A crew's answers, cut, kept only while the caller's AI judges them. */
  pending?: Array<{ case: string; repeat: number; answer: string }>;
  /** The version of the target the run measured: a crew's revision, a skill's or a pack's version. */
  revision: string;
  repeats: number;
  /** With the target: the crew, or the caller's AI with the skill's or pack's text. */
  with?: ArmResult;
  /** Without it, for a skill or a pack: the caller's AI with nothing, so the score says what the text changes. */
  without?: ArmResult;
  /** The score of the newest earlier run of another revision, and that revision. */
  previous?: { revision: string; score: number; delta: number };
  /** The model the caller said answered, as it said it. */
  model?: string;
  /** The principal that sent the answers or the verdicts. */
  answered_by?: string;
  error?: string;
  finished_at?: string;
}

export interface EvalSet {
  spec: 'aimeat.evalset/1';
  owner: string;
  target: EvalTarget;
  cases: EvalCase[];
  repeats: number;
  updatedAt: string;
  updatedBy: string;
  runs: EvalRun[];
}

/** `owner` is the account's GHII; the record lives in that account's service namespace. */
const nsOf = (owner: string) => serviceNamespaceOf(owner);
const keyOf = (t: EvalTarget) => `evalset.${Buffer.from(`${t.kind}|${t.name}`, 'utf8').toString('hex')}`;
const str = (v: unknown) => (typeof v === 'string' ? v.trim() : '');

/** Read a written list of cases: shapes, bounds and unique ids. */
export function checkCases(input: unknown): { ok: true; cases: EvalCase[] } | { ok: false; message: string } {
  if (!Array.isArray(input) || input.length === 0) return { ok: false, message: 'cases is a list of 1 to 10 { id, prompt, expect: [{ kind, value }] }.' };
  if (input.length > CASES_MAX) return { ok: false, message: `At most ${CASES_MAX} cases: each run asks an answer for every case, repeat and arm.` };
  const seen = new Set<string>();
  const out: EvalCase[] = [];
  for (const [i, raw] of input.entries()) {
    const r = (raw && typeof raw === 'object' ? raw : {}) as Record<string, unknown>;
    const at = `cases[${i}]`;
    const id = str(r.id);
    if (!ID_RE.test(id) || seen.has(id)) return { ok: false, message: `${at}.id is a short lowercase name (letters, digits, hyphens), used once.` };
    seen.add(id);
    const prompt = str(r.prompt);
    if (!prompt || prompt.length > TEXT_MAX) return { ok: false, message: `${at}.prompt is what is asked, at most ${TEXT_MAX} characters.` };
    const expect = Array.isArray(r.expect) ? r.expect : [];
    if (expect.length === 0 || expect.length > 5) return { ok: false, message: `${at}.expect is 1 to 5 { kind: contains | not_contains | judge, value }.` };
    const checked: EvalCase['expect'] = [];
    for (const [j, e] of expect.entries()) {
      const x = (e && typeof e === 'object' ? e : {}) as Record<string, unknown>;
      const kind = x.kind as ExpectKind;
      const value = str(x.value);
      if (!EXPECT_KINDS.includes(kind)) return { ok: false, message: `${at}.expect[${j}].kind is one of ${EXPECT_KINDS.join(', ')}.` };
      if (!value || value.length > TEXT_MAX) return { ok: false, message: `${at}.expect[${j}].value is the words (contains, not_contains) or the rubric (judge), at most ${TEXT_MAX} characters.` };
      checked.push({ kind, value });
    }
    out.push({ id, prompt, expect: checked });
  }
  return { ok: true, cases: out };
}

export async function readEvalSet(storage: Storage, owner: string, target: EvalTarget): Promise<EvalSet | null> {
  const rec = await storage.getMemory(nsOf(owner), keyOf(target));
  const v = rec?.value as EvalSet | undefined;
  return v && v.spec === 'aimeat.evalset/1' && v.owner === owner ? v : null;
}

/** Change the set on its version: `change` gets what is stored (or null) and answers what to store. */
export async function updateEvalSet(
  storage: Storage, owner: string, target: EvalTarget, change: (live: EvalSet | null) => EvalSet,
): Promise<EvalSet> {
  for (let attempt = 0; attempt < 30; attempt++) {
    const rec = await storage.getMemory(nsOf(owner), keyOf(target));
    const live = rec?.value && (rec.value as EvalSet).spec === 'aimeat.evalset/1' ? rec.value as EvalSet : null;
    const next = change(live);
    const now = new Date().toISOString();
    const record = {
      key: keyOf(target), ownerGaii: nsOf(owner), value: next, visibility: 'private' as const, tags: ['eval-set'], ttlHours: null,
      version: (rec?.version ?? 0) + 1, createdAt: rec?.createdAt ?? now, updatedAt: now,
    };
    const saved = rec ? await storage.setMemoryIfVersion(record, rec.version) : await storage.createMemoryIfAbsent(record);
    if (saved) return next;
  }
  throw new Error('The eval set changed repeatedly. Try again.');
}

/** Write the cases (and the repeats); the runs stay. */
export async function writeEvalSet(
  storage: Storage, owner: string, target: EvalTarget, cases: EvalCase[], repeats: number, by: string,
): Promise<EvalSet> {
  return updateEvalSet(storage, owner, target, live => ({
    spec: 'aimeat.evalset/1', owner, target, cases, repeats,
    updatedAt: new Date().toISOString(), updatedBy: by, runs: live?.runs ?? [],
  }));
}

/** Remove the set with its runs. False when the account has no set for this target. */
export async function removeEvalSet(storage: Storage, owner: string, target: EvalTarget, by: string): Promise<boolean> {
  if (!(await readEvalSet(storage, owner, target))) return false;
  return storage.deleteMemory(nsOf(owner), keyOf(target), by);
}
