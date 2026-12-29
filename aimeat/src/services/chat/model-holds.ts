/**
 * @file src/services/chat/model-holds.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The models a chat agent process may call, once it was given a file whose rule depends on the
 *   model: a permission for models of this server only, or for named models, a label that refuses an outside
 *   model, a regulated data domain (ai-record/models-of-call.ts).
 *
 *   The chat's model calls do not come from the turn that read the file. goose makes them, over POST
 *   /v1/llm/chat/completions with the token of its process, for that prompt and for every later prompt of the
 *   session, because the file's words stay in the session. So the models the file's rule lets in are kept on
 *   that token, before the prompt is sent, and the route holds every call of the token to them.
 *
 *   The list is a record of system@<node> and not a variable: another server process can answer the call
 *   (a deploy without a gap), and a list it does not know would let the file go to an outside model. A second
 *   file only narrows the list. It ends with the process, which takes the session's text with it, and its
 *   time to live is the token's.
 * @structure heldModels · heldTo · readForChat · endHold
 * @usage
 *   const hold = readForChat({ storage, config }, gaii, sessionId);
 *   const file = await hold(models => readAiFile(source, reader, gaii, key, { capability: 'text', models }));
 *   // routes/llm-proxy.ts
 *   const held = await heldModels(storage, config.nodeId, req.auth?.sessionId);
 *   await prepareAiCall(storage, config, payer, { …, ...(held ? { models: heldTo(held) } : {}) });
 * @version-history
 *   v1.0.0 — 2026-12-29 — Initial: the chat reads an attached file that only a model of this server may read.
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { CHAT_AGENT_NAME } from '../agent-record/chat-agent-name.js';
import { modelsOfCall, type ModelPlan, type ModelsOfCall } from '../ai-record/models-of-call.js';
import { planOfAiCall } from '../ai/call-models.js';
import { ClassificationError } from '../classification/label-core.js';
import { updateRecord, UNCHANGED } from '../record-cas.js';

/** What a chat token's session id begins with (chat/agent.ts mintChatAgentToken). */
const CHAT_SESSION = 'chat-';
const ownerOf = (nodeId: string): string => `system@${nodeId}`;
const keyOf = (sessionId: string): string => `chat.models.${sessionId}`;

interface Hold { models: string[] }

/** The record as stored. One that holds no list lets no model in: a rule was there, and nothing says which. */
function asHold(value: unknown): Hold | null {
    if (value === undefined || value === null) return null;
    const models = (value as { models?: unknown }).models;
    return { models: Array.isArray(models) ? models.filter((m): m is string => typeof m === 'string') : [] };
}

/** The only models this chat token may call, or null when no file has limited them. */
export async function heldModels(storage: Storage, nodeId: string, sessionId: string | null | undefined): Promise<string[] | null> {
    if (!sessionId?.startsWith(CHAT_SESSION)) return null;
    const rec = await storage.getMemory(ownerOf(nodeId), keyOf(sessionId));
    return rec ? asHold(rec.value)?.models ?? [] : null;
}

/** A call that may use only these models. */
export function heldTo(held: readonly string[] | null, ...plans: ModelPlan[]): ModelsOfCall {
    const models = modelsOfCall(...plans);
    if (held) models.hold(ref => held.includes(ref));
    return models;
}

/** Keep the token to these models, and to what earlier files left of them. Answers what is left; an empty list is not stored. */
async function keep(storage: Storage, config: AimeatConfig, sessionId: string, allowed: readonly string[]): Promise<string[]> {
    let left: string[] = [];
    await updateRecord<Hold | null>(storage, ownerOf(config.nodeId), keyOf(sessionId), asHold, (cur) => {
        left = cur ? cur.models.filter(ref => allowed.includes(ref)) : [...allowed];
        return !left.length || left.length === cur?.models.length ? UNCHANGED : { models: left };
    }, { tag: 'chat-models', ttlHours: Math.ceil(config.agentJwtTtlSeconds / 3600) + 1 });
    return left;
}

/** Reads one thing for the chat's model. */
export type ReadForChat = <T>(read: (models: ModelsOfCall) => Promise<T>) => Promise<T>;

/**
 * Reads for the model calls of one chat process. The read is given the models those calls would use, and
 * when a rule narrowed them, the process is held to what is left before the read's answer is returned, so
 * no prompt carries the words before the hold stands. A read whose rule leaves no model is refused.
 */
export function readForChat(deps: { storage: Storage; config: AimeatConfig }, gaii: string, sessionId: string): ReadForChat {
    const { storage, config } = deps;
    return async (read) => {
        const inner = heldTo(await heldModels(storage, config.nodeId, sessionId), planOfAiCall(storage, config, gaii, {
            appId: 'llm-proxy', agent: CHAT_AGENT_NAME, caller: 'chat', requires: { tools: true },
        }));
        let left: string[] | null = null;
        const got = await read({
            allows: ref => inner.allows(ref),
            hold: fits => { inner.hold(fits); left = left?.filter(fits) ?? null; },
            async narrow(fits) {
                const out = await inner.narrow(fits);
                left = out.left;
                return out;
            },
        });
        if (got === null || left === null) return got;
        if (!(await keep(storage, config, sessionId, left)).length) {
            throw new ClassificationError('CLASSIFIED', 403, 'No AI model that this chat may use is allowed to read it.');
        }
        return got;
    };
}

/** The process has ended and its token with it, so the list says nothing any more. */
export async function endHold(storage: Storage, nodeId: string, sessionId: string): Promise<void> {
    await storage.deleteMemory(ownerOf(nodeId), keyOf(sessionId));
}
