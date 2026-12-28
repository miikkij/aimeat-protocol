/**
 * @file src/services/ai-jobs/internal/prepare-input.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The reads a job needs before it may queue, and what the runner is handed: the assembled
 *   prompt for text and image, nothing for a transcription (whose audio is checked here and read again
 *   when it runs, see run-op.ts). Used by the start and by the restart path, so both hold a job to the
 *   same reads.
 * @structure JobInput · prepareJobInput(deps, ownerGhii, spec)
 * @usage const { prompt, warnings, labelRank, models } = await prepareJobInput({ storage, config }, job.owner, job);
 * @version-history
 *   v1.0.0 — 2026-12-28 — Moved from service.ts (AiJobService.prepareInput). New with the move: the inputs are
 *     read for the models the job's call may use, and those go with the prompt to the call (security
 *     review portion 89).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { warningsNote } from '../../classification/reader.js';
import { withAiContentRank, aiContentRank } from '../../classification/ai-use-rank.js';
import { aiOpOf } from '../../ai-record/op.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { jobReader, jobReadViewer } from '../starter.js';
import type { AiJobClassificationWarnings, AiJobRecord } from '../types.js';
import { modelsOfJob } from './call-options.js';
import { assembleJobPrompt } from './prompt.js';
import { assertAudioInReach } from './run-op.js';

/** What the runner is handed beside the job record. In memory only. */
export interface JobInput {
    /** It may be two megabytes, which is more than a memory value may hold, and a restart re-assembles
     *  it from the record's own fields anyway. */
    prompt: string;
    /** The highest classification rank of the stored content the prompt was assembled from (ai-use-rank.ts). */
    labelRank?: number | null;
    /** The models that content may go to. */
    models?: ModelsOfCall;
}

export async function prepareJobInput(
    deps: { storage: Storage; config: AimeatConfig },
    ownerGhii: string,
    spec: Pick<AiJobRecord, 'op' | 'prompt' | 'prompt_key' | 'input_keys' | 'audio_key' | 'started_by' | 'read_as' | 'asks_data_words' | 'asks_record_word' | 'function' | 'model' | 'app_id' | 'provider' | 'role'>,
): Promise<JobInput & { warnings?: AiJobClassificationWarnings }> {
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
    const models = modelsOfJob(deps, { ...spec, owner: ownerGhii });
    // The assembly runs with a holder of its own, so the rank of what it read goes with the prompt
    // to the model call, which runs later in another call chain (run-op.ts).
    const { prompt, labelRank } = await withAiContentRank(async () =>
        ({ prompt: await assembleJobPrompt(deps, reader, ownerGhii, spec, viewer, models), labelRank: aiContentRank() }));
    // The warning-classified records the prompt holds go on the job, so the caller is told.
    const warnings = warningsNote(reader).classification_warnings;
    return { prompt, labelRank, models, ...(warnings ? { warnings } : {}) };
}
