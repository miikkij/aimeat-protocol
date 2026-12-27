/**
 * @file src/services/ai-jobs/internal/run-op.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The model call a running AI job makes, one branch per `op` (op.ts): a completion, an
 *   image, or a transcription. Each branch calls the service function the synchronous REST route
 *   calls (completeForOwner, generateForOwner, transcribeForOwner), so the key, the budget, the
 *   per-app quota, the provider rules and the provenance are decided in one place for both code
 *   paths. Nothing here writes the result: service.ts does that, for every op the same way.
 *
 *   WHO PAYS AND WHERE THINGS ARE. The job and its result stay in the CALLER's namespace; the money
 *   is the human's (services/ai/agent-keys.ts aiPayerOf), exactly as on POST /v1/ai/complete. So:
 *     - a picture lands in the PAYER's storage, where POST /v1/ai/image and the MCP tool put it;
 *     - the audio is read from the CALLER's storage, where POST /v1/ai/transcribe reads it, so one
 *       account cannot transcribe another's file.
 *
 *   NO TOKEN CAP on any branch (scripts/check-no-max-tokens.ts): a cap truncates a long generation
 *   in silence, and a long generation is the reason a background job exists. The text branch passes
 *   `uncapped: true`, so the owner's saved max_tokens setting stays off it too, and hands back the
 *   provider's finish_reason and truncated for the job record.
 * @structure runJobOp(deps, job, prompt, signal) → JobOpOutcome · assertAudioInReach(deps, owner, key, viewer?)
 * @usage const outcome = await runJobOp({ storage, config }, entry.job, entry.prompt, signal);
 * @version-history
 *   v1.12.0 -- 2026-12-22 -- A job an agent started in its owner's space runs under that agent's cap, model
 *     rules and key, and its usage names the agent; an app without storage:read names only audio it made
 *     itself (security review portion 33, F-ced6cc1a44, F-c06a8d99f2).
 *   v1.11.4 -- 2026-12-22 -- A function's refusal keeps its details on the failed job (security review portion 33, C1).
 *   v1.11.3 -- 2026-12-22 -- The wait for the calls in flight moved to service.ts, outside the job's slot: a call
 *     that must wait throws BudgetHeldError here (security review portion 31, round 5).
 *   v1.11.2 -- 2026-12-22 -- A job waits for the payer's calls in flight when only they hold the daily budget
 *     or the app's cap (ai/budget-hold.ts inBudgetTurn; security review portion 31).
 *   v1.11.1 -- 2026-12-22 -- A transcription refuses a recording over the node's limit by its stored size,
 *     before the bytes are loaded (security review portion 31, F-6e0370d5a2).
 *   v1.11.0 -- 2026-12-12 -- A job with `function` runs the AI function as the job's principal
 *     (services/ai-functions/job.ts) and answers its output object (AI functions phase 1).
 *   v1.10.2 -- 2026-11-08 -- The transcription's audio read asks the labels a data package version keeps of a
 *     package file (services/ai-inputs/inputs.ts readAiFile; secaudit2026nov08b round 15b).
 *   v1.10.1 -- 2026-11-04 -- The payer is the job principal's caller facts (`principalCaller(owner).payer`,
 *     services/caller-facts.ts), the answer aiPayerOf gave (codebase analysis 2026-11-03, item B1).
 *   v1.10.0 -- 2026-11-02 -- An ecosystem app's job is paid by its owner (aiPayerOf); its picture stays
 *     in the app's own namespace (secaudit2026nov02d round 13).
 *   v1.9.0 -- 2026-10-22 -- A transcription's audio is held to the job's viewer (starter.ts
 *     jobReadViewer), at the start and on the bytes: an agent that does not read as the owner, or
 *     an extension's code narrowed to its writer, is refused the owner's private audio with
 *     READ_AS_OWNER_NOTE; its own files and the owner in person are unchanged (secaudit 2026-10, r49, v75).
 *   v1.8.0 — 2026-10-21 — An image job whose answer is asked public asks the publish gate for the
 *     picture as the answer's record does, with the same writer (starter.ts jobWriter): an agent
 *     without publish:public gets the picture stored private and a file request for the owner, whose
 *     approval makes it public; a starter with nobody here to ask is refused before the provider is
 *     paid. Before, the picture was public at once while its record waited (secaudit 2026-10, ai-image
 *     public picture past the publish gate). The owner in person, a job with no starter, an agent
 *     holding publish:public and a node with the gate off are unchanged. The picture's request is
 *     handed back as `picturePublish` and filed by service.ts as a part of the record's request.
 *   v1.7.0 — 2026-10-19 — The text call passes `uncapped: true`, and the outcome carries `answer`
 *     { finish_reason, truncated } (wish ai-jobs-run-uncapped-and-report-a-cut-answer).
 *   v1.6.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     A job's run passes `limit: 'exempt'`: the job's start counted it.
 *   v1.5.0 — 2026-10-05 — The model call runs as the app or agent that started the job (starter.ts
 *     jobCaller): the owner's per-app and per-agent rules and the agent's cap apply. Before, every job
 *     was planned as the owner in person (secaudit 2026-10, AI-3).
 *   v1.4.0 — 2026-09-30 — A transcription hands back the warning-classified audio it gave the model
 *     (`warnings` on the outcome), which service.ts keeps on the job (TARGET-082 review, item 2).
 *   v1.3.0 — 2026-09-29 — The transcription reads its audio as the job's starter (starter.ts jobReader),
 *     and as an AI when no starter is recorded (TARGET-082 V4).
 *   v1.2.0 — 2026-09-29 — The transcription reads its audio through readAiFile (TARGET-082).
 *   v1.1.0 — 2026-09-28 — Every op passes the job's `role`, the AI role the call runs as.
 *   v1.0.0 — 2026-09-28 — System 2 plan, V5: the text call moved here from service.ts run(), and the
 *     image and transcription calls added beside it.
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { completeForOwner } from '../../ai/completion.js';
import { readAiFile } from '../../ai-inputs/inputs.js';
import { assertStoredAudioSize } from '../../ai-inputs/call-files.js';
import { aiFileRefusal, AiInputHiddenError, fileWordError, type AiReadViewer } from '../../ai/read-viewer.js';
import { jobReader, jobCaller, jobWriter, jobReadViewer } from '../starter.js';
import { memoryWriterAsk } from '../../memory-gate/publish-gate.js';
import { warningsNote } from '../../classification/reader.js';
import { withAiContentRank, noteAiContentRank } from '../../classification/ai-use-rank.js';
import { generateForOwner, type GenerateForOwnerResult } from '../../ai/image.js';
import { transcribeForOwner } from '../../ai/transcription.js';
import { principalCaller } from '../../caller-facts.js';
import { aiOpOf } from '../../ai-record/op.js';
import { AiJobError, type AiJobRecord, type AiJobClassificationWarnings } from '../types.js';
import { runFunctionJob } from '../../ai-functions/job.js';
import { FunctionRunError } from '../../ai-functions/run.js';

/** What the provider's answer cost, carried onto the job record for every op the same way. */
export interface JobSpend {
    cost_usd: number;
    tokens?: number;
    provenance_id?: string;
}

/**
 * What a finished model call hands back. `value` is what lands at `result_key`, except that a text
 * answer is still a string here when the job asked for JSON: service.ts parses it, so a malformed
 * answer fails the job there as it always has.
 */
export interface JobOpOutcome {
    value: unknown;
    /** True only for a text answer that service.ts must parse as JSON before writing. */
    parseJson: boolean;
    spend: JobSpend;
    /** The warning-classified items this call read (the transcription's audio). Absent when none. */
    warnings?: AiJobClassificationWarnings;
    /** A text answer only: why the provider stopped, and whether the answer was cut at a token limit.
     *  service.ts puts both on the job record. */
    answer?: { finish_reason: string | null; truncated: boolean };
    /** An image stored private because making it public waits for the owner: its request is filed by
     *  service.ts, as a part of the record's request when there is one (picture-request.ts). */
    picturePublish?: GenerateForOwnerResult['pendingPublish'];
}

const MB = 1024 * 1024;

/**
 * The audio exists in the owner's own storage and is within the node's transcription size limit.
 * Asked at the start, before the job record exists, and the answer is the one POST /v1/ai/transcribe
 * gives: 404 for a key that is not in the caller's storage, whether or not it exists elsewhere.
 * Reads the file's metadata only, not its bytes.
 */
export async function assertAudioInReach(
    deps: { storage: Storage; config: AimeatConfig }, ownerGhii: string, audioKey: string, viewer?: AiReadViewer,
): Promise<void> {
    const meta = await deps.storage.getStorageFileMeta(ownerGhii, audioKey);
    // An app without storage:read names only files it made itself (services/ai/use-reach.ts), asked
    // before the not-found answer, so it does not learn which keys exist.
    const missing = await fileWordError(deps.storage, viewer, audioKey, meta);
    if (missing) throw new AiJobError(missing.code, missing.status, missing.message, undefined, missing.details);
    if (!meta) throw new AiJobError('NOT_FOUND', 404, `No such file in your storage: audio_key "${audioKey}".`);
    // A file the job's viewer may not read (the owner's private audio, for an agent that does not
    // read as the owner) is refused at the start, before anything queues (services/ai/read-viewer.ts).
    const refusal = await aiFileRefusal(deps.storage, deps.config, viewer, meta);
    if (refusal) throw new AiJobError('SCOPE_DENIED', 403, refusal);
    const maxMb = deps.config.sttMaxMb;
    if (maxMb > 0 && meta.size > maxMb * MB) {
        throw new AiJobError('AUDIO_TOO_LARGE', 400,
            `The audio at "${audioKey}" is ${(meta.size / MB).toFixed(1)} MB; this node accepts up to ${maxMb} MB for transcription.`);
    }
}

/**
 * Run the job's model call. Throws what the service function throws; service.ts records it, and for a
 * BudgetHeldError (only the payer's calls in flight leave no room, and nothing was asked) it gives the
 * job's slot back and runs this again when there is room (ai/budget-hold.ts inBudgetTurn). The run
 * has a holder of its own for the classification rank of what it gives the model, which the usage
 * event records (classification/ai-use-rank.ts).
 */
export function runJobOp(
    deps: { storage: Storage; config: AimeatConfig },
    job: AiJobRecord,
    prompt: string,
    signal: AbortSignal,
    /** The rank of the stored content the prompt was assembled from, when that was read in another chain. */
    promptRank?: number | null,
    /** Has the job ended (cancelled, erased, taken over)? An AI function asks nothing more then. */
    ended?: () => Promise<boolean>,
): Promise<JobOpOutcome> {
    return withAiContentRank(() => {
        if (typeof promptRank === 'number') noteAiContentRank(promptRank);
        return runJobOpNow(deps, job, prompt, signal, ended);
    });
}

async function runJobOpNow(
    deps: { storage: Storage; config: AimeatConfig },
    job: AiJobRecord,
    prompt: string,
    signal: AbortSignal,
    ended: (() => Promise<boolean>) | undefined,
): Promise<JobOpOutcome> {
    const { storage, config } = deps;
    const { payer, agent: ownerAgent, ecoApp } = principalCaller(job.owner).payer;
    // An agent may start a job in its owner's space (aimeat_ai_job_start, `owner_scope`): the job is the
    // owner's, and the agent that started it still pays with its own key first, under its own cap, and is
    // named in the usage, as its job in its own space and its direct call are.
    const agent = ownerAgent ?? (job.started_by ? principalCaller(job.started_by.principal).payer.agent : undefined);
    // Who the call runs as: the app or agent that started the job, under the owner's rules for it.
    const who = jobCaller(job);
    const common = {
        ...(agent ? { agent } : {}),
        caller: who.caller,
        ...(who.verifiedApp ? { verifiedApp: who.verifiedApp } : {}),
        ...(job.model ? { model: job.model } : {}),
        ...(job.app_id ? { appId: job.app_id } : {}),
        ...(job.provider ? { provider: job.provider } : {}),
        ...(job.role ? { role: job.role } : {}),
        signal,
    };
    const op = aiOpOf(job.op);

    // An AI function: the same run as a call (services/ai-functions/job.ts), as the job's principal
    // under the starter's rules; its output object is the job's answer, written as it is.
    if (job.function) {
        try {
            const run = await runFunctionJob(deps, { owner: job.owner, function: job.function, ...(job.started_by ? { started_by: job.started_by } : {}) }, who, ended);
            return { value: run.output, parseJson: false, spend: { cost_usd: run.costUsd, tokens: run.tokens, ...(run.provenanceId ? { provenance_id: run.provenanceId } : {}) } };
        } catch (err) {
            if (err instanceof FunctionRunError) throw new AiJobError(err.code, err.statusCode, err.message, undefined, err.details);
            throw err;
        }
    }

    if (op === 'image') {
        // A picture asked to be public meets the publish gate the answer's record meets
        // (service.ts writeResult), asked once with the same writer: an agent without publish:public
        // gets the picture stored private and a request for the owner, as it gets the record. A
        // starter with nobody here to ask is refused before the provider is paid.
        const wantsPublic = job.result_visibility === 'public';
        const ask = wantsPublic ? memoryWriterAsk({ storage, config }, jobWriter(job)) : null;
        if (ask?.kind === 'refused') throw new AiJobError('PUBLISH_NOT_ALLOWED', ask.status, ask.message);
        const r = await generateForOwner(storage, config, payer, {
            ...common,
            // The job's start (POST /v1/ai/jobs, aimeat_ai_job_start) counted the AI call limit;
            // the run is the node's own work and is not counted again.
            limit: 'exempt',
            prompt,
            // An ecosystem app's picture stays in its own namespace beside its job; its owner pays.
            ...(ecoApp ? { storeIn: job.owner } : {}),
            ...(job.size ? { size: job.size } : {}),
            // A public result record that pointed at a private picture would answer 401 to every
            // reader it was made public for, so the picture follows the record's visibility.
            publicVisibility: wantsPublic,
            // The picture's request is filed by service.ts once the record's own request exists, as a
            // part of it (publish-requests/internal/parts.ts): one item, one notification, one press.
            ...(ask?.kind === 'ask' ? { publishGate: { requester: ask.requester }, deferRequest: true } : {}),
        });
        return {
            value: { storage_key: r.storageKey, url: r.fetchUrl, mime_type: r.mime, model: r.model },
            parseJson: false,
            spend: { cost_usd: r.usage.costUsd, ...(r.provenance ? { provenance_id: r.provenance.id } : {}) },
            ...(r.pendingPublish ? { picturePublish: r.pendingPublish } : {}),
        };
    }

    if (op === 'transcribe') {
        const key = job.audio_key ?? '';
        // Read again here, bytes and all: the start checked the metadata only, and the file may have
        // been deleted while the job queued.
        // The one loader of what a model reads (services/ai-inputs/inputs.ts), as whoever started the job;
        // a job with no starter recorded reads as an AI (starter.ts).
        // The same viewer the start asked (starter.ts jobReadViewer), asked again on the bytes.
        const reader = jobReader({ storage, config }, job);
        let file: Awaited<ReturnType<typeof readAiFile>>;
        try {
            // Its stored size first: a recording over the node's limit is refused before it is loaded.
            const viewer = jobReadViewer(job);
            await assertStoredAudioSize({ storage, config }, job.owner, key, viewer);
            file = await readAiFile({ storage, config }, reader, job.owner, key, { capability: 'transcription' }, { config, viewer });
        } catch (err) {
            if (err instanceof AiInputHiddenError) throw new AiJobError(err.code, err.status, err.message, undefined, err.details);
            throw err;
        }
        if (!file) throw new AiJobError('NOT_FOUND', 404, `No such file in your storage: audio_key "${key}".`);
        const audio = { data: file.data, mime: file.mimeType || 'application/octet-stream', filename: key.split('/').pop() || 'audio' };
        const r = await transcribeForOwner(storage, config, payer, {
            ...common,
            limit: 'exempt', // counted at the job's start, as the image op above
            audio,
            ...(job.language ? { language: job.language } : {}),
        });
        const warnings = warningsNote(reader).classification_warnings;
        return {
            value: job.json
                ? { text: r.text, language: r.language ?? null, seconds: r.seconds, model: r.model }
                : r.text,
            parseJson: false,
            spend: {
                cost_usd: r.usage.costUsd, tokens: r.usage.totalTokens,
                ...(r.provenance ? { provenance_id: r.provenance.id } : {}),
            },
            ...(warnings ? { warnings } : {}),
        };
    }

    // `uncapped`: the owner's saved answer-length setting (a role's, a provider's or the legacy
    // max_tokens) does not apply to a job, as it does not to the workflow ai step. That setting is a
    // length preference for interactive answers, not a spending control: its own help text says the
    // limit costs nothing and only what the model writes is paid, and the owner's daily budget and
    // the per-call price ceiling still apply here. The provider's own stop reason is kept on the job,
    // so a reader can still tell a cut answer from a finished one.
    const r = await completeForOwner(storage, config, payer, {
        ...common,
        prompt,
        ...(job.system_prompt ? { systemPrompt: job.system_prompt } : {}),
        uncapped: true,
    });
    return {
        value: r.content,
        parseJson: !!job.json,
        spend: {
            cost_usd: r.usage.costUsd, tokens: r.usage.totalTokens,
            ...(r.provenance ? { provenance_id: r.provenance.id } : {}),
        },
        answer: { finish_reason: r.finishReason, truncated: r.truncated },
    };
}
