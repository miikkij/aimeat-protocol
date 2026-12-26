/**
 * @file src/services/ai-jobs/internal/queue-room.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Whether the queue has room for one more job: by the number of jobs waiting, and by the
 *   memory their prompts take.
 *
 *   A job keeps its assembled prompt in this process from its start to its end. The two counts
 *   (ai.job_max_queued_per_owner, ai.job_max_queued) bound the number of jobs and
 *   ai.job_max_prompt_bytes bounds one prompt, and the product of the two is more memory than a node
 *   has. ai.job_max_held_prompt_bytes bounds the sum. One account may fill half of it, so an account
 *   that queues many large prompts leaves room for the others. A job that is alone always has room,
 *   whatever its size: ai.job_max_prompt_bytes is the limit of one prompt.
 *
 *   The memory is counted from the length of the text, at two bytes a character, which is the most a
 *   string takes. Counting the encoded bytes would read every waiting prompt again at every start.
 * @structure assertCountRoom · assertPromptRoom · promptMemory · HeldPrompt
 * @usage
 *   assertCountRoom(config, countQueued(owner), countQueued());
 *   assertPromptRoom(config, live.values(), starting, account, promptMemory(prompt, job));
 * @version-history
 *   v1.0.0 — 2026-12-23 — The two counts moved here from service.ts by pure move; the memory of the
 *     prompts is new (security review portion 33, F-2a39bd2b41).
 */
import type { AimeatConfig } from '../../../config.js';
import { ownerGhiiOf } from '../../../utils/gaii.js';
import type { StartPlaces } from './start-places.js';
import { AiJobError, type AiJobRecord } from '../types.js';

/** How long a caller is asked to wait after a queue-full refusal. A guess would be worse than a
 *  round number: what it really says is "shortly", and Retry-After has no way to say that. */
const RETRY_AFTER_SECONDS = 30;

/** The share of ai.job_max_held_prompt_bytes one account may fill while others may want room. */
const ACCOUNT_SHARE = 0.5;

/** What a live job holds that takes memory. */
export interface HeldPrompt {
    job: Pick<AiJobRecord, 'id' | 'owner' | 'prompt' | 'system_prompt'>;
    prompt: string;
}

/** Refuse a start when the account, or the node, has as many jobs queued as it may. */
export function assertCountRoom(config: AimeatConfig, queuedForOwner: number, queuedInAll: number): void {
    if (queuedForOwner >= config.aiJobMaxQueuedPerOwner) {
        throw new AiJobError('AI_JOB_LIMIT_REACHED', 429,
            `You have ${queuedForOwner} jobs queued, which is this node's ceiling. Nothing is wrong with the node — something of yours is probably looping. Cancel what you do not need and start again.`);
    }
    if (queuedInAll >= config.aiJobMaxQueued) {
        throw new AiJobError('AI_JOB_QUEUE_FULL', 503,
            'This node is busy: its AI job queue is full. Try again shortly.', RETRY_AFTER_SECONDS);
    }
}

/** The memory a job's texts take in this process: the assembled prompt and the record's own two. */
export function promptMemory(prompt: string, job: Pick<AiJobRecord, 'prompt' | 'system_prompt'>): number {
    return 2 * (prompt.length + (job.prompt?.length ?? 0) + (job.system_prompt?.length ?? 0));
}

/**
 * Refuse a start whose prompt does not fit beside the prompts already held. `starting` holds the
 * prompts of starts that are past this check and not yet in the live map. `parentJob` is the job whose
 * on_done starts this one: it ends when its callback ends, so waiting for its room would stop the chain.
 * A start that holds no text (a transcription, an AI function) takes no room.
 */
export function assertPromptRoom(
    config: AimeatConfig, live: Iterable<HeldPrompt>, starting: StartPlaces, account: string, size: number, parentJob?: string,
): void {
    if (size === 0) return;
    const max = config.aiJobMaxHeldPromptBytes;
    let all = starting.count();
    let own = starting.count(account);
    for (const held of live) {
        if (held.job.id === parentJob) continue;
        const memory = promptMemory(held.prompt, held.job);
        all += memory;
        if (ownerGhiiOf(held.job.owner) === account) own += memory;
    }
    if (own > 0 && own + size > max * ACCOUNT_SHARE) {
        throw new AiJobError('AI_JOB_LIMIT_REACHED', 429,
            'The prompts of your unfinished AI jobs take as much memory as this node keeps for one account. Start this job again when one of them has finished, cancel one you do not need, or send a shorter prompt.',
            RETRY_AFTER_SECONDS);
    }
    if (all > 0 && all + size > max) {
        throw new AiJobError('AI_JOB_QUEUE_FULL', 503,
            'This node is busy: the prompts of its waiting AI jobs take all the memory it keeps for them. Try again shortly.', RETRY_AFTER_SECONDS);
    }
}
