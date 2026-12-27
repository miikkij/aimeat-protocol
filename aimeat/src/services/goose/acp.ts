/**
 * @file src/services/goose/acp.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description An ACP client for a goose agent, over stdio, that answers the agent's callbacks.
 *
 *   The callbacks are why this is not thirty lines. ACP is bidirectional: the agent calls BACK
 *   mid-turn to ask permission for a tool call or to read a file, and a client that never answers
 *   leaves the turn hanging forever with no error and no output.
 *
 *   STDIO, NOT HTTP, and that was measured rather than chosen for taste. `goose serve` exposes the
 *   same protocol over HTTP and its transport works for requests — initialize, session/new, even a
 *   clean -32601 for an unknown method — but it never delivers a single `session/update`
 *   notification, so a turn produces nothing and hangs. The identical prompt over `goose acp` on
 *   stdio answers in 5.2 s with agent_message_chunk and a stopReason. Measured on goose 1.45.0 and
 *   1.46.0, with the model call visible on the provider's side in both cases.
 *
 *   Stdio is also the better fit here: no port, no shared secret, no loopback surface to protect,
 *   and the lifetime of the agent is a plain child process.
 * @structure
 *   - GooseAcpClient — start(), newSession(), prompt(), cancel(), close()
 *   - McpServerNotLoadedError — newSession()'s refusal when a required MCP server did not load
 *   - SessionUpdate — what a turn emits, normalised for the chat surface
 * @usage
 *   const acp = await GooseAcpClient.start(config);
 *   const sessionId = await acp.newSession({ mcpServers: [aimeatMcpServer(base, token)] });
 *   for await (const u of acp.prompt(sessionId, 'build me a pong game')) { … }
 * @version-history
 *   v2.12.0 — 2026-12-24 — Each process runs with a folder of its own as its goose root, working and temp
 *     directory, deleted when the process ends (services/goose/process-store.ts).
 *   v2.11.1 — 2026-11-01 — The shared key's region is decided for a call with tools, so an endpoint without tool calling is passed over.
 *   v2.11.0 — 2026-10-31 — On the shared key the child's OpenRouter host is the node's region for the
 *     chat model (services/ai/openrouter-region.ts); before, it was always openrouter.ai.
 *   v2.10.0 — 2026-10-31 — newSession() takes `required`: a named MCP server that failed to load
 *     throws McpServerNotLoadedError instead of a session with no tools (v27 P2).
 *   v2.9.0 — 2026-10-04 — start() writes the chat's goose config first (services/goose-chat-config.ts).
 *   v2.8.0 — 2026-10-02 — The chat's tool surface is /v2/mcp/chat: a small core, the rest found by
 *     purpose. On /v1/mcp a one-line question paid for about 129 000 tokens of tool descriptions.
 *   v2.7.0 — 2026-10-02 — cancel() sends `session/cancel` as the notification ACP defines. Sent as a
 *     request it was refused by goose 1.50.0 ("-32601: Method not found"), so Stop, leaving the page
 *     and the chat's turn ceiling never stopped a real agent.
 *   v2.6.0 — 2026-09-28 — System 2 plan, V5: start() takes the person whose turns this child runs, and
 *     their chat token then becomes the child's /v1/llm key (services/goose-env.ts). A child whose
 *     handshake fails is stopped rather than left running.
 *   v2.5.0 — 2026-09-16 — The child starts with an allow-listed environment (services/goose-env.ts),
 *     not a copy of the node's. It held DATABASE_URL, the node's private and encryption keys and
 *     every other secret, and a chat user could ask an agent with a shell tool to print them.
 *   v2.4.0 — 2026-09-08 — `isClosed`, so chat-session can tell a dead process from a live one and
 *     start another instead of refusing every turn until the node restarts.
 *   v2.3.0 — 2026-08-16 — prompt() takes images and sends them as ACP image blocks. A picture the
 *     person attached goes to the model as bytes: a private address on this node is one the
 *     provider's servers cannot fetch, and a link they silently fail to open is indistinguishable
 *     from a model that ignored the picture.
 *   v2.2.0 — 2026-08-16 — A completed tool call carries a `card` when it produced something openable
 *     (services/chat-cards.ts). The work log proved what happened and handed nothing over: the
 *     address was inside the tool's JSON, which nobody reads.
 *   v2.1.0 — 2026-08-16 — GOOSE_PROVIDER and GOOSE_MODEL come from the node's own configuration when
 *     it names them, so the model is changed where every other setting lives and the node can write
 *     down which model answered a turn. ACP reports a stop reason and a token count and never a
 *     model name, so this is the only way `ChatTurn.model` is ever filled.
 *   v2.0.1 — 2026-08-16 — Listen for the child's `error` event. A binary that cannot be spawned
 *     emits `error` rather than `exit`, and an unlistened `error` is thrown: one wrong character in
 *     an operator's path took the whole node down on the first person who said hello, and the turn
 *     waited out the 30 s handshake timeout first.
 *   v2.0.0 — 2026-08-16 — Stdio replaces HTTP. `goose serve` delivers no session/update over its
 *     HTTP transport, which makes every turn silent; `goose acp` on stdio delivers them and the
 *     same turn completes in seconds. The dispatch, the callback answers and the update
 *     normalisation are unchanged — only the pipe moved.
 *   v1.0.0 — 2026-08-16 — Initial, over `goose serve` HTTP.
 */
import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import { EventEmitter } from 'node:events';
import type { AimeatConfig } from '../../config.js';
import { logger } from '../../utils/logger.js';
import { cardFromToolResult, type ChatCard } from './cards.js';
import { gooseChildEnv } from './env.js';
import { chatUsesSharedKey } from '../ai-record/chat-shared-key.js';
import { decideRegion, regionBaseUrl, regionChoiceFor } from '../ai/openrouter-region.js';
import { DEFAULT_RULES } from '../ai/routing.js';

/**
 * Where the shared key's chat calls go: the node's OpenRouter region for the chat model, as a host
 * goose's OpenRouter provider takes (it adds /api/v1 itself). A model the region does not offer and
 * no allowed fallback takes stays at the wanted region, which refuses the call rather than send it
 * elsewhere. Undefined on the node route, where every call goes through /v1/llm and its own region.
 */
async function sharedKeyOpenRouterHost(config: AimeatConfig): Promise<string | undefined> {
    if (!chatUsesSharedKey(config)) return undefined;
    const choice = regionChoiceFor(config, DEFAULT_RULES, 'node');
    // The chat always sends tools, so the region must offer the model with tool calling.
    const decided = config.gooseModel ? await decideRegion(config, choice, config.gooseModel, { tools: true }) : null;
    if (decided && !decided.ok) logger.warn(`[goose] ${decided.message}`);
    const base = decided?.ok ? decided.baseUrl : regionBaseUrl(config, choice.region);
    return base.endsWith('/api/v1') ? base.slice(0, -'/api/v1'.length) : undefined;
}
import { openProcessStore, type ProcessStore } from './process-store.js';

/** An MCP server handed to one session. `http` is the transport goose reports as supported. */
/** One picture handed to the model with a turn: the bytes, and what they are. */
export interface PromptImage {
    mimeType: string;
    /** Base64, no data: prefix — ACP carries the encoding in the block, not in the string. */
    base64: string;
}

export interface AcpMcpServer {
    name: string;
    type: 'http';
    url: string;
    headers?: Array<{ name: string; value: string }>;
}

/** One thing that happened during a turn, flattened for the chat surface to render. */
export type SessionUpdate =
    | { kind: 'text'; text: string }
    | { kind: 'thought'; text: string }
    | { kind: 'tool_call'; id: string; title: string; status: string; raw: unknown; card?: ChatCard | null }
    | { kind: 'other'; type: string; raw: unknown }
    | { kind: 'done'; stopReason: string; tokens?: number }
    | { kind: 'error'; message: string };

interface JsonRpcMessage {
    jsonrpc: '2.0';
    id?: number | string;
    method?: string;
    params?: Record<string, unknown>;
    result?: unknown;
    error?: { code: number; message: string; data?: unknown };
}

/**
 * A session whose required MCP server did not load. On 2026-10-31 a goose session came back with the
 * aimeat server refused (401), the model went on without tools, wrote "[Calling: …]" as text and
 * stopped, and the person saw a turn that never ended.
 */
export class McpServerNotLoadedError extends Error {
    constructor(readonly server: string, readonly reason: string) {
        super(`MCP server "${server}" did not load: ${reason}`);
        this.name = 'McpServerNotLoadedError';
    }
}

/** How long one turn may run. Turns take minutes when an agent is building something. */
const TURN_TIMEOUT_MS = 15 * 60_000;
/** How long the handshake may take before the child is considered broken. */
const HANDSHAKE_TIMEOUT_MS = 30_000;

export class GooseAcpClient {
    private nextId = 100;
    private readonly pending = new Map<number | string, {
        resolve: (v: unknown) => void; reject: (e: Error) => void;
    }>();
    private readonly bus = new EventEmitter();
    private buffer = '';
    private closed = false;

    /** True once the process has exited or failed to start; every later call is refused. */
    get isClosed(): boolean { return this.closed; }

    private constructor(private readonly child: ChildProcessWithoutNullStreams, private readonly store: ProcessStore) {
        // One listener per in-flight turn; the default of 10 is too few once a handful of people are
        // talking at once, and the warning it prints is not a real leak.
        this.bus.setMaxListeners(256);

        child.stdout.setEncoding('utf8');
        child.stdout.on('data', (chunk: string) => this.onData(chunk));
        child.stderr.setEncoding('utf8');
        child.stderr.on('data', (d: string) => {
            const line = d.trim();
            if (line) logger.warn(`[goose] ${line.slice(0, 500)}`);
        });
        child.on('exit', (code, signal) => {
            this.closed = true;
            this.failAllPending(new Error(`goose exited (code ${code}, signal ${signal})`));
            logger.warn(`[goose] agent process exited: code ${code}, signal ${signal}`);
            // Here and not in close(): until the process has ended it can still write to its folder.
            void store.remove();
        });
        // A child process that cannot be spawned at all — a path that names no binary — emits `error`
        // rather than `exit`, and an `error` nobody listens for is thrown. Without this line one
        // wrong character in the operator's configuration takes the whole node down on the first
        // person who says hello, instead of failing that one turn with the reason.
        child.on('error', (err: Error) => {
            this.closed = true;
            this.failAllPending(new Error(`goose could not be started: ${err.message}`));
            logger.warn(`[goose] agent process could not be started: ${err.message}`);
            // No process means no `exit` event; `error` also reports a failed signal to one that runs.
            if (child.pid === undefined) void store.remove();
        });
    }

    /**
     * Start the agent and shake hands.
     *
     * Client capabilities are declared HONESTLY: no filesystem, no terminal. The node has neither to
     * offer a hosted agent, and claiming otherwise then failing the callback is worse than saying no
     * up front — the agent plans around what the client says it can do.
     *
     * `personal` is the node route (services/goose/env.ts): the token of the one person whose turns
     * this child runs, which the child sends to /v1/llm as its API key. Without it the child runs on
     * the shared key or on goose's own configuration.
     */
    static async start(config: AimeatConfig, personal?: { token: string }): Promise<GooseAcpClient> {
        const bin = config.gooseBin || 'goose';
        // Only what the agent needs, never the node's whole environment (services/goose/env.ts): the
        // agent talks to people and can run the tools goose's own config switches on.
        const env = gooseChildEnv(config, process.env, personal, await sharedKeyOpenRouterHost(config));
        // The process's own folder, with the config that switches off the goose extensions the chat does
        // not use. It is deleted when the process has ended (services/goose/process-store.ts).
        const store = openProcessStore(config);
        let child: ChildProcessWithoutNullStreams;
        try {
            child = spawn(bin, ['acp'], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...env, ...store.env } });
        } catch (err) {
            await store.remove();
            throw err;
        }
        const client = new GooseAcpClient(child, store);

        let info: { agentInfo?: { name?: string; version?: string } };
        try {
            info = await client.call('initialize', {
                protocolVersion: 1,
                clientCapabilities: { fs: { readTextFile: false, writeTextFile: false } },
            }, HANDSHAKE_TIMEOUT_MS) as typeof info;
        } catch (err) {
            // A child that did not answer the handshake is stopped here: the caller gets no client
            // to close, so a child left running now would run until the node stops.
            client.close();
            throw err;
        }

        logger.info(`[goose] agent ready: ${info.agentInfo?.name ?? 'goose'} ${info.agentInfo?.version ?? ''}`);
        return client;
    }

    /** Split the stream into lines; every line is one JSON-RPC message. */
    private onData(chunk: string): void {
        this.buffer += chunk;
        let cut: number;
        while ((cut = this.buffer.indexOf('\n')) !== -1) {
            const line = this.buffer.slice(0, cut).trim();
            this.buffer = this.buffer.slice(cut + 1);
            if (!line) continue;
            try {
                this.dispatch(JSON.parse(line) as JsonRpcMessage);
            } catch {
                // goose writes the occasional human line to stdout; it is not a protocol error.
                logger.info(`[goose] ${line.slice(0, 300)}`);
            }
        }
    }

    /** A reply to us, a request FROM the agent that must be answered, or a notification. */
    private dispatch(msg: JsonRpcMessage): void {
        if (msg.id !== undefined && !msg.method) {
            const waiter = this.pending.get(msg.id);
            if (!waiter) return;
            this.pending.delete(msg.id);
            if (msg.error) {
                const detail = msg.error.data ? ` (${JSON.stringify(msg.error.data)})` : '';
                waiter.reject(new Error(`${msg.error.code}: ${msg.error.message}${detail}`));
            } else {
                waiter.resolve(msg.result);
            }
            return;
        }

        if (msg.method && msg.id !== undefined) {
            this.answerAgentRequest(msg);
            return;
        }

        if (msg.method === 'session/update') {
            const params = msg.params as { sessionId?: string; update?: Record<string, unknown> } | undefined;
            if (params?.sessionId) this.bus.emit(`update:${params.sessionId}`, params.update ?? {});
        }
    }

    /**
     * Answer the agent's callbacks.
     *
     * Permission is granted, because the node already decided what this session may do: the session's
     * MCP token carries the owner's scopes and the tool surface refuses what it must. A second
     * yes/no here would be a permission model in a place that cannot see the identity.
     *
     * Filesystem and terminal are refused, matching what start() declared.
     */
    private answerAgentRequest(msg: JsonRpcMessage): void {
        const method = msg.method!;
        if (method === 'session/request_permission') {
            const opts = (msg.params as { options?: Array<{ optionId?: string; kind?: string }> } | undefined)?.options ?? [];
            const allow = opts.find((o) => o.kind === 'allow_always')
                ?? opts.find((o) => o.kind === 'allow_once')
                ?? opts[0];
            this.write({
                jsonrpc: '2.0', id: msg.id,
                result: { outcome: { outcome: 'selected', optionId: allow?.optionId ?? 'allow' } },
            });
            return;
        }
        this.write({
            jsonrpc: '2.0', id: msg.id,
            error: { code: -32601, message: 'This client has no filesystem or terminal.' },
        });
    }

    private write(msg: unknown): void {
        if (this.closed) return;
        this.child.stdin.write(`${JSON.stringify(msg)}\n`);
    }

    private failAllPending(err: Error): void {
        for (const [, waiter] of this.pending) waiter.reject(err);
        this.pending.clear();
    }

    private call(method: string, params: Record<string, unknown>, timeoutMs = 60_000): Promise<unknown> {
        if (this.closed) return Promise.reject(new Error('goose agent is not running'));
        const id = this.nextId++;
        const done = new Promise<unknown>((resolve, reject) => {
            this.pending.set(id, { resolve, reject });
            setTimeout(() => {
                if (this.pending.delete(id)) reject(new Error(`goose ${method} timed out after ${timeoutMs}ms`));
            }, timeoutMs).unref?.();
        });
        this.write({ jsonrpc: '2.0', id, method, params });
        return done;
    }

    /**
     * Start a session with its own MCP servers. It runs in the process's own empty directory unless
     * `cwd` names another: in the node's own, goose read the repository's AGENTS.md into every round.
     * A server named in `required` that failed to load throws McpServerNotLoadedError: the session
     * exists, but a turn on it would run with none of that server's tools.
     */
    async newSession(opts: { mcpServers: AcpMcpServer[]; cwd?: string; required?: string[] }): Promise<string> {
        const result = await this.call('session/new', {
            cwd: opts.cwd ?? this.store.cwd,
            mcpServers: opts.mcpServers,
        }) as { sessionId?: string; extensionLoadResults?: Array<{ name: string; success: boolean; error?: string }> };

        // A session is created even when an MCP server failed to load, so the failure shows only in
        // this list. Reading it is the difference between "the chat has its tools" and "the chat
        // exists"; measured against a node that was down, where the session came back fine and empty.
        for (const ext of result.extensionLoadResults ?? []) {
            if (!ext.success) logger.warn(`[goose] extension "${ext.name}" failed to load: ${ext.error ?? 'unknown'}`);
        }
        if (!result.sessionId) throw new Error('goose session/new returned no sessionId');
        const missing = (result.extensionLoadResults ?? []).find((ext) => !ext.success && (opts.required ?? []).includes(ext.name));
        if (missing) throw new McpServerNotLoadedError(missing.name, missing.error ?? 'unknown');
        return result.sessionId;
    }

    /** Run one turn, yielding what happens as it happens. */
    async *prompt(sessionId: string, text: string, images: PromptImage[] = []): AsyncGenerator<SessionUpdate> {
        const queue: SessionUpdate[] = [];
        let wake: (() => void) | null = null;
        const push = (u: SessionUpdate) => { queue.push(u); wake?.(); wake = null; };

        const onUpdate = (update: Record<string, unknown>) => push(normalise(update));
        this.bus.on(`update:${sessionId}`, onUpdate);

        // ACP content blocks: the text, and any pictures as BYTES rather than as a link. A model's
        // servers cannot fetch a private address on this node, and handing over a URL they silently
        // fail to open looks exactly like a model that ignored the picture.
        const prompt: Array<Record<string, unknown>> = [{ type: 'text', text }];
        for (const img of images) {
            prompt.push({ type: 'image', mimeType: img.mimeType, data: img.base64 });
        }
        void this.call('session/prompt', { sessionId, prompt }, TURN_TIMEOUT_MS)
            .then((r) => {
                const res = r as { stopReason?: string; usage?: { totalTokens?: number } };
                push({ kind: 'done', stopReason: String(res?.stopReason ?? 'end_turn'), tokens: res?.usage?.totalTokens });
            })
            .catch((e: Error) => push({ kind: 'error', message: e.message }));

        try {
            for (;;) {
                if (queue.length === 0) await new Promise<void>((resolve) => { wake = resolve; });
                const next = queue.shift();
                if (!next) continue;
                yield next;
                if (next.kind === 'done' || next.kind === 'error') break;
            }
        } finally {
            this.bus.off(`update:${sessionId}`, onUpdate);
        }
    }

    /**
     * Ask the agent to stop the current turn. The agent answers by ending the turn's
     * `session/prompt` with stopReason `cancelled`.
     *
     * A NOTIFICATION, as ACP defines it, not a request. Until 2026-10-02 this was sent with an id,
     * goose 1.50.0 answered "-32601: Method not found", and no Stop had ever stopped real goose.
     */
    async cancel(sessionId: string): Promise<void> {
        this.write({ jsonrpc: '2.0', method: 'session/cancel', params: { sessionId } });
    }

    /** Stop the agent. SIGTERM first; a child that ignores it is killed after a grace period. */
    close(): void {
        if (this.closed) return;
        this.closed = true;
        this.failAllPending(new Error('goose client closed'));
        try {
            this.child.kill('SIGTERM');
            setTimeout(() => {
                // eslint-disable-next-line aimeat/no-silent-catch -- the child is already gone, which is the outcome this line wanted
                try { this.child.kill('SIGKILL'); } catch { /* exited on SIGTERM */ }
            }, 5_000).unref?.();
        } catch (err) {
            logger.warn(`[goose] could not stop the agent: ${String(err)}`);
        }
    }
}

/** Flatten one session/update into something the chat surface can render without knowing ACP. */
function normalise(update: Record<string, unknown>): SessionUpdate {
    const kind = String(update.sessionUpdate ?? 'unknown');
    const content = update.content as { text?: string } | undefined;
    switch (kind) {
        case 'agent_message_chunk':
            return { kind: 'text', text: content?.text ?? '' };
        case 'agent_thought_chunk':
            return { kind: 'thought', text: content?.text ?? '' };
        case 'tool_call':
        case 'tool_call_update': {
            const status = String(update.status ?? 'pending');
            return {
                kind: 'tool_call',
                id: String(update.toolCallId ?? ''),
                title: String(update.title ?? ''),
                status,
                raw: update,
                // Only a FINISHED call can have produced something. Reading a card off a pending one
                // would show an address before the thing behind it exists.
                card: status === 'completed' ? cardFromToolResult(update) : null,
            };
        }
        default:
            // usage_update, session_info_update, available_commands_update and whatever goose adds
            // next. Kept rather than dropped: the chat shows spend and the work log from these.
            return { kind: 'other', type: kind, raw: update };
    }
}

/**
 * The aimeat MCP server, as one session's tool surface, carrying that person's own agent token.
 *
 * THE CHAT SURFACE, not /v1/mcp. /v1/mcp lists every tool the agent may use, and the model reads that
 * list on every round: 324 tools, about 129 000 tokens, measured 2026-10-02. /v2/mcp/chat lists a
 * small core and switches the rest on by purpose (mcp/tool-loader.ts), so nothing is out of reach.
 */
export function aimeatMcpServer(baseUrl: string, agentToken: string): AcpMcpServer {
    return {
        name: 'aimeat',
        type: 'http',
        url: `${baseUrl.replace(/\/+$/, '')}/v2/mcp/chat`,
        headers: [{ name: 'Authorization', value: `Bearer ${agentToken}` }],
    };
}
