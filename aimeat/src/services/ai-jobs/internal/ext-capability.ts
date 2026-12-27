/**
 * @file src/services/ai-jobs/internal/ext-capability.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description `ctx.ai.start` and `ctx.ai.result` — the sandbox's entry point to a background
 *   model call, and the one way it reads the answer back from the owner's namespace.
 *
 *   WHAT MOVES OUT OF THE EXTENSION IS THE WAITING, NOT THE WORK. The sandbox is still the only
 *   place on this node that runs the owner's own branching server-side logic, and that does not
 *   change. But a model call can take twenty or thirty minutes, and a sandbox waiting that long
 *   holds a QuickJS runtime and an HTTP request for nothing. So the extension starts a job, gets an
 *   id back in milliseconds, and returns; the job runs on the node and, if the extension asked for
 *   it, calls one of the extension's own actions when it is done. The chain logic stays in the
 *   extension's code — there is no engine interpreting a graph.
 *
 *   WHOSE BUDGET: THE EXTENSION'S INSTALLER, NEVER THE CALLER. `ctx.buy` settled this question in
 *   the same context, in words that transfer exactly: billed to the extension's OWNER, because the
 *   caller has no relationship with the supplier and should not acquire one by using the app. The
 *   owner comes from `ctx.extension.owner`, resolved server-side from `ExtensionRecord.installedBy`,
 *   which nothing a caller sends can reach. An extension whose road does not know its record gets NO
 *   `ctx.ai` at all: there is no honest answer to who pays.
 *
 *   IT RETURNS A DECISION, NEVER A THROW. Also `ctx.buy`'s shape and its stated reason: the
 *   extension can degrade instead of dying when the queue is full or a chain has gone too deep.
 *
 *   WHOSE READ: THE OWNER'S, UNLESS THE OWNER NARROWED IT. A job reads its prompt_key, input_keys
 *   and audio_key across the owner scope. `readAs` hands the job the run's own read authority when
 *   that is narrower: the principal that wrote the code, on an unattended run the owner set to read
 *   as its installer (extension-system-run.ts) or on that principal's own invoke (attendedReadAs).
 *   A private record or file of the owner is then refused at the start, as ctx.files refuses it on
 *   the same run, and the answer can no longer carry it back through on_done or ctx.ai.result.
 * @structure buildExtensionAi(deps) → ExtensionCtx['ai'] · maybeExtensionAi(args) · attendedReadAs(author, caller)
 * @usage
 *   const ctx = buildExtensionCtx({ …, ai: buildExtensionAi({ service, extName: ext.name,
 *       ownerGhii, nodeId }) });
 * @version-history
 *   2026-12-22 -- A run whose installer's account was erased meanwhile starts no further job
 *     (`account`; security review portion 31).
 *   2026-12-15 -- The comment on the start's count names the extension's own bucket (u005 lead).
 *   v1.6.0 -- 2026-10-22 -- `readAs`: the jobs an extension starts read the owner scope as the run
 *     reads, when the owner narrowed it to the code's writer or the writer invokes its own extension;
 *     everyone else's jobs read with the owner's reach as before (secaudit 2026-10, v75).
 *   v1.5.0 — 2026-10-18 — `result(job_id)`: the answer of a job this extension started or is the
 *     `on_done` of, for its installer. Never throws, like `start`.
 *   v1.4.1 — 2026-10-06 — Only the first start in an on_done callback is exempt; the rest are counted
 *     (secaudit 2026-10 last items, F1).
 *   v1.4.0 — 2026-10-06 — `start` draws on the installer's AI call limit; only a chain's continuation
 *     passes `limit: 'exempt'` (secaudit 2026-10 follow-up, A5).
 *   v1.3.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     `start` passes `limit: 'exempt'`: an extension's start is the node's own work.
 *   v1.2.0 — 2026-09-28 — `start` passes on `role`, the AI role the job's call runs as.
 *   v1.1.0 — 2026-09-28 — System 2 plan, V5: `start` passes on `op`, `provider`, `audio_key`,
 *     `language` and `size`. A transcription reads the audio from the extension owner's storage,
 *     the namespace the job belongs to.
 *   v1.0.1 — 2026-09-05 — ExtensionCtx comes from extension-ctx-contract.ts, the leaf the runtime
 *     re-exports it from; a type import of the runtime itself is an edge the dependency cruiser
 *     counts.
 *   v1.0.0 — 2026-08-31 — Initial.
 */
import type { ExtensionCtx } from '../../extension-record/ctx-contract.js';
import { logger } from '../../../utils/logger.js';
import { ACCOUNT_GONE, type AccountWatch } from '../../ai/account-watch.js';
import { AiJobError } from '../types.js';
import type { AiJobStarter, AiJobChainStop, StartAiJobInput, AiJobStartedBy } from '../types.js';

export interface ExtensionAiDeps {
    service: AiJobStarter;
    /** The extension's name — becomes `app_id: ext:<name>`, so the spend shows up per app. */
    extName: string;
    /** The INSTALLER's GHII. Whose key pays and whose namespace holds the result. */
    ownerGhii: string;
    /** The principal recorded as having asked. Audit, not authority. */
    createdBy: string;
    /**
     * Who the jobs this run starts read the owner scope AS, when that is narrower than the owner:
     * the principal that wrote the extension's code (an agent or an ecosystem app), on an unattended
     * run the owner narrowed to it, or on that principal's own invoke. Absent, a job reads with the
     * owner's reach, as every extension's job always has. It decides only which records and files
     * the model is handed; who pays, where the answer lands and the chain are unchanged.
     */
    readAs?: AiJobStartedBy;
    /** The installer's account, watched from when the run started: no job for one erased meanwhile. */
    account?: AccountWatch;
    /** Present only when this run IS the continuation of a job: its id and depth, and where a
     *  refusal of the next job must be reported. */
    chain?: {
        parentJob: string;
        parentDepth: number;
        onRefused: (reason: AiJobChainStop) => void;
    };
}

/**
 * The live-call convenience: build `ctx.ai` for an ordinary action invocation, or answer `undefined`
 * when this node has no AI-job service running (a build with the routes not mounted, or a test).
 *
 * Deliberately not exported from index.ts's flat surface as "the way to get ctx.ai": every road that
 * calls it must already have the extension RECORD in hand, because `extOwner` is
 * `ExtensionRecord.installedBy` and nothing a caller sends may reach it.
 */
export function maybeExtensionAi(args: {
    service: AiJobStarter | null;
    extName: string;
    /** Bare owner name from the record's `installedBy`. */
    extOwner: string;
    nodeId: string;
    /** The principal that invoked the action, recorded for audit only. */
    createdBy: string;
    /** `ExtensionRecord.installedByPrincipal`: who wrote the extension's code. */
    installedByPrincipal?: string;
    /** The invoking caller's credential facts, for attendedReadAs. */
    caller?: { gaii: string; owner: string; roles: readonly string[]; scopes: readonly string[] };
    account?: AccountWatch;
}): ExtensionCtx['ai'] | undefined {
    if (!args.service) return undefined;
    const readAs = attendedReadAs(args.installedByPrincipal, args.caller);
    return buildExtensionAi({
        service: args.service,
        extName: args.extName,
        ownerGhii: `${args.extOwner}@${args.nodeId}`,
        createdBy: args.createdBy,
        ...(readAs ? { readAs } : {}),
        ...(args.account ? { account: args.account } : {}),
    });
}

/**
 * Who an invoked action's ctx.ai.start reads as. The principal that wrote the extension's code
 * (an agent or an ecosystem app, a name with `#`) invoking its own extension reads as itself, as its
 * ctx.files on the same run does: otherwise its code would read through a job what its own
 * GET /v1/memory/:key?owner_scope=true and POST /v1/ai/jobs are refused (secaudit 2026-10, v75).
 * Every other caller gets no narrowing, and the job reads with the installer's reach as before: the
 * owner in person, an app grant, another of the owner's agents calling an extension it did not
 * write (ruling 3: it must never read less than another account's caller), and another account
 * calling the owner's extension (ruling 2).
 */
export function attendedReadAs(
    installedByPrincipal: string | undefined,
    caller: { gaii: string; owner: string; roles: readonly string[]; scopes: readonly string[] } | undefined,
): AiJobStartedBy | undefined {
    const author = (installedByPrincipal ?? '').trim();
    if (!caller || !author.includes('#') || caller.gaii !== author) return undefined;
    return { principal: caller.gaii, owner: caller.owner, roles: [...caller.roles], scopes: [...caller.scopes] };
}

/** The three refusals that mean "the chain could not continue", as opposed to "that request was
 *  wrong". Only these are reported back to the parent job. */
const CHAIN_STOPS: Record<string, AiJobChainStop> = {
    AI_JOB_QUEUE_FULL: 'queue_full',
    AI_JOB_LIMIT_REACHED: 'owner_limit',
    AI_JOB_CHAIN_TOO_DEEP: 'chain_too_deep',
};

export function buildExtensionAi(deps: ExtensionAiDeps): NonNullable<ExtensionCtx['ai']> {
    const { service, extName, ownerGhii, createdBy, chain, readAs } = deps;
    // One callback continues its chain once. The first start in it is exempt; every further start
    // is counted, so one counted start cannot fan out to F + F^2 + ... jobs over the chain's depth
    // (secaudit 2026-10 last items, F1). Taken before the await, so starts made together share it.
    let continuationLeft = chain !== undefined;

    return {
        start: async (opts) => {
            const exempt = continuationLeft;
            continuationLeft = false;
            const input: StartAiJobInput = {
                ...(typeof opts?.prompt === 'string' ? { prompt: opts.prompt } : {}),
                ...(typeof opts?.prompt_key === 'string' ? { prompt_key: opts.prompt_key } : {}),
                ...(Array.isArray(opts?.input_keys) ? { input_keys: opts.input_keys.filter(k => typeof k === 'string') } : {}),
                result_key: String(opts?.result_key ?? ''),
                ...(opts?.result_visibility ? { result_visibility: opts.result_visibility } : {}),
                ...(typeof opts?.model === 'string' ? { model: opts.model } : {}),
                ...(typeof opts?.system_prompt === 'string' ? { system_prompt: opts.system_prompt } : {}),
                ...(opts?.json ? { json: true } : {}),
                // Per app, so the existing charts and the existing per-app quota already cover it.
                app_id: `ext:${extName}`,
                ...(opts?.on_done ? { on_done: { extension: String(opts.on_done.extension), action: String(opts.on_done.action) } } : {}),
                // The fields of POST /v1/ai/jobs, passed on as strings; the start refuses an op it
                // does not know and a field that does not go with the op (op.ts).
                ...(opts?.op !== undefined ? { op: String(opts.op) } : {}),
                ...(typeof opts?.provider === 'string' ? { provider: opts.provider } : {}),
                // As given: the start refuses a role that is not a string of 1 to 300 characters (op.ts).
                ...(opts?.role !== undefined ? { role: opts.role } : {}),
                ...(typeof opts?.audio_key === 'string' ? { audio_key: opts.audio_key } : {}),
                ...(typeof opts?.language === 'string' ? { language: opts.language } : {}),
                ...(typeof opts?.size === 'string' ? { size: opts.size } : {}),
            };

            if (await deps.account?.gone()) {
                return { ok: false, code: ACCOUNT_GONE, message: 'The account that installed this extension was removed, so no job was started.' };
            }
            try {
                const started = await service.startJob(input, {
                    ownerGhii,
                    createdBy,
                    extension: extName,
                    // Narrower than the owner only where the owner chose it or the code's writer
                    // runs it (readAs above); a refused input comes back as a decision, below.
                    ...(readAs ? { readAs } : {}),
                    // Counted in the bucket of this extension and the calling account
                    // (services/account/limits.ts takeExtensionAiCallOnNode), paid by the installer:
                    // an action is a request anyone the extension admits can make, so its start is
                    // counted, but never in the installer's own allowance. A refusal comes back as a decision the
                    // extension can degrade on. The start that continues a chain is exempt: the chain's
                    // first start was counted, as a job's run is not counted again (run-op.ts). Every
                    // start in a callback stays in the chain, so the depth bound holds for all of them.
                    ...(exempt ? { limit: 'exempt' as const } : {}),
                    ...(chain ? { parentJob: chain.parentJob, chainDepth: chain.parentDepth + 1, onRefused: chain.onRefused } : {}),
                });
                return { ok: true, job_id: started.job_id, queue_position: started.queue_position };
            } catch (err) {
                // A continuation the node refused started nothing, so the callback keeps it.
                if (exempt) continuationLeft = true;
                if (err instanceof AiJobError) {
                    // A refusal the PARENT has to know about. The extension is told too, so it can
                    // degrade, but the parent job is what decides whether the chain was completed —
                    // and a chain that stopped here is not a success. See on-done.ts.
                    const stop = CHAIN_STOPS[err.code];
                    if (stop && chain) chain.onRefused(stop);
                    return {
                        ok: false, code: err.code, message: err.message,
                        ...(err.retryAfterSeconds !== undefined ? { retry_after_s: err.retryAfterSeconds } : {}),
                    };
                }
                logger.warn(`[ext:${extName}] ctx.ai.start failed`, { error: String(err) });
                return { ok: false, code: 'AI_JOB_START_FAILED', message: (err as Error).message };
            }
        },
        // The installer's job only: `ownerGhii` is the installer, resolved server-side, and the
        // service checks that this extension is named on the job.
        result: async (jobId) => {
            try {
                return await service.readResult(ownerGhii, typeof jobId === 'string' ? jobId : '', extName);
            } catch (err) {
                logger.warn(`[ext:${extName}] ctx.ai.result failed`, { error: String(err) });
                return { ok: false, code: 'AI_JOB_RESULT_FAILED', message: (err as Error).message };
            }
        },
    };
}
