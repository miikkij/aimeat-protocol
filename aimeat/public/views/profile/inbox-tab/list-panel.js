/**
 * @file public/views/profile/inbox-tab/list-panel.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The left side of the Messages page: the contact requests, then the conversations in
 *   sections: on top the unread ones, then those the server placed
 *   (services/inbox-organize/): other people, the owner's own agents grouped by agent, one heading per
 *   group rule, and the archive at the bottom. Every section
 *   and every person or agent group closes and remembers it. A row can be archived or brought back
 *   from the list itself, a group all at once, and many rows by selecting them. Rows that stand for
 *   several threads (a broadcast, copies with one subject, a fold rule) open with a disclosure.
 *   Prop-driven: InboxTab and useInboxOrganize (./use-organize.js) keep the state.
 *   Over the list stands the row of filters (Tabs, tone filter): All, To answer, Unread and Archive,
 *   each with the number of threads it holds. A filter other than All shows its rows as one list,
 *   without the sections.
 * @structure ListPanel · rowIds · isUnread · FILTERS
 * @usage <ListPanel requests conversations activeConv peerDisplay accept block openConversation openFolds toggleFold org filter onFilter />
 * @version-history
 *   2026-12-12 — A thread app feedback opened carries the chip "Feedback" (inbox.feedbackChip).
 *   v1.16.0 — 2026-12-09 — The filter row (`filter`, `onFilter`): All, To answer, Unread, Archive. The
 *     figures in the page's head move here as the filters' counts (design canvas "Viestit mobiilissa").
 *   v1.15.0 — 2026-11-27 — `foldControl`: the control that folds the list stands at the start of its
 *     selection line.
 *   v1.14.0 — 2026-11-14 — A thread a question of Ask someone who knows opened carries the Question
 *     chip (openedKind help-question).
 *   v1.13.0 — 2026-11-10 — "Unread" is the top section: a row with a message the owner has not opened
 *     leaves its own section for it and goes back once opened (Jouni).
 *   v1.12.0 — 2026-11-10 — A section shows its first 25 entries and "Show N more" adds 50 (report item
 *     2.4); the heading's counts stay the whole section's.
 *   v1.11.0 — 2026-11-08 — A request opens to its whole first message (`body` from the server) with
 *     "Read the whole message" under its two lines.
 *   v1.10.0 — 2026-10-21 — Group chat: the group invitations (`groupInvitations`) over the requests, and
 *     a Groups section whose rows carry the group's name, its member count and who wrote last.
 *   v1.9.0 — 2026-10-19 — A row's mark and a group's heading carry the agent peer's own avatar (`peerAvatar`):
 *     `mark.avatar` and ConversationGroup `avatar`, null for a person or an agent without one.
 *   v1.8.0 — 2026-10-17 — The preview names the agent: "Your agent X:" when one of yours sent the last
 *     message in your name, "X (their agent):" when the other side's agent did.
 *   v1.7.0 — 2026-09-26 — The list is the ConversationList component (components/ConversationList.js):
 *     this file gives it data and writes no class. Put back what the previous branch lost from main's
 *     rows: each row's kind mark (a person's picture, or "ag", "#", "·" inside a group), its date on
 *     the right of the name, the subject as its own coral words, the unread count at the end of the
 *     line under the name; and main's hovers on the People list.
 *   v1.6.0 — 2026-09-26 — A list of conversations is the chat's list (ThreadList's rows, .poster-thread): the name in bold, one quiet line with the time and the last message, the open one on the sun; a person's heading is its person tone (ThreadPerson) with the counts named; the row's archive square is the small icon button in the delete's place. Messages' rows, a broadcast's results list and an agent's Chat threads take it; their own row looks go (a unification: Jouni's decision "Conversation list").
 *   v1.5.0 — 2026-09-25 — Every small number is the Count (.poster-count waiting or tally), a unification: Jouni's decision Count.
 *   v1.4.0 — 2026-09-25 — Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v1.3.0 — 2026-09-25 — Every time a thing happened wears .poster-time (Jouni's decision "Timestamp", a unification).
 *   v1.2.0 — 2026-09-25 — The headings over lists wear .poster-day-title, grey (--quiet) over a record (Jouni's decision "Group heading", a unification).
 *   v1.1.0 — 2026-09-25 — Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   2026-09-25 -- The lines that say a list is empty (or has nothing to show yet) are the quiet sentence (.poster-quiet, QuietNote), a unification: Jouni's decision "Empty line".
 *   v1.0.0 — 2026-09-13 — Moved out of panels.js and rebuilt around sections, closable groups, the
 *     archive and selection. The person group, the row and the broadcast fold are the ones panels.js
 *     had, with the fold generalised to the subject and rule folds.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { Action } from '/components/Action.js';
import { More } from '/components/List.js';
import { Tabs } from '/components/Tabs.js';
import {
  ConversationList, ConversationTools, ConversationRequests, ConversationRequest, ConversationSection,
  ConversationGroup, ConversationRow, ConversationFold,
} from '/components/ConversationList.js';
import { peerName, isAgentPeer, subThreadLabel, groupConversations, stampShort, stampFull } from './helpers.js';
import { isChatGroup } from './group-chat.js';

const DAY_MS = 86_400_000;
/** A section's first entries, and how many more a press of "Show more" adds. */
const SECTION_ROWS = 25;
const SECTION_MORE = 50;

/** A row with a message the owner has not opened: its own thread or one folded under it. */
export const isUnread = (c) => (c.unread || 0) > 0 || (c.folded || []).some(f => (f.unread || 0) > 0);

/** Every thread a row stands for: itself and whatever is folded under it. */
export function rowIds(c) {
  return [c.conversationId, ...(c.folded || []).map(f => f.conversationId)];
}

/**
 * What each filter keeps. "To answer" is a thread where the other side wrote last, outside the
 * agents' own mailboxes: the same threads the home's waiting list counts as "reply"
 * (services/home/waiting.ts), so the two numbers agree.
 */
export const FILTERS = {
  all: (c) => c.section !== 'archive',
  answer: (c) => c.section !== 'archive' && c.lastDirection === 'inbound' && !c.viaAgent,
  unread: (c) => c.section !== 'archive' && isUnread(c),
  archived: (c) => c.section === 'archive',
};

export function ListPanel({ requests, conversations, activeConv, peerDisplay, peerAvatar, accept, block, openConversation, openFolds = {}, toggleFold, org, groupInvitations, foldControl, filter = 'all', onFilter }) {
  /** An agent peer's own avatar or null (inbox-tab.js peerAvatar); ConversationList draws it in the identicon's place. */
  const avatarFor = (id) => (peerAvatar ? peerAvatar(id) : null);
  /** How many entries each section shows, by section key, once "Show more" was pressed. */
  const [shownBy, setShownBy] = useState(/** @type {Record<string, number>} */ ({}));
  const selecting = !!org?.selecting;
  const selected = org?.selected || new Set();
  const isSelected = (c) => rowIds(c).every(id => selected.has(id));

  /** Who a copy inside an opened fold went to. A loop's unanswered copy still names the sender as its
   *  peer, so the one thing that tells the copies apart is the thread's first recipient. */
  const foldedWho = (c) => (c.openedBy && c.openedTo && c.peerGhii === c.openedBy ? c.openedTo : c.peerGhii);
  /** Who a row is filed under. A folded announcement one agent sent is that agent's row, not the row of
   *  whichever recipient answered last; a person's own copies keep the person they went to. */
  const whoOf = (c) => (c.fold && c.openedBy && isAgentPeer(c.openedBy) ? c.openedBy : c.peerGhii);

  const whyArchived = (c) => {
    const a = c.archived;
    if (!a) return '';
    if (a.reason === 'rule') return t('inbox.org.whyRule', { rule: a.rule || '' });
    if (a.reason === 'age') return t('inbox.org.whyAge', { days: String(Math.max(1, Math.round((Date.parse(a.since) - Date.parse(c.updatedAt)) / DAY_MS))) });
    return t('inbox.org.whyManual', { when: stampShort(a.since) });
  };

  /**
   * One conversation row, as data for ConversationRow. `nested` = inside a person or agent group;
   * `labelPeer` = inside an opened fold.
   */
  const convRow = (c, nested, labelPeer) => {
    // A group chat is named by its name and drawn with its own picture; whoever wrote last is in the preview.
    if (isChatGroup(c) && !labelPeer) return groupRow(c);
    const sub = subThreadLabel(c.peerGhii);
    // An agent-owned conversation the owner aggregates (a DM the agent sent from its own inbox) — labelled
    // "via <agent>" and read-only. The `viaAgent` tag comes from the conversation list aggregation.
    const via = c.viaAgent ? (subThreadLabel(c.viaAgent) || peerName(c.viaAgent)) : null;
    // The last turn in a thread of MINE that one of my agents spoke. Different from `via`: this thread is
    // still mine to answer, only the newest message is not my own words.
    const byAgent = c.sentByAgent ? (c.sentByAgentName || subThreadLabel(c.sentByAgent) || peerName(c.sentByAgent)) : null;
    // The other side's last message was sent in their name by their agent: the preview says so.
    const theirAgent = !byAgent && c.lastDirection === 'inbound' && c.lastSentByAgent
      ? (c.lastSentByAgentName || String(c.lastSentByAgent).split('#')[0]) : null;
    const label = labelPeer
      ? peerDisplay(foldedWho(c))
      : via
        ? (nested ? `${t('inbox.viaAgent')} ${via}` : peerDisplay(c.peerGhii))
        : (nested ? (c.subject || (sub ? peerDisplay(c.peerGhii) : t('inbox.directThread'))) : peerDisplay(whoOf(c)));
    // A nested row's mark is a word, not an emoji: an agent thread, a subject thread, or the direct one.
    const word = (via || sub) ? t('inbox.cover.markAgent') || 'ag' : (c.subject ? '#' : '·');
    // The row's own archive control is a sibling of the row's button, never inside it: a button in a
    // button is not a control a keyboard or a screen reader can reach.
    const back = c.section === 'archive';
    const archiveWord = back ? t('inbox.org.restoreConv') : t('inbox.org.archiveConv');
    return html`<${ConversationRow} key=${c.conversationId}
      title=${label}
      presence=${(!c.groupAlias && (!nested || c.peerGhii?.includes('#'))) ? c.peerGhii : null}
      mark=${nested ? { word } : { picture: labelPeer ? foldedWho(c) : whoOf(c), avatar: avatarFor(labelPeer ? foldedWho(c) : whoOf(c)) }}
      date=${c.updatedAt ? stampShort(c.updatedAt) : ''} dateTitle=${c.updatedAt ? stampFull(c.updatedAt) : ''}
      chips=${[
        // A thread a question of Ask someone who knows opened (services/help/).
        c.openedKind === 'help-question' ? t('inbox.questionChip') : null,
        // A thread feedback on an app opened (services/app/feedback-notice.ts).
        c.openedKind === 'app-feedback' ? t('inbox.feedbackChip') : null,
        !nested && via ? `${t('inbox.viaAgent')} ${via}` : null,
        c.broadcastCount ? t('inbox.broadcastRecipients', { count: String(c.broadcastCount) }) : null,
        c.fold ? t('inbox.org.foldCount', { count: String(c.fold.count) }) : null,
      ]}
      subject=${(!nested && c.subject) ? c.subject : null}
      preview=${`${byAgent ? `${t('inbox.yourAgentPrefix', { agent: byAgent })} ` : theirAgent ? `${t('inbox.theirAgentPrefix', { agent: theirAgent })} ` : (c.lastDirection === 'outbound' ? `${t('inbox.youPrefix')} ` : '')}${c.lastMessage || ''}`}
      why=${c.archived && !labelPeer ? whyArchived(c) : null}
      unread=${c.unread || 0}
      nested=${nested}
      active=${!selecting && activeConv?.conversationId === c.conversationId}
      selecting=${selecting} selected=${selecting && isSelected(c)}
      onOpen=${() => (selecting ? org.toggleSelected(rowIds(c)) : openConversation(c))}
      archive=${selecting || labelPeer ? null : { label: archiveWord, ariaLabel: `${archiveWord}: ${label}`, restore: back, onClick: () => org.archive(rowIds(c), back) }} />`;
  };

  /** One group chat: its name, its member count, and the last message with who wrote it. */
  const groupRow = (c) => {
    const back = c.section === 'archive';
    const archiveWord = back ? t('inbox.org.restoreConv') : t('inbox.org.archiveConv');
    const name = c.subject || t('inbox.group.untitled');
    const who = c.lastMessage ? (c.lastDirection === 'outbound' && !c.sentByAgent ? t('inbox.youPrefix') : `${peerDisplay(c.lastSenderGhii)}:`) : '';
    return html`<${ConversationRow} key=${c.conversationId}
      title=${name}
      mark=${{ picture: c.groupAlias }}
      date=${c.updatedAt ? stampShort(c.updatedAt) : ''} dateTitle=${c.updatedAt ? stampFull(c.updatedAt) : ''}
      chips=${[t('inbox.group.members', { count: String(c.participants?.length || 0) })]}
      preview=${c.lastMessage ? `${who} ${c.lastMessage}` : t('inbox.group.noMessagesYet')}
      why=${c.archived ? whyArchived(c) : null}
      unread=${c.unread || 0}
      active=${!selecting && activeConv?.conversationId === c.conversationId}
      selecting=${selecting} selected=${selecting && isSelected(c)}
      onOpen=${() => (selecting ? org.toggleSelected(rowIds(c)) : openConversation(c))}
      archive=${selecting ? null : { label: archiveWord, ariaLabel: `${archiveWord}: ${name}`, restore: back, onClick: () => org.archive(rowIds(c), back) }} />`;
  };

  /**
   * A row that stands for several threads, with the rest behind a disclosure. Collapsed by default: a
   * person who wants the individual threads asks for them, and a person who does not gets their list
   * back. The row itself still opens the newest thread, so what it stands for is one click away.
   */
  const foldRow = (c, nested) => {
    const key = c.broadcastId ? `b:${c.broadcastId}:${c.viaAgent || ''}` : `f:${c.conversationId}`;
    const open = !!openFolds[key];
    return html`<${ConversationFold} key=${key} row=${convRow(c, nested)} open=${open} closed=${selecting}
      onToggle=${() => toggleFold?.(key)}
      label=${open ? `↩ ${t('inbox.broadcastHide')}` : `→ ${t('inbox.broadcastShowAll', { count: String(c.folded.length) })}`}>
      ${c.folded.map(f => convRow(f, true, true))}
    <//>`;
  };
  const anyRow = (c, nested) => (c.folded?.length ? foldRow(c, nested) : convRow(c, nested));

  const unreadOf = (rows) => rows.reduce((n, c) => n + (c.unread || 0), 0);
  const countOf = (rows) => rows.reduce((n, c) => n + 1 + (c.folded?.length || 0), 0);

  /**
   * A person's or an agent's rows under a heading that closes (ThreadList's person heading): the
   * arrow, the picture, the name, the presence word and the two numbers, named. A single thread
   * renders flat.
   */
  const groupBlock = (key, seed, name, rows, presenceId) => {
    const open = !org.isCollapsed(key);
    const unread = unreadOf(rows);
    const ids = rows.flatMap(rowIds);
    const inArchive = rows[0]?.section === 'archive';
    const word = t(inArchive ? 'inbox.org.restoreGroup' : 'inbox.org.archiveGroup', { count: String(ids.length) });
    return html`<${ConversationGroup} key=${key} open=${open} onToggle=${() => org.toggleCollapsed(key)}
      picture=${seed} avatar=${avatarFor(seed)} name=${name} presence=${presenceId}
      countLabel=${t('inbox.org.foldCount', { count: String(countOf(rows)) })}
      unreadLabel=${unread > 0 ? t('inbox.org.unreadCount', { count: String(unread) }) : null}
      pick=${selecting ? { label: t('inbox.org.selectAll'), onClick: () => org.toggleSelected(ids) } : null}
      archive=${selecting ? null : { label: word, ariaLabel: `${word}: ${name}`, restore: inArchive, onClick: () => org.archive(ids, inArchive) }}>
      ${rows.map(c => anyRow(c, true))}
    <//>`;
  };

  /** People: a person and their agents under the person, as the list has always grouped them. */
  const peopleBody = (rows) => groupConversations(rows).map(g => {
    if (g.convs.length === 1 && !isAgentPeer(g.convs[0].peerGhii)) return anyRow(g.convs[0], false);
    return groupBlock(`p:${g.ownerKey}`, g.ownerKey, peerDisplay(g.ownerKey), g.convs, g.ownerKey);
  });

  /** The owner's own agents: one heading per agent, so a coordination flood closes under its sender. */
  const agentsBody = (rows) => {
    const byAgent = new Map();
    for (const c of rows) {
      const k = whoOf(c);
      if (!byAgent.has(k)) byAgent.set(k, []);
      byAgent.get(k).push(c);
    }
    return [...byAgent.entries()].map(([agent, convs]) => (convs.length === 1
      ? anyRow(convs[0], false)
      : groupBlock(`a:${agent}`, agent, peerDisplay(agent), convs, agent)));
  };

  /**
   * A section shows its first SECTION_ROWS entries (a row, a fold or a person's group), then "Show N
   * more" adds SECTION_MORE. Every row drawn at once was 3 575 elements at 158 conversations
   * (performance work 2026-11-09, report item 2.4); the counts in the heading stay the whole section's.
   */
  const section = (key, label, rows, body, closedByDefault = false) => {
    if (!rows.length) return null;
    const open = !org.isCollapsed(key, closedByDefault);
    const entries = open ? body(rows) : null;
    const limit = shownBy[key] ?? SECTION_ROWS;
    const rest = entries ? entries.length - limit : 0;
    return html`<${ConversationSection} key=${key} kind=${key.split(':')[0]} label=${label}
      count=${countOf(rows)} unread=${unreadOf(rows)} open=${open}
      onToggle=${() => org.toggleCollapsed(key, closedByDefault)}>
      ${entries ? entries.slice(0, limit) : null}
      ${rest > 0 ? html`<${More} label=${t('inbox.org.showMore', { count: String(Math.min(SECTION_MORE, rest)) })}
        onMore=${() => setShownBy((s) => ({ ...s, [key]: limit + SECTION_MORE }))} />` : null}
    <//>`;
  };

  const unread = [], people = [], agents = [], archive = [], chats = [];
  const groups = new Map();
  for (const c of conversations) {
    if (c.section === 'archive') archive.push(c);
    // A row with a message the owner has not opened leaves its own section for the top one, and goes
    // back to it once opened.
    else if (isUnread(c)) unread.push(c);
    // A group chat has a section of its own: filed under a person, it read as that person's conversation.
    else if (isChatGroup(c) && c.section !== 'group') chats.push(c);
    else if (c.section === 'agents') agents.push(c);
    else if (c.section === 'group' && c.group) {
      if (!groups.has(c.group)) groups.set(c.group, []);
      groups.get(c.group).push(c);
    } else people.push(c);
  }

  // What a selection would do: archive what is in the list, bring back what is in the archive.
  const sectionOf = new Map();
  for (const c of conversations) for (const id of rowIds(c)) sectionOf.set(id, c.section);
  const toArchive = [...selected].filter(id => sectionOf.has(id) && sectionOf.get(id) !== 'archive');
  const toRestore = [...selected].filter(id => sectionOf.get(id) === 'archive');

  // The filter row: each filter with the threads it holds. A filter other than All is one plain
  // list, newest first as the server sends it, shown in pages as a section is.
  // Threads, not rows. Folding twenty copies of one announcement into a single row makes the LIST
  // shorter; it does not make the person have fewer conversations, and a figure that fell by nineteen
  // because the display improved would be answering a question nobody asked. What the owner put in
  // the archive is counted apart, because that one they did decide to stop seeing. To answer and
  // Unread count conversations, as the home's waiting list does, so the numbers agree with it.
  const keep = FILTERS[filter] ? filter : 'all';
  const filtered = keep === 'all' ? null : conversations.filter(FILTERS[keep]);
  const filterRow = conversations.length ? html`<${Tabs} tone="filter" label=${t('inbox.filter.label')} value=${keep}
    onSelect=${(v) => onFilter?.(v)}
    items=${[
      { value: 'all', label: t('inbox.filter.all'), count: countOf(conversations.filter(FILTERS.all)) },
      { value: 'answer', label: t('inbox.filter.answer'), count: conversations.filter(FILTERS.answer).length, attention: true },
      { value: 'unread', label: t('inbox.filter.unread'), count: conversations.filter(FILTERS.unread).length },
      { value: 'archived', label: t('inbox.filter.archived'), count: countOf(conversations.filter(FILTERS.archived)) },
    ]} />` : null;
  const emptyWords = { answer: 'inbox.filter.emptyAnswer', unread: 'inbox.filter.emptyUnread', archived: 'inbox.filter.emptyArchived' };
  const filteredBody = () => {
    const limit = shownBy[`filter:${keep}`] ?? SECTION_ROWS;
    const rest = filtered.length - limit;
    return html`<div class="poster-thread-list">
      ${filtered.slice(0, limit).map(c => anyRow(c, false))}
      ${rest > 0 ? html`<${More} label=${t('inbox.org.showMore', { count: String(Math.min(SECTION_MORE, rest)) })}
        onMore=${() => setShownBy((s) => ({ ...s, [`filter:${keep}`]: limit + SECTION_MORE }))} />` : null}
    </div>`;
  };
  const emptyLine = !conversations.length ? t('inbox.noConversations')
    : filtered && !filtered.length ? t(emptyWords[keep]) : null;

  return html`
    <${ConversationList} selecting=${selecting} empty=${emptyLine}>
      ${filterRow}
      ${filtered ? null : groupInvitations || null}
      ${!filtered && requests.length > 0 ? html`
        <${ConversationRequests} label=${t('inbox.requests')} count=${requests.length}>
          ${requests.map(r => html`<${ConversationRequest} key=${r.contactId} picture=${r.contactId}
            name=${peerDisplay(r.contactId)} presence=${r.contactId} address=${r.contactId} preview=${r.preview || ''}
            body=${r.body || ''} more=${t('inbox.requestReadAll')} less=${t('inbox.requestShowLess')}>
            <${Action} onClick=${() => accept(r.contactId)}>${t('inbox.accept')}<//>
            <${Action} onClick=${() => block(r.contactId)}>${t('inbox.block')}<//>
          <//>`)}
        <//>` : null}

      ${conversations.length ? html`
        <${ConversationTools} lead=${foldControl} count=${selecting ? t('inbox.org.selectedCount', { count: String(selected.size) }) : null}>
          ${selecting ? html`
            <${Action} disabled=${!toArchive.length} onClick=${() => org.archive(toArchive, false, true)}>${t('inbox.org.archiveSelected', { count: String(toArchive.length) })}<//>
            ${toRestore.length ? html`<${Action} onClick=${() => org.archive(toRestore, true, true)}>${t('inbox.org.restoreSelected', { count: String(toRestore.length) })}<//>` : null}
            <${Action} tone="quiet" onClick=${() => org.endSelecting()}>${t('inbox.org.selectDone')}<//>`
          : html`<${Action} tone="quiet" onClick=${() => org.startSelecting()}>${t('inbox.org.select')}<//>`}
        <//>` : null}

      ${filtered ? (filtered.length ? filteredBody() : null) : html`
      ${section('unread', t('inbox.org.sectionUnread'), unread, (r) => r.map(c => anyRow(c, false)))}
      ${section('chats', t('inbox.group.section'), chats, (r) => r.map(c => anyRow(c, false)))}
      ${section('people', t('inbox.org.sectionPeople'), people, peopleBody)}
      ${section('agents', t('inbox.org.sectionAgents'), agents, agentsBody)}
      ${[...groups.entries()].map(([name, rows]) => section(`g:${name}`, name, rows, (r) => r.map(c => anyRow(c, false))))}
      ${section('archive', t('inbox.org.sectionArchive'), archive, (r) => r.map(c => anyRow(c, false)), true)}`}
    <//>`;
}
