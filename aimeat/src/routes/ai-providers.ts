/**
 * @file ai-providers.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The owner's AI providers and routing (System 2 plan, V3; docs/internal/
 *   llmproviderintegrations/04, section 7, and 11). The work is in services/ai/provider-store.ts,
 *   provider-test.ts and routing.ts; this file checks who is asking and shapes the answers.
 *
 *   WHO MAY DO WHAT.
 *     read (providers, routing)   the owner, and an agent or app holding ai:use: nothing here is a
 *              key, and an AI that knows which providers exist can name one or fix a refusal.
 *     add, change, remove a provider; set or remove its key   the owner in person
 *              (requireOwnerPrincipal). A key is given on the web page only, never over MCP: a key
 *              typed into a chat stays in that chat's history on a service the node does not control.
 *     test a provider   the owner, or an agent of theirs with ai:use (aimeat_ai_provider_test): the
 *              test spends like a call and shows no key.
 *     change the routing   the owner applies at once; an agent with memory:write-reserved proposes
 *              and confirms with the token, the model policy's pattern; an app never.
 *     change one capability's model of a provider   the same as the routing: the owner applies at
 *              once, an agent with memory:write-reserved proposes and confirms, an app never. The
 *              checks (the operator's lock, the catalogue, the model rules) are setProviderModel's
 *              (services/ai/provider-model.ts), which aimeat_ai_provider_model_set calls too.
 * @structure
 *   aiProvidersRouter(config, storage)
 *     GET    /v1/ai/providers
 *     PUT    /v1/ai/providers/:id
 *     DELETE /v1/ai/providers/:id
 *     PUT    /v1/ai/providers/:id/key
 *     DELETE /v1/ai/providers/:id/key
 *     PUT    /v1/ai/providers/:id/model
 *     POST   /v1/ai/providers/:id/test
 *     GET    /v1/ai/routing
 *     PUT    /v1/ai/routing
 * @version-history
 *   2026-12-22 — GET /v1/ai/providers tells an app that the owner's key is held and names no agent; PUT
 *     .../key takes confirm_hosts for a provider of the node (security review portion 31).
 *   v1.6.0 — 2026-12-22 — Security review portion 31. PUT .../model and PUT /v1/ai/routing ask
 *     aiSettingsActor who changes the settings: an agent with account:security proposes like any other
 *     agent, and its change reaches the owner's settings (F-bbe1948e32). PUT .../key takes confirm_hosts,
 *     and a provider's save says when its saved keys stay with the old address (F-e3659c17ab):
 *     in `warnings`, and in auth.key_held beside has_key, which that answer said was false for a stored key.
 *   v1.5.0 — 2026-11-20 — PUT /v1/ai/providers/:id/model: one capability's model, by the owner or by an
 *     agent's confirmed proposal, checked against the operator's lock, the catalogue and the model rules.
 *     PUT /v1/ai/providers/:id answers the model rules' warnings beside the catalogue's.
 *   v1.4.0 — 2026-11-07 — PUT /v1/ai/routing takes `model` with `agent` (an agent's own text model, the
 *     chat's is agent "chat") and refuses it while the operator locks the models (Jouni, 2026-11-07).
 *   v1.3.1 — 2026-11-04 — The payer is the request's caller's (`callerOf(req).payer`), the answer
 *     aiPayerOf gave (codebase analysis 2026-11-03, item B1).
 *   v1.3.0 — 2026-10-31 — GET /v1/ai/routing carries openrouter_region: where the account's OpenRouter
 *     calls are processed and what it may choose (services/ai/openrouter-region.ts).
 *   v1.2.0 — 2026-10-25 — GET /v1/ai/routing carries free_model, the free model as the last resort on the
 *     node's key and what applies to this account (secaudit2026oct22 follow-up).
 *   v1.1.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *   v1.0.0 — 2026-09-28 — Initial (V3 of the System 2 plan).
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { requireOwnerPrincipal } from '../auth/account-security.js';
import { assertAiUseAllowed } from '../auth/ai-gate.js';
import { success, error } from '../middleware/envelope.js';
import { retryAfterOf } from '../services/account/limits.js';
import { callerOf } from '../middleware/caller.js';
import { aiSettingsActor, aiSettingsOwner } from '../middleware/ai-settings-caller.js';
import { AiCompletionError } from '../services/ai-record/errors.js';
import {
  aiProvidersView, putOwnerAiProvider, deleteOwnerAiProvider, setOwnerProviderKey, deleteOwnerProviderKey, confirmProviderKeyHosts,
  knownProviderIds, catalogCheck, providerViewWithKeys,
} from '../services/ai/provider-store.js';
import { providerKeyRecords, type HeldKey } from '../services/ai/key-binding.js';
import { testProvider } from '../services/ai/provider-test.js';
import { setRouting } from '../services/ai/routing.js';
import { setProviderModel, providerModelWarnings } from '../services/ai/provider-model.js';
import { z } from 'zod';
import { validateBody } from '../models/schemas.js';
import { INPUT_LIMITS } from '../models/input-limits.js';
import { modelsLocked } from '../services/ai/node-model-rules.js';
import type { AiCapability } from '../services/ai-record/types.js';
import { aiCallerOf } from './ai-policy.js';

/** The scope an agent needs to propose a routing change. Outside the `*` bundle. */
const ROUTING_WRITE_SCOPE = 'memory:write-reserved';
const NEXT_LIST = { description: 'List your AI providers', method: 'GET', url: '/v1/ai/providers' };
/** PUT /v1/ai/providers/:id/model: what the MCP twins send. setProviderModel checks the values. */
const ProviderModelBodySchema = z.object({
  capability: z.enum(['text', 'vision', 'files', 'image', 'speech', 'transcription', 'embed']).optional(),
  model: z.string().min(1).max(INPUT_LIMITS.name),
  confirm_token: z.string().max(INPUT_LIMITS.line).optional(),
});

export function aiProvidersRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();

  const fail = (res: Response, e: unknown) => {
    const retryAfter = retryAfterOf(e);
    if (retryAfter !== undefined) res.setHeader('Retry-After', String(retryAfter));
    if (e instanceof AiCompletionError) return res.status(e.status).json(error(config.nodeId, e.code, e.message, e.status, e.details));
    const s = (e as { status?: unknown; code?: unknown }).status;
    if (typeof s === 'number' && typeof (e as { code?: unknown }).code === 'string') {
      return res.status(s).json(error(config.nodeId, (e as { code: string }).code, (e as Error).message, s));
    }
    return res.status(500).json(error(config.nodeId, 'INTERNAL_ERROR', (e as Error).message));
  };

  // ── GET /v1/ai/providers ── never a key
  router.get('/v1/ai/providers', requireAuth(), requireScope('ai:use'), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const { kind, payer: { payer, agent } } = callerOf(req, config.nodeId, storage);
      const forApp = kind === 'app' || kind === 'ecosystem';
      res.json(success(config.nodeId, await aiProvidersView(storage, config, payer, agent, { forApp }), [
        { description: 'Add or change one of your providers (the owner, on the web page)', method: 'PUT', url: '/v1/ai/providers/{id}' },
        { description: 'Test a provider for one capability', method: 'POST', url: '/v1/ai/providers/{id}/test' },
        { description: 'Which provider answers each capability, and the rules', method: 'PUT', url: '/v1/ai/routing' },
      ]));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/providers/:id ── the owner in person
  router.put('/v1/ai/providers/:id', requireAuth(), requireOwnerPrincipal(), async (req: Request, res: Response) => {
    try {
      const { owner, acting } = aiSettingsOwner(req, config.nodeId, storage);
      const p = await putOwnerAiProvider(storage, config, owner, req.params.id as string, req.body ?? {}, acting);
      // The keys that stay with the old address first (key-binding.ts), then the catalogue's warnings and
      // the model rules' (the operator's list and the owner's policy).
      const provider = await providerViewWithKeys(storage, owner, p, await providerKeyRecords(storage, owner, p.id));
      const held = (provider.auth as { key_held?: HeldKey }).key_held;
      const warnings = [...(held ? [held.message] : []), ...catalogCheck(p).warnings, ...await providerModelWarnings(storage, config, owner, p)];
      res.json(success(config.nodeId, { provider, ...(warnings.length ? { warnings } : {}) }, [
        { description: 'Set its key', method: 'PUT', url: `/v1/ai/providers/${p.id}/key` },
        { description: 'Test it', method: 'POST', url: `/v1/ai/providers/${p.id}/test` },
      ]));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/providers/:id/model ── one capability's model; the owner applies, an agent proposes
  // and then confirms, as for the routing below.
  router.put('/v1/ai/providers/:id/model', requireAuth(), requireScope(ROUTING_WRITE_SCOPE), validateBody(ProviderModelBodySchema, config.nodeId), async (req: Request, res: Response) => {
    const body = req.body as z.infer<typeof ProviderModelBodySchema>;
    // One shape, the one the MCP twins send: { capability, model, confirm_token }, the provider in the path.
    const input = { provider: req.params.id as string, capability: body.capability, model: body.model };
    try {
      const who = aiSettingsActor(req, config.nodeId, storage, {
        ownerOnly: 'Only the owner, or an agent of theirs proposing a change the owner confirms, may change a provider\'s model.',
        scope: ROUTING_WRITE_SCOPE,
        scopeDenied: `Proposing a model change needs the ${ROUTING_WRITE_SCOPE} permission, which the owner grants to an agent that administers the account.`,
      }, body.confirm_token);
      if ('refusal' in who) return res.status(403).json(error(config.nodeId, who.refusal.code, who.refusal.message));
      res.json(success(config.nodeId, await setProviderModel(storage, config, who.owner, input, who.actor), who.actor.kind === 'owner'
        ? [{ description: 'Test the new model', method: 'POST', url: `/v1/ai/providers/${req.params.id as string}/test` }] : undefined));
    } catch (e) { fail(res, e); }
  });

  // ── DELETE /v1/ai/providers/:id ── the owner in person; its key and its agents' keys go with it
  router.delete('/v1/ai/providers/:id', requireAuth(), requireOwnerPrincipal(), async (req: Request, res: Response) => {
    try {
      const { owner, acting } = aiSettingsOwner(req, config.nodeId, storage);
      const done = await deleteOwnerAiProvider(storage, config, owner, req.params.id as string, acting);
      if (!done) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No provider of yours has that id.', 404, { next: NEXT_LIST }));
      res.json(success(config.nodeId, { deleted: true }));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/providers/:id/key ── the owner in person, on the web page. { api_key } sets a key;
  // { confirm_hosts } lets the keys already saved go to the address the provider has now, for a
  // provider whose address changed (services/ai/key-binding.ts). A provider of the node takes it too, for
  // the keys the owner's agents have for it. aimeat_ai_provider_key_allow is the same change over MCP.
  router.put('/v1/ai/providers/:id/key', requireAuth(), requireOwnerPrincipal(), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as { api_key?: unknown; confirm_hosts?: unknown };
    try {
      const { owner, acting } = aiSettingsOwner(req, config.nodeId, storage);
      const id = req.params.id as string;
      if (body.confirm_hosts !== undefined && body.api_key === undefined) {
        return res.json(success(config.nodeId, { confirmed: await confirmProviderKeyHosts(storage, owner, id, body.confirm_hosts, acting, config) }));
      }
      await setOwnerProviderKey(storage, config, owner, id, body.api_key, acting);
      res.json(success(config.nodeId, { saved: true }));
    } catch (e) { fail(res, e); }
  });

  // ── DELETE /v1/ai/providers/:id/key ── the owner in person
  router.delete('/v1/ai/providers/:id/key', requireAuth(), requireOwnerPrincipal(), async (req: Request, res: Response) => {
    try {
      const { owner, acting } = aiSettingsOwner(req, config.nodeId, storage);
      const done = await deleteOwnerProviderKey(storage, owner, req.params.id as string, acting);
      if (!done) return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'That provider has no key set.'));
      res.json(success(config.nodeId, { deleted: true }));
    } catch (e) { fail(res, e); }
  });

  // ── POST /v1/ai/providers/:id/test ── the smallest real call, through the gate. testProvider
  // counts the account's AI call limit, which aimeat_ai_provider_test shares; no path limiter here.
  router.post('/v1/ai/providers/:id/test', requireAuth(), requireScope('ai:use'), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    const body = (req.body ?? {}) as { capability?: unknown; accept_cost?: unknown };
    try {
      const { payer, agent } = callerOf(req, config.nodeId, storage).payer;
      const r = await testProvider(storage, config, payer, {
        provider: req.params.id as string,
        ...(typeof body.capability === 'string' ? { capability: body.capability as AiCapability } : {}),
        acceptCost: body.accept_cost === true,
        ...(agent ? { agent } : {}), ...aiCallerOf(req, config.nodeId),
      });
      res.json(success(config.nodeId, r));
    } catch (e) { fail(res, e); }
  });

  // ── GET /v1/ai/routing ──
  router.get('/v1/ai/routing', requireAuth(), requireScope('ai:use'), async (req: Request, res: Response) => {
    if (!assertAiUseAllowed(req, res, config.nodeId)) return;
    try {
      const { payer, agent } = callerOf(req, config.nodeId, storage).payer;
      const v = await aiProvidersView(storage, config, payer, agent);
      res.json(success(config.nodeId, { routing: v.routing, free_model: v.free_model, openrouter_region: v.openrouter_region, providers: v.providers.map(p => ({ id: p.id, type: p.type, capabilities: p.capabilities })) }, [
        { description: 'Change the routing (the owner, or an agent proposing)', method: 'PUT', url: '/v1/ai/routing' },
      ]));
    } catch (e) { fail(res, e); }
  });

  // ── PUT /v1/ai/routing ── the owner applies; an agent proposes and then confirms
  router.put('/v1/ai/routing', requireAuth(), requireScope(ROUTING_WRITE_SCOPE), async (req: Request, res: Response) => {
    const body = (req.body ?? {}) as Record<string, unknown>;
    // One shape, the one the MCP twins send: { routing, confirm_token }.
    const input = body.routing;
    if (!input || typeof input !== 'object' || Array.isArray(input)) {
      return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'Send { routing: { defaults?, rules?, agent? } }, and confirm_token when confirming a proposal.'));
    }
    try {
      const who = aiSettingsActor(req, config.nodeId, storage, {
        ownerOnly: 'Only the owner, or an agent of theirs proposing a change the owner confirms, may change the routing.',
        scope: ROUTING_WRITE_SCOPE,
        scopeDenied: `Proposing a routing change needs the ${ROUTING_WRITE_SCOPE} permission, which the owner grants to an agent that administers the account.`,
      }, body.confirm_token);
      if ('refusal' in who) return res.status(403).json(error(config.nodeId, who.refusal.code, who.refusal.message));
      res.json(success(config.nodeId, await setRouting(storage, who.owner, input,
        await knownProviderIds(storage, config, who.owner), who.actor, { modelsLocked: modelsLocked(config) })));
    } catch (e) { fail(res, e); }
  });

  return router;
}
