/**
 * @file src/routes/chat.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The chat surface: the person's conversations, and one turn streamed as it happens.
 *
 *   A turn takes minutes when the agent is building something, so the answer cannot be one JSON
 *   response at the end. It is an event stream, and the events are the same ones the agent emits:
 *   words as they are written, and each tool call as it starts and finishes. Showing the tool calls
 *   is not decoration — it is how a person can tell what was done on their behalf.
 *
 *   Owner-only throughout. This is the person's own chat with their own agent, and an app-grant
 *   token that could read it would be reading everything they have ever asked for.
 * @structure
 *   - chatRouter(config, storage) — GET/POST/DELETE threads, POST .../turn (SSE), GET /v1/chat/status
 * @usage mounted in server-bootstrap/routes-loader.ts
 * @version-history
 *   2026-12-24 — The note of DELETE /v1/chat/threads/:id says that the chat tool's copy goes when its process ends.
 *   2026-12-23 — Security review portion 42. A conversation has one turn at a time (409 TURN_RUNNING), a
 *     turn on the shared chat key counts as an AI call of the account (429), a message has a longest
 *     size (413 MESSAGE_TOO_LARGE) and a new conversation asks the memory quota (413 QUOTA_EXCEEDED):
 *     services/chat/limits.ts and turns.ts. DELETE stops the turn of the conversation.
 *   2026-12-22 — While a removed chat agent is not all cleared, GET /v1/chat/status and POST
 *     /v1/chat/threads answer 503 RETRY and start nothing (services/agent/free-name.ts; security review
 *     portion 31, round 11).
 *   v1.15.0 — 2026-11-07 — GET /v1/chat/status answers `state` (ready, no_agent, no_ai), `fix`, `technical`,
 *     `operator_contact` and `ai` (the key, the model and the region, and what the person may change
 *     here), from services/chat/chat-status.ts; takes `?lang=` for the fix sentence; provisions the chat agent
 *     where the chat can run, so the chat's own key can be set before the first conversation (Jouni, 2026-11-07).
 *   v1.14.0 — 2026-11-02 — POST /v1/chat/threads/:id/turn takes `timezone`, the browser's zone, for the
 *     person's local time in the turn note (services/chat-turn-guard.ts clockLine).
 *   v1.13.0 — 2026-11-02 — A closed stream no longer ends the turn: it runs to its end and is saved, so a
 *     person who reloads or opens another page mid-thought comes back to the answer (c9's finding on
 *     crew64). Stop is POST /v1/chat/threads/:id/stop. Reverses v1.2.0's "a closed stream aborts".
 *   v1.12.0 — 2026-11-01 — On a place bought from the store that runs on the store's AI key, a turn opens
 *     the place's one "build it with you" offer (services/build-with-you.ts). GET /v1/chat/threads/:id
 *     answers `running` while a turn of it is answered, and a turn's end sends the `chat` live domain,
 *     so a page opened mid-turn shows the answer when it lands (commercial's crew51 walk, 2026-11-01).
 *   v1.11.1 -- 2026-10-29 -- DELETE /v1/chat/threads/:id answers chat_tool_copy (kept or none) and, when
 *     kept, a note that the chat tool's own store keeps the conversation text (secaudit2026oct26 round 8c).
 *   v1.11.0 — 2026-10-29 — GET /v1/chat/status: allowance_remaining_usd is the node's key's own limit
 *     when that is smaller, and allowance_low says it is below a tenth (UX review A1).
 *   v1.10.1 -- 2026-10-27 -- DELETE /v1/chat/threads/:id ends the conversation's session MCP token
 *     (chat-session.ts endChatSession; secaudit2026oct26).
 *   v1.10.0 — 2026-10-02 — A turn takes `lang`, the language of the lines the node writes into it
 *     (progress, and the stopped line when the turn's ceiling ends it); Accept-Language otherwise.
 *   v1.9.0 — 2026-10-02 — /v1/chat/status answers `own_key`: what an own key pays for on this node
 *     and what it never reaches (the chat on the shared key, an agent's crew), with the reason.
 *     `has_own_key` counts a key on one of the owner's providers too.
 *   v1.8.0 — 2026-09-29 — TARGET-082 V4: GET /v1/chat/threads and GET /v1/chat/threads/:id read
 *     through showThreads and showThread with the caller's ContentReader. Delete, reset and turn keep
 *     readThread, which only checks that the conversation exists.
 *   v1.7.0 — 2026-09-28 — System 2 plan, V5: /v1/chat/status answers `pays` and `model` from the
 *     route the chat runs on: the payer /v1/llm would pick for this person ('own', 'allowance', or
 *     null when the gate would refuse), and 'node' only on the operator's shared key.
 *   v1.6.0 — 2026-09-08 — The disconnect that ends a turn is read off the response, not the
 *     request: on Express 5 the request's `close` had already fired before the listener existed.
 *   v1.5.0 — 2026-08-17 — A turn may carry `starter` (which starter button fired it); the first
 *     turn writes the write-once onboarding.first_chat_turn funnel marker, closing the gap where a
 *     chat-cohort account that landed, talked and left had written no marker at all.
 *   v1.4.0 — 2026-08-16 — The field is `attachments` (any file), with `images` still accepted.
 *   v1.3.0 — 2026-08-16 — A turn may carry `images`: storage keys of pictures the person attached,
 *     which the service reads from their own namespace and hands to the model as bytes.
 *   v1.2.0 — 2026-08-16 — A closed stream aborts the turn, so Stop and "I left the page" both reach
 *     the agent instead of only the browser.
 *   v1.1.0 — 2026-08-16 — /v1/chat/status answers who PAYS for a turn and on which model, because
 *     the page was deciding both for itself and getting the first one wrong: an owner with a key
 *     stored was told it was being used while the node's key paid for every turn.
 *   v1.0.0 — 2026-08-16 — Initial. Delete and reset look the conversation up before acting, so a
 *     caller who cannot see it is told nothing exists rather than that something happened.
 */
import { Router, type Request, type Response } from 'express';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { requireAuth, requireRole } from '../auth/middleware.js';
import { success, error } from '../middleware/envelope.js';
import { resolveIdentity } from '../utils/gaii.js';
import {
    createThread, readThread, showThread, showThreads, deleteThread, chatToolCopy, CHAT_TOOL_COPY_NOTE,
} from '../services/chat/threads.js';
import { readerFor } from '../services/classification/reader.js';
import { chatEnabled, runChatTurn, resetChatSession, endChatSession } from '../services/chat/session.js';
import { chatAiStatus } from '../services/chat/chat-status.js';
import { ensureChatAgent } from '../services/chat/agent.js';
import { NameNotReadyError } from '../services/agent/free-name.js';
import { readAllowance, remainingOf } from '../services/ai/allowance.js';
import { allowanceShown } from '../services/ai/node-key-balance.js';
import { ownKeyCoverage } from '../services/ai/own-key-coverage.js';
import { recordFirstChatTurn } from '../services/onboarding/funnel.js';
import { openBuildOffer } from '../services/builder/with-you.js';
import { nodeOpenRouterKey } from '../services/ai/node-openrouter-key.js';
import { emitChange } from '../services/event-bus.js';
import { logger } from '../utils/logger.js';
import { validateBody } from '../models/schemas.js';
import { EmptyBodySchema } from '../models/app-party-schemas.js';
import { beginTurn, stopTurn, turnIsRunning } from '../services/chat/turns.js';
import { messageRefusal, newConversationRefusal, turnRateRefusal, type ChatLimitRefusal } from '../services/chat/limits.js';
import { LOCALES, createT, detectLocale, toLocale, type Locale } from '../i18n.js';

export function chatRouter(config: AimeatConfig, storage: Storage): Router {
    const router = Router();
    const owner = (req: Request) => req.auth!.owner;
    const identity = (req: Request) => resolveIdentity(req.auth!, config.nodeId);
    /** The page's own language when it sends one, which follows the platform's language switch, else the browser's. */
    const localeOf = (req: Request, lang: unknown): Locale => LOCALES.includes(lang as Locale)
        ? toLocale(lang as string)
        : detectLocale(req.headers['accept-language'] as string | undefined);
    const refuse = (res: Response, r: ChatLimitRefusal): void => {
        if (r.retryAfterSec !== undefined) res.setHeader('Retry-After', String(r.retryAfterSec));
        res.status(r.status).json(error(config.nodeId, r.code, r.message, r.status,
            r.retryAfterSec !== undefined ? { retry_after_sec: r.retryAfterSec } : undefined));
    };
    /** The person's chat agent, made when it is not there; false when the answer is sent (services/agent/free-name.ts). */
    const chatAgentReady = async (req: Request, res: Response): Promise<boolean> => {
        try {
            await ensureChatAgent(storage, config, owner(req));
            return true;
        } catch (err) {
            if (!(err instanceof NameNotReadyError)) throw err;
            res.status(err.status).json(error(config.nodeId, err.code, err.message));
            return false;
        }
    };

    // GET /v1/chat/status — is there an agent here, what is it called, what is left to spend.
    // The chat page asks this first: a node with no agent configured has to say so plainly rather
    // than offer a box that will never answer.
    router.get('/v1/chat/status', requireAuth(), requireRole('owner'), async (req, res) => {
        const gaii = identity(req);
        const enabled = chatEnabled(config);
        // The chat agent exists from the moment the person opens the chat, as POST /v1/chat/threads
        // has always made it: its own key (PUT /v1/agents/chat/ai-keys) can then be set before the
        // first conversation. Idempotent, and only where a chat agent can run.
        if (enabled && !await chatAgentReady(req, res)) return;
        const locale = localeOf(req, req.query.lang);
        const [allowance, ownKey, pushDevices, ai] = await Promise.all([
            readAllowance(storage, config, gaii),
            ownKeyCoverage(storage, config, gaii),
            // How many of this person's DEVICES can be reached when something finishes. Zero is the
            // whole reason the chat suggests a phone: an agent that can only be seen when a tab
            // happens to be open is a website. The count comes from the node rather than from the
            // browser, because a desktop that has never subscribed knows nothing about the phone in
            // somebody's pocket — and suggesting it to a person who set it up last week is the
            // fastest way to teach them to ignore us.
            storage.listPushSubscriptionsByOwner(owner(req))
                .then(list => list.length)
                .catch((err: Error) => {
                    // A count that could not be read is reported as "some", not as zero: zero is
                    // what makes the page suggest setting up a phone, and suggesting it to somebody
                    // who already did because a query failed is the one wrong answer here.
                    logger.warn(`[chat] push device count unavailable: ${err.message}`);
                    return 1;
                }),
            // Whether the chat can answer, why not and who can change it, and the key, model and
            // region it runs on, from the one plan a turn would make (services/chat/chat-status.ts).
            chatAiStatus({ storage, config }, gaii, locale),
        ]);
        // What is left as the person is told it: the node's key's own limit when that is smaller
        // (a customer node's balance, ai/node-key-balance.ts), and whether it is low.
        const shown = await allowanceShown(config, remainingOf(allowance));
        res.json(success(config.nodeId, {
            enabled,
            agent_name: `chat#${owner(req)}@${config.nodeId}`,
            allowance_remaining_usd: shown.remainingUsd,
            allowance_low: shown.low,
            has_own_key: ownKey.set,
            // WHAT THE OWN KEY REACHES ON THIS NODE (services/ai/own-key-coverage.ts). `has_own_key`
            // beside `pays: "node"` read as "my key is in use" while the node's key paid: on the
            // shared chat key the own key never pays for the chat, and an agent's crew never uses it.
            own_key: ownKey,
            push_devices: pushDevices,
            // WHO ACTUALLY PAYS FOR A TURN, decided on the server rather than guessed on the page.
            //
            // The page used to derive it: an owner with a key stored was told "running on your own
            // OpenRouter key" while the node's key paid for every turn. Since 2026-09-28 (System 2
            // plan, V5) the answer depends on the route (services/chat/chat-status.ts chatAiStatus):
            // - the node route, the default: each person's agent calls this node's /v1/llm with
            //   their own chat token, and prepareAiCall picks the payer per call. The answer is
            //   that same decision: 'own' when their own key pays, 'allowance' when the node's key
            //   pays from their allowance, null when the gate would refuse the call.
            // - the shared key (AIMEAT_GOOSE_PROVIDER_API_KEY set): the operator's key pays for
            //   every turn and nothing is metered per person: 'node'.
            pays: ai.pays,
            ...(ai.model ? { model: ai.model } : {}),
            // `state` says whether the chat can answer: ready, no_agent (only an operator turns the
            // chat agent on) or no_ai (no key may pay; `fix` says what to change, in the person's
            // language). `technical` is the developer's sentence, and `note` the same for a page that
            // has not reloaded. `ai` is the key, the model and the region, with what may change here.
            state: ai.state,
            ...(ai.technical ? { technical: ai.technical, note: ai.technical } : {}),
            ...(ai.fix ? { fix: ai.fix } : {}),
            operator_contact: 'support@operators',
            ai: ai.ai,
        }));
    });

    // GET /v1/chat/threads — the person's open conversations, newest first.
    router.get('/v1/chat/threads', requireAuth(), requireRole('owner'), async (req, res) => {
        const threads = await showThreads(storage, readerFor({ storage, config }, req.auth));
        res.json(success(config.nodeId, {
            threads: threads.map((t) => ({
                id: t.id, title: t.title, created_at: t.createdAt,
                updated_at: t.updatedAt, turns: t.turns.length,
            })),
        }));
    });

    // POST /v1/chat/threads — start one.
    router.post('/v1/chat/threads', requireAuth(), requireRole('owner'), async (req, res) => {
        const { title, lang } = req.body ?? {};
        // Provision the agent now rather than on the first turn, so it appears in the Agents tab
        // the moment a person opens the chat and its scopes can be seen before anything runs.
        if (!await chatAgentReady(req, res)) return;
        const full = await newConversationRefusal({ storage, config }, identity(req), localeOf(req, lang));
        if (full) { refuse(res, full); return; }
        const thread = await createThread(storage, config, identity(req),
            typeof title === 'string' && title.trim() ? title.trim().slice(0, 60) : undefined);
        res.status(201).json(success(config.nodeId, { thread }, [
            { description: 'Send a message', method: 'POST', url: `/v1/chat/threads/${thread.id}/turn` },
        ]));
    });

    // GET /v1/chat/threads/:id — one conversation, in full.
    router.get('/v1/chat/threads/:id', requireAuth(), requireRole('owner'), async (req, res) => {
        const thread = await showThread(storage, readerFor({ storage, config }, req.auth), req.params.id as string);
        if (!thread) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such conversation.'));
            return;
        }
        // `running`: a turn of this conversation is still being answered, so a page opened while it
        // runs shows the work going on and reads the conversation again when the turn ends.
        res.json(success(config.nodeId, { thread: { ...thread, running: turnIsRunning(identity(req), thread.id) } }));
    });

    // DELETE /v1/chat/threads/:id
    //
    // The conversation is looked up before it is deleted, and a caller who cannot see it is told
    // nothing exists. Deleting by key alone would answer "deleted: true" to somebody who owns
    // nothing, which is a claim about another person's data.
    router.delete('/v1/chat/threads/:id', requireAuth(), requireRole('owner'), async (req, res) => {
        const gaii = identity(req);
        const id = req.params.id as string;
        const thread = await readThread(storage, gaii, id);
        if (!thread) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such conversation.'));
            return;
        }
        // A turn being answered ends with its conversation, and so does the session's MCP token
        // (secaudit2026oct26). In this order: a session opened while the delete runs either finds no
        // conversation and ends its own token (session.ts sessionFor), or has registered its token
        // before the last line reads it (security review portion 42, F-9a53dc25c2).
        stopTurn(gaii, id);
        await deleteThread(storage, gaii, id);
        await endChatSession({ storage, config }, gaii, id);
        // The chat tool's own copy goes when its process ends, which can be later than this answer, so the
        // answer says whether one can still be there (chat/threads.ts chatToolCopy; secaudit2026oct26 round 8c).
        const copy = chatToolCopy(thread);
        res.json(success(config.nodeId, { deleted: true, chat_tool_copy: copy, ...(copy === 'kept' ? { note: CHAT_TOOL_COPY_NOTE } : {}) }));
    });

    // POST /v1/chat/threads/:id/reset — forget the agent session, keep the conversation.
    // What a scope change needs: the session's MCP token carries the scopes it was minted with, so
    // changing them in the Agents tab has to reach the chat. This is how, and it costs one
    // handshake rather than the reconnect a person used to have to perform by hand.
    router.post('/v1/chat/threads/:id/reset', requireAuth(), requireRole('owner'), async (req, res) => {
        const gaii = identity(req);
        const id = req.params.id as string;
        if (!await readThread(storage, gaii, id)) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such conversation.'));
            return;
        }
        await resetChatSession({ storage, config }, gaii, id);
        res.json(success(config.nodeId, { reset: true }));
    });

    // POST /v1/chat/threads/:id/stop — the person's Stop: the running turn is told to end, and what
    // it said so far is saved. Leaving the page does not stop a turn; this does.
    router.post('/v1/chat/threads/:id/stop', requireAuth(), requireRole('owner'), validateBody(EmptyBodySchema, config.nodeId), async (req, res) => {
        const gaii = identity(req);
        const id = req.params.id as string;
        if (!await readThread(storage, gaii, id)) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such conversation.'));
            return;
        }
        res.json(success(config.nodeId, { stopped: stopTurn(gaii, id) }));
    });

    // POST /v1/chat/threads/:id/turn — say something, and watch what happens.
    //
    // Server-sent events rather than one response: a turn takes minutes when the agent is building
    // something, and a person watching a spinner for four minutes cannot tell work from a hang.
    router.post('/v1/chat/threads/:id/turn', requireAuth(), requireRole('owner'), async (req: Request, res: Response) => {
        const threadId = req.params.id as string;
        const { text, attachments, images, starter, lang, timezone } = req.body ?? {};
        // The language of the lines the node itself writes into the turn (its progress lines and the
        // stopped line), and of a refusal.
        const locale = localeOf(req, lang);
        // Storage keys, never bytes: the browser has already uploaded through the presigned path,
        // which is the one place a file size is checked against the owner's quota. `images` is the
        // name this field had for a day and is still accepted, because a client in a tab that has
        // not reloaded is not a client that should stop working.
        const raw = Array.isArray(attachments) ? attachments : Array.isArray(images) ? images : [];
        const attachmentKeys = raw
            .filter((k: unknown): k is string => typeof k === 'string' && k.length > 0 && k.length < 512);
        if (typeof text !== 'string' || !text.trim()) {
            res.status(400).json(error(config.nodeId, 'INVALID_BODY', 'text is required.'));
            return;
        }
        const thread = await readThread(storage, identity(req), threadId);
        if (!thread) {
            res.status(404).json(error(config.nodeId, 'NOT_FOUND', 'No such conversation.'));
            return;
        }
        const tooLong = messageRefusal(config, text, locale);
        if (tooLong) { refuse(res, tooLong); return; }
        // One turn per conversation, and on the shared chat key a turn counts as one AI call of the
        // account (services/chat/turns.ts, limits.ts; security review portion 42, F-3e156d3403).
        const turn = await beginTurn(identity(req), threadId);
        if (!turn) {
            refuse(res, { status: 409, code: 'TURN_RUNNING', message: createT(locale)('chatTurn.turnRunning') });
            return;
        }
        const tooMany = await turnRateRefusal(config, identity(req)).catch((err: unknown) => { turn.end(); throw err; });
        if (tooMany) {
            turn.end();
            refuse(res, tooMany);
            return;
        }

        // Funnel: the person's first-ever chat turn, with which starter button fired it (if one
        // did). Fire-and-forget and write-once — the marker can never delay or fail a turn.
        const starterId = typeof starter === 'string' && /^[a-z-]{1,32}$/.test(starter) ? starter : undefined;
        void recordFirstChatTurn(storage, config, owner(req), starterId);
        // On a place bought from the store that runs on the store's AI key, the first chat turn opens
        // the place's one "build it with you" offer (services/builder/with-you.ts).
        if ((config.siteLinks?.purchasePlan ?? '').trim() && nodeOpenRouterKey(config)) {
            void openBuildOffer({ storage, config }, 'chat', identity(req)).catch((e: Error) => logger.warn(`[chat] the build offer was not opened: ${e.message}`));
        }

        res.writeHead(200, {
            'Content-Type': 'text/event-stream',
            'Cache-Control': 'no-cache',
            'Connection': 'keep-alive',
            'X-Accel-Buffering': 'no',
        });
        res.flushHeaders();
        const flush = () => { (res as unknown as { flush?: () => void }).flush?.(); };
        const send = (event: unknown) => { res.write(`data: ${JSON.stringify(event)}\n\n`); flush(); };

        // Open immediately. Without a first byte the stream is indistinguishable from a hung
        // connection, and the first real event may be a minute away.
        res.write('retry: 3000\n\n');
        res.write(':open\n\n');
        flush();

        // A turn outlives the default socket timeout by a wide margin.
        req.setTimeout(0);
        res.setTimeout(0);

        // A keepalive comment, so an intermediary with a short read timeout does not drop a turn
        // that is thinking. Comments carry no data and the client ignores them.
        const keepalive = setInterval(() => { res.write(':keepalive\n\n'); flush(); }, 15_000);

        // A disconnect ends the STREAM, not the turn. The person who reloads, or opens another page
        // while the agent thinks, comes back to the answer: the turn runs to its end within its own
        // limits (services/chat/internal/turn-guard.ts) and is saved, and the page reads it back (c9's
        // finding on crew64, 2.11: a question left mid-thought had no answer, no notice and no log
        // row after a reload). Until then a closed stream aborted the turn, so leaving cost the
        // answer. Stop is the person saying so: POST /v1/chat/threads/:id/stop aborts the turn.
        // The RESPONSE's `close` is the one that fires when the connection goes (on Express 5 the
        // request's fires as soon as its body is read).
        let finished = false;
        res.on('close', () => {
            finished = true;
            clearInterval(keepalive);
        });

        try {
            for await (const update of runChatTurn({ storage, config }, owner(req), threadId, text, turn.signal, attachmentKeys, {
                locale,
                // The browser's own time zone, for the person's local time in the turn note; the
                // service checks it and the person's chosen zone wins (services/chat/internal/turn-guard.ts).
                ...(typeof timezone === 'string' && timezone.length <= 64 ? { timezone } : {}),
            })) {
                if (update.kind === 'done' || update.kind === 'error') turn.finishing();
                if (!finished) send(update);
            }
        } catch (err) {
            logger.warn(`[chat] turn failed: ${(err as Error).message}`);
            if (!finished) send({ kind: 'error', message: (err as Error).message });
        } finally {
            clearInterval(keepalive);
            turn.end();
            if (!finished) res.end();
            // The turn is over and saved: a chat page opened while it ran, in another tab or after
            // the person went to another page and came back, reads the conversation again.
            emitChange('chat', identity(req));
        }
    });

    return router;
}
