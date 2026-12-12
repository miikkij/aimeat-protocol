/**
 * @file src/services/message/address.ts
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The address of one conversation, or of one message in it, on the Messages page:
 *   `/v1/profile?tab=messages&conversation=<id>` and `...&message=<id>`. The page reads the same two
 *   parameters (public/views/profile/inbox-tab/address.js, whose conversationPath() gives the same
 *   string; test/unit/message-address.test.ts holds the two together), and every tool and route that
 *   returns a conversation or a message gives this address in its `url` field (TARGET-098).
 *
 *   IDS ONLY. The address carries the conversation id and the message id and nothing else: no name,
 *   subject or words, so a link pasted into a chat or a notice says nothing about what it opens.
 *
 *   WHO IT OPENS FOR. The page opens the conversation only when it is in the signed-in person's own
 *   list. The page never asks the server about an id it does not hold, so an unknown id and another
 *   person's id show the same "not found" line. The address grants nothing.
 * @structure conversationPath(conversationId, messageId?) · conversationAddress(baseUrl, conversationId, messageId?)
 *   · withConversationAddress(baseUrl, rows) · withMessageAddresses(baseUrl, conversationId, messages)
 * @usage conversationAddress(config.baseUrl, c.conversationId) // https://node/v1/profile?tab=messages&conversation=…
 * @version-history
 *   v1.0.0 — 2026-12-12 — Initial (TARGET-098).
 */

/** The Messages page itself. */
export const MESSAGES_PAGE_PATH = '/v1/profile?tab=messages';

/** The address of a conversation, or of one message in it, relative to the node. */
export function conversationPath(conversationId: string, messageId?: string | null): string {
    const m = messageId ? `&message=${encodeURIComponent(messageId)}` : '';
    return `${MESSAGES_PAGE_PATH}&conversation=${encodeURIComponent(conversationId)}${m}`;
}

/** The same address with the node's own base, for an answer read outside the page (a tool, a chat). */
export function conversationAddress(baseUrl: string, conversationId: string, messageId?: string | null): string {
    return `${String(baseUrl || '').replace(/\/+$/, '')}${conversationPath(conversationId, messageId)}`;
}

/** Rows that name a conversation (`conversationId`), each with its address as `url`; a row without an id is left as it is. */
export function withConversationAddress<T extends { conversationId?: string | null }>(baseUrl: string, rows: T[]): Array<T & { url?: string }> {
    return rows.map(r => (r.conversationId ? { ...r, url: conversationAddress(baseUrl, r.conversationId) } : r));
}

/**
 * Messages, each with the address that opens its conversation at it. `conversationId` is the
 * thread's own id when the caller read one thread; otherwise each message's own `conversationId`.
 */
export function withMessageAddresses<T extends { id: string; conversationId?: string | null }>(baseUrl: string, conversationId: string | null, messages: T[]): Array<T & { url?: string }> {
    return messages.map(m => {
        const conv = conversationId || m.conversationId;
        return conv ? { ...m, url: conversationAddress(baseUrl, conv, m.id) } : m;
    });
}
