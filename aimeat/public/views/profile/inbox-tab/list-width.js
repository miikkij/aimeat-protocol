/**
 * @file public/views/profile/inbox-tab/list-width.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The conversation list's three widths on a wide screen: the list, a column of pictures
 *   (one per person or group, so every conversation stays one press away while the open one gets the
 *   room), and a bare strip. The choice is kept in this browser, a list folded before the three widths
 *   opens as pictures. markRows turns the conversations into the pictures' rows. useNarrow says
 *   whether the window is a phone's, where the panes show one at a time (conversation-pane.css, 760px).
 * @structure useListWidth() · useNarrow() · markRows({ conversations, activeConv, peerDisplay, peerAvatar, openConversation })
 * @usage const { width, choose } = useListWidth();
 *        const narrow = useNarrow();
 *        <${ConversationMarks} rows=${markRows({ conversations, activeConv, peerDisplay, peerAvatar, openConversation })} />
 * @version-history
 *   v1.1.0 — 2026-12-09 — useNarrow: the phone's width, for the head that keeps only the title and More.
 *   v1.0.0 — 2026-11-30 — Initial: the list's middle width replaces the two-way fold.
 */
import { useState, useEffect } from 'preact/hooks';
import { t } from '/js/i18n.js';
import { swallowed } from '/js/swallowed.js';
import { isChatGroup } from './group-chat.js';

const WIDTH_KEY = 'aimeat.messages.listWidth';
/** Until 2026-11-30 the list had two widths and this key said '1' for the folded one. */
const OLD_FOLD_KEY = 'aimeat.messages.listFolded';
export const LIST_WIDTHS = ['full', 'marks', 'hidden'];

function readWidth() {
  // No storage (a private window): the list stays at full width.
  try {
    const kept = localStorage.getItem(WIDTH_KEY);
    if (LIST_WIDTHS.includes(kept)) return kept;
    return localStorage.getItem(OLD_FOLD_KEY) === '1' ? 'marks' : 'full';
  } catch (err) { swallowed('inbox: read list width', err); return 'full'; }
}

/** The phone's width: the same breakpoint as the panes' one-at-a-time rule (conversation-pane.css). */
const NARROW = '(max-width: 760px)';

/** Whether the window is a phone's now; follows a resize or a turned phone. */
export function useNarrow() {
  const [narrow, setNarrow] = useState(() => typeof window !== 'undefined' && !!window.matchMedia?.(NARROW).matches);
  useEffect(() => {
    const query = window.matchMedia ? window.matchMedia(NARROW) : null;
    if (!query) return undefined;
    const follow = () => setNarrow(query.matches);
    query.addEventListener('change', follow);
    return () => query.removeEventListener('change', follow);
  }, []);
  return narrow;
}

/** The list's width and the press that changes it (kept in this browser, a per-viewer convenience). */
export function useListWidth() {
  const [width, setWidth] = useState(readWidth);
  const choose = (next) => {
    setWidth(next);
    // No storage: the width holds for this visit only.
    try { localStorage.setItem(WIDTH_KEY, next); } catch (err) { swallowed('inbox: keep list width', err); }
  };
  return { width, choose };
}

const unreadOf = (c) => (c.unread || 0) + (c.folded || []).reduce((n, f) => n + (f.unread || 0), 0);
const timeOf = (c) => Date.parse(c.updatedAt || '') || 0;

/**
 * One picture per person or group chat, newest first, from the conversations outside the archive.
 * A person's picture opens their newest conversation with something unread, else their newest one;
 * its count is everything unread with them; it is on the sun while one of their conversations is open.
 * @returns {Array<{ key: string, picture: string, avatar: any, name: string, unread: number, active: boolean, onOpen: () => void }>}
 */
export function markRows({ conversations, activeConv, peerDisplay, peerAvatar, openConversation }) {
  const byKey = new Map();
  for (const c of conversations) {
    if (c.section === 'archive') continue;
    const group = isChatGroup(c);
    const key = group ? `group:${c.conversationId}` : `peer:${c.peerGhii}`;
    const ids = [c.conversationId, ...(c.folded || []).map(f => f.conversationId)];
    const unread = unreadOf(c);
    const row = byKey.get(key);
    if (!row) {
      byKey.set(key, {
        key, unread, ids, newest: c, newestUnread: unread ? c : null,
        picture: group ? c.groupAlias : c.peerGhii,
        avatar: group ? null : (peerAvatar ? peerAvatar(c.peerGhii) : null),
        name: group ? (c.subject || t('inbox.group.untitled')) : peerDisplay(c.peerGhii),
      });
      continue;
    }
    row.unread += unread;
    row.ids.push(...ids);
    if (timeOf(c) > timeOf(row.newest)) row.newest = c;
    if (unread && (!row.newestUnread || timeOf(c) > timeOf(row.newestUnread))) row.newestUnread = c;
  }
  const open = activeConv?.conversationId;
  return [...byKey.values()]
    .sort((a, b) => timeOf(b.newest) - timeOf(a.newest))
    .map(r => ({
      key: r.key, picture: r.picture, avatar: r.avatar, name: r.name, unread: r.unread,
      active: !!open && r.ids.includes(open),
      onOpen: () => openConversation(r.newestUnread || r.newest),
    }));
}
