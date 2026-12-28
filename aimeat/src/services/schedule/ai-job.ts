/**
 * @file src/services/schedule/ai-job.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The scheduled `ai` job: read the named memory records, compose the prompt, ask the
 *   model as whoever made the schedule, and store the answer in the owner's namespace.
 *
 *   WHY IT IS ITS OWN FILE AND A REGISTERED KIND. The answer is written through the shared memory
 *   write service (services/memory/write.ts), so the organism audience check, the publish gate, the
 *   label audience cap and the organism namespace rule run on every fire. That service reaches the
 *   Scheduler through the workflow engine and the ecosystem automation, so a module the Scheduler
 *   imports cannot import it back without a cycle. The `refinery` kind solved the same problem the
 *   same way: boot registers the executor (server-bootstrap/service-init.ts
 *   `scheduler.registerKindExecutor`), and the Scheduler never names this file.
 * @structure answerWriteRefusal() · writeScheduleAnswer(deps, by, answer) · runAiJob(storage, config, job, run)
 * @usage scheduler.registerKindExecutor('ai', (job, run) => runAiJob(storage, config, job, run));
 * @version-history
 *   v1.7.0 -- 2026-12-28 -- The inputs are read for the models the fire may use, and the call is held to them; an
 *     input a rule keeps out of the run stops the fire with the reason (security review portion 89).
 *   v1.6.0 -- 2026-12-26 -- The prompt also carries the lists of the node the schedule names
 *     (`input_sources`, node-sources.ts), and `deliver: "owner"` sends the answer to the owner.
 *   v1.5.0 -- 2026-12-24 -- An input held for its content risk marks is named as left out (ai-inputs/inputs.ts).
 *   v1.4.9 -- 2026-12-23 -- A row an earlier edit stored with the names of the create call reads as its
 *     editor wrote it (stored-names.ts; security review portion 40, C1).
 *   v1.4.8 -- 2026-12-23 -- The call's record id is marked as the node's (declaredProvenanceIdFromNode; security review portion 38).
 *   v1.4.7 -- 2026-12-22 -- The answer replaces a record no AI wrote only when the maker may write it itself,
 *     asked before the model call and before the write (ai-read.ts aiScheduleAnswerRefusal), and the write
 *     is on the version that was asked about (writeScheduleAnswer; security review portion 33, F-2ab1206f01).
 *   v1.4.6 -- 2026-12-22 -- "Run now" that waited sends nothing when its schedule was deleted meanwhile
 *     (schedule/fire-work.ts; security review portion 31, round 12).
 *   v1.4.5 -- 2026-12-22 -- "Run now" that finds no room beside the other calls of its kind after a short wait
 *     is skipped with its reason, not failed (schedule/fire-work.ts RUN_HELD; security review portion 31, round 7).
 *   v1.4.4 -- 2026-12-22 -- A fire that waited is sent only while its schedule still runs, and a run a person
 *     asked for does not wait (schedule/fire-work.ts; security review portion 31, round 5).
 *   v1.4.3 -- 2026-12-22 -- An answer whose account was erased meanwhile is not written (ai/account-watch.ts; security review portion 31).
 *     A run waits for the owner's calls in flight when only they hold the daily budget (ai/budget-hold.ts).
 *   v1.4.2 -- 2026-12-12 -- answerWriteRefusal is exported for the `function` schedule kind (AI functions phase 2).
 *   v1.4.1 -- 2026-11-05 -- An answer at 'group' with no group on its record fails the run before the
 *     model is called: the memory write refuses it (storage/memory-sharing.ts).
 *   v1.4.0 -- 2026-10-31 -- What the memory write refuses whatever the answer is (an organism audience the
 *     maker is not a member of, an organism.* output key the maker may not write) is asked before the
 *     reads and the model call, and the run fails with the reason, so a schedule stored before the
 *     create and edit doors checked it no longer pays for an answer that is then refused (secaudit
 *     2026-10-31 inv-28). Valid schedules run as before.
 *   v1.3.0 -- 2026-10-27 -- A fire waits while a sibling agent's new instruction waits for the owner, and
 *     runs the earlier instruction when the owner did not allow it (services/schedule-instruction-hold.ts;
 *     secaudit2026oct26, sibling-edit-fires-under-maker-reach).
 *   v1.2.0 -- 2026-10-25 -- A schedule an agent made reads its inputs with that agent's reader, so the
 *     agent's clearance applies at the fire and a refusal names it; the owner's, an app's and an
 *     ecosystem app's schedules read as an unattended run as before (secaudit2026oct22, lead 494).
 *   v1.1.0 -- 2026-10-22 -- The inputs are read for the schedule's maker (services/schedule-ai-read.ts
 *     aiScheduleFireViewer): a private record of the owner or of a sibling agent is refused, naming
 *     memory:read-as-owner, to a maker that does not read as the owner, and the maker is asked before
 *     the reads rather than after them. A schedule the once-only step kept reads as before until its
 *     input changes (secaudit 2026-10 wave 3, r49 the scheduled variant).
 *   v1.0.0 — 2026-10-20 — Moved out of services/scheduler-remote-jobs.ts unchanged, except for the
 *     write: the answer goes through writeMemoryRecord as the schedule's maker instead of a raw
 *     storage.setMemory at whatever string the schedule carried as its visibility (secaudit 2026-10,
 *     runAiJob:raw-setMemory-unvalidated-outputVisibility). Its own history before the move is in
 *     services/scheduler-remote-jobs.ts.
 */
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage, ScheduledJobRecord } from '../../storage/interface.js';
import type { JobRunResult } from '../scheduler.js';
import type { KindRun } from './types.js';
import { fireWork, FIRE_ENDED, RUN_HELD } from './fire-work.js';
import { recordMemoryTouch } from '../value/write-tally-buffer.js';
import { watchAccount } from '../ai/account-watch.js';
import { BudgetHeldError, inBudgetTurn, WorkEndedError } from '../ai/budget-hold.js';
import { completeForOwner } from '../ai/completion.js';
import { modelsOfAiCall } from '../ai/call-models.js';
import { isSameOwner, localAccountName } from '../../utils/gaii.js';
import { readerForCaller } from '../classification/reader.js';
import { withAiContentRank } from '../classification/ai-use-rank.js';
import { aiJobKeyRefusal } from '../ai/job-keys.js';
import { readAiRecords, HELD_LEFT_OUT } from '../ai-inputs/inputs.js';
import { unattendedReader } from '../ai-jobs/starter.js';
import { scheduleActor, type ScheduleActor } from './actor.js';
import { writeMemoryRecord, type MemoryWriteCaller, type MemoryWriteInput } from '../memory/write.js';
import { scopeIsCovered, READ_AS_OWNER_SCOPE } from '../../utils/scope-coverage.js';
import { AiInputHiddenError } from '../ai/read-viewer.js';
import { aiScheduleAnswerRefusal, aiScheduleFireViewer } from './ai-read.js';
import { instructionHoldAtFire } from './instruction-hold.js';
import { readNodeSource } from './node-sources.js';
import { DELIVER_SCOPE, nodeSourcesOf, sourceRefusal } from './source-ids.js';
import { inStoredSpelling } from './stored-names.js';
import { noteAgentRefusal } from '../agent-record/refusals.js';
import { deliverScheduleAnswer } from '../task/result-delivery.js';
import { agentSessionCaller, callerFromAuth } from '../caller-context.js';
import { organismVisibilityRefusal } from '../place/visibility.js';
import { memoryGroupRefusal } from '../../storage/memory-sharing.js';
import { checkOrganismNamespaceAccess } from '../place/namespace-access.js';

/** A workspace's manifest record, whose write rule compares the value it stores (services/place/fenced-space.ts). */
const MANIFEST_KEY = /^organism\.[^.]+\.w\.[^.]+\.meta\.manifest$/;

/**
 * The refusal the memory write (services/memory/write.ts) gives this answer's writer, key and
 * visibility whatever the answer is, or null. The same two calls, with the same arguments, as its
 * steps 1b' (an organism audience) and 1c (the organism namespace rule); the write asks both again.
 * The publish gate is not asked here: it refuses only an anonymous or visiting writer
 * (publish-gate.ts), and a schedule's maker is neither. A manifest record is left to the write,
 * because its rule reads the value. The `function` schedule kind asks it too (schedule/function-job.ts).
 */
export async function answerWriteRefusal(
  storage: Storage, config: AimeatConfig,
  writer: { principal: string; targetGaii: string; roles: string[]; scopes: string[] }, key: string, visibility: unknown,
): Promise<string | null> {
  const audience = await organismVisibilityRefusal(storage, visibility, { identity: writer.principal });
  if (audience) return audience.message;
  // A schedule names no group, so its answer at 'group' lands on a record that has one (storage/memory-sharing.ts).
  const noGroup = visibility === 'group' ? memoryGroupRefusal('group', undefined, await storage.getMemoryMeta(writer.targetGaii, key)) : null;
  if (noGroup) return noGroup.message;
  if (key.startsWith('organism.') && !MANIFEST_KEY.test(key)) {
    const refusal = await checkOrganismNamespaceAccess({ storage, config }, {
      principal: writer.principal, owner: localAccountName(writer.principal), roles: writer.roles, scopes: writer.scopes,
    }, key, 'write');
    if (refusal) return refusal.message;
  }
  return null;
}

/** How many times an answer is written again when another write to the same key lands in between. */
const ANSWER_ATTEMPTS = 5;

/**
 * Store a fired schedule's answer at its key, on the version of the record the permission was asked
 * about: a record somebody wrote after that is read and asked about again, never replaced unasked.
 * An answer that may replace the record is written again on the new version, as an unconditional write
 * would have replaced it.
 */
export async function writeScheduleAnswer(
  deps: { storage: Storage; config: AimeatConfig },
  by: { job: ScheduledJobRecord; actor: Extract<ScheduleActor, { ok: true }>; writer: MemoryWriteCaller },
  answer: Omit<MemoryWriteInput, 'expectedVersion'>,
): Promise<{ ok: true } | { ok: false; message: string }> {
  const { storage, config } = deps;
  const owner = by.writer.targetGaii;
  for (let attempt = 0; attempt < ANSWER_ATTEMPTS; attempt++) {
    const existing = await storage.getMemory(owner, answer.key);
    const taken = await aiScheduleAnswerRefusal(storage, config, by.job, by.actor, owner, answer.key, existing);
    if (taken) return { ok: false, message: taken };
    const written = await writeMemoryRecord(deps, by.writer, { ...answer, expectedVersion: existing?.version ?? 0 });
    if (written.ok) return { ok: true };
    if (written.code !== 'VERSION_CONFLICT') return { ok: false, message: written.message };
  }
  return { ok: false, message: `The record at "${answer.key}" changed under every one of ${ANSWER_ATTEMPTS} attempts to write the answer.` };
}

/**
 * `ai` kind: gather predefined input memory keys, compose the prompt, run a
 * server-side completion on the owner's OpenRouter key, and store the result
 * to the owner's output key. Zero agent involvement; runs even when offline.
 */
export function runAiJob(storage: Storage, config: AimeatConfig, stored: ScheduledJobRecord, run?: KindRun): Promise<JobRunResult> {
  // The fire has a holder of its own for the classification rank of what it gives the model, which
  // the usage event records (classification/ai-use-rank.ts).
  return withAiContentRank(() => runAiJobNow(storage, config, stored, run));
}

async function runAiJobNow(storage: Storage, config: AimeatConfig, stored: ScheduledJobRecord, run: KindRun | undefined): Promise<JobRunResult> {
  // A sibling agent's new instruction that waits for the owner skips this fire; one the owner did not
  // allow is replaced by the instruction the schedule had (services/schedule/instruction-hold.ts).
  const held = await instructionHoldAtFire({ storage, config }, stored);
  if ('wait' in held) return { reads: [], writes: [], skipped: true, skipCode: 'stopped', skipReason: held.wait };
  const job = held.job;
  const owner = job.ownerScope;
  if (!owner) throw new Error(`AI job "${job.id}" missing ownerScope`);
  // An edit before 2026-12-23 could store the names of the create call; they read as their editor meant.
  const cfg = inStoredSpelling(job.type, job.input) as {
    inputKeys?: string[]; inputNamespaces?: string[]; prompt?: string;
    systemPrompt?: string; model?: string; outputKey?: string;
    outputVisibility?: MemoryRecord['visibility'];
    inputSources?: unknown; deliver?: unknown;
  };
  if (!cfg.prompt || typeof cfg.prompt !== 'string') {
    throw new Error(`AI job "${job.id}" missing prompt`);
  }
  // Before the first read: every input goes to the provider and the answer lands at the output key,
  // so neither may name a record the node keeps for itself. The doors refuse it at create and edit;
  // this holds a schedule stored before they did to the same rule.
  const kept = aiJobKeyRefusal({ inputKeys: cfg.inputKeys, outputKey: cfg.outputKey });
  if (kept) throw new Error(`AI job "${job.id}": ${kept.message}`);

  const inputKeys = Array.isArray(cfg.inputKeys) ? cfg.inputKeys : [];
  const reads: string[] = [];
  const parts: string[] = [cfg.prompt];
  const named: Array<{ key: string; namespace: string }> = [];
  for (let i = 0; i < inputKeys.length; i++) {
    const key = inputKeys[i];
    const ns: string = cfg.inputNamespaces?.[i] || owner;
    // SECURITY (C-2): the read below is the raw composite-key lookup — it applies no visibility or
    // consent check — and the value is pasted into a prompt whose output the job owner keeps. A
    // namespace belonging to anyone else is therefore a verbatim read of their private memory. The
    // create and patch routes refuse one, and this refuses it again at run time, which is what
    // covers jobs stored before that gate existed.
    if (ns !== owner && !isSameOwner(ns, owner)) {
      throw new Error(`AI job "${job.id}" names an input namespace outside its owner: ${ns}`);
    }
    named.push({ key, namespace: ns });
    reads.push(ns === owner ? key : `${ns}::${key}`);
  }
  // As whoever made the schedule, asked now (services/schedule/actor.ts): an agent's cap and the
  // owner's rules for that agent or app apply, and a maker that is gone or lost ai:use stops it.
  // Until 2026-10-05 it asked as the owner in person (secaudit 2026-10, AI-3). Asked before the
  // reads since 2026-10-22, because the maker is also who the inputs are read for.
  const actor = await scheduleActor(storage, job);
  if (!actor.ok) throw new Error(actor.reason);
  if (!actor.isOwner && !scopeIsCovered(actor.scopes, 'ai:use')) {
    throw new Error('What made this schedule no longer holds ai:use, so it does not run. Approve it again, or delete this schedule.');
  }
  // The writer of the answer, and where it lands. Asked here, before the reads and the model call, for
  // what the memory write below refuses whatever the answer says: a schedule stored before the create
  // and edit doors checked these was refused only after the owner's key had paid for the answer
  // (secaudit 2026-10-31 inv-28).
  const outputKey = cfg.outputKey || `scheduler.${job.id}.output`;
  const writer = {
    principal: actor.principal,
    targetGaii: owner,
    scopes: [...actor.scopes],
    roles: [...actor.roles],
    ...(actor.appRef ? { app: actor.appRef } : {}),
  };
  const unwritable = await answerWriteRefusal(storage, config, writer, outputKey, cfg.outputVisibility || 'private')
    ?? await aiScheduleAnswerRefusal(storage, config, job, actor, owner, outputKey, await storage.getMemory(owner, outputKey));
  if (unwritable) {
    throw new Error(`AI job "${job.id}": ${unwritable} The model was not called. Change where this schedule stores its answer, or delete the schedule.`);
  }

  // The one loader of what a model reads (services/ai-inputs/inputs.ts): the credential mask and the
  // classification check. A schedule fires with nobody present, so it reads as an AI (TARGET-082 V4,
  // decided 2026-09-29): an agent's schedule as that agent, any other as an unattended run (below).
  // And it hands the model only the
  // same-owner records its maker may read (services/schedule/ai-read.ts): a private record of the
  // owner or of a sibling agent is refused to an agent without memory:read-as-owner before any model
  // is called (secaudit 2026-10 wave 3, r49 the scheduled variant). A schedule kept by the once-only
  // step reads as before until its input changes.
  const viewer = await aiScheduleFireViewer(storage, config, job, actor);
  // A schedule an agent made reads its inputs as that agent, so the clearance its owner set on it
  // applies at the fire as it does on the agent's immediate AI job (ai-jobs/starter.ts jobReader),
  // and a refusal names that clearance (classification/reader.ts useForAi). The owner's own
  // schedules, an app's and an ecosystem app's read as an unattended run, as before (secaudit2026oct22,
  // scheduler-ai-job.ts:runAiJob:background-ai-input-read-as-owner-reader; developer decision 2026-10-25).
  // What kind of principal made the schedule is asked of its caller object (caller-context.ts).
  const maker = callerFromAuth({ sub: actor.principal, owner: '', roles: actor.roles, scopes: actor.scopes }, config.nodeId, storage);
  const reader = maker.kind === 'agent'
    ? readerForCaller({ storage, config }, { gaii: actor.principal, owner: localAccountName(owner), roles: [...actor.roles], scopes: [...actor.scopes] })
    : unattendedReader({ storage, config }, owner);
  // What chooses the model of this fire: the read asks the rules of the inputs about it, and the call is held to them.
  const call = {
    model: cfg.model, appId: `schedule:${job.id}`, caller: actor.ai.caller,
    ...(actor.ai.agent ? { agent: actor.ai.agent } : {}),
    ...(actor.ai.verifiedApp ? { verifiedApp: actor.ai.verifiedApp } : {}),
  };
  const models = modelsOfAiCall(storage, config, owner, call);
  let inputs: Awaited<ReturnType<typeof readAiRecords>>;
  try {
    inputs = await readAiRecords({ storage, config }, reader, owner, named, { capability: 'text', models }, viewer);
  } catch (err) {
    // On the agent's card and in the owner's bell, once while the refusal stays open, as a fire
    // refused for a missing word is (services/schedule/fire-refusal.ts).
    if (err instanceof AiInputHiddenError) {
      if (maker.kind === 'agent') {
        noteAgentRefusal(agentSessionCaller(actor.principal, '', actor.scopes, config.nodeId, storage).auth, [READ_AS_OWNER_SCOPE], false, `schedule ${job.id}`);
      }
    }
    throw err;
  }
  for (const { key, value, held } of inputs) {
    const valueText = held ? HELD_LEFT_OUT : value === undefined
      ? '(empty)'
      : (typeof value === 'string' ? value : JSON.stringify(value, null, 2));
    parts.push(`\n--- INPUT: ${key} ---\n${valueText}`);
  }
  // The lists of this node it reads, asked for the maker's permission again (source-ids.ts).
  const lists = nodeSourcesOf(cfg.inputSources);
  if (!lists.ok) throw new Error(`AI job "${job.id}": ${lists.message}`);
  const notReadable = sourceRefusal(lists.ids, actor);
  if (notReadable) throw new Error(`AI job "${job.id}": ${notReadable} Give it the permission, or delete this schedule.`);
  for (const id of lists.ids) {
    parts.push(`\n--- INPUT: ${id} ---\n${await readNodeSource({ storage, config }, id, { actor, owner })}`);
    reads.push(`node:${id}`);
  }
  const composedPrompt = parts.join('\n');

  const account = watchAccount(storage, owner);
  const turn = fireWork(storage, stored, run);
  const ask = () => completeForOwner(storage, config, owner, {
    prompt: composedPrompt,
    systemPrompt: cfg.systemPrompt,
    ...call, models,
    ...(turn.how === 'beside' ? { besideRunning: { refuse: true, ended: turn.ended } } : {}),
  });
  let result: Awaited<ReturnType<typeof ask>>;
  try {
    result = await (turn.how === 'wait' ? inBudgetTurn({ account, ended: turn.ended, signal: turn.signal }, ask) : ask());
  } catch (err) {
    if (err instanceof WorkEndedError) return FIRE_ENDED;
    if (turn.how === 'beside' && err instanceof BudgetHeldError) return RUN_HELD;
    throw err;
  }
  await account.mustBeThere();

  // THROUGH THE SHARED MEMORY WRITE SERVICE, as the schedule's maker. A raw storage.setMemory here
  // skipped every audience rule a memory write has: an agent's schedule stored the answer at
  // `organism:<id>` for an organism the owner is not a member of, with no publish gate, no label
  // audience cap and no organism namespace rule for an `organism.*` output key (secaudit 2026-10).
  // The create and edit paths refuse a bad output_visibility; this holds a schedule stored before
  // they did to the same rule, and a refusal fails the run rather than storing anything.
  //
  // TARGET-058. A scheduled AI job is the purest autonomous path there is: it fires on a clock,
  // writes, and nobody is present. The completion above already minted an observed record (the node
  // watched the model produce these bytes), so it is CARRIED here rather than re-derived — same
  // bytes, same statement.
  //
  // THE RULE, in the words it must keep: only a step where a person reads the substance and can
  // reject it upgrades humanInvolvement. Clicking publish is not that step. A workflow human-input
  // step that reviews substance MAY upgrade it. Nothing else may. There is no such step anywhere on
  // this path, which is why nothing here touches the record's `humanInvolvement: 'none'`.
  // The record there may have been written while the model worked, so it is asked about again.
  const written = await writeScheduleAnswer({ storage, config }, { job, actor, writer }, {
    key: outputKey,
    value: result.content,
    visibility: cfg.outputVisibility || 'private',
    tags: ['scheduler', 'ai-output'],
    ttlHours: null,
    // The word this write answers to is the one the schedule's own gate asks (schedule-gate.ts
    // SCHEDULE_KIND_SCOPE ai), already checked against the maker a few lines above.
    authorisingScope: 'ai:use',
    gatePublic: true,
    ownerScoped: true,
    pipeline: `schedule:${job.id}`,
    ...(result.provenance ? { declaredProvenanceId: result.provenance.id, declaredProvenanceIdFromNode: true } : {}),
  });
  if (!written.ok) throw new Error(`AI job "${job.id}": ${written.message}`);

  // The highest-volume single writer on this node: a per-minute schedule is one tally row and a
  // rising count, where an append log would have been one row per fire. `schedule:{id}` is the same
  // identity string the AI ledger already uses for this job, so the two agree about whose hand it was.
  recordMemoryTouch({ ownerGaii: owner, key: outputKey, writerPrincipal: `schedule:${job.id}`, kind: 'write' });

  if (cfg.deliver === 'owner' && (actor.isOwner || scopeIsCovered(actor.scopes, DELIVER_SCOPE))) {
    await deliverScheduleAnswer(storage, config, job, actor, await storage.getMemory(owner, outputKey));
  }

  return { reads, writes: [outputKey] };
}
