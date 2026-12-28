/**
 * @file src/services/ai-jobs/internal/call-options.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Who pays for a job's model call and what chooses its model, read from the job alone. The
 *   run makes its call with these options (run-op.ts), and the read of the job's inputs, which happens
 *   when the job starts, is asked about the models the same options lead to (ai-record/models-of-call.ts).
 * @structure JobCallFields · jobCallOptions(job) · modelsOfJob(deps, job)
 * @usage
 *   const { payer, choice } = jobCallOptions(job);
 *   const r = await completeForOwner(storage, config, payer, { ...choice, prompt, models });
 * @version-history
 *   v1.0.0 — 2026-12-28 — Initial: the options moved unchanged from run-op.ts (security review portion 89).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import { modelsOfAiCall } from '../../ai/call-models.js';
import { aiOpOf } from '../../ai-record/op.js';
import type { ModelsOfCall } from '../../ai-record/models-of-call.js';
import { principalCaller } from '../../caller-facts.js';
import { jobCaller } from '../starter.js';
import type { AiJobRecord } from '../types.js';

/** The fields of a job, or of a start that has no record yet, that decide its model call. */
export type JobCallFields = Pick<AiJobRecord, 'owner' | 'started_by' | 'op' | 'model' | 'app_id' | 'provider' | 'role'>;

export function jobCallOptions(job: JobCallFields) {
    const { payer, agent: ownerAgent } = principalCaller(job.owner).payer;
    // An agent may start a job in its owner's space (aimeat_ai_job_start, `owner_scope`): the job is the
    // owner's, and the agent that started it still pays with its own key first, under its own cap, and is
    // named in the usage, as its job in its own space and its direct call are.
    const agent = ownerAgent ?? (job.started_by ? principalCaller(job.started_by.principal).payer.agent : undefined);
    // Who the call runs as: the app or agent that started the job, under the owner's rules for it.
    const who = jobCaller(job);
    return {
        payer, who,
        choice: {
            ...(agent ? { agent } : {}),
            caller: who.caller,
            ...(who.verifiedApp ? { verifiedApp: who.verifiedApp } : {}),
            ...(job.model ? { model: job.model } : {}),
            ...(job.app_id ? { appId: job.app_id } : {}),
            ...(job.provider ? { provider: job.provider } : {}),
            ...(job.role ? { role: job.role } : {}),
        },
    };
}

/** The models that may answer the job's call. */
export function modelsOfJob(deps: { storage: Storage; config: AimeatConfig }, job: JobCallFields): ModelsOfCall {
    const { payer, choice } = jobCallOptions(job);
    const op = aiOpOf(job.op);
    return modelsOfAiCall(deps.storage, deps.config, payer, { ...(op === 'image' || op === 'transcribe' ? { op } : {}), ...choice });
}
