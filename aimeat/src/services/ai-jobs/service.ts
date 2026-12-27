/**
 * @file src/services/ai-jobs/service.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The queue, the handle and the callback — everything an AI job is that a plain model
 *   call is not. ONE implementation, called by the four REST routes, the four MCP tools on all three
 *   surfaces, and `ctx.ai.start` in the sandbox, so the refusals and the bookkeeping happen where
 *   they were written once.
 *
 *   THE MODEL CALL ITSELF IS NOT NEW. `completeForOwner`, `generateForOwner` and
 *   `transcribeForOwner` already pick the key, enforce the daily budget and the per-app quota,
 *   record per-app usage and stamp provenance; run-op.ts calls the one the job's `op` names. Nothing
 *   here duplicates any of that; it is the runner.
 *
 *   REFUSE BEFORE YOU WRITE. Every gate in `startJob` runs before the record exists, in that order,
 *   so a refused start leaves nothing behind. Three defects in this repo have had exactly the other
 *   shape — bytes written before the name was claimed, a paywall standing down before comparing the
 *   coordinate, a response sent before the work it announced — and each was found by reading the
 *   ORDER rather than the presence of the checks.
 * @structure AiJobService · setActiveAiJobService (the running service is nodeContext().aiJobs)
 * @usage
 *   const service = new AiJobService(config, storage);
 *   await service.startJob({ prompt, result_key }, { ownerGhii, createdBy });
 * @version-history
 *   2026-12-24 — dropAccountJobs takes a line, so the next holder of the name keeps their jobs; its part on
 *     the node's index moved to account-end.ts (security review, item 51.4b).
 *   2026-12-24 -- A start marks its job `asks_record_word` too: an app's job asks memory:read for the records it
 *     names (security review portion 33, F-a2e515a103).
 *   2026-12-22 -- A start marks its job `asks_data_words`, so its reads and its answer ask the starter's
 *     own permission beside ai:use, and holds its queue place while it reads its input
 *     (start-places.ts; security review portion 33, F-c06a8d99f2, F-2ab1206f01, F-241bd2ef03).
 *   2026-12-22 -- A function job is started as its starter, through the app of the starter's grant, and a
 *     function's refusal keeps its details (security review portion 33, C1 and C4).
 *   2026-12-22 -- A job that waits for the payer's calls in flight holds no slot: it is queued again and
 *     says so in `waiting`, and each attempt is asked its gate again (security review portion 31, round 5).
 *     The start's own checks moved to start-checks.ts and the account wait to run-gate.ts, unchanged.
 *   2026-12-22 -- A job whose AI call found its account gone when the model answered is dropped, with
 *     nothing written (services/ai/account-watch.ts; security review portion 31).
 *   2026-12-15 -- A start from an extension (ctx.ai.start) counts in the bucket of the extension and the
 *     calling account, not in the installer's own AI call allowance; the installer still pays (u005 lead).
 *   v1.22.0 -- 2026-12-12 -- A job may run an AI function (`function: { id, version?, input }`): the
 *     start checks the function is callable by the job's principal, pins its version and checks the
 *     input, and the job assembles no prompt (AI functions phase 1).
 *   v1.21.0 -- 2026-11-08 -- An erased account's job is let go with nothing written under its identity:
 *     run-gate.ts answers `drop`, and dropAccountJobs, which the owner erasure calls, aborts the
 *     account's live jobs and takes them off the index; each paid or writing step asks first whether
 *     the runner still holds the entry (secaudit2026nov08b round 15, runGate:erased-account-runs-as-active).
 *   v1.20.0 -- 2026-11-08 -- Before a job runs, the runner asks its account and its starter as they are
 *     now (run-gate.ts runGate): a deactivated account's job waits queued and runs after reactivation,
 *     a starter that is gone ends the job before anything is paid, and a narrowed starter's job runs
 *     with the narrower permissions. With several processes, the paid and side-effecting steps and the
 *     fold run only while this process still holds the job (run-gate.ts stillHeld), and a cancel taken
 *     by another process reaches the runner on the bus (secaudit2026nov08 round 14).
 *   v1.19.1 -- 2026-11-04 -- The running service is held by services/node-context.ts; getActiveAiJobService is gone and
 *     setActiveAiJobService writes the context (codebase analysis 2026-11-03, item D-i).
 *   v1.19.0 -- 2026-11-04 -- A job's index entry names the process that runs it; the restart pass moved to reclaim.ts and
 *     leaves a job another live process runs alone, and an adoption pass takes over the jobs of a process that ended
 *     (codebase analysis 2026-11-03, item HA 2.5).
 *   2026-11-04 — The AI call limit is counted in the node's storage (takeAiCallOnNode; codebase analysis 2026-11-03, HA stage 2).
 *   v1.18.0 -- 2026-11-04 -- A stopping node marks its running jobs (markStoppingJobs) and the next start queues a marked
 *     job again once (restart.ts); writeResult moved to write-result.ts unchanged (codebase analysis 2026-11-03, item HA 1.4).
 *   v1.17.2 -- 2026-10-27 -- The per-owner queue brake and the slot pool's lane count the account (ownerGhiiOf), not the
 *     calling principal; visibleToViewer moved to types.ts unchanged (secaudit2026oct26, per-owner-queue-brake-keyed-on-principal).
 *   v1.17.1 -- 2026-10-25 -- An on_done callback names the account's own extension through services/component-address.ts, own
 *     first, and readResult reads a short name on a job as the owner's `<owner>/<name>` (owner namespaces wish, secaudit2026oct22).
 *   v1.17.0 -- 2026-10-25 -- finish() tells the finished-job listeners (finished-listeners.ts).
 *   v1.16.0 -- 2026-10-22 -- The start and a restart hold the job's inputs to its viewer (starter.ts
 *     jobReadViewer) and keep `read_as` (secaudit 2026-10, r49, v75).
 *   v1.15.0 — 2026-10-21 — A gated image job's private picture gets its publish request after the
 *     answer's record is written, as a part of the record's request (picture-request.ts), so one press
 *     decides both; on its own when the record asked nothing, failed or the job was cancelled.
 *   v1.14.0 — 2026-10-21 — Every use that worked before keeps working (the developer's rule for the
 *     round): the answer's write starts no trigger or recipe (`noTriggers`), as before; what the
 *     write would refuse and the start can know (organism key, archived record, a schema lock that
 *     cannot take the op's answer, key ceiling, byte quota) is refused at the start, before any cost
 *     (result-precheck.ts); the on_done refusal tells an app's author what to declare
 *     (starter.ts onDoneScopeRefusal), and published apps that bind on_done keep ext:invoke
 *     (services/app-on-done-keep-migration.ts).
 *   v1.13.0 — 2026-10-20 — The answer is written through the shared memory write
 *     (services/memory-write.ts writeMemoryRecord) as the job's starter (starter.ts jobWriter), with
 *     gatePublic: a raise to public by a caller the node asks the owner about stays private and files
 *     a publish request, the closed-node level and the label audience cap apply, and an `organism.*`
 *     result key is held to the organism namespace rule, which the start also asks before anything
 *     is written. The job records the version and the visibility actually stored. It was a raw
 *     storage write at the caller's chosen visibility (secaudit 2026-10,
 *     writeResult:raw-write-caller-chosen-visibility; the organism case is record v66). `on_done`
 *     from a starter that is not the owner in person needs ext:invoke, refused 403 SCOPE_DENIED at
 *     the start; ctx.ai.start keeps working (secaudit 2026-10, assertCallbackAllowed:on-done-asks-no-ext-invoke).
 *   v1.12.0 — 2026-10-20 — `getJob`, `listJobs` and `cancelJob` take a `viewer` (types.ts AiJobViewer):
 *     a caller that does not read as the owner sees and stops only the jobs it started. The MCP tools
 *     look the OWNER's namespace up, so without it an agent holding ai:use read its owner's and its
 *     siblings' job prompts and cancelled their running jobs, while the REST twin answered 404
 *     (secaudit 2026-10, mcp/ai-jobs.ts:registerAiJobTools:jobs-keyed-by-owner-ghii).
 *   v1.11.0 — 2026-10-19 — A text job's record carries `finish_reason` and `truncated` once the model
 *     answered (wish ai-jobs-run-uncapped-and-report-a-cut-answer).
 *   v1.10.1 — 2026-10-18 — The job record is stored once the answer is written, so result_version
 *     survives a restart during on_done and ctx.ai.result still reads the answer after it.
 *   v1.10.0 — 2026-10-18 — `readResult`, the service side of `ctx.ai.result(job_id)`: an extension
 *     reads the answer of a job it started, which `on_done` also receives in its input. The job keeps
 *     the version of the record it wrote (`result_version`), and writes the answer on the version it
 *     read, so that number names one value.
 *   v1.9.0 — 2026-10-08 — A failed job's error keeps the refusal's status and details (aiprov plan, A11).
 *   v1.8.1 — 2026-10-06 — ctx.ai.start is counted too; only a chain's continuation is exempt
 *     (secaudit 2026-10 follow-up, A5).
 *   v1.8.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     A start answers 429 RATE_LIMITED with a Retry-After past it; ctx.ai.start passes `limit: 'exempt'`.
 *   v1.7.0 — 2026-09-30 — The warning-classified items a job gives its model are kept on the job
 *     (`classification_warnings`): the prompt's records at the start, which the start answer names
 *     too, and a transcription's audio when it runs (TARGET-082 review, item 2).
 *   v1.6.0 — 2026-09-29 — A job records who started it (`started_by`, from ctx.startedBy) and its
 *     prompt is assembled with that starter's reader; a job with none reads as an AI (starter.ts,
 *     TARGET-082 V4).
 *   v1.5.0 — 2026-09-29 — The prompt is assembled with the node's classification reader (TARGET-082).
 *   v1.4.0 — 2026-09-28 — A job may name a `role`, the AI role its call runs as; op.ts refuses one that
 *     is not a string of 1 to 300 characters, before the record exists.
 *   2026-12-23 — The prompts of all unfinished jobs have a memory limit together (queue-room.ts, where
 *     the two queue counts moved; security review portion 33, F-2a39bd2b41).
 *   v1.3.0 — 2026-09-28 — System 2 plan, V5: a job has an `op` (text, image, transcribe) and may name
 *     a `provider`. The start refuses a field that does not apply to the op (op.ts), and for a
 *     transcription it refuses an `audio_key` that is not in the owner's own storage, both before
 *     the record exists. The model call moved to run-op.ts; the result write, the spend and the
 *     provenance are the same for every op. A job's own refusal code (AiJobError) is kept on a
 *     failed job, beside the completion service's.
 *   2026-12-05 — The classification rank of what the prompt was assembled from goes with the prompt
 *     to the model call, so the usage event records it (classification/ai-use-rank.ts; privacy proof).
 *   v1.2.1 — 2026-09-26 — The job owner's account name comes from localAccountName (utils/gaii.ts),
 *     which keeps an identity of another node whole, so it never names the local namesake
 *     (secaudit 2026-09, F-1).
 *   v1.2.0 — 2026-09-26 — A job reads no record the node keeps for itself and writes its answer over
 *     none (services/ai-job-keys.ts, the rule the scheduled AI job asks too): prompt_key, input_keys
 *     and result_key are asked at the start and again when a restart brings a queued job back. A
 *     reserved result_key answers 403 RESERVED_KEY, as the memory doors do
 *     (secaudit 2026-09: 573704db10ed).
 *   v1.1.0 — 2026-09-20 — An agent's job is paid by its owner, in the agent's name (aiPayerOf), as
 *     POST /v1/ai/complete pays. The job and its result stay in the caller's namespace.
 *   v1.0.0 — 2026-08-31 — Initial.
 */
import { randomUUID } from 'node:crypto';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import type { EmailService } from '../email.js';
import { SlotPool, SlotAbortedError } from '../process/slot-pool.js';
import { AiCompletionError } from '../ai/completion.js';
import { ACCOUNT_GONE, watchAccount } from '../ai/account-watch.js';
import { BudgetHeldError, inBudgetTurn, WORK_ENDED } from '../ai/budget-hold.js';
import { localAccountName, ownerGhiiOf } from '../../utils/gaii.js';
import { logger } from '../../utils/logger.js';
import { assembleJobPrompt } from './internal/prompt.js';
import { jobReader, jobReadViewer, starterMayInvokeExtensions, onDoneScopeRefusal } from './starter.js';
import { isJobAnswer, writeJobResult } from './internal/write-result.js';
import { resultWriteRefusal } from './internal/result-precheck.js';
import { StartPlaces } from './internal/start-places.js';
import { assertCountRoom, assertPromptRoom, promptMemory } from './internal/queue-room.js';
import { warningsNote } from '../classification/reader.js';
import { withAiContentRank, aiContentRank } from '../classification/ai-use-rank.js';
import { presentMemory } from '../classification/present-memory.js';
import { fireOnDone } from './internal/on-done.js';
import { aiOpOf } from '../ai-record/op.js';
import { assertCallbackAllowed, assertKeysInReach, assertOpFields, assertResultKey } from './internal/start-checks.js';
import { runJobOp, assertAudioInReach, type JobOpOutcome } from './internal/run-op.js';
import { functionJobPrincipal, startFunctionJob } from '../ai-functions/job.js';
import { FunctionRunError } from '../ai-functions/run.js';
import { fileJobPictureRequest } from './internal/picture-request.js';
import { takeAiCallOnNode, takeExtensionAiCallOnNode } from '../account/limits.js';
import { emitAiJobFinished } from './finished-listeners.js';
import { namespacedName } from '../component-address/address.js';
import { markStopped } from './internal/restart.js';
import { reclaimJobs, ADOPT_MS, type ReclaimDeps } from './internal/reclaim.js';
import { runGate, stillHeld, waitForAccount, waitingForBudget, ACCOUNT_RECHECK_MS } from './internal/run-gate.js';
import { processLeaseReady, thisProcess } from '../process-lease.js';
import { provideNodeService } from '../node/context.js';
import { emitAiJobCancel, onAiJobCancelEvent, isRemoteEvent, type AiJobCancelEvent } from '../event-bus.js';
import {
    readJob, writeJob, deleteJob, foldInTurn, findInLogs, listLiveJobs, listLogged, pruneLogs,
    addToActiveIndex, removeFromActiveIndex,
} from './internal/store.js';
import { dropIndexedJobs, startedAfter } from './internal/account-end.js';
import {
    AiJobError,
    type AiJobRecord, type AiJobState, type AiJobLogEntry, type AiJobClassificationWarnings,
    type StartAiJobInput, type StartAiJobContext, type StartAiJobResult, type AiJobStarter,
    type AiJobResultRead, type AiJobViewer, visibleToViewer,
} from './types.js';



/** What a live job carries in this process, beside the record in storage. */
interface LiveEntry {
    job: AiJobRecord;
    controller: AbortController;
    /** The assembled prompt. In memory only: it may be two megabytes, which is more than a memory
     *  value may hold, and a restart re-assembles it from the record's own fields anyway. */
    prompt: string;
    /** The highest classification rank of the stored content the prompt was assembled from (ai-use-rank.ts). */
    labelRank?: number | null;
    /** Resolves when the job reaches a terminal state, so cancel() can answer with the real one. */
    finished: Promise<void>;
    resolveFinished: () => void;
}

export class AiJobService implements AiJobStarter {
    private readonly config: AimeatConfig;
    private readonly storage: Storage;
    private readonly emailService?: EmailService;
    private readonly pool: SlotPool;
    private readonly live = new Map<string, LiveEntry>();
    private readonly places = new StartPlaces();
    /** The memory of the prompts of starts that are not yet in the live map. */
    private readonly startingPrompts = new StartPlaces();
    /** Set by markStoppingJobs: the process is ending, so no job starts a model call. */
    private stopping = false;
    /** The adoption pass (reclaim.ts), started by reconcileAfterRestart. */
    private adoptTimer?: ReturnType<typeof setInterval>;
    /** Hears a cancel another process of the node took for a job this process runs; added by reconcileAfterRestart. */
    private cancelListener?: (evt: AiJobCancelEvent) => void;
    /** How often a job of a deactivated account asks again (a field, so a unit test can shorten it). */
    private accountRecheckMs = ACCOUNT_RECHECK_MS;

    constructor(config: AimeatConfig, storage: Storage, emailService?: EmailService) {
        this.config = config;
        this.storage = storage;
        this.emailService = emailService;
        // Round-robin by OWNER, not FIFO. One person's burst of fifty must not leave another
        // person's single job behind all of them, and a per-owner concurrency cap is the wrong way
        // to get that — see config/types-ai.ts for why fairness lives in the order and nowhere else.
        this.pool = new SlotPool(config.aiJobSlots);
    }

    // ── start ─────────────────────────────────────────────────────────────────

    async startJob(input: StartAiJobInput, ctx: StartAiJobContext): Promise<StartAiJobResult> {
        const ownerGhii = ctx.ownerGhii;
        const chainDepth = ctx.chainDepth ?? 0;

        assertResultKey(input.result_key);
        assertKeysInReach(input);
        assertOpFields(input);
        const op = aiOpOf(input.op);
        // An AI function in place of a prompt: callable by the starter, through the app its grant names,
        // its version pinned now, its input accepted by that version's schema (services/ai-functions/job.ts).
        const starter = functionJobPrincipal({ owner: ownerGhii, ...(ctx.startedBy ? { started_by: ctx.startedBy } : {}) });
        const fn = input.function ? await startFunctionJob(this.storage, starter, input.function, { app: ctx.startedBy?.app ?? null }).catch(err => {
            if (err instanceof FunctionRunError) throw new AiJobError(err.code, err.statusCode, err.message, undefined, err.details);
            throw err;
        }) : undefined;

        if (chainDepth > this.config.aiJobMaxChain) {
            throw new AiJobError('AI_JOB_CHAIN_TOO_DEEP', 422,
                `This chain has called itself ${chainDepth} times and was stopped; the limit on this node is ${this.config.aiJobMaxChain}.`);
        }

        // Where the answer lands, asked as the shared memory write will ask it when the answer is
        // written (services/memory/write.ts): an `organism.*` key the starter may not write, an
        // archived record, a schema lock that cannot take this op's answer, the key ceiling and the
        // byte quota are refused here, before any money is spent, rather than failing the job after
        // the model call (result-precheck.ts).
        const resultRefusal = await resultWriteRefusal({ storage: this.storage, config: this.config }, {
            ownerGhii, key: input.result_key, op, ...(input.json ? { json: true } : {}),
            ...(ctx.startedBy ? { startedBy: ctx.startedBy } : {}),
        });
        if (resultRefusal) throw new AiJobError(resultRefusal.code, resultRefusal.status, resultRefusal.message, undefined, resultRefusal.details);

        if (input.on_done) {
            // Who may bind a callback at all. The action runs unattended in the owner's name, which
            // costs ext:invoke on every other code path (POST /v1/ext/:ext/:action, a workflow
            // extension step), so ai:use alone does not buy it. The owner in person and ctx.ai.start
            // in an extension (no starter recorded) pass.
            if (!starterMayInvokeExtensions(ctx.startedBy)) {
                throw new AiJobError('SCOPE_DENIED', 403, onDoneScopeRefusal(ctx.startedBy));
            }
            // The FIRST of the two owner checks on a callback. The second is at fire time, in
            // on-done.ts, because `installedBy` is decided at install and a delete-and-reinstall by
            // another owner outlives this one.
            await assertCallbackAllowed(this.storage, ownerGhii, input.on_done.extension, input.on_done.action);
        }

        assertCountRoom(this.config, this.countQueued(ownerGhii), this.countQueued());

        // Last, because these are the only gates that read anything. The prompt assembly throws
        // INVALID_BODY when there is no prompt at all and AI_JOB_PROMPT_TOO_LARGE when the assembly is
        // over the cap. A transcription has no prompt: its read is the audio file's metadata, which
        // answers 404 for a key that is not in the owner's own storage.
        // The place counted above is held until the job is in the live map, where countQueued finds it.
        const account = ownerGhiiOf(ownerGhii);
        const giveBackPlace = this.places.take(account);
        let giveBackPrompt: (() => void) | undefined;
        let prepared: Awaited<ReturnType<AiJobService['prepareInput']>>;
        try {
            prepared = await this.prepareInput(ownerGhii, {
                ...input, function: fn, op, asks_data_words: true, asks_record_word: true, ...(ctx.startedBy ? { started_by: ctx.startedBy } : {}), ...(ctx.readAs ? { read_as: ctx.readAs } : {}),
            });

            // The prompt is held until the job ends, so all held prompts together have a limit (queue-room.ts).
            const size = promptMemory(prepared.prompt, input);
            assertPromptRoom(this.config, this.live.values(), this.startingPrompts, account, size, ctx.parentJob);
            giveBackPrompt = this.startingPrompts.take(account, size);

            // The account's AI call limit (services/account/limits.ts): POST /v1/ai/jobs and
            // aimeat_ai_job_start both arrive here and draw on one count per account, and so does
            // ctx.ai.start in an extension. Only a chain's continuation is 'exempt' (its first start was
            // counted); the run itself is not counted again (run-op.ts).
            if (ctx.limit !== 'exempt') {
                // An extension's start is paid by the installer and counted in the bucket of the extension and
                // the calling account, never in the installer's own allowance (takeExtensionAiCallOnNode).
                const turn = ctx.extension
                    ? await takeExtensionAiCallOnNode(ownerGhii, ctx.extension, ctx.createdBy)
                    : await takeAiCallOnNode(this.config, ownerGhii);
                if (!turn.ok) throw new AiJobError(turn.code, 429, turn.message, turn.retryAfterSec);
            }
        } finally {
            giveBackPlace();
            giveBackPrompt?.();
        }
        const { prompt, warnings, labelRank } = prepared;

        // ── nothing above this line has written anything, and nothing from here to the live map waits ──

        const now = new Date().toISOString();
        const job: AiJobRecord = {
            id: randomUUID(),
            state: 'queued',
            owner: ownerGhii,
            ...(input.app_id ? { app_id: input.app_id } : {}),
            ...(ctx.extension ? { extension: ctx.extension } : {}),
            ...(fn ? { function: fn } : {}),
            ...(input.prompt ? { prompt: input.prompt } : {}),
            ...(input.prompt_key ? { prompt_key: input.prompt_key } : {}),
            ...(input.input_keys?.length ? { input_keys: input.input_keys } : {}),
            ...(input.model ? { model: input.model } : {}),
            ...(input.system_prompt ? { system_prompt: input.system_prompt } : {}),
            op,
            ...(input.provider ? { provider: input.provider } : {}),
            ...(input.role ? { role: input.role } : {}),
            ...(input.audio_key ? { audio_key: input.audio_key } : {}),
            ...(input.language ? { language: input.language } : {}),
            ...(input.size ? { size: input.size } : {}),
            result_key: input.result_key,
            result_visibility: input.result_visibility ?? 'private',
            ...(input.json ? { json: true } : {}),
            ...(input.on_done ? { on_done: input.on_done } : {}),
            chain_depth: chainDepth,
            ...(ctx.parentJob ? { parent_job: ctx.parentJob } : {}),
            queued_at: now,
            created_by: ctx.createdBy,
            ...(ctx.startedBy ? { started_by: ctx.startedBy } : {}),
            ...(ctx.readAs ? { read_as: ctx.readAs } : {}),
            asks_data_words: true,
            asks_record_word: true,
            ...(warnings ? { classification_warnings: warnings } : {}),
        };

        const queuePosition = this.pool.positionIfEnqueued();

        let resolveFinished!: () => void;
        const finished = new Promise<void>(resolve => { resolveFinished = resolve; });
        this.live.set(job.id, { job, controller: new AbortController(), prompt, labelRank, finished, resolveFinished });

        try {
            await writeJob(this.storage, job);
            // The entry names this process, after its lease is written, so no other process takes the job
            // for one whose process ended (reclaim.ts).
            await processLeaseReady(this.config);
            await addToActiveIndex(this.storage, this.config.nodeId, { jobId: job.id, ownerGhii, by: thisProcess(this.config) });
        } catch (err) {
            // The start is refused, so its job must not stand in the queue: nothing would run it.
            this.dropHere(job.id);
            await deleteJob(this.storage, ownerGhii, job.id);
            throw err;
        }

        // Not awaited: the whole point is that a start returns before the work does. Nothing in this
        // design ever holds an HTTP request for the duration of a model call.
        void this.run(job.id);

        return { job_id: job.id, state: 'queued', queue_position: queuePosition, ...(warnings ? { classification_warnings: warnings } : {}) };
    }

    // ── read ──────────────────────────────────────────────────────────────────

    /** One job by id, live or finished. Null when it is neither — which is also the answer a
     *  stranger gets, and the answer a `viewer` that did not start this job gets, because whose jobs
     *  exist is not their business and a live record carries the prompt. */
    async getJob(ownerGhii: string, jobId: string, viewer?: AiJobViewer): Promise<AiJobRecord | AiJobLogEntry | null> {
        const found = await this.findJob(ownerGhii, jobId);
        return found && visibleToViewer(found, viewer) ? found : null;
    }

    /** The job itself, with no viewer fence. Private: every caller goes through getJob. */
    private async findJob(ownerGhii: string, jobId: string): Promise<AiJobRecord | AiJobLogEntry | null> {
        const liveRecord = this.live.get(jobId);
        if (liveRecord && liveRecord.job.owner === ownerGhii) return liveRecord.job;
        const stored = await readJob(this.storage, ownerGhii, jobId);
        if (stored) return stored;
        return findInLogs(this.storage, ownerGhii, jobId);
    }

    /**
     * The answer of a job, for the extension that started it. The answer lands in the OWNER's
     * namespace, which the sandbox cannot read, and making it public to reach it would publish
     * private content. So the job itself is the permission: the extension named on it (as starter
     * or as `on_done`) reads that one record, and only the version the job wrote.
     *
     * This opens nothing an extension could not already reach: it chose the prompt and the inputs
     * the model saw, and it could always have asked for `result_visibility: 'public'`.
     */
    async readResult(ownerGhii: string, jobId: string, extension: string): Promise<AiJobResultRead> {
        const notFound: AiJobResultRead = { ok: false, code: 'AI_JOB_NOT_FOUND', message: `No job "${jobId}" started by this extension.` };
        if (!jobId) return notFound;
        const job = await this.getJob(ownerGhii, jobId);
        const names = (n?: string) => !!n && (n === extension || namespacedName(localAccountName(job!.owner), n) === extension);
        if (!job || (!names(job.extension) && !names(job.on_done?.extension))) return notFound;

        const base = { ok: true as const, job_id: job.id, state: job.state, result_key: job.result_key };
        if (job.result_version === undefined) return base;
        const record = await this.storage.getMemory(job.owner, job.result_key);
        // Through the job's own classification reader, the one its inputs were read with
        // (starter.ts): a label the owner put on the answer since applies, and what it hides reads
        // as absent, as it does to ctx.memory.getPublic.
        const shown = record && isJobAnswer(job, record)
            ? await presentMemory(jobReader({ storage: this.storage, config: this.config }, job), record)
            : null;
        if (!shown) {
            return { ok: false, code: 'AI_JOB_RESULT_GONE', message: `The answer at "${job.result_key}" is no longer there: the record was deleted or written again after the job wrote it.` };
        }
        return { ...base, value: shown.value };
    }

    /** `state` defaults to the live ones, which is what "what am I waiting for" means. A `viewer`
     *  that does not read as the owner is shown only the jobs it started. */
    async listJobs(
        ownerGhii: string, opts: { state?: AiJobState | 'live' | 'all'; limit?: number; viewer?: AiJobViewer } = {},
    ): Promise<Array<AiJobRecord | AiJobLogEntry>> {
        const want = opts.state ?? 'live';
        const limit = Math.min(Math.max(Math.trunc(opts.limit ?? 50) || 50, 1), 500);

        const liveJobs = (await listLiveJobs(this.storage, ownerGhii)).filter(j => visibleToViewer(j, opts.viewer));
        let out: Array<AiJobRecord | AiJobLogEntry>;

        if (want === 'live') {
            out = liveJobs.filter(j => j.state === 'queued' || j.state === 'running');
        } else if (want === 'queued' || want === 'running') {
            out = liveJobs.filter(j => j.state === want);
        } else {
            const logged = (await listLogged(this.storage, ownerGhii)).filter(j => visibleToViewer(j, opts.viewer));
            const all = [...liveJobs, ...logged];
            out = want === 'all' ? all : all.filter(j => j.state === want);
        }

        return out
            .sort((a, b) => (b.queued_at ?? '').localeCompare(a.queued_at ?? ''))
            .slice(0, limit);
    }

    // ── cancel ────────────────────────────────────────────────────────────────

    /**
     * Stop a job, queued or running, and answer with the state it actually reached.
     *
     * The abort is the whole mechanism: a queued job's wait for a slot rejects, and a running job's
     * provider call is torn down through the signal threaded into complete(). One writer reaches the
     * terminal state either way — `run()` — so there is no race between a cancel and a completion
     * over which of them gets to fold the record.
     *
     * THE VIEWER IS CHECKED BEFORE ANYTHING IS ABORTED. Stopping somebody else's job is a write, so
     * it is held to the same rule as the read: a `viewer` that did not start the job is refused with
     * the same 404 a read answers, and the job keeps running.
     */
    async cancelJob(ownerGhii: string, jobId: string, viewer?: AiJobViewer): Promise<AiJobRecord | AiJobLogEntry> {
        const existing = await this.getJob(ownerGhii, jobId, viewer);
        if (!existing) throw new AiJobError('NOT_FOUND', 404, 'No such job.');
        if (existing.state !== 'queued' && existing.state !== 'running') {
            throw new AiJobError('AI_JOB_ALREADY_TERMINAL', 409,
                `That job is already ${existing.state}; there is nothing left to stop.`);
        }

        const entry = this.live.get(jobId);
        if (!entry) {
            // Live in storage but not in this process: what a restart leaves behind between the boot
            // and the reconciliation pass, or, with several processes, a job another process runs.
            // Terminate it here rather than leaving it running for ever, and tell the other processes:
            // the one that runs it aborts its provider call, and its next check (run-gate.ts
            // stillHeld) finds the job no longer live, so it writes no answer and runs no on_done.
            const stored = await readJob(this.storage, ownerGhii, jobId);
            if (stored) {
                const cancelled: AiJobRecord = { ...stored, state: 'cancelled', finished_at: new Date().toISOString() };
                await foldInTurn(this.storage, cancelled);
                await removeFromActiveIndex(this.storage, this.config.nodeId, jobId);
                emitAiJobCancel({ nodeId: this.config.nodeId, jobId });
                return cancelled;
            }
            throw new AiJobError('NOT_FOUND', 404, 'No such job.');
        }

        entry.controller.abort();
        await entry.finished;

        // No viewer here: the cancel was authorized above, and this read only reports the state the
        // job reached.
        const after = await this.getJob(ownerGhii, jobId);
        if (!after) throw new AiJobError('NOT_FOUND', 404, 'No such job.');
        return after;
    }

    // ── the runner ────────────────────────────────────────────────────────────

    /**
     * Run a job to its end. Nobody waits on a job's answer, so one whose model call only the payer's
     * calls in flight leave no budget for waits for one of them and is made again (ai/budget-hold.ts).
     * The whole attempt is inside, so a waiting job holds no slot, and it is asked what every job is
     * asked (its account, its starter) before it runs.
     */
    private async run(jobId: string): Promise<void> {
        const entry = this.live.get(jobId);
        if (!entry) return;
        const deps = { storage: this.storage, config: this.config };
        try {
            await inBudgetTurn({
                account: watchAccount(this.storage, entry.job.owner), signal: entry.controller.signal,
                ended: async () => !this.ownsEntry(entry) || this.stopping || !await stillHeld(deps, entry.job),
                onWait: why => this.queueAgain(entry, why),
            }, passTurn => this.attempt(entry, passTurn));
        } catch (err) {
            // The job waited and did not run again: nothing was asked of a model for it.
            const code = (err as { code?: unknown } | null)?.code;
            if (code === ACCOUNT_GONE) { await this.dropErased(jobId, (err as Error).message); return; }
            if (code === WORK_ENDED) {
                // A stopping node leaves the job queued in storage, and the next start runs it.
                if (!this.stopping) this.dropHere(jobId);
                return;
            }
            await this.finishFailed(entry, err);
        }
    }

    /** The job's call must wait for the calls in flight: it is queued again, and its record says why. */
    private async queueAgain(entry: LiveEntry, why: BudgetHeldError): Promise<void> {
        if (!this.ownsEntry(entry)) return;
        const job: AiJobRecord = { ...entry.job, state: 'queued', waiting: waitingForBudget(why) };
        delete job.started_at;
        delete job.stopped_at;
        entry.job = job;
        if (!await stillHeld({ storage: this.storage, config: this.config }, job) || !this.ownsEntry(entry)) return;
        await writeJob(this.storage, job).catch(err => logger.warn(`[ai-jobs] could not mark ${job.id} as waiting`, { error: String(err) }));
    }

    /** End a job on an error: cancelled when its cancel caused it, else failed with the error's own code. */
    private async finishFailed(entry: LiveEntry, err: unknown): Promise<void> {
        if (entry.controller.signal.aborted) {
            await this.finish(entry.job.id, { state: 'cancelled' });
            return;
        }
        const typed = err instanceof AiCompletionError || err instanceof AiJobError ? err : undefined;
        // The status and details a REST call would have answered (a provider's 422 with its
        // provider_status and provider_message), so a reader of the job can tell a refusal that
        // repeats from one worth retrying (aiprov plan, A11).
        const details = typed?.details;
        await this.finish(entry.job.id, {
            state: 'failed',
            error: {
                code: typed ? typed.code : 'AI_JOB_FAILED', message: (err as Error).message,
                ...(typed ? { status: typed.status } : {}), ...(details ? { details } : {}),
            },
        });
    }

    /** One attempt: take a slot, ask what must be asked, make the model call and deliver. Throws the
     *  BudgetHeldError of a call that must wait, with the slot given back; ends the job otherwise.
     *  `passTurn` lets the next waiting call of the account go while this one waits for a slot. */
    private async attempt(entry: LiveEntry, passTurn: () => void): Promise<void> {
        const jobId = entry.job.id;
        // The lane is the account, so its agents and access tokens share one turn (secaudit2026oct26).
        const owner = ownerGhiiOf(entry.job.owner);
        const deps = { storage: this.storage, config: this.config };
        // Set by the gate below before the loop is left: whether the starter's permissions were narrowed.
        let narrowed!: boolean;

        for (;;) {
            try {
                if (this.pool.free === 0) passTurn();
                await this.pool.acquire(owner, { signal: entry.controller.signal });
                // A stopping node starts nothing: the job stays queued in storage and the next start runs it.
                if (this.stopping) { this.pool.release(owner); return; }
            } catch (err) {
                if (err instanceof SlotAbortedError) {
                    await this.finish(jobId, { state: 'cancelled' });
                    return;
                }
                await this.finish(jobId, {
                    state: 'failed',
                    error: { code: 'AI_JOB_QUEUE_ERROR', message: (err as Error).message },
                });
                return;
            }

            // The account and the starter as they are NOW, however the job came here: a start, a
            // restart or a takeover (run-gate.ts; secaudit2026nov08 round 14).
            const gate = await runGate(deps, entry.job);
            if (gate.action === 'run') { entry.job = gate.job; narrowed = gate.narrowed; break; }
            this.pool.release(owner);
            if (gate.action === 'end') { await this.finish(jobId, { state: 'failed', error: gate.error }); return; }
            // An erased account: nothing is paid, folded or written under its identity; only the
            // node's own index entry goes (secaudit2026nov08b round 15).
            if (gate.action === 'drop') { await this.dropErased(jobId, gate.reason); return; }
            // A deactivated account: the job stays queued and says why, and asks again until the
            // account is reactivated, the job is cancelled or the node stops.
            if (entry.job.waiting !== gate.reason) {
                entry.job = { ...entry.job, waiting: gate.reason };
                if (await stillHeld(deps, entry.job)) {
                    await writeJob(this.storage, entry.job).catch(err => logger.warn(`[ai-jobs] could not mark ${jobId} as waiting`, { error: String(err) }));
                }
                logger.info(`[ai-jobs] ${jobId} waits: ${gate.reason}`);
            }
            passTurn();
            if (!await waitForAccount(entry.controller.signal, this.accountRecheckMs)) { await this.finish(jobId, { state: 'cancelled' }); return; }
            if (this.stopping) return;
        }

        // A picture stored private while making it public waits for the owner (picture-request.ts):
        // its request is filed once, as a part of the record's request or on its own.
        let picture: JobOpOutcome['picturePublish'];
        const filePicture = async (recordRequestId?: string) => {
            const pending = picture;
            picture = undefined;
            await fileJobPictureRequest({ storage: this.storage, config: this.config }, pending, recordRequestId);
        };
        let answered = false;
        try {
            // A starter the owner narrowed reads the inputs again with what it may read now.
            if (narrowed) ({ prompt: entry.prompt, labelRank: entry.labelRank } = await this.prepareInput(entry.job.owner, entry.job));
            // Several processes: a job another process cancelled or took over is not paid for here. One
            // process: a job its account's erasure let go meanwhile (dropAccountJobs) is not either.
            if (!this.ownsEntry(entry) || !await stillHeld(deps, entry.job)) { this.dropHere(jobId); return; }
            const running: AiJobRecord = { ...entry.job, state: 'running', started_at: new Date().toISOString() };
            delete running.waiting;
            entry.job = running;
            await writeJob(this.storage, entry.job);

            // The job and its result stay in the CALLER's namespace; the money is the human's. An
            // agent's job is paid by its owner, in the agent's name, exactly as POST /v1/ai/complete
            // pays (services/ai/agent-keys.ts aiPayerOf, applied in run-op.ts), so the two code
            // paths cannot disagree on a key. No token cap: see run-op.ts.
            const outcome = await runJobOp(
                { storage: this.storage, config: this.config }, entry.job, entry.prompt, entry.controller.signal, entry.labelRank,
                async () => entry.controller.signal.aborted || !this.ownsEntry(entry) || !await stillHeld(deps, entry.job),
            );
            answered = true;

            // The provider answered, so the money is spent and recorded whatever happens next. Carry
            // the numbers onto the job even if it turns out to have been cancelled meanwhile: a
            // cancelled call is not a free call, and a record that dropped them would make the spend
            // charts disagree with the usage row that is already written.
            const spend = outcome.spend;
            picture = outcome.picturePublish;
            // What the call itself read (a transcription's audio) joins what the prompt held.
            if (outcome.warnings?.length) {
                const had = entry.job.classification_warnings ?? [];
                const more = outcome.warnings.filter(w => !had.some(h => h.key === w.key));
                entry.job = { ...entry.job, classification_warnings: [...had, ...more] };
            }
            // Why the provider stopped, and whether the text was cut at a token limit: on the record
            // from here on, so every finish below (done, failed in on_done, cancelled) keeps it.
            if (outcome.answer) entry.job = { ...entry.job, ...outcome.answer };

            if (entry.controller.signal.aborted) {
                await filePicture();
                await this.finish(jobId, { state: 'cancelled', ...spend });
                return;
            }
            // The answer is written and on_done runs only where the job is still held (run-gate.ts).
            if (!this.ownsEntry(entry)) return;
            if (!await stillHeld(deps, entry.job)) { await filePicture(); this.dropHere(jobId); return; }

            const written = await writeJobResult({ storage: this.storage, config: this.config }, entry.job, outcome.value, outcome.parseJson, spend.provenance_id);
            await filePicture(written.requestId);
            if (!this.ownsEntry(entry)) return;
            // Before the callback, so readResult already hands the answer to the on_done action.
            // Stored too, not only kept in this process: a restart during on_done folds the stored
            // record into the log, and ctx.ai.result reads the answer from there. The visibility is
            // the one STORED, so a raise to public that waits for the owner reads as what it is.
            entry.job = { ...entry.job, result_version: written.version, result_at: new Date().toISOString(), result_visibility: written.visibility };
            await writeJob(this.storage, entry.job);

            // The callback, and the reason a green job can still be a failure. See on-done.ts.
            if (entry.job.on_done) {
                if (!this.ownsEntry(entry) || !await stillHeld(deps, entry.job)) { this.dropHere(jobId); return; }
                const outcome = await fireOnDone(
                    { storage: this.storage, config: this.config, service: this, emailService: this.emailService },
                    { ...entry.job, ...spend, state: 'done' },
                    written.value,
                );
                if (!outcome.ok) {
                    await this.finish(jobId, {
                        state: 'failed', ...spend,
                        ...(outcome.chainStopped ? { chain_stopped: outcome.chainStopped } : {}),
                        error: outcome.error,
                    });
                    return;
                }
            }

            await this.finish(jobId, { state: 'done', ...spend });
        } catch (err) {
            // No room beside the calls in flight, and nothing was asked: the job waits, without this slot (run).
            if (err instanceof BudgetHeldError && !answered) throw err;
            // The account was erased while the model worked, and this process has not been told yet
            // (dropAccountJobs): nothing is folded or written under its identity.
            if ((err as { code?: unknown } | null)?.code === ACCOUNT_GONE) { await this.dropErased(jobId, (err as Error).message); return; }
            // The picture exists and stays private: its request is still the owner's to answer.
            await filePicture();
            await this.finishFailed(entry, err);
        } finally {
            this.pool.release(owner);
        }
    }

    /**
     * Reach a terminal state: fold into the day's log, delete the live key, drop the index entry.
     *
     * THE LIVE KEY MUST GO. A key per run fills the 1000-key ceiling in weeks — see store.ts for the
     * arithmetic and for the existing feature that has this defect today.
     */
    private async finish(jobId: string, patch: Partial<AiJobRecord> & { state: AiJobState }): Promise<void> {
        const entry = this.live.get(jobId);
        if (!entry) return;
        // Several processes: a job another process cancelled or took over is folded there, once.
        if (!await stillHeld({ storage: this.storage, config: this.config }, entry.job)) { this.dropHere(jobId); return; }

        const finishedJob: AiJobRecord = { ...entry.job, ...patch, finished_at: new Date().toISOString() };
        this.live.delete(jobId);

        try {
            if (!await foldInTurn(this.storage, finishedJob)) return; // its account was erased meanwhile
            await removeFromActiveIndex(this.storage, this.config.nodeId, jobId);
        } catch (err) {
            logger.error(`[ai-jobs] could not fold job ${jobId} into its day log`, { error: String(err) });
        } finally {
            entry.resolveFinished();
        }

        logger.info(`[ai-jobs] ${jobId} ${finishedJob.state} owner=${finishedJob.owner} app=${finishedJob.app_id ?? '_unknown'} cost=$${(finishedJob.cost_usd ?? 0).toFixed(4)}`);
        // A feature that started the job hears it finish (finished-listeners.ts): agent goals settle
        // the work the node's model did. After the log, so a listener reads the job as stored.
        await emitAiJobFinished(finishedJob);
    }

    /**
     * Let go of a job this process no longer runs (run-gate.ts stillHeld): another process of the node
     * cancelled it or took it over, and that process writes its terminal state. Nothing is stored here.
     */
    private dropHere(jobId: string): void {
        const entry = this.live.get(jobId);
        if (!entry) return;
        this.live.delete(jobId);
        entry.resolveFinished();
    }

    /** Whether the runner still holds this entry in this process: false once its account's erasure let it go. */
    private ownsEntry(entry: LiveEntry): boolean {
        return this.live.get(entry.job.id) === entry;
    }

    /**
     * A job whose account was erased (run-gate.ts `drop`): let go here and take its entry off the
     * node's index, which is the node's own record. Nothing is written under the erased identity.
     */
    private async dropErased(jobId: string, reason: string): Promise<void> {
        this.dropHere(jobId);
        await removeFromActiveIndex(this.storage, this.config.nodeId, jobId)
            .catch(err => logger.warn(`[ai-jobs] could not take ${jobId} off the active index`, { error: String(err) }));
        logger.info(`[ai-jobs] ${jobId} dropped: ${reason}; nothing was run or written`);
    }

    /**
     * The account was erased (services/owner/erasure.ts, after its transaction): every live job of the
     * account and of its agents is let go in this process, its provider call or its wait for a slot is
     * aborted, and its index entry goes. The runner's own steps then find the entry gone, so nothing is
     * paid after this, and no answer, record or day log is written under the erased identity. A job of
     * the account that another process of the node runs is told on the bus (emitAiJobCancel), and that
     * process finds the stored job gone (run-gate.ts stillHeld). Answers how many jobs it let go.
     *
     * `queuedUpTo`: a job started later stays. The name is free from the erasure's commit, so it is the
     * job of the next holder of the name (services/owner/internal/erasure-sweeps.ts lineAfterCommit).
     */
    async dropAccountJobs(ownerGhii: string, queuedUpTo?: string): Promise<number> {
        const account = ownerGhiiOf(ownerGhii);
        const later = startedAfter(queuedUpTo);
        const here: string[] = [];
        for (const [jobId, entry] of [...this.live]) {
            if (ownerGhiiOf(entry.job.owner) !== account || later(entry.job)) continue;
            // Let go first, then abort: the runner's finish() then finds no entry and folds nothing.
            this.dropHere(jobId);
            entry.controller.abort();
            here.push(jobId);
        }
        const dropped = await dropIndexedJobs(this.storage, this.config.nodeId, account, here, later);
        if (dropped) logger.info(`[ai-jobs] the account ${account} was erased: ${dropped} live job(s) let go, nothing written for them`);
        return dropped;
    }

    // ── input ─────────────────────────────────────────────────────────────────

    /**
     * The reads a job needs before it may queue, and what the runner is handed: the assembled prompt
     * for text and image, nothing for a transcription (whose audio is checked here and read again
     * when it runs, see run-op.ts). Used by the start and by the restart path, so both hold a job to
     * the same reads.
     */
    private async prepareInput(
        ownerGhii: string,
        spec: Pick<AiJobRecord, 'op' | 'prompt' | 'prompt_key' | 'input_keys' | 'audio_key' | 'started_by' | 'read_as' | 'asks_data_words' | 'asks_record_word' | 'function'>,
    ): Promise<{ prompt: string; warnings?: AiJobClassificationWarnings; labelRank?: number | null }> {
        const deps = { storage: this.storage, config: this.config };
        // An AI function's job reads nothing here: its input is on the record, and its run reads the function.
        if (spec.function) return { prompt: '' };
        // Which same-owner records and files the model may be handed (starter.ts jobReadViewer).
        const viewer = jobReadViewer(spec);
        if (aiOpOf(spec.op) === 'transcribe') {
            await assertAudioInReach(deps, ownerGhii, spec.audio_key ?? '', viewer);
            return { prompt: '' };
        }
        // The job reads as whoever started it; a job with no starter recorded reads as an unattended
        // AI run (starter.ts). The same reader at the start and when a restart rebuilds the prompt.
        const reader = jobReader(deps, { owner: ownerGhii, started_by: spec.started_by });
        // The assembly runs with a holder of its own, so the rank of what it read goes with the prompt
        // to the model call, which runs later in another call chain (run-op.ts).
        const { prompt, labelRank } = await withAiContentRank(async () =>
            ({ prompt: await assembleJobPrompt(deps, reader, ownerGhii, spec, viewer), labelRank: aiContentRank() }));
        // The warning-classified records the prompt holds go on the job, so the caller is told.
        const warnings = warningsNote(reader).classification_warnings;
        return { prompt, labelRank, ...(warnings ? { warnings } : {}) };
    }

    /** Queued jobs, node-wide or for one account (an agent's or access token's job counts under its owner).
     *  Counted from this process's own live map, the only place that knows what was accepted but not started,
     *  and the places of the starts on their way into it (start-places.ts). */
    private countQueued(ownerGhii?: string): number {
        const account = ownerGhii ? ownerGhiiOf(ownerGhii) : undefined;
        let n = this.places.count(account);
        for (const entry of this.live.values()) {
            if (entry.job.state !== 'queued') continue;
            if (account && ownerGhiiOf(entry.job.owner) !== account) continue;
            n++;
        }
        return n;
    }

    // ── restart ───────────────────────────────────────────────────────────────

    /**
     * The node is stopping (a deploy or a restart, flushProcessBuffers at SIGTERM): start no more
     * work, and mark each running job whose answer is not written, so the next start queues it again
     * once (restart.ts). Nothing is aborted: a job that finishes before the process ends is done.
     */
    async markStoppingJobs(): Promise<number> {
        this.stopping = true;
        if (this.adoptTimer) { clearInterval(this.adoptTimer); this.adoptTimer = undefined; }
        let marked = 0;
        for (const entry of this.live.values()) {
            const job = markStopped(entry.job);
            if (!job) continue;
            entry.job = job;
            await writeJob(this.storage, job).then(() => { marked++; }, err => logger.warn(`[ai-jobs] could not mark ${job.id} as stopped`, { error: String(err) }));
        }
        return marked;
    }

    /**
     * Job records outlive the process. A job left `running` has no worker any more: one the stopping
     * process marked goes back into the queue once, any other is failed with a named reason
     * (restart.ts). A job left `queued` never started and goes back into the pool.
     *
     * The same shape as WorkflowEngine.resumeInflight(), and for the same reason: a state that only
     * a live process can advance has to be reconciled by the process that replaces it.
     */
    async reconcileAfterRestart(): Promise<{ failed: number; requeued: number }> {
        // Only the jobs no live process holds; a job another live process runs is left to it
        // (reclaim.ts). Then, while this process runs, the jobs of a process that ends are taken over.
        const result = await reclaimJobs(this.reclaimDeps(), 'boot');
        if (!this.cancelListener) {
            // A cancel another process of this node took for a job this process runs aborts its
            // provider call here (cancelJob). This process's own cancels reach the live map directly.
            this.cancelListener = (evt) => {
                if (!isRemoteEvent(evt) || evt.nodeId !== this.config.nodeId) return;
                this.live.get(evt.jobId)?.controller.abort();
            };
            onAiJobCancelEvent(this.cancelListener);
        }
        if (!this.adoptTimer && !this.stopping) {
            // process-local: this process looks for the jobs of a process that ended; the claim is on the stored index.
            this.adoptTimer = setInterval(() => {
                if (this.stopping) return;
                reclaimJobs(this.reclaimDeps(), 'adopt').catch(err => logger.warn('[ai-jobs] adoption pass failed', { error: String(err) }));
            }, ADOPT_MS);
            this.adoptTimer.unref?.();
        }
        return result;
    }

    private reclaimDeps(): ReclaimDeps {
        return {
            storage: this.storage, config: this.config,
            isLive: id => this.live.has(id),
            enqueue: async job => {
                // Held to the start's rule about the keys first: a job queued before the rule
                // existed must not come back reading or writing a record the node keeps.
                assertKeysInReach(job);
                assertOpFields(job);
                // Re-assembled rather than carried: the assembled prompt lives in the dead
                // process's heap, and the record has the fields it was built from.
                const { prompt, warnings, labelRank } = await this.prepareInput(job.owner, job);
                if (warnings) job.classification_warnings = warnings;
                let resolveFinished!: () => void;
                const finished = new Promise<void>(resolve => { resolveFinished = resolve; });
                this.live.set(job.id, { job, controller: new AbortController(), prompt, labelRank, finished, resolveFinished });
                void this.run(job.id);
            },
        };
    }

    /** The nightly prune of the folded day logs, for every owner that has any. */
    async pruneOwnerLogs(ownerGhii: string): Promise<number> {
        return pruneLogs(this.storage, ownerGhii, this.config.aiJobLogRetentionDays);
    }

    /** What the node is doing right now, for the operator surface and the tests. */
    stats(): { slots: number; running: number; waiting: number; live: number } {
        const { slots, running, waiting } = this.pool.stats();
        return { slots, running, waiting, live: this.live.size };
    }
}

/**
 * The node's running service is `nodeContext().aiJobs` (services/node/context.ts), set once during
 * service init, so surfaces created per request (the MCP server, the sandbox context) reach it. This
 * setter stays for the unit tests that put a test service in its place.
 */
export function setActiveAiJobService(service: AiJobService): void { provideNodeService('aiJobs', service); }
