/**
 * @file src/mcp/legacy-sessions.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The MCP 2025-era session code of /v1/mcp and /v2/mcp/:role: one Streamable HTTP
 *   transport and one McpServer per session, the session maps, the idle sweep, the session-principal
 *   check, and the GET (notification stream) and DELETE (close) handlers.
 *
 *   PURE EXTRACTION from mcp/index.ts (2026-10-20), so the 2026-07-28 code path can sit beside it
 *   without index.ts passing 800 lines (MCP SDK v2 migration plan doc-mvguy322f9se, step 5). The
 *   code is unchanged; what it reached from the router's closure (the config, the storage, the
 *   request authority, authenticate() and createMcpServer()) is handed in as LegacySessionDeps.
 *   Every 2025-era client keeps this code path byte for byte (decision 2026-10-20, item 2).
 * @structure LegacySessionDeps · legacySessions(deps) → { servePost, handleGet, handleDelete }
 * @usage
 *   const legacy = legacySessions({ config, storage, authority, authenticate, createMcpServer });
 *   await legacy.servePost(req, res, verified, token, serverRole);
 * @version-history
 *   2026-12-21 — The GET notification stream is ended at the start of a stop's drain, as the
 *     2026-07-28 listen stream is; the session stays (wish-the-stop-ends-mcp-post-streams-at-the-start-of-the-drain).
 *   2026-12-16 — SECURITY: the GET notification stream asks its token again every 30 s
 *     (mcp/listen-credential-watch.ts, the 2026-07-28 listen stream's watch) and ends with `event:
 *     revoked` or `event: expired`; it asked nothing after it opened, and heard the agent's resource and
 *     tool-list changes until the idle sweep after its token was revoked or its session ended (security
 *     review portion 21, coherence C1). The session stays for a request with a token that holds.
 *   2026-11-08 — The session caps count per owner too (mcp.legacy_sessions_per_owner, 300), and past
 *     the node cap the session closed is the least recently used one of the owner holding the most
 *     sessions, so one account's agents do not close other accounts' sessions (secaudit2026nov08
 *     round 14, mcp-legacy-session-node-cap-evicts-other-owners).
 *   2026-11-04 — Session caps: past mcp.legacy_sessions_per_principal (100) or mcp.legacy_sessions_total
 *     (1000) a new session closes the least recently used one, as the idle sweep closes one; 0 is no
 *     limit. The sweep's close moved into closeSession() unchanged (codebase analysis 2026-11-03, item C5).
 *   v1.1.0 — 2026-10-20 — The agent admission and the first-contact records come from
 *     services/mcp-agent-admission.ts, and the answer to a request without a token from
 *     mcp/unauthenticated-answer.ts, both shared with the 2026-07-28 path. Same answers, same writes.
 *   v1.0.0 — 2026-10-20 — Extracted from mcp/index.ts. No behaviour change.
 */
import type { Request, Response } from 'express';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { randomBytes } from 'node:crypto';
import { NodeStreamableHTTPServerTransport } from '@modelcontextprotocol/node';
import type { McpServer } from '@modelcontextprotocol/server';
import type { AimeatConfig } from '../config.js';
import type { Storage } from '../storage/interface.js';
import { logger } from '../utils/logger.js';
import type { SurfaceRole } from '../tool-catalog/surfaces.js';
import { touchChatInstance } from '../services/chat/instance-write.js';
import { markAgentMcpUse } from '../services/agent/mcp-touch.js';
import { admitMcpAgent, recordMcpContact } from '../services/mcp/agent-admission.js';
import { answerWithoutToken } from './unauthenticated-answer.js';
import type { VerifiedToken } from '../auth/jwt.js';
import { sameMcpPrincipal, type mcpRequestAuthority } from './request-authority.js';
import { mcpSessionPlatform } from './session-platform.js';
import { noteMcpSession, forgetMcpSession } from './session-registry.js';
import { watchListenCredential } from './listen-credential-watch.js';
import { endOnDrain } from '../services/node/lifecycle.js';

/** What the session code reached from the router's closure before it moved here. */
export interface LegacySessionDeps {
    config: AimeatConfig;
    storage: Storage;
    authority: ReturnType<typeof mcpRequestAuthority>;
    authenticate: (req: Request, res: Response) => Promise<VerifiedToken | null>;
    createMcpServer: (agentGaii: string, scopes: string[], role: SurfaceRole | 'all', getToken: () => string | undefined, owner?: string) => Promise<McpServer>;
}

export function legacySessions(deps: LegacySessionDeps) {
    const { config, storage, authority, authenticate, createMcpServer } = deps;

    // Per-session transports
    const transports = new Map<string, NodeStreamableHTTPServerTransport>();
    // Map MCP session IDs to ChatInstance IDs for heartbeat tracking
    const sessionChatInstances = new Map<string, string>();
    const sessionPrincipals = new Map<string, VerifiedToken>();

    function sessionAllowed(req: Request, res: Response, id: string, auth: VerifiedToken | null): auth is VerifiedToken {
        if (!auth) {
            if (!res.headersSent) res.status(401).json({ jsonrpc: '2.0', error: {
                code: -32001, message: 'Authentication required for this MCP session.' }, id: req.body?.id ?? null });
            return false;
        }
        const initial = sessionPrincipals.get(id);
        if (!initial || !sameMcpPrincipal(initial, auth)) {
            res.status(403).json({ jsonrpc: '2.0', error: {
                code: -32003, message: 'This MCP session belongs to a different principal.' }, id: req.body?.id ?? null });
            return false;
        }
        return true;
    }
    // IDLE EXPIRY (memory trace 2026-08-19). Every session carries a full McpServer — hundreds of
    // registered tools, each with its Zod schema graph — and until now a session died ONLY when the
    // client sent DELETE. Most clients never do: a closed desktop app, a dropped connection or a
    // restarted daemon just stops talking, so its server object stayed in `transports` forever.
    // Production heap snapshot: 17,815 live Zod check-closures and ~1 GB of retained schema graphs
    // after four hours. The sweep below closes any session with no request for
    // config.mcpSessionIdleMinutes; a returning client gets the spec's 404 and re-initializes.
    const sessionLastSeen = new Map<string, number>();
    // Which agent a session belongs to and which tool it came from, so the requests that follow the
    // initialize can keep the agent's MCP use current (services/agent/mcp-touch.ts) without a
    // second token parse. Cleaned wherever the other session maps are.
    const sessionAgents = new Map<string, { gaii: string; platform: string }>();
    // The account each session's principal acts for, so the caps count per owner (secaudit2026nov08
    // round 14). Cleaned wherever the other session maps are.
    const sessionOwners = new Map<string, string>();
    // Every config.mcpSessionSweepMs (10 s shipped): the scan is a Map walk over a handful of
    // sessions, and a short interval is what lets the idle floor go sub-minute. The E2E runner pins
    // 1 s so e2e-mcp-session-expiry proves a 6-second idle in 8 s rather than 18.
    /** Close one session and drop it from every map, as the idle sweep always did. */
    function closeSession(id: string, t: NodeStreamableHTTPServerTransport, why: string): void {
        // close() fires transport.onclose, which removes the session from every map.
        void Promise.resolve(t.close()).catch(err =>
            logger.warn(`MCP ${why}: transport close failed; maps are cleaned regardless`, { error: String(err) }));
        transports.delete(id);
        sessionChatInstances.delete(id);
        sessionPrincipals.delete(id);
        sessionLastSeen.delete(id);
        sessionAgents.delete(id);
        sessionOwners.delete(id);
        forgetMcpSession(id);
    }
    const sweeper = setInterval(() => {
        const cutoff = Date.now() - config.mcpSessionIdleMinutes * 60_000;
        let reaped = 0;
        for (const [id, t] of transports) {
            const seen = sessionLastSeen.get(id) ?? 0;
            if (seen < cutoff) {
                reaped++;
                closeSession(id, t, 'idle sweep');
            }
        }
        if (reaped > 0) logger.info(`MCP idle sweep: closed ${reaped} session(s) idle over ${config.mcpSessionIdleMinutes} min (${transports.size} remain)`);
    }, config.mcpSessionSweepMs);
    sweeper.unref();

    /**
     * THE SESSION CAPS (codebase analysis 2026-11-03, item C5). Each session holds a whole McpServer,
     * about 2.7 MB, and the idle limit was the only bound: a client that opened a session per
     * conversation and never closed one kept them all for an hour. After a new session is stored,
     * the least recently used sessions of the same principal past mcp.legacy_sessions_per_principal,
     * then of the whole node past mcp.legacy_sessions_total, are closed the way the idle sweep closes
     * one; their client gets the spec's 404 and initializes again. 0 is no limit. The defaults (100
     * and 1000) are far above what one client opens. The new session is never the one closed.
     *
     * ONE ACCOUNT'S SESSIONS ARE PAID FOR BY THAT ACCOUNT (secaudit2026nov08 round 14). The sessions
     * are also counted per owner, past mcp.legacy_sessions_per_owner, so the owner's own agents
     * together have a bound, and past the node cap the session closed is the least recently used one
     * of the owner holding the most sessions, not of whoever was idle longest. An owner with fewer
     * sessions than another keeps them while the other has more.
     */
    function enforceSessionCaps(newId: string, sub: string, owner: string | undefined): void {
        const leastRecent = (ids: string[]) => ids.sort((a, b) => (sessionLastSeen.get(a) ?? 0) - (sessionLastSeen.get(b) ?? 0));
        const perPrincipal = config.mcpLegacySessionsPerPrincipal;
        if (perPrincipal > 0) {
            const mine = [...sessionPrincipals].filter(([id, p]) => p.sub === sub && id !== newId).map(([id]) => id);
            for (const id of leastRecent(mine).slice(0, Math.max(0, mine.length + 1 - perPrincipal))) {
                const t = transports.get(id);
                if (t) closeSession(id, t, 'session cap (per principal)');
            }
        }
        const perOwner = config.mcpLegacySessionsPerOwner;
        if (perOwner > 0 && owner) {
            const ours = [...sessionOwners].filter(([id, o]) => o === owner && id !== newId).map(([id]) => id);
            for (const id of leastRecent(ours).slice(0, Math.max(0, ours.length + 1 - perOwner))) {
                const t = transports.get(id);
                if (t) closeSession(id, t, 'session cap (per owner)');
            }
        }
        const total = config.mcpLegacySessionsTotal;
        while (total > 0 && transports.size > total) {
            // The owner holding the most sessions (a session with no owner on record counts as its
            // own), its least recently used session first.
            const byOwner = new Map<string, string[]>();
            for (const id of transports.keys()) {
                if (id === newId) continue;
                const o = sessionOwners.get(id) ?? `session:${id}`;
                const list = byOwner.get(o);
                if (list) list.push(id); else byOwner.set(o, [id]);
            }
            if (byOwner.size === 0) break;
            const most = Math.max(...[...byOwner.values()].map(l => l.length));
            const candidates = [...byOwner.values()].filter(l => l.length === most).flatMap(l => l);
            const id = leastRecent(candidates)[0];
            const t = transports.get(id);
            if (!t) break;
            closeSession(id, t, 'session cap (node)');
        }
    }

    // The session half of the POST handler: everything after the loop brake, the origin check and
    // authenticate(), which mcp/index.ts runs for both eras.
    async function servePost(req: Request, res: Response, verified: VerifiedToken | null, token: string | undefined, serverRole: SurfaceRole | 'all'): Promise<void> {
        // Determine session ID from header
        const sessionId = req.headers['mcp-session-id'] as string | undefined;

        if (sessionId && transports.has(sessionId)) {
            if (!sessionAllowed(req, res, sessionId, verified)) return;
            // Existing session — update lastSeen for session tracking
            sessionLastSeen.set(sessionId, Date.now());
            const ciId = sessionChatInstances.get(sessionId);
            if (ciId) {
                // notify:false — this heartbeat fires on every tool call, and a `chat` change event
                // per call would have every open browser re-fetching the list dozens of times a minute.
                touchChatInstance({ storage }, ciId, { notify: false }).catch(err => { logger.warn('handleMcpPost: continuing after a suppressed failure', { error: String(err) }); });
            }
            // The agent's own MCP-use mark, throttled inside: the MCP page reads "viimeksi" from it.
            const who = sessionAgents.get(sessionId);
            if (who) void markAgentMcpUse(storage, who.gaii, who.platform);
            const transport = transports.get(sessionId)!;
            await authority.run(token!, verified, () =>
                transport.handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, req.body));
            return;
        }

        // Session ID was provided but session doesn't exist (server restart, expired, etc.)
        // MCP spec: MUST return 404 so client knows to re-initialize
        if (sessionId) {
            const body = req.body;
            const method = Array.isArray(body) ? body[0]?.method : body?.method;
            if (method !== 'initialize') {
                res.status(404).json({
                    jsonrpc: '2.0',
                    error: { code: -32600, message: 'Session not found. Please re-initialize.' },
                    id: (Array.isArray(body) ? body[0]?.id : body?.id) ?? null,
                });
                return;
            }
            // If method IS 'initialize', allow fall-through to create a new session
        }

        // New session: authenticate the agent via OAuth token
        // MCP ALWAYS requires GHII authentication — no anonymous access allowed
        const agentGaii = verified?.sub;
        let sessionOwner = verified?.owner;
        const mcpClientName = verified?.mcp_client;

        if (!agentGaii) {
            // The public catalogue for tools/list, else the OAuth challenge (mcp/unauthenticated-answer.ts).
            await answerWithoutToken(req, res, config, 'legacy');
            return;
        }

        // agentGaii is guaranteed to be a string here (401 returned above if not)
        const authenticatedGaii: string = agentGaii;

        // Validate agent exists and has a real owner
        let chatInstanceId: string | undefined;
        let sessionAgentInfo: { gaii: string; platform: string } | undefined;

        {
            // A known agent, a real owner, a GHII account (services/mcp/agent-admission.ts, shared
            // with the 2026-07-28 path).
            const admitted = await admitMcpAgent(storage, authenticatedGaii);
            if (!admitted.ok) {
                res.status(admitted.status).json({
                    jsonrpc: '2.0',
                    error: { code: admitted.code, message: admitted.message },
                    id: req.body?.id ?? null,
                });
                return;
            }
            sessionOwner = admitted.owner;

            // Upsert ChatInstanceRecord for session tracking
            // Prefer mcp_client from JWT (set during OAuth consent) over User-Agent sniffing
            const platform = mcpSessionPlatform(mcpClientName, req.headers['user-agent']);
            // The chat-instance row, the onboarding signal and the agent's MCP-use mark, once per session.
            chatInstanceId = await recordMcpContact({ storage, config }, { gaii: authenticatedGaii, owner: sessionOwner, platform });
            sessionAgentInfo = { gaii: authenticatedGaii, platform };
        }

        // Create transport and MCP server for this session
        const transport = new NodeStreamableHTTPServerTransport({
            sessionIdGenerator: () => `mcp-${randomBytes(16).toString('hex')}`,
        });

        const mcpServer = await authority.run(token!, verified!, () =>
            createMcpServer(authenticatedGaii, authority.scopes, serverRole, authority.token, sessionOwner));

        transport.onclose = () => {
            if (transport.sessionId) {
                transports.delete(transport.sessionId);
                sessionChatInstances.delete(transport.sessionId);
                sessionPrincipals.delete(transport.sessionId);
                sessionLastSeen.delete(transport.sessionId);
                sessionAgents.delete(transport.sessionId);
                sessionOwners.delete(transport.sessionId);
                forgetMcpSession(transport.sessionId);
            }
        };

        await mcpServer.connect(transport);

        await authority.run(token!, verified!, () =>
            transport.handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse, req.body));

        // Store transport for session reuse (sessionId is generated during handleRequest)
        if (transport.sessionId) {
            transports.set(transport.sessionId, transport);
            sessionLastSeen.set(transport.sessionId, Date.now());
            sessionPrincipals.set(transport.sessionId, verified!);
            if (chatInstanceId) {
                sessionChatInstances.set(transport.sessionId, chatInstanceId);
            }
            if (sessionAgentInfo) sessionAgents.set(transport.sessionId, sessionAgentInfo);
            if (sessionOwner) sessionOwners.set(transport.sessionId, sessionOwner);
            // So DELETE /v1/agents/:name and POST /v1/agents/:gaii/rekey can take this socket down
            // with the agent's other credentials (mcp/session-registry.ts).
            noteMcpSession(transport.sessionId, authenticatedGaii, () => transport.close());
            enforceSessionCaps(transport.sessionId, verified!.sub, sessionOwner);
        }
    }

    // GET handler (SSE server→client notifications) — role-agnostic; the session is already bound
    // to its (role-scoped) server from the POST that created it.
    const handleMcpGet = async (req: Request, res: Response) => {
        const auth = await authenticate(req, res);
        if (res.headersSent) return;
        const sessionId = req.headers['mcp-session-id'] as string | undefined;
        if (!sessionId || !transports.has(sessionId)) {
            res.status(400).json({ error: 'Missing or invalid mcp-session-id header' });
            return;
        }
        if (!sessionAllowed(req, res, sessionId, auth)) return;
        sessionLastSeen.set(sessionId, Date.now());
        const transport = transports.get(sessionId)!;
        // The stream's token is asked again every 30 s, as the 2026-07-28 listen stream's is
        // (mcp/listen-credential-watch.ts): revoked, its session ended or past its expiry, the stream
        // ends with `event: revoked` or `event: expired`, and the session itself stays for a request
        // with a token that holds (coherence C1). Only this GET response ends.
        const token = req.headers.authorization?.startsWith('Bearer ') ? req.headers.authorization.slice(7) : '';
        const stopWatch = watchListenCredential(storage, config.nodeId, token, auth, res, () => { if (!res.writableEnded) res.end(); });
        res.on('close', stopWatch);
        // A stop ends this stream at the start of its drain (services/node/lifecycle.ts); the session
        // stays, and the client opens the stream again on the process that serves next. Unregistered,
        // it held the stopping process for the whole drain limit.
        endOnDrain(res);
        await transport.handleRequest(req as unknown as IncomingMessage, res as unknown as ServerResponse);
    };

    // DELETE handler — close session (role-agnostic)
    const handleMcpDelete = async (req: Request, res: Response) => {
        const auth = await authenticate(req, res);
        if (res.headersSent) return;
        const sessionId = req.headers['mcp-session-id'] as string | undefined;
        if (!sessionId || !transports.has(sessionId)) {
            res.status(404).json({ error: 'Session not found' });
            return;
        }
        if (!sessionAllowed(req, res, sessionId, auth)) return;
        const transport = transports.get(sessionId)!;
        await transport.close();
        transports.delete(sessionId);
        res.status(200).json({ closed: true });
    };

    return { servePost, handleGet: handleMcpGet, handleDelete: handleMcpDelete };
}
