/**
 * @file src/routes/llm-proxy.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An OpenAI-compatible door in front of the node's own AI decisions, so an agent that
 *   speaks that dialect spends money under the same rules as everything else here.
 *
 *   WHY THIS EXISTS. The built-in chat runs on goose, and goose talks to a model provider directly.
 *   Its provider key is process-wide, so every person's turn would arrive on the node's key with
 *   nothing between them and it: no allowance, no daily budget, no per-app quota, no usage record,
 *   no free-model fallback when the allowance runs out. This route is that something. Point the
 *   agent's provider at it and every turn goes through the same gate `/v1/ai/complete` goes through.
 *
 *   IT DECIDES NOTHING ITSELF. Which pocket pays, which model answers, whether the allowance is
 *   spent and a free model has to answer instead of a refusal: `prepareAiCall` decides all of it,
 *   and `settleAiCall` records what happened. This file translates between OpenAI's request shape
 *   and those two, and moves bytes. A second copy of the key choice or the budget test is exactly
 *   the defect this is built to prevent.
 *
 *   THE MODEL IS THE NODE'S CHOICE, NOT THE CALLER'S. A caller naming a model is asking the node to
 *   spend on it, and the node is the one that knows whose money this is and how much is left. The
 *   owner's own preference decides, then the node's default for the role — the same order every
 *   other AI surface uses — and the answer says which model actually ran. Honouring the caller's
 *   name instead would also disable the free-model fallback, because an explicit model is
 *   deliberately left alone by `prepareAiCall`.
 * @structure
 *   - llmProxyRouter(config, storage) — POST /v1/llm/chat/completions, GET /v1/llm/models
 * @usage mounted in server-bootstrap/routes-loader.ts; an agent uses <node>/v1/llm as its base URL
 * @version-history
 *   v1.16.1 -- 2027-01-02 -- The key goes in the header the provider takes it in (keyOfTarget).
 *   v1.16.0 -- 2026-12-29 -- A call of the built-in chat's process is held to the models its attached files left it
 *     (services/chat/model-holds.ts).
 *   v1.15.1 -- 2026-12-22 -- A call that is planned again checks its provider tools again (security review
 *     portion 31, round 14).
 *   v1.15.0 -- 2026-12-22 -- The provider's answer is read under a ceiling, whole and streamed, and a slow
 *     client slows the read (F-a5fa0eb00a); the stream's usage is read with the shared line reader
 *     (services/ai/sse.ts); the call runs through runHeldCall, so an answer that never arrived is
 *     recorded on the node's key; a whole answer is read and settled when its client has left; a count
 *     the provider left out is counted from the text; a provider tool that runs a model of its own
 *     follows the model rules (security review portion 31). A provider's refusal carries the HTTP
 *     status it answered with (errors.ts httpStatusField).
 *   2026-12-16 -- A completion is held against the asking agent's daily cap while it runs (holdCallSpend),
 *     so calls side by side no longer all pass the cap (security review portion 19, F-a30c7e0db6).
 *   v1.14.3 -- 2026-12-01 -- The turn limit is read from services/ai/turn-timeout.ts, the value a tunnel forward of this route may ask for.
 *   v1.14.2 -- 2026-11-21 -- A caller that leaves aborts the provider call: the abort listens on the response's close.
 *   v1.14.1 -- 2026-11-04 -- The payer is the request's caller's (`callerOf(req).payer`), the answer aiPayerOf gave (codebase analysis 2026-11-03, item B1).
 *   v1.14.0 -- 2026-11-01 -- A call with tools says so (`requires.tools`), so its OpenRouter region must offer the model with tool calling.
 *   v1.13.0 -- 2026-10-27 -- A stream the provider answered and then broke off is settled from what came
 *     (its usage frame, else the text seen), where it was only logged; a node-key call is priced by its
 *     tools and response format too (estimate.inputTokens, services/ai/call-size.ts). secaudit2026oct26:
 *     answered-call-unsettled-on-abort, node-key-estimate-omits-call-inputs.
 *   v1.12.0 -- 2026-10-25 -- The call's size goes to prepareAiCall, so a call on the node's key is priced
 *     before it runs; its estimate is held until the call is settled or failed, and its answer is at
 *     most ai.node_key_max_output_tokens long (services/ai/node-key-hold.ts; secaudit2026oct22,
 *     node-key-allowance-precheck-unbounded-call-cost). Calls on an own key are unchanged.
 *   v1.11.0 -- 2026-10-08 -- The answer names its AI-provenance record: a whole answer is settled before it is
 *     sent and carries AI-Disclosure, Link rel="ai-provenance" and X-AIMEAT-Provenance-Id; a stream ends
 *     with an SSE comment `: aimeat-provenance id=… record_url=…` after the provider's last frame.
 *   v1.11.0 -- 2026-10-08 -- A provider's refusal goes through the one status table and reason policy
 *     (services/ai-record/errors.ts): a permanent 4xx is 422 PROVIDER_REJECTED, a moderation 403 422
 *     CONTENT_REFUSED, a 429 carries the provider's Retry-After; the reason is read from at most 4 KB,
 *     redacted, where the whole body was read without a ceiling. A failure that is not the provider's
 *     is the node's 500 (aiprov plan, A1, A2, A8).
 *   v1.10.0 -- 2026-10-07 -- A provider's key refusal is 424 INVALID_API_KEY, not 401 (PROVIDER_KEY_REFUSED_STATUS).
 *   v1.9.0 — 2026-10-05 — The AI call limit is counted per account in the service, so the MCP tools share it (secaudit 2026-10, C5).
 *     POST /v1/llm/chat/completions counts the account on the route (aiCallLimit), not per principal.
 *   v1.8.0 — 2026-10-04 — A call to OpenRouter asks for its own cost (usage.include), and a catalogue
 *     price takes the cache-read rate for cached prompt tokens: the ledger matches the charge again.
 *   v1.7.1 — 2026-10-04 — The session_id is the system message's hash alone, not the payer's, so every
 *     conversation with the same prefix reaches the provider that holds it.
 *   v1.7.0 — 2026-10-04 — A call to OpenRouter carries a session_id (cacheSessionId), so every round of a
 *     conversation reaches the provider that holds its prompt cache.
 *   v1.6.0 — 2026-10-04 — `parallel_tool_calls` is passed to the provider beside `tools`; it was dropped,
 *     so a crew could not turn parallel tool calls off on the node route (crewfive's wish). A value
 *     that is not a boolean is refused 400.
 *   v1.5.0 — 2026-10-02 — A spent own or agent key (402 from the provider) is retried once on the free
 *     router before the first byte, as /v1/ai/complete does (route-run.ts noCreditRetry).
 *   v1.4.0 — 2026-09-28 — AI roles: a call may name the AI role it runs as, in the body's `role` or
 *     the X-AIMEAT-AI-Role header (what an OpenAI-compatible client can send), passed to prepareAiCall.
 *     The caller still names no model; the owner's role decides the providers and models.
 *   v1.3.0 — 2026-09-28 — Providers (System 2 plan, V3): the owner's candidates are tried in order
 *     before the first byte, by the owner's rules; an Anthropic provider answers through the
 *     gateway's OpenAI chat converter, byte-compatible with the others; the attempts that failed
 *     before a fallback are usage rows of their own.
 *   v1.2.0 — 2026-09-28 — The model policy: the caller goes to the gate, a refusal carries its details, and
 *     GET /v1/llm/models lists only the models the owner's policy allows.
 *   v1.1.0 — 2026-09-20 — An agent's call is paid by its OWNER, in the agent's name (aiPayerOf): the
 *     agent's own key first, then the owner's, then the server's, under the owner's daily budget
 *     and the agent's cap. Until now the payer was the agent's own namespace.
 *   v1.0.0 — 2026-08-16 — Initial.
 */
import { createHash } from 'node:crypto';
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireScope } from '../auth/middleware.js';
import { rateLimit } from '../middleware/rate-limit.js';
import { aiCallLimit } from '../middleware/ai-call-limit.js';
import { assertAiUseAllowed } from '../auth/ai-gate.js';
import { error } from '../middleware/envelope.js';
import { callerOf } from '../middleware/caller.js';
import { aiCallerOf } from './ai-policy.js';
import { prepareAiCall, AiCompletionError, type AiCallPlan } from '../services/ai/completion.js';
import { runHeldCall, type HeldCall } from '../services/ai/call-run.js';
import { readCallRole } from '../services/ai/call-guards.js';
import { AI_ANSWER_MAX_BYTES } from '../services/ai/fetch.js';
import { SseLineReader } from '../services/ai/sse.js';
import { assertProviderToolModels } from '../services/ai/provider-tools.js';
import { httpStatusField, nodeFailureOf, providerFailureOf, providerReason, retryAfterHeader } from '../services/ai-record/errors.js';
import { retryAfterOf } from '../services/account/limits.js';
import { chatCompletionRaw, listModels } from '../services/ai/openrouter.js';
import { openAiChat, speaksOpenAiChat, type OpenAiChatBody } from '../services/ai/gateway.js';
import { outputCapOf } from '../services/ai/node-key-hold.js';
import { chatCallInputTokens, sentTextTokens } from '../services/ai/call-size.js';
import { heldModels, heldTo } from '../services/chat/model-holds.js';
import { callCost, filledTokens } from '../services/ai-catalog/price.js';
import { keyOfTarget, type CostSource } from '../services/ai-record/types.js';
import { logger } from '../utils/logger.js';
import { readJson } from '../utils/read-capped.js';
import { servedProvenanceOf, setProvenanceHeaders, recordUrlFor } from '../services/ai/provenance-marks.js';
import { LLM_TURN_TIMEOUT_MS } from '../services/ai/turn-timeout.js';

/** A turn can take minutes when the model is reasoning; the default socket timeout is not enough. One
 *  value for the route and for a tunnel forward of it (services/ai/turn-timeout.ts). */
const TURN_TIMEOUT_MS = LLM_TURN_TIMEOUT_MS;

interface ChatMessage { role: string; content: unknown }

/** The usage block an OpenAI-dialect answer carries; OpenRouter adds `cost` when asked (usage.include). */
interface ProviderUsage {
    prompt_tokens?: number; completion_tokens?: number; total_tokens?: number; cost?: number;
    prompt_tokens_details?: { cached_tokens?: number };
}

/** What came back, however it came back: one shape for the streamed and the whole-response case. */
interface ProviderOutcome {
    model: string;
    content: string;
    promptTokens: number;
    completionTokens: number;
    totalTokens: number;
    costUsd: number;
    costSource: CostSource;
    priceRef: string;
}

export function llmProxyRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    // The same ceiling the other AI routes run under. A proxy without one is the cheapest way to
    // spend an operator's money, and it reads the same operator setting as /v1/ai/complete.
    // GET /v1/llm/models starts no AI call and keeps the per-principal path limiter. The chat
    // completion counts the account's AI call limit on the route (aiCallLimit): no MCP tool calls
    // the proxy, so there is no service entry to share.
    const aiRateLimit = rateLimit(config.rateLimits.openrouter);
    const chatLimit = aiCallLimit(config);

    /**
     * GET /v1/llm/models — the models this node will actually run.
     *
     * An OpenAI-shaped client asks this before it asks for anything else. The list comes from the
     * provider through the same service the model pickers use, so a model that appears here is one
     * the node can genuinely reach.
     */
    router.get('/v1/llm/models', requireAuth(), requireScope('ai:use'), aiRateLimit, async (req: Request, res: Response) => {
        if (!assertAiUseAllowed(req, res, config.nodeId)) return;
        // The same payer the completion below resolves, so the list is of the models that key reaches.
        const { payer: gaii, agent } = callerOf(req, config.nodeId, storage).payer;
        try {
            // A client that sends its role on every call sends it here too, and then lists the
            // models of the provider that role would use.
            const role = proxyRole(req);
            const plan = await prepareAiCall(storage, config, gaii, {
                appId: 'llm-proxy', ...(agent ? { agent } : {}), ...aiCallerOf(req, config.nodeId), ...(role ? { role } : {}),
            });
            // A provider that does not speak this dialect has no OpenAI-shaped list: the model the
            // node would use is the one it lists.
            const models = speaksOpenAiChat(plan.providerType)
                ? await listModels(keyOfTarget(plan.target), plan.baseUrl, 'chat')
                : [{ id: plan.model }];
            // OpenAI's shape, because that is what a client asking this URL parses.
            res.json({
                object: 'list',
                // Only the models the owner's policy allows: a client picking from this list must not
                // pick one the node would then refuse.
                data: models
                    .filter((m) => plan.allowedModels === 'any'
                        || plan.allowedModels.some((r) => r.toLowerCase() === `${plan.providerType}:${m.id}`.toLowerCase()))
                    .map((m) => ({ id: m.id, object: 'model', owned_by: plan.provider })),
            });
        } catch (err) {
            // listModels throws the provider's status: the one table (services/ai-record/errors.ts).
            sendError(res, config.nodeId, providerFailureOf(err));
        }
    });

    /**
     * POST /v1/llm/chat/completions — one completion, streamed or whole.
     *
     * `requireScope('ai:use')` sits in the middleware chain and `assertAiUseAllowed` runs in the
     * handler, and they are not redundant: owner sessions bypass scopes entirely, so the middleware
     * alone would let a mirrored agent token through, and the in-handler test alone is invisible to
     * the route-authorization gate. Together they admit exactly one set of callers.
     *
     * The gate runs before the provider is touched and the accounting runs after it answers, which
     * is the order that matters: a call that was refused must never have been paid for, and a call
     * that was paid for must never go unrecorded.
     */
    router.post('/v1/llm/chat/completions', requireAuth(), requireScope('ai:use'), chatLimit, async (req: Request, res: Response) => {
        if (!assertAiUseAllowed(req, res, config.nodeId)) return;
        // An agent's call is paid by its owner, in the agent's name (services/caller-facts.ts payerOfPrincipal).
        const { payer: gaii, agent } = callerOf(req, config.nodeId, storage).payer;

        const body = (req.body ?? {}) as CacheSessionBody & {
            stream?: boolean;
            temperature?: number; top_p?: number; max_tokens?: number;
            tools?: unknown; tool_choice?: unknown; response_format?: unknown; parallel_tool_calls?: unknown;
        };
        if (!Array.isArray(body.messages) || body.messages.length === 0) {
            res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'messages is required.'));
            return;
        }
        if (body.parallel_tool_calls !== undefined && typeof body.parallel_tool_calls !== 'boolean') {
            res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'parallel_tool_calls must be true or false.'));
            return;
        }

        let plan: AiCallPlan;
        try {
            // `model` is deliberately not passed through: see the file header. The node decides.
            // A role is the caller's word on WHAT the call is for, which the owner's roles turn into
            // providers and models (services/ai/roles.ts); it is read, and refused when malformed,
            // before anything else happens. Never forwarded upstream: `upstream` below names its fields.
            const role = proxyRole(req);
            // The agent's own key pays first and its daily cap applies; then the owner's key, then the server's.
            // The call's size, so a call on the node's key is priced before it runs and its estimate
            // held while it runs (services/ai/node-key-hold.ts; secaudit2026oct22): on the node's key
            // everything it sends as input, the tools and the response format with the messages
            // (inputTokens, ai/call-size.ts; secaudit2026oct26), and the answer's length when the
            // caller named one. The owner's own price ceiling reads the messages, as before.
            // The chat's process was given a file that only some models may read: every call of its token goes to
            // one of those (services/chat/model-holds.ts).
            const held = await heldModels(storage, config.nodeId, req.auth?.sessionId);
            plan = await prepareAiCall(storage, config, gaii, {
                appId: 'llm-proxy', ...(agent ? { agent } : {}), ...aiCallerOf(req, config.nodeId), ...(role ? { role } : {}),
                ...(held ? { models: heldTo(held) } : {}),
                // A call that sends tools needs a model endpoint with tool calling in its region
                // (ai/openrouter-region.ts; on crew36 gpt-oss-120b is on the EU list without it).
                ...(Array.isArray(body.tools) && body.tools.length ? { requires: { tools: true } } : {}),
                estimate: {
                    promptTokens: Math.ceil(JSON.stringify(body.messages).length / 4),
                    inputTokens: chatCallInputTokens(body),
                    ...(typeof body.max_tokens === 'number' && body.max_tokens > 0 ? { maxTokens: Math.floor(body.max_tokens) } : {}),
                },
            });
            // A tool the provider runs on a model of its own follows the model rules of this call.
            assertProviderToolModels(plan, body.tools);
            // And the rules of the plan that takes its place when the money moved meanwhile (ai/call-run.ts).
            const { replan } = plan;
            if (replan) {
                plan = { ...plan, replan: async () => {
                    const again = await replan();
                    assertProviderToolModels(again, body.tools);
                    return again;
                } };
            }
        } catch (err) {
            sendError(res, config.nodeId, err);
            return;
        }

        const baseUpstream = {
            model: plan.model,
            messages: body.messages,
            ...(body.temperature !== undefined ? { temperature: body.temperature } : {}),
            ...(body.top_p !== undefined ? { top_p: body.top_p } : {}),
            ...(body.max_tokens !== undefined ? { max_tokens: body.max_tokens } : {}),
            // Tool calling is the whole point for an agent: passed through untouched, because the
            // node has no opinion about which tools a caller offers its own model.
            ...(body.tools !== undefined ? { tools: body.tools } : {}),
            ...(body.tool_choice !== undefined ? { tool_choice: body.tool_choice } : {}),
            // Whether the model may ask for several tools in one answer. Only beside `tools`: OpenAI
            // refuses the field on a request without them. An Anthropic provider gets it as its own
            // setting through the gateway's converter (adapters/openai-chat.ts).
            ...(typeof body.parallel_tool_calls === 'boolean' && body.tools !== undefined
                ? { parallel_tool_calls: body.parallel_tool_calls } : {}),
            ...(body.response_format !== undefined ? { response_format: body.response_format } : {}),
            ...(body.stream ? { stream: true, stream_options: { include_usage: true } } : {}),
        };

        req.setTimeout(TURN_TIMEOUT_MS);
        res.setTimeout(TURN_TIMEOUT_MS);
        const controller = new AbortController();
        // The response's close, not the request's: on Express 5 the request emits `close` once its
        // body is read, which was before the awaits above, so a listener on it never fired.
        // A stream is cut off: the provider stops writing and bills what it wrote. A whole answer is
        // billed in full whether anybody reads it or not and names its price only when it arrives, so
        // that call runs on and is settled from the answer; no further provider is asked for it.
        let left = false;
        res.on('close', () => { if (res.writableEnded) return; left = true; if (body.stream) controller.abort(); });
        // Without a client there is no socket timeout to end a whole answer that never comes.
        const turnLimit = body.stream ? undefined : setTimeout(() => controller.abort(), TURN_TIMEOUT_MS);
        turnLimit?.unref();

        // The owner's candidates in order, moving on only BEFORE the first byte: a provider that
        // refused or did not answer (services/ai/internal/route-run.ts). Once a stream has started, the
        // client has part of an answer and a second provider would be a different text.
        let call: HeldCall<globalThis.Response>;
        try {
            call = await runHeldCall({
                storage, config, gaii, plan, appId: 'llm-proxy', source: 'llm-proxy', signal: controller.signal,
            }, async (c) => {
                if (left) {
                    controller.abort();
                    throw Object.assign(new Error('The client left before the call was sent.'), { status: 502, notSent: true });
                }
                // On a key the operator pays the answer is at most the operator's limit long (node-key-hold.ts).
                const length = outputCapOf(config, c, body.max_tokens);
                const upstream = length !== undefined ? { ...baseUpstream, max_tokens: length } : baseUpstream;
                // Through the openrouter service or the gateway, never straight out of this file:
                // `pnpm check:llm-transport` holds that, because a second place speaking to a provider
                // is a second place that can forget to meter. An Anthropic provider does not speak
                // this dialect, so the gateway answers for it in the same shape.
                // OpenRouter keeps a conversation on one provider, which is what makes its prompt cache
                // hit, only once it has seen a cache hit, unless the request names a session_id
                // (cacheSessionId below). And it reports what the call cost (usage.cost, cached tokens
                // at their own rate) only when asked with usage.include: without it the ledger priced
                // cached tokens as input and recorded about twice the charge once caching hit
                // (hosted place, 2026-10-04: 0.0464 USD recorded, 0.0254 charged). Only for OpenRouter:
                // another provider may refuse either field.
                const routed = c.provider.type === 'openrouter'
                    ? { ...upstream, model: c.model, session_id: cacheSessionId(body), usage: { include: true } }
                    : { ...upstream, model: c.model };
                const r = speaksOpenAiChat(c.provider.type)
                    ? await chatCompletionRaw(keyOfTarget(c.target), c.target.baseUrl, routed, controller.signal)
                    : await openAiChat(c.target, c.model, { ...upstream, model: c.model } as OpenAiChatBody, controller.signal);
                if (r.ok) return r;
                // The reason by the one policy (services/ai-record/errors.ts): at most 4 KB read, the JSON
                // message, redacted, 300 characters. It was the whole body, read without a ceiling.
                const reason = await providerReason(r);
                const retryAfter = retryAfterHeader(r.headers);
                throw Object.assign(new Error(`Provider ${r.status}: ${reason}`), {
                    status: r.status, ...httpStatusField(r), providerMessage: reason, ...(retryAfter !== undefined ? { retryAfter } : {}),
                });
            });
        } catch (err) {
            clearTimeout(turnLimit);
            // The one status table every AI path uses (services/ai-record/errors.ts providerFailureOf).
            sendError(res, config.nodeId, providerFailureOf(err));
            return;
        }

        const { result: provider, answered } = call;
        // What the call sent, for a provider that does not count it: on a key the operator pays,
        // everything; on the person's own key the text alone, at or under what the provider billed.
        const sentTokens = () => (answered.keyScope === 'node' ? chatCallInputTokens(body) : sentTextTokens(body));
        // What the answer carried so far: when a stream breaks off after the provider answered, the
        // call is settled from it (secaudit2026oct26, answered-call-unsettled-on-abort).
        const seen: AnswerSeen = { model: answered.model, content: '', otherChars: 0, answered: false, frames: 0, read: false, lineEnded: true };
        try {
            if (body.stream) {
                await pipeStream(provider, res, seen);
                seen.read = true;
                const settled = await call.settle(readUsage(seen, answered, sentTokens));
                // The record exists only once the stream has ended, so it is named in an SSE comment
                // after the provider's last frame: a client reading OpenAI's stream skips a comment.
                // A last frame the provider did not end is ended first, so the comment is its own line.
                if (settled.provenance) {
                    res.write(`${seen.lineEnded ? '' : '\n\n'}: aimeat-provenance id=${settled.provenance.id} record_url=${recordUrlFor(config, settled.provenance.id)}\n\n`);
                }
                res.end();
            } else {
                const whole = await readWhole(provider, seen);
                // Settled BEFORE the answer is sent, so the answer can name its record. A failed
                // settlement still sends the answer the caller paid for, and says so in the log.
                const settled = await call.settle(readUsage(seen, answered, sentTokens))
                    .catch((err: unknown) => { logger.warn(`[llm-proxy] ${gaii}: settlement failed: ${(err as Error).message}`); return undefined; });
                const prov = settled?.provenance ? servedProvenanceOf(config, settled.provenance, { full: true }) : undefined;
                setProvenanceHeaders(res, prov);
                if (prov) res.setHeader('X-AIMEAT-Provenance-Id', prov.id);
                res.json(whole);
            }
        } catch (err) {
            // The provider may already have written half an answer, so there is nothing to send but
            // the log line. Never swallowed: an operator seeing this knows a turn was spent and not
            // recorded, which is the one bookkeeping failure that matters.
            logger.warn(`[llm-proxy] ${gaii}: ${(err as Error).message}`);
            // A stream the provider answered and then broke off is a call the provider bills: it is
            // settled from what came, the usage frame when it arrived, else the text seen. An answer
            // of which nothing could be read is recorded as lost (call-run.ts).
            if (!seen.read) {
                await (seen.frames > 0
                    ? call.settle(readUsage({ ...seen, answered: true }, answered, sentTokens), { estimated: !seen.usage })
                    : call.lost(controller.signal.aborted ? 'cancelled' : 'unreadable')
                ).catch((e: unknown) => { logger.warn(`[llm-proxy] ${gaii}: settling a broken answer failed: ${(e as Error).message}`); });
            }
            if (!res.headersSent) sendError(res, config.nodeId, err);
            else res.end();
        } finally {
            clearTimeout(turnLimit);
            // The call is settled or failed: its estimate on the node's key is no longer held.
            call.release();
        }
    });

    return router;
}

interface CacheSessionBody { messages?: ChatMessage[]; session_id?: unknown; prompt_cache_key?: unknown }

/**
 * The session_id OpenRouter routes a conversation by, so every round of it reaches the provider that
 * holds its prompt cache. OpenRouter's own default key is the first system message and the first other
 * message, but it applies that only after it has seen a cache hit; on a model several providers serve
 * (DeepSeek), the rounds before that scatter and nothing is cached (no hit in any round of three agent
 * requests, measured 2026-10-02, commit 08de02e25). The caller's own session_id or prompt_cache_key wins;
 * otherwise a hash of the system message alone. The system message and the tools are the prefix a
 * prompt cache reuses, and they are the same for every conversation of the same agent on this node, so
 * every one of them goes to the provider that already holds that prefix. A first version hashed the
 * payer in too: each person then got a provider of their own, and a person's first question found no
 * cache (measured 2026-10-04: a second one-line question cached 2 048 of 11 339 tokens, against
 * 18 432 of 19 472 on OpenRouter's own default). The key carries neither the person nor the content.
 */
export function cacheSessionId(body: CacheSessionBody): string {
    for (const given of [body.session_id, body.prompt_cache_key]) {
        if (typeof given === 'string' && given.trim()) return given.trim().slice(0, 256);
    }
    const messages = Array.isArray(body.messages) ? body.messages : [];
    const system = messages.find((m) => m?.role === 'system' || m?.role === 'developer');
    const hash = createHash('sha256').update(JSON.stringify(system?.content ?? '')).digest('hex');
    return `aimeat-${hash.slice(0, 40)}`;
}

/** The header an OpenAI-compatible client sends its AI role in (aimeat-crewai node_llm(role=...)). */
const LLM_ROLE_HEADER = 'x-aimeat-ai-role';

/**
 * The AI role a /v1/llm call names: the body's `role`, or the X-AIMEAT-AI-Role header, which is how
 * an OpenAI-compatible client carries it (it can set a header on every call, and it cannot add a
 * top-level body field without a client-specific option). Both given and different is refused, so
 * the call never runs as a role the caller did not mean. Validated by readCallRole: 1 to 300 characters.
 */
function proxyRole(req: Request): string | undefined {
    const fromBody = readCallRole((req.body as { role?: unknown } | undefined)?.role);
    const header = req.get(LLM_ROLE_HEADER);
    const fromHeader = header === undefined ? undefined : readCallRole(header);
    if (fromBody && fromHeader && fromBody !== fromHeader) {
        throw new AiCompletionError('INVALID_BODY', 400,
            `The body's role (${fromBody}) and the X-AIMEAT-AI-Role header (${fromHeader}) differ; send one of them.`);
    }
    return fromBody ?? fromHeader;
}

/**
 * Send whatever went wrong in the node's envelope, with its own code. A failure the services did not
 * name is the node's 500 (nodeFailureOf), and a rate limit carries the provider's Retry-After.
 */
function sendError(res: Response, nodeId: string, err: unknown): void {
    const e = nodeFailureOf(err, '/v1/llm/chat/completions');
    const retryAfter = retryAfterOf(e);
    if (retryAfter !== undefined) res.setHeader('Retry-After', String(retryAfter));
    res.status(e.status).json(error(nodeId, e.code, e.message || 'The completion failed.', e.status, e.details));
}

/** What an answer carried so far: the model it named, its text, the characters of the rest a model
 *  writes (reasoning, tool calls), its usage, and whether it held an answer at all, not only an error.
 *  `frames` and `lineEnded` are a stream's: the chunks that came, and whether the last one ended its line. */
interface AnswerSeen {
    model: string; content: string; otherChars: number; usage?: ProviderUsage; answered: boolean;
    frames: number; read: boolean; lineEnded: boolean;
}

/** A whole answer or one stream frame, as far as the accounting reads it. */
interface AnswerPart {
    model?: unknown; usage?: ProviderUsage; error?: unknown;
    choices?: Array<{ message?: Record<string, unknown>; delta?: Record<string, unknown> } | null>;
}

/** Read one part of an answer into `seen`. */
function takePart(part: AnswerPart | null, seen: AnswerSeen): void {
    if (typeof part?.model === 'string' && part.model) seen.model = part.model;
    const said = part?.choices?.[0]?.message ?? part?.choices?.[0]?.delta;
    if (typeof said?.content === 'string') seen.content += said.content;
    for (const other of [said?.reasoning ?? said?.reasoning_content, said?.tool_calls]) {
        if (typeof other === 'string') seen.otherChars += other.length;
        else if (Array.isArray(other)) seen.otherChars += JSON.stringify(other).length;
    }
    if (part?.choices?.length && !part.error) seen.answered = true;
    // OpenRouter puts the totals in the last frame when include_usage is set, which is why it is set:
    // without it the node has to count what the turn cost from the text.
    if (part?.usage) seen.usage = part.usage;
}

/** Whole-response: the provider's answer, unchanged, and the accounting read out of it. The caller
 *  sends it once the call is settled, so the answer can carry its provenance record's headers. */
async function readWhole(provider: globalThis.Response, seen: AnswerSeen): Promise<unknown> {
    let json: unknown;
    try {
        json = await readJson(provider, AI_ANSWER_MAX_BYTES);
    } catch (err) {
        throw new AiCompletionError('PROVIDER_ERROR', 502, err instanceof SyntaxError
            ? 'The provider answered with something other than JSON.'
            : `The provider's answer could not be read: ${(err as Error).message}`);
    }
    seen.read = true;
    takePart(json as AnswerPart | null, seen);
    return json;
}

/**
 * Streamed: the provider's own frames, byte for byte, while the text and the usage are read out of
 * them on the way past.
 *
 * The frames are not rewritten. A client that understands OpenAI's stream understands this one, and
 * anything the node invented in the middle would be a second dialect to keep in step. The next chunk
 * is read once the client took the last one, so a slow client does not fill this process's memory,
 * and the reader stops at its ceilings (services/ai/sse.ts).
 */
async function pipeStream(provider: globalThis.Response, res: Response, seen: AnswerSeen): Promise<void> {
    res.writeHead(200, {
        'Content-Type': 'text/event-stream',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
        'X-Accel-Buffering': 'no',
    });

    const reader = provider.body?.getReader();
    if (!reader) throw new AiCompletionError('PROVIDER_ERROR', 502, 'The provider sent no body.');

    const lines = new SseLineReader();
    const take = (payload: string | undefined): void => {
        if (!payload || payload === '[DONE]') return;
        try {
            takePart(JSON.parse(payload) as AnswerPart, seen);
        } catch (err) {
            // The frame was already forwarded verbatim, so the client is unaffected; only the node's
            // own reading of it failed, and only the accounting depends on that. Said out loud
            // rather than dropped.
            logger.warn(`[llm-proxy] unreadable frame: ${(err as Error).message}`);
        }
    };
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            if (!value.byteLength) continue;
            seen.frames++;
            seen.lineEnded = value[value.byteLength - 1] === 0x0a;
            const taken = res.write(value);
            (res as unknown as { flush?: () => void }).flush?.();
            for (const payload of lines.push(value)) take(payload);
            if (!taken) await clientTook(res);
        }
        take(lines.end());
    } finally {
        // A stream left before its end is ended at the provider too. Harmless on one that ended.
        await reader.cancel().catch((err: unknown) => logger.debug('[llm-proxy] cancelling the provider stream failed', { error: String(err) }));
    }
    // Not ended here: the caller names the provenance record in a comment, then ends the stream.
}

/** Wait until the client has taken what was written to it, or has left. */
function clientTook(res: Response): Promise<void> {
    if (res.destroyed || res.closed) return Promise.resolve();
    return new Promise((resolve) => {
        const done = (): void => { res.off('drain', done); res.off('close', done); resolve(); };
        res.on('drain', done);
        res.on('close', done);
    });
}

/** Tokens and cost: the provider's charge, then the model catalogue, then the table and the estimate
 *  the rest of the node falls back to (services/ai-catalog/price.ts). The cached prompt tokens go
 *  along, so a catalogue price takes the cache-read rate for them. A count the provider left out is
 *  counted from the text; an answer that is only an error has nothing to count. */
function readUsage(seen: AnswerSeen, plan: AiCallPlan, sentTokens: () => number): ProviderOutcome {
    const { model, content, usage } = seen;
    const counted = !!usage?.prompt_tokens || !seen.answered;
    const { promptTokens, completionTokens, totalTokens } = filledTokens(
        { promptTokens: usage?.prompt_tokens, completionTokens: usage?.completion_tokens, totalTokens: usage?.total_tokens },
        { inputTokens: counted ? 0 : sentTokens(), answerChars: content.length + seen.otherChars },
    );
    const cachedPromptTokens = usage?.prompt_tokens_details?.cached_tokens ?? 0;
    const price = callCost({
        type: plan.providerType, model, requestedModel: plan.model, promptTokens, cachedPromptTokens, completionTokens, reported: usage?.cost,
    });
    return { model, content, promptTokens, completionTokens, totalTokens, costUsd: price.costUsd, costSource: price.costSource, priceRef: price.priceRef };
}
