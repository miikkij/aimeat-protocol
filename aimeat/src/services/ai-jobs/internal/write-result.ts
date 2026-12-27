/**
 * @file src/services/ai-jobs/internal/write-result.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Where an AI job's answer lands: the shared memory write, as the job's starter, on the
 *   version it read. Moved out of service.ts unchanged (AiJobService.writeResult), so the service
 *   stays under the 800-line limit.
 * @structure isJobAnswer · writeJobResult
 * @usage const written = await writeJobResult({ storage, config }, job, answer, parseJson, provenanceId);
 * @version-history
 *   v1.2.1 -- 2026-12-23 -- The call's record id is marked as the node's (declaredProvenanceIdFromNode; security review portion 38).
 *   v1.2.0 -- 2026-12-22 -- isJobAnswer: a record deleted and made again under the same version number is
 *     not the job's answer (security review portion 33, u008 lead).
 *   v1.1.0 -- 2026-12-22 -- The record the answer replaces is asked as the start asked it, on the version
 *     the write replaces (services/ai/use-reach.ts; security review portion 33, F-2ab1206f01).
 *   v1.0.1 -- 2026-12-22 -- The JSON of an answer is found by llm-strip.ts jsonIn, in linear time.
 *   v1.0.0 -- 2026-11-04 -- Pure extraction from service.ts (codebase analysis 2026-11-03, item HA 1.4).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { CAS_ATTEMPTS } from '../../record-cas.js';
import { jsonIn } from '../../ai/llm-strip.js';
import { writeMemoryRecord } from '../../memory/write.js';
import { aiRecordReplaceRefusal } from '../../ai/use-reach.js';
import { jobWriter } from '../starter.js';
import { AiJobError, type AiJobLogEntry, type AiJobRecord } from '../types.js';

/**
 * Whether the record at a job's result key still is the answer the job wrote: the same version, and not
 * a record made after the answer. A deleted key starts again at version 1 with a new creation time, so
 * the version alone would name the owner's own later record. A job finished before 2026-12-22 has no
 * `result_at`, and its finish time stands in for it.
 */
export function isJobAnswer(
    job: Pick<AiJobRecord | AiJobLogEntry, 'result_version' | 'result_at' | 'finished_at'>,
    record: { version: number; createdAt: string },
): boolean {
    if (record.version !== job.result_version) return false;
    const written = Date.parse(job.result_at ?? job.finished_at ?? '');
    return Number.isNaN(written) || Date.parse(record.createdAt) <= written;
}

/** Land the answer where the caller said it should go. `parseJson` is set for a text answer
 *  the job asked JSON of; an image record and a transcription arrive in their final shape.
 *  Answers with the value stored, the version it was stored at and the visibility it got. */
export async function writeJobResult(
    deps: { storage: Storage; config: AimeatConfig },
    job: AiJobRecord, answer: unknown, parseJson: boolean, provenanceId?: string,
): Promise<{ value: unknown; version: number; visibility: AiJobRecord['result_visibility']; requestId?: string }> {
    let value: unknown = answer;
    if (parseJson) {
        // Parsed HERE when the job asked for JSON, so a malformed answer fails at the job rather
        // than becoming a string every downstream reader has to re-parse and none of them checks.
        const content = typeof answer === 'string' ? answer : '';
        const m = jsonIn(content);
        if (!m) throw new Error('The job asked for json and the answer contained none.');
        value = JSON.parse(m);
    }

    // THROUGH THE SHARED MEMORY WRITE, as the job's starter (starter.ts jobWriter). A raw storage
    // write here stored the answer at whatever visibility the caller asked: an agent without
    // publish:public made its answer public with no request to the owner, past the closed-node
    // level and the label audience cap, and wrote an `organism.*` key the organism namespace
    // rule refuses it on POST /v1/memory (secaudit 2026-10). `gatePublic` asks the publish gate,
    // which keeps the record at the level it had and files the request; the job records what
    // was stored. `ai:use` is the word this write answers to, the one the start already asked.
    //
    // Written on the version read, so the version the job records (result_version) is the one
    // its answer holds: a concurrent writer makes this read again instead of being overwritten
    // under a version number that then names two different values.
    const writer = jobWriter(job);
    for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt++) {
        const existing = await deps.storage.getMemory(job.owner, job.result_key);
        // Asked at the start too (result-precheck.ts); the key may have been written since.
        const replaces = job.asks_data_words
            ? await aiRecordReplaceRefusal(deps, job.started_by, job.owner, job.result_key, existing) : null;
        if (replaces) throw new AiJobError(replaces.code, replaces.status, `result_key: ${replaces.message}`, undefined, replaces.details);
        const written = await writeMemoryRecord(deps, writer, {
            key: job.result_key,
            value,
            visibility: job.result_visibility,
            tags: ['ai', 'ai-job-result'],
            ttlHours: null,
            expectedVersion: existing?.version ?? 0,
            authorisingScope: 'ai:use',
            gatePublic: true,
            // As before the answer came through here: it starts no workflow trigger, Tracked
            // Response, connector push, ecosystem push or automation recipe. A chain of work
            // after a job is what on_done is for.
            noTriggers: true,
            pipeline: `ai-job:${job.id}`,
            // TARGET-058: the completion already minted an observed record — the node watched the
            // model produce these exact bytes — so it is CARRIED here rather than re-derived. Nobody
            // read the substance on this path, so `humanInvolvement: 'none'` stands untouched.
            ...(provenanceId ? { declaredProvenanceId: provenanceId, declaredProvenanceIdFromNode: true } : {}),
        });
        if (written.ok) {
            return {
                value, version: written.record.version, visibility: written.record.visibility,
                // The record's own publish request, which a picture's request joins as a part.
                ...(written.publishRequest ? { requestId: written.publishRequest.request_id } : {}),
            };
        }
        if (written.code === 'VERSION_CONFLICT') continue;
        throw new AiJobError(written.code, written.status, written.message);
    }
    throw new Error(`The record at "${job.result_key}" changed under every one of ${CAS_ATTEMPTS} attempts to write the answer.`);
}
