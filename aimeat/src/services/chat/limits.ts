/**
 * @file src/services/chat/limits.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description What one person may store and start in the chat, asked before anything is written or
 *   started, and answered in the person's language with what to do.
 *
 *   A conversation is written by the node itself, so none of the checks of POST /v1/memory met it:
 *   the only limit was 400 turns of any size, and an account with nothing to pay a model with could
 *   fill the shared database (security review portion 42, F-5572626f9b). Three limits now hold:
 *   - one message is at most `ai.chat_max_message_kb`;
 *   - one conversation keeps what one memory value may hold (threads.ts appendTurn);
 *   - a NEW conversation asks the account's memory quota, as a memory write does. A conversation that
 *     exists always goes on, so a person at the quota keeps every one they have.
 *
 *   ONE TURN IS ONE CALL ON THE SHARED CHAT KEY (F-3e156d3403). On the node route every model call of
 *   a turn is counted at /v1/llm against the person's own AI call limit. On the operator's shared key
 *   no call reaches the node, so the turn itself is counted there, in the same count.
 * @structure ChatLimitRefusal · messageRefusal(config, text, locale) · newConversationRefusal(deps, gaii, locale) · turnRateRefusal(config, gaii)
 * @usage
 *   const refused = messageRefusal(config, text, locale);
 *   if (refused) return res.status(refused.status).json(error(config.nodeId, refused.code, refused.message));
 * @version-history
 *   2026-12-27 — The refusal names the account's own quota (consumer accounts phase 6).
 *   v1.0.0 — 2026-12-23 — Initial (security review portion 42).
 */
import type { AimeatConfig } from '../../config.js';
import type { Storage } from '../../storage/interface.js';
import { createT, type Locale } from '../../i18n.js';
import { takeAiCallOnNode } from '../account/limits.js';
import { chatUsesSharedKey } from '../ai-record/chat-shared-key.js';
import { checkMemoryQuota } from '../quota/quota.js';
import { limitsFor } from '../quota-record/own-limits.js';

/** A refusal of the chat as the route answers it. */
export interface ChatLimitRefusal { status: number; code: string; message: string; retryAfterSec?: number }

/** Refuse a message longer than one chat turn takes (`ai.chat_max_message_kb`, 0 = no limit). */
export function messageRefusal(config: Pick<AimeatConfig, 'chatMaxMessageKb'>, text: string, locale: Locale): ChatLimitRefusal | null {
    const max = config.chatMaxMessageKb;
    if (!(max > 0)) return null;
    const bytes = Buffer.byteLength(text, 'utf8');
    if (bytes <= max * 1024) return null;
    return {
        status: 413, code: 'MESSAGE_TOO_LARGE',
        message: createT(locale)('chatTurn.messageTooLong', { size: Math.ceil(bytes / 1024), max }),
    };
}

/** What the record of an empty conversation takes, rounded up. */
const EMPTY_CONVERSATION_BYTES = 1024;

/** Refuse a new conversation when the account's memory is full, under the rules of a memory write. */
export async function newConversationRefusal(
    deps: { storage: Storage; config: AimeatConfig }, gaii: string, locale: Locale,
): Promise<ChatLimitRefusal | null> {
    const { storage, config } = deps;
    if (!(config.memoryQuotaMb > 0)) return null;
    const quota = await checkMemoryQuota(config, storage, gaii, EMPTY_CONVERSATION_BYTES);
    if (quota.allowed) return null;
    return {
        status: 413, code: 'QUOTA_EXCEEDED',
        message: createT(locale)('chatTurn.memoryFull', { max: (await limitsFor(deps, gaii)).memoryQuotaMb }),
    };
}

/** Count one turn on the shared chat key, and refuse it past the account's AI call limit. */
export async function turnRateRefusal(config: AimeatConfig, gaii: string): Promise<ChatLimitRefusal | null> {
    if (!chatUsesSharedKey(config)) return null;
    const turn = await takeAiCallOnNode(config, gaii);
    return turn.ok ? null : { status: 429, code: turn.code, message: turn.message, retryAfterSec: turn.retryAfterSec };
}
