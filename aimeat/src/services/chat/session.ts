/**
 * @file src/services/chat/session.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description One turn of the chat, end to end: the person's identity, the agent process, the
 *   conversation record, and what came back.
 *
 *   WHICH PROCESS RUNS A TURN (services/goose/env.ts, services/chat/internal/agent-pool.ts).
 *   - The node route, the default (no AIMEAT_GOOSE_PROVIDER_API_KEY): each person has an agent
 *     process of their own, started on their first turn and closed when idle. Its model calls go to
 *     this node's /v1/llm with that person's chat token, so the owner's model policy, budget and
 *     allowance apply and the usage is recorded to them. A process never runs another person's turn,
 *     because its token would spend the wrong person's budget.
 *   - The shared key, the operator's special case: ONE process for everybody, on the operator's key,
 *     with no per-person metering. This is how every node ran before 2026-09-28.
 *   In both, each conversation gets a goose session inside the process, with its own MCP server list,
 *   so a session speaks to this node as the person who owns it and the tool surface refuses
 *   everything they may not do.
 *
 *   Session ids belong to a running process. When a process is replaced, every id it handed out
 *   means nothing, so they are stamped with the generation that issued them and a stale one is
 *   silently replaced rather than used. The conversation itself is unaffected: it lives in the
 *   person's memory, and goose's own store is a cache.
 * @structure
 *   - chatEnabled() — whether this node has an agent at all
 *   - (who pays and on which model: services/chat/chat-status.ts chatAiStatus, since v1.20.0)
 *   - chatRefusal() — the refusal /v1/llm would give this person's chat, as they read it
 *   - runChatTurn() — the whole turn, yielding updates as they happen and persisting both sides
 *   - withoutToolMarkers() — the answer without the "[Calling: …]" lines a model writes as text
 *   - resetChatSession() / endChatSession() — a conversation's session ends, with its MCP token
 *   - retireSharedChatProcess() — the shared-key process ends once it has run an erased account's turns
 *   - shutdownChat() — stop every agent process
 * @usage
 *   for await (const u of runChatTurn({ storage, config }, ownerName, threadId, text)) { … }
 * @version-history
 *   2027-01-02 — The tokens of an earlier run are revoked only when no other process of the node is alive: during
 *     a deploy without a gap the new process ended the tokens the old one still answered turns with.
 *   2026-12-30 — withoutToolMarkers takes the parameter pieces out in one pass (internal/tool-markers.ts; security review portion 98).
 *   v1.23.0 -- 2026-12-29 -- A file that only a model of this server (or a named one) may read reaches a chat that
 *     has such a model: the person's process is held to it from then on (./model-holds.ts). A file no model of
 *     the chat may read is named to the agent, and the turn goes on without it.
 *   2026-12-26 -- A deleted conversation, or an erased account, that the shared-key process ran ends that
 *     process after its turns in flight, so goose's copy of the text goes with the process's folder;
 *     the next turn starts a new process (retireSharedChatProcess; security review U5 decision 6, F-33a6bbc058).
 *   2026-12-26 -- An attached spreadsheet is read in its account's turn (security review, portion 80).
 *   2026-12-26 -- The browser's zone is remembered for the account and not for its name (person-zone.ts).
 *   2026-12-25 -- The chat agent's name comes from agent-name.ts.
 *   v1.22.1 -- 2026-12-24 -- A goose session runs in its process's own folder, which ends with the process (goose/process-store.ts).
 *   v1.22.0 -- 2026-12-23 -- Security review portion 42. Only a program that does not start marks the chat out
 *     of use; a full pool answers CHAT_BUSY and another fault CHAT_NOT_STARTED, to that person alone
 *     (F-d8f3ff89d5). The attachments are read when nothing refuses the turn (F-959638f7da), and the prompt
 *     says that they are the person's material (F-72c0139285). A turn whose conversation is deleted, or
 *     that is stopped before the agent is asked, ends there with its session token, and a goose that
 *     does not obey Stop is left behind after 15 s (F-9a53dc25c2).
 *   v1.21.1 -- 2026-11-08 -- The attachments are read with { storage, config }, as every AI input file is (services/ai-inputs/inputs.ts; secaudit2026nov08b round 15b).
 *   v1.21.0 -- 2026-11-07 -- A chat agent that does not start answers CHAT_AGENT_DOWN in the person's language and marks the agent down (chat/internal/agent-health.ts); one whose process ends mid-turn answers CHAT_AGENT_STOPPED, and the next turn starts a fresh one; "goose exited (…)" stays in the log (Jouni, 2026-11-07).
 *   v1.20.0 -- 2026-11-07 -- chatPayer() moved into services/chat/chat-status.ts chatAiStatus(), which asks the same plan once for the payer, the model and the refusal.
 *   v1.19.0 -- 2026-11-02 -- The turn note carries the person's local date and time (clockLine): their
 *     own time zone, else `opts.timezone`, the one their browser sent with the turn (crew68), which is
 *     also remembered for the home feed's local times (services/account-facts/person-zone.ts).
 *   v1.18.0 -- 2026-11-02 -- A turn that ends with no words, no tool call and no card is asked once more
 *     in the same session; only an empty second answer writes chatTurn.noAnswer (the Chief of Staff,
 *     2.11 02.20).
 *   v1.17.0 -- 2026-11-02 -- A turn that ended with no words, no tool call and no card writes
 *     chatTurn.noAnswer, shown and saved, instead of an empty answer the page showed as nothing (crew60).
 *   v1.16.0 -- 2026-10-31 -- A turn that published an app ends at its limit without the answer phase,
 *     and its words always carry the app's address (chatTurn.appReady), taken from the publish call's
 *     own answer. On crew34 the model published, read the person's data until the time ran out, and
 *     the turn ended in "say continue" with no address (v31 K35).
 *   v1.15.0 -- 2026-10-31 -- withoutToolMarkers also removes a tool call the model wrote in its own
 *     syntax and goose could not parse: DeepSeek's DSML tags and a `name="…" string="…"` fragment (v31 K36).
 *   v1.14.0 -- 2026-10-31 -- The session's MCP token names the MCP endpoint and the process's /v1/llm
 *     token does not (chat-agent.ts). A session whose aimeat MCP server did not load ends the turn
 *     with CHAT_TOOLS_NOT_CONNECTED in the person's language, and "[Calling: …]" lines a model wrote
 *     as text are not kept in the record (v27 P2).
 *   v1.13.1 -- 2026-10-29 -- Attachments are read under the node's PDF read limits
 *     (secaudit2026oct26 round 8c, memory-b-09).
 *   v1.13.0 — 2026-10-29 — A refusal carries `choices` when the allowance the owner bought is spent,
 *     and a turn whose agent met a refusal midway ends with the same notice when the gate now
 *     refuses (UX review 2026-10-29, A1).
 *   v1.12.0 — 2026-10-29 — A turn that /v1/llm would refuse ends before the agent starts, with the
 *     person's sentence in their language and the AI settings address (chatRefusal). Until now goose
 *     ran, met the refusal and relayed its English text, so a new Solo customer read "No OpenRouter
 *     API key configured. Set one in Settings." (UX review 2026-10-29, A2).
 *   v1.11.0 -- 2026-10-27 -- A goose session's MCP token is revoked when its session ends: a reset, a
 *     deleted conversation (endChatSession), a session that replaces it, and the close of the process
 *     that holds it. A chat agent's tokens from an earlier run of the node, whose processes are gone,
 *     are revoked before this run mints its first one (secaudit2026oct26,
 *     goose-chat-config.goose-root-retains-conversations-and-live-mcp-tokens).
 *   v1.10.0 — 2026-10-22 — A goose session is resumed only for the person and thread the node opened
 *     it for (sessionOpeners); a session id that the thread record names but this node did not open
 *     for that thread opens a fresh session (secaudit 2026-10, r55).
 *   v1.9.0 — 2026-10-04 — A goose session runs in the chat's own empty directory, not the node's.
 *   v1.8.0 — 2026-10-02 — The node speaks in the turn and the turn has a ceiling
 *     (services/chat-turn-guard.ts). A progress line within 1.5 s and one per kind of step, in the
 *     page's language; a note asks the model to write between its steps and says how a new agent is
 *     proposed; past the main phase's limit the turn is cancelled and the agent asked, in the same
 *     session, to answer from what it found; past that, the node ends the turn in words of its own.
 *     The words after a round of tool calls start a new paragraph. Measured on deepseek-v4-pro on
 *     the node route: the agent request went from first words at 141.8 s and no proposal to a line
 *     at 1.7 s and a proposal at 64.7 s.
 *   v1.7.0 — 2026-09-29 — Attachments are read through the classification reader (TARGET-082).
 *   v1.6.0 — 2026-09-28 — System 2 plan, V5: without the shared key each person's turns run in a
 *     process of their own whose model calls go through /v1/llm with their chat token, so the model
 *     policy, the budget and the metering apply to the chat (Jouni's ruling J6). chatPayer() answers
 *     who pays. The model a turn records is the operator's only on the shared key, because /v1/llm
 *     chooses the model per call.
 *   v1.5.1 — 2026-09-12 — resolveGhii takes the node; the composed GHII moved into the helper.
 *     wish-identity-gate-sees-resolveghii.
 *   v1.5.0 — 2026-09-08 — An agent process that exited is replaced on the next turn instead of
 *     being kept as a client that refuses everything.
 *   v1.4.0 — 2026-08-17 — A spreadsheet, a Word document and a PDF become text instead of being
 *     turned away. A .xlsx arrives as CSV, which is what the next question usually wants. The
 *     pre-2007 binary formats are named as unsupported with the one step that fixes them.
 *   v1.3.0 — 2026-08-16 — Attachments are files, not only pictures: a text file is quoted into the
 *     prompt under its own name, and a format that needs parsing is named to the agent so it can
 *     tell the person it never saw it.
 *   v1.2.0 — 2026-08-16 — A turn takes an AbortSignal and CANCELS the agent when it fires. Stopping
 *     used to close the stream and nothing else: goose kept answering a question nobody would read,
 *     on the node's key. Leaving the page is the same event.
 *   v1.1.0 — 2026-08-16 — An agent turn records the model when the node is the one that chose it
 *     (AIMEAT_GOOSE_MODEL). ChatTurn.model has existed since the first version and nothing ever
 *     wrote it, so the chip naming the model never appeared.
 *   v1.0.1 — 2026-08-16 — The work log keys tool calls by id rather than title. Only the opening
 *     event carries a title, so every call stayed at "starting" no matter how it ended. Seen in a
 *     browser against a real agent, where one completed call read as still running.
 *   v1.0.0 — 2026-08-16 — Initial.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { GooseAcpClient, McpServerNotLoadedError, aimeatMcpServer, type PromptImage, type SessionUpdate } from '../goose/acp.js';
import {
    FILES_NOTE, TURN_LIMITS, TurnWatch, stepForTool, turnNote, clockLine, wrapUpPrompt, withTicks, progressText, stoppedText, noAnswerText, appReadyText, publishedAppUrl,
    type GuardReason, type NodeUpdate, type ProgressStep,
} from './internal/turn-guard.js';
import { DEFAULT_LOCALE, createT, type Locale } from '../../i18n.js';
import { ensureChatAgent, mintChatAgentToken } from './agent.js';
import { CHAT_AGENT_NAME } from '../agent-record/chat-agent-name.js';
import { AgentPool, AgentPoolFullError, type AgentLease, type PoolStart } from './internal/agent-pool.js';
import { NameNotReadyError } from '../agent/free-name.js';
import { chatUsesSharedKey } from '../ai-record/chat-shared-key.js';
import { prepareAiCall } from '../ai/completion.js';
import { AiCompletionError } from '../ai-record/errors.js';
import type { BalanceChoice } from '../ai/ai-fix-words.js';
import { appendTurn, readThread, setGooseSession, type ChatTurn } from './threads.js';
import { resolveGhii } from '../../utils/ghii-resolver.js';
import { readAttachments, MAX_ATTACHMENTS_PER_TURN, type ReadAttachments } from './internal/attachments.js';
import { endHold, heldModels, heldTo, readForChat } from './model-holds.js';
import { pdfReadLimits } from '../file-text/pdf-bounded.js';
import { systemReader } from '../classification/reader.js';
import { displayPrefsFor } from '../display-prefs.js';
import { rememberPersonZone } from '../account-facts/person-zone.js';
import { logger } from '../../utils/logger.js';
import { otherProcessAlive } from '../process-lease.js';
import { chatAgentHealth, noteChatAgentDown, noteChatAgentUp } from './internal/agent-health.js';
import { withoutToolParameters } from './internal/tool-markers.js';

export interface ChatDeps { storage: Storage; config: AimeatConfig }

/** A turn the node refused before the agent started: the person's sentence and where to fix it. */
export interface ChatRefusedUpdate { kind: 'error'; message: string; code: string; settingsUrl?: string; choices?: BalanceChoice[] }

/** What a turn streams: the agent's own updates, and the node's progress, guard and refusal events. */
export type ChatUpdate = SessionUpdate | NodeUpdate | ChatRefusedUpdate;

/** How one phase of a turn ended: its `done` or `error`, the limit it reached, and whether goose ignored the cancel. */
interface PhaseEnd { end: SessionUpdate | null; limit: GuardReason | null; stuck: boolean }

/** What goes before a new paragraph so that it is one: nothing at the start, or after a blank line. */
function paragraphBreak(answer: string): string {
    if (!answer || answer.endsWith('\n\n')) return '';
    return answer.endsWith('\n') ? '\n' : '\n\n';
}

/**
 * The answer as the record keeps it: without the "[Calling: <tool>]" lines a model writes as text when
 * it means a tool call. The work log shows the calls that really ran; a line like this is either a
 * duplicate of one or a call that never happened (v27 P2, 2026-10-31). public/views/chat.js strips the
 * same patterns while the turn streams.
 *
 * Also the pieces of a tool call a model wrote in its own syntax and goose could not parse, which
 * reached the person as text on grokkoe3110b (v31 K36, deepseek-v4-pro): DeepSeek's `<｜DSML｜…>` tags,
 * and a parameter fragment such as `="id" string="true">genre-receipt` or `name="filename" string="`,
 * removed with the rest of its line, which is the call's argument and never words for the person.
 */
export function withoutToolMarkers(text: string): string {
    return withoutToolParameters(text
        .replace(/^[ \t]*\[Calling: [^\]\n]*\][ \t]*(\r?\n)?/gm, '')
        .replace(/<\/?｜?DSML｜[^>\n]*>?/g, ''))
        .replace(/\n{3,}/g, '\n\n');
}

/** How long a person's own agent process stays up with no turn in flight. */
export const CHAT_AGENT_IDLE_MS = 15 * 60_000;
/** The most agent processes this node runs at once on the node route. */
export const CHAT_AGENT_MAX_LIVE = 20;
/** A turn may run 15 minutes (goose-acp TURN_TIMEOUT_MS); a process whose token expires sooner than
 *  this is replaced before the next turn, so the key does not expire in the middle of one. */
const TOKEN_RENEW_BEFORE_MS = 20 * 60_000;
/** The pool key of the one shared process. An owner name never contains `*`. */
const SHARED_KEY = '*';

/** The running agent processes: one per person on the node route, one on the shared key. */
const pool = new AgentPool<GooseAcpClient>({
    idleMs: CHAT_AGENT_IDLE_MS, maxLive: CHAT_AGENT_MAX_LIVE, renewBeforeMs: TOKEN_RENEW_BEFORE_MS,
});

/** Whether this node has a chat agent configured at all. */
export function chatEnabled(config: AimeatConfig): boolean {
    return !!(config.gooseBin || '').trim();
}

/** The chat agent program itself did not start: the one failure that is every person's. */
class ChatAgentStartError extends Error {}

/** Start one agent process. Only a failure here says that the program does not start on this node. */
async function startProcess(config: AimeatConfig, personal?: { token: string }): Promise<GooseAcpClient> {
    try {
        return await GooseAcpClient.start(config, personal);
    } catch (err) {
        throw new ChatAgentStartError((err as Error).message, { cause: err });
    }
}

/**
 * What a person reads when their turn got no agent process. A program that does not start marks the
 * chat out of use for everyone, which is true for everyone. A full pool and a fault of one account say
 * nothing about the program: until 2026-12-23 they marked it too, so one account could keep every
 * other one out of the chat (security review portion 42, F-d8f3ff89d5).
 */
function startRefusal(config: AimeatConfig, err: unknown, locale: Locale): ChatRefusedUpdate {
    const words = createT(locale);
    if (err instanceof ChatAgentStartError) {
        noteChatAgentDown(config, err.message);
        return { kind: 'error', code: 'CHAT_AGENT_DOWN', message: words('chatTurn.agentDown') };
    }
    if (err instanceof AgentPoolFullError) return { kind: 'error', code: 'CHAT_BUSY', message: words('chatTurn.busy') };
    if (err instanceof NameNotReadyError) return { kind: 'error', code: err.code, message: err.message };
    return { kind: 'error', code: 'CHAT_NOT_STARTED', message: words('chatTurn.notStarted') };
}

/**
 * The process that runs this person's turn, held for the length of the turn.
 *
 * A process that died is dropped and the next turn starts a fresh one (until 2026-09-08 a dead one
 * was kept, and chat answered "goose agent is not running" until the node restarted); the generation
 * stamp then retires every session the old one issued. Concurrent first turns share one start.
 */
async function agentFor(deps: ChatDeps, ownerName: string): Promise<AgentLease<GooseAcpClient>> {
    const { storage, config } = deps;
    if (chatUsesSharedKey(config)) {
        // The operator changed the route while per-person processes ran: they go once idle.
        pool.retireAllExcept((key) => key === SHARED_KEY);
        return pool.acquire(SHARED_KEY, async () => {
            const client = await startProcess(config);
            sharedClient = client;
            return {
                client,
                onClose: () => { if (sharedClient === client) sharedClient = null; endClientTokens(storage, client); },
            };
        }, { evictIdle: false });
    }
    pool.retireAllExcept((key) => key !== SHARED_KEY);
    return pool.acquire(ownerName, () => startPersonalAgent(storage, config, ownerName), { evictIdle: true });
}

/**
 * Start one person's own agent process on the node route.
 *
 * Its /v1/llm key is a chat agent token of its own, minted for this process and revoked when the
 * process closes, so the credential lives exactly as long as the process that holds it.
 */
async function startPersonalAgent(
    storage: Storage, config: AimeatConfig, ownerName: string,
): Promise<PoolStart<GooseAcpClient>> {
    const identity = await ensureChatAgent(storage, config, ownerName);
    await revokeEarlierRunTokens({ storage, config }, identity.gaii);
    const { token, sessionId, expiresAt } = await mintChatAgentToken(storage, config, identity, 'rest');
    const revoke = () => {
        // The list of models goes only after the token it holds: a token that is still good keeps its list.
        storage.revokeSession(sessionId).then(() => endHold(storage, config.nodeId, sessionId)).catch((e: Error) => {
            logger.warn(`[chat] could not revoke the model-call token of ${identity.gaii}: ${e.message}`);
        });
    };
    try {
        const client = await startProcess(config, { token });
        llmSessions.set(client, sessionId);
        // The process takes its model-call token and its sessions' MCP tokens with it.
        return { client, expiresAt: Date.parse(expiresAt), onClose: () => { revoke(); endClientTokens(storage, client); } };
    } catch (err) {
        revoke();
        throw err;
    }
}

/** The session id of each person's process's /v1/llm token, which the models of its calls are kept on (./model-holds.ts). */
// process-local: the goose process is a child of this process; the list of models itself is a record every process reads.
const llmSessions = new WeakMap<GooseAcpClient, string>();

/**
 * The process to run the turn in, when an earlier file held this one to models that cannot answer now
 * although others could (the local model is off, or the owner chose another): a new process, which has not
 * seen the file. Otherwise the same process.
 */
async function freshWhenHeldOut(
    deps: ChatDeps, ownerName: string, gaii: string, locale: Locale, lease: AgentLease<GooseAcpClient>,
): Promise<AgentLease<GooseAcpClient>> {
    const llmSession = llmSessions.get(lease.client);
    try {
        const held = llmSession ? await heldModels(deps.storage, deps.config.nodeId, llmSession) : null;
        if (!held || !await callRefusal(deps, gaii, locale, held)) return lease;
    } catch (err) {
        lease.release();
        throw err;
    }
    logger.info(`[chat] ${gaii}: none of the models an attached file left to this process can answer; starting a new process`);
    pool.retire(ownerName);
    lease.release();
    return agentFor(deps, ownerName);
}

/** Stop every agent process. Called from the node's shutdown hook. */
export function shutdownChat(): void {
    pool.closeAll();
}

/**
 * Who each goose session was opened for, per agent process: session id -> `<person GHII>\n<thread id>`.
 *
 * The thread record that names a conversation's session lives in the person's own memory, and the
 * person can rewrite it through the generic memory write. On the shared key one process holds every
 * person's sessions, each opened with its opener's own MCP token, so a session id copied into
 * another person's thread record would send that person's turn into the opener's session (secaudit
 * 2026-10, r55). The node therefore keeps the binding itself and resumes a session only for the
 * person and thread it opened it for; any other id, foreign or unknown (for instance one issued
 * before the node restarted), opens a fresh session, which is what a stale id already did.
 * Keyed by the client object, so a process's bindings go when the process goes.
 */
const sessionOpeners = new WeakMap<GooseAcpClient, Map<string, string>>();
function openerOf(gaii: string, threadId: string): string {
    return `${gaii}\n${threadId}`;
}

/** The newest shared-key process from its start to its close; null when none has run since. */
// process-local: the shared goose process is a child of this process; a second process has its own, which a delete or an erasure here does not end.
let sharedClient: GooseAcpClient | null = null;

/** Whether the running shared process opened a goose session for an opener that `match` takes. */
function sharedProcessOpened(match: (opener: string) => boolean): boolean {
    const client = sharedClient;
    if (!client || client.isClosed) return false;
    for (const opener of sessionOpeners.get(client)?.values() ?? []) if (match(opener)) return true;
    return false;
}

/**
 * End the shared-key process when it ran a conversation of this person: at once when no turn is in
 * flight, after the last one otherwise (AgentPool.retire), and the next turn starts a new process.
 * goose keeps the text of every session it ran in the process's own folder, which is deleted when the
 * process has ended (goose/process-store.ts), so this is when an erased account's conversation text
 * leaves the server. The cost: every person's open goose session on that process starts again, as
 * after a change of the chat route; their conversations are in the node's own store. A person's own
 * process on the node route is not touched: it ends after its idle time. The account erasure calls it
 * in its step chat_tool_copy (services/owner/erasure.ts). Answers whether the process was ended
 * (security review U5 decision 6, F-33a6bbc058).
 */
export function retireSharedChatProcess(ownerGhii: string): boolean {
    if (!sharedProcessOpened((opener) => opener.startsWith(`${ownerGhii}\n`))) return false;
    pool.retire(SHARED_KEY);
    return true;
}

/**
 * The MCP token each conversation's current goose session carries, by opener (`<gaii>\n<thread>`):
 * its session row and the process that holds it. The token is a bearer credential for the person's
 * whole tool surface, so it ends with its session: when the conversation is reset or deleted, when a
 * new session replaces it, and when the process closes (secaudit2026oct26).
 */
const sessionTokens = new Map<string, { row: string; client: GooseAcpClient }>();

function revokeRow(storage: Storage, row: string): Promise<void> {
    return storage.revokeSession(row).then(() => undefined, (e: Error) => {
        logger.warn(`[chat] could not revoke a chat session's MCP token: ${e.message}`);
    });
}

/** End the MCP token of this conversation's session, if one is held. */
function endSessionToken(storage: Storage, opener: string): Promise<void> {
    const held = sessionTokens.get(opener);
    if (!held) return Promise.resolve();
    sessionTokens.delete(opener);
    return revokeRow(storage, held.row);
}

/** End the MCP tokens of every session a closing process held. */
function endClientTokens(storage: Storage, client: GooseAcpClient): void {
    for (const [opener, held] of [...sessionTokens]) {
        if (held.client !== client) continue;
        sessionTokens.delete(opener);
        void revokeRow(storage, held.row);
    }
}

/**
 * The chat agents whose tokens from an earlier run of the node this run has revoked, once each. `before`
 * is the time this run first asked, which is before its own first token of the agent; `done` is set once
 * the tokens are revoked, and stays away while another process of the node is alive.
 */
// process-local: what this process asked about its own start; the tokens are rows every process reads.
const earlierRunsEnded = new Map<string, { before: string; done?: Promise<void> }>();

/**
 * Revoke a chat agent's tokens minted by an earlier run of this node, before this run mints its first.
 * The processes that held them were this node's children and ended with it, so nothing uses them; only
 * this run's own tokens are minted after it.
 *
 * While another process of this node is alive (a deploy without a gap, or several processes), its tokens
 * answer turns that run now, and no row says which process holds it. So nothing is revoked then, and the
 * next session or process that starts here asks again: the tokens up to `before` end once it has gone.
 */
async function revokeEarlierRunTokens({ storage, config }: ChatDeps, agentGaii: string): Promise<void> {
    let asked = earlierRunsEnded.get(agentGaii);
    if (!asked) earlierRunsEnded.set(agentGaii, asked = { before: new Date(Date.now() - 1).toISOString() });
    if (!asked.done) {
        if (await otherProcessAlive(storage, config)) return;
        asked.done ??= storage.revokeSessionsByGaii(agentGaii, asked.before).then((n) => {
            if (n > 0) logger.info(`[chat] revoked ${n} token(s) of ${agentGaii} from an earlier run of the node`);
        }, (e: Error) => { logger.warn(`[chat] could not revoke earlier tokens of ${agentGaii}: ${e.message}`); });
    }
    await asked.done;
}

/** A goose session id is only meaningful for the process that issued it. */
function stamp(generation: number, sessionId: string): string {
    return `${generation}:${sessionId}`;
}
function unstamp(stamped: string | undefined, generation: number): string | null {
    if (!stamped) return null;
    const [gen, ...rest] = stamped.split(':');
    return Number(gen) === generation ? rest.join(':') : null;
}

/**
 * The refusal /v1/llm would give this person's chat, in the words they read: the gate's own `fix`
 * sentence in their language and the AI settings address, or null when a call would run. The same
 * question chatAiStatus() asks (services/chat/chat-status.ts), asked before the agent starts, because an agent that meets the refusal
 * relays the gate's English message, which is written for a developer. Only a refusal that names
 * something to fix in settings ends the turn here; anything else is left for the turn to meet.
 */
export async function chatRefusal(deps: ChatDeps, gaii: string, locale: Locale): Promise<ChatRefusedUpdate | null> {
    if (chatUsesSharedKey(deps.config)) return null;
    const err = await callRefusal(deps, gaii, locale);
    if (err) {
        const details = (err.details ?? {}) as { fix?: unknown; settingsUrl?: unknown; choices?: unknown };
        if (typeof details.fix !== 'string' || !details.fix) return null;
        return {
            kind: 'error', code: err.code, message: details.fix,
            ...(typeof details.settingsUrl === 'string' ? { settingsUrl: details.settingsUrl } : {}),
            ...(Array.isArray(details.choices) ? { choices: details.choices as BalanceChoice[] } : {}),
        };
    }
    return null;
}

/** The gate's refusal of this person's chat call, held to `held` when an attached file left only those models; null when it would run. */
async function callRefusal(deps: ChatDeps, gaii: string, locale: Locale, held?: string[]): Promise<AiCompletionError | null> {
    try {
        await prepareAiCall(deps.storage, deps.config, gaii, {
            appId: 'llm-proxy', agent: CHAT_AGENT_NAME, caller: 'chat', lang: { chosen: locale }, ...(held ? { models: heldTo(held) } : {}),
        });
        return null;
    } catch (err) {
        if (err instanceof AiCompletionError) return err;
        throw err;
    }
}

/** The conversation was deleted while its turn was starting. */
class ConversationGoneError extends Error {}

/** How a turn that was stopped before the agent was asked ends: as goose ends a cancelled one. */
const CANCELLED: SessionUpdate = { kind: 'done', stopReason: 'cancelled' };

/**
 * Get, or create, the goose session this conversation runs on.
 *
 * The MCP token is minted per session and never stored: it is a bearer credential for the whole of
 * the person's tool surface, and it should live exactly as long as the session that carries it.
 */
async function sessionFor(
    deps: ChatDeps, lease: AgentLease<GooseAcpClient>, ownerName: string, gaii: string, threadId: string,
): Promise<string> {
    const { storage, config } = deps;
    const thread = await readThread(storage, gaii, threadId);
    if (!thread) throw new ConversationGoneError();
    const existing = unstamp(thread.gooseSessionId, lease.generation);
    let openers = sessionOpeners.get(lease.client);
    if (existing && openers?.get(existing) === openerOf(gaii, threadId)) return existing;
    if (existing) logger.warn(`[chat] thread ${threadId} of ${gaii} named a session this node did not open for it; opening a new one`);

    const identity = await ensureChatAgent(storage, config, ownerName);
    await revokeEarlierRunTokens(deps, identity.gaii);
    const { token, sessionId: row } = await mintChatAgentToken(storage, config, identity, 'mcp');

    let sessionId: string;
    try {
        sessionId = await lease.client.newSession({
            mcpServers: [aimeatMcpServer(config.baseUrl, token)],
            // A turn without the person's own tools is not this chat: it is refused here, and the
            // person reads why, rather than watching a model pretend to call them.
            required: ['aimeat'],
        });
    } catch (err) {
        await revokeRow(storage, row);
        throw err;
    }
    if (!openers) { openers = new Map(); sessionOpeners.set(lease.client, openers); }
    const opener = openerOf(gaii, threadId);
    openers.set(sessionId, opener);
    // This session replaces the conversation's earlier one, whose token nothing uses any more. The new
    // token is registered before anything is awaited, so a delete that lands now finds it and ends it.
    const earlier = endSessionToken(storage, opener);
    sessionTokens.set(opener, { row, client: lease.client });
    await earlier;
    // The conversation was deleted while the session opened: the delete read no token, so the token
    // ends here and the turn stops (security review portion 42, F-9a53dc25c2).
    if (!await setGooseSession(storage, gaii, threadId, stamp(lease.generation, sessionId))) {
        openers.delete(sessionId);
        await endSessionToken(storage, opener);
        throw new ConversationGoneError();
    }
    logger.info(`[chat] ${identity.gaii} -> goose session ${sessionId} for thread ${threadId}`);
    return sessionId;
}

/**
 * Run one turn.
 *
 * The person's own words are written down BEFORE the agent is asked anything: a turn that fails
 * halfway should leave the conversation showing what was said, not an empty gap. The agent's side is
 * written when the turn ends, with the tools it used and the model that answered — the model per
 * turn, because a node that falls back to a free model when an allowance runs out has to be able to
 * say which turn that was.
 */
export async function* runChatTurn(
    deps: ChatDeps, ownerName: string, threadId: string, text: string, signal?: AbortSignal,
    attachmentKeys: string[] = [], opts: { locale?: Locale; timezone?: string } = {},
): AsyncGenerator<ChatUpdate> {
    const { storage, config } = deps;
    const locale = opts.locale ?? DEFAULT_LOCALE;
    if (!chatEnabled(config)) {
        yield { kind: 'error', message: 'This node has no chat agent configured.' };
        return;
    }

    const gaii = await resolveGhii(storage, ownerName, config);
    const now = new Date().toISOString();

    // The person's local date and time for the turn note: the model's own clock is UTC (crew68).
    const clock = clockLine(await displayPrefsFor(storage, gaii), opts.timezone, locale, now);
    // The same zone for what the node writes for this person's chat, such as the home feed's local times.
    await rememberPersonZone(storage, ownerName, opts.timezone, locale);

    const saved = await appendTurn(storage, gaii, threadId, {
        role: 'user', text, at: now,
        ...(attachmentKeys.length ? { attachments: attachmentKeys.slice(0, MAX_ATTACHMENTS_PER_TURN) } : {}),
    }, { maxKb: config.memoryMaxValueSizeKb });
    if (!saved) { yield CANCELLED; return; }

    // The process is held for the whole turn: the pool neither closes it as idle nor counts it free
    // until release() runs in the finally block below.
    const refused = await chatRefusal(deps, gaii, locale);
    if (refused) {
        logger.info(`[chat] ${gaii}'s turn refused before the agent started: ${refused.code}`);
        yield refused;
        return;
    }

    // A chat agent that does not start is out of use (chat/internal/agent-health.ts): the person reads that in
    // their language, and the page shows the chat as out of use at its next look. The process's own
    // message is for the log and the status's `technical`, never the conversation.
    const agentDown = (): ChatRefusedUpdate => ({ kind: 'error', code: 'CHAT_AGENT_DOWN', message: createT(locale)('chatTurn.agentDown') });
    const health = await chatAgentHealth(config);
    if (!health.ok) {
        logger.warn(`[chat] ${gaii}'s turn refused: the chat agent does not start: ${health.error}`);
        yield agentDown();
        return;
    }

    // What the person attached, read from THEIR OWN namespace by key. The browser uploaded through
    // the ordinary presigned path, so these are their files under their quota, and the key is all
    // that travelled through the request — bytes never go through a JSON body.
    //
    // TWO KINDS, because a model takes them differently. A picture goes as an ACP image block. A
    // text file goes as TEXT, quoted into the prompt under its own name: every model reads text,
    // which makes a CSV, a log or a piece of code work today rather than after somebody adds a
    // format negotiation nobody asked for. Anything else is left out of the prompt and said out
    // loud — a file the model never saw is worse than one it was told about.
    // The attached files go to the chat's model: the classification reader's useForAi decides (TARGET-082).
    // Read only now, when nothing refuses the turn, so a turn that runs no model loads no file
    // (security review portion 42, F-959638f7da).
    // Read for the process that will be given them, because the models their rules let in are kept on that
    // process's own token (./model-holds.ts). The shared key has no such token: there a file whose rule
    // depends on the model is refused, and the agent says so.
    let lease: AgentLease<GooseAcpClient>;
    try {
        lease = await agentFor(deps, ownerName);
        noteChatAgentUp(config);
        lease = await freshWhenHeldOut(deps, ownerName, gaii, locale, lease);
    } catch (err) {
        logger.warn(`[chat] could not start an agent for ${ownerName}: ${(err as Error).message}`);
        yield startRefusal(config, err, locale);
        return;
    }
    let attached: ReadAttachments;
    try {
        const llmSession = llmSessions.get(lease.client);
        attached = await readAttachments({ storage, config }, systemReader({ storage, config }, gaii), gaii, attachmentKeys, {
            pdfLimits: pdfReadLimits(config), account: gaii, ...(llmSession ? { hold: readForChat(deps, gaii, llmSession) } : {}),
        });
    } catch (err) {
        lease.release();
        throw err;
    }
    const { images, quoted, notes, skipped } = attached;

    const prompt = [
        text,
        ...quoted,
        // Said IN the prompt rather than only in a log: the agent is the one who has to tell the
        // person their file was not read, and it can only do that if it knows.
        ...notes,
        ...(skipped.length ? [`These files were attached but could not be read as text or as a picture, so you have not seen them: ${skipped.join(', ')}. Say so plainly if they matter.`] : []),
        ...(quoted.length || images.length ? [FILES_NOTE] : []),
    ].join('\n\n');
    if (signal?.aborted) { lease.release(); yield CANCELLED; return; }

    let sessionId: string;
    try {
        sessionId = await sessionFor(deps, lease, ownerName, gaii, threadId);
    } catch (err) {
        lease.release();
        if (err instanceof ConversationGoneError) {
            logger.info(`[chat] ${gaii}'s turn ended: conversation ${threadId} was deleted`);
            yield CANCELLED;
            return;
        }
        const message = (err as Error).message;
        logger.warn(`[chat] could not open a session for ${ownerName}: ${message}`);
        yield err instanceof McpServerNotLoadedError
            ? { kind: 'error', code: 'CHAT_TOOLS_NOT_CONNECTED', message: createT(locale)('chatTurn.toolsNotConnected') }
            : { kind: 'error', message };
        return;
    }

    // Stopped while the process or the session was starting: a cancel sent now would reach a goose with
    // no prompt to cancel, and the prompt after it would run to its end.
    if (signal?.aborted) {
        lease.release();
        yield CANCELLED;
        return;
    }

    const acp = lease.client;

    // STOPPING HAS TO REACH THE AGENT. Closing the stream only stops the node LISTENING: goose is a
    // separate process that was told to answer, and it keeps answering — spending the node's key on
    // an answer nobody will ever read. `cancel()` existed from the first version and nothing called
    // it, so the Stop button was a button that stopped the page. This is also what a person leaving
    // the page means, because the route aborts on disconnect for the same reason.
    const onAbort = () => {
        acp.cancel(sessionId).catch((e: Error) => logger.warn(`[chat] cancel failed: ${e.message}`));
    };
    signal?.addEventListener('abort', onAbort, { once: true });

    // Keyed by the call's OWN id, not its title. A tool call arrives twice — once as it starts and
    // once as it finishes — and only the first carries a title, so matching on the title leaves
    // every call in the log reading "starting" forever, whatever actually happened to it.
    const tools = new Map<string, { title: string; status: string }>();
    const cards = new Map<string, { kind: string; title: string; url?: string; image?: string; ref?: string }>();
    let answer = '';
    /** The address of the app this turn published, from the publish call's own answer. */
    let publishedApp: string | undefined;

    // WHAT THE PERSON SEES BEFORE THE AGENT SPEAKS (services/chat/internal/turn-guard.ts). A reasoning model
    // spends 15 to 35 s per round and writes its words at the end, so without these lines a turn of
    // several rounds is minutes of nothing. They are progress events, not words: the record keeps
    // only what the agent wrote.
    const startedAt = Date.now();
    let lastVisibleAt = startedAt;
    let lastStep: ProgressStep | null = null;
    let spoke = false;
    // Set by a tool call, cleared by words: the words after a round of tool calls are a new
    // paragraph, not the end of the sentence before the calls.
    let callsSinceWords = false;
    const progress = (step: ProgressStep): NodeUpdate => {
        lastStep = step;
        lastVisibleAt = Date.now();
        spoke = true;
        return { kind: 'progress', step, text: progressText(locale, step) };
    };

    /**
     * One phase of the turn: one prompt, read to its end, cancelled when the watch says its limit is
     * reached. The phase's own `done` or `error` is returned rather than yielded, because the caller
     * decides whether it is the end of the turn or the start of the answer phase.
     */
    async function* phase(text: string, imgs: PromptImage[], watch: TurnWatch): AsyncGenerator<ChatUpdate, PhaseEnd> {
        let limit: GuardReason | null = null;
        let cancelledAt = 0;
        for await (const update of withTicks(acp.prompt(sessionId, text, imgs), 1_000)) {
            const now = Date.now();
            // Stopped by the person: onAbort sent the cancel, and the same wait applies to it.
            if (signal?.aborted && !cancelledAt) cancelledAt = now;
            if (update.kind === 'tick') {
                // A goose that does not end the turn after a cancel is left behind, and the turn ends.
                if (cancelledAt && now - cancelledAt > 15_000) return { end: null, limit, stuck: true };
                if (!spoke && now - startedAt >= TURN_LIMITS.firstLineMs) yield progress('start');
                else if (now - lastVisibleAt >= TURN_LIMITS.quietMs && lastStep !== 'thinking' && !watch.inFlight) yield progress('thinking');
            } else {
                watch.observe(update, now);
                if (update.kind === 'done' || update.kind === 'error') return { end: update, limit, stuck: false };
                if (update.kind === 'text') {
                    const out = callsSinceWords ? { ...update, text: `${paragraphBreak(answer)}${update.text.replace(/^\n+/, '')}` } : update;
                    answer += out.text;
                    callsSinceWords = false;
                    spoke = true;
                    lastVisibleAt = now;
                    lastStep = null;
                    yield out;
                } else {
                    if (update.kind === 'tool_call') {
                        callsSinceWords = true;
                        const key = update.id || update.title;
                        const seen = tools.get(key);
                        if (seen) {
                            seen.status = update.status;
                            if (update.title) seen.title = update.title;
                        } else {
                            tools.set(key, { title: update.title, status: update.status });
                            const step = stepForTool(update.title);
                            if (step && step !== lastStep) yield progress(step);
                        }
                        // Keyed by what it points at, so the same thing published twice in one turn
                        // is one card rather than two identical ones.
                        if (update.card) cards.set(update.card.url ?? update.card.ref ?? update.card.title, update.card);
                        publishedApp = publishedAppUrl(tools.get(key)?.title ?? '', update.card) ?? publishedApp;
                    }
                    yield update;
                }
            }
            if (!limit && !signal?.aborted) {
                limit = watch.reached(now);
                if (limit) {
                    cancelledAt = now;
                    logger.info(`[chat] ${gaii}: turn limit reached (${limit}) after ${watch.toolCalls} tool call(s), ${Math.round((now - startedAt) / 1000)}s`);
                    void acp.cancel(sessionId);
                }
            }
        }
        return { end: null, limit, stuck: false };
    }

    try {
        let main = yield* phase(`${prompt}\n\n${turnNote(clock)}`, images, new TurnWatch({
            toolCalls: TURN_LIMITS.softToolCalls, rounds: TURN_LIMITS.softRounds, ms: TURN_LIMITS.softMs,
        }, startedAt));
        // A model that ends the turn with no words and no work is asked once more, in the same session,
        // before the person is told nothing came (crew60: the test lane's gpt-oss-120b did this on a
        // build request). A turn that failed, hit its limit or was stopped is not asked again.
        if (main.end?.kind !== 'error' && !main.limit && !signal?.aborted
            && !withoutToolMarkers(answer).trim() && !tools.size && !cards.size) {
            logger.warn(`[chat] ${gaii}: the turn ended with no words and no tool call; asking once more`);
            main = yield* phase(`${prompt}\n\n${turnNote(clock)}`, [], new TurnWatch({
                toolCalls: TURN_LIMITS.softToolCalls, rounds: TURN_LIMITS.softRounds, ms: TURN_LIMITS.softMs,
            }, Date.now()));
        }
        let end: ChatUpdate | null = main.end;

        // THE CEILING. The main phase ran out, so the agent is asked once more, in the same session,
        // to answer from what it found; past the answer phase's own limit the node ends the turn in
        // words of its own. A person who pressed Stop is not asked anything further.
        const finishedAnyway = main.end?.kind === 'done' && main.end.stopReason !== 'cancelled';
        // An app this turn published needs no answer phase: what is left is to give its address, and
        // the node has it from the publish (crew34 check, 2026-10-31: the model published, then read
        // the person's data until the time ran out, and the turn ended without the address).
        if (main.limit && !signal?.aborted && !finishedAnyway && publishedApp) {
            end = { kind: 'done', stopReason: 'end_turn' };
        } else if (main.limit && !signal?.aborted && !finishedAnyway) {
            yield { kind: 'guard', phase: 'wrap_up', reason: main.limit, text: progressText(locale, 'wrappingUp') };
            yield progress('wrappingUp');
            callsSinceWords = true;
            const wrap = main.stuck ? null : yield* phase(wrapUpPrompt(main.limit), [], new TurnWatch({
                toolCalls: TURN_LIMITS.wrapUpToolCalls, rounds: 2, ms: TURN_LIMITS.wrapUpMs,
            }, Date.now()));
            end = wrap?.end ?? null;
            if (publishedApp && (!wrap || wrap.limit)) {
                end = { kind: 'done', stopReason: 'end_turn' };
            } else if (!wrap || wrap.limit || end?.kind === 'error') {
                const stopped = stoppedText(locale);
                const words = `${paragraphBreak(answer)}${stopped}`;
                answer += words;
                yield { kind: 'text', text: words };
                yield { kind: 'guard', phase: 'stopped', reason: wrap?.limit ?? main.limit, text: stopped };
                end = { kind: 'done', stopReason: 'max_turn_requests' };
            }
        }
        // An agent that met a refusal in the middle of the turn relays the gate's English message. When
        // the gate now refuses this person's chat (the allowance ran out during this very turn), the
        // person reads the same notice a new turn would give them instead.
        if (end?.kind === 'error') {
            const refused = await chatRefusal(deps, gaii, locale).catch((e: Error) => {
                logger.warn(`[chat] the refusal after a failed turn could not be read: ${e.message}`);
                return null;
            });
            if (refused) end = refused;
            // The agent's process ended mid-turn. The next turn starts a fresh one (the pool), so the
            // chat is not out of use: the person is told in their words, and the process's own line
            // ("goose exited (…)") stays in the log.
            else if (acp.isClosed) {
                logger.warn(`[chat] ${gaii}: the chat agent stopped mid-turn: ${end.message}`);
                end = { kind: 'error', code: 'CHAT_AGENT_STOPPED', message: createT(locale)('chatTurn.agentStopped') };
            }
        }
        // A published app's address is in the words whatever else happened, written once.
        if (publishedApp && end?.kind !== 'error' && !signal?.aborted && !answer.includes(publishedApp)) {
            const words = `${paragraphBreak(answer)}${appReadyText(locale, publishedApp)}`;
            answer += words;
            yield { kind: 'text', text: words };
        }
        // Still no words and no tool call after the second ask: the model returned nothing. The person
        // reads that, and it is saved, instead of a blank under their question (crew60, 2026-11-02: a
        // build request turn ended in six seconds with an empty text). An error says its own words,
        // and a turn the person stopped needs none.
        if (end?.kind !== 'error' && !signal?.aborted && !withoutToolMarkers(answer).trim() && !tools.size && !cards.size) {
            const words = noAnswerText(locale);
            answer += words;
            logger.warn(`[chat] ${gaii}: the turn ended with no words and no tool call, twice`);
            yield { kind: 'text', text: words };
        }
        if (end) yield end;
    } finally {
        signal?.removeEventListener('abort', onAbort);
        lease.release();
        // Written even when the turn ended badly: half an answer and the tools that ran is a truer
        // record than nothing, and it is what the person saw on screen.
        const turn: ChatTurn = {
            role: 'agent',
            text: withoutToolMarkers(answer),
            at: new Date().toISOString(),
            ...(tools.size ? { tools: [...tools.values()] } : {}),
            ...(cards.size ? { cards: [...cards.values()] } : {}),
            // Only what the node itself chose. ACP's `done` update carries a stop reason and a token
            // count and no model name, so a node that leaves the model to goose's own configuration
            // genuinely does not know which one answered — and says nothing rather than guessing.
            // On the node route /v1/llm chooses the model per call and GOOSE_MODEL is not what
            // answered, so only the shared key's model is written down.
            ...(config.gooseModel && chatUsesSharedKey(config) ? { model: config.gooseModel } : {}),
        };
        await appendTurn(storage, gaii, threadId, turn, { maxKb: config.memoryMaxValueSizeKb }).catch((e: Error) => {
            logger.warn(`[chat] could not save the agent turn: ${e.message}`);
            return null;
        });
    }
}

/**
 * Forget the goose session a conversation was on, so the next turn starts a fresh one.
 *
 * This is what a scope change needs: the session's MCP token carries the scopes it was minted with,
 * so widening or narrowing them in the Agents tab has to reach the chat somehow. Dropping the
 * session is that somehow, and it costs one handshake rather than a reconnect the person has to
 * perform — which was the original complaint this whole feature answers.
 */
export async function resetChatSession(
    deps: ChatDeps, gaii: string, threadId: string,
): Promise<void> {
    await setGooseSession(deps.storage, gaii, threadId, undefined);
    await endSessionToken(deps.storage, openerOf(gaii, threadId));
}

/**
 * The conversation is going away: its session's MCP token ends now rather than at its expiry. The
 * conversation record itself is deleted by the caller (chat-threads.ts deleteThread).
 *
 * When the shared-key process ran it, that process ends after its turns in flight, so goose's copy of
 * the text goes with its folder (retireSharedChatProcess). A conversation the process never ran
 * leaves it running.
 */
export async function endChatSession(deps: ChatDeps, gaii: string, threadId: string): Promise<void> {
    const opener = openerOf(gaii, threadId);
    await endSessionToken(deps.storage, opener);
    if (sharedProcessOpened((o) => o === opener)) pool.retire(SHARED_KEY);
}
