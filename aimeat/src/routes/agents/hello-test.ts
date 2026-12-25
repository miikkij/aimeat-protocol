/**
 * @file src/routes/agents/hello-test.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The capability test of the introduction over REST (services/onboarding/capability-test.ts).
 *   - POST /v1/agents/:name/hello-test            the agent itself takes the test (start, memory,
 *                                                 check, restricted, finish).
 *   - GET  /v1/agents/:name/capability-map        the latest map, for the agent or its owner; the open
 *                                                 run's data never leaves the node.
 *   - POST /v1/agents/:name/hello-test/request    the owner, or another of their agents holding
 *                                                 agent:write, asks the agent to take it: the agent
 *                                                 gets a task, which wakes it as any task does.
 *   The test is a recommendation, never a gate, and its level limits nothing by itself
 *   (decision-agentin-tunnukset-ja-hello-integraation-kyvykkyyskoe-viisi-l).
 * @version-history
 *   2026-12-25 — The request is open to the owner's other agents holding agent:write; the work is
 *     services/onboarding/capability-test-ask.ts (security review, item E1.3).
 *   v1.1.0 — 2026-12-13 — HELLO_TEST_TASK lives in the service, which closes a request that never
 *     started when the test finishes.
 *   v1.0.0 — 2026-12-13 — Initial (wish-hello-integraatio-uusiksi-k-sikirjat-taidot-ja-turvallinen-k).
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { success, error } from '../../middleware/envelope.js';
import { refuseNotYours } from '../../middleware/refusals.js';
import { requireAuth } from '../../auth/middleware.js';
import { requireScopeUnlessSelf } from '../../auth/self-or-scope.js';
import { refuseAnonymousPrincipal } from '../../auth/anonymous-principal.js';
import { callerOf } from '../../middleware/caller.js';
import { agentGaiiFromIdentifier, mayActOnAgent, resolveIdentity } from '../../utils/gaii.js';
import { validateBody } from '../../models/schemas.js';
import {
    startCapabilityTest, memoryProbe, checkCode, restrictedCall, finishCapabilityTest, publicCapabilityMap, wakeTaskGiver,
} from '../../services/onboarding/capability-test.js';
import { askForCapabilityTest } from '../../services/onboarding/capability-test-ask.js';

const HelloTestSchema = z.object({
    action: z.enum(['start', 'memory', 'check', 'restricted', 'finish']),
    code: z.string().max(40).optional(),
    answers: z.object({
        quiz: z.record(z.string(), z.string().max(300)).optional(),
        skill: z.string().max(120).optional(),
        scopes: z.array(z.string().max(80)).max(100).optional(),
        facts: z.record(z.string(), z.unknown()).optional(),
    }).optional(),
});

const STATUS: Record<string, number> = {
    AGENT_NOT_FOUND: 404, NO_TEST_RUNNING: 409, INVALID_INPUT: 400, PERMISSION_REQUIRED: 403, NOT_FOUND: 404,
};

export function agentHelloTestRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const deps = { storage };

    /** The agent the path names, when the caller may act on it; else the refusal is sent. */
    function targetOf(name: string, auth: Request['auth'], res: Response): string | null {
        const agentGaii = agentGaiiFromIdentifier(name, auth!.owner as string, config.nodeId);
        if (!mayActOnAgent(auth, agentGaii, config.nodeId)) {
            res.status(403).json(refuseNotYours(config, { thing: 'agent', action: 'use', listUrl: '/v1/agents' }));
            return null;
        }
        return agentGaii;
    }

    /* ── POST /v1/agents/:name/hello-test -- the agent takes its own test ── */
    router.post('/v1/agents/:name/hello-test', requireAuth(), refuseAnonymousPrincipal(),
        requireScopeUnlessSelf('agent:write', config.nodeId), validateBody(HelloTestSchema, config.nodeId),
        async (req, res) => {
            const agentGaii = targetOf(req.params.name as string, req.auth, res);
            if (!agentGaii) return;
            // Only the agent itself takes it: a test the owner fills in would measure the owner.
            if (resolveIdentity(req.auth!, config.nodeId) !== agentGaii) {
                res.status(403).json(error(config.nodeId, 'ACCESS_DENIED',
                    'Only the agent itself can take its capability test. You can ask the agent to take it.', 403, undefined,
                    [{ description: 'Ask the agent to take its capability test', method: 'POST', url: `/v1/agents/${req.params.name as string}/hello-test/request` }]));
                return;
            }
            const body = (req as typeof req & { validated: z.infer<typeof HelloTestSchema> }).validated;
            const out = body.action === 'start'
                ? await startCapabilityTest(deps, agentGaii, wakeTaskGiver({ storage, config }, agentGaii))
                : body.action === 'memory' ? await memoryProbe(deps, agentGaii)
                    : body.action === 'check' ? await checkCode(deps, agentGaii, { code: body.code })
                        : body.action === 'restricted' ? await restrictedCall(deps, agentGaii)
                            : await finishCapabilityTest(deps, agentGaii, body.answers ?? {});
            if (!out.ok) {
                res.status(STATUS[out.code] ?? 400).json(error(config.nodeId, out.code, out.message));
                return;
            }
            res.json(success(config.nodeId, out, [
                { description: 'Your capability map', method: 'GET', url: `/v1/agents/${req.params.name as string}/capability-map` },
            ]));
        });

    /* ── GET /v1/agents/:name/capability-map ── */
    router.get('/v1/agents/:name/capability-map', requireAuth(), requireScopeUnlessSelf('agent:read', config.nodeId), async (req, res) => {
        const agentGaii = targetOf(req.params.name as string, req.auth, res);
        if (!agentGaii) return;
        const agent = await storage.getAgent(agentGaii);
        if (!agent) { res.status(404).json(error(config.nodeId, 'NOT_FOUND', `Agent '${req.params.name as string}' not found`)); return; }
        res.json(success(config.nodeId, { map: publicCapabilityMap(agent) }));
    });

    /* ── POST /v1/agents/:name/hello-test/request -- the owner, or another of their agents, asks for a test ── */
    // The service refuses the agent itself, an app and another account's agent (services/onboarding/capability-test-ask.ts).
    router.post('/v1/agents/:name/hello-test/request', requireAuth(), refuseAnonymousPrincipal(),
        requireScopeUnlessSelf('agent:write', config.nodeId),
        async (req, res) => {
            const out = await askForCapabilityTest({ storage, config }, callerOf(req, config.nodeId, storage), req.params.name as string);
            if (!out.ok) { res.status(out.status).json(error(config.nodeId, out.code, out.message, out.status, out.details)); return; }
            res.status(201).json(success(config.nodeId, { task_id: out.taskId }, [
                { description: 'Its capability map', method: 'GET', url: `/v1/agents/${req.params.name as string}/capability-map` },
            ]));
        });

    return router;
}
