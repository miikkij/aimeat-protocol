/**
 * @file src/routes/ai-jobs.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The four doors onto a background AI job: start one, list them, read one, stop one.
 *
 *   A START IS 202 AND RETURNS BEFORE THE WORK DOES. Nothing in this design ever holds an HTTP
 *   request for the duration of a model call — that is the whole reason the feature exists, since a
 *   generation can take twenty or thirty minutes and every other path on this node holds a request
 *   or a sandbox open for the wait.
 *
 *   NONE OF THESE HANDLERS DOES THE WORK. Each calls the same service function the MCP tools call
 *   (services/ai-jobs/), so the scope check, the validation, the queue and the provenance happen
 *   where they were written once. A route that reached storage directly would be a second
 *   implementation, and the same defect has already been fixed three separate times inside one MCP
 *   tool because two surfaces each had their own.
 *
 *   ALL FOUR ASK `assertAiUseAllowed` (auth/ai-gate.ts:35-52), WHICH IS THE GATE `/v1/ai/complete`
 *   ASKS. It is the same money — the owner's own provider key, their daily budget, their per-app
 *   quota — so it has to be the same door, and naming the same WORD is not enough to make it one:
 *   these four stated `ai:use` as `requireScope` middleware for one commit, which is a second way of
 *   asking the same question, and the two ways disagreed about `ai:*`.
 *
 *   ASKING, RATHER THAN RESTATING, IS WHY THESE ROUTES ARE STILL RIGHT. The rule they depend on
 *   CHANGED underneath them: `assertAiUseAllowed` used to spell the scope test out by hand and now
 *   asks `scopeIsCovered` (utils/scope-coverage.ts:185), so `ai:use` covers the domain wildcard
 *   where it did not before. Not a line here moved, and every door that spends AI money moved
 *   together. That is the whole property — what `ai:use` covers is ONE rule in ONE place, and the
 *   next change to it (making AI spend wildcard-proof is one line in SCOPES_OUTSIDE_WILDCARD,
 *   utils/scope-coverage.ts:169) reaches these four without anybody walking the doors one by one and
 *   getting three of the four.
 *
 *   `check:route-scopes` cannot see a call inside a handler, so the four routes carry an entry in
 *   security/route-scope-exemptions.json naming this gate — exactly as /v1/ai/complete,
 *   /v1/ai/transcribe and /v1/ai/available already do. Cases 16, 16b and 16c of
 *   test/e2e-ai-jobs.ts hold these doors level with /v1/ai/complete from the outside, because an
 *   exemption entry is a claim and a route can quietly stop asking.
 *
 *   WHOSE JOB IS WHOSE. Every read resolves under `resolveIdentity(req.auth!, config.nodeId)` and
 *   never a client-supplied id, so a stranger asking after somebody else's job simply finds nothing.
 *   That is a 404 rather than a 403 on purpose: whose jobs exist is not a stranger's business, and a
 *   403 would answer that question.
 *
 *   `owner_scope: true` ON A START stores the job under the account's GHII, where the node MCP tools
 *   store every job, with the agent as `created_by`: the answer lands in the owner's namespace and a
 *   transcription reads the owner's audio. The CLI dispatch and the connector MCP send it, so all three
 *   tool surfaces store a job in one place. Without it a job stays under the caller's own identity, as
 *   it always did. The three reads reach both places (services/ai-jobs/reach.ts), and a caller that
 *   reads as the owner also reaches the namespaces of the account's agents.
 * @structure aiJobsRouter(config, storage, service)
 * @usage app.use(aiJobsRouter(config, storage, aiJobService));
 * @version-history
 *   v1.7.1 — 2026-12-22 — A refusal of an AI function carries its details, as the invoke route answers them (security review portion 33, C1).
 *   v1.7.0 — 2026-12-15 — POST /v1/ai/jobs takes `owner_scope`: an agent's job is stored under the
 *     account's GHII as the node MCP tools store it. List, get and cancel read through
 *     services/ai-jobs/reach.ts: the account's GHII with the MCP tools' viewer, the caller's own
 *     namespace, and for an owner-reader the account's agents' namespaces. The owner read 404 on a
 *     job the CLI had started for their agent.
 *   v1.6.0 — 2026-12-12 — POST /v1/ai/jobs takes `function: { id, version?, input }`: the job runs an AI function (AI functions phase 1).
 *   v1.5.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     POST /v1/ai/jobs has no path limiter: startJob counts, as it does for aimeat_ai_job_start.
 *   v1.4.0 — 2026-09-29 — POST /v1/ai/jobs records who started the job (identity, account, roles,
 *     scopes and the PAT mark of the verified credential), so the job reads its inputs as that caller
 *     (TARGET-082 V4).
 *   v1.3.0 — 2026-09-28 — POST /v1/ai/jobs takes `role`, the AI role the job's call runs as; the
 *     service refuses one that is not a string of 1 to 300 characters (op.ts).
 *   v1.2.0 — 2026-09-28 — System 2 plan, V5: POST /v1/ai/jobs takes `op` (text, image, transcribe),
 *     `provider`, `audio_key` and `language` for a transcription, and `size` for an image. The route
 *     passes them on; the service refuses a field that does not apply to the op, before it writes.
 *   v1.1.1 — 2026-09-05 — `created_by` is the resolved principal, not the raw `sub`: on an owner
 *     session the two differ (bare name against GHII), and the identity ratchet main grew while
 *     this branch waited refuses a route that reads `sub` and never resolves it.
 *   v1.1.0 — 2026-08-31 — The four doors ask assertAiUseAllowed instead of stating `ai:use` as
 *     requireScope middleware. Two ways of asking one question is one way too many: they disagreed
 *     about `ai:*` on the same key and the same budget. Asking the shared function is what has since
 *     kept these routes correct without being edited — the gate was changed to consult
 *     scope-coverage.ts and `ai:use` widened underneath them, and they inherited it.
 *   v1.0.0 — 2026-08-31 — Initial.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth } from '../auth/middleware.js';
import { assertAiUseAllowed } from '../auth/ai-gate.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { AiJobError } from '../services/ai-jobs/index.js';
import { startedByOf } from '../services/ai-jobs/starter.js';
import type { AiJobService } from '../services/ai-jobs/index.js';
import type { AiJobState } from '../services/ai-jobs/types.js';
import { callerOf } from '../middleware/caller.js';
import { aiJobReachOf, cancelJobInReach, getJobInReach, listJobsInReach } from '../services/ai-jobs/reach.js';

export function aiJobsRouter(config: AimeatConfig, storage: Storage, service: AiJobService): Router {
    const router = Router();
    const resolve = (req: Request) => resolveIdentity(req.auth!, config.nodeId);
    /** The job namespaces this caller's reads reach (services/ai-jobs/reach.ts). */
    const reachOf = (req: Request) => aiJobReachOf(storage, callerOf(req, config.nodeId, storage));
    // No path limiter: startJob counts the account's AI call limit (services/account/limits.ts),
    // which aimeat_ai_job_start shares, and answers AiJobError RATE_LIMITED with a Retry-After.

    /** One place the four refusals become a status, a code and a Retry-After. */
    const fail = (res: Response, e: unknown): Response => {
        if (e instanceof AiJobError) {
            if (e.retryAfterSeconds !== undefined) res.set('Retry-After', String(e.retryAfterSeconds));
            return res.status(e.status).json(error(config.nodeId, e.code, e.message, undefined, e.details));
        }
        return res.status(500).json(error(config.nodeId, 'AI_JOB_FAILED', (e as Error).message));
    };

    // ── POST /v1/ai/jobs ──
    router.post('/v1/ai/jobs',
        requireAuth(),
        async (req: Request, res: Response) => {
            if (!assertAiUseAllowed(req, res, config.nodeId)) return;
            const body = req.body as {
                prompt?: string; prompt_key?: string; input_keys?: string[];
                result_key?: string; result_visibility?: 'private' | 'owner' | 'public';
                model?: string; system_prompt?: string; json?: boolean; app_id?: string;
                on_done?: { extension?: string; action?: string };
                op?: string; provider?: string; audio_key?: string; language?: string; size?: string;
                role?: unknown;
                function?: { id?: unknown; version?: unknown; input?: unknown };
                owner_scope?: unknown;
            };

            // `owner_scope`: the job goes under the account's GHII, as the node MCP tools store it. For
            // the owner in person that is their own namespace already; an app, an ecosystem app or a
            // visitor acts for no account here, so the field is refused rather than ignored.
            if (body.owner_scope !== undefined && typeof body.owner_scope !== 'boolean') {
                return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'owner_scope must be true or false.'));
            }
            const caller = callerOf(req, config.nodeId, storage);
            if (body.owner_scope === true && (caller.visitor || caller.anonymous || (caller.kind !== 'agent' && caller.kind !== 'owner'))) {
                return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'owner_scope is for a person and their own agents.'));
            }
            const jobOwner = body.owner_scope === true ? caller.ownerGhii : resolve(req);

            if (body.input_keys !== undefined
                && (!Array.isArray(body.input_keys) || body.input_keys.some(k => typeof k !== 'string'))) {
                return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'input_keys must be an array of key strings.'));
            }
            if (body.result_visibility !== undefined
                && !['private', 'owner', 'public'].includes(body.result_visibility)) {
                return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'result_visibility must be private, owner or public.'));
            }
            if (body.on_done !== undefined
                && (!body.on_done || typeof body.on_done.extension !== 'string' || typeof body.on_done.action !== 'string')) {
                return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'on_done must be { extension, action }.'));
            }

            try {
                const started = await service.startJob({
                    // An AI function in place of a prompt, as given: op.ts and services/ai-functions/job.ts check it.
                    ...(body.function !== undefined ? { function: body.function } : {}),
                    ...(body.prompt !== undefined ? { prompt: String(body.prompt) } : {}),
                    ...(body.prompt_key !== undefined ? { prompt_key: String(body.prompt_key) } : {}),
                    ...(body.input_keys ? { input_keys: body.input_keys } : {}),
                    result_key: body.result_key as string,
                    ...(body.result_visibility ? { result_visibility: body.result_visibility } : {}),
                    ...(body.model !== undefined ? { model: String(body.model) } : {}),
                    ...(body.system_prompt !== undefined ? { system_prompt: String(body.system_prompt) } : {}),
                    ...(body.json ? { json: true } : {}),
                    ...(body.app_id !== undefined ? { app_id: String(body.app_id) } : {}),
                    ...(body.on_done ? { on_done: { extension: body.on_done.extension as string, action: body.on_done.action as string } } : {}),
                    // Passed on as strings; the service checks the op and which fields go with it
                    // (services/ai-record/op.ts), so every code path refuses the same combinations.
                    ...(body.op !== undefined ? { op: String(body.op) } : {}),
                    ...(body.provider !== undefined ? { provider: String(body.provider) } : {}),
                    // As given, not String()ed: op.ts refuses a role that is not a string of 1 to 300.
                    ...(body.role !== undefined ? { role: body.role as string } : {}),
                    ...(body.audio_key !== undefined ? { audio_key: String(body.audio_key) } : {}),
                    ...(body.language !== undefined ? { language: String(body.language) } : {}),
                    ...(body.size !== undefined ? { size: String(body.size) } : {}),
                }, {
                    // Never from the body. `owner` decides whose key pays and whose namespace the
                    // answer lands in; `created_by` is the audit trail and carries no authority.
                    // Both are the RESOLVED principal: an agent's GAII as it is, an owner session's
                    // bare name turned into their GHII, so the trail names the same identity every
                    // other record on this node names (and the MCP door writes the agent's GAII).
                    // With owner_scope the job's owner is the account's GHII, as on the node MCP.
                    ownerGhii: jobOwner,
                    createdBy: resolve(req),
                    // The verified credential's facts, so the job reads its inputs as this caller
                    // (services/ai-jobs/starter.ts). Never from the body; grants the job nothing.
                    startedBy: startedByOf(req.auth!, resolve(req)),
                });

                // 202, not 200: accepted, not finished.
                return res.status(202).json(success(config.nodeId, started, [
                    { description: 'Check on it', method: 'GET', url: `/v1/ai/jobs/${started.job_id}` },
                    { description: 'Stop it', method: 'POST', url: `/v1/ai/jobs/${started.job_id}/cancel` },
                ]));
            } catch (e) {
                return fail(res, e);
            }
        });

    // ── GET /v1/ai/jobs ──
    router.get('/v1/ai/jobs',
        requireAuth(),
        async (req: Request, res: Response) => {
            if (!assertAiUseAllowed(req, res, config.nodeId)) return;
            const stateParam = typeof req.query.state === 'string' ? req.query.state : undefined;
            const allowed = ['queued', 'running', 'done', 'failed', 'cancelled', 'live', 'all'];
            if (stateParam && !allowed.includes(stateParam)) {
                return res.status(400).json(error(config.nodeId, 'INVALID_QUERY',
                    `state must be one of ${allowed.join(', ')}.`));
            }
            const limit = typeof req.query.limit === 'string' ? parseInt(req.query.limit, 10) : undefined;

            try {
                const jobs = await listJobsInReach(service, await reachOf(req), {
                    ...(stateParam ? { state: stateParam as AiJobState | 'live' | 'all' } : {}),
                    ...(Number.isFinite(limit) ? { limit: limit as number } : {}),
                });
                return res.json(success(config.nodeId, { jobs, count: jobs.length }));
            } catch (e) {
                return fail(res, e);
            }
        });

    // ── GET /v1/ai/jobs/:id ──
    router.get('/v1/ai/jobs/:id',
        requireAuth(),
        async (req: Request, res: Response) => {
            if (!assertAiUseAllowed(req, res, config.nodeId)) return;
            try {
                const job = await getJobInReach(service, await reachOf(req), req.params.id as string);
                // 404 and not 403 on another owner's id: see the file header.
                if (!job) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such job.'));
                return res.json(success(config.nodeId, job));
            } catch (e) {
                return fail(res, e);
            }
        });

    // ── POST /v1/ai/jobs/:id/cancel ──
    router.post('/v1/ai/jobs/:id/cancel',
        requireAuth(),
        async (req: Request, res: Response) => {
            if (!assertAiUseAllowed(req, res, config.nodeId)) return;
            try {
                const job = await cancelJobInReach(service, await reachOf(req), req.params.id as string);
                return res.json(success(config.nodeId, job));
            } catch (e) {
                return fail(res, e);
            }
        });

    return router;
}
