/**
 * @file src/services/decide/runs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One decision asked of many records, built once so no app builds it again (TARGET-080).
 *
 *   TypeSafe has no batch endpoint, no job queue and no bulk evaluation: a run over an organism's
 *   documents is N separate requests. Every app that wanted one would otherwise write its own loop,
 *   and each would get the same three things wrong: too many requests at once (a cookbook of theirs
 *   hit the limit at eight workers on a shared key), a retry storm on 429, and a run that dies halfway
 *   and starts again from the first record.
 *
 *   SO: a run is a record, `decide.runs.<id>`, holding the questions, the items and a result per item.
 *   It returns a handle at once and works in the background with at most `decideConcurrency` requests
 *   open. Every item goes through decideForOwner(), so each is scrubbed, metered and recorded exactly
 *   as a single decision is. Progress is written as it goes, so a run the process lost (a restart)
 *   reads as `interrupted` and `resume` carries on from the first item without a result.
 *
 *   WHERE THE ITEMS COME FROM. `items` (the caller sends each state), `keys` (the owner's memory
 *   records, each value one state) or `prefix` (every owner record under it). A memory value is often
 *   a collection rather than one thing, so `items` is the general form and the other two are
 *   conveniences. `fields` narrows each state to the named top-level fields: the model's accuracy
 *   falls as unrelated content grows, and the cost is in the state.
 *
 *   THE KEY CEILING. One record per run, and only the newest RUNS_KEPT per owner are kept, so a
 *   scheduled run every day does not fill the owner's 1000 keys in three years.
 *
 *   WHO READS WHAT. A run lives in the owner's namespace whoever started it, and reads `keys` and
 *   `prefix` there. A caller that does not read as the owner (owner-scope-read.ts: an agent without
 *   memory:read-as-owner) reads only the records the memory route would show it: a private record of
 *   the owner is left out of a prefix and answers as an absent one on keys, with the note that names
 *   the permission. It sees, resumes and stops only the runs it started itself (RunViewer). The owner
 *   in person, an app grant and an agent holding the word read and see everything, as before.
 * @structure
 *   startDecideRun · getDecideRun · resumeDecideRun · stopDecideRun · listDecideRuns · runViewerOf
 * @usage
 *   const run = await startDecideRun(storage, config, caller, { questions, keys, fields });
 *   const run = await getDecideRun(storage, caller.gaii, id, runViewerOf(caller));
 * @version-history
 *   2026-12-22 — A run whose account is erased stops, sends no further item and does not write its record
 *     again (ai/account-watch.ts; security review portion 31).
 *   2026-11-04 — The AI call limit is counted in the node's storage (requireAiCallTurnOnNode; codebase analysis 2026-11-03, HA stage 2).
 *   v1.7.1 — 2026-10-25 — A run an agent started or resumed reads the owner's records with a reader for
 *     that agent (caller.readerAs), so its clearance and the labels' audience apply (secaudit2026oct22).
 *   v1.7.0 — 2026-10-22 — A caller that does not read as the owner reads only the records the memory
 *     route shows it (ownerScopeView), on keys, on prefix and again at each item's read, so a run
 *     stored before the change resumes under the caller's current rights; it sees, resumes and stops
 *     only the runs it started (RunViewer, runViewerOf). listDecideRuns answers { runs, omitted }
 *     (secaudit 2026-10, v83 startDecideRun:keys-prefix-read-as-owner and v84
 *     getDecideRun:runs-keyed-by-owner-ghii).
 *   v1.6.1 — 2026-10-20 — stopDecideRun reads the run under the owner before it sets the stop flag
 *     (test/unit/decide-run-stop-owner.test.ts).
 *   v1.6.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     A run counts once at its start and once at a resume; its items pass `limit: 'exempt'`.
 *   v1.5.0 — 2026-09-30 — One classification reader per run, and the warning-classified records it
 *     sent to the decision model are kept on the run as `classification_warnings` (TARGET-082
 *     review, item 2), so a run's record and its summary name them.
 *   v1.4.0 — 2026-09-29 — A run reads each record through readAiRecords (services/ai-inputs.ts): the
 *     credential mask and the classification check; a refused record is that item's error (TARGET-082).
 *   v1.3.0 — 2026-09-24 — A run never sends a record the node reads and trusts (utils/reserved-keys.ts)
 *     to the provider: a `keys` list naming one is refused 403 RESERVED_KEY, a `prefix` runs over the
 *     keys it resolves to less those, and the read itself checks again. The old guard read only the
 *     prefix as typed, so `prefix: "de"` reached `decide.apikey`.
 *   v1.2.0 — 2026-09-23 — A run may name the decision provider every item is asked on.
 *   v1.1.0 — 2026-09-20 — A run may name one of the owner's decision rules in place of questions;
 *     each result then carries the rule's outcome.
 *   v1.0.1 — 2026-09-19 — A run records its app under the one name (services/ai-app-id.ts).
 *   v1.0.0 — 2026-09-19 — Initial (TARGET-080).
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { logger } from '../../utils/logger.js';
import { upsertPrivateRecord } from '../private-record.js';
import { emitChange } from '../event-bus.js';
import { watchAccount } from '../ai/account-watch.js';
import { canonicalAiAppId } from '../ai/app-id.js';
import type { JevQuestion } from './limits.js';
import { decideForOwner, ruleCallerKind, type DecideCaller } from './service.js';
import { ruleForCaller } from './rules.js';
import { getProvider } from './providers.js';
import { DecideError } from './errors.js';
import { Semaphore } from './pacer.js';
import { isReservedServerKey } from '../../utils/reserved-keys.js';
import { readAiRecords } from '../ai/inputs.js';
import { systemReader, readerForCaller, warningsNote, type ContentReader } from '../classification/reader.js';
import { localAccountName } from '../../utils/gaii.js';
import { ClassificationError } from '../classification/labels.js';
import { requireAiCallTurnOnNode } from '../account/limits.js';
import { ownerScopeView, READ_AS_OWNER_NOTE } from '../owner/scope-read.js';

const RUN_PREFIX = 'decide.runs.';
const RUNS_KEPT = 50;
const MAX_ITEMS = 1000;
const MAX_RATE_RETRIES = 5;
const SAVE_EVERY = 10;

export type RunState = 'running' | 'done' | 'stopped' | 'interrupted';

export interface RunItem { subject: string; state?: unknown }
export interface RunResult {
  decision_id?: string;
  /** One value per question: the choice, the score, or the yes-probability. The record has the rest. */
  values?: Record<string, number | string>;
  cached?: boolean;
  /** When the run named a decision rule: what its bands made of this item, and whether a gate stopped it. */
  outcome?: 'act' | 'ask' | 'stop';
  proceed?: boolean;
  error?: { code: string; message: string };
}
export interface DecideRun {
  id: string;
  state: RunState;
  /** The owner's decision rule every item is run through, or null when the run carries its own questions. */
  rule?: string | null;
  /** The decision provider every item is asked on, when the run named one. */
  provider?: string | null;
  questions: Record<string, JevQuestion>;
  /** Items the caller sent carry their state; key items are read when their turn comes. */
  items: RunItem[];
  source: 'items' | 'keys' | 'prefix';
  fields: string[] | null;
  gates: string | null;
  thresholds: Record<string, unknown> | null;
  names: string[];
  results: Record<string, RunResult>;
  counts: { total: number; done: number; failed: number; pending: number };
  cost_usd: number;
  principal: string;
  app_id: string | null;
  created_at: string;
  updated_at: string;
  /** The warning-classified records the run sent to the decision model. Absent when there were none. */
  classification_warnings?: NonNullable<ReturnType<typeof warningsNote>['classification_warnings']>;
}

export interface StartRunInput {
  /** One of the owner's decision rules, in place of questions, thresholds and gates. */
  rule?: string;
  /** The decision provider to ask for every item. */
  provider?: string;
  questions?: Record<string, JevQuestion>;
  items?: RunItem[];
  keys?: string[];
  prefix?: string;
  fields?: string[];
  gates?: string;
  thresholds?: Record<string, unknown>;
  names?: string[];
}

/** Runs this process is working on right now, by id, with the flag that stops them. */
const active = new Map<string, { stop: boolean }>();

// Named for this module: the workflow store exports a `runKey` too, and a scanner that resolves
// builders by name read this one as the workflows prefix.
const decideRunKey = (id: string) => `${RUN_PREFIX}${id}`;

/**
 * True when the caller reads every record and every run in the owner's namespace: it reads as the
 * owner (`readsAll`, set by the REST route and the MCP tool from owner-scope-read.ts readsAsOwner),
 * or the namespace is its own (the owner's own sessions, a visitor whose runs are keyed by its home
 * GHII). Absent, a caller of another identity reads only what the memory route would show it.
 */
function readsEverything(caller: Pick<DecideCaller, 'gaii' | 'principal' | 'readsAll'>): boolean {
  return caller.readsAll === true || caller.principal === caller.gaii;
}

/** Who is reading runs under an owner GHII: every run, or only the runs this principal started. */
export interface RunViewer { principal: string; all: boolean }

/** The viewer a caller reads runs as. */
export function runViewerOf(caller: Pick<DecideCaller, 'gaii' | 'principal' | 'readsAll'>): RunViewer {
  return { principal: caller.principal, all: readsEverything(caller) };
}

/** A run another same-owner principal started is a private owner record: hidden as the memory route hides it. */
function runVisible(run: DecideRun, viewer?: RunViewer): boolean {
  return !viewer || viewer.all || run.principal === viewer.principal;
}

/** What a hidden record and an absent one answer to a caller that does not read as the owner: the same. */
const NOT_YOURS_OR_GONE = `No such record. ${READ_AS_OWNER_NOTE}`;

/** Why a run does not send these records: the node reads them to decide what it does. */
function reservedSubjectMessage(keys: string[]): string {
  return `${keys.map(k => `"${k}"`).join(', ')}: this node reads ${keys.length === 1 ? 'that record' : 'those records'} `
    + 'to decide what it does, so a decision run does not send it to a decision provider.';
}

async function save(storage: Storage, owner: string, run: DecideRun): Promise<void> {
  run.updated_at = new Date().toISOString();
  const done = Object.values(run.results).filter(r => r.decision_id).length;
  const failed = Object.values(run.results).filter(r => r.error).length;
  run.counts = { total: run.items.length, done, failed, pending: run.items.length - done - failed };
  await upsertPrivateRecord(storage, owner, decideRunKey(run.id), run, ['decide', 'run']);
  emitChange('ai-decisions', owner);
}

function project(value: unknown, fields: string[] | null): unknown {
  if (!fields || !value || typeof value !== 'object' || Array.isArray(value)) return value;
  const o = value as Record<string, unknown>;
  return Object.fromEntries(fields.filter(f => f in o).map(f => [f, o[f]]));
}

/** Keep the newest RUNS_KEPT runs; a finished older one is deleted. A running one is never touched. */
async function pruneRuns(storage: Storage, owner: string): Promise<void> {
  const runs = await storage.listMemoryMeta(owner, { prefix: RUN_PREFIX });
  if (runs.length <= RUNS_KEPT) return;
  const old = [...runs].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt))).slice(RUNS_KEPT);
  for (const r of old) {
    const id = r.key.slice(RUN_PREFIX.length);
    if (!active.has(id)) await storage.deleteMemory(owner, r.key);
  }
}

/** The reader's warning-classified records join the run's, one entry per key, so a save carries them. */
function noteWarnings(run: DecideRun, reader: ContentReader): void {
  const found = warningsNote(reader).classification_warnings;
  if (!found) return;
  const had = run.classification_warnings ?? [];
  const more = found.filter(w => !had.some(h => h.key === w.key));
  if (more.length) run.classification_warnings = [...had, ...more];
}

async function work(storage: Storage, config: AimeatConfig, caller: DecideCaller, run: DecideRun): Promise<void> {
  const flag = { stop: false };
  active.set(run.id, flag);
  const gate = new Semaphore(config.decideConcurrency);
  let sinceSave = 0;
  const pending = run.items.filter(i => !run.results[i.subject]?.decision_id);
  // The one loader of what a model reads (services/ai/inputs.ts) asks with a reader for the agent
  // that started or resumed the run, so its clearance and the labels' audience apply as on an AI
  // job's input_keys (secaudit2026oct22); the owner in person and an app grant read with the node's
  // own reader, as before. One reader for the run, so the warning-classified records it sent are
  // collected in one place and kept on the run (TARGET-082 review, item 2).
  const reader = caller.readerAs
    ? readerForCaller({ storage, config }, {
      gaii: caller.principal, owner: localAccountName(caller.gaii),
      roles: [...caller.readerAs.roles], scopes: [...caller.readerAs.scopes],
    })
    : systemReader({ storage, config }, caller.gaii);
  // One watch for the whole run (ai/account-watch.ts): a decision watches its own call only, so the
  // item after an erasure would start with no account and be recorded under the freed name, and the
  // run's own record would be written there again.
  const account = watchAccount(storage, caller.gaii);
  const keep = async (): Promise<void> => {
    noteWarnings(run, reader);
    if (!(await account.gone())) await save(storage, caller.gaii, run);
  };

  const one = async (item: RunItem): Promise<void> => {
    if (flag.stop) return;
    let state = item.state;
    if (run.source !== 'items') {
      // Checked again at the read, where the record would leave: a run stored before startDecideRun
      // refused these keys can still be resumed.
      if (isReservedServerKey(item.subject)) {
        run.results[item.subject] = { error: { code: 'RESERVED_KEY', message: reservedSubjectMessage([item.subject]) } };
        return;
      }
      // The memory route's rule for a caller that does not read as the owner (memory:read-as-owner),
      // checked at each read so a resumed run follows the resuming caller's current rights. A hidden
      // record answers exactly as an absent one, so the run is no way to learn which keys exist.
      if (!readsEverything(caller)) {
        const raw = await storage.getMemory(caller.gaii, item.subject);
        if (!raw || !ownerScopeView([raw], caller.principal, false).length) {
          run.results[item.subject] = { error: { code: 'NOT_FOUND', message: NOT_YOURS_OR_GONE } };
          return;
        }
      }
      // The one loader of what a model reads (services/ai/inputs.ts): the credential mask and the
      // classification check, with the run's reader.
      let rec: { value: unknown } | undefined;
      try {
        [rec] = await readAiRecords({ storage, config }, reader, caller.gaii,
          [{ key: item.subject, namespace: caller.gaii }], { capability: 'decide' });
      } catch (err) {
        if (!(err instanceof ClassificationError)) throw err;
        run.results[item.subject] = { error: { code: err.code, message: err.message } };
        return;
      }
      if (!rec || rec.value === undefined) {
        run.results[item.subject] = { error: { code: 'NOT_FOUND', message: 'The record is gone.' } };
        return;
      }
      state = rec.value;
    }
    for (let attempt = 0; ; attempt++) {
      if (await account.gone()) flag.stop = true;
      if (flag.stop) return;
      try {
        // A run that names a rule sends each state and nothing else, exactly as a single call does.
        // The run's start or resume counted the AI call limit once; its items are not counted again.
        const r = await decideForOwner(storage, config, { ...caller, limit: 'exempt' }, {
          state: project(state, run.fields), subject: item.subject,
          ...(run.rule ? { rule: run.rule } : {
            questions: run.questions,
            ...(run.gates ? { gates: run.gates } : {}),
            ...(run.thresholds ? { thresholds: run.thresholds } : {}),
          }),
          ...(run.names.length ? { names: run.names } : {}),
          ...(run.provider ? { provider: run.provider } : {}),
        });
        run.results[item.subject] = {
          decision_id: r.decision_id, cached: r.cached,
          values: Object.fromEntries(Object.entries(r.answers).map(([q, a]) => [q, a.value])),
          ...(r.outcome ? { outcome: r.outcome, proceed: r.proceed !== false } : {}),
        };
        run.cost_usd += r.usage.cost_usd;
        return;
      } catch (e) {
        const de = e as DecideError & { status?: number; code?: string; details?: { retry_after_ms?: number } };
        // A rate limit is a wait, not a failure. Everything else is this item's answer.
        if (de.code === 'RATE_LIMITED' && attempt < MAX_RATE_RETRIES) {
          await new Promise(r => setTimeout(r, Math.min(60_000, de.details?.retry_after_ms ?? 5_000)));
          continue;
        }
        // A run that has run out of money or been switched off stops: every next item would fail the same way.
        if (['QUOTA_EXHAUSTED', 'APP_QUOTA_EXHAUSTED', 'AGENT_QUOTA_EXHAUSTED', 'DECIDE_DISABLED', 'NO_API_KEY', 'INVALID_API_KEY',
          'DATAMAP_REQUIRED', 'RULE_NOT_FOUND', 'RULE_NOT_FOR_CALLER'].includes(de.code ?? '')) {
          flag.stop = true;
        }
        run.results[item.subject] = { error: { code: de.code ?? 'ERROR', message: (e as Error).message } };
        return;
      }
    }
  };

  try {
    await Promise.all(pending.map(item => gate.run(async () => {
      await one(item);
      if (++sinceSave >= SAVE_EVERY) {
        sinceSave = 0;
        await keep().catch(err =>
          logger.warn('[decide] run progress save failed; it is saved again at the end', { id: run.id, error: String(err) }));
      }
    })));
    run.state = flag.stop && run.items.some(i => !run.results[i.subject]) ? 'stopped' : 'done';
  } catch (err) {
    run.state = 'interrupted';
    logger.error('[decide] run failed', { id: run.id, error: String(err) });
  } finally {
    active.delete(run.id);
    await keep().catch(err =>
      logger.error('[decide] run final save failed', { id: run.id, error: String(err) }));
  }
}

function validateInput(input: StartRunInput): void {
  const sources = [input.items, input.keys, input.prefix].filter(s => s !== undefined).length;
  if (sources !== 1) {
    throw new DecideError('INVALID_BODY', 400, 'Give exactly one of items, keys or prefix.');
  }
  if (input.fields !== undefined && (!Array.isArray(input.fields) || input.fields.some(f => typeof f !== 'string'))) {
    throw new DecideError('INVALID_BODY', 400, 'fields must be a list of field names.');
  }
}

/** Start a run. Returns the run record at once; the work continues in the background. */
export async function startDecideRun(
  storage: Storage, config: AimeatConfig, caller: DecideCaller, input: StartRunInput,
): Promise<DecideRun> {
  if (!config.decideEnabled) {
    throw new DecideError('DECIDE_DISABLED', 503, 'The operator has turned the decision model off on this node.');
  }
  // POST /v1/ai/decide/runs and aimeat_decide_run both arrive here: a run is one AI call started on
  // a request, counted against the account before the run record is written.
  await requireAiCallTurnOnNode(config, caller.gaii, caller.limit);
  validateInput(input);
  if (input.rule !== undefined) {
    // Refused here, once, rather than a thousand times in the background: the rule is not there, is
    // not for this kind of caller, or the caller sent what the rule fixes.
    const fixed = (['questions', 'thresholds', 'gates'] as const).filter(f => input[f] !== undefined);
    if (typeof input.rule !== 'string' || fixed.length) {
      throw new DecideError('RULE_FIXES_QUESTIONS', 400,
        `A run that names a rule sends only the items: the rule holds the ${fixed.join(', ') || 'questions'}. Leave them out, or run without a rule.`);
    }
    await ruleForCaller(storage, caller.gaii, input.rule, ruleCallerKind(caller));
  }
  // A provider that does not exist is refused once, here, rather than on every item.
  if (input.provider !== undefined) {
    if (typeof input.provider !== 'string' || !(await getProvider(storage, config, caller.gaii, input.provider))) {
      throw new DecideError('UNKNOWN_PROVIDER', 400, `'${String(input.provider)}' is not a decision provider you can use.`);
    }
  }
  let items: RunItem[];
  let source: DecideRun['source'];
  if (input.items) {
    if (!Array.isArray(input.items) || input.items.some(i => !i || typeof i.subject !== 'string' || !i.subject)) {
      throw new DecideError('INVALID_BODY', 400, 'items must be a list of { subject, state }, each with its own subject.');
    }
    items = input.items.map(i => ({ subject: i.subject.slice(0, 500), state: i.state }));
    source = 'items';
  } else if (input.keys) {
    if (!Array.isArray(input.keys) || input.keys.some(k => typeof k !== 'string' || !k)) {
      throw new DecideError('INVALID_BODY', 400, 'keys must be a list of memory keys.');
    }
    // Every record a run reads goes to the decision provider. A key the node reads and trusts (its
    // AI and decision keys, the payout record, the spend cap) is not sent, and a list that names one
    // is refused whole rather than run in part.
    const reserved = input.keys.filter(k => isReservedServerKey(k));
    if (reserved.length > 0) throw new DecideError('RESERVED_KEY', 403, reservedSubjectMessage(reserved));
    items = [...new Set(input.keys)].map(k => ({ subject: k }));
    source = 'keys';
  } else {
    // A prefix that lies wholly inside the node's own records names nothing of the owner's. One that
    // merely covers some of them ("de" covers decide.*) runs over the rest: the check is made on the
    // keys the prefix RESOLVES to, which is where it was missing.
    if (typeof input.prefix !== 'string' || input.prefix.length < 2 || isReservedServerKey(input.prefix)) {
      throw new DecideError('INVALID_BODY', 400, 'prefix must name a key prefix of your own records.');
    }
    const meta = await storage.listMemoryMeta(caller.gaii, { prefix: input.prefix });
    // The keys the memory route would list for this caller: a private record of the owner is not
    // named to an agent that does not read as the owner.
    const listed = readsEverything(caller) ? meta : ownerScopeView(meta, caller.principal, false);
    items = listed.filter(m => !isReservedServerKey(m.key)).map(m => ({ subject: m.key }));
    source = 'prefix';
  }
  if (items.length === 0) {
    // Said to every caller that does not read as the owner, whether or not anything was left out.
    throw new DecideError('INVALID_BODY', 400,
      `There is nothing to decide: no items.${readsEverything(caller) ? '' : ` ${READ_AS_OWNER_NOTE}`}`);
  }
  if (new Set(items.map(i => i.subject)).size !== items.length) {
    throw new DecideError('INVALID_BODY', 400, 'Two items share a subject. Each item needs its own.');
  }
  if (items.length > MAX_ITEMS) {
    throw new DecideError('TOO_MANY_ITEMS', 400, `A run takes at most ${MAX_ITEMS} items; this one has ${items.length}. Split it.`);
  }

  const now = new Date().toISOString();
  const run: DecideRun = {
    id: randomUUID(), state: 'running', rule: input.rule ?? null, provider: input.provider ?? null, questions: input.questions ?? {}, items, source,
    fields: input.fields ?? null, gates: input.gates ?? null, thresholds: input.thresholds ?? null,
    names: input.names ?? [], results: {},
    counts: { total: items.length, done: 0, failed: 0, pending: items.length },
    cost_usd: 0, principal: caller.principal, app_id: canonicalAiAppId(caller.appId, caller.gaii) ?? null, created_at: now, updated_at: now,
  };
  await save(storage, caller.gaii, run);
  await pruneRuns(storage, caller.gaii).catch(err =>
    logger.warn('[decide] run prune failed', { owner: caller.gaii, error: String(err) }));
  void work(storage, config, caller, run);
  return run;
}

/**
 * One run as stored. A `running` run this process is not working on reads as `interrupted`. With a
 * viewer, a run it may not see reads as absent. The REST routes and the MCP tool always pass one.
 */
export async function getDecideRun(storage: Storage, owner: string, id: string, viewer?: RunViewer): Promise<DecideRun | null> {
  const rec = await storage.getMemory(owner, decideRunKey(id));
  const run = rec?.value as DecideRun | undefined;
  if (!run || typeof run !== 'object') return null;
  if (!runVisible(run, viewer)) return null;
  if (run.state === 'running' && !active.has(id)) run.state = 'interrupted';
  return run;
}

export type RunSummary = Omit<DecideRun, 'items' | 'results' | 'questions'>;

/** A run without its per-item results and its questions: what a start, a stop or a list answers. */
export function runSummary(run: DecideRun): RunSummary {
  const copy: Partial<DecideRun> = { ...run };
  delete copy.items;
  delete copy.results;
  delete copy.questions;
  return copy as RunSummary;
}

/** The runs this viewer may see, newest first, and how many under the owner it may not. */
export async function listDecideRuns(storage: Storage, owner: string, viewer?: RunViewer): Promise<{ runs: RunSummary[]; omitted: number }> {
  const recs = await storage.listMemory(owner, { prefix: RUN_PREFIX });
  const all = recs
    .map(r => r.value as DecideRun)
    .filter(r => r && typeof r === 'object' && typeof r.id === 'string');
  const shown = all.filter(r => runVisible(r, viewer));
  return {
    runs: shown
      .map(r => ({ ...runSummary(r), state: r.state === 'running' && !active.has(r.id) ? 'interrupted' as const : r.state }))
      .sort((a, b) => b.created_at.localeCompare(a.created_at)),
    omitted: all.length - shown.length,
  };
}

/**
 * Carry on from the first item without a result. The caller's current rights apply, not the old ones:
 * a run it may not see is absent to it, and the items are read under its rights.
 */
export async function resumeDecideRun(
  storage: Storage, config: AimeatConfig, caller: DecideCaller, id: string,
): Promise<DecideRun | null> {
  const run = await getDecideRun(storage, caller.gaii, id, runViewerOf(caller));
  if (!run) return null;
  if (active.has(id)) return run;
  if (run.state === 'done') return run;
  // A resume starts the work again: counted once, as the start was, before anything is written.
  await requireAiCallTurnOnNode(config, caller.gaii, caller.limit);
  // Failed items get another chance too: the reason they failed (money, a key) may be fixed now.
  for (const [k, r] of Object.entries(run.results)) if (r.error) delete run.results[k];
  run.state = 'running';
  await save(storage, caller.gaii, run);
  void work(storage, config, caller, run);
  return run;
}

/**
 * Stop a run after the requests already open finish. What was decided stays decided and recorded.
 * The run is read under the owner FIRST: `active` is keyed by run id alone, so the flag is set only
 * on a run this owner has, and with a viewer only on a run that viewer may see.
 */
export async function stopDecideRun(storage: Storage, owner: string, id: string, viewer?: RunViewer): Promise<DecideRun | null> {
  const run = await getDecideRun(storage, owner, id, viewer);
  if (!run) return null;
  const flag = active.get(id);
  if (flag) flag.stop = true;
  return run;
}
