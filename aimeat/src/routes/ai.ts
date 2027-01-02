/**
 * @file ai.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description App-level AI completion endpoint. Sibling of /v1/openrouter/complete
 *   but without the project-id gate: any logged-in owner (or agent with `ai:use`
 *   scope) can call it from a sandboxed app or extension. The actual completion,
 *   budget enforcement, key decrypt, and usage accounting live in the shared
 *   services/ai/completion.ts module (also used by the scheduler's `ai` jobs);
 *   this router is a thin HTTP wrapper + the owner-only settings/usage endpoints.
 * @structure
 *   - POST /v1/ai/complete       — owner or any token with ai:use scope, runs one completion
 *   - POST /v1/ai/transcribe     — same gate, speech-to-text over a stored (or inline) audio file
 *   - GET  /v1/ai/available      — owner or ai:use token, boolean "is AI configured?" probe
 *   - GET  /v1/ai/usage          — owner-only, today's spend per-app breakdown
 *   - GET  /v1/ai/usage/history  — owner-only, per-day spend series + 24h/7d/30d rollups (charts)
 *   - GET  /v1/admin/ai-usage    — operator-only, cross-user AI-spend aggregate (admin dashboard)
 *   - POST /v1/ai/settings       — owner, or the owner's agent with memory:write-reserved and
 *                                  memory:write-as-owner; update budget/quotas/allowlist
 *   - GET  /v1/ai/settings       — owner-only, read budget/quotas/allowlist and the voice limit
 * @usage
 *   import { aiRouter } from './routes/ai.js';
 *   app.use(aiRouter(config, storage));
 * @version-history
 *   2027-01-02 — /complete and /image refuse an app_id that is not text, 400 INVALID_BODY, before the call is
 *     counted; /transcribe does through voiceAppId.
 *   2026-12-29 — The limits of /transcribe and /image are read from ROUTE_WAIT_MS, which their callers wait
 *     for; the values are the same.
 *   2026-12-28 — /transcribe answers another app's name with 403 APP_ID_MISMATCH and its details again; since
 *     the change below it was REQUEST_ERROR.
 *   2026-12-28 — A stored file of /complete, /transcribe and /image is read for the models that will really
 *     answer, and the call is held to the ones the file allows (services/ai/call-models.ts; security review
 *     portion 89).
 *   2026-12-22 — /complete, /transcribe and /image refuse an app grant without storage:read a stored file it
 *     did not make itself, with 403 SCOPE_DENIED (services/ai/use-reach.ts; security review portion 33).
 *   2026-12-23 — POST /v1/ai/config takes app_allowlist, the apps that may use the AI (decision D3, portion 31).
 *   2026-12-22 — GET /v1/ai/settings answers `version`, and POST takes it back as `if_version`: a save made
 *     from settings that changed meanwhile is 409 VERSION_CONFLICT (security review portion 31, round 6).
 *   2026-12-22 — POST /v1/ai/settings takes `repair`: what is not valid is taken out of the settings as
 *     stored, so a page read earlier replaces no valid list or limit (security review portion 31, round 5).
 *   2026-12-22 — POST /v1/ai/transcribe and /v1/ai/image count the call before they read stored files, and
 *     POST /v1/ai/settings refuses a wrong app_allowlist, app_quotas or daily_budget_usd and a field name it
 *     does not know (services/ai/app-limits.ts); GET names a stored value of the wrong shape in `problems`
 *     (security review portion 31, F-6e0370d5a2, F-205c85a6da).
 *   2026-12-22 — POST /v1/ai/transcribe finishes and settles its call when the client leaves, as
 *     POST /v1/ai/image does: the provider bills the recording either way (security review portion 31).
 *   2026-12-14 — POST /v1/ai/config: the owner's AI budget and model choices, propose-then-confirm,
 *     through services/operator-ai/operator-ai-config.ts, the node MCP tool's function, for the CLI and connector tool.
 *   2026-11-26 — POST /v1/ai/settings refuses an operator service's agent (operator-services/write-fence.ts).
 *   2026-11-14 — GET /v1/ai/settings admits the caller POST /v1/ai/settings admits, through the same gate:
 *     the owner's agent holding memory:write-reserved and memory:write-as-owner reads its owner's
 *     settings, as aimeat_operator_ai_config shows them (structure programme 2026-11, unit 2b, B17).
 *   2026-11-08 — The files, the audio and the input pictures of a call are read with { storage, config }, so a package file asks the labels its version keeps, as GET /v1/pub does (services/ai-inputs/inputs.ts readAiFile; secaudit2026nov08b round 15b).
 *   2026-11-04 — The payer is the request's caller's (`callerOf(req).payer`), the answer aiPayerOf gave
 *     (codebase analysis 2026-11-03, item B1).
 *   2026-11-02 — An ecosystem app's call is paid by its owner as the owner's app (aiPayerOf); its
 *     picture stays in its own namespace (secaudit2026nov02d round 13).
 *   2026-10-31 — POST /v1/ai/image takes gen_rules_bypass (the owner in person only) and answers
 *     gen_rules: what each generation rule did (services/ai-record/gen-rules.ts).
 *   2026-10-21 — POST /v1/ai/image with public: true asks the node's publish gate as POST /v1/storage
 *     does: a caller the owner is asked about gets the picture stored private (with its download_url)
 *     and a file request, answered 202 with `publish_request`; the owner's approval makes it public.
 *     The owner in person, a caller holding publish:public and a node with the gate off get a public
 *     picture at once, as before (secaudit 2026-10, ai-image public picture past the publish gate).
 *   2026-10-20 — A private picture's download token names the stored file's version (createdAt), as
 *     every download token now must (services/stored-files/download-token.ts).
 *   2026-10-18 — POST /v1/ai/settings merges into `openrouter.settings` on the record's version
 *     (updatePrivateRecord), so an agent cap or an MCP AI config change written at the same moment
 *     persists (wish-ei-atomisen-kirjoituksen-107-avointa-kohtaa-korjataan-raha-j).
 *   2026-10-18 — POST /v1/ai/image takes `reference_images` (up to 16 stored pictures or data: URLs the
 *     model works from) and `mask` (a PNG that marks the area of the first reference to redraw), and
 *     answers `reference_count` and `mask_mode` (Comicland v3 A-1, A-2).
 *   2026-10-16 — POST /v1/ai/settings admits the owner's agent holding memory:write-reserved and
 *     memory:write-as-owner, the words aimeat_operator_ai_config asks on the node MCP, and writes the
 *     owner's record (resolveWriteTarget); the connector's copy of the tool calls this route (QA audit D2-02).
 *   v1.x — 2026-10-13 — GET /v1/ai/settings also answers `limits.stt_max_mb`, the other limit the
 *     removed /v1/openrouter/settings served, so 4.0.0 serves both.
 *   v1.x — 2026-10-12 — GET and POST /v1/ai/settings are no longer deprecated and stay in node 4.0.0:
 *     the daily budget, the per-app caps and the app allowlist have no other REST route. GET answers
 *     `limits.voice_msg_max_seconds`, which the inbox read from the removed /v1/openrouter/settings.
 *   v1.x — 2026-10-08 — /complete, /transcribe and /image answer a failure that is not a provider's as
 *     500 INTERNAL_ERROR (nodeFailureOf), not 502 PROVIDER_ERROR; a provider's refusal keeps its own
 *     status (422 PROVIDER_REJECTED, 429 with Retry-After). /image answers width and height,
 *     /transcribe `segments` on a verbose call and `seconds` null when unmeasured (aiprov plan, A8, A13).
 *   v1.x — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *   v1.x — 2026-10-05 — Operator checks ask isOperatorCaller/operatorOverride: the operator's agent holding operator:admin passes as on MCP, and a pass in another person's account writes the operator trail (secaudit 2026-10, C2).
 *   v1.x — 2026-10-03 — GET /v1/ai/usage answers `per_agent`: each agent's spend today, split by app,
 *     or by endpoint for a call that named no app (services/ai-usage-record.ts).
 *   v1.x — 2026-09-30 — /complete and /transcribe answer `classification_warnings` when a file or the
 *     audio the model was given is warning-classified (TARGET-082 review, item 2). A file the
 *     classification keeps from every model answers its own 403 CLASSIFIED on both; /complete said
 *     502 PROVIDER_ERROR and /transcribe left it to the global error handler.
 *   v1.x — 2026-09-29 — /complete's files and /transcribe's audio are read with the caller's
 *     classification reader (TARGET-082).
 *   v1.x — 2026-09-28 — AI roles: /complete, /transcribe and /image take `role` (1 to 300 characters,
 *     readCallRole), the AI role the call runs as; a named model or provider wins over it.
 *   v1.x — 2026-09-28 — Capabilities (System 2, V5): /complete takes `files` (services/ai-inputs/call-files.ts);
 *     GET /v1/ai/available asks the gate a text call runs, instead of the old OpenRouter setting;
 *     POST /v1/ai/image answers a signed download_url for a private picture, so an app with only
 *     ai:use can show it (found by the V5 browser check).
 *   v1.x — 2026-09-28 — Providers (System 2, V3): /complete, /transcribe and /image take `provider` (an id or a
 *     type) and `fallback`, and answer the `route`; GET and POST /v1/ai/settings are deprecated (legacyAiSettingsRoute).
 *   v1.x — 2026-09-28 — The model policy (System 2, V2): the three AI routes pass who is calling (owner, agent,
 *     verified app) to the gate, return a policy refusal's details, and /v1/ai/complete says policy_chose_model.
 *   v1.x — 2026-09-20 — POST /v1/ai/complete and GET /v1/ai/available resolve the payer with
 *     aiPayerOf: an agent's call is paid by its owner, in the agent's name. Ruled by the developer;
 *     until now an agent paid from its own namespace, and its owner's key never paid for it.
 *   v1.x — 2026-09-19 — upsertMemory is services/record/private-record.ts, shared with services/decide/.
 *   v1.x — 2026-11-21 — POST /v1/ai/complete answers `warnings` when the provider package changed
 *     or left out part of the call (docs/pitfalls.md §98).
 *   v1.x — 2026-09-13 — POST /v1/ai/complete answers finish_reason and truncated beside content.
 *   v1.x — 2026-08-28 — /v1/ai/image answers with the service's fetchUrl: the anonymous /v1/pub/
 *     form for a public image, the owner-authenticated /v1/storage/ form for a private one. The
 *     hand-built public URL answered 401 to every visitor (first imagery-pipeline demo).
 *   v1.x — 2026-08-16 — POST /v1/ai/image. The bytes land in the caller's storage and the answer is
 *     a key and a URL, never base64: a picture returned inline would travel through a tool result
 *     and an agent's context for nothing. Gated with requireScope('ai:use') as middleware as well
 *     as the in-handler check, so the route says which permission it needs where an audit can read
 *     it; an owner session bypasses scopes, so the two admit the same callers.
 *   v1.0.0 — 2026-05-29 — Initial: app-level AI calls with budget enforcement
 *   v1.1.0 — 2026-06-03 — Delegate completion to services/ai/completion.ts (shared
 *     with the scheduler); route is now a thin wrapper.
 *   v1.2.0 — 2026-06-24 — Accept an optional `images` array (data:/https URLs) on
 *     /v1/ai/complete for vision-capable models (Secretary doc/image intake).
 *   v1.3.0 — 2026-06-25 — Gate is role-agnostic on the ai:use scope so app-grant tokens
 *     (sandboxed apps on the isolated app origin) can spend the owner's AI budget; add
 *     GET /v1/ai/available so such apps can gate their UI without owner-only settings.
 *   v1.4.0 — 2026-07-05 — Add GET /v1/ai/usage/history (owner per-day series + rollups) and
 *     GET /v1/admin/ai-usage (operator cross-user aggregate) backing the AI-spend charts.
 *   v1.6.0 — 2026-08-01 — POST /v1/ai/transcribe: speech-to-text on the owner's own key, behind the
 *     same gate, the same daily budget and the same usage ledger as completions. Audio comes from a
 *     storage key resolved against the CALLER's namespace (an inline base64 fallback is capped hard),
 *     so the endpoint cannot be pointed at another account's files.
 *   v1.5.0 — 2026-08-01 — TARGET-058: /v1/ai/complete carries the minted provenance record in
 *     `meta.provenance` and in the AI-Disclosure / Link response headers. The `data` shape is
 *     untouched, so nothing that reads `content` changes.
 *   v1.7.0 — 2026-08-11 — Security audit H-2: the gate's owner branch excludes agent and ecosystem
 *     sessions, matching requireScope. An agent now needs `ai:use` to spend the owner's AI budget,
 *     which is what the endpoint always said and not what it enforced while agent tokens carried the
 *     owner's roles.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole, requireScope } from '../auth/middleware.js';
import { assertAiUseAllowed } from '../auth/ai-gate.js';
import { aiCallerOf } from './ai-policy.js';
import { callerOf } from '../middleware/caller.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { aiCallLimit } from '../middleware/ai-call-limit.js';
import { retryAfterOf, type AiCallLimitMark } from '../services/account/limits.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import { recordAccountEvent } from '../services/account/events.js';
import {
  completeForOwner, prepareAiCall, AiCompletionError, getTodayUsage, getDailyBudgetUsd,
  DEFAULT_DAILY_BUDGET_USD,
} from '../services/ai/completion.js';
import { nodeFailureOf } from '../services/ai-record/errors.js';
import { getAdminAiUsage } from '../services/usage/ai-usage-admin.js';
import { getUsageHistory } from '../services/ai/usage-history.js';
import { aiSettingsBodyProblem, aiSettingsProblems, aiSettingsVersion, repairedAiSettings, type RepairableSetting } from '../services/ai/app-limits.js';
import { modelsOfAiCall } from '../services/ai/call-models.js';
import { ROUTE_WAIT_MS } from '../services/ai/turn-timeout.js';
import { transcribeForOwner } from '../services/ai/transcription.js';
import { APP_ID_NOT_TEXT, registerVoiceRoutes, voiceAppId } from './ai-voice.js';
import { notText } from '../utils/text-fields.js';
import { generateForOwner, readImagePrompt } from '../services/ai/image.js';
import { assertStoredAudioSize, countCallBeforeFiles, readCallFiles, readCallerAudio, readImageInputs } from '../services/ai-inputs/call-files.js';
import { aiReadViewerOf } from '../services/ai/read-viewer.js';
import { startedByOf } from '../services/ai-jobs/starter.js';
import { readCallRole } from '../services/ai/call-guards.js';
import { generateDownloadToken } from '../services/stored-files/download-token.js';

/** How long the signed address of a private picture loads without a sign-in. */
const IMAGE_DOWNLOAD_TTL_SECONDS = 3600;
import { servedProvenanceOf, envelopeMeta, setProvenanceHeaders } from '../services/ai/provenance-marks.js';
import { updatePrivateRecord } from '../services/record/private-record.js';
import { UNCHANGED } from '../services/record-cas.js';
import { readerFor, warningsNote } from '../services/classification/reader.js';
import { ClassificationError } from '../services/classification/labels.js';
import { isOperatorCaller } from '../services/operator/override.js';
import { resolveWriteTarget } from '../services/record/write-target.js';
import { operatorServiceWriteRefusal } from '../services/operator-services/write-fence.js';
import { parseGenRulesBypass } from '../services/ai-record/gen-rules.js';
import { z } from 'zod';
import { validateBody } from '../models/schemas.js';
import { zodShapeFor } from '../tool-catalog/zod-shape.js';
import { operatorAiConfig } from '../services/operator-ai/operator-ai-config.js';

/** The body POST /v1/ai/config takes: the MCP tool's input, from its catalog entry. */
const AiConfigBody = z.object(zodShapeFor('aimeat_operator_ai_config')).strict();

/** ~6 MB of audio once decoded. Inline base64 is the fallback path, so it is bounded well below the
 *  JSON body limit; anything real goes through storage. */
const INLINE_AUDIO_MAX_CHARS = 8_000_000;

export function aiRouter(config: AimeatConfig, storage: Storage): Router {
  const router = Router();
  registerVoiceRoutes(router, config, storage);
  const resolve = (req: Request) => resolveIdentity(req.auth!, config.nodeId);
  // GET /v1/ai/available keeps the per-principal path limiter: it starts no AI call, so it does not
  // draw on the account's AI call limit. /transcribe and /image are counted in their services
  // (transcribeForOwner, generateForOwner), which aimeat_ai_transcribe and aimeat_image_generate
  // share; a call with stored files is counted here, before they are read (countCallBeforeFiles).
  // /complete reaches completeForOwner, which no MCP tool calls and which schedules,
  // workflows and the classifier also call, so the route counts the account (aiCallLimit).
  const aiRateLimit = rateLimit(config.rateLimits.openrouter);
  const completeLimit = aiCallLimit(config);
  /** The account's AI call limit (services/account/limits.ts) says when to come back. */
  const setAiRetryAfter = (res: Response, e: unknown): void => {
    const s = retryAfterOf(e);
    if (s !== undefined) res.setHeader('Retry-After', String(s));
  };
  /** The answer for a failed AI call: the service's typed refusal as it is (a provider's status mapped
   *  in services/ai-record/errors.ts), anything else the node's 500 (nodeFailureOf), never 502 for it. */
  const sendAiFailure = (res: Response, e: unknown, where: string) => {
    const f = nodeFailureOf(e, where);
    setAiRetryAfter(res, f);
    return res.status(f.status).json(error(config.nodeId, f.code, f.message, f.status, f.details));
  };

  /**
   * Either the caller is an owner JWT (role=owner) OR any scoped principal
   * (agent JWT, or an app-grant token from a sandboxed app) carrying the
   * `ai:use` scope. The scope check is role-agnostic so a browser app running
   * on the isolated app origin — which holds an app-grant token (role 'app'),
   * never an owner session — can still spend the owner's AI budget once the
   * owner granted `ai:use`. Reject anything else.
   */
  // The same test the chat proxy applies, in one place (src/auth/ai-gate.ts). A permission word
  // enforced on one door and not the next is the shape the August 2026 audit kept finding.
  const gateOwnerOrAiUseAgent = (req: Request, res: Response): boolean =>
    assertAiUseAllowed(req, res, config.nodeId);

  // Whom a stored file is read for: an app grant without storage:read names only files it made itself
  // (services/ai/use-reach.ts), and every other caller reads as before.
  const viewerOf = (req: Request) => aiReadViewerOf(startedByOf(req.auth!, resolve(req)));

  // ── POST /v1/ai/complete ──
  router.post('/v1/ai/complete',
    requireAuth(), completeLimit,
    async (req: Request, res: Response) => {
      if (!gateOwnerOrAiUseAgent(req, res)) return;
      req.setTimeout(1_800_000);
      res.setTimeout(1_800_000);

      // An agent's call is paid by its owner, in the agent's name (services/caller-facts.ts payerOfPrincipal).
      const { payer: gaii, agent } = callerOf(req, config.nodeId, storage).payer;
      const {
        prompt, systemPrompt, model: modelOverride, modelRole,
        temperature, top_p, max_tokens, app_id, images, provider, fallback, files, role: roleField,
      } = req.body as {
        prompt?: string; systemPrompt?: string; model?: string;
        modelRole?: 'reasoning' | 'execution';
        temperature?: number; top_p?: number; max_tokens?: number;
        app_id?: string; images?: string[]; provider?: string; fallback?: boolean; files?: unknown; role?: unknown;
      };

      if (notText(req.body, ['app_id'])) return res.status(400).json(error(config.nodeId, 'INVALID_BODY', APP_ID_NOT_TEXT));
      // Bound the image payload (vision attachments) — keep a runaway request from ballooning.
      let imageList: string[] | undefined;
      if (images !== undefined) {
        if (!Array.isArray(images) || images.some((u) => typeof u !== 'string')) {
          return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'images must be an array of URL strings.'));
        }
        if (images.length > 8) {
          return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'images: at most 8 attachments per request.'));
        }
        imageList = images.filter((u) => u.length > 0);
      }

      try {
        // The AI role the call runs as (services/ai/roles.ts), refused before anything is read.
        const role = readCallRole(roleField);
        // Files for a model that reads them itself (the files capability), from the caller's own
        // storage or a data: URL (services/ai-inputs/call-files.ts).
        const reader = readerFor({ storage, config }, req.auth);
        const call = {
          model: modelOverride, modelRole, appId: app_id,
          // The agent's own key pays first and its daily cap applies; then the owner's key, then the server's.
          ...(agent ? { agent } : {}),
          // Whose call it is and which app the grant names, for the owner's model policy.
          ...aiCallerOf(req, config.nodeId),
          // A provider the call names (an id of the owner's, or a type) and its word on fallback.
          ...(typeof provider === 'string' && provider ? { provider } : {}),
          ...(typeof fallback === 'boolean' ? { fallback } : {}),
          ...(role ? { role } : {}),
        };
        // The models that may answer: a rule of a file asks about them (services/ai/call-models.ts).
        const models = files === undefined ? undefined
          : modelsOfAiCall(storage, config, gaii, { ...call, capability: 'files', ...(imageList?.length ? { hasImages: true } : {}) });
        const fileList = files !== undefined ? await readCallFiles({ storage, config }, reader, resolve(req), files, viewerOf(req), models) : undefined;
        const r = await completeForOwner(storage, config, gaii, {
          prompt: prompt as string, systemPrompt, temperature, topP: top_p, maxTokens: max_tokens, images: imageList,
          ...(fileList ? { files: fileList } : {}), ...call, ...(models ? { models } : {}),
        });
        // TARGET-058: the provenance of the bytes we are about to hand back, on the ONE envelope
        // carrier. `meta`, never `data` — the `data` shape is what every published app reads, and it
        // is unchanged, so an app that ignores provenance keeps working and one that wants it finds
        // it in the same place on every route that serves generated content.
        //
        // The caller is the owner (or an app spending the owner's budget), so they see the whole
        // record rather than the public projection: it is their own generation.
        const prov = r.provenance ? servedProvenanceOf(config, r.provenance, { full: true }) : undefined;
        setProvenanceHeaders(res, prov);
        res.json(success(config.nodeId, {
          content: r.content,
          model: r.model,
          // Additive: why the provider stopped, and whether that was a length cut. A cut answer used
          // to arrive exactly like a finished one.
          finish_reason: r.finishReason,
          truncated: r.truncated,
          // Additive: what the provider package changed or left out of the call (a setting the
          // model does not take, an output cap it filled in). Absent when it said nothing.
          ...(r.warnings ? { warnings: r.warnings } : {}),
          // Additive: the owner's model policy chose the model, because the one that would have
          // answered is not allowed or nobody chose one. Absent otherwise.
          ...(r.policyChoseModel ? { policy_chose_model: true } : {}),
          // Additive: who chose the provider, who answered, and every attempt (System 2, V3).
          route: r.route,
          usage: {
            prompt_tokens: r.usage.promptTokens,
            completion_tokens: r.usage.completionTokens,
            total_tokens: r.usage.totalTokens,
            cost_usd: r.usage.costUsd,
            cost_exact: r.usage.costExact,
          },
          budget: {
            daily_budget_usd: r.budget.dailyBudgetUsd,
            spent_today_usd: r.budget.spentTodayUsd,
            remaining_usd: r.budget.remainingUsd,
          },
          // Additive: the warning-classified files the model was given (TARGET-082 review, item 2).
          ...warningsNote(reader),
        }, undefined, envelopeMeta(prov)));
      } catch (e) {
        // A file no model may read is refused before the call, and said as that, not as a provider fault.
        if (e instanceof ClassificationError) return res.status(e.status).json(error(config.nodeId, e.code, e.message));
        return sendAiFailure(res, e, 'POST /v1/ai/complete');
      }
    });

  // ── POST /v1/ai/transcribe ── speech-to-text, gated identically to /complete.
  //
  // Two audio sources, and the ORDER matters: `storage_key` is the real one. The bytes of anything
  // worth transcribing are already on this node (a voice message attachment, an uploaded recording),
  // so reading them here avoids a pointless round trip through the browser and the base64 inflation
  // that comes with it. `audio_base64` exists for the case where a browser recorded something it has
  // not stored yet, and is capped hard because it travels inside a JSON body.
  //
  // The key is resolved against the CALLER's own namespace — never an owner supplied in the body —
  // so one account cannot transcribe another's files. A key belonging to someone else answers 404
  // rather than 403: whether it exists is not information this route gives away.
  router.post('/v1/ai/transcribe',
    requireAuth(),
    async (req: Request, res: Response) => {
      if (!gateOwnerOrAiUseAgent(req, res)) return;
      req.setTimeout(ROUTE_WAIT_MS['/v1/ai/transcribe']);
      res.setTimeout(ROUTE_WAIT_MS['/v1/ai/transcribe']);

      const gaii = resolve(req);
      const { storage_key, audio_base64, mime, filename, model, language, verbose, app_id, temperature, provider, fallback, role: roleField } = req.body as {
        storage_key?: string; audio_base64?: string; mime?: string; filename?: string;
        model?: string; language?: string; verbose?: boolean; app_id?: string; temperature?: number;
        provider?: string; fallback?: boolean; role?: unknown;
      };
      let role: string | undefined;
      try { role = readCallRole(roleField); } catch (e) {
        const r = e as AiCompletionError;
        return res.status(r.status).json(error(config.nodeId, r.code, r.message));
      }
      let appId: string | undefined;
      try { appId = voiceAppId(req, app_id); } catch (e) { return sendAiFailure(res, e, 'POST /v1/ai/transcribe'); }

      let audio: { data: Buffer; mime: string; filename: string };
      let limit: AiCallLimitMark | undefined;
      const reader = readerFor({ storage, config }, req.auth);
      const temperatureOk = temperature === undefined
        || (typeof temperature === 'number' && Number.isFinite(temperature) && temperature >= 0 && temperature <= 1);
      // The audio is looked up under the caller; the call is PAID by the human, in the agent's name,
      // exactly as /v1/ai/complete does (services/caller-facts.ts payerOfPrincipal).
      const { payer, agent } = callerOf(req, config.nodeId, storage).payer;
      const call = {
        model, appId, ...(agent ? { agent } : {}), ...aiCallerOf(req, config.nodeId),
        ...(typeof provider === 'string' && provider ? { provider } : {}),
        ...(typeof fallback === 'boolean' ? { fallback } : {}),
        ...(role ? { role } : {}),
      };
      // The models that may answer: a rule of a stored recording asks about them (services/ai/call-models.ts).
      const models = modelsOfAiCall(storage, config, payer, { op: 'transcribe', ...call });

      if (typeof storage_key === 'string' && storage_key) {
        if (!temperatureOk) return res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'temperature must be 0..1.'));
        let found: Awaited<ReturnType<typeof readCallerAudio>>;
        try {
          // Its size and the account's AI call limit first: a refused call loads no bytes.
          await assertStoredAudioSize({ storage, config }, gaii, storage_key, viewerOf(req));
          limit = await countCallBeforeFiles(config, payer);
          found = await readCallerAudio({ storage, config }, reader, gaii, storage_key, { mime, filename, models });
        } catch (e) {
          if (e instanceof AiCompletionError) return sendAiFailure(res, e, 'POST /v1/ai/transcribe');
          if (!(e instanceof ClassificationError)) throw e;
          return res.status(e.status).json(error(config.nodeId, e.code, e.message));
        }
        if (!found) {
          return res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such file in your storage.'));
        }
        audio = found;
      } else if (typeof audio_base64 === 'string' && audio_base64) {
        // A base64 string is 4/3 of the bytes it carries, and it has to fit the JSON body limit —
        // a separate ceiling from the storage quota, which is exactly the trap that made large
        // message attachments fail mysteriously before they moved to presigned upload.
        if (audio_base64.length > INLINE_AUDIO_MAX_CHARS) {
          return res.status(400).json(error(config.nodeId, 'AUDIO_TOO_LARGE',
            `Inline audio is limited to ~${Math.round(INLINE_AUDIO_MAX_CHARS * 0.75 / 1048576)} MB. Upload it to storage and pass storage_key instead.`));
        }
        audio = {
          data: Buffer.from(audio_base64, 'base64'),
          mime: mime || 'audio/webm',
          filename: filename || 'audio.webm',
        };
      } else {
        return res.status(400).json(error(config.nodeId, 'INVALID_BODY',
          'Provide storage_key (preferred) or audio_base64.'));
      }

      try {
        if (!temperatureOk) throw new AiCompletionError('INVALID_BODY', 400, 'temperature must be 0..1.');
        // No cancel on a client disconnect: the provider bills the whole recording either way, and
        // only its answer says what it cost, so the call runs on and is settled.
        const r = await transcribeForOwner(storage, config, payer, {
          ...(limit ? { limit } : {}),
          audio, language, verbose: !!verbose, temperature, ...call, models,
        });
        const prov = r.provenance ? servedProvenanceOf(config, r.provenance, { full: true }) : undefined;
        setProvenanceHeaders(res, prov);
        res.json(success(config.nodeId, {
          text: r.text,
          model: r.model,
          language: r.language ?? null,
          seconds: r.seconds,
          ...(r.segments ? { segments: r.segments } : {}),
          route: r.route,
          usage: {
            total_tokens: r.usage.totalTokens,
            cost_usd: r.usage.costUsd,
            cost_exact: r.usage.costExact,
          },
          budget: {
            daily_budget_usd: r.budget.dailyBudgetUsd,
            spent_today_usd: r.budget.spentTodayUsd,
            remaining_usd: r.budget.remainingUsd,
          },
          // Additive: the audio was warning-classified (TARGET-082 review, item 2).
          ...warningsNote(reader),
        }, undefined, envelopeMeta(prov)));
      } catch (e) {
        return sendAiFailure(res, e, 'POST /v1/ai/transcribe');
      }
    });

  // ── POST /v1/ai/image ── generate an image on the owner's key.
  // The bytes land in the caller's own storage and the answer is a key and a URL, never base64: a
  // picture returned inline would travel through a tool result and an agent's context for nothing,
  // and this node already has a place where bytes live and can be pointed at.
  // requireScope('ai:use') as MIDDLEWARE rather than only the in-handler gate: an owner session
  // bypasses scopes there, so it admits exactly who gateOwnerOrAiUseAgent admits, and it says so
  // where the route-scope audit can read it. The in-handler gate stays because it also refuses an
  // owner-role token that is really an agent or an ecosystem app, which a scope word cannot express.
  router.post('/v1/ai/image',
    requireAuth(), requireScope('ai:use'),
    async (req: Request, res: Response) => {
      if (!gateOwnerOrAiUseAgent(req, res)) return;
      req.setTimeout(ROUTE_WAIT_MS['/v1/ai/image']);
      res.setTimeout(ROUTE_WAIT_MS['/v1/ai/image']);

      // Paid by the human, in the agent's name, like /v1/ai/complete; the picture lands in the
      // payer's storage, which is where the MCP tool has always put it. An ecosystem app's picture
      // stays in its own namespace, where it has always landed, while its owner pays.
      const { payer: gaii, agent, ecoApp } = callerOf(req, config.nodeId, storage).payer;
      const holder = ecoApp ? resolve(req) : gaii;
      const { prompt, model, size, storage_key, public: isPublic, app_id, provider, fallback, role: roleField, reference_images, mask, gen_rules_bypass } = req.body as {
        prompt?: string; model?: string; size?: string; storage_key?: string;
        public?: boolean; app_id?: string; provider?: string; fallback?: boolean; role?: unknown;
        reference_images?: unknown; mask?: unknown; gen_rules_bypass?: unknown;
      };
      if (notText(req.body, ['app_id'])) return res.status(400).json(error(config.nodeId, 'INVALID_BODY', APP_ID_NOT_TEXT));
      // Who may bypass a rule is the service's decision (the owner in person); the shape is read here.
      const bypass = parseGenRulesBypass(gen_rules_bypass);
      if ('problem' in bypass) return res.status(400).json(error(config.nodeId, 'INVALID_BODY', bypass.problem));

      try {
        const role = readCallRole(roleField);
        // The pictures the model works from, read under the caller's classification reader before
        // anything is spent (services/ai-inputs/call-files.ts readImageInputs) and after the call is counted,
        // so a call over the account's limit loads none of them.
        const hasInputs = reference_images !== undefined || mask !== undefined;
        if (hasInputs) readImagePrompt(prompt);
        const limit = hasInputs ? await countCallBeforeFiles(config, gaii) : undefined;
        const call = {
          model, appId: app_id, ...(agent ? { agent } : {}), ...aiCallerOf(req, config.nodeId),
          ...(typeof provider === 'string' && provider ? { provider } : {}),
          ...(typeof fallback === 'boolean' ? { fallback } : {}),
          ...(role ? { role } : {}),
        };
        // The models that may answer: a rule of an input picture asks about them (services/ai/call-models.ts).
        const models = modelsOfAiCall(storage, config, gaii, { op: 'image', ...call });
        const inputs = hasInputs
          ? await readImageInputs({ storage, config }, readerFor({ storage, config }, req.auth), resolve(req), { references: reference_images, mask }, gaii, viewerOf(req), models)
          : undefined;
        // No cancel on a client disconnect: the picture is stored and billed when it arrives, as it
        // always has been, because a provider may charge for a generation the node stopped reading.
        const r = await generateForOwner(storage, config, gaii, {
          prompt: prompt ?? '', size, storageKey: storage_key, ...(holder !== gaii ? { storeIn: holder } : {}),
          publicVisibility: isPublic === true, ...call, models,
          // A public picture asks the node's publish gate as POST /v1/storage asks it for the same
          // bytes: a caller the owner is asked about gets it private, with a request (202 below).
          publishGate: { caller: callerOf(req, config.nodeId, storage), ...(req.auth!.app ? { app: req.auth!.app } : {}) },
          ...(inputs?.references.length ? { references: inputs.references } : {}),
          ...(inputs?.mask ? { mask: inputs.mask } : {}),
          ...(bypass.bypass ? { genRulesBypass: bypass.bypass } : {}), ...(limit ? { limit } : {}),
        });
        const prov = r.provenance ? servedProvenanceOf(config, r.provenance, { full: true }) : undefined;
        setProvenanceHeaders(res, prov);
        // A private picture's `url` needs a sign-in with storage:read, which an <img> sends no header
        // for and an app holding only ai:use does not have. A signed address that loads without a
        // sign-in for an hour lets the caller show what it just paid for (System 2, V5).
        const download = r.visibility !== 'public'
          ? await generateDownloadToken({ sub: holder, key: r.storageKey, mimeType: r.mime, size: r.sizeBytes, version: r.createdAt }, IMAGE_DOWNLOAD_TTL_SECONDS)
          : null;
        // 202 when the picture was stored private and making it public waits for the owner, as the
        // storage upload answers it.
        res.status(r.publishRequest ? 202 : 200).json(success(config.nodeId, {
          storage_key: r.storageKey,
          mime_type: r.mime,
          size: r.sizeBytes,
          width: r.width,
          height: r.height,
          model: r.model,
          visibility: r.visibility,
          ...(r.publishRequest ? { publish_request: r.publishRequest } : {}),
          ...(r.warnings?.length ? { warnings: r.warnings } : {}),
          ...(download ? { download_url: `${config.baseUrl}/v1/download/${download}`, download_expires_in_seconds: IMAGE_DOWNLOAD_TTL_SECONDS } : {}),
          // The URL that loads for the audience the visibility implies — the service builds it
          // once. A public image handed back as /v1/storage/ answered 401 to everyone but the
          // owner, discovered by the first imagery-pipeline demo.
          url: r.fetchUrl,
          route: r.route,
          reference_count: r.referenceCount,
          ...(r.maskMode ? { mask_mode: r.maskMode } : {}),
          gen_rules: r.genRules,
          usage: { cost_usd: r.usage.costUsd, cost_exact: r.usage.costExact },
          budget: {
            daily_budget_usd: r.budget.dailyBudgetUsd,
            spent_today_usd: r.budget.spentTodayUsd,
            remaining_usd: r.budget.remainingUsd,
          },
        }, [
          { description: 'Download the image', method: 'GET', url: r.fetchUrl },
        ], envelopeMeta(prov)));
      } catch (e) {
        // A picture no model may read is refused before the call, and said as that, as /complete does.
        if (e instanceof ClassificationError) return res.status(e.status).json(error(config.nodeId, e.code, e.message));
        return sendAiFailure(res, e, 'POST /v1/ai/image');
      }
    });

  // ── GET /v1/ai/available ── lightweight "can I run AI?" probe.
  // Owner-only `/v1/ai/settings` (which exposes hasApiKey) is NOT reachable by an app-grant
  // token, so a sandboxed app cannot use it to decide whether to show its AI affordances. This
  // endpoint answers just the boolean, gated identically to /complete (owner OR ai:use scope), so
  // an app can gate its UI without owner privileges. Resolves the owner from the caller's identity
  // (app tokens resolve to the owner GHII), matching the key completeForOwner will actually read.
  router.get('/v1/ai/available',
    requireAuth(), aiRateLimit,
    async (req: Request, res: Response) => {
      if (!gateOwnerOrAiUseAgent(req, res)) return;
      // The same payer the completion door resolves, so the answer here is the answer there: for an
      // agent, its own key or its owner's.
      const { payer: gaii, agent } = callerOf(req, config.nodeId, storage).payer;
      // The gate a text call runs, spending nothing (System 2, V5): available when a call would find
      // a provider now. It had read only the old OpenRouter setting, so an owner whose text runs on
      // another provider, or on the node's own, was told no. A spent budget is a refusal of its own
      // and does not make the capability unavailable.
      let available = true;
      try {
        await prepareAiCall(storage, config, gaii, { ...(agent ? { agent } : {}), ...aiCallerOf(req, config.nodeId) });
      } catch (e) {
        available = e instanceof AiCompletionError && ['QUOTA_EXHAUSTED', 'APP_QUOTA_EXHAUSTED', 'AGENT_QUOTA_EXHAUSTED'].includes(e.code);
      }
      res.json(success(config.nodeId, { available }));
    });

  // ── GET /v1/ai/usage ── today's spend breakdown
  router.get('/v1/ai/usage',
    requireAuth(), requireRole('owner'),
    async (req: Request, res: Response) => {
      const gaii = resolve(req);
      const usage = await getTodayUsage(storage, gaii);
      const prefsRecord = await storage.getMemory(gaii, 'openrouter.settings');
      const prefs = (prefsRecord?.value as Record<string, unknown>) ?? {};
      const dailyBudget = getDailyBudgetUsd(prefs);
      res.json(success(config.nodeId, {
        date: usage.date,
        daily_budget_usd: dailyBudget,
        spent_today_usd: usage.total_cost_usd,
        remaining_usd: Math.max(0, dailyBudget - usage.total_cost_usd),
        total_calls: usage.total_calls,
        total_tokens: usage.total_tokens,
        per_app: usage.per_app,
        // Which of the owner's agents spent what today, each split by app or endpoint.
        per_agent: usage.per_agent ?? {},
      }));
    });

  // ── GET /v1/ai/usage/history ── owner-only, per-day spend series + 24h/7d/30d rollups (per-app).
  // Reads the retained ai-usage.<gaii>.<day> records; feeds the profile home card + Generator chart.
  router.get('/v1/ai/usage/history',
    requireAuth(), requireRole('owner'),
    async (req: Request, res: Response) => {
      const gaii = resolve(req);
      const days = Number(req.query.days);
      const history = await getUsageHistory(storage, gaii, Number.isFinite(days) ? days : 30);
      const prefsRecord = await storage.getMemory(gaii, 'openrouter.settings');
      const prefs = (prefsRecord?.value as Record<string, unknown>) ?? {};
      res.json(success(config.nodeId, {
        daily_budget_usd: getDailyBudgetUsd(prefs),
        ...history,
      }));
    });

  // ── GET /v1/admin/ai-usage ── operator-only cross-user AI-spend aggregate (per-app + per-user).
  // Note: per-app attribution uses the self-reported app_id (spoofable) — fine for reporting, not a
  // security boundary. Backs the admin dashboard "AI Apps Usage" tab.
  router.get('/v1/admin/ai-usage',
    requireAuth(),
    async (req: Request, res: Response) => {
      if (!(await isOperatorCaller(storage, req.auth))) {
        return res.status(403).json(error(config.nodeId, 'ACCESS_DENIED', 'Operator role required.'));
      }
      const from = typeof req.query.from === 'string' ? req.query.from : undefined;
      const to = typeof req.query.to === 'string' ? req.query.to : undefined;
      const data = await getAdminAiUsage(storage, { from, to });
      res.json(success(config.nodeId, data));
    });

  // ── GET /v1/ai/settings ── the budget, the per-app caps, the allowlist, and the node's voice limit.
  // Not removed in 4.0.0: nothing under /v1/ai/providers holds these. `limits` is the voice recorder's
  // ceiling, which the inbox read from GET /v1/openrouter/settings until that route was removed.
  // WHO. The caller POST /v1/ai/settings admits, through the same gate: the owner in person, or their
  // agent holding memory:write-reserved and memory:write-as-owner, which reads the owner's record
  // (resolveWriteTarget). aimeat_operator_ai_config showed that agent the budget and GET refused it
  // (structure programme 2026-11, unit 2b, B17).
  router.get('/v1/ai/settings',
    requireAuth(), requireRole('agent'), requireScope('memory:write-reserved'),
    async (req: Request, res: Response) => {
      const target = resolveWriteTarget(req, config, true);
      if ('deny' in target) return res.status(403).json(error(config.nodeId, target.deny.code, target.deny.message));
      const gaii = target.gaii;
      const prefsRecord = await storage.getMemory(gaii, 'openrouter.settings');
      const prefs = (prefsRecord?.value as Record<string, unknown>) ?? {};
      const problems = aiSettingsProblems(prefs);
      res.json(success(config.nodeId, {
        daily_budget_usd: getDailyBudgetUsd(prefs),
        app_quotas: (prefs.app_quotas as Record<string, unknown>) ?? {},
        app_allowlist: Array.isArray(prefs.app_allowlist) ? prefs.app_allowlist : null,
        defaults: {
          daily_budget_usd: DEFAULT_DAILY_BUDGET_USD,
          // null = an app defaults to the whole daily budget; app_quotas.<app> overrides it.
          per_app_daily_usd: null,
          max_tokens_ceiling: null,
        },
        limits: { voice_msg_max_seconds: config.voiceMsgMaxSeconds, stt_max_mb: config.sttMaxMb },
        // What a save made from this answer sends back as `if_version`.
        version: aiSettingsVersion(prefs),
        // Additive: a value stored before the write checked it, which the call checks do not read.
        ...(problems.length ? { problems } : {}),
      }));
    });

  // ── POST /v1/ai/settings ── update budget/quotas/allowlist (not removed in 4.0.0, as GET above)
  // WHO. The owner in person, or their agent holding the two words aimeat_operator_ai_config asks on
  // the node MCP: memory:write-reserved (openrouter.settings is a key the server itself trusts; the word
  // is outside every wildcard) and memory:write-as-owner (the record is the owner's, so the write is
  // redirected into the owner's namespace by resolveWriteTarget, the one place that decides it). The
  // connector's copy of the tool calls this route, so an owner-only gate refused there what the node
  // MCP allowed. requireRole('agent') keeps an app grant and an ecosystem app out (QA audit D2-02).
  router.post('/v1/ai/settings',
    requireAuth(), requireRole('agent'), requireScope('memory:write-reserved'),
    async (req: Request, res: Response) => {
      const target = resolveWriteTarget(req, config, true);
      if ('deny' in target) return res.status(403).json(error(config.nodeId, target.deny.code, target.deny.message));
      // openrouter.settings is no operator service's prefix: its agent never writes it (operator-services/write-fence.ts).
      const fenced = await operatorServiceWriteRefusal(storage, config, req.auth!.sub, 'openrouter.settings');
      if (fenced) return res.status(fenced.status).json(error(config.nodeId, fenced.code, fenced.message));
      const gaii = target.gaii;
      // The whole body has the shape the call checks read, or nothing is saved.
      const wrong = aiSettingsBodyProblem(req.body);
      if (wrong) return res.status(400).json(error(config.nodeId, wrong.code, wrong.message));
      const { daily_budget_usd, app_quotas, app_allowlist, repair, if_version } = req.body as {
        daily_budget_usd?: number | null;
        app_quotas?: Record<string, { daily_usd?: number }>;
        app_allowlist?: string[] | null;
        repair?: RepairableSetting[];
        if_version?: string;
      };
      let repaired: RepairableSetting[] = [];
      let changedMeanwhile = false;
      // Merged into the record as stored, on its version (services/record/private-record.ts), because the
      // MCP tool aimeat_operator_ai_config and an agent's daily cap write other fields of it. `repair`
      // is decided here too, on the value this write replaces: a valid one saved a moment ago stays. So is
      // `if_version`, so of two saves made from one read the second is refused.
      await updatePrivateRecord(storage, gaii, 'openrouter.settings', (cur) => {
        changedMeanwhile = if_version !== undefined && if_version !== aiSettingsVersion(cur);
        if (changedMeanwhile) return UNCHANGED;
        const fixed = repairedAiSettings(cur ?? {}, repair ?? []);
        repaired = fixed.repaired;
        const prefs = repaired.length ? fixed.prefs : { ...(cur ?? {}) };
        if (typeof daily_budget_usd === 'number') prefs.daily_budget_usd = daily_budget_usd;
        else if (repair && !repaired.length && app_quotas === undefined && app_allowlist === undefined) return UNCHANGED;
        if (app_quotas !== undefined) prefs.app_quotas = app_quotas;
        if (app_allowlist !== undefined) prefs.app_allowlist = app_allowlist;
        return prefs;
      }, ['openrouter', 'settings']);
      if (changedMeanwhile) {
        return res.status(409).json(error(config.nodeId, 'VERSION_CONFLICT',
          'The budget or the limits changed after you read them, so nothing was saved. Read the settings again, then save.',
          409, { read: 'GET /v1/ai/settings', send_back: { version: 'if_version' } }));
      }
      // Changing what the account may spend is a decision about money, and the person should be
      // able to see later that it was made and when. The row names WHAT changed, not the values —
      // a budget is on the settings page, and a feed row is not a diff.
      const changed = [
        typeof daily_budget_usd === 'number' ? 'budget' : '',
        app_quotas !== undefined || repaired.includes('app_quotas') ? 'quotas' : '',
        app_allowlist !== undefined || repaired.includes('app_allowlist') ? 'allowlist' : '',
      ].filter(Boolean).join(', ');
      if (changed) {
        void recordAccountEvent(storage, {
          ownerGhii: gaii,
          kind: 'ai_settings_changed',
          actorGaii: resolveIdentity(req.auth!, config.nodeId),
          link: '/v1/profile?tab=ai',
          data: { changed },
        }, config);
      }
      res.json(success(config.nodeId, { saved: true, ...(repair ? { repaired } : {}) }));
    });

  // ── POST /v1/ai/config ── the owner's AI budget, model choices and app list, PROPOSE-THEN-CONFIRM:
  // services/operator-ai/operator-ai-config.ts, the node MCP tool aimeat_operator_ai_config's function, with its
  // catalog schema and its word. With no fields it answers the current settings; with fields and no
  // confirm_token it changes nothing and answers the diff and a token bound to exactly that change;
  // with the token it applies. The CLI and connector tool call it for the model choices, which no
  // route an agent can reach wrote before (decision of 2026-12-14: the CLI works like MCP).
  router.post('/v1/ai/config',
    requireAuth(), requireRole('agent'), requireScope('memory:write-reserved'), validateBody(AiConfigBody, config.nodeId),
    async (req: Request, res: Response) => {
      const who = callerOf(req, config.nodeId, storage);
      const { daily_budget_usd, model, reasoning_model, execution_model, app_allowlist, confirm_token } = req.body as z.infer<typeof AiConfigBody>;
      const r = await operatorAiConfig({ storage, config }, {
        agentGaii: who.principal, ownerName: who.owner, scopes: [...who.scopes], principalView: who.principalView,
        inPerson: who.inPerson,
      }, { daily_budget_usd, model, reasoning_model, execution_model, app_allowlist, confirm_token, pipeline: 'rest.ai.config' });
      if (!r.ok) return res.status(r.status).json(error(config.nodeId, r.code, r.message));
      return res.json(success(config.nodeId, r.data));
    });

  return router;
}
