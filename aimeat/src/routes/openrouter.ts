/**
 * @file openrouter.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description REST endpoints for AI provider settings management and completions.
 *   Supports OpenRouter, LM Studio, and custom OpenAI-compatible providers.
 *   All endpoints require owner authentication. API keys are encrypted at rest
 *   using AES-256-GCM via the encryption service.
 * @structure
 *   - PUT /v1/openrouter/settings — save encrypted API key + preferences
 *   - GET /v1/openrouter/settings — read preferences (no key returned)
 *   - DELETE /v1/openrouter/settings — remove key + preferences
 *   - GET /v1/openrouter/models — list available models (?modality=chat|transcription|speech)
 *   - POST /v1/openrouter/test — test API key validity
 *   - POST /v1/openrouter/complete — run AI completion for generator step
 * @version-history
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
 *     (services/ai/errors.ts): a permanent 4xx is 422 PROVIDER_REJECTED, a 5xx OPENROUTER_ERROR 502,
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
import type { Request, Response, RequestHandler } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { aiCallLimit } from '../middleware/ai-call-limit.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { encrypt, getEncryptionKey } from '../services/encryption.js';
import { heldKeyMessage, keyHostsOf, olderKeyHosts, openStoredKey } from '../services/ai/key-binding.js';
import { updatePrivateRecord } from '../services/private-record.js';
import { logger } from '../utils/logger.js';
import { recordAccountEvent } from '../services/account/events.js';
import { listModels, DEFAULT_BASE_URLS, type ProviderType, type ModelModality } from '../services/openrouter.js';
import { completeForOwner, AiCompletionError, assertProviderAllowed } from '../services/ai/completion.js';
import { nodeFailureOf, providerFailureOf } from '../services/ai/errors.js';
import { DEFAULT_EMPTY_RETRIES } from '../services/ai/gateway.js';
import { holdsImplicitFreeModel } from '../services/ai/model-defaults.js';
import { servedProvenanceOf, envelopeMeta, setProvenanceHeaders } from '../services/ai/provenance-marks.js';
import { aiCallerOf } from './ai-policy.js';
import { AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN, aiLegacySettingsRoutesAllowed } from '../config-ai-models.js';
import { noteDeprecatedUse } from '../services/deprecation.js';

/**
 * OpenRouter's reasoning parameter as the owner's default: the four documented fields and nothing
 * else, so a typo cannot be stored as a setting that does nothing. Returns the cleaned object, or a
 * string saying what was wrong.
 */
function parseReasoningSetting(input: unknown): Record<string, unknown> | string {
  if (!input || typeof input !== 'object' || Array.isArray(input)) return 'reasoning must be an object';
  const src = input as Record<string, unknown>;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(src)) {
    if (v === undefined || v === null) continue;
    if (k === 'enabled' || k === 'exclude') {
      if (typeof v !== 'boolean') return `reasoning.${k} must be a boolean`;
      out[k] = v;
    } else if (k === 'effort') {
      if (v !== 'low' && v !== 'medium' && v !== 'high') return 'reasoning.effort must be low, medium or high';
      out[k] = v;
    } else if (k === 'max_tokens') {
      if (typeof v !== 'number' || !Number.isInteger(v) || v < 1 || v > 200000) return 'reasoning.max_tokens must be an integer between 1 and 200000';
      out[k] = v;
    } else {
      return `reasoning.${k} is not a field OpenRouter knows (enabled, effort, max_tokens, exclude)`;
    }
  }
  return out;
}

/**
 * The per-app attribution these two routes spend under, so their cost shows up in the owner's usage
 * breakdown as something recognisable rather than pooled into `_unknown`. Named after the route, not
 * after the caller: several different callers use this one door.
 */
const COMPLETE_APP_ID = 'openrouter:complete';
const TEST_APP_ID = 'openrouter:test';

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

/** A failed call on these routes: the typed refusal in this route's spelling, anything else the node's 500. */
function routeFailure(e: unknown, where: string): { status: number; code: string; message: string; details?: Record<string, unknown> } {
  return completionError(nodeFailureOf(e, where));
}

/**
 * The AI settings routes from before providers (/v1/openrouter/settings, /models, /test; NOT
 * /v1/ai/settings, which holds the budget and stays), DEPRECATED with a flag, a default and a removal version
 * (security-development-dna.md, "Deprecated is not removed"): AIMEAT_AI_LEGACY_SETTINGS_ROUTES, on by
 * default, removed in AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN (4.0.0), from which the flag has no effect.
 * Every answer says so in its headers; with the flag off, or from that release, the route answers
 * 410 naming its successor. What they write still reaches every call: the owner's migrated provider
 * follows the legacy records (services/ai/provider-store.ts).
 */
export function legacyAiSettingsRoute(config: AimeatConfig): RequestHandler {
  return (_req, res, next) => {
    // From AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN the answer is 410 whatever the setting says (HTTP-08).
    if (!aiLegacySettingsRoutesAllowed(config)) {
      res.setHeader('Deprecation', 'true');
      res.setHeader('Link', '</v1/ai/providers>; rel="successor-version"');
      res.setHeader('X-AIMEAT-Removed-In', AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN);
      res.status(410).json(error(config.nodeId, 'GONE',
        'This older way to change your AI settings is switched off on this server. Your AI providers have their own settings now.', 410,
        { successor: '/v1/ai/providers', next: { description: 'Your AI providers', method: 'GET', url: '/v1/ai/providers' } }));
      return;
    }
    // Still on: the Deprecation headers on the answer, the use counted, the log once a day (HTTP-07).
    noteDeprecatedUse({
      kind: 'ai_legacy_settings_routes', removedIn: AI_LEGACY_SETTINGS_ROUTES_REMOVED_IN, successor: '/v1/ai/providers',
      notice: 'An AI settings route from before providers was called (/v1/openrouter/settings, /models or /test).',
    });
    next();
  };
}

function validateProviderUrl(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1') return null;
    if (parsed.protocol === 'https:') return null;
    return 'Only localhost (http) or remote (https) URLs allowed';
  } catch {
    return 'Invalid URL format';
  }
}

// Per-user model cache: Map<cacheKey, { models, expiresAt }>
const modelCache = new Map<string, { models: unknown[]; expiresAt: number }>();
const MODEL_CACHE_TTL = 5 * 60 * 1000; // 5 minutes

export function openrouterRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  const legacy = legacyAiSettingsRoute(config);
  const resolve = (req: Request) => resolveIdentity(req.auth!, config.nodeId);
  // The legacy completion reaches completeForOwner, which no MCP tool calls, so the route counts the
  // account's AI call limit itself (aiCallLimit), the one /v1/ai/complete and the MCP tools draw on.
  const completeLimit = aiCallLimit(config);

  // Helper: get encryption key or return 503
  function requireEncryption(res: Response): Buffer | null {
    const key = getEncryptionKey(config);
    if (!key) {
      res.status(503).json(error(config.nodeId, 'ENCRYPTION_NOT_CONFIGURED',
        'Encryption key not configured. Set AIMEAT_ENCRYPTION_KEY or AIMEAT_TOTP_ENCRYPTION_KEY.'));
      return null;
    }
    return key;
  }

  // Helper: write or update a memory key with full MemoryRecord fields
  async function upsertMemory(gaii: string, key: string, value: unknown, tags: string[]): Promise<void> {
    const now = new Date().toISOString();
    const existing = await storage.getMemory(gaii, key);
    await storage.setMemory({
      key,
      ownerGaii: gaii,
      value,
      visibility: 'private',
      tags,
      ttlHours: null,
      version: existing ? existing.version + 1 : 1,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    });
  }

  // ── PUT /v1/openrouter/settings ──
  router.put('/v1/openrouter/settings',
    requireAuth(), requireRole('owner'), legacy,
    async (req: Request, res: Response) => {
      const gaii = resolve(req);
      const { apiKey, model, reasoningModel, executionModel, visionModel, sttModel, sttLanguage, imageModel, autoRetry, maxRetries, provider, baseUrl, temperature, top_p, max_tokens, reasoning } = req.body as {
        apiKey?: string;
        model?: string;
        reasoningModel?: string;
        executionModel?: string;
        visionModel?: string;
        sttModel?: string;
        imageModel?: string;
        sttLanguage?: string;
        autoRetry?: unknown;
        maxRetries?: unknown;
        provider?: string;
        baseUrl?: string;
        temperature?: number;
        top_p?: number;
        max_tokens?: number;
        reasoning?: unknown;
      };
      // Refused before anything is written: a half-saved settings record is worse than a 400.
      const parsedReasoning = reasoning === undefined || reasoning === null ? undefined : parseReasoningSetting(reasoning);
      if (typeof parsedReasoning === 'string') {
        return res.status(400).json(error(config.nodeId, 'INVALID_REASONING', parsedReasoning));
      }

      // Resolve provider type
      const validProviders: ProviderType[] = ['openrouter', 'lmstudio', 'custom'];
      const effectiveProvider: ProviderType = (provider && validProviders.includes(provider as ProviderType))
        ? provider as ProviderType
        : 'openrouter';

      // Resolve base URL
      let effectiveBaseUrl: string;
      if (baseUrl && typeof baseUrl === 'string') {
        effectiveBaseUrl = baseUrl;
      } else {
        effectiveBaseUrl = DEFAULT_BASE_URLS[effectiveProvider];
      }

      // Validate URL for non-openrouter providers (custom requires a URL)
      if (effectiveProvider === 'custom' && !effectiveBaseUrl) {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'baseUrl is required for custom provider.'));
      }
      if (effectiveBaseUrl) {
        const urlError = validateProviderUrl(effectiveBaseUrl);
        if (urlError) {
          return res.status(400).json(error(config.nodeId, 'INVALID_BODY', urlError));
        }
        // REFUSE BEFORE YOU WRITE. validateProviderUrl above reads the SHAPE of the address —
        // localhost over http, anything else over https — and never the operator's host list, so
        // an address this node will refuse to send a key to could be saved as though it had been
        // accepted. The person then had a setting that looked applied and a model picker that
        // failed later, somewhere else, with a different message. Empty allowlist is the default
        // and passes everything, so on a node that has not configured one nothing changes here.
        try {
          assertProviderAllowed(config, effectiveBaseUrl);
        } catch (e) {
          const err = e as AiCompletionError;
          return res.status(err.status ?? 403).json(error(config.nodeId, err.code ?? 'PROVIDER_NOT_ALLOWED', err.message));
        }
      }

      // API key: required for openrouter, optional for lmstudio/custom
      if (apiKey && typeof apiKey === 'string') {
        const encKey = requireEncryption(res);
        if (!encKey) return;
        const encrypted = encrypt(apiKey, encKey);
        // With the host it is given for (services/ai/key-binding.ts): it goes nowhere else.
        await upsertMemory(gaii, 'openrouter.apikey', { encrypted, hosts: [new URL(effectiveBaseUrl).host.toLowerCase()] }, ['openrouter', 'secret']);
        // A key is what lets this account spend money on inference. Its arrival and its removal are
        // both worth a durable line; the key itself is never in the row.
        void recordAccountEvent(storage, {
          ownerGhii: gaii,
          kind: 'ai_key_changed',
          actorGaii: gaii,
          link: '/v1/profile?tab=ai',
          data: { action: 'set' },
        }, config);
      }

      // Save preferences (plaintext). A new record names NO model: the node's default applies until
      // the owner chooses one (ai-model-defaults.ts). Until 2026-10-02 a key-only save wrote
      // 'openrouter/free' here, and an owner's own key then thought with a free model.
      // Merged into the record as stored, on its version (services/private-record.ts): the budget,
      // the agents' caps and the MCP AI config are fields of the same record.
      await updatePrivateRecord(storage, gaii, 'openrouter.settings', (stored) => {
        const base: Record<string, unknown> = stored ?? { autoRetry: true, maxRetries: DEFAULT_EMPTY_RETRIES };
        if (holdsImplicitFreeModel(base)) delete base.model;

        const prefs: Record<string, unknown> = {
          ...base,
          provider: effectiveProvider,
          baseUrl: effectiveBaseUrl,
        };
        // An explicit model is the owner's choice and is marked as one, so the free router counts when
        // they picked it; '' or null clears the choice and the node's default applies again.
        if (model !== undefined) {
          if (typeof model === 'string' && model.trim()) { prefs.model = model; prefs.modelChosen = true; }
          else { delete prefs.model; delete prefs.modelChosen; }
        }
        if (reasoningModel !== undefined) prefs.reasoningModel = reasoningModel;
        if (executionModel !== undefined) prefs.executionModel = executionModel;
        // visionModel: a vision-capable model (e.g. qwen/qwen-2.5-vl-...) used for image inputs
        // (the Secretary's doc/image intake). '' / null clears it → image calls fall back to the default.
        if (visionModel !== undefined) prefs.visionModel = (visionModel === null || visionModel === '') ? null : visionModel;
        // sttModel: a transcription model (e.g. openai/whisper-large-v3) for voice messages and
        // /v1/ai/transcribe. Cleared means transcription is OFF, not "fall back to the default model" —
        // the default is a text model, and handing it audio yields an opaque provider error instead of
        // an instruction the owner can act on.
        if (sttModel !== undefined) prefs.sttModel = (sttModel === null || sttModel === '') ? null : sttModel;
        // imageModel: an IMAGE model (one whose output modality is image), used by POST /v1/ai/image.
        // Cleared the same way as the others: '' or null means "let the node decide".
        if (imageModel !== undefined) prefs.imageModel = (imageModel === null || imageModel === '') ? null : imageModel;
        // sttLanguage: ISO-639-1 hint. Empty = auto-detect, which is what mixed-language speech wants;
        // a hint measurably helps a single known language (Finnish in particular).
        if (sttLanguage !== undefined) prefs.sttLanguage = (sttLanguage === null || sttLanguage === '') ? null : String(sttLanguage).slice(0, 8);
        if (autoRetry !== undefined) prefs.autoRetry = !!autoRetry;
        if (maxRetries !== undefined) prefs.maxRetries = Math.max(1, Math.min(10, Number(maxRetries) || DEFAULT_EMPTY_RETRIES));
        // null = clear (use model default), number = set explicit value, undefined = don't change
        if (temperature !== undefined) prefs.temperature = (temperature === null || isNaN(Number(temperature))) ? null : Math.max(0, Math.min(2, Number(temperature)));
        if (top_p !== undefined) prefs.top_p = (top_p === null || isNaN(Number(top_p))) ? null : Math.max(0, Math.min(1, Number(top_p)));
        if (max_tokens !== undefined) prefs.max_tokens = (max_tokens === null || isNaN(Number(max_tokens))) ? null : Math.max(1, Math.min(128000, Math.floor(Number(max_tokens))));
        // reasoning: OpenRouter's reasoning parameter, stored as given and sent as given on every
        // completion that does not set its own. null clears it; an empty object is the same as null.
        if (reasoning !== undefined) {
          if (parsedReasoning && Object.keys(parsedReasoning).length > 0) prefs.reasoning = parsedReasoning;
          else delete prefs.reasoning;
        }
        return prefs;
      }, ['openrouter', 'settings']);

      res.json(success(config.nodeId, { saved: true }));
    });

  // ── GET /v1/openrouter/settings ──
  router.get('/v1/openrouter/settings',
    requireAuth(), requireRole('owner'), legacy,
    async (req: Request, res: Response) => {
      const gaii = resolve(req);

      const [apiKeyRecord, prefsRecord] = await Promise.all([
        storage.getMemory(gaii, 'openrouter.apikey'),
        storage.getMemory(gaii, 'openrouter.settings'),
      ]);

      const prefs = (prefsRecord?.value as Record<string, unknown>) ?? {};

      res.json(success(config.nodeId, {
        hasApiKey: !!(apiKeyRecord?.value as { encrypted?: string })?.encrypted,
        model: prefs.model ?? null,
        reasoningModel: prefs.reasoningModel ?? null,
        executionModel: prefs.executionModel ?? null,
        visionModel: prefs.visionModel ?? null,
        sttModel: prefs.sttModel ?? null,
        imageModel: prefs.imageModel ?? null,
        sttLanguage: prefs.sttLanguage ?? null,
        autoRetry: prefs.autoRetry ?? true,
        maxRetries: prefs.maxRetries ?? DEFAULT_EMPTY_RETRIES,
        provider: prefs.provider ?? 'openrouter',
        baseUrl: prefs.baseUrl ?? DEFAULT_BASE_URLS.openrouter,
        temperature: prefs.temperature ?? null,
        top_p: prefs.top_p ?? null,
        max_tokens: prefs.max_tokens ?? null,
        reasoning: prefs.reasoning && typeof prefs.reasoning === 'object' ? prefs.reasoning : null,
        // Node-level ceilings, served with the settings that live under them. The browser recorder
        // needs to stop at THIS node's number rather than a figure compiled into the page, and this
        // response is already fetched wherever that matters.
        limits: {
          voice_msg_max_seconds: config.voiceMsgMaxSeconds,
          stt_max_mb: config.sttMaxMb,
          stt_max_seconds: config.sttMaxSeconds,
        },
      }));
    });

  // ── DELETE /v1/openrouter/settings ──
  router.delete('/v1/openrouter/settings',
    requireAuth(), requireRole('owner'), legacy,
    async (req: Request, res: Response) => {
      const gaii = resolve(req);
      await Promise.all([
        storage.deleteMemory(gaii, 'openrouter.apikey').catch(err => { logger.warn('DELETE /v1/openrouter/settings: continuing after a suppressed failure', { error: String(err) }); }),
        storage.deleteMemory(gaii, 'openrouter.settings').catch(err => { logger.warn('DELETE /v1/openrouter/settings: continuing after a suppressed failure', { error: String(err) }); }),
      ]);
      // Clear all cache entries for this user (keys are gaii:baseUrl)
      for (const key of modelCache.keys()) {
        if (key.startsWith(`${gaii}:`)) modelCache.delete(key);
      }
      res.json(success(config.nodeId, { deleted: true }));
    });

  // ── GET /v1/openrouter/models ──
  router.get('/v1/openrouter/models',
    requireAuth(), requireRole('owner'), legacy,
    async (req: Request, res: Response) => {
      const gaii = resolve(req);

      // Resolve provider settings
      const prefsRecord = await storage.getMemory(gaii, 'openrouter.settings');
      const prefs = (prefsRecord?.value as Record<string, unknown>) ?? {};
      const provider = (prefs.provider as ProviderType) || 'openrouter';
      const baseUrl = (prefs.baseUrl as string) || DEFAULT_BASE_URLS[provider];

      // The operator's provider allowlist bounds WHERE a decrypted key may be sent, and listing
      // models sends one: the key goes out in the Authorization header exactly as it does on a
      // completion. Every completion, image and transcription path asks this question through
      // prepareAiCall; this door did not, so on a node with an allowlist the key still reached a
      // host outside it here, and the completion that followed then failed 403. Asked before the
      // cache is read as well as before the key is decrypted, so an entry cached while a host was
      // allowed is not served after the operator removes it.
      try {
        assertProviderAllowed(config, baseUrl);
      } catch (e) {
        const err = e as AiCompletionError;
        return res.status(err.status ?? 403).json(error(config.nodeId, err.code ?? 'PROVIDER_NOT_ALLOWED', err.message));
      }

      // Which slice of the catalogue. This is NOT a client-side filter dressed up as a parameter:
      // OpenRouter's default catalogue contains no transcription or speech models at all (measured
      // 2026-08-01: 336 models, zero whisper), so `chat` and `transcription` are different listings.
      // `image` joined ModelModality on 2026-09-04 and this door did not follow, so the picker's
      // ?modality=image answered with the chat catalogue (found by e2e-ai-provider-stub, 2026-09-08).
      const requested = String(req.query.modality ?? 'chat');
      const modality: ModelModality =
        (requested === 'transcription' || requested === 'speech' || requested === 'image') ? requested : 'chat';

      // Check cache (keyed by baseUrl AND modality — different listings must not share an entry)
      const cacheKey = `${gaii}:${baseUrl}:${modality}`;
      const cached = modelCache.get(cacheKey);
      if (cached && cached.expiresAt > Date.now()) {
        return res.json(success(config.nodeId, { models: cached.models, modality }));
      }

      // Decrypt API key (optional for non-openrouter providers)
      let decryptedKey: string | undefined;
      const apiKeyRecord = await storage.getMemory(gaii, 'openrouter.apikey');
      const encrypted = (apiKeyRecord?.value as { encrypted?: string })?.encrypted;
      if (encrypted) {
        const encKey = requireEncryption(res);
        if (!encKey) return;
        // Only for the address the list is asked from (services/ai/key-binding.ts). A key with no hosts
        // yet is bound to the ones its copies went to, else to this address.
        const sendTo = { type: 'openai-compatible', baseUrl };
        const hosts = await keyHostsOf(storage, gaii, sendTo) ?? [];
        decryptedKey = await openStoredKey(storage, () => encKey, gaii, 'openrouter.apikey', sendTo,
          async () => await olderKeyHosts(storage, gaii, apiKeyRecord!) ?? hosts) ?? undefined;
        if (!decryptedKey) return res.status(400).json(error(config.nodeId, 'NO_API_KEY', heldKeyMessage('the AI provider', hosts)));
      } else if (provider === 'openrouter') {
        return res.status(400).json(error(config.nodeId, 'NO_API_KEY', 'No AI key is set up yet. Add yours in Settings & Controls > AI models and this will work.'));
      }

      try {
        const models = await listModels(decryptedKey, baseUrl, modality);
        modelCache.set(cacheKey, { models, expiresAt: Date.now() + MODEL_CACHE_TTL });
        res.json(success(config.nodeId, { models, modality }));
      } catch (e) {
        // The one status table every AI path uses (services/ai/errors.ts), in this route's spelling.
        const m = completionError(providerFailureOf(e));
        return res.status(m.status).json(error(config.nodeId, m.code, m.message, m.status, m.details));
      }
    });

  // ── POST /v1/openrouter/test ──
  router.post('/v1/openrouter/test',
    requireAuth(), requireRole('owner'), legacy,
    async (req: Request, res: Response) => {
      req.setTimeout(1_800_000);
      res.setTimeout(1_800_000);

      const gaii = resolve(req);

      // The MODEL this route tests is still the owner's reasoning model first — that ordering is
      // what "test my setup" has always meant here, and the chokepoint's own default order is
      // different. Passed as an explicit override so the chokepoint does the spending and this route
      // keeps deciding what it is testing.
      const prefsRecord = await storage.getMemory(gaii, 'openrouter.settings');
      const prefs = (prefsRecord?.value as Record<string, unknown>) ?? {};
      const model = (prefs.reasoningModel as string) || (prefs.executionModel as string) || (prefs.model as string) || 'openrouter/free';

      try {
        // A connectivity test is a real, billable completion. It goes through the chokepoint like
        // every other one — which also means it is refused once the owner's daily budget is spent,
        // and says so.
        await completeForOwner(storage, config, gaii, {
          prompt: 'Reply with exactly: OK', model, appId: TEST_APP_ID, caller: aiCallerOf(req, config.nodeId).caller,
        });
        // The model this route was ASKED to test, not what the provider echoed — unchanged.
        res.json(success(config.nodeId, { ok: true, model }));
      } catch (e) {
        const m = routeFailure(e, 'POST /v1/openrouter/test');
        return res.status(m.status).json(error(config.nodeId, m.code, m.message, m.status, m.details));
      }
    });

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
