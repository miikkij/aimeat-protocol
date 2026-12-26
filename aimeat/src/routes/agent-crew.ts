/**
 * @file agent-crew.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The Crew tab's routes: a JSON crew definition for one of the caller's agents — read,
 *   draft, validate, try, publish, restore. Every handler is a thin door onto services/crews/ops.ts,
 *   which the MCP tools (mcp/agent-crew.ts) call as well, so a chat session and the tab cannot
 *   drift. The node stores and versions the definition and never judges it: validation and the
 *   trial run are asked of the agent's OWN runtime over the connector tunnel (one validator,
 *   crewaimeat validate_crew_doc), and a trial leaves nothing behind.
 *
 *   Who may: an owner session for any of their agents; an agent session for itself and its
 *   same-owner siblings; an ecosystem app of the same account, which is consented like an agent
 *   (CLAUDE.md, Identity). Each holds memory:read to read and memory:write for validate, try, draft,
 *   publish and restore (the definition IS a memory record in the agent's namespace, and validate
 *   and try are steps of a publish). The account is the target agent's owner
 *   (services/crews/ops.ts resolveCrewAgent). An app grant is refused for writes and runs inside
 *   the service.
 * @structure
 *   - GET    /v1/agents/:name/crew            everything the tab shows, in one read (+ `online`)
 *   - PUT    /v1/agents/:name/crew/draft      save unpublished edits
 *   - DELETE /v1/agents/:name/crew/draft      discard them
 *   - POST   /v1/agents/:name/crew/validate   ask the runtime; returns its error list verbatim
 *   - POST   /v1/agents/:name/crew/try        start one trial run (202 + id); GET .../try/:id polls it
 *   - POST   /v1/agents/:name/crew/publish    validate on the runtime, then write revision N+1
 *   - POST   /v1/agents/:name/crew/seed       a FIRST definition, validated by a sibling if needed
 *   - POST   /v1/agents/:name/crew/restore    republish a kept revision through the same gate
 *   - GET    /v1/agents/:name/crew/llm        the model choice that applies now, for the runtime
 * @usage app.use(agentCrewRouter(config, storage));
 * @version-history
 *   2026-12-16 — The header names the ecosystem app of the account among who may, as the service
 *     admits it; no behaviour changed (security review portion 20, coherence remark 12).
 *   2026-10-25 — PUT .../crew/llm and PUT /v1/agents/llm-default answer 202 with `approval_request`
 *     when an app names a model's own address: the owner allows it first (secaudit2026oct22).
 *   2026-10-15 — PUT .../crew/llm and PUT /v1/agents/llm-default answer with `warning` when the
 *     owner's model policy leaves the chosen model out (feature-list audit #82).
 *   v1.4.0 — 2026-10-11 — The publish, restore and seed answers carry `warnings`.
 *   v1.3.1 — 2026-10-10 — `:name` is read as Express 5 decoded it; the second decode threw a URIError
 *     (500) on `%25zz` (secaudit 2026-10-10 I0).
 *   2026-10-05 — The crew caller is the request's CallerContext (middleware/caller.ts; secaudit 2026-10, C9).
 *   v1.3.0 — 2026-10-02 — GET .../crew/llm: the choice that applies to the agent's crew now, with
 *     thinking through the node as the default for an agent holding ai:use when the node can pay.
 *   v1.2.0 — 2026-09-01 — POST .../crew/seed. An agent the basic-agents button just created has no
 *     runtime, and what it would load is the definition being published, so publish answers
 *     AGENT_OFFLINE forever and crew-forge cannot give it anything to be. Seed refuses an agent
 *     that already has a definition, so it can only ever add a first one; that is what makes a
 *     sibling's verdict acceptable, and the sibling is recorded on the envelope.
 *   v1.1.0 — 2026-08-28 — The logic moved to services/crew-ops.ts so the MCP tools share it. Agents of
 *     the same owner may now read, validate, try and (with memory:write) draft, publish and restore,
 *     the way tags and mode already work: a chat session is an agent principal, and building an
 *     agent from chat needs this door open to it. requireOwnerPrincipal is gone from here; an app
 *     grant is still refused for writes, in the service.
 *   v1.0.0 — 2026-08-28 — Initial (JSON-agent Crew tab, node side).
 */
import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { success, error } from '../middleware/envelope.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { requireScopeUnlessSelf } from '../auth/self-or-scope.js';
import { validateBody } from '../models/schemas.js';
import { callerOf as requestCaller } from '../middleware/caller.js';
import {
  crewState, crewValidate, crewTryStart, crewTryPoll, crewDraftSave, crewDraftDiscard, crewPublish, crewRestore, crewSeed, crewData,
  resolveCrewAgent, type CrewCaller, type CrewRefusal,
} from '../services/crews/ops.js';
import { crewMenu, writeLlmChoice, effectiveLlmChoice } from '../services/crews/menu.js';
import { requesterOf } from '../services/publish-requests/ask.js';

/** A crew definition as the request carries it. Shape only; the rules are the runtime's. */
const DocSchema = z.record(z.string(), z.unknown());
const DraftBody = z.object({ doc: DocSchema });
const ValidateBody = z.object({ doc: DocSchema });
const TryBody = z.object({ doc: DocSchema, prompt: z.string().min(1).max(20_000) });
const PublishBody = z.object({ doc: DocSchema });
const SeedBody = z.object({ doc: DocSchema, validate_with: z.string().min(1).max(200).optional() });
const RestoreBody = z.object({ revision: z.number().int().positive() });
// A model choice, or null to clear it. The SHAPES are checked in the service, which is also what
// the MCP door calls, so a browser and a chat cannot disagree about what a choice is.
const LlmBody = z.object({ choice: z.record(z.string(), z.unknown()).nullable().optional() });

export function agentCrewRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const deps = { storage, config };

  // The request's caller (middleware/caller.ts, secaudit 2026-10, C9), in the shape the crew service takes.
  const callerOf = (req: Request, pipeline: string): CrewCaller => ({ ...requestCaller(req, config.nodeId, storage).principalView, pipeline });
  // Express 5 has already decoded `:name`. A second decode threw a URIError (500) on `%25zz`, and it
  // must match requireScopeUnlessSelf, which reads the parameter the same way (secaudit 2026-10-10 I0).
  const name = (req: Request) => req.params.name as string;
  const refuse = (res: Response, r: CrewRefusal) => { res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status, r.details)); };
  /** The app that asks, when its model choice waits for the owner (services/crews/internal/model-ask.ts). */
  const askerOf = (req: Request) => requesterOf(deps, requestCaller(req, config.nodeId, storage), req.auth?.app);
  /**
   * A model choice's answer. `warning`: the owner's model policy leaves this model out; the choice is
   * saved anyway. `approval_request`: an app named the model's address, so the owner allows it first
   * and nothing changed yet (202).
   */
  const answerChoice = (res: Response, out: Extract<Awaited<ReturnType<typeof writeLlmChoice>>, { ok: true }>) => {
    res.status(out.approval_request ? 202 : 200).json(success(config.nodeId, {
      key: out.key, cleared: out.cleared,
      ...(out.warning ? { warning: out.warning } : {}),
      ...(out.approval_request ? { approval_request: out.approval_request } : {}),
      ...(out.warnings ? { warnings: out.warnings } : {}),
    }));
  };

  // GET /v1/agents/:name/crew — the live definition, the draft, the kept revisions, what the
  // runtime last loaded, and whether the agent is on the tunnel right now.
  router.get('/v1/agents/:name/crew', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const out = await crewState(deps, callerOf(req, 'rest.agent-crew.get'), name(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, crewData(out)));
  });

  // PUT /v1/agents/:name/crew/draft — save edits without judging them.
  router.put('/v1/agents/:name/crew/draft', requireAuth(), requireScope('memory:write'), validateBody(DraftBody, config.nodeId), async (req, res) => {
    const out = await crewDraftSave(deps, callerOf(req, 'rest.agent-crew.draft'), name(req), req.body.doc);
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { saved: true, savedAt: out.savedAt }));
  });

  router.delete('/v1/agents/:name/crew/draft', requireAuth(), requireScope('memory:write'), async (req, res) => {
    const out = await crewDraftDiscard(deps, callerOf(req, 'rest.agent-crew.draft'), name(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { discarded: out.discarded }));
  });

  // POST /v1/agents/:name/crew/validate — the runtime's verdict, verbatim. Nothing is stored.
  // Validate and try change nothing, but they are only ever steps of a publish and they drive the
  // agent's runtime; they take the publish scope, as the MCP scope table says.
  router.post('/v1/agents/:name/crew/validate', requireAuth(), requireScope('memory:write'), validateBody(ValidateBody, config.nodeId), async (req, res) => {
    const out = await crewValidate(deps, callerOf(req, 'rest.agent-crew.validate'), name(req), req.body.doc);
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { valid: out.valid, errors: out.errors }));
  });

  // POST /v1/agents/:name/crew/try — start ONE trial run on the runtime. The answer can take
  // minutes (a model is called), so the request returns at once and the client polls.
  router.post('/v1/agents/:name/crew/try', requireAuth(), requireScope('memory:write'), validateBody(TryBody, config.nodeId), async (req, res) => {
    const agentName = name(req);
    const out = await crewTryStart(deps, callerOf(req, 'rest.agent-crew.try'), agentName, req.body.doc, req.body.prompt);
    if (!out.ok) return refuse(res, out);
    res.status(202).json(success(config.nodeId, { try_id: out.try_id, status: out.status, started_at: out.started_at, timeout_ms: out.timeout_ms },
      [{ description: 'Poll the trial', method: 'GET', url: `/v1/agents/${encodeURIComponent(agentName)}/crew/try/${out.try_id}` }]));
  });

  router.get('/v1/agents/:name/crew/try/:id', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const out = await crewTryPoll(deps, callerOf(req, 'rest.agent-crew.try'), name(req), req.params.id as string);
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, crewData(out)));
  });

  // POST /v1/agents/:name/crew/publish — becomes the live definition the runtime reloads.
  router.post('/v1/agents/:name/crew/publish', requireAuth(), requireScope('memory:write'), validateBody(PublishBody, config.nodeId), async (req, res) => {
    const out = await crewPublish(deps, callerOf(req, 'rest.agent-crew.publish'), name(req), req.body.doc);
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { published: true, revision: out.revision, publishedAt: out.publishedAt, key: out.key, warnings: out.warnings }));
  });

  // POST /v1/agents/:name/crew/seed — the FIRST definition for an agent that has none, validated
  // by a sibling when the agent itself has no runtime yet. Refuses an agent that already has one,
  // so it can only ever add a first definition and never replace one. See crewSeed().
  router.post('/v1/agents/:name/crew/seed', requireAuth(), requireScope('memory:write'), validateBody(SeedBody, config.nodeId), async (req, res) => {
    const out = await crewSeed(deps, callerOf(req, 'rest.agent-crew.seed'), name(req), req.body.doc, req.body.validate_with);
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { seeded: true, revision: out.revision, publishedAt: out.publishedAt, key: out.key, validated_by: out.validatedBy, warnings: out.warnings }));
  });

  // POST /v1/agents/:name/crew/restore — a kept revision goes back through the same gate.
  router.post('/v1/agents/:name/crew/restore', requireAuth(), requireScope('memory:write'), validateBody(RestoreBody, config.nodeId), async (req, res) => {
    const out = await crewRestore(deps, callerOf(req, 'rest.agent-crew.restore'), name(req), req.body.revision);
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, { published: true, revision: out.revision, publishedAt: out.publishedAt, key: out.key, warnings: out.warnings }));
  });

  // GET /v1/agents/:name/crew/menu — what this agent's RUNTIME offers (tool names, model profiles
  // and models) plus the model choice in force for it. Asked rather than copied: the served list
  // this node carries drifted two tools behind crewaimeat's TOOL_REGISTRY, and a list you do not own
  // can only ever be behind. Falls back to the catalogue the runtime published at its last start.
  router.get('/v1/agents/:name/crew/menu', requireAuth(), requireScope('memory:read'), async (req, res) => {
    const out = await crewMenu(deps, callerOf(req, 'rest.agent-crew.menu'), name(req));
    if (!out.ok) return refuse(res, out);
    res.json(success(config.nodeId, out.menu));
  });

  // GET /v1/agents/:name/crew/llm — the choice that applies to this agent's crew now, for the
  // runtime: its own, the owner's default, this node (ai:use and a key to pay), or null for the
  // machine's own providers (services/crews/menu.ts effectiveLlmChoice). A route rather than two memory
  // reads, because the answer depends on the agent's permissions and on whether the node can pay,
  // which no record holds. The agent itself reads its own with no word, as with its own tags (Jouni,
  // 2026-10-02): a crew agent may hold ai:use and nothing else.
  router.get('/v1/agents/:name/crew/llm', requireAuth(), requireScopeUnlessSelf('memory:read', config.nodeId), async (req, res) => {
    const target = await resolveCrewAgent(deps, callerOf(req, 'rest.agent-crew.llm-read'), name(req));
    if (!target.ok) return refuse(res, target);
    res.json(success(config.nodeId, await effectiveLlmChoice(deps, target.agent)));
  });

  // PUT /v1/agents/:name/crew/llm — which model this ONE agent thinks with. Body: the choice, or
  // `{ choice: null }` to clear it and fall back to the owner's default.
  router.put('/v1/agents/:name/crew/llm', requireAuth(), requireScope('memory:write'), validateBody(LlmBody, config.nodeId), async (req, res) => {
    const target = await resolveCrewAgent(deps, callerOf(req, 'rest.agent-crew.llm'), name(req));
    if (!target.ok) return refuse(res, target);
    const out = await writeLlmChoice(deps, callerOf(req, 'rest.agent-crew.llm'), target.agent.name, req.body.choice ?? null, askerOf(req));
    if (!out.ok) return refuse(res, out);
    answerChoice(res, out);
  });

  // PUT /v1/agents/llm-default — the same choice, for every agent this owner has. A literal path, so
  // it is registered here rather than under `:name`, which would read "llm-default" as an agent.
  router.put('/v1/agents/llm-default', requireAuth(), requireScope('memory:write'), validateBody(LlmBody, config.nodeId), async (req, res) => {
    const out = await writeLlmChoice(deps, callerOf(req, 'rest.agent-crew.llm-default'), null, req.body.choice ?? null, askerOf(req));
    if (!out.ok) return refuse(res, out);
    answerChoice(res, out);
  });

  return router;
}
