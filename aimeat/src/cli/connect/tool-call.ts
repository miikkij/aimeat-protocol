/**
 * @file tool-call.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Shell fallback for connector tools. Provides `aimeat connect tools`,
 *   `aimeat connect schema`, and `aimeat connect call` for runtimes that can run
 *   commands but cannot use MCP directly.
 * @structure
 *   - CONNECT_CLI_TOOLS -- initial REST-backed tool catalog for Hello Integration
 *   - runToolList() -- prints CLI-callable tool names
 *   - runToolSchema() -- prints plain JSON input schema metadata
 *   - runToolCall() -- loads JSON input and invokes the matching REST-backed handler
 * @usage
 *   aimeat connect tools
 *   aimeat connect schema aimeat_onboarding_status
 *   aimeat connect call aimeat_message_send --json input.json
 *   aimeat connect call aimeat_memory_write --json '{"key":"k","value":"@file:notes.md"}' --expand-files
 * @version-history
 *   2026-12-29 -- A call through the serve daemon waits as long as the tool's route allows its model work
 *     (`waitMs`), not the general 120 s (security review portion 92, I-1).
 *   2026-12-26 -- `@file:` is expanded only in the tool's documented file fields (a field description
 *     that names `@file:path`); any other field expands only with --expand-files and is otherwise sent
 *     as the literal string. A connector-home path is refused in every field (security review U7,
 *     decision item 6, F-3042c0942a remaining part).
 *   2026-12-26 -- An agent_name that is a full identity must be the loaded agent's identity, node part
 *     included, also without --agent: --owner took over its owner, and another node's agent ran as the
 *     local namesake (change-prover, security review portion 75).
 *   2026-12-26 -- An @file: path inside a connector home (tokens, keys, the daemon's secret) is refused
 *     before anything is sent; every other file is read as before (secaudit 2026-12 p74, F-3042c0942a).
 *     The input's `agent_name` picks the agent when --agent is not given, and a call whose agent_name
 *     and --agent name two agents is refused (secaudit 2026-12 p75, F-445ad4b39d).
 *   2026-09-27 -- A tool that moved into aimeat_app_manage answers TOOL_MOVED with the new call, on `call` and `schema`.
 *   v1.0.0 -- 2026-05-28 -- Add initial shell fallback for agent lifecycle tools
 *   v1.1.0 -- 2026-05-28 -- Read public tool metadata from the shared MCP catalog
 *   v1.2.0 -- 2026-05-28 -- Add app, extension, and cortex CLI fallback handlers
 *   v1.3.0 -- 2026-05-28 -- Add core memory, work, wallet, board, storage, and admin handlers
 *   v1.4.0 -- 2026-05-28 -- Add remaining connector MCP handlers to CLI fallback
 *   v1.5.0 -- 2026-05-28 -- Add memory tags and owner-scope listing support
 *   v1.6.0 -- 2026-06-09 -- Add organism WORKSPACE + organism create/backup shell handlers
 *     (workspace_list/read/write/publish/update/create/object_delete/access/transfer +
 *     organism_create/export/import), so no-LLM CrewAI crews can read/write organism workspaces via
 *     `aimeat connect call`. Thin REST wrappers, server-side authz unchanged. Guarded by
 *     test/unit/connector-cli-parity.test.ts.
 *   v1.8.0 -- 2026-08-01 -- TARGET-058 Phase 11: every definition is wrapped by
 *     withProvenanceCarrying(), so a caller's `ai_provenance` block is recorded, or reported as not
 *     recorded, instead of being dropped on the floor behind an ok:true.
 *   v1.7.0 -- 2026-07-13 -- Split tool definitions + shared helpers into sibling modules
 *     (tool-call-helpers.ts, tool-call-defs-{agent,core,organism,apps}.ts) to satisfy max-file-lines;
 *     CONNECT_CLI_TOOLS is now the concatenation of those groups (order preserved).
 *   v1.9.0 -- 2026-09-06 -- secretTools joins the table: the owner's vault on the THIRD surface,
 *     which is the one a fleet daemon actually calls and the one a new tool is forgotten on.
 *   v1.10.0 -- 2026-09-08 -- adminCliTools joins the table: the operator's CORS page in one read and
 *     the write that sets a person's or an agent's list, on the third surface from day one.
 *   v1.11.0 -- 2026-09-24 -- themeCliTools joins the table: the node's themes (Themes & Styles).
 *   v1.12.0 -- 2026-09-24 -- `connect call` goes through the running serve daemon when it serves the
 *     agent, and otherwise sends a credential asked for at that moment (a key mints) instead of the
 *     stored bearer by value. A crew ran this every five seconds with an agent whose stray bearer had
 *     expired, and the node refused it every time (production refusal log L-3).
 */

import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { isAbsolute, relative, resolve } from 'node:path';
import { CLI_FALLBACK_TOOL_DEFINITIONS, getAimeatToolDefinition } from '../../tool-catalog/definitions.js';
import type { AimeatClient, ApiResponse } from './api-client.js';
import { AimeatClient as Client } from './api-client.js';
import { TOOL_ANSWER_MAX_BYTES } from '../../tool-dispatch/api-client.js';
import { loadConfig, loadAgentByName, getConfigDir, type AimeatConnectConfig } from './config.js';
import { gaiiParts, isGaii } from './agent-gaii.js';
import { resolveToken } from './agent-key.js';
import { readLiveDiscovery } from './mcp/local-discovery.js';
import { LOOPBACK_REFUSAL } from './mcp/local-admission.js';
import type { JsonObject, ConnectCliToolDefinition } from '../../tool-dispatch/tool-call-helpers.js';
import { CONNECT_CLI_TOOLS, routingAgentName } from '../../tool-dispatch/index.js';
export { CONNECT_CLI_TOOLS } from '../../tool-dispatch/index.js';
import { movedToolMessage } from '../../tool-catalog/moved-tools.js';

/** What an unknown name answers: the replacing call for a tool that moved, else that it is unknown. */
function unknownToolMessage(name: string): string {
    const moved = movedToolMessage(name);
    return moved ? `TOOL_MOVED: ${moved}` : `Unknown CLI-callable tool: ${name}`;
}

function getTool(name: string): ConnectCliToolDefinition | undefined {
    return CONNECT_CLI_TOOLS.find(tool => tool.name === name);
}

function getCliToolMetadata(name: string) {
    const definition = getAimeatToolDefinition(name);
    return definition?.visibility.cliFallback ? definition : undefined;
}

function printJson(value: unknown): void {
    console.log(JSON.stringify(value, null, 2));
}

function loadJsonSource(flags: Record<string, string>): string | null {
    if (flags.stdin === 'true') return null;
    const source = flags.json ?? flags.data;
    if (!source || source === 'true') return '{}';
    const trimmed = source.trim();
    if (trimmed.startsWith('{') || trimmed.startsWith('[')) return trimmed;
    if (!existsSync(source)) throw new Error(`Input JSON file not found: ${source}`);
    return readFileSync(source, 'utf-8');
}

async function readStdin(): Promise<string> {
    const chunks: Buffer[] = [];
    for await (const chunk of process.stdin) {
        chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString('utf-8');
}

/** A path as the file system sees it: the target of every link, or the absolute path when there is no file. */
function realOrResolved(path: string): string {
    const abs = resolve(path);
    // No such file: the absolute path is the answer, and readFileSync below says the file is missing.
    return existsSync(abs) ? realpathSync.native(abs) : abs;
}

/**
 * The connector home a `@file:` path points into, or null. The home holds the agents' tokens, their
 * keys and the serve daemon's secret, and an `@file:` value is sent to the node as the tool's input:
 * a string another account wrote, copied into a field by a shell agent, read the person's agent key
 * into a message the other account could read (secaudit 2026-12 p74, F-3042c0942a). No designed use
 * sends those files, so a path inside this home, or inside any folder named `.aimeat` (the home of
 * another project on the same machine), is refused before anything is sent. Every other file is
 * read as before. Links are followed first, so a link to a key is refused too.
 */
function connectorHomeOf(path: string): string | null {
    const fold = (p: string) => (process.platform === 'win32' ? p.toLowerCase() : p);
    const target = fold(realOrResolved(path));
    const home = fold(realOrResolved(getConfigDir()));
    const rel = relative(home, target);
    if (rel === '' || (!rel.startsWith('..') && !isAbsolute(rel))) return home;
    return target.split(/[\\/]+/).includes('.aimeat') ? target.slice(0, target.lastIndexOf('.aimeat') + '.aimeat'.length) : null;
}

/** The text of one `@file:<path>` value. A file in a connector home is refused (connectorHomeOf). */
function readFileReference(value: string): string {
    const path = value.slice('@file:'.length);
    refuseConnectorHome(path);
    return readFileSync(path, 'utf-8');
}

function refuseConnectorHome(path: string): void {
    const home = connectorHomeOf(path);
    if (home) {
        throw new Error(`@file:${path} is a file in a connector home (${home}), which holds the agents' tokens and keys. `
            + 'aimeat connect call does not read those files into a tool call. Nothing was sent.');
    }
}

/**
 * Every `@file:` value at any depth of the input, checked against the connector homes. A value that is
 * not expanded is sent as its literal text, which names the path only; it is refused all the same,
 * because no designed use names a token or a key file, and such a value in a field is the shape of a
 * string another account wrote to reach one (F-3042c0942a).
 */
function refuseConnectorHomeReferences(value: unknown): void {
    if (typeof value === 'string' && value.startsWith('@file:')) refuseConnectorHome(value.slice('@file:'.length));
    else if (Array.isArray(value)) value.forEach(refuseConnectorHomeReferences);
    else if (typeof value === 'object' && value !== null) Object.values(value).forEach(refuseConnectorHomeReferences);
}

/** Every string value `@file:<path>` at any depth, replaced by the file's text (--expand-files). */
function expandFileReferences(value: unknown): unknown {
    if (typeof value === 'string' && value.startsWith('@file:')) return readFileReference(value);
    if (Array.isArray(value)) return value.map(item => expandFileReferences(item));
    if (typeof value === 'object' && value !== null) {
        const expanded: JsonObject = {};
        for (const [key, child] of Object.entries(value)) expanded[key] = expandFileReferences(child);
        return expanded;
    }
    return value;
}

/**
 * The tool's documented file fields: the top-level fields whose description, in the tool catalogue or
 * in the CLI dispatch definition, tells the caller to use `@file:path` (aimeat_app_publish and
 * aimeat_app_draft_save `content`, aimeat_extension_install and aimeat_cortex_install `manifest`,
 * aimeat_storage_upload `data_base64`). Read from the descriptions, so the documentation and this
 * behaviour cannot drift apart.
 */
function documentedFileFields(tool: ConnectCliToolDefinition): Set<string> {
    const fields = new Set<string>();
    const sources = [getAimeatToolDefinition(tool.name)?.input, tool.input];
    for (const input of sources) {
        for (const [name, field] of Object.entries(input ?? {})) {
            if (typeof field?.description === 'string' && field.description.includes('@file:')) fields.add(name);
        }
    }
    return fields;
}

/**
 * `@file:<path>` is replaced by the file's text in the tool's documented file fields: a shell agent
 * sends an app or a manifest it could never fit on a command line. In any other field, at any depth,
 * it is replaced only with --expand-files and is otherwise sent as the literal string: an agent that
 * builds the input from text another account wrote sent the person's files to the node from a field
 * nobody meant as a file (security review U7, item 6, F-3042c0942a). A path into a connector home is
 * refused in every field.
 */
function applyFileReferences(input: JsonObject, tool: ConnectCliToolDefinition, expandAll: boolean): JsonObject {
    refuseConnectorHomeReferences(input);
    if (expandAll) return expandFileReferences(input) as JsonObject;
    const fileFields = documentedFileFields(tool);
    const out: JsonObject = { ...input };
    for (const [key, value] of Object.entries(input)) {
        if (fileFields.has(key) && typeof value === 'string' && value.startsWith('@file:')) out[key] = readFileReference(value);
    }
    return out;
}

async function readInput(flags: Record<string, string>, tool: ConnectCliToolDefinition): Promise<JsonObject> {
    const raw = flags.stdin === 'true' ? await readStdin() : loadJsonSource(flags);
    const trimmed = raw?.trim() ?? '{}';
    if (!trimmed) return {};
    const parsed = JSON.parse(trimmed) as unknown;
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
        throw new Error('Tool input must be a JSON object.');
    }
    return applyFileReferences(parsed as JsonObject, tool, flags['expand-files'] === 'true');
}

export function runToolList(flags: Record<string, string>): void {
    const tools = CLI_FALLBACK_TOOL_DEFINITIONS
        .filter(tool => tool.visibility.cliFallback)
        .map(tool => ({ name: tool.name, description: tool.description }));
    if (flags.json === 'true') {
        printJson({ tools });
        return;
    }
    for (const tool of tools) console.log(`${tool.name}\n  ${tool.description}`);
}

export function runToolSchema(toolName: string | undefined): void {
    if (!toolName) {
        console.error('Usage: aimeat connect schema <tool-name>');
        process.exitCode = 1;
        return;
    }
    const tool = getCliToolMetadata(toolName);
    if (!tool || !getTool(toolName)) {
        console.error(unknownToolMessage(toolName));
        process.exitCode = 1;
        return;
    }
    printJson(tool);
}

/** The agent one `aimeat connect call` speaks as. */
interface CallTarget { agent: string; owner: string; node_url: string }

/**
 * THROUGH THE RUNNING DAEMON, when one in this connector home serves the agent. The daemon holds a
 * current credential for every agent it serves (minted from the key and renewed on its own), so a
 * call made through it never carries a stored bearer by value, and a crew that runs this command
 * every few seconds costs the node no mint and no refused request. It is one loopback POST to
 * `/local/call/<tool>`, the same dispatch table, with the daemon's secret from serve.json.
 *
 * Null when no live daemon serves the agent, when the daemon has gone away, when it refuses the
 * secret (a file from an earlier start) or no longer holds the agent: the caller then goes to the
 * node itself.
 */
async function callThroughServeDaemon(tool: ConnectCliToolDefinition, target: CallTarget, input: JsonObject): Promise<ApiResponse | null> {
    const daemon = readLiveDiscovery();
    const row = daemon?.agents.find(a => a.agent === target.agent && a.owner === target.owner);
    if (!daemon || !row) return null;
    const loopback = new Client(`http://127.0.0.1:${daemon.port}`, daemon.secret);
    // The daemon waits as long as the tool's route allows; this end waits a little longer, so the
    // daemon's own answer, a refusal included, is what the caller gets.
    if (tool.waitMs) loopback.setLimits({ maxBytes: TOOL_ANSWER_MAX_BYTES, timeoutMs: tool.waitMs + 10_000 });
    let answer: ApiResponse;
    try {
        answer = await loopback.post(`/local/call/${encodeURIComponent(tool.name)}?agent=${encodeURIComponent(row.gaii)}`, input);
    } catch (err) {
        console.error(`[connect] the serve daemon on port ${daemon.port} did not answer (${(err as Error).message}); calling the node directly`);
        return null;
    }
    const code = String(answer?.error?.code);
    const notForThisDaemon = (Object.values(LOOPBACK_REFUSAL) as string[]).includes(code) || code === 'UNKNOWN_AGENT';
    return notForThisDaemon ? null : answer;
}

/**
 * A client for the node itself, carrying a CURRENT credential: a key mints one, else the stored
 * bearer is read. It knows whose credential it carries, so it asks again at every send and keeps
 * the record of a credential the node refused (./refused-credentials.ts).
 */
async function directClient(target: CallTarget): Promise<AimeatClient> {
    const token = await resolveToken(target.agent, target.owner, target.node_url);
    if (!token) throw new Error(`No credential for ${target.agent}@${target.owner}. Run: npx aimeat connect`);
    return new Client(target.node_url, token, { agent: target.agent, owner: target.owner });
}

export async function runToolCall(toolName: string | undefined, flags: Record<string, string>): Promise<void> {
    if (!toolName) {
        console.error('Usage: aimeat connect call <tool-name> --json input.json [--stdin] [--agent <name>] [--expand-files]');
        process.exitCode = 1;
        return;
    }
    const tool = getTool(toolName);
    const metadata = getCliToolMetadata(toolName);
    if (!tool || !metadata) {
        // A tool that became an action of another names the call that replaces it, as JSON on
        // stdout like every other answer here, so a script reading the output learns it too.
        const moved = movedToolMessage(toolName);
        if (moved) printJson({ ok: false, error: { code: 'TOOL_MOVED', message: moved } });
        else console.error(unknownToolMessage(toolName));
        process.exitCode = 1;
        return;
    }

    try {
        // Per-agent selection: if --agent is passed, route the call through THAT agent's
        // token + node URL. Without --agent, fall back to the global "primary" config
        // for backward compatibility with single-agent installs. Without this, every
        // `connect call --agent foo` silently used the primary's token and the primary's
        // agent name in the REST path -- so a multi-agent install could not target a
        // specific agent at all (the call always ran as the primary).
        let target: CallTarget;
        let config: AimeatConnectConfig | { agent: string; owner: string; node_url: string };

        const input = await readInput(flags, tool);
        // The input's `agent_name` names the agent as well, as on the connector MCP. It was ignored, so
        // a call meant for a narrow agent ran as the primary one (secaudit 2026-12 p75, F-445ad4b39d).
        // Without --agent it picks the agent; with an --agent that is another agent the call is refused.
        const named = routingAgentName(tool.name, input);
        const parts = named && isGaii(named) ? gaiiParts(named) : null;
        const agentFlag = flags.agent || (parts ? parts.agent : named);
        const ownerFlag = flags.owner || (!flags.agent && parts ? parts.owner : undefined);

        if (agentFlag) {
            const loaded = await loadAgentByName(agentFlag, ownerFlag || undefined);
            if (!loaded) {
                throw new Error(`Agent "${agentFlag}" not found in connector. Run: aimeat connect list`);
            }
            // A full identity is held to the loaded agent's own identity, node part included, whatever --agent
            // and --owner say: --owner took over its owner, and another node's agent was taken for the local
            // namesake (change-prover, security review portion 75). A bare name is held to --agent.
            if (parts ? named !== loaded.gaii : named && flags.agent && named !== loaded.agent) {
                throw new Error(`agent_name "${named}" in the input names another agent than the one this call would run as (${loaded.gaii}). Name one agent, or the same agent in both. Nothing was sent.`);
            }
            target = { agent: loaded.agent, owner: loaded.owner, node_url: loaded.config.node_url };
            config = { agent: loaded.agent, owner: loaded.owner, node_url: loaded.config.node_url };
        } else {
            const cfg = loadConfig();
            if (!cfg) throw new Error('Not configured. Run: npx aimeat connect');
            target = { agent: cfg.agent, owner: cfg.owner, node_url: cfg.node_url };
            config = cfg;
        }

        // Through the running daemon when it serves this agent; otherwise straight to the node with
        // a credential asked for now. Never a stored bearer by value: see callThroughServeDaemon.
        const response = await callThroughServeDaemon(tool, target, input)
            ?? await tool.handler({ client: await directClient(target), config, agentPath: encodeURIComponent(target.agent) }, input);
        if (!response.ok) {
            console.error(JSON.stringify(response.error ?? response, null, 2));
            process.exitCode = 1;
            return;
        }
        printJson(response.data ?? response);
    } catch (error) {
        console.error((error as Error).message);
        process.exitCode = 1;
    }
}
