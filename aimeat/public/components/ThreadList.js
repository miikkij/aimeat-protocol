/**
 * @file public/components/ThreadList.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The person's conversations, as the rail beside the conversation (a drawer on a
 *   phone): a way back, a New button, one row per conversation with a delete, and whatever the page
 *   puts under the list. Its look is css/components/thread-list.css; the catalogue entry is
 *   `thread-list`.
 * @structure ThreadList({ threads, activeId, onOpen, onNew, onDelete, onClose, children }) · ThreadPerson({ expanded, onClick, children }) · threadTitle(thread)
 * @usage html`<${ThreadList} threads=${threads} activeId=${id} onOpen=${…} onNew=${…} onDelete=${…} onClose=${…}>…<//>`
 * @version-history
 *   v1.4.0 — 2026-11-28 — Without onNew there is no New button: a page whose conversation cannot start
 *     (the chat is off) offers none.
 *   v1.3.0 — 2026-10-31 — threadTitle(): the stored placeholder "New chat" reads as chat.new in the
 *     page's language (v27 P7).
 *   v1.2.0 — 2026-09-26 — ThreadPerson, the person tone: a heading over one person's conversations
 *     that opens and closes them. Messages draws its list as these rows (Jouni's decision
 *     "Conversation list").
 *   v1.1.0 — 2026-09-24 — Delete (✗) is the small icon button (Jouni's decision "Icon button").
 *   v1.0.0 — 2026-09-23 — Moved out of views/chat/parts.js with its markup unchanged (UI
 *     consolidation phase 1, a move).
 */
import { h } from 'preact';
import htm from 'htm';
import { t } from '/js/i18n.js';

const html = htm.bind(h);
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/**
 * A conversation's name as the person reads it. The node stores "New chat" until the first message
 * names the conversation (services/chat-threads.ts), and that placeholder is shown in the page's
 * language rather than as stored (v27 P7).
 */
export function threadTitle(thread) {
    return !thread?.title || thread.title === 'New chat' ? tr('chat.new', 'New conversation') : thread.title;
}

/**
 * The person's conversations.
 *
 * `onClose` is the way back on a phone, where this list covers the conversation and the header that
 * would otherwise carry the control is hidden. Without it, opening the list is a room with no door:
 * the only exit is picking a different conversation than the one you were reading.
 */
export function ThreadList({ threads, activeId, onOpen, onNew, onDelete, onClose, children }) {
    return html`
        <aside class="poster-conversation-rail">
            <button type="button" class="btn-ghost poster-conversation-rail-close" onClick=${onClose}>
                ↩ ${tr('chat.backToChat', 'Back to the conversation')}
            </button>
            ${onNew && html`<button type="button" class="poster-slab poster-slab--control poster-conversation-new" onClick=${onNew}>
                ${tr('chat.new', 'New conversation')}
            </button>`}
            ${threads.length === 0
                ? html`<p class="poster-quiet poster-conversation-empty">${tr('chat.noThreads', 'No conversations yet. Send a message, and the conversation shows here.')}</p>`
                : html`
                    <ul class="poster-thread-list">
                        ${threads.map((thread) => html`
                            <li key=${thread.id} class="poster-thread ${thread.id === activeId ? 'poster-thread--active' : ''}">
                                <button type="button" class="poster-thread-open" onClick=${() => onOpen(thread.id)}>
                                    <span class="poster-thread-title">${threadTitle(thread)}</span>
                                    <span class="poster-thread-sub">${tr('chat.turnCount', '{n} messages').replace('{n}', String(thread.turns ?? 0))}</span>
                                </button>
                                <button type="button" class="poster-icon poster-icon--small poster-thread-del"
                                    aria-label=${tr('chat.delete', 'Delete conversation')}
                                    onClick=${() => onDelete(thread.id)}>✗</button>
                            </li>
                        `)}
                    </ul>`}
            ${children}
        </aside>
    `;
}

/**
 * The heading over one person's conversations (the person tone): it opens and closes them. The page
 * gives its words: the arrow, the picture, the name (.poster-thread-person-name), the presence word
 * and the counts, named.
 * @param {{ expanded: boolean, onClick: () => void, children?: any }} props
 */
export function ThreadPerson({ expanded, onClick, children }) {
    return html`
        <button type="button" class="poster-thread-person" aria-expanded=${expanded ? 'true' : 'false'} onClick=${onClick}>
            ${children}
        </button>`;
}

export default ThreadList;
