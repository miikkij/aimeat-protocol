/**
 * @file src/services/schedule/ai-read.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Which same-owner records a scheduled `ai` job may hand its model: the records the
 *   schedule's maker may read, asked at create, at edit and at every fire. And the once-only step that
 *   keeps the `ai` schedules stored before this rule reading as they did, until they are changed.
 *
 *   WHY. A scheduled ai job reads each input key from a namespace of the owner scope (the owner GHII
 *   by default, or a namespace `input_namespaces` names: the owner, an agent or an ecosystem app of the
 *   same owner) with no visibility check, and puts the value in the prompt. An agent holding ai:use but
 *   not memory:read-as-owner, whose own memory read of its owner's or a sibling's private record is
 *   refused, set up a schedule over that record and read it back in the answer (secaudit 2026-10, r49,
 *   the scheduled variant). The AI job start closed the same read with the viewer of
 *   services/ai/read-viewer.ts; a fired schedule now reads with the same viewer, built from its maker
 *   as services/schedule/actor.ts finds it at the fire.
 *
 *   WHO READS EVERYTHING. The owner in person, an app grant of the owner, and a maker holding
 *   memory:read-as-owner (aiReadViewerOf). Everyone else reads its own records and the owner's and
 *   siblings' records at visibility owner, members or public, as GET /v1/memory?owner_scope=true does.
 *
 *   WHAT EXISTS AT THE UPDATE KEEPS WORKING (purpose rule 6). Every `ai` schedule an agent or an
 *   ecosystem app made before this node first started with the rule is listed once, with a fingerprint
 *   of its input. While the stored input still has that fingerprint, the schedule fires without the
 *   viewer, as before. An edit that changes the input (new keys, namespaces or prompt) is a new
 *   instruction, and from then on the maker's reach applies. A pause, a rename or a new cron changes
 *   nothing the schedule reads, and the schedule stays kept.
 *
 *   WHERE. One record under `system@<nodeId>`, AI_SCHEDULE_READ_KEEP_KEY: { at, kept: [{ id, input }] }.
 *   It is never swept; a deleted schedule only leaves an entry that matches nothing.
 *
 *   THE PERMISSION BESIDE ai:use (2026-12-22). An app's or an agent's answer replaces a record no AI wrote
 *   only with the permission a memory write asks (services/ai/use-reach.ts). The schedules made before
 *   that rule are listed the same way, by a step and under a key of their own (AI_SCHEDULE_WORDS_KEEP_KEY).
 *   AN APP'S INPUT RECORDS (2026-12-24). An app's schedule names a record as input with memory:read, beside
 *   ai:use. The schedules apps made before that are listed by a third step (AI_SCHEDULE_RECORD_KEEP_KEY).
 *   Each step has a key of its own, because the steps before it have run on nodes already.
 * @structure AI_SCHEDULE_READ_KEEP_KEY · AI_SCHEDULE_WORDS_KEEP_KEY · aiScheduleInputFingerprint(input) ·
 *   keepAiScheduleReadsOnce(storage, config) · keepAiScheduleWordsOnce(storage, config, opts?) ·
 *   isKeptAiScheduleRead(storage, nodeId, job) · isKeptAiScheduleWords(storage, nodeId, job) ·
 *   aiScheduleFireViewer(storage, config, job, actor) · aiScheduleAnswerRefusal(storage, config, job, actor, ownerGhii, key, existing) ·
 *   aiScheduleInputRefusal(storage, caller, ownerGhii, input, config)
 * @usage
 *   await keepAiScheduleReadsOnce(storage, config);                         // server-bootstrap/once-only-keep-steps.ts
 *   const viewer = await aiScheduleFireViewer(storage, config, job, actor);  // services/schedule/ai-job.ts
 *   const bad = await aiScheduleInputRefusal(storage, caller, owner, input, config); // services/schedule/write.ts
 * @version-history
 *   v1.2.0 -- 2026-12-24 -- An app's schedule needs memory:read for its input keys, at the save and at each fire;
 *     the schedules made before are kept (keepAppAiScheduleRecordsOnce; security review portion 33, F-a2e515a103).
 *   v1.1.0 -- 2026-12-22 -- A schedule's answer replaces a record no AI wrote only with the maker's own write
 *     permission; the schedules made before are kept (security review portion 33, F-2ab1206f01).
 *   2026-10-27 -- secaudit2026oct26: only a schedule made before the rule's first try on this node is
 *     kept, also when the step runs at a later start (keptBefore, madeBefore).
 *   v1.0.0 -- 2026-10-22 -- Initial (secaudit 2026-10 wave 3, r49 the scheduled variant).
 */
import { createHash } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { MemoryRecord, Storage, ScheduledJobRecord } from '../../storage/interface.js';
import { localAccountName, parseGaiiLoose } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { aiReadViewerOf, hiddenRecordError, recordWordError, withoutRecordWord, type AiReadViewer } from '../ai/read-viewer.js';
import { aiRecordReplaceRefusal } from '../ai/use-reach.js';
import { callerFromAuth } from '../caller-context.js';
import { claimOnceOnlyStep, keptBefore, madeBefore } from '../once-only-step.js';
import { visibleToSameOwnerReader } from '../owner-scope/scope-read.js';
import { agentPageUrl } from '../permission-ask.js';
import { makerOf, type ScheduleActor } from './actor.js';

/** The record under `system@<nodeId>` that lists the kept schedules and says the step has run. */
export const AI_SCHEDULE_READ_KEEP_KEY = 'migrations.schedule-ai-read-as-owner-keep';
/** The same for the schedules made before a fire asked the permissions of services/ai/use-reach.ts. */
export const AI_SCHEDULE_WORDS_KEEP_KEY = 'migrations.schedule-ai-data-words-keep';
/** The same for the schedules apps made before a fire asked memory:read for the records they name. */
export const AI_SCHEDULE_RECORD_KEEP_KEY = 'migrations.schedule-ai-record-word-keep';

/** JSON with its object keys sorted and undefined members left out, so equal inputs give equal text on both backends. */
function canonical(v: unknown): string {
  if (Array.isArray(v)) return `[${v.map(canonical).join(',')}]`;
  if (v && typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return `{${Object.keys(o).filter(k => o[k] !== undefined).sort().map(k => `${JSON.stringify(k)}:${canonical(o[k])}`).join(',')}}`;
  }
  return JSON.stringify(v ?? null);
}

/** A fingerprint of a schedule's input: a changed key, namespace or prompt gives another one. */
export function aiScheduleInputFingerprint(input: unknown): string {
  return createHash('sha256').update(canonical(input)).digest('hex');
}

/**
 * Record, once per node, every `ai` schedule an agent or an ecosystem app made, with the fingerprint
 * of its input. Throws when a read or a write fails, and then leaves no record, so the next start
 * tries again.
 */
export async function keepAiScheduleReadsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>,
): Promise<{ ran: boolean; ids: string[] }> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, AI_SCHEDULE_READ_KEEP_KEY);
  if (!claim) return { ran: false, ids: [] };
  try {
    const kept: Array<{ id: string; input: string }> = [];
    // Only what was made before the rule first took effect here (secaudit2026oct26).
    const cutoff = keptBefore(claim);
    for (const job of await storage.listScheduledJobs({ type: 'ai' })) {
      if (!madeBefore(job.createdAt, cutoff)) continue;
      const maker = makerOf(job);
      if (maker === 'unknown-app' || (maker.kind !== 'agent' && maker.kind !== 'ecosystem')) continue;
      kept.push({ id: job.id, input: aiScheduleInputFingerprint(job.input) });
    }
    await claim.finish({ at: new Date().toISOString(), kept });
    if (kept.length) logger.info(`AI schedules: ${kept.length} made by an agent keep reading as before until they are changed`, { ids: kept.map(k => k.id) });
    return { ran: true, ids: kept.map(k => k.id) };
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/**
 * Record, once per node, every `ai` and `function` schedule that anyone but the owner in person made
 * before a fire asked the memory write permission for a record no AI wrote, with the fingerprint of its
 * input. Throws when a read or a write fails, and then leaves no record, so the next start tries again.
 */
export async function keepAiScheduleWordsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, opts: { existedBefore?: string } = {},
): Promise<{ ran: boolean; ids: string[] }> {
  return keepSchedulesOnce(storage, config, AI_SCHEDULE_WORDS_KEEP_KEY, kind => kind !== 'owner',
    'made by an app or an agent keep storing their answers as before until they are changed', opts);
}

/**
 * Record, once per node, every `ai` and `function` schedule an app made before a fire asked memory:read for
 * the records its input names, with the fingerprint of its input. Fails as the step above does.
 */
export async function keepAppAiScheduleRecordsOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, opts: { existedBefore?: string } = {},
): Promise<{ ran: boolean; ids: string[] }> {
  return keepSchedulesOnce(storage, config, AI_SCHEDULE_RECORD_KEEP_KEY, kind => kind === 'app',
    'made by an app keep reading their records as before until they are changed', opts);
}

/** One once-only list of schedules under `key`: the `ai` and `function` ones whose maker's kind `wanted` admits. */
async function keepSchedulesOnce(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId'>, key: string,
  wanted: (kind: string) => boolean, said: string, opts: { existedBefore?: string },
): Promise<{ ran: boolean; ids: string[] }> {
  const claim = await claimOnceOnlyStep(storage, `system@${config.nodeId}`, key);
  if (!claim) return { ran: false, ids: [] };
  try {
    const kept: Array<{ id: string; input: string }> = [];
    const cutoff = keptBefore(claim, opts.existedBefore);
    for (const type of ['ai', 'function']) {
      for (const job of await storage.listScheduledJobs({ type })) {
        if (!madeBefore(job.createdAt, cutoff)) continue;
        const maker = makerOf(job);
        if (maker === 'unknown-app' || !wanted(maker.kind)) continue;
        kept.push({ id: job.id, input: aiScheduleInputFingerprint(job.input) });
      }
    }
    await claim.finish({ at: new Date().toISOString(), kept });
    if (kept.length) logger.info(`AI schedules: ${kept.length} ${said}`, { ids: kept.map(k => k.id) });
    return { ran: true, ids: kept.map(k => k.id) };
  } catch (err) {
    await claim.release();
    throw err;
  }
}

/** True when keepAiScheduleReadsOnce kept `job` and its input has not changed since. */
export async function isKeptAiScheduleRead(
  storage: Storage, nodeId: string, job: Pick<ScheduledJobRecord, 'id' | 'input'>,
): Promise<boolean> {
  return isListed(await storage.getMemory(`system@${nodeId}`, AI_SCHEDULE_READ_KEEP_KEY), job);
}

/** True when keepAiScheduleWordsOnce kept `job` and its input has not changed since. */
export async function isKeptAiScheduleWords(
  storage: Storage, nodeId: string, job: Pick<ScheduledJobRecord, 'id' | 'input'>,
): Promise<boolean> {
  return isListed(await storage.getMemory(`system@${nodeId}`, AI_SCHEDULE_WORDS_KEEP_KEY), job);
}

/** Whether a once-only step's record lists `job` with the input it has now. */
function isListed(record: { value?: unknown } | null | undefined, job: Pick<ScheduledJobRecord, 'id' | 'input'>): boolean {
  const kept = (record?.value as { kept?: unknown } | undefined)?.kept;
  if (!Array.isArray(kept)) return false;
  const entry = kept.find((k): k is { id: string; input: string } => !!k && typeof k === 'object' && (k as { id?: unknown }).id === job.id);
  return !!entry && entry.input === aiScheduleInputFingerprint(job.input);
}

/**
 * The viewer a fired `ai` schedule reads its inputs as: its maker as found at this fire. Undefined
 * (reads as before) for a schedule the once-only step kept whose input is unchanged. A refusal names
 * memory:read-as-owner and, for an agent, its page where the owner ticks it.
 */
export async function aiScheduleFireViewer(
  storage: Storage,
  config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>,
  job: Pick<ScheduledJobRecord, 'id' | 'input' | 'ownerScope'>,
  actor: Extract<ScheduleActor, { ok: true }>,
): Promise<AiReadViewer | undefined> {
  if (await isKeptAiScheduleRead(storage, config.nodeId, job)) return undefined;
  const { kind } = callerFromAuth({ sub: actor.principal, owner: '', roles: actor.roles, scopes: actor.scopes }, config.nodeId, storage);
  const agentName = kind === 'agent' ? (parseGaiiLoose(actor.principal).agent || actor.principal) : '';
  const note = `This schedule reads what ${actor.principal}, which made it, may read.`
    + (agentName ? ` The agent's page: ${agentPageUrl(config.baseUrl, agentName)}` : '');
  const viewer = aiReadViewerOf({
    principal: actor.principal, owner: localAccountName(job.ownerScope ?? actor.principal),
    roles: actor.roles, scopes: actor.scopes, ...(actor.appRef ? { app: actor.appRef } : {}),
  }, note);
  // An app names a record with memory:read; a schedule made before that was asked reads as before.
  if (!viewer?.lacks?.record) return viewer;
  return isListed(await storage.getMemory(`system@${config.nodeId}`, AI_SCHEDULE_RECORD_KEEP_KEY), job) ? withoutRecordWord(viewer) : viewer;
}

/**
 * Why a fire may not put its answer at `key` in the owner's space, or null: the record there is one no
 * AI job or schedule wrote, and the maker lacks the permission a memory write asks (memory:write of an
 * app, memory:write-as-owner of an agent; services/ai/use-reach.ts). Asked before the model call and
 * again before the write, because the record may appear in between. `existing` is the record there now,
 * read by the caller, which writes on its version. A schedule kept by keepAiScheduleWordsOnce writes as
 * before.
 */
export async function aiScheduleAnswerRefusal(
  storage: Storage, config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>,
  job: Pick<ScheduledJobRecord, 'id' | 'input'>, actor: Extract<ScheduleActor, { ok: true }>, ownerGhii: string, key: string,
  existing: MemoryRecord | null,
): Promise<string | null> {
  if (actor.isOwner) return null;
  const refusal = await aiRecordReplaceRefusal({ storage, config }, { ...actor, app: actor.appRef }, ownerGhii, key, existing);
  if (!refusal || await isKeptAiScheduleWords(storage, config.nodeId, job)) return null;
  return refusal.message;
}

/** Who is saving an `ai` schedule, in the terms services/schedule/write.ts ScheduleWriteCaller carries. */
export interface AiScheduleSaver {
  identity: string;
  owner: string;
  isOwnerSession: boolean;
  scopes: string[];
  roles?: string[];
  isApp?: boolean;
  appGrant?: string;
}

/** The input keys and namespaces a stored `ai` schedule reads, in both spellings an edit may use. */
function namedInputs(input: Record<string, unknown>, ownerGhii: string): Array<{ key: string; namespace: string }> {
  const out: Array<{ key: string; namespace: string }> = [];
  for (const [keys, spaces] of [[input.inputKeys, input.inputNamespaces], [input.input_keys, input.input_namespaces]] as const) {
    if (!Array.isArray(keys)) continue;
    const ns = Array.isArray(spaces) ? spaces : [];
    keys.forEach((key, i) => {
      if (typeof key !== 'string' || !key) return;
      out.push({ key, namespace: typeof ns[i] === 'string' && ns[i] ? ns[i] as string : ownerGhii });
    });
  }
  return out;
}

/**
 * The refusal when an `ai` schedule's input names a same-owner record that exists now and that the
 * saver may not read, or an output key whose record the saver may not replace, or null. Asked at create
 * and at edit, where somebody reads the answer; the fire asks the maker again (aiScheduleFireViewer,
 * aiScheduleAnswerRefusal), which also covers a record written or made private later.
 */
export async function aiScheduleInputRefusal(
  storage: Storage, saver: AiScheduleSaver, ownerGhii: string, input: Record<string, unknown>,
  config: Pick<AimeatConfig, 'nodeId' | 'baseUrl'>,
): Promise<{ status: 403; code: 'SCOPE_DENIED'; message: string } | null> {
  if (saver.isOwnerSession) return null;
  const isApp = !!saver.isApp || !!saver.appGrant;
  const app = saver.appGrant ? (await storage.getAppGrant(saver.appGrant))?.app : undefined;
  const who = {
    principal: saver.identity, owner: saver.owner, scopes: saver.scopes,
    roles: isApp ? ['app'] : saver.roles ?? [], ...(app ? { app } : {}),
  };
  const outputKey = input.outputKey ?? input.output_key;
  if (typeof outputKey === 'string' && outputKey) {
    const refusal = await aiRecordReplaceRefusal({ storage, config }, who, ownerGhii, outputKey, await storage.getMemory(ownerGhii, outputKey));
    if (refusal) return { status: refusal.status, code: refusal.code, message: refusal.message };
  }
  const viewer = aiReadViewerOf(who, `A schedule reads what ${saver.identity}, which saves it, may read.`);
  if (viewer?.lacks?.record) {
    for (const { key, namespace } of namedInputs(input, ownerGhii)) {
      const missing = await recordWordError({ storage, config }, viewer, key, await storage.getMemory(namespace, key));
      if (missing) return { status: 403, code: 'SCOPE_DENIED', message: missing.message };
    }
  }
  if (!viewer || viewer.readsAll) return null;
  for (const { key, namespace } of namedInputs(input, ownerGhii)) {
    const rec = await storage.getMemory(namespace, key);
    if (rec && !visibleToSameOwnerReader(rec, viewer.principal)) {
      return { status: 403, code: 'SCOPE_DENIED', message: hiddenRecordError(key, viewer).message };
    }
  }
  return null;
}
