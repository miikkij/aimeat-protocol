/**
 * @file src/services/ai-jobs/internal/on-done.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The callback: a finished job invokes ONE of its owner's own extension actions with
 *   `{ job_id, state, result_key }`, and that action reads the results and may start more jobs.
 *
 *   WHO MAY BE CALLED: only an extension installed by the JOB'S OWN OWNER, checked TWICE — once at
 *   enqueue (services/ai-jobs/service.ts) and again here at fire time. Twice rather than once
 *   because `installedBy` is decided at install, and a delete-and-reinstall by a different owner
 *   outlives the first check. The workflow `extension` step names this exact case in its own comment
 *   and checks it in both places for the same reason: pointing one at somebody else's extension is
 *   an unlimited standing call on their capability, their API keys and their quota. The fire-time
 *   check is not written here — it belongs to `runExtensionActionAsSystem`, which has refused a
 *   cross-owner extension since it was extracted, and which is the reason this file calls that
 *   function rather than the sandbox directly.
 *
 *   A BROKEN CHAIN IS A FAILURE, NOT A SUCCESS. If `on_done` cannot run — the extension was
 *   uninstalled, the action threw, or the next job it tried to start was refused — the parent job
 *   ends `failed`, and when the reason was one of the three enqueue refusals it also records
 *   `chain_stopped`. This is the whole lesson of the input_keys/keyPrefix defect fixed in
 *   engine-ai-step.ts v1.2.0 on 2026-08-30: a step went green while its downstream read the wrong
 *   data, and nothing anywhere said so. Green and wrong is the worst available outcome, and a
 *   half-finished chain reporting success is the same shape.
 *
 *   THE ANSWER TRAVELS WITH THE CALL. The answer lands in the owner's namespace, which the sandbox
 *   cannot read, so the input carries it as `result` when its JSON fits in ON_DONE_RESULT_MAX_BYTES.
 *   A larger one is left out and `result_too_large: true` says so; `ctx.ai.result(job_id)` reads it
 *   then, and at any later time (service.ts readResult).
 * @structure OnDoneOutcome · ON_DONE_RESULT_MAX_BYTES · onDoneResultFields(value) · fireOnDone(deps, job, value)
 * @usage const outcome = await fireOnDone({ storage, config, service, emailService }, job, value);
 * @version-history
 *   2026-12-27 — The extension runner comes from the node context, not from an import (folder boundaries).
 *   v1.2.1 -- 2026-12-22 -- The callback starts no next job for an account erased while it ran
 *     (security review portion 31).
 *   v1.2.0 -- 2026-10-22 -- The callback's ctx.ai is built from the run's reader: on an extension the
 *     owner set to read as its installer, the next job reads as that agent, so its answer cannot
 *     carry back a private record the run's ctx.files is refused (secaudit 2026-10, v75).
 *   v1.1.0 — 2026-10-18 — The input carries the answer as `result`, or `result_too_large: true` past
 *     64 kB. Before this, the action was told where the answer was and could not read it there.
 *   v1.0.0 — 2026-08-31 — Initial.
 *   v1.0.1 — 2026-09-26 — The job owner's account name comes from localAccountName (utils/gaii.ts), which keeps an identity of another node whole, so it never names the local namesake (secaudit 2026-09, F-1).
 */
import type { AimeatConfig } from '../../../config.js';
import type { Storage } from '../../../storage/interface.js';
import type { EmailService } from '../../email.js';
import { nodeContext } from '../../node/context.js';
import { localAccountName } from '../../../utils/gaii.js';
import { logger } from '../../../utils/logger.js';
import { watchAccount } from '../../ai/account-watch.js';
import { buildExtensionAi } from './ext-capability.js';
import type { AiJobRecord, AiJobChainStop, AiJobStarter } from '../types.js';

export interface OnDoneDeps {
    storage: Storage;
    config: AimeatConfig;
    service: AiJobStarter;
    emailService?: EmailService;
}

/**
 * What the callback did. `ok: false` fails the parent job; `chainStopped` is set only when the
 * reason was one of the three enqueue refusals, because "the queue was full" and "your action threw"
 * are different things to whoever reads the record afterwards.
 */
export type OnDoneOutcome =
    | { ok: true }
    | { ok: false; chainStopped?: AiJobChainStop; error: { code: string; message: string } };

/** The largest answer, as UTF-8 JSON, the on_done input carries. Most text answers are far below
 *  it; a larger one is read with ctx.ai.result rather than copied into the sandbox's input. */
export const ON_DONE_RESULT_MAX_BYTES = 64 * 1024;

/** The answer's fields of the on_done input: `result`, or `result_too_large` when it does not fit. */
export function onDoneResultFields(value: unknown): { result: unknown } | { result_too_large: true } {
    const json = JSON.stringify(value ?? null);
    return Buffer.byteLength(json, 'utf8') <= ON_DONE_RESULT_MAX_BYTES
        ? { result: value ?? null }
        : { result_too_large: true };
}

export async function fireOnDone(deps: OnDoneDeps, job: AiJobRecord, value: unknown): Promise<OnDoneOutcome> {
    const { storage, config, service, emailService } = deps;
    if (!job.on_done) return { ok: true };

    const ownerName = localAccountName(job.owner);
    const account = watchAccount(storage, job.owner);

    // Where a refusal of the NEXT job lands. Filled in by ctx.ai.start while the action is running,
    // read after it returns — an action may swallow the decision it was handed, and the chain still
    // stopped.
    let chainStopped: AiJobChainStop | undefined;

    try {
        // initializeServices provides the runner before the job service starts (services/node/context.ts).
        const runExtensionActionAsSystem = nodeContext().extensionRun;
        if (!runExtensionActionAsSystem) throw new Error('The node has not provided the extension runner.');
        await runExtensionActionAsSystem({ storage, config, emailService }, {
            extensionName: job.on_done.extension,
            actionId: job.on_done.action,
            input: { job_id: job.id, state: job.state, result_key: job.result_key, ...onDoneResultFields(value) },
            // The owner's own name rather than a machine's: this call acts in their name, on their
            // extension, with their key behind it, and naming them is more honest.
            callerGaii: job.owner,
            ownerName,
            storageOwnerGhii: job.owner,
            logLabel: `ai-job:${job.id.slice(0, 8)}`,
            producerKind: 'extension',
            producerRef: `${job.on_done.extension}/${job.on_done.action}`,
            // Built once the run knows who it reads as: when the owner set this extension to read as
            // the agent that wrote it, the next job reads as that agent too, as ctx.files does on the
            // same run (extension-system-run.ts unattendedExtensionReader). On the default setting
            // `narrowed` is undefined and the job reads with the owner's reach, as before.
            ai: (narrowed) => buildExtensionAi({
                service,
                extName: job.on_done!.extension,
                ownerGhii: job.owner,
                createdBy: job.owner,
                account,
                ...(narrowed ? { readAs: { principal: narrowed.gaii, owner: narrowed.owner, roles: [...narrowed.roles], scopes: [...narrowed.scopes] } } : {}),
                chain: {
                    parentJob: job.id,
                    parentDepth: job.chain_depth,
                    onRefused: (reason) => { chainStopped = reason; },
                },
            }),
        });
    } catch (err) {
        const message = (err as Error).message || 'the on_done action failed';
        logger.warn(`[ai-jobs] on_done failed for job ${job.id}`, {
            owner: job.owner, extension: job.on_done.extension, action: job.on_done.action, error: message,
        });
        return { ok: false, error: { code: 'AI_JOB_CALLBACK_FAILED', message } };
    }

    if (chainStopped) {
        return {
            ok: false,
            chainStopped,
            error: {
                code: 'AI_JOB_CHAIN_STOPPED',
                message: `The on_done action ran, but the job it tried to start next was refused (${chainStopped}). The chain did not finish.`,
            },
        };
    }

    return { ok: true };
}
