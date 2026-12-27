/**
 * @file openrouter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The AI routes from before providers. POST /v1/openrouter/complete runs a completion for
 *   a calibration or generator project of the owner. The settings, models and test routes were removed
 *   in 4.0.0 (AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN): their addresses answer 410 GONE and name
 *   /v1/ai/providers, so a caller written before it is told where to go. All require owner
 *   authentication, before the 410 too.
 * @structure
 *   - legacyAiSettingsRoute(config) — the 410 answer of the removed routes
 *   - PUT, GET, DELETE /v1/openrouter/settings · GET /v1/openrouter/models · POST /v1/openrouter/test — 410
 *   - POST /v1/openrouter/complete — run AI completion for generator step
 * @usage app.use(openrouterRouter(config, storage));
 * @version-history
 *   v2.0.0 -- 2026-12-23 -- The code behind the settings, models and test routes is deleted: since node
 *     4.0.0 no setting reached it. The 410 answer stays (security review portion 31, D2; Jouni, 2026-12-23).
 *   v1.22.3 -- 2026-12-22 -- GET /v1/openrouter/models sends the saved key only to the host it was given for (security review portion 31).
 *   v1.22.2 -- 2026-12-22 -- A key saved here is stored with the host it is given for (security review portion 31).
 *   v1.22.1 -- 2026-12-03 -- Texts that sent a person to "Profile → …" name the page as the menu shows it, "Settings & Controls > …".
 *   v1.22.0 -- 2026-10-18 -- PUT /v1/openrouter/settings merges into `openrouter.settings` on the
 *     record's version (updatePrivateRecord), the way POST /v1/ai/settings does
 *     (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   v1.21.0 -- 2026-10-12 -- legacyAiSettingsRoute guards the three /v1/openrouter settings routes only:
 *     GET and POST /v1/ai/settings stay in 4.0.0 (the budget has no other REST route), so the counted
 *     notice no longer names them.
 *   v1.20.0 -- 2026-10-12 -- The legacy settings routes are a version gate: from
 *     AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN they answer 410 whatever the flag says; before it each use
 *     is counted and logged once a day (deprecated_use: ai_legacy_settings_routes; Core 2026-11 HTTP-07,
 *     HTTP-08).
 *   v1.19.0 -- 2026-10-08 -- The model list answers a provider's status through the one table
 *     (services/ai-record/errors.ts): a permanent 4xx is 422 PROVIDER_REJECTED, a 5xx OPENROUTER_ERROR 502,
 *     a refused key 424. /test and /complete answer a failure that is not the provider's as 500
 *     INTERNAL_ERROR, not 502 OPENROUTER_ERROR, and pass the refusal's details (aiprov plan, A1, A8).
 *   v1.18.0 -- 2026-10-07 -- The model list answers a provider's key refusal with 424 INVALID_API_KEY, not 401.
 *   v1.17.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     POST /v1/openrouter/complete counts the account on the route (aiCallLimit), not per principal.
 *   v1.16.0 — 2026-10-02 — A new settings record names no model, so the node's default model applies
 *     to an owner's own key until they choose one; an explicit `model` is stored with `modelChosen`.
 *     A key-only PUT wrote 'openrouter/free', which came before the node's default: measured on a
 *     hosted place, one own-key task answered in broken Finnish and neither key spent anything.
 *   v1.15.0 — 2026-10-02 — The settings' `maxRetries` default is DEFAULT_EMPTY_RETRIES (2), the number
 *     the gateway uses when an owner never saved one; this route had said 3 in three places, so an
 *     owner who never saved was shown 3 while 2 applied.
 *   v1.14.0 — 2026-09-28 — DEPRECATED (System 2 plan, V3): the settings, models and test routes carry
 *     Deprecation, a successor Link and X-AIMEAT-Removed-In: 4.0.0, and answer 410 when the operator
 *     sets AIMEAT_AI_LEGACY_SETTINGS_ROUTES=false (legacyAiSettingsRoute). What they write still
 *     reaches every call through the owner's migrated provider. /complete is not deprecated.
 *   v1.13.0 — 2026-09-13 — The operator's AI provider allowlist reaches both doors here. The model
 *     picker (GET /v1/openrouter/models) sends the decrypted key in an Authorization header just as
 *     a completion does, and it was the one path that never asked assertProviderAllowed, so on a
 *     node with an allowlist the key still went to a host outside it. PUT /v1/openrouter/settings
 *     now refuses such an address on the way IN as well, instead of storing a setting the node
 *     would decline to use. Both are no-ops on a node with no allowlist, which is the default.
 *   v1.12.0 — 2026-09-09 — `reasoning` persists beside temperature/top_p/max_tokens: OpenRouter's
 *     reasoning parameter, sent to the provider as given on every completion that does not set its
 *     own; null clears it. Only the four documented fields are stored. Beside it, `autoRetry` and
 *     `maxRetries` now mean something on the server: they bound how many times an answer with no
 *     content is asked again (services/ai/completion.ts), which nothing had read since 2026-03.
 *   v1.11.0 — 2026-09-08 — GET /models takes ?modality=image; it had narrowed the word to chat.
 *   v1.10.0 — 2026-09-04 — POST /complete spends under `calibrator:<projectId>` for a calibration
 *     project, so the usage table says which calibration cost what; a generator project keeps
 *     `openrouter:complete`.
 *   v1.9.0 — 2026-08-16 — `imageModel` persists beside the other roles, for POST /v1/ai/image. It is
 *     read through services/ai-model-defaults.ts like the rest, so an owner who sets nothing gets
 *     the node's default and a node that sets nothing refuses by name rather than handing an image
 *     request to a chat model.
 *   v1.8.0 — 2026-08-01 — Speech-to-text settings: `sttModel` + `sttLanguage` persist alongside
 *     visionModel, and GET /models takes `?modality=`. The modality is load-bearing rather than
 *     cosmetic — OpenRouter's default catalogue has no transcription models in it, so without the
 *     parameter no STT model can be offered anywhere in the UI. The cache key gained the modality so
 *     two different listings cannot overwrite each other.
 *   v1.7.0 — 2026-08-01 — TARGET-058 Phase 8b. The two completing routes (/complete and /test) go
 *     through services/ai/completion.ts instead of speaking to the provider themselves. They predated
 *     the chokepoint and were the last two paths on the node producing model output that nothing
 *     stamped and — the half that costs money — nothing billed: a completion here was charged to the
 *     owner's OpenRouter account and appeared in no budget on this node. Both now mint provenance and
 *     land in the usage ledger, and /complete carries the record in `meta.provenance` + the two
 *     headers like every other route that serves generated content.
 *
 *     WHAT DID NOT CHANGE: the request body and the `data` shape. This route is somebody's
 *     integration (the calibrator's callModel reads `data.content`), so it is a change of what
 *     happens behind the route, not of what the route looks like. What DOES now apply, because the
 *     chokepoint applies it to everyone: the owner's daily AI budget, the provider-host allowlist,
 *     and the 200k prompt bound.
 *
 *     Key decryption left with the provider call. This file no longer holds a plaintext AI key on
 *     either completing path — one fewer place a secret is in memory.
 *   v1.6.0 — 2026-07-01 — Vendor-neutral default: the completion route, the connection-test ping, and
 *     the default settings object now fall back to OpenRouter's free-models router 'openrouter/free'
 *     instead of a hardcoded anthropic/openai model (no specific vendor hardcoded).
 *   v1.5.0 — 2026-06-25 — GET /v1/openrouter/settings now BACKFILLS the Secretary: it ensureSecretary()s
 *     when a key is configured (best-effort, idempotent). PUT-only provisioning left owners who set up
 *     OpenRouter before the Secretary feature without an agent (the page wrongly said "configure OpenRouter");
 *     this GET runs on every SPA load (header button), so it self-heals them transparently.
 *   v1.4.0 — 2026-06-24 — Add `visionModel` preference (a vision-capable model, e.g. qwen-2.5-VL) used
 *     for image inputs — the Secretary's doc/image intake. Persisted/returned with the other settings.
 *   v1.3.0 — 2026-06-23 — Auto-provision the owner's Secretary agent when an OpenRouter key is saved (Secretary Phase 0).
 *   v1.2.0 — 2026-04-01 — Add temperature/top_p/max_tokens model parameters
 *   v1.1.0 — 2026-03-21 — Add provider type (openrouter/lmstudio/custom) support
 *   v1.0.0 — 2026-03-20 — Initial implementation
 */

import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { aiCallLimit } from '../middleware/ai-call-limit.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { completeForOwner, AiCompletionError } from '../services/ai/completion.js';
import { nodeFailureOf } from '../services/ai-record/errors.js';
import { servedProvenanceOf, envelopeMeta, setProvenanceHeaders } from '../services/ai/provenance-marks.js';
import { aiCallerOf } from './ai-policy.js';
import { AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN } from '../config-ai-models.js';

/**
 * The per-app attribution this route spends under, so its cost shows up in the owner's usage
 * breakdown as something recognisable rather than pooled into `_unknown`. Named after the route, not
 * after the caller: several different callers use this one route.
 */
const COMPLETE_APP_ID = 'openrouter:complete';

/**
 * Map a chokepoint failure onto the envelope this route has always returned.
 *
 * Only one code is renamed: the chokepoint calls a provider failure `PROVIDER_ERROR` and this route
 * has always called it `OPENROUTER_ERROR`. The status is identical, and a client branching on the
 * code string should keep working. Everything else — NO_API_KEY, INVALID_API_KEY, RATE_LIMITED,
 * ENCRYPTION_NOT_CONFIGURED — already shares a spelling with what this route returned before.
 */
function completionError(e: AiCompletionError): { status: number; code: string; message: string; details?: Record<string, unknown> } {
  return {
    status: e.status,
    code: e.code === 'PROVIDER_ERROR' ? 'OPENROUTER_ERROR' : e.code,
    message: e.message,
    ...(e.details ? { details: e.details } : {}),
  };
}

/** A failed call on this route: the typed refusal in this route's spelling, anything else the node's 500. */
function routeFailure(e: unknown, where: string): { status: number; code: string; message: string; details?: Record<string, unknown> } {
  return completionError(nodeFailureOf(e, where));
}

/**
 * The answer of the AI settings routes from before providers (/v1/openrouter/settings, /models, /test;
 * NOT /v1/ai/settings, which holds the budget and stays): 410 GONE since
 * AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN, naming the successor in the body and in the headers. What they
 * wrote is still read: the owner's migrated provider follows those records (services/ai/provider-store.ts).
 */
function legacyAiSettingsRoute(config: Pick<AimeatConfig, 'nodeId'>): (req: Request, res: Response) => void {
  return (_req, res) => {
    res.setHeader('Deprecation', 'true');
    res.setHeader('Link', '</v1/ai/providers>; rel="successor-version"');
    res.setHeader('X-AIMEAT-Removed-In', AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN);
    res.status(410).json(error(config.nodeId, 'GONE',
      'This older way to change your AI settings is switched off on this server. Your AI providers have their own settings now.', 410,
      { successor: '/v1/ai/providers', next: { description: 'Your AI providers', method: 'GET', url: '/v1/ai/providers' } }));
  };
}

export function openrouterRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const gone = legacyAiSettingsRoute(config);
  const resolve = (req: Request) => resolveIdentity(req.auth!, config.nodeId);
  // The legacy completion reaches completeForOwner, which no MCP tool calls, so the route counts the
  // account's AI call limit itself (aiCallLimit), the one /v1/ai/complete and the MCP tools draw on.
  const completeLimit = aiCallLimit(config);

  // ── The removed settings, models and test routes ──
  router.put('/v1/openrouter/settings', requireAuth(), requireRole('owner'), gone);
  router.get('/v1/openrouter/settings', requireAuth(), requireRole('owner'), gone);
  router.delete('/v1/openrouter/settings', requireAuth(), requireRole('owner'), gone);
  router.get('/v1/openrouter/models', requireAuth(), requireRole('owner'), gone);
  router.post('/v1/openrouter/test', requireAuth(), requireRole('owner'), gone);

  // ── POST /v1/openrouter/complete ──
  router.post('/v1/openrouter/complete',
    requireAuth(), requireRole('owner'), completeLimit,
    async (req: Request, res: Response) => {
      // Extend request timeout to 10 minutes for slow AI models
      req.setTimeout(1_800_000);
      res.setTimeout(1_800_000);

      const gaii = resolve(req);
      const { projectId, prompt, systemPrompt, model: modelOverride, modelRole, temperature, top_p, max_tokens } = req.body as {
        projectId?: string;
        prompt?: string;
        systemPrompt?: string;
        model?: string;
        modelRole?: 'reasoning' | 'execution';
        temperature?: number;
        top_p?: number;
        max_tokens?: number;
      };

      // Validate required fields
      if (!projectId || typeof projectId !== 'string') {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'projectId is required.'));
      }
      if (!prompt || typeof prompt !== 'string') {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'prompt is required.'));
      }

      // Verify project ownership (check generator and calibrator namespaces). A calibration spends
      // under its own name, so the usage table says which calibration cost what; the generator
      // keeps the route's shared name.
      const generatorRecord = await storage.getMemory(gaii, `generator.${projectId}.project`);
      const calibratorRecord = generatorRecord ? null : await storage.getMemory(gaii, `calibrator.${projectId}.project`);
      if (!generatorRecord && !calibratorRecord) {
        return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'Project not found or not owned by you.'));
      }
      const appId = calibratorRecord ? `calibrator:${projectId}` : COMPLETE_APP_ID;

      try {
        // Model selection, the key, the provider host allowlist, the budget and the usage record all
        // belong to the chokepoint now. `model` and `modelRole` are passed straight through, so an
        // explicit override still wins and a role still picks the role's model.
        const r = await completeForOwner(storage, config, gaii, {
          prompt, systemPrompt, model: modelOverride, modelRole,
          temperature, topP: top_p, maxTokens: max_tokens, appId, caller: aiCallerOf(req, config.nodeId).caller,
        });

        // TARGET-058: the provenance of the bytes about to be handed back, on the ONE envelope
        // carrier — `meta`, never `data`. The caller is the owner running their own project, so they
        // see the whole record rather than the public projection.
        const prov = r.provenance ? servedProvenanceOf(config, r.provenance, { full: true }) : undefined;
        setProvenanceHeaders(res, prov);
        // The `data` shape this route has always returned: `content`, `model`, and the provider's
        // usage in ITS OWN snake_case spelling. Reproduced field by field rather than spread from the
        // chokepoint result, because the chokepoint speaks camelCase internally and a spread here is
        // how a route DTO silently changes shape under an integration.
        res.json(success(config.nodeId, {
          content: r.content,
          model: r.model,
          usage: {
            prompt_tokens: r.usage.promptTokens,
            completion_tokens: r.usage.completionTokens,
            total_tokens: r.usage.totalTokens,
            cost_usd: r.usage.costUsd,
          },
        }, undefined, envelopeMeta(prov)));
      } catch (e) {
        const m = routeFailure(e, 'POST /v1/openrouter/complete');
        return res.status(m.status).json(error(config.nodeId, m.code, m.message, m.status, m.details));
      }
    });

  return router;
}
