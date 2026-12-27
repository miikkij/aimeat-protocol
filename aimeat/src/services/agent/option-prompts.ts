/**
 * @file src/services/agent/option-prompts.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The questions an agent puts to its owner with options to choose from (metadata.prompt on
 *   an outbound message, aimeat_message_send), as a list of the open ones and an answer to one.
 *
 *   WHY. AIMEAT.agents.pendingPrompts() and answerPrompt() read and wrote the agent's whole message
 *   log, which only the agent and its owner in person may do, so every app on its own address was
 *   refused and the "ask the user" step of a commissioned task had no place in the app that
 *   commissioned it. An answer also started a thread of its own instead of joining the question's.
 *
 *   WHO. The owner in person reads and answers every question; the agent reads its own. An app acts
 *   on the two words it already holds for the person's tasks, and only on a question that belongs to
 *   a task (`linkedTaskId`): task:read lists it, task:write answers it. The rest of the conversation
 *   stays closed to the app. An answer an app sent carries the app's name (promptAnswer.viaApp), so
 *   the person and the agent see where it came from. An owner who made the agent's tasks wait for them
 *   also when an app starts them (AgentRecord.taskStartAppWaits) answers its questions in person too.
 *
 *   ONE ANSWER. The answer's message id is derived from the question's, so of two answers sent at the
 *   same moment the store keeps one and the other is refused PROMPT_ANSWERED. The owner's Messages page
 *   answers with an ordinary message (metadata.prompt_answer); sendMessageAnsweringOnce() gives that one
 *   the same id, so the page and an app cannot both answer.
 * @structure openPrompts(messages) → { open, answered } · pendingPrompts(deps, who, agentGaii, q) ·
 *   answerPrompt(deps, who, agentGaii, input) · sendMessageAnsweringOnce(deps, input)
 * @usage
 *   const read = await pendingPrompts({ storage, config }, { auth: req.auth, caller }, agentGaii, {});
 *   if (!read.ok) refuse(read.code);
 * @version-history
 *   v1.0.0 — 2026-12-24 — Initial (wish-aimeat-agents-pendingprompts-ja-answerprompt-kutsuvat-reitte).
 */
import { createHash } from 'node:crypto';
import type { Storage, AgentMessageRecord } from '../../storage/interface.js';
import type { CallerContext } from '../caller-context.js';
import { agentOfCallerAccount, isOwnerInPerson, mayActOnAgent } from '../../utils/gaii.js';
import { grantedApp } from '../app-record/grant-name.js';
import { AgentMessageCreateSchema } from '../../models/agent-message-schemas.js';
import { appStartWaits } from './task-rules.js';
import { sendAgentMessage, type AgentMessageSendDeps, type AgentMessageSendInput, type AgentMessageSendResult } from './message-send.js';

/** The question and answer messages one read goes through, newest first. */
const PROMPT_SCAN = 200;

/** One open question, in the shape AIMEAT.agents.pendingPrompts() has always answered, plus where it belongs. */
export interface PendingPrompt {
    message_id: string;
    prompt_id: string;
    question: string;
    options: string[];
    allow_other: boolean;
    task_id: string | null;
    thread_id: string;
    asked_at: string;
}

/** The session as the routes hold it: `auth` for the who-is-this checks, `caller` for the words it holds. */
export interface PromptCaller {
    auth: Parameters<typeof mayActOnAgent>[0];
    caller: Pick<CallerContext, 'kind' | 'has' | 'scopes' | 'ownerGhii'>;
    /** The app grant the session runs on, when it is an app's. */
    appGrantId?: string;
}

export type PromptRefusal =
    | { ok: false; status: 403; code: 'NOT_YOURS' }
    | { ok: false; status: 403; code: 'NEEDS_SCOPE'; scope: 'task:read' | 'task:write' }
    | { ok: false; status: 403; code: 'OWNER_ANSWERS'; message: string }
    | { ok: false; status: 404; code: 'NOT_FOUND'; message: string }
    | { ok: false; status: 409; code: 'PROMPT_ANSWERED'; message: string }
    | { ok: false; status: 400; code: 'INVALID_INPUT'; message: string };

/**
 * The questions with no answer yet, and the ones that have one, from one agent's prompt messages in any
 * order. An answer names its question by the prompt id the agent chose, which an agent may use again: it
 * closes the newest question with that id asked before it, in its own thread when that thread has one:
 * a second answer in a thread whose question is answered closes nothing.
 * A question asked again under the same id in the same thread takes the earlier one's place.
 */
export function openPrompts(messages: readonly AgentMessageRecord[]): { open: AgentMessageRecord[]; answered: AgentMessageRecord[] } {
    let open: AgentMessageRecord[] = [];
    const answered: AgentMessageRecord[] = [];
    const askedIn = new Set<string>();
    const ascending = [...messages].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt)
        // Written in the same millisecond: the question comes before its answer.
        || Number(!!a.metadata?.promptAnswer) - Number(!!b.metadata?.promptAnswer));
    for (const m of ascending) {
        const asked = m.direction === 'outbound' ? m.metadata?.prompt : undefined;
        if (asked) {
            open = open.filter(q => !(q.threadId === m.threadId && q.metadata!.prompt!.promptId === asked.promptId));
            open.push(m);
            askedIn.add(`${m.threadId} ${asked.promptId}`);
            continue;
        }
        const pid = m.direction === 'inbound' ? m.metadata?.promptAnswer?.promptId : undefined;
        if (!pid) continue;
        const same = open.filter(q => q.metadata!.prompt!.promptId === pid);
        const closed = askedIn.has(`${m.threadId} ${pid}`) ? same.filter(q => q.threadId === m.threadId).pop() : same.pop();
        if (!closed) continue;
        open = open.filter(q => q !== closed);
        answered.push(closed);
    }
    return { open, answered };
}

/** What this caller may reach: every question, the ones that belong to a task, or nothing. */
function reachOf(nodeId: string, who: PromptCaller, agentGaii: string, want: 'read' | 'answer'): { ok: true; tasksOnly: boolean } | PromptRefusal {
    if (mayActOnAgent(who.auth, agentGaii, nodeId)) {
        // The agent reads its own questions; the answer is its owner's.
        if (want === 'read' || isOwnerInPerson(who.auth)) return { ok: true, tasksOnly: false };
        return { ok: false, status: 403, code: 'NOT_YOURS' };
    }
    if (who.caller.kind !== 'app' || !agentOfCallerAccount(who.auth, agentGaii, nodeId)) return { ok: false, status: 403, code: 'NOT_YOURS' };
    const scope = want === 'read' ? 'task:read' : 'task:write';
    return who.caller.has(scope) ? { ok: true, tasksOnly: true } : { ok: false, status: 403, code: 'NEEDS_SCOPE', scope };
}

async function promptMessages(storage: Storage, agentGaii: string, tasksOnly: boolean) {
    const { messages } = await storage.listMessages(agentGaii, { withPrompt: true, perPage: PROMPT_SCAN });
    const split = openPrompts(messages);
    const visible = (m: AgentMessageRecord) => !tasksOnly || !!m.linkedTaskId;
    return { open: split.open.filter(visible), answered: split.answered.filter(visible) };
}

/** The agent's open questions, oldest first, as far as the caller may see them. */
export async function pendingPrompts(
    deps: Pick<AgentMessageSendDeps, 'storage' | 'config'>, who: PromptCaller, agentGaii: string, query: { taskId?: string },
): Promise<{ ok: true; prompts: PendingPrompt[] } | PromptRefusal> {
    const reach = reachOf(deps.config.nodeId, who, agentGaii, 'read');
    if (!reach.ok) return reach;
    const { open } = await promptMessages(deps.storage, agentGaii, reach.tasksOnly);
    return {
        ok: true,
        prompts: open.filter(m => !query.taskId || m.linkedTaskId === query.taskId).map(m => {
            const p = m.metadata!.prompt!;
            return {
                message_id: m.id, prompt_id: p.promptId, question: p.question, options: p.options ?? [],
                allow_other: p.allowOther !== false, task_id: m.linkedTaskId ?? null, thread_id: m.threadId, asked_at: m.createdAt,
            };
        }),
    };
}

/** The answer's own id, the same for every answer to one question. */
function answerIdOf(questionId: string): string {
    const h = createHash('sha256').update(`aimeat.prompt-answer:${questionId}`).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

type PromptAnswered = Extract<PromptRefusal, { code: 'PROMPT_ANSWERED' }>;
const TAKEN: PromptAnswered = { ok: false, status: 409, code: 'PROMPT_ANSWERED', message: 'This question already has an answer.' };

/** Store the answer under the id that belongs to its question; a second one is refused by the store. */
async function sendAnswer(deps: AgentMessageSendDeps, questionId: string, input: AgentMessageSendInput): Promise<AgentMessageSendResult | PromptAnswered> {
    const messageId = answerIdOf(questionId);
    try {
        return await sendAgentMessage(deps, { ...input, messageId });
    } catch (err) {
        // The other answer was stored between the read and this write: the id is taken.
        if (await deps.storage.getMessage(messageId)) return TAKEN;
        throw err;
    }
}

/**
 * Answer one open question: `which` is its message id, or the prompt id the agent gave it (the newest
 * open one). The answer joins the question's thread and task. Whether it is one of the options is read
 * from the question, not from the caller.
 */
export async function answerPrompt(
    deps: AgentMessageSendDeps, who: PromptCaller, agentGaii: string, input: { which: string; choice: string },
): Promise<AgentMessageSendResult | PromptRefusal> {
    const { storage, config } = deps;
    const reach = reachOf(config.nodeId, who, agentGaii, 'answer');
    if (!reach.ok) return reach;
    if (reach.tasksOnly && appStartWaits(await storage.getAgent(agentGaii))) {
        return {
            ok: false, status: 403, code: 'OWNER_ANSWERS',
            message: 'The owner decides on this agent\'s work in person, also when an app asks, so an app cannot answer its question. The owner answers it in the agent\'s messages, or changes this on the agent\'s card.',
        };
    }
    const { open, answered } = await promptMessages(storage, agentGaii, reach.tasksOnly);
    const named = (m: AgentMessageRecord) => m.id === input.which || m.metadata?.prompt?.promptId === input.which;
    const question = open.filter(named).pop();
    if (!question) {
        return answered.some(named) ? TAKEN : { ok: false, status: 404, code: 'NOT_FOUND', message: 'The agent has no open question with this id.' };
    }
    const asked = question.metadata!.prompt!;
    const isOther = !(asked.options ?? []).includes(input.choice);
    if (isOther && asked.allowOther === false) {
        return { ok: false, status: 400, code: 'INVALID_INPUT', message: `The question takes one of its options: ${asked.options.join(' | ')}` };
    }
    return sendAnswer(deps, question.id, {
        agentGaii, senderGaii: who.caller.ownerGhii, pipeline: 'rest.agent_prompt_answer', scopes: who.caller.scopes,
        ...(reach.tasksOnly ? { answeredViaApp: (await grantedApp(storage, who.appGrantId)).name } : {}),
        body: {
            content: input.choice, direction: 'inbound', thread_id: question.threadId,
            ...(question.linkedTaskId ? { linked_task_id: question.linkedTaskId } : {}),
            metadata: { prompt_answer: { prompt_id: asked.promptId, choice: input.choice, is_other: isOther } },
        },
    });
}

/**
 * sendAgentMessage() for a caller that passes a body on: a message that answers a question the agent
 * asked is stored once per question. An answer whose question is not found (older than the read, or
 * asked without the prompt fields) is an ordinary message, as it always was.
 */
export async function sendMessageAnsweringOnce(
    deps: AgentMessageSendDeps, input: AgentMessageSendInput,
): Promise<AgentMessageSendResult | PromptAnswered> {
    const parsed = AgentMessageCreateSchema.safeParse(input.body);
    const pid = parsed.success && parsed.data.direction === 'inbound' ? parsed.data.metadata?.prompt_answer?.prompt_id : undefined;
    if (!parsed.success || !pid) return sendAgentMessage(deps, input);
    const thread = parsed.data.thread_id ?? parsed.data.linked_task_id;
    const { open, answered } = await promptMessages(deps.storage, input.agentGaii, false);
    const asks = (m: AgentMessageRecord) => m.metadata?.prompt?.promptId === pid;
    const hereToo = [...open, ...answered].some(m => asks(m) && m.threadId === thread);
    const meant = (m: AgentMessageRecord) => asks(m) && (!hereToo || m.threadId === thread);
    const question = open.filter(meant).pop();
    if (question) return sendAnswer(deps, question.id, input);
    return answered.some(meant) ? TAKEN : sendAgentMessage(deps, input);
}
