/**
 * @file src/services/workflow/internal/run-redaction.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What the run doors serve of a run: an observation of a credential record shows what
 *   the memory doors show of that record.
 *
 *   A run keeps what each signal leaf saw, and a json_field leaf keeps the field's value. A signal now
 *   reads a credential record as the memory doors show it (eval-context.ts), so a new run never holds
 *   one. A run recorded before that can, and GET /v1/workflows/:id/runs and /runs/:runId, the
 *   connector's twin and the MCP tools all read runs through store.ts listRuns and getRun, which pass
 *   every run through here. The same redaction as the memory doors (services/secret/records.ts): no
 *   second list of what counts as a credential.
 *
 *   The second rule here is who may read an observation at all. A json_field leaf holds the field
 *   value of one of the owner's records, and an llm leaf's `reason` can quote what the model read.
 *   A caller that does not read the owner's records as the owner (services/owner-scope/scope-read.ts) gets
 *   those values withheld, and keeps every step's green or red state.
 * @structure shownRun(run) · withoutObservedValues(run, opts)
 * @usage return shownRun(rec.value as WorkflowRun);
 * @version-history
 *   v1.5.0 — 2026-12-23 — withoutObservedValues takes the note a withheld value reads as and the steps it is for,
 *     so the label's pass (run-served.ts) serves a step whose list is hidden the same way; the keys of the lists
 *     above a child run are withheld (security review portion 39, coherence C4).
 *   v1.4.0 — 2026-12-23 — The fields come from one list (run-holds.ts): what a step's `when` read is redacted as
 *     its other checks are, and withoutObservedValues also withholds a person's answer, why an earlier answer was
 *     refused, the fingerprint of the content a review question is about, a loop's output fingerprints, and the
 *     list's item in a child run's variables, keys and question (security review portion 39, F-b27ee3f947, F-5fe89d8597).
 *   v1.3.0 — 2026-12-08 — withoutObservedValues withholds a fan-out step's items and its branches' failure
 *     messages (workflow pipelines plan, landing L4), and serves the keys its branches read and wrote as their
 *     templates (security review of L4, F4).
 *   v1.2.0 — 2026-12-08 — withoutObservedValues withholds a step's failure message too (WorkflowRunStep.failure;
 *     workflow pipelines plan, landing L2); the code and the time stay.
 *   v1.1.0 — 2026-10-20 — withoutObservedValues: a caller that does not read as the owner is served
 *     the run without its observed values. The run doors gave any caller holding workflow:read the
 *     owner's private field values out of a run the owner had started in person (secaudit 2026-10,
 *     wf-preflight-skips-step-authority, the related run-read gap).
 *   v1.0.0 — 2026-09-24 — Initial.
 */
import { isSecretRecordKey, shownMemoryValue } from '../../secret/records.js';
import type { WorkflowRun, WorkflowRunStep } from '../../../models/workflow-schemas.js';
import { branchVars } from '../../../models/workflow-fanout.js';
import { template } from '../../workflow-authority/engine-util.js';
import { OBSERVED_FIELDS, KEY_FIELDS } from './run-holds.js';

/** What an llm leaf said about a credential record: its words can quote what it read. */
const WITHHELD_REASON = 'withheld: the record holds a credential';

/**
 * One observation tree with every leaf that names a credential record redacted. A leaf is the object
 * that carries `key`; the composites (`all`, `any`, `when`) are walked through.
 */
function shownObservation(observed: unknown): unknown {
    if (Array.isArray(observed)) return observed.map(shownObservation);
    if (!observed || typeof observed !== 'object') return observed;
    const leaf = observed as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(leaf)) out[field] = shownObservation(value);
    if (typeof leaf.key === 'string' && isSecretRecordKey(leaf.key)) {
        if ('value' in out) out.value = shownMemoryValue(leaf.key, leaf.value);
        if ('reason' in out) out.reason = WITHHELD_REASON;
    }
    return out;
}

/** A run as a door may serve it. Anything that is not a run's shape passes through untouched. */
export function shownRun(run: WorkflowRun): WorkflowRun {
    return mapObservations(run, shownObservation);
}

/** What an observed value reads as for a caller that does not read the owner's records as the owner. */
export const WITHHELD_NOT_AS_OWNER = 'withheld: this session does not read the owner\'s records as the owner';

/**
 * One observation tree with every leaf's value and reason withheld. The leaf keeps its key, its op
 * and the verdict fields the page draws green or red from; only what was READ out of the record is
 * removed, because that is the record's content and not the run's outcome.
 */
function withoutLeafValues(observed: unknown, note: string): unknown {
    if (Array.isArray(observed)) return observed.map(o => withoutLeafValues(o, note));
    if (!observed || typeof observed !== 'object') return observed;
    const leaf = observed as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    for (const [field, value] of Object.entries(leaf)) out[field] = withoutLeafValues(value, note);
    if (typeof leaf.key === 'string') {
        if ('value' in out) { out.value = null; out.withheld = note; }
        if ('reason' in out) { out.reason = note; out.withheld = note; }
    }
    return out;
}

/**
 * A run as a route or a tool may serve it to a caller that does not read the owner's records as the owner:
 * the steps, their states and their keys, without the values the signals read out of the records.
 * `opts.note` is what a withheld value reads as. `opts.only` names the steps this is done for (the ones
 * whose list a label hides, run-served.ts); every other step, the variables and the loops stay as they are.
 */
export function withoutObservedValues(run: WorkflowRun, opts: { note?: string; only?: ReadonlySet<string> } = {}): WorkflowRun {
    const { note = WITHHELD_NOT_AS_OWNER, only } = opts;
    const out = mapObservations(run, o => withoutLeafValues(o, note), only);
    if (!out || typeof out !== 'object' || !out.steps || typeof out.steps !== 'object') return out;
    const items = only ? new Set<string>() : itemVars(run);
    // A failure's message can quote what the step's work read or wrote (a schema refusal, a provider's
    // answer), so it goes as an observed value does; its code and time stay.
    for (const [id, step] of Object.entries(out.steps)) {
        if (only && !only.has(id)) continue;
        if (step?.failure) out.steps[id] = { ...step, failure: { ...step.failure, message: note } };
        if (step?.human) out.steps[id] = { ...out.steps[id]!, human: withoutAnswer(run, id, step.human, items, note) };
        // A fan-out step's items were read out of a record, and a branch's failure can quote it. The keys
        // its branches read and wrote hold the items too, so they are served as their templates. The keys
        // of a child run started for an item hold the item the same way. The step names the inputs a branch
        // did not get (heldInputs) the same way, so a branch's own list of them is not served.
        const s = out.steps[id];
        if (s?.branches?.length || (s && items.size)) out.steps[id] = withoutItemKeys(run, id, s, items, note);
        if (s?.branches?.length) {
            out.steps[id] = { ...out.steps[id]!, branches: s.branches.map(b => ({ ...without(b, 'heldInputs'), value: note, ...(b.failure ? { failure: { ...b.failure, message: note } } : {}) })) };
        }
    }
    if (only) return out;
    if (items.size) out.vars = { ...run.vars, ...Object.fromEntries([...items].map(name => [name, note])) };
    // The key of a list above can itself be completed with an item of a list above that.
    if (run.parent?.lists?.length) out.parent = { ...run.parent, lists: [] };
    // An unkeyed sha256 of an output confirms a guessed value, as the run log's fingerprint does.
    if (run.loops) out.loops = Object.fromEntries(Object.entries(run.loops).map(([id, l]) => [id, l?.prints ? without(l, 'prints') : l]));
    return out;
}

/** The object without one of its fields. */
function without<T extends object, K extends keyof T>(o: T, field: K): Omit<T, K> {
    const out = { ...o };
    delete (out as Partial<T>)[field];
    return out;
}

/**
 * The variables that hold a list's item: in a child run started for one branch of a fan-out, or for a
 * step of such a child (a deeper run does not say whether a list stands above it, so it counts as one),
 * every declared variable the parent filled. A variable at its default says nothing of a record.
 */
function itemVars(run: WorkflowRun): Set<string> {
    if (!run.parent || (run.parent.branch === undefined && run.parent.depth < 2)) return new Set();
    return new Set((run.defSnapshot?.vars ?? []).filter(v => run.vars?.[v.name] && run.vars[v.name] !== v.default).map(v => v.name));
}

/** The run's variables without the ones in `hidden`, so a template keeps those as `{name}`. */
function varsWithout(run: WorkflowRun, hidden: Set<string>): Record<string, string> {
    return Object.fromEntries(Object.entries(run.vars ?? {}).filter(([name]) => !hidden.has(name)));
}

/**
 * A question's bookkeeping without what the person answered (their pick and their own words) and without
 * why an earlier answer was refused, which quotes it. The question stays; one whose text holds a list's
 * item is served with the variable's name in its place.
 */
function withoutAnswer(run: WorkflowRun, id: string, h: NonNullable<WorkflowRunStep['human']>, items: Set<string>, note: string): NonNullable<WorkflowRunStep['human']> {
    const a = run.defSnapshot?.steps?.find(s => s.id === id)?.action;
    // A question the node itself put on the step (a loop's limit, the cost cap) is made of no variable.
    const own = a?.kind === 'human-input' && !h.loop && !h.cost;
    return {
        ...h,
        ...(items.size && own ? { question: { ...h.question, prompt: template(a.question.prompt, varsWithout(run, items)) } } : {}),
        ...(h.answer ? { answer: { ...without(h.answer, 'other'), picks: [], pick: note } } : {}),
        ...(h.previousFailure ? { previousFailure: note } : {}),
        // An unkeyed sha256 of the reviewed content confirms a guessed value, and the key can hold the item.
        ...(h.reviews ? { reviews: {
            ...h.reviews, hash: h.reviews.hash && note,
            ...(items.size && own && a.reviews_key ? { key: (run.keyPrefix ?? '') + template(a.reviews_key, varsWithout(run, items)) } : {}),
        } } : {}),
    };
}

/** Every text with a `{variable}` in a value: a step's key templates, whatever kind of step it is. */
function templatesIn(value: unknown): string[] {
    if (typeof value === 'string') return value.includes('{') ? [value] : [];
    if (!value || typeof value !== 'object') return [];
    return Object.values(value).flatMap(templatesIn);
}

/**
 * A step's keys as a caller who does not read as the owner is served them: a key an item completed is its
 * template, with the run's variables in and the item's variables as `{<name>}` (security review of L4,
 * F4). Any other key that holds an item is withheld.
 */
function withoutItemKeys(run: WorkflowRun, id: string, rs: WorkflowRunStep, hidden: Set<string>, note: string): WorkflowRunStep {
    const step = run.defSnapshot?.steps?.find(s => s.id === id);
    const fe = step?.for_each;
    const branches = fe ? rs.branches ?? [] : [];
    const vars = run.vars ?? {};
    const shown = varsWithout(run, hidden);
    const pre = run.keyPrefix ?? '';
    const finished = new Map<string, string>();
    for (const t of new Set(templatesIn([step, run.resolved?.find(x => x.stepId === id)]))) {
        for (const filled of fe && branches.length ? branches.map(b => ({ ...vars, ...branchVars(fe, b) })) : [vars]) {
            const real = template(t, filled);
            const served = template(t, shown);
            if (real !== served) { finished.set(real, served); if (pre) finished.set(pre + real, pre + served); }
        }
    }
    const values = [...branches.map(b => b.value), ...[...hidden].map(name => vars[name] ?? '')].filter(v => v.length > 0);
    const serve = (k: string): string => finished.get(k) ?? (values.some(v => k.includes(v)) ? note : k);
    const observedKeys = (node: unknown): unknown => {
        if (Array.isArray(node)) return node.map(observedKeys);
        if (!node || typeof node !== 'object') return node;
        return Object.fromEntries(Object.entries(node).map(([f, v]) => [f, (f === 'key' || f === 'error') && typeof v === 'string' ? serve(v) : observedKeys(v)]));
    };
    const out: WorkflowRunStep = { ...rs };
    for (const f of KEY_FIELDS) if (rs[f]) out[f] = [...new Set(rs[f].map(serve))];
    if (hidden.size) for (const f of OBSERVED_FIELDS) if (rs[f] !== undefined) out[f] = observedKeys(rs[f]);
    return out;
}

/** Apply one observation rewrite to every field of every step (or of the steps in `only`) that holds what a check read (run-holds.ts). */
function mapObservations(run: WorkflowRun, rewrite: (observed: unknown) => unknown, only?: ReadonlySet<string>): WorkflowRun {
    if (!run || typeof run !== 'object' || !run.steps || typeof run.steps !== 'object') return run;
    const steps: WorkflowRun['steps'] = {};
    for (const [id, step] of Object.entries(run.steps)) {
        if (!step || typeof step !== 'object' || (only && !only.has(id))) { steps[id] = step; continue; }
        const next = { ...step };
        for (const f of OBSERVED_FIELDS) if (step[f] !== undefined) next[f] = rewrite(step[f]);
        steps[id] = next;
    }
    return { ...run, steps };
}
