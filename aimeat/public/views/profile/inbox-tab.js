/**
 * @file inbox-tab.js
 * @description Profile Inbox tab — human↔human direct messaging UI. A two-pane messenger: a
 *   conversation/request list (avatars, last-message preview, time, unread pill) and a thread pane
 *   with date-grouped chat bubbles (left = received / right = sent, with delivery-status ticks),
 *   markdown bodies via the shared Markdown renderer (cid: inline media resolved to the recipient's
 *   local copies; external <img> stripped as a tracking-pixel defense). The composer is the same
 *   Toast UI editor used by workspace documents (Markdown⇄WYSIWYG toggle, lazy-loaded), with a
 *   markdown-textarea + live-preview fallback. First contact is gated as a request (accept/block).
 *   Re-fetches on SSE updates. The page's start (PageStart: the prompt asks the person's AI what
 *   waits for an answer, New message is its button) and the title's question mark (concept.message)
 *   stand on the messenger, never on its pages; how the page explains itself:
 *   .claude/rules/page-guidance.md.
 * @structure InboxTab (default, stateful container) · panels (ThreadPanel/TrackedPanel/ResultsPanel in
 *   ./inbox-tab/panels.js, ListPanel in ./inbox-tab/list-panel.js) · sub-components
 *   (MessageBubble/ReplyWithAiPopover/… in ./inbox-tab/components.js) · the conversation components
 *   (components/ConversationList.js, Message.js, Composer.js tone="message") · pure helpers
 *   (./inbox-tab/helpers.js) · thread UX hooks (./inbox-tab/use-thread-ux.js)
 * @usage Lazy-loaded profile tab; registered in profile.js TABS as id `messages`.
 * @version-history
 *   v2.21.0 -- 2026-12-12 -- A link opens one conversation (?conversation=<id>) or one message in it
 *     (&message=<id>), and the notices' older #inbox/<id> now opens on a cold load too. It opens as a press
 *     on the row does, read marks included; an id the person's own list does not hold shows "That
 *     conversation was not found." and nothing else. The address bar names the open conversation, the
 *     same address the tools give in `url` (./inbox-tab/address.js, TARGET-098).
 *   v2.20.0 -- 2026-12-09 -- The head's figures are the list's filters now (All, To answer, Unread,
 *     Archive; list-panel.js). On a phone (≤760px) the head is the title and More: New group,
 *     Notifications, Select and Show how to start are in More, and New message floats at the bottom
 *     right (inbox-poster.css). Design canvas "Viestit mobiilissa: väljempi näkymä".
 *   v2.19.0 -- 2026-11-30 -- The browser tab says Messages and shows an envelope while the page is open
 *     (/js/page-identity.js); Notifications in the head opens the message notification settings
 *     (./inbox-tab/notify-settings.js); the conversation list has three widths, the middle one a
 *     column of pictures (./inbox-tab/list-width.js).
 *   v2.18.0 -- 2026-11-27 -- The head is one row (SettingsPage desk) with New message, New group and
 *     More; the conversation list folds to a strip on a wide screen (kept in this browser).
 *   v2.17.0 -- 2026-11-27 -- The head says how many conversations wait for the person's answer (the
 *     threads the home's waiting list counts as "reply"), and the broadcast is a soft action: the head
 *     had one main action and two more of the same weight beside it.
 *   v2.16.0 -- 2026-11-08 -- The page explains itself the designed way (.claude/rules/page-guidance.md):
 *     PageStart and the title's question mark concept.message on the messenger; listsKnown says when
 *     the lists have been read once, so the start folds only for a person who has conversations.
 *   v2.15.0 -- 2026-10-26 -- Marks on a single message (./inbox-tab/reactions.js), passed to the thread.
 *   v2.14.0 -- 2026-10-25 -- The list draws at once from this browser's last overview (./inbox-tab/overview-cache.js) and is replaced when the server answers; the mount asks for `?compact=true` (previews and agent names, not whole bodies and agent records).
 *   v2.13.0 -- 2026-10-21 -- Group chat: "New group" opens a group with its first message, the list carries the
 *     group invitations, an open group has its members strip (./inbox-tab/group-chat.js). The peer names moved to ./inbox-tab/use-peer-names.js.
 *   v2.12.0 -- 2026-10-19 -- peerAvatar(id): an agent peer's own avatar, from the owner's agents and the profile reads the name lookup already makes (no extra request), passed to the list and the thread.
 *   v2.11.0 -- 2026-10-17 -- A conversation my agent takes part in is marked read like any other: it is mine to answer.
 *   v2.10.0 -- 2026-10-08 -- A suggested reply sent as it stands carries the draft's provenance record (aiprov D17).
 *   v2.9.1 -- 2026-09-26 -- The head's ways on are the action link's Settings family, as main's og-door and og-door--quiet (Jouni's decision "Action link in Settings"): Broadcast small; Tracked responses (small until one waits), Results and List rules small soft.
 *   v2.9.0 -- 2026-09-26 -- Rebuilt on the conversation components (component plan C2): the list is
 *     ConversationList, a message the Message in a Thread, the composer the Composer's message tone;
 *     the head's ways on and marks are the kit (Loud, Action, Mark). Put back what the previous branch
 *     lost: who wrote a message and its time inside it, the composer's field over the whole width with
 *     its tools under it, each list row's kind mark, date and unread count, and the list's hovers.
 *   v2.8.0 -- 2026-09-25 -- Every one-line field is the Text field (.og-input); a place keeps only its layout (a unification: the look most tabs use).
 *   v2.7.0 -- 2026-09-25 -- Every tag is the Tag (.poster-chip and its tones, .poster-chips for a row), a unification: Jouni's decision Tag.
 *   v2.6.0 -- 2026-09-25 -- Every quiet way on is the library's action link, .poster-action, with the
 *     tone its meaning names: more for "show all" and more of a list, back, text for a plain grey
 *     word, quiet (Jouni's decisions "Action link", "Panel action", "Dismiss", "Small link", "Step
 *     button").
 *   v2.5.0 -- 2026-09-25 -- The loud action is the library's dark block, .poster-slab: the control cut
 *     where it sits in a row of controls or waits to be enabled, the danger tone for a delete that
 *     cannot be undone (Jouni's decision "Loud action").
 *   v2.4.0 -- 2026-09-13 -- Compose inbox top rules from poster.css.
 *   v2.3.0 -- 2026-09-13 -- V2: compose shared page headlines; keep measured sizes on view roots.
 *   v2.2.0 -- 2026-09-13 -- The list is in sections the server places (people, own agents, a rule's
 *     heading, the archive), each closable, with archive and restore on a row, a group and a
 *     selection (./inbox-tab/list-panel.js, ./inbox-tab/use-organize.js), and a "List rules" page
 *     under the same crumb (./inbox-tab/organize-page.js). The conversations figure leaves the archive
 *     out and a chip counts it. doBroadcast moved to ./inbox-tab/broadcast-send.js unchanged.
 *   v2.1.0 -- 2026-09-06 -- The copies of one broadcast are ONE row with the rest behind a disclosure
 *     (openFolds/toggleFold, collapsed by default). The conversations figure still counts THREADS,
 *     not rows: folding shortens the list, it does not give a person fewer conversations.
 *   v2.0.0 -- 2026-08-29 -- The poster face (design canvas "AIMEAT Viestien sivu", direction A). One title
 *     row (the crumb, Messages with its figures, the New-message slab, Broadcast and Tracked responses
 *     as doors) and the two panes under an ink rule. Broadcast, tracked responses and results are
 *     PAGES under the same crumb with a rail back, not contents swapped into the right pane. The
 *     emoji left the buttons and the row icons; every handler and loader is unchanged.
 *   v1.28.1 -- 2026-08-04 -- Fix "attachment download fails in a long-open tab": presigned attachment
 *     URLs expire after 1 h but were cached forever, so a click hit a dead token (410 → the browser's
 *     bare "Couldn't download"). useAttachmentUrlRefresh (use-thread-ux.js) re-mints entries older
 *     than the reuse window (helpers.ATTACHMENT_URL_REUSE_MS) while a thread is open.
 *   v1.28.0 -- 2026-08-03 -- Messages-view speedup: peer names seed from the overview's peerNames map
 *     (kills the ~48-request per-peer GET fan-out on mount); threads open on the newest 50 again
 *     (reverses the v1.25.0 full-history default — ~3s / ~190 requests on a 400-message thread; the
 *     thread-top pill / header toggle load the rest); a live 'messages' update fetches only the newest
 *     page and merges by id (refreshThreadDelta + helpers.mergeThreadPage).
 *   v1.27.0 -- 2026-08-01 -- Voice messages: 🎤 in the composer records a clip that travels the normal
 *     attachment path, an audio bubble plays in place, and a voice attachment can be turned into text
 *     with the owner's own key (useVoiceMessages → POST /v1/messages/:id/attachments/:attId/transcribe).
 *     Never automatic — transcription spends the owner's AI budget, so it is always a click. parkMessage
 *     and openTrackedRecord moved to helpers.js to stay under max-file-lines.
 *   v1.26.0 -- 2026-07-27 -- Failed sends toast the thrown REASON (helpers.sendFailure); the flat generic line hid every actionable attachment error.
 *   v1.25.0 -- 2026-07-21 -- Thread history is no longer capped at the newest 50: threads open showing
 *     their FULL history by default (getConversation(all)); a header "Show last 50 / all" toggle
 *     (threadAll) collapses/expands. loadThread's attachment-URL resolution extracted to
 *     helpers.resolveThreadAttachmentUrls.
 *   v1.24.0 -- 2026-07-19 -- Conversation → Notebook (📓 on the thread head next to ✨): summarize the
 *     whole thread — with its images — and park it into the Notebook for filing/enrichment. Three modes:
 *     server-side AI summary (owner's OpenRouter key, vision-aware), copy-prompt (own chat), or raw.
 *   v1.23.1 -- 2026-07-19 -- Fix "badge shows N new but the open thread never updates": a 'messages'
 *     live-update now ALWAYS reloads the open thread (dropped the isComposingInThread guard that skipped
 *     the whole reload while an editable was focused, so incoming messages stayed invisible until
 *     send/reopen). Scroll-yank-while-typing is handled in useThreadAutoScroll instead (css/use-thread-ux v1.2.0).
 *   v1.23.0 -- 2026-07-18 -- ↩ Reply on a bubble focuses the composer (`composerFocus`→Composer.focusNonce);
 *     root gets `inbox--panel` so ≤760px drops the section header for a near-full-viewport thread (css v1.4.0).
 *   v1.22.0 -- 2026-07-17 -- Reply-to with quote (↩ on a bubble quotes the message into the reply via
 *     `reply_to`; bubbles render their quoted original) + mobile thread ergonomics: the messenger shrinks
 *     above the on-screen keyboard (visualViewport → --inbox-kb), focusing the composer scrolls it into
 *     view, and a NEW message auto-scrolls the thread down once (a single jump — scrolling back up is
 *     never fought). Drops the stale ≤760px `.inbox-msgs{max-height:50vh}` cap from the old stacked layout.
 *   v1.21.0 -- 2026-07-17 -- Mobile single-pane on ≤760px: shows the list OR an open thread/composer
 *     full-width (mode!=='idle' ⇒ `.inbox-body--panel`) with a ← Back button. Desktop two-pane unchanged.
 *   v1.20.1 -- 2026-07-17 -- Fix images bleeding between messages: attachment url map keyed by `msgId::attId` (per-message ids at0/at1… repeat across messages).
 *   v1.20.0 -- 2026-07-16 -- Compose "to" field is the shared ContactPicker (contacts + directory
 *     suggestions + email resolve, valueMode 'full'); the datalist remains for the broadcast picker.
 *   v1.19.0 -- 2026-07-16 -- Mount folds the 6-request fan-out into ONE GET /v1/messages/overview
 *     (MessagesInboxService composite); interactive refreshes keep the individual loaders. Falls back to
 *     the per-endpoint loaders if the composite fails. (Phase 4 slice 1 — frontend half.)
 *   v1.18.0 -- 2026-07-13 -- Split for max-file-lines: pure helpers → ./inbox-tab/helpers.js, presentational
 *     sub-components → ./inbox-tab/components.js, and the render panels (list/thread/tracked/results) →
 *     ./inbox-tab/panels.js as prop-driven components. Behavior/hooks unchanged; InboxTab keeps all state.
 *   v1.17.0 -- 2026-07-12 -- Owner-aggregation: the list also shows conversations one of the owner's OWN
 *     agents had with external people (tagged `viaAgent`, labelled "via <agent>"), opened READ-ONLY (no
 *     composer/receipt) via GET conversations/:id?agent=<gaii>.
 *   v1.16.0 -- 2026-07-12 -- Peer display names (TARGET-031 part A): thread head / list / group headers /
 *     requests show "display name (handle)" — "Kalle (kkk)" — resolved once per peer (agents via
 *     /v1/agents/:gaii, humans via /v1/ghii/:ghii) and cached; federated peers keep the bare handle.
 *   v1.15.0 -- 2026-07-12 -- Reply with AI (TARGET-031): ✨ on the thread head + each bubble hands the
 *     conversation/message to the user's own AI chat (COPY prompt or MCP mode); prompts in /js/services/messages-ai-prompts.js.
 *   v1.14.0 -- 2026-06-23 -- Per-message 📓 action parks a message straight into the notebook for later
 *     processing (instant copy via parkMessageToNotebook — keeps the source link + reply intent; no AI step).
 *   v1.13.0 -- 2026-06-23 -- Agent capabilities in chat: (A) a peer agent's `chat.commands` render as
 *     fill-in command chips above the composer; (B) a 📅 schedule panel for the human's OWN agents (recurring agent_task).
 *   v1.12.1 -- 2026-06-23 -- Operator broadcast audience is now a select: All node users OR All federation
 *     users (genesis operator → every owner across the federation; delegated per-peer fan-out server-side).
 *   v1.12.0 -- 2026-06-23 -- Operator broadcast: an operator sees an "📣 All node users" audience in the
 *     broadcast compose (sends audience:'node-users', gated operator-only server-side) — e.g. a node-wide
 *     announcement. Announcement read stats are in the existing Results view (delivered/read per recipient).
 *   v1.11.0 -- 2026-06-23 -- Inbox-links: the tab reads ?to=<id[,id]>&subject= on mount and opens a
 *     prefilled compose (single) or broadcast (multiple), then clears the URL. Pairs with the reusable
 *     <InboxLink> component (mailto-style one-click DM), wired into the agent profile.
 *   v1.10.0 -- 2026-06-23 -- Drafts: the composer auto-saves its text (debounced) to localStorage keyed by
 *     conversation (or `new`), restoring it when you reopen the thread/compose so an in-progress message
 *     isn't lost when switching threads; cleared on send. A suggested reply (Tracked Response) still wins.
 *   v1.9.0 -- 2026-06-23 -- Polls: the broadcast compose gains a Message/Poll toggle + a PollBuilder
 *     (questions, options, multi/Other/required) that fans out an interactive AskUserQuestion to the
 *     audience; a Results view aggregates per-option tallies + delivered/read/answered counts. Sent
 *     broadcasts are tracked in localStorage so results stay re-accessible (📊 Results).
 *   v1.8.1 -- 2026-06-23 -- Perf: cache resolved attachment URLs per conversation so a refresh / new
 *     message only fetches not-yet-resolved attachments (was re-downloading every image — hundreds of MB).
 *   v1.8.0 -- 2026-06-23 -- Send-to-many (broadcast): a 📢 Broadcast compose with a recipient-chip picker
 *     (+ Share Group audience) and a mode toggle — Message (repliable) vs Announcement (read-only). An
 *     announcement thread hides the reply composer for the recipient.
 *   v1.7.4 -- 2026-06-23 -- Recipient suggestions when composing: the "to" field autocompletes (datalist)
 *     with your own agents (GAIIs, labelled) + everyone you have a thread with — no retyping long GAIIs.
 *   v1.7.3 -- 2026-06-23 -- Show an AGENT's own presence dot on its nested conversation row (connected =
 *     available, recently-seen = away, else offline); the owner group header still shows the human's.
 *   v1.7.2 -- 2026-06-23 -- Delivery ticks distinguish delivered (✓✓ grey) / read (✓✓ coloured) / sent (✓)
 *     / queued (clock) — previously delivered looked identical to sent (agent DMs never send a read receipt).
 *   v1.7.1 -- 2026-06-23 -- Fix thread-splitting: a reply in an open thread now pins to that
 *     conversationId. Without it, replying in a SUBJECT thread fell back to the default per-pair thread,
 *     so the reply spawned a brand-new thread named after the agent (e.g. "concierge") and the subject
 *     thread was abandoned.
 *   v1.7.0 -- 2026-06-23 -- Interactive messages (federated AskUserQuestion): a question message renders
 *     inline as a form (radio/checkbox + "Other" + Submit, gated on required); submitting sends a normal
 *     reply carrying a human-readable summary + machine-readable `interactive.answers`. Answered questions
 *     show a read-only summary. (InteractiveForm/InteractiveAnswered + submitInteractiveAnswers.)
 *   v1.6.2 -- 2026-06-21 -- Fix live-update request storm: the SSE payload's `domains` is a Set, but
 *     the handler tested `Array.isArray(domains)` (always false) so the domain filter never matched and
 *     the inbox re-fetched its whole state on EVERY change (memory/organism/task churn from dozens of
 *     agents). Now branch on the Set: 'messages' → full refresh, 'agent-messages' → tracked-responses
 *     only (1 request, not 5).
 *   v1.6.1 -- 2026-06-21 -- Approve-mode fixes: the "reply ready" suggestion now renders as a dashed
 *     draft bubble (Open record · Reject · Approve & edit) and "Approve & edit" actually seeds the
 *     composer (the rich editor was initialising empty). Single header badge (no confusing double "1"),
 *     a record link to jump to the watched workspace record, cancel shows real errors + removes the row
 *     immediately, and SSE refreshes are debounced to stop the tracked-list flicker on multi-node nodes.
 *   v1.6.0 -- 2026-06-21 -- TrackResponseModal extracted to ./track-response-modal.js (shared with the
 *     Notebook) + a "park to notebook for later" action (keeps the message's source link + reply intent).
 *   v1.5.0 -- 2026-06-21 -- Track-a-response now forms the INTENT with AI (notebook classifier picks
 *     the organism/workspace + title/content; no AI key → feature disabled, no static guessing) and
 *     writes the record through the proper workspace draft→publish flow (real record type from the
 *     workspace manifest, schema-aware value, activity + publish gate) instead of a raw memory write.
 *   v1.4.1 -- 2026-06-21 -- Tracked Response UX: per-message "tracked" badge + state on the 🔗 action
 *     (clicking an already-tracked message surfaces it instead of duplicating); a "Tracked responses"
 *     dashboard (open / approve-now / cancel, with state badges); create-modal spinner + disabled
 *     buttons (and no close) while creating.
 *   v1.4.0 -- 2026-06-21 -- Two-tier message follow-up: ⭐ Important flag (Tier 1) + "Track a response"
 *     (Tier 2 — materialize a workspace record + bind a Tracked Response that replies when the work is
 *     done) + an approve-mode banner that pre-fills the composer with the suggested reply.
 *   v1.3.0 -- 2026-06-19 -- Show a presence dot next to peers (request rows, conversation list,
 *     thread header) via the shared <PresenceDot>.
 *   v1.2.0 -- 2026-06-16 -- Composer upgraded to the shared Toast UI editor (parity with the
 *     workspace document editor) + markdown-preview fallback.
 *   v1.1.0 -- 2026-06-16 -- Redesigned as a proper messenger (avatars, bubbles, ticks, dividers).
 *   v1.0.0 -- 2026-06-16 -- Initial creation for user-to-user messaging (layer 5).
 *   v1.3.1 -- 2026-06-19 -- JSDoc type annotations for frontend type-checking
 */
import { h } from 'preact';
import { useState, useEffect, useCallback, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import * as messages from '/js/services/messages.js';
import * as tracked from '/js/services/tracked-responses.js';
import * as agentsSvc from '/js/services/agents.js';
import { apiGet } from '/js/api.js';
import { getSession } from '/js/services/auth.js';
import { TrackResponseModal } from './track-response-modal.js';
import { usePeerNames } from './inbox-tab/use-peer-names.js';
import { readCachedOverview, saveCachedOverview } from './inbox-tab/overview-cache.js';
import { useMessageReactions } from './inbox-tab/reactions.js';
import { useGroupChat, GroupComposePane, GroupInvitations } from './inbox-tab/group-chat.js';
import { isAgentPeer, buildAnswerSummary, resolveThreadAttachmentUrls, sendFailure, openTrackedRecord, buildContactOptions, mergeThreadPage } from './inbox-tab/helpers.js';
import { MarkdownViewer, ReplyWithAiPopover, ConversationToNotebookPopover } from './inbox-tab/components.js';
import { Composer } from '/components/Composer.js';
import { Action, Actions, Loud, Icon, Chevron } from '/components/Action.js';
import { CardMenu } from '/components/CardMenu.js';
import { SettingsPage } from '/components/SettingsPage.js';
import { PageStart } from '/components/PageStart.js';
import { TextField } from '/components/TextField.js';
import { Panes, Pane, PaneHead, PaneFields } from '/components/ConversationPane.js';
import { Mark } from '/components/Mark.js';
import { buildConversationReplyProps, buildMessageReplyProps, buildConversationNotebookProps } from './inbox-tab/ai-actions.js';
import { ThreadPanel, TrackedPanel, ResultsPanel, renderBroadcastForm } from './inbox-tab/panels.js';
import { ListPanel } from './inbox-tab/list-panel.js';
import { useListWidth, useNarrow, markRows } from './inbox-tab/list-width.js';
import { MessageNotifications } from './inbox-tab/notify-settings.js';
import { ConversationMarks } from '/components/ConversationList.js';
import { usePageIdentity, ENVELOPE_ICON } from '/js/page-identity.js';
import { OrganizePage } from './inbox-tab/organize-page.js';
import { useInboxOrganize } from './inbox-tab/use-organize.js';
import { broadcastSend } from './inbox-tab/broadcast-send.js';
import { useThreadAutoScroll, useMobileComposerKeyboard, useLinkPreviewToggle, useAttachmentUrlRefresh, useRecentBroadcasts } from './inbox-tab/use-thread-ux.js';
import { useVoiceMessages } from './inbox-tab/use-voice.js';
import { ContactPicker } from '/components/ContactPicker.js';
import { useConfirm } from '/components/Modal.js';
import { messageActions } from './inbox-tab/message-actions.js';
import { readAddress, showAddress, findConversation, pointAtMessage } from './inbox-tab/address.js';
import { swallowed } from '/js/swallowed.js';

export default function InboxTab({ showToast }) {
  // The list's three widths on a wide screen (./inbox-tab/list-width.js).
  const listWidth = useListWidth();
  // The browser tab says Messages and shows an envelope while this page is open.
  usePageIdentity(`${t('profile.tabs.inbox')} — AIMEAT`, ENVELOPE_ICON);
  const [notifyOpen, setNotifyOpen] = useState(false);
  // What the list shows: all, to answer, unread or the archive (list-panel.js FILTERS).
  const [listFilter, setListFilter] = useState('all');
  // A phone: the head keeps the title and More, and New message floats (inbox-poster.css, ≤760px).
  const narrow = useNarrow();
  const [requests, setRequests] = useState([]);
  const [conversations, setConversations] = useState([]);
  // The lists were read once (the saved overview, the server's or the four lists): until then the start stays folded.
  const [listsKnown, setListsKnown] = useState(false);
  // Which broadcast rows the person has opened up. Collapsed is the default and the point: the server
  // hands twenty copies of one announcement down as one row, and this is per-viewer, per-visit state
  // about what they wanted to look inside — nothing worth persisting.
  const [openFolds, setOpenFolds] = useState({});
  const toggleFold = useCallback((id) => setOpenFolds(s => ({ ...s, [id]: !s[id] })), []);
  const [activeConv, setActiveConv] = useState(null);     // { conversationId, peerGhii }
  // What a link asked to open (?conversation=&message=, or a notice's #inbox/<id>), read once at the first
  // draw (./inbox-tab/address.js), and whether it named a conversation the person's list does not hold.
  const addressRef = useRef(undefined); if (addressRef.current === undefined) addressRef.current = readAddress();
  const [linkMissing, setLinkMissing] = useState(false);
  // Mirrored into a ref so []-memoized callbacks (transcribeVoice) can reload the OPEN thread
  // without taking activeConv as a dependency and being rebuilt on every thread switch.
  const activeConvRef = useRef(null); activeConvRef.current = activeConv;
  const [thread, setThread] = useState([]);
  // The delete on a bubble is the one action here with no undo, so it goes through the shared
  // confirm rather than a window.confirm: same dialog, same danger styling, as every other delete.
  const { confirm, ConfirmUI } = useConfirm();
  const [urlMap, setUrlMap] = useState({});
  const { showLinkPreviews, toggleLinkPreviews } = useLinkPreviewToggle(); const [mdViewer, setMdViewer] = useState(null); // link-preview toggle (persisted) + markdown viewer state
  const [aiReply, setAiReply] = useState(null);           // { title, build } — Reply with AI popover (TARGET-031)
  const [nbConv, setNbConv] = useState(null);             // { title, promptText, runServerSummary, parkConversation } — Conversation → Notebook popover
  const [composeSubject, setComposeSubject] = useState(''); // optional subject → opens a new topic thread
  const [mode, setMode] = useState('idle');               // 'idle' | 'compose' | 'thread'
  const [to, setTo] = useState('');
  const [myAgents, setMyAgents] = useState([]);           // the owner's own agents (recipient suggestions)
  const [bcRecipients, setBcRecipients] = useState([]);   // broadcast: selected recipient ids
  const [bcInput, setBcInput] = useState('');             // broadcast: add-recipient field
  const [bcMode, setBcMode] = useState('broadcast');      // broadcast: 'broadcast' | 'announcement'
  const [bcGroupId, setBcGroupId] = useState('');         // broadcast: optional Share Group audience
  const [bcType, setBcType] = useState('message');        // broadcast content: 'message' | 'poll'
  const [bcQuestions, setBcQuestions] = useState([]);     // poll: the questions being built
  const [bcAudience, setBcAudience] = useState('');       // broadcast: '' | 'node-users' | 'federation-users' (operator)
  const isOperator = (getSession()?.roles || []).includes('operator');
  const [myGroups, setMyGroups] = useState([]);           // the owner's Share Groups (audiences)
  const [resultsId, setResultsId] = useState(null);       // broadcast id whose results are shown
  const [results, setResults] = useState(null);           // fetched broadcast results
  const { recentBroadcasts, trackBroadcast } = useRecentBroadcasts(); // localStorage-tracked sent broadcasts
  const [sending, setSending] = useState(false);
  const [important, setImportant] = useState(new Set());  // message ids flagged important (Tier 1)
  const [trackedList, setTrackedList] = useState([]);     // active Tracked Responses (Tier 2)
  const [trackMsg, setTrackMsg] = useState(null);         // message being tracked (opens modal)
  const [replyQuote, setReplyQuote] = useState(null);     // message being quoted-replied to (↩)
  const [composerFocus, setComposerFocus] = useState(0);  // bump → focus the composer (e.g. after ↩ Reply)
  const [draftPrefill, setDraftPrefill] = useState('');   // suggested reply / filled command seeded into the composer
  const [prefillNonce, setPrefillNonce] = useState(0);    // bump to force a composer remount on each insert
  const [agentCommands, setAgentCommands] = useState(null); // peer agent's chat.commands (Phase A)
  const [cmdFill, setCmdFill] = useState(null);           // a command being filled in (param form)
  const [schedOpen, setSchedOpen] = useState(false);      // schedule panel open (own agent, Phase B)
  const [replyingTrId, setReplyingTrId] = useState(null); // contract id whose approved reply is being sent
  const [draftProvenance, setDraftProvenance] = useState(null); // { body, id }: the suggested reply's record, attached when sent unchanged
  const [awaitingDrafts, setAwaitingDrafts] = useState({}); // tr.id → suggested reply body (for the bubble)
  const msgsRef = useRef(null);
  // Resolved attachment URLs cached per conversation, so a refresh / new message reuses them instead of
  // re-resolving (re-downloading) every image. { convId, map: { attachmentId → presignedUrl } }.
  const urlCacheRef = useRef({ convId: null, map: {} });
  // Ids the user just cancelled — kept so a stale re-fetch (replica lag on a multi-node node) can't
  // re-add a row the user already dismissed until the cancel has propagated.
  const dismissedRef = useRef(new Set());
  // Group chat (./inbox-tab/group-chat.js): invitations, the open group's members, opening one. The
  // callbacks are wrapped because they are declared further down.
  const group = useGroupChat({ showToast, confirm, activeConv, loadLists: () => loadLists(), openConversation: (c) => openConversation(c), goIdle: () => goIdle(), peerDisplay: (id) => peerDisplay(id) });
  const { peerNames, setPeerNames, peerNamesRef, setPeerAvatars, peerDisplay, peerAvatar } = usePeerNames({ conversations, requests, activeConv, myAgents, extraIds: group.ids });

  const loadLists = useCallback(async () => {
    const [reqs, convs, impIds, trs] = await Promise.all([
      messages.listRequests().catch(err => { swallowed('inbox-tab: isOperator', err); return []; }),
      messages.listConversations().catch(err => { swallowed('inbox-tab: isOperator', err); return []; }),
      tracked.listImportantMessageIds().catch(err => { swallowed('inbox-tab: isOperator', err); return []; }),
      tracked.listTrackedResponses().catch(err => { swallowed('inbox-tab: isOperator', err); return []; }),
    ]);
    setRequests(reqs);
    setConversations(convs);
    setListsKnown(true);
    setImportant(new Set(impIds));
    setTrackedList(trs.filter(tr => tr.state !== 'cancelled' && !dismissedRef.current.has(tr.id)));
  }, []);
  // Sections closed, selection, archive and the "List rules" page (./inbox-tab/use-organize.js).
  const org = useInboxOrganize({ showToast, loadLists, pageOpen: mode === 'organize' });

  // Inbox mount: ONE composite call (GET /v1/messages/overview) seeds all six sections — requests +
  // conversations + important flags + tracked responses + the owner's agents + share groups — instead of
  // the 6-request fan-out. Interactive refreshes (live-update, post-send) keep using loadLists (the 4
  // lists); a composite failure falls back to the individual loaders so the inbox still populates.
  // applyOverview puts one overview into the page's state: the browser's saved copy at mount, then the server's answer.
  const applyOverview = useCallback((d) => {
    // Seed the peer display-name cache from the composite BEFORE the lists render — the resolvePeerNames
    // effect then finds every id present and fetches nothing (was ~48 profile GETs per mount). '' entries
    // are kept: "looked up, not resolvable here" (federated peer) → handle fallback, no re-fetch.
    // The server's names and pictures win over the saved copy's, which is all that can be there before.
    if (d.peerNames && typeof d.peerNames === 'object') {
      peerNamesRef.current = { ...peerNamesRef.current, ...d.peerNames };
      setPeerNames({ ...peerNamesRef.current });
    }
    if (d.peerAvatars && typeof d.peerAvatars === 'object') setPeerAvatars(p => ({ ...p, ...d.peerAvatars }));
    setRequests(d.requests || []);
    setConversations(d.conversations || []);
    setListsKnown(true);
    setImportant(new Set(d.important || []));
    setTrackedList((d.tracked || []).filter(tr => tr.state !== 'cancelled' && !dismissedRef.current.has(tr.id)));
    setMyAgents(d.agents || []);
    setMyGroups(d.groups || []);
  }, [peerNamesRef, setPeerNames, setPeerAvatars]);

  const loadOverview = useCallback(async () => {
    const r = await apiGet('/v1/messages/overview?compact=true').catch(err => { swallowed('inbox-tab: isOperator', err); return null; });
    const d = r?.data;
    if (!d) {
      loadLists();
      agentsSvc.listAgents().then(a => setMyAgents(a || [])).catch(err => { swallowed('inbox-tab: isOperator', err); });
      apiGet('/v1/groups').then(gr => setMyGroups(gr?.data?.groups || [])).catch(err => { swallowed('inbox-tab: isOperator', err); });
      return;
    }
    saveCachedOverview(d);
    applyOverview(d);
  }, [loadLists, applyOverview]);

  // Cheap, single-request refresh of ONLY the Tracked Responses list. Used for 'agent-messages'
  // live events: on a busy node 40+ agents emit agent-message changes every second, and those only
  // affect tracked responses — reloading the whole inbox (conversations + flags + open thread +
  // requests = 5 requests) on each is the request storm. Direct-message changes ('messages') still
  // do the full refresh below.
  const loadTrackedOnly = useCallback(async () => {
    const trs = await tracked.listTrackedResponses().catch(err => { swallowed('inbox-tab: isOperator', err); return []; });
    setTrackedList(trs.filter(tr => tr.state !== 'cancelled' && !dismissedRef.current.has(tr.id)));
  }, []);

  // Tracked Responses for the open conversation that are awaiting the owner's approval to reply.
  const awaitingForConv = activeConv
    ? trackedList.filter(tr => tr.state === 'awaiting-approval' && tr.source?.conversationId === activeConv.conversationId)
    : [];

  // Map each message id → its Tracked Response (so a message shows its tracking state + we don't
  // double-create). Prefer an active contract over a finished (replied) one for the same message.
  const trackedByMsg = {};
  for (const tr of trackedList) {
    const mid = tr.source?.messageId;
    if (!mid) continue;
    const cur = trackedByMsg[mid];
    if (!cur || (cur.state === 'replied' && tr.state !== 'replied')) trackedByMsg[mid] = tr;
  }
  const awaitingCount = trackedList.filter(tr => tr.state === 'awaiting-approval').length;
  // A replied contract is DONE — drop it from the active dashboard + counts (the message keeps its
  // "Replied" badge as the record). A small footer notes how many were completed.
  const activeTracked = trackedList.filter(tr => tr.state !== 'replied');
  const doneCount = trackedList.length - activeTracked.length;

  // The five things a person does TO one message or one tracked response. Extracted to
  // ./inbox-tab/message-actions.js when this file passed the 800-line ceiling; the bodies are
  // unchanged and the closure they read became this argument.
  const { onTrackMsg, onParkMsg, onDeleteMsg, cancelTracked, toggleImportant } = messageActions({
    trackedByMsg, important, dismissedRef,
    showToast, confirm,
    setMode, setTrackMsg, setThread, setTrackedList, setImportant,
    loadLists,
  });

  const startSuggestedReply = async (tr) => {
    const d = await tracked.getTrackedResponseDraft(tr.id).catch(err => { swallowed('inbox-tab: startSuggestedReply', err); return null; });
    setDraftPrefill(d?.draft?.body || awaitingDrafts[tr.id] || '');
    setReplyingTrId(tr.id);
    setDraftProvenance(d?.draft?.aiProvenanceId ? { body: String(d.draft.body || '').trim(), id: d.draft.aiProvenanceId } : null);
  };

  // Jump to the workspace record this tracked response watches (straight to the bug it is about).
  const openRecord = (tr) => openTrackedRecord(tr, showToast);

  // Fetch the suggested-reply body for each awaiting contract in the open conversation (for the bubble).
  const awaitingIds = awaitingForConv.map(t => t.id).join(',');
  useEffect(() => {
    if (!awaitingForConv.length) { setAwaitingDrafts({}); return undefined; }
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(awaitingForConv.map(async tr => {
        const d = await tracked.getTrackedResponseDraft(tr.id).catch(err => { swallowed('inbox-tab', err); return null; });
        return [tr.id, d?.draft?.body || ''];
      }));
      if (!cancelled) setAwaitingDrafts(Object.fromEntries(entries));
    })();
    return () => { cancelled = true; };
    // `awaitingIds` is the stable join of awaitingForConv ids — the intended trigger. Depending on the
    // array itself (new identity every render) would re-fetch every draft on each render and loop via
    // setAwaitingDrafts.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [awaitingIds]);

  // markRead=true ONLY on explicit open — the read receipt itself emits a 'messages' change → SSE →
  // refresh, so marking read on every live refresh would self-sustain a request loop.
  // "Show all vs newest 50": defaults to the NEWEST 50 (one page request) — a 400-message full-history
  // open cost ~3s / ~190 requests. Full history = thread-top pill or header toggle; re-defaults on open.
  const [threadAll, setThreadAll] = useState(false);
  const threadAllRef = useRef(false); threadAllRef.current = threadAll;
  const loadThread = useCallback(async (conv, markRead = false) => {
    if (!conv) return;
    // threadAllRef: false = newest 50 (fast default); true = the FULL history (header "All messages" toggle).
    const msgs = (await messages.getConversation(conv.conversationId, conv.viaAgent, threadAllRef.current).catch(err => { swallowed('inbox-tab: msgs', err); return []; })).slice().reverse();
    setThread(msgs);
    // Reuse already-resolved attachment URLs for the same conversation (a refresh must not re-download
    // every image); a different conversation starts a fresh cache.
    const cache = await resolveThreadAttachmentUrls(msgs, conv.conversationId, urlCacheRef.current, messages.attachmentUrl);
    urlCacheRef.current = cache;
    setUrlMap(cache.map);
    // A conversation my agent takes part in is mine to read and answer too (2026-10-17): marking it read
    // marks the copies in MY mailbox, which is where the other side's replies to my agent land.
    if (markRead) await messages.markConversationRead(conv.conversationId).catch(err => { swallowed('inbox-tab: msgs', err); });
    return msgs;
  }, []);
  // Side effects OUTSIDE the state updater — Preact may re-invoke an updater (loadThread inside it double-fetched).
  const toggleThreadAll = () => {
    const nv = !threadAllRef.current;
    threadAllRef.current = nv; setThreadAll(nv);
    if (activeConv) loadThread(activeConv);
  };

  // Live (SSE) refresh of the OPEN thread: fetch only the NEWEST page and merge (helpers.mergeThreadPage)
  // instead of re-walking the whole history; the attachment-URL cache means only new attachments fetch.
  const threadRef = useRef([]); threadRef.current = thread;
  const refreshThreadDelta = useCallback(async (conv) => {
    if (!conv) return;
    const newest = (await messages.getConversation(conv.conversationId, conv.viaAgent, false).catch(err => { swallowed('inbox-tab: delta', err); return []; })).slice().reverse();
    if (!newest.length) return;
    if (activeConvRef.current?.conversationId !== conv.conversationId) return;   // user switched threads mid-fetch
    const merged = mergeThreadPage(threadRef.current, newest);
    setThread(merged);
    const cache = await resolveThreadAttachmentUrls(merged, conv.conversationId, urlCacheRef.current, messages.attachmentUrl);
    urlCacheRef.current = cache;
    setUrlMap(cache.map);
  }, []);

  // While a thread is open, re-mint presigned attachment URLs before their 1 h token expires —
  // otherwise a download click in a long-open tab hits a dead token ("Couldn't download").
  useAttachmentUrlRefresh(activeConv, activeConvRef, threadRef, urlCacheRef, setUrlMap);

  // Voice messages: can this owner transcribe, how long may a recording run, and the call that does it.
  const { canTranscribe, voiceMaxSeconds, transcribeVoice } = useVoiceMessages(loadThread, activeConvRef);
  // Marks on a single message: the person's palette and the press that gives or takes one back.
  const reactions = useMessageReactions({ setThread, showToast });

  // Mount: one composite call seeds all six sections (requests/conversations/important/tracked/agents/groups).
  // The saved copy first, so the list is on screen before the server answers.
  useEffect(() => { const saved = readCachedOverview(); if (saved) applyOverview(saved); loadOverview(); }, [loadOverview, applyOverview]);

  // Phase A: when the active thread is with an AGENT, read its public `chat.commands` so the composer can
  // offer fill-in command chips. Absent/empty key → no chips (graceful). Reset per-thread UI on switch.
  const activePeer = activeConv?.peerGhii;
  useEffect(() => {
    setAgentCommands(null); setCmdFill(null); setSchedOpen(false);
    if (!activePeer || !isAgentPeer(activePeer)) return;
    let cancelled = false;
    apiGet(`/v1/memory/${encodeURIComponent(activePeer)}/${encodeURIComponent('chat.commands')}`)
      .then(r => {
        const val = r?.data?.value;
        const cmds = val && Array.isArray(val.commands) ? val.commands.filter(c => c && c.id) : [];
        if (!cancelled && cmds.length) setAgentCommands(cmds);
      })
      .catch(err => { swallowed('inbox-tab: toggleThreadAll', err); });
    return () => { cancelled = true; };
  }, [activePeer]);

  const openResults = async (id) => {
    setMode('results'); setResultsId(id); setResults(null); setActiveConv(null);
    setResults(await messages.getBroadcastResults(id).catch(err => { swallowed('inbox-tab', err); return null; }));
  };

  // Inbox-link (mailto-style): /v1/profile?tab=messages&to=<id>[,<id>]&subject=<s> opens a prefilled
  // compose (single recipient) or broadcast (multiple). Cleared from the URL so a refresh doesn't re-open.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const toParam = (params.get('to') || '').trim();
    if (!toParam) return;
    const recips = toParam.split(',').map(s => s.trim()).filter(Boolean);
    const subject = params.get('subject') || '';
    if (recips.length > 1) {
      setMode('broadcast'); setActiveConv(null); setBcRecipients(recips); setBcMode('broadcast'); setBcType('message'); setBcGroupId('');
    } else {
      setMode('compose'); setActiveConv(null); setTo(recips[0]); setComposeSubject(subject);
    }
    try { window.history.replaceState({}, '', '/v1/profile?tab=messages'); } catch (err) { swallowed('inbox-tab: toParam', err); }
  }, []);

  const contactOptions = buildContactOptions(myAgents, conversations);

  // A 'messages' live-update ALWAYS refreshes the open thread (delta merge) so incoming messages render
  // immediately, even mid-typing — skipping it while an editable was focused left new messages invisible
  // until send/reopen. Scroll/caret protection lives in useThreadAutoScroll, not here.
  const liveRef = useRef(null);
  liveRef.current = () => { loadLists(); if (activeConv) refreshThreadDelta(activeConv); };
  // Selective live refresh. `e.detail.domains` is a Set<string> (or null = "everything changed", e.g. a
  // reconnect catch-up) — a Set, NOT an Array (an earlier Array.isArray check never matched → refresh on
  // every change → request storm). 'messages' → full refresh (lists + open-thread delta);
  // 'agent-messages' → only the tracked-responses list. Everything else ignored; bursts coalesce, and
  // any 'messages' event in the window wins the full refresh.
  const liveTimerRef = useRef(null);
  const pendingFullRef = useRef(false);
  useEffect(() => {
    const handler = (e) => {
      const domains = e?.detail?.domains;                  // Set<string> | null
      const full = !domains || domains.has('messages');         // direct-message change
      const agentOnly = !domains || domains.has('agent-messages'); // agent activity → tracked only
      if (!full && !agentOnly) return;                     // not for us
      if (full) pendingFullRef.current = true;
      if (liveTimerRef.current) return;                    // coalesce a burst into one refresh
      liveTimerRef.current = setTimeout(() => {
        liveTimerRef.current = null;
        if (pendingFullRef.current) { pendingFullRef.current = false; liveRef.current?.(); }
        else loadTrackedOnly();
      }, 700);
    };
    window.addEventListener('aimeat-live-update', handler);
    return () => { window.removeEventListener('aimeat-live-update', handler); if (liveTimerRef.current) clearTimeout(liveTimerRef.current); };
  }, [loadTrackedOnly]);

  // Auto-scroll (open / near-bottom follow / one-time jump on a NEW message) + mobile keyboard
  // ergonomics (--inbox-kb + composer focus scroll) — extracted to ./inbox-tab/use-thread-ux.js.
  useThreadAutoScroll(msgsRef, mode, thread, activeConv);
  useMobileComposerKeyboard(mode);

  const openConversation = async (conv) => {
    setActiveConv(conv); setMode('thread');
    setThreadAll(false); threadAllRef.current = false;   // each thread opens on its newest 50 (full history = one click)
    setDraftPrefill(''); setReplyingTrId(null); setReplyQuote(null);   // don't leak a suggested reply / quote across threads
    setLinkMissing(false);
    const msgs = await loadThread(conv, true);    // mark read only on explicit open (avoids a refresh loop)
    loadLists();
    return msgs || [];
  };

  // A link to one conversation opens it as a press on its row does, marking it read the same way; a link
  // to one message then points at it, from the whole history when it is older than the newest page. An
  // id the person's own list does not hold (unknown, or another person's) shows one plain line, and the
  // server is never asked about it. A contact request lands on the list, where it is answered.
  const openAddressed = async ({ conversationId, messageId, fromRequest }) => {
    const convs = await messages.listConversations().catch(err => { swallowed('inbox-tab: address', err); return []; });
    const conv = findConversation(convs, conversationId);
    if (conv) {
      // The list shows the open conversation's row: the archive for an archived one, else not the archive.
      setListFilter(f => (conv.section === 'archive' ? 'archived' : (f === 'archived' ? 'all' : f)));
      let msgs = await openConversation(conv);
      if (messageId && !msgs.some(m => m.id === messageId)) {
        threadAllRef.current = true; setThreadAll(true);
        msgs = (await loadThread(conv)) || [];
      }
      if (messageId && msgs.some(m => m.id === messageId)) setTimeout(() => pointAtMessage(messageId), 300);
      return;
    }
    const reqs = await messages.listRequests().catch(err => { swallowed('inbox-tab: address', err); return []; });
    if (fromRequest || reqs.some(r => r.conversationId === conversationId)) { await loadLists(); return; }
    setLinkMissing(true);
  };
  // The address bar names the open conversation, so the address a person copies is the one a tool gives.
  const openConvId = mode === 'thread' && activeConv ? activeConv.conversationId : null;
  useEffect(() => { showAddress(openConvId); }, [openConvId]);
  useEffect(() => { if (mode !== 'idle') setLinkMissing(false); }, [mode]);
  // Peer display names and agent avatars: usePeerNames (./inbox-tab/use-peer-names.js), called above.

  // Thread-head AI actions — Reply with AI (TARGET-031) and Conversation → Notebook (summarize the whole
  // thread + images, park it for filing/enrichment). Config assembly lives in ./inbox-tab/ai-actions.js.
  const openConversationAi = () => { if (activeConv) setAiReply(buildConversationReplyProps({ activeConv, thread, peerName: peerNames[activeConv.peerGhii], peerDisplayName: peerDisplay(activeConv.peerGhii) })); };
  const openMessageAi = (msg) => { if (activeConv) setAiReply(buildMessageReplyProps({ activeConv, msg, peerName: peerNames[activeConv.peerGhii] })); };
  const openConversationNotebook = () => { if (activeConv) setNbConv(buildConversationNotebookProps({ activeConv, thread, urlMap, peerName: peerNames[activeConv.peerGhii], title: `${t('inbox.notebook.toNotebook')} — ${peerDisplay(activeConv.peerGhii)}` })); };

  // ↩ Reply on a bubble: pin the quote AND focus the composer (bump a nonce the Composer watches). Kept
  // separate from the raw setter so cancelling the quote (✕) doesn't re-pop the keyboard.
  const startQuoteReply = useCallback((msg) => { setReplyQuote(msg); setComposerFocus(n => n + 1); }, []);

  const startCompose = () => { setMode('compose'); setActiveConv(null); setTo(''); setComposeSubject(''); };
  const startGroup = () => { setMode('group'); setActiveConv(null); };
  const startBroadcast = () => { setMode('broadcast'); setActiveConv(null); setBcRecipients([]); setBcInput(''); setBcMode('broadcast'); setBcGroupId(''); setBcType('message'); setBcQuestions([]); setBcAudience(''); };
  const addBcRecipient = (id) => {
    const v = (id ?? bcInput).trim();
    if (v && !bcRecipients.includes(v)) setBcRecipients([...bcRecipients, v]);
    setBcInput('');
  };
  const removeBcRecipient = (id) => setBcRecipients(bcRecipients.filter(r => r !== id));

  // Send one message to many: explicit recipients and/or a Share Group audience. doBroadcast is the
  // Composer's onSend for the broadcast panel (./inbox-tab/broadcast-send.js).
  const doBroadcast = broadcastSend({
    sending, setSending, bcRecipients, bcGroupId, bcAudience, bcType, bcQuestions, bcMode,
    showToast, trackBroadcast, loadLists, openResults, setMode,
  });

  // Open the conversation for a tracked response, then (for awaiting-approval) seed the suggested reply.
  const openTracked = async (tr) => {
    if (!tr.source?.conversationId) return;
    await openConversation({ conversationId: tr.source.conversationId, peerGhii: tr.source.peerGhii });
    if (tr.state === 'awaiting-approval') await startSuggestedReply(tr);
  };

  // Open a specific thread from a notification deep-link (sessionStorage hint set by the bell).
  // 'requests' lands on the inbox list; 'req:<id>' (a "wants to message you" request notif) opens the
  // thread once accepted, else falls back to the list (sender still pending accept/block).
  // Without a hint, the address: the link read at the first draw, or, when a link inside the page
  // changed the address later, the address now; one already open is left as it is.
  const consumeDeepLink = useCallback(async () => {
    let target = null;
    try { target = sessionStorage.getItem('aimeat.inbox.open'); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
    if (!target) {
      const asked = addressRef.current || readAddress();
      addressRef.current = null;
      if (asked && (asked.messageId || asked.conversationId !== activeConvRef.current?.conversationId)) await openAddressed(asked);
      return;
    }
    try { sessionStorage.removeItem('aimeat.inbox.open'); } catch { /* noop */ }   // eslint-disable-line aimeat/no-silent-catch -- noop
    if (target === 'requests') { await loadLists(); return; }
    const fromRequest = target.startsWith('req:'); if (fromRequest) target = target.slice(4);
    const convs = await messages.listConversations().catch(err => { swallowed('inbox-tab', err); return []; });
    const conv = findConversation(convs, target);
    if (conv) openConversation(conv); else if (fromRequest) await loadLists();
    // openConversation uses only stable setters/refs (no stale-closure risk); keeping it out of deps
    // keeps consumeDeepLink stable (loadLists is a []-useCallback) so the two effects below don't re-run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [loadLists]);
  useEffect(() => { consumeDeepLink(); }, [consumeDeepLink]);
  useEffect(() => {
    const handler = (e) => { if (!e.detail?.tabId || e.detail.tabId === 'messages') consumeDeepLink(); };
    // A plain link inside the page (the SPA shell's aimeat-navigated) and Back change the address alone.
    const onAddress = () => { if (new URLSearchParams(window.location.search).get('tab') === 'messages') consumeDeepLink(); };
    window.addEventListener('aimeat-open-tab', handler);
    window.addEventListener('aimeat-navigated', onAddress);
    window.addEventListener('popstate', onAddress);
    return () => {
      window.removeEventListener('aimeat-open-tab', handler);
      window.removeEventListener('aimeat-navigated', onAddress);
      window.removeEventListener('popstate', onAddress);
    };
  }, [consumeDeepLink]);

  const accept = async (contactId) => {
    await messages.acceptRequest(contactId).catch(err => { swallowed('inbox-tab', err); return {}; });
    showToast?.(t('inbox.acceptedToast'));
    await loadLists();
  };
  const block = async (contactId) => {
    await messages.blockContact(contactId).catch(err => { swallowed('inbox-tab', err); return {}; });
    showToast?.(t('inbox.blockedToast'));
    await loadLists();
    if (activeConv?.peerGhii === contactId) { setActiveConv(null); setThread([]); setMode('idle'); }
  };

  // Submit answers to an interactive question: send a normal reply (so it threads + reads naturally on
  // any peer) carrying both a human-readable summary body AND the machine-readable answers payload.
  const submitInteractiveAnswers = async (questionMsg, answers) => {
    if (sending || !activeConv) return;
    setSending(true);
    try {
      const resp = await messages.send({
        to: activeConv.peerGhii, replyTo: questionMsg.id, conversationId: activeConv.conversationId,
        body: buildAnswerSummary(questionMsg.interactive, answers),
        interactive: { role: 'answers', v: 1, answersFor: questionMsg.id, answers },
      });
      if (resp?.ok === false) showToast?.(resp?.error?.message || t('inbox.failed'), true);
      else { await loadThread(activeConv); loadLists(); }
    } catch (err) { swallowed('inbox-tab', err); showToast?.(t('inbox.failed'), true); }
    setSending(false);
  };

  // Phase A: substitute a command's {{param}} placeholders and drop the resulting prose into the
  // composer (the human reviews + sends it). Bump the nonce so the composer remounts on every insert.
  const insertCommand = (cmd, values) => {
    let text = cmd.template || '';
    for (const p of (Array.isArray(cmd.params) ? cmd.params : [])) {
      const raw = values[p.name];
      const v = (raw == null || raw === '') ? (p.default ?? '') : raw;
      text = text.split(`{{${p.name}}}`).join(String(v));
    }
    setCmdFill(null); setDraftPrefill(text); setPrefillNonce(n => n + 1);
  };

  const doSend = async (recipient, text, files, reset) => {
    if (sending) return;
    const body = (text || '').trim();
    if (!body && files.length === 0) return;
    setSending(true);
    try {
      const attachments = [];
      for (let i = 0; i < files.length; i++) {
        const desc = await messages.uploadAttachment(files[i]);
        attachments.push({ ...desc, inline: false, id: `at${i}` });
      }
      // A subject (compose mode only) opens a new topic thread. When REPLYING in an open thread, pin the
      // send to that exact conversationId — without it the server derives the default per-pair thread, so
      // a reply to a subject thread (e.g. "keskustelu") spawned a brand-new thread named after the agent.
      const subject = (mode === 'compose' && composeSubject.trim()) ? composeSubject.trim() : undefined;
      const conversationId = (mode === 'thread' && activeConv) ? activeConv.conversationId : undefined;
      // A quoted reply (↩) pins reply_to to the quoted message — the bubble renders the quote from it.
      const replyTo = (mode === 'thread' && replyQuote) ? replyQuote.id : undefined;
      const aiProvenanceId = replyingTrId && draftProvenance && body === draftProvenance.body ? draftProvenance.id : undefined;
      const resp = await messages.send({ to: recipient, body, attachments, subject, conversationId, replyTo, aiProvenanceId });
      if (resp?.ok === false) { showToast?.(resp?.error?.message || t('inbox.failed'), true); }
      else {
        reset?.();
        setComposeSubject('');
        setReplyQuote(null);
        // If this send fulfils a Tracked Response awaiting approval, mark it replied.
        if (replyingTrId) {
          await tracked.markTrackedResponseReplied(replyingTrId, resp?.data?.message?.id).catch(err => { swallowed('inbox-tab: replyTo', err); });
          setReplyingTrId(null); setDraftPrefill('');
        }
        const conv = activeConv || { conversationId: resp?.data?.message?.conversationId, peerGhii: recipient };
        setActiveConv(conv); setMode('thread');
        await loadThread(conv);
        loadLists();
      }
    } catch (err) { swallowed('inbox-tab: replyTo', err);
      showToast?.(sendFailure(err), true);
    }
    setSending(false);
  };

  /* ── Render ── */
  // The poster face (design canvas "AIMEAT Viestien sivu", direction A). Messages is a work surface:
  // one title row, then the two panes filling the screen. Broadcast, tracked responses and results
  // are PAGES under the same crumb rather than contents swapped into the right pane, so the left
  // list never lies about what the right side shows.
  // The figures (all, to answer, unread, archive) are the list's filters, counted in list-panel.js.
  const openOrganize = () => { setMode('organize'); setActiveConv(null); };
  const isPage = mode === 'tracked' || mode === 'results' || mode === 'broadcast' || mode === 'organize';
  const pageTitle = mode === 'broadcast' ? t('inbox.broadcastTitle') : mode === 'results' ? t('inbox.resultsTitle') : mode === 'organize' ? t('inbox.org.pageTitle') : t('inbox.trackedTitle');
  const goIdle = () => { setMode('idle'); setActiveConv(null); setReplyQuote(null); setLinkMissing(false); };
  // The list's width controls, each said as the width it gives.
  const widthWords = { full: t('inbox.listShow'), marks: t('inbox.listMarks'), hidden: t('inbox.listHide') };
  const widthControl = (w) => ({ label: widthWords[w], onClick: () => listWidth.choose(w) });
  const broadcastForm = mode !== 'broadcast' ? null : renderBroadcastForm({
    bcType, setBcType, bcMode, setBcMode, bcQuestions, setBcQuestions, bcRecipients, removeBcRecipient, bcInput, setBcInput,
    addBcRecipient, myGroups, bcGroupId, setBcGroupId, isOperator, bcAudience, setBcAudience, sending, doBroadcast,
  });

  const showTracked = () => { setMode('tracked'); setActiveConv(null); };
  const openResultsList = () => { setMode('results'); setResultsId(null); setActiveConv(null); };
  // The rail of a page under the Messages crumb: the way back, then the pages beside each other.
  const rail = {
    title: t('inbox.title'),
    groups: [
      { label: t('inbox.title'), items: [{ back: true, key: 'back', label: t('inbox.cover.backToMessages') || 'Back to messages', onClick: goIdle }] },
      { items: [
        { key: 'broadcast', mark: '·', label: t('inbox.broadcast'), count: '→', on: mode === 'broadcast', onClick: startBroadcast },
        { key: 'tracked', mark: '·', label: t('inbox.trackedTitle'), count: activeTracked.length || '→', on: mode === 'tracked', onClick: showTracked },
        recentBroadcasts.length ? { key: 'results', mark: '·', label: t('inbox.results'), count: recentBroadcasts.length, on: mode === 'results', onClick: openResultsList } : null,
        { key: 'organize', mark: '·', label: t('inbox.org.door'), count: '→', on: mode === 'organize', onClick: openOrganize },
      ].filter(Boolean) },
    ],
  };

  return html`
    <${SettingsPage} name="ib" page desk=${!isPage}
      crumb=${[t('nav.profile') || 'Settings', ...(isPage ? [{ label: t('inbox.title'), onClick: goIdle }, pageTitle] : [t('inbox.title')])]}
      title=${isPage ? pageTitle : t('inbox.title')}
      help=${isPage ? undefined : 'concept.message'}
      start=${isPage ? null : html`<${PageStart} id="messages" inline done=${listsKnown ? (conversations.length + requests.length) > 0 : null}
        action=${{ onClick: startCompose }} />`}
      sub=${isPage || !requests.length ? null : html`
        <${Mark}>${(t('inbox.cover.figRequests') || '{n} requests').replace('{n}', String(requests.length))}<//>`}
      desc=${mode === 'organize' ? t('inbox.org.pageLead') : null}
      actions=${isPage ? null : html`<${Actions}>
          ${/* On a phone New message floats at the bottom right (inbox-poster.css), and the row keeps More. */''}
          <${Loud} onClick=${startCompose}>${t('inbox.new')}<//>
          ${narrow ? null : html`<${Action} small onClick=${startGroup}>${t('inbox.group.new')}<//>`}
          ${/* Tracked responses stand in the row only while an answer waits; the rest are in More,
                so the head stays one row and the conversation gets the window. */''}
          ${awaitingCount && !narrow ? html`<${Action} small onClick=${showTracked} title=${t('inbox.trackReady')}>${t('inbox.trackedTitle')} ${activeTracked.length || ''}<//>` : null}
          ${narrow ? null : html`<${Action} small onClick=${() => setNotifyOpen(true)}>${t('inbox.notify.open')}<//>`}
          <${CardMenu} word=${t('inbox.more')} framed actions=${[
            narrow ? { label: t('inbox.group.new'), run: startGroup } : null,
            { label: t('inbox.broadcast'), run: startBroadcast },
            awaitingCount && !narrow ? null : { label: `${t('inbox.trackedTitle')}${activeTracked.length ? ` ${activeTracked.length}` : ''}`, run: showTracked },
            recentBroadcasts.length ? { label: t('inbox.results'), run: openResultsList } : null,
            narrow && conversations.length ? { label: t('inbox.org.select'), run: () => org.startSelecting() } : null,
            { label: t('inbox.org.door'), run: openOrganize },
            narrow ? { label: t('inbox.notify.open'), run: () => setNotifyOpen(true) } : null,
            // The page's start is folded away on a phone (inbox-poster.css); this opens it (PageStart's event).
            narrow ? { label: t('pageStart.show'), run: () => window.dispatchEvent(new CustomEvent('aimeat-page-start-open', { detail: { id: 'messages' } })) } : null,
          ].filter(Boolean)} />
        <//>`}
      rail=${isPage ? rail : null}
      after=${html`
        <datalist id="inbox-contact-suggest">
          ${contactOptions.map(c => html`<option value=${c.id} key=${c.id}>${c.label}</option>`)}
        </datalist>
        <${ConfirmUI} />
        <${MessageNotifications} open=${notifyOpen} onClose=${() => setNotifyOpen(false)} showToast=${showToast}
          openAll=${() => window.dispatchEvent(new CustomEvent('aimeat-open-tab', { detail: { tabId: 'notifications' } }))} />
        <${TrackResponseModal} open=${!!trackMsg} msg=${trackMsg}
          onClose=${() => setTrackMsg(null)} onDone=${loadLists} showToast=${showToast} />
        ${mdViewer && html`<${MarkdownViewer} url=${mdViewer.url} name=${mdViewer.name} onClose=${() => setMdViewer(null)} />`}
        ${aiReply && html`<${ReplyWithAiPopover} title=${aiReply.title} build=${aiReply.build} showToast=${showToast} onClose=${() => setAiReply(null)} />`}
        ${nbConv && html`<${ConversationToNotebookPopover} title=${nbConv.title} promptText=${nbConv.promptText}
          runServerSummary=${nbConv.runServerSummary} parkConversation=${nbConv.parkConversation}
          showToast=${showToast} onClose=${() => setNbConv(null)} />`}`}>
      ${isPage ? html`
        ${broadcastForm}
        ${mode === 'results' ? html`<${ResultsPanel} resultsId=${resultsId} recentBroadcasts=${recentBroadcasts}
          results=${results} openResults=${openResults} setResultsId=${setResultsId} setResults=${setResults} />` : null}
        ${mode === 'tracked' ? html`<${TrackedPanel} activeTracked=${activeTracked} doneCount=${doneCount}
          openRecord=${openRecord} openTracked=${openTracked} cancelTracked=${cancelTracked} />` : null}
        ${mode === 'organize' ? html`<${OrganizePage} org=${org} showToast=${showToast} />` : null}` : html`
      <${Panes} open=${mode !== 'idle' || linkMissing} backLabel=${t('inbox.back')} onBack=${goIdle}
        width=${listWidth.width}
        wider=${listWidth.width === 'marks' ? widthControl('full') : widthControl('marks')}
        narrower=${widthControl('hidden')}
        marks=${listWidth.width === 'marks' ? html`<${ConversationMarks} label=${t('inbox.title')}
          rows=${markRows({ conversations, activeConv, peerDisplay, peerAvatar, openConversation })} />` : null}
        side=${html`<${ListPanel} requests=${requests} conversations=${conversations} activeConv=${activeConv}
          foldControl=${narrow ? null : html`<${Icon} small label=${widthWords.marks} onClick=${() => listWidth.choose('marks')}><${Chevron} left /><//>`}
          peerDisplay=${peerDisplay} peerAvatar=${peerAvatar} accept=${accept} block=${block} openConversation=${openConversation}
          openFolds=${openFolds} toggleFold=${toggleFold} org=${org} filter=${listFilter} onFilter=${setListFilter}
          groupInvitations=${html`<${GroupInvitations} invitations=${group.invitations} answer=${group.answer} peerDisplay=${peerDisplay} />`} />`}>
        ${mode === 'group' ? html`<${GroupComposePane} showToast=${showToast} sending=${sending} onOpened=${group.opened} peerDisplay=${peerDisplay} />` : null}
        ${mode === 'compose' ? html`
          <${Pane}>
            <${PaneHead} name=${t('inbox.new')} />
            <${PaneFields}>
              <${ContactPicker} value=${to} onChange=${setTo} valueMode="full"
                placeholder=${t('inbox.toPlaceholder')} />
              <${TextField} placeholder=${t('inbox.subjectPlaceholder')} value=${composeSubject} onInput=${setComposeSubject} />
            <//>
            <${Composer} tone="message" key="c-new" recipient=${to.trim()} sendLabel=${t('inbox.send')}
              sending=${sending} onSend=${doSend} draftKey="aimeat.inbox.draft.new" />
          <//>` : null}

        ${mode === 'thread' && activeConv ? html`<${ThreadPanel}
          activeConv=${activeConv} thread=${thread} urlMap=${urlMap} important=${important} trackedByMsg=${trackedByMsg}
          awaitingForConv=${awaitingForConv} awaitingDrafts=${awaitingDrafts} schedOpen=${schedOpen} setSchedOpen=${setSchedOpen}
          cmdFill=${cmdFill} agentCommands=${agentCommands} sending=${sending} draftPrefill=${draftPrefill} prefillNonce=${prefillNonce}
          msgsRef=${msgsRef} peerDisplay=${peerDisplay} peerAvatar=${peerAvatar} showToast=${showToast} toggleImportant=${toggleImportant}
          replyQuote=${replyQuote} setReplyQuote=${setReplyQuote} onQuoteReply=${startQuoteReply} composerFocus=${composerFocus}
          onTrackMsg=${onTrackMsg} onParkMsg=${onParkMsg} onDeleteMsg=${onDeleteMsg} openMessageAi=${openMessageAi} submitInteractiveAnswers=${submitInteractiveAnswers}
          setMdViewer=${setMdViewer} openConversationAi=${openConversationAi} openConversationNotebook=${openConversationNotebook} insertCommand=${insertCommand} setCmdFill=${setCmdFill}
          cancelTracked=${cancelTracked} openRecord=${openRecord} startSuggestedReply=${startSuggestedReply} doSend=${doSend} showLinkPreviews=${showLinkPreviews} toggleLinkPreviews=${toggleLinkPreviews}
          threadAll=${threadAll} toggleThreadAll=${toggleThreadAll} archiveItem=${org.menuItemFor(activeConv, conversations)}
          onTranscribe=${transcribeVoice} canTranscribe=${canTranscribe} voiceMaxSeconds=${voiceMaxSeconds}
          groupDoor=${group.door} groupStrip=${group.strip} reactions=${reactions} />` : null}

        ${mode === 'idle' ? html`<${Pane} empty>${linkMissing ? t('inbox.linkNotFound') : t('inbox.selectConversation')}<//>` : null}
      <//>`}
    <//>`;
}
