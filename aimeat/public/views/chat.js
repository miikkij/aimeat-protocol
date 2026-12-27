/**
 * @file public/views/chat.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The chat page: the person's first agent, reachable without connecting anything.
 *
 *   Everything else on this node assumes a person has already wired their own AI tool to it over
 *   MCP. This page is the door for the ones who have not, and for the ones who never will. The agent
 *   it talks to is a real GAII principal with real scopes, so what happens here is the same work
 *   that happens through any other client, under the same permissions, visible in the same places.
 *
 *   The tool calls are on screen for every turn. A chat that reports success without showing what it
 *   did asks to be believed; this one can be checked, and that is what makes it credible as a first
 *   agent rather than a demo.
 * @structure
 *   - ChatView — the page: status, conversations, one live turn
 * @usage import ChatView from '/views/chat.js'
 * @version-history
 *   2026-12-27 — The box takes the cursor when the chat is ready, unless the person writes in another field.
 *   2026-12-26: The intake queue gives the person their own items only (security review portion 82; Jouni, 2026-12-26).
 *   2026-12-24: The note after a delete says that AIMEAT deletes the chat tool's copy when the tool stops.
 *   2026-12-23: A message the node refuses goes back to the box with its files (security review portion 42).
 *   2026-11-28: No "New conversation" button while no conversation can start (the chat is off or has
 *     no AI): the reason and the way to connect the person's own AI are the one thing on the screen.
 *   2026-11-28: While the chat is off or has no AI, the AI notice and the model credit are not shown:
 *     nothing answers, so the reason it cannot answer stands alone (usability review 2026-11-28).
 *   2026-11-07: A chat that cannot answer says why and who can change it (ChatUnavailable) in place of
 *     the developer's English note; the rail shows the model, region and key with what may change
 *     here (ChatAiSettings), read from GET /v1/chat/status `state` and `ai` (Jouni, 2026-11-07).
 *   2026-11-02: Stop tells the node to end the turn (chat.stopTurn) before it lets go of the stream; a
 *     reload or another page mid-thought no longer costs the answer (routes/chat.ts v1.13.0).
 *   2026-11-01: The page opens the live stream, and a conversation whose turn still runs elsewhere shows
 *     the work and reads itself again when the turn ends; the text helpers moved to ./chat-text.js (crew51).
 *   2026-11-01: New opens an empty screen and the conversation is created with its first message;
 *     the list shows only conversations with a message (Grok's first-timer review, K32).
 *   2026-11-01: The empty chat says "Voit myös pyytää sovellusta: saat linkin valmiiseen sovellukseen."
 *     without the name Atelier, and "Aloita keskustelu alusta" shows only once the conversation has
 *     a message (Jouni's review of v33, K32).
 *   2026-10-31: withoutToolMarkers also removes a tool call written in the model's own syntax (v31 K36).
 *   2026-10-31: Jouni's review of v31 (K32), on a node the store sold: the empty chat says "Kerro, mitä
 *     haluat – tekoälysi tekee sen.", one line on seeing every step and owning it, the Atelier line,
 *     and three concrete chips (the news one fills the box); the rail's AI notice, "what does that
 *     mean" and "what answers here" are one press, "Mikä tekoäly tässä vastaa?"; the session reset
 *     asks first (AgentStatus). The openings moved unchanged to views/chat-starters.js (max-file-lines).
 *   2026-10-31: The empty chat says what the Atelier is: the workshop where the AI builds an app,
 *     asked for here, ending in a link (v31 K32).
 *   2026-10-31: The first load draws the conversations without waiting for the status line, which
 *     can wait seconds on the AI provider on a fresh place (v27 P7).
 *   2026-10-31: The live answer leaves out "[Calling: …]" lines a model writes as text, and a turn
 *     whose connection went silent ends with "The connection was lost" and the retry (v27 P2).
 *   2026-10-29: Deleting a conversation the chat tool has seen says, in the rail, that the chat tool
 *     keeps its own copy of the text (secaudit2026oct26 round 8c).
 *   2026-10-29: The phone suggestion and the install suggestion are not shown in the person's first
 *     conversation, and in a later one only after the AI has answered (UX review D; Jouni, 2026-10-30).
 *   2026-10-29: When the AI allowance is spent, the refusal shows the ways on: buy more, your own
 *     key, or the free model, which turns on the routing rule and sends the question again (A1).
 *   2026-10-29: A turn the node refused before the agent started shows the node's sentence in the
 *     person's language and a link to the AI settings (UX review A2).
 *   2026-10-19: On a phone the chat is pinned to the visible area (js/visual-viewport.js), so the
 *     composer stays on the keyboard on iOS too.
 *   2026-10-06: The cap box's "Get your own place" way says it opens soon and leads nowhere while the
 *     store does not take orders (site.store_status "soon").
 *   2026-10-03: The empty screen says what this chat does with the person's things here, not "Your
 *     first agent"; the first starter is the person's next stage on their path (a newcomer's is "Let's
 *     make your profile", an interview that becomes their business card), and the welcome-page
 *     starter goes, since the profile is that page (guidance A2).
 *   2026-10-02: A `progress` event (the node's line about what the agent is doing) is kept in the
 *     live turn and shown before the agent's first words.
 *   2026-09-27: The page writes no class: the copy of the conversation is ConversationCopy (the
 *     rail's link, the head's icon), the phone's notice is AiNotice `main`, the ceiling's two ways
 *     are ConversationCap `ways`; the markup and the look are unchanged (page group G9, a move).
 *   2026-09-24: The welcome's starters read as sentences (Jouni's decision "Suggestion").
 *   2026-09-23: Composed from library components in /components/ (ConversationFrame and its
 *     parts, ThreadList, Turn, Composer, StatusBar, Suggestion, AiNotice, Nudge, Credit), which emit
 *     the markup this file and views/chat/parts.js wrote; chat/parts.js is gone (UI consolidation
 *     phase 1, a move).
 *   2026-09-23: Composed from the shared parts in css/parts-conversation.css (class names by role, values moved from views/chat.css unchanged; UI consolidation slice 1).
 *   v2.1.0 — 2026-09-15 — A wish that arrived from the front page's GO also puts the cursor in
 *     the box, at the end of the sentence. Jouni: the sentence was there but the focus was not.
 *   2026-09-13 -- V2z: compose the welcome section heading with the shared B1 class.
 *   v2.0.1 — 2026-09-03 — The bring-your-own-key link goes to ?tab=ai, the AI page's route id.
 *   v2.0.0 — 2026-08-28 — The poster chat, vertical space first (Jouni: the conversation
 *     gets the space, and the input sits at the bottom). Everything that is not the conversation moves into
 *     the rail: the conversation's name, the status line, Copy conversation, Reset session, the AI
 *     notice and the goose credit sit under the thread list, which on a phone is the drawer. The
 *     head row stays for the phone only (back, the name, the drawer toggle, copy), and the
 *     conversation runs from the bar to the one-row composer.
 *   v1.8.0 — 2026-08-27 — The phone's back button goes to the home, always. It read the onboarding
 *     cohort before, which is not where the person asked to be.
 *   v1.7.0 — 2026-08-23 — A fourth starter, "Set up my company" (TARGET-071). The other three name
 *     something the PERSON does; this one names something their company gets, and it was the one
 *     road into the whole company side that an empty chat did not offer.
 *   v1.6.0 — 2026-08-19 — The session cost cap (TARGET-066): when the node pays and the session
 *     passes ~50k estimated tokens, the composer stands down with a managed landing and two ways
 *     forward (own key, own place). Request-level; the server-side setting is a TODO by the cap
 *     constant. sessionStorage 'aimeat.chat.cap' overrides the cap for browser verification.
 *   v1.5.0 — 2026-08-17 — One trust sentence under the welcome (chat.welcomeTrust): what a person
 *     makes here is theirs and stays private until they publish. The first screen asked for a
 *     request without saying where the result would live.
 *   v1.4.0 — 2026-08-16 — The install suggestion (InstallCta, compact) sits where the mobile nudge
 *     does, whichever of the two applies — the browser never proposes installing on its own.
 *   v1.3.0 — 2026-08-16 — Drains the wish (sessionStorage 'aimeat.wish', stored by the landing's
 *     wish box and the wiifm page's GO box) into the composer, same contract as the intake queue:
 *     the person reads it and presses send themselves.
 *   v1.2.0 — 2026-08-16 — Drains the intake queue (OS share sheet + offline-page notes) into the
 *     composer: text becomes draft, shared pictures ride the existing attach path. Reviewed and
 *     sent by the person — nothing from the queue is submitted on its own.
 *   v1.1.0 — 2026-08-16 — Speech: a recording becomes text in the box for the person to read before
 *     they send it, and the engine is primed inside the tap so reading an answer aloud works on iOS.
 *   v1.0.1 — 2026-08-16 — The work log keys tool calls by id rather than title, so a finished call
 *     stops reading as "starting".
 *   v1.0.0 — 2026-08-16 — Initial.
 */
import { h } from 'preact';
import { useState, useEffect, useRef, useCallback } from 'preact/hooks';
import { swallowed } from '/js/swallowed.js';
import { writesElsewhere } from '/js/writes-elsewhere.js';
import { useConfirm } from '/components/Modal.js';
import { BUYER_STARTERS, startersFor } from './chat-starters.js';
import { withoutToolMarkers, conversationAsText, sessionTokenCap, sessionTokensOf, spokenThreads } from './chat-text.js';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { hasSession, getSession, getGhii } from '/js/services/auth.js';
import { relayLiveUpdates } from '/lib/live-updates.js';
import { apiPut } from '/js/api.js';
import { Spinner } from '/components/Spinner.js';
import * as chat from '/js/services/chat.js';
import { primeSpeech } from '/js/services/speech-reader.js';
import { readIntake, clearIntake, intakeText } from '/js/intake.js';
import { ThreadList, threadTitle } from '/components/ThreadList.js';
import { Turn, LiveTurn, TurnError } from '/components/Turn.js';
import { Composer } from '/components/Composer.js';
import { StatusBar } from '/components/AgentStatus.js';
import { ChatUnavailable, ChatAiSettings } from '/components/ChatAi.js';
import { GooseCredit } from '/components/Credit.js';
import { Suggestions, Suggestion, Choices, choicesIn } from '/components/Suggestion.js';
import { AiNotice } from '/components/AiNotice.js';
import { MobileNudge } from '/components/Nudge.js';
import {
    ConversationFrame, ConversationAbout, ConversationFoot, ConversationMain, ConversationHead,
    ConversationIcon, ConversationScroll, ConversationWelcome, ConversationJump, ConversationCap,
    ConversationCopy,
} from '/components/ConversationFrame.js';
import { InstallCta } from '/components/InstallCta.js';
import { Alert } from '/components/Alert.js';
import { storeHref, storeOpensSoon, customerNode } from '/js/site.js';
import { useJourney } from './home/journey-steps.js';
import { trackVisualViewport } from '/js/visual-viewport.js';

const html = htm.bind(h);
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/** Close enough to the bottom to count as "following the conversation". */
const BOTTOM_SLACK_PX = 48;
/** How long a scroll up suspends auto-follow. Long enough to read a paragraph and look back up. */
const SCROLL_GRACE_MS = 15_000;

export default function ChatView() {
    const { journey, ready: journeyReady } = useJourney();
    const [status, setStatus] = useState(null);
    const [threads, setThreads] = useState([]);
    const [thread, setThread] = useState(null);
    const [draft, setDraft] = useState('');
    const { confirm: confirmReset, ConfirmUI: ResetConfirm } = useConfirm();
    const [busy, setBusy] = useState(false);
    const [live, setLive] = useState({ text: '', thought: '', progress: '', tools: [], cards: [] });
    const [deleteNote, setDeleteNote] = useState('');
    // A sentence, or { message, href, choices } when the node named a fix for the refusal: the AI
    // settings address that makes it (A2), and the ways on when the AI allowance is spent (A1,
    // 2026-10-29). One state, so a later failure never carries an earlier one's link.
    const [failureState, setFailure] = useState('');
    const failure = typeof failureState === 'string' ? failureState : failureState.message;
    const fixHref = typeof failureState === 'string' ? '' : failureState.href;
    const fixChoices = typeof failureState === 'string' ? null : failureState.choices;
    const [loading, setLoading] = useState(true);
    // On a phone the conversation takes the whole screen, so the list is a separate place rather
    // than a column that would leave neither readable.
    const [listOpen, setListOpen] = useState(false);
    const [listening, setListening] = useState(false);
    // Pictures picked but not yet sent. Each carries its own state, because one failing upload must
    // not take the others with it or block a message that never needed it.
    const [attachments, setAttachments] = useState([]);
    const [nudgeDismissed, setNudgeDismissed] = useState(true);
    // Where "back" leads on a phone, where this page owns the whole screen and the site nav is
    // hidden: the home, which is the front room every other page opens from. It used to depend on
    // the account's onboarding cohort, which sent people who had chosen the profile to a home they
    // then left again.
    const exitHref = '/v1/home';

    const abortRef = useRef(null);
    /** The conversation the running turn is in, for Stop. */
    const turnThreadRef = useRef(null);
    const bottomRef = useRef(null);
    const lastAskRef = useRef('');
    /**
     * WHICH CONVERSATION THE SCREEN IS SHOWING, as a number that only goes up.
     *
     * Two races shared one cause: nothing recorded that the answer coming back belonged to the
     * conversation still open. Click A then B before A's fetch returns and A's turns landed on top
     * of B (review item 7.4); send a message and switch conversation while it streams, and the
     * finished turn was written into whichever one was open (7.2). Both are now the same check:
     * the token is bumped on every open, captured where the work starts, and compared before any
     * state is written. A late answer is dropped rather than displayed under the wrong name.
     */
    const openSeqRef = useRef(0);

    const loadThreads = useCallback(async () => {
        const res = await chat.listThreads();
        setThreads(spokenThreads(res?.data?.threads));
    }, []);

    const openThread = useCallback(async (id) => {
        const seq = ++openSeqRef.current;
        // Closed straight away: the list is the person's answer to "which one", and leaving it open
        // while the fetch runs invites the second click this guard exists for.
        setListOpen(false);
        const res = await chat.getThread(id);
        if (seq !== openSeqRef.current) return;   // a later open won; this answer is stale
        setThread(res?.data?.thread ?? null);
        setFailure('');
        setLive({ text: '', thought: '', progress: '', tools: [], cards: [] });
    }, []);

    // What this node offers the chat: whether it can answer, and the key, model and region it answers
    // with. Read on the first load and again after a change on the chat's AI settings (ChatAi.js).
    const reloadStatus = useCallback(() => chat.status()
        .then((st) => setStatus(st?.data ?? null))
        .catch((err) => console.warn('[chat] the status line was not loaded:', err.message)), []);

    // First load: what this node offers, and where the person left off. The conversations draw as
    // soon as they arrive; the status line and the suggestions fill in when theirs do. GET
    // /v1/chat/status can wait up to 5 s on the AI provider's balance on a fresh place, and the
    // whole page used to wait with it (v27 P7).
    // Read again when the person signs in on this page: without it a sign-in here left the page with
    // no status, so it neither said the chat was out of use nor showed the chat's AI settings.
    const [signIns, setSignIns] = useState(0);
    useEffect(() => {
        const onAuth = () => setSignIns((n) => n + 1);
        window.addEventListener('aimeat-auth-change', onAuth);
        return () => window.removeEventListener('aimeat-auth-change', onAuth);
    }, []);
    useEffect(() => {
        if (!hasSession()) { setLoading(false); return; }
        reloadStatus();
        chat.readNudges()
            .then((nudges) => setNudgeDismissed(!!nudges?.mobile))
            .catch((err) => console.warn('[chat] the dismissals were not loaded:', err.message));
        (async () => {
            try {
                const list = await chat.listThreads();
                const found = spokenThreads(list?.data?.threads);
                setThreads(found);
                if (found.length > 0) await openThread(found[0].id);
            } catch (err) {
                setFailure(err.message || tr('chat.loadFailed', 'The chat could not be loaded.'));
            } finally {
                setLoading(false);
            }
        })();
    }, [openThread, reloadStatus, signIns]);

    // Keep the newest turn in view — UNLESS the person has scrolled up to read something.
    //
    // Following the newest line is right when you are at the bottom and wrong the moment you are
    // not: an agent that writes for four minutes yanks you back mid-sentence every time it emits a
    // token, and reading what it did ten lines ago becomes impossible. So: pinned to the bottom
    // means follow, as before. Scrolled up means stop following, and stay stopped for a while after
    // the last scroll — long enough to actually read — rather than resuming on the next token.
    // Returning to the bottom yourself re-pins it immediately, which is the gesture people already
    // use to mean "keep up".
    const [pinned, setPinned] = useState(true);
    const releaseRef = useRef(0);
    const onScrollArea = useCallback((ev) => {
        const el = ev.currentTarget;
        const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < BOTTOM_SLACK_PX;
        if (atBottom) { releaseRef.current = 0; setPinned(true); return; }
        releaseRef.current = Date.now();
        setPinned(false);
    }, []);
    // Re-pin after the quiet period, so a person who scrolled up and stopped reading is carried
    // back to the live edge instead of being stranded there for good.
    useEffect(() => {
        if (pinned) return undefined;
        const id = setInterval(() => {
            if (releaseRef.current && Date.now() - releaseRef.current >= SCROLL_GRACE_MS) {
                setPinned(true);
            }
        }, 1000);
        return () => clearInterval(id);
    }, [pinned]);

    useEffect(() => {
        if (!pinned) return;
        bottomRef.current?.scrollIntoView({ block: 'end' });
    }, [thread?.turns?.length, live.text, live.tools.length, live.cards.length, pinned]);

    // The on-screen keyboard. On a phone the chat is pinned to the visual viewport, the area the
    // person can see with the keyboard up (js/visual-viewport.js publishes its top and height,
    // conversation-frame.css reads them). A height alone held only on Android Chrome, where the
    // keyboard shrinks the page; iOS covers the page and scrolls the visible area instead, and the
    // composer stayed behind the keyboard (2026-10-19). Same as the inbox, for the same reason.
    useEffect(() => trackVisualViewport().stop, []);

    // A change to the agent's permissions is made elsewhere, so the status line refreshes with the
    // rest of the page rather than going stale until a reload.
    useEffect(() => {
        const handler = async () => {
            try {
                setStatus((await chat.status())?.data ?? null);
            } catch (err) {
                // A stale allowance line is not worth interrupting a conversation over, and the
                // next update will correct it. Said out loud so it is not invisible either.
                console.warn('[chat] the status line could not be refreshed:', err.message);
            }
        };
        window.addEventListener('aimeat-live-update', handler);
        return () => window.removeEventListener('aimeat-live-update', handler);
    }, []);

    // The chat is a route of its own, so it opens the live stream itself (/lib/live-updates.js); without
    // it neither handler above nor the one below ever heard a change.
    useEffect(() => (hasSession() ? relayLiveUpdates(() => getSession()?.jwt) : undefined), []);

    // A conversation opened while its turn still runs elsewhere (the person sent it, went to another
    // page and came back) shows the work going on, and reads the conversation again when the node says
    // the turn ended (the `chat` domain). Before this the answer never appeared (crew51, 2026-11-01).
    const openId = thread?.id;
    const runningElsewhere = !busy && !!thread?.running;
    useEffect(() => {
        if (!openId || !runningElsewhere) return undefined;
        const handler = (e) => {
            if (e.detail?.domains && !e.detail.domains.has('chat')) return;
            void openThread(openId).then(loadThreads).catch((err) => console.warn('[chat] the conversation could not be re-read:', err.message));
        };
        window.addEventListener('aimeat-live-update', handler);
        return () => window.removeEventListener('aimeat-live-update', handler);
    }, [openId, runningElsewhere, openThread, loadThreads]);

    // New opens an empty screen and stores nothing: the conversation is created on the node when
    // the first message is sent (send below), so pressing New three times leaves no three empty
    // rows in the list (Grok's first-timer review, 2026-11-01, K32). The bump drops a late answer
    // of the conversation that was open, the same as opening another one.
    const newConversation = useCallback(() => {
        ++openSeqRef.current;
        setThread(null);
        setFailure('');
        setLive({ text: '', thought: '', progress: '', tools: [], cards: [] });
        setListOpen(false);
    }, []);

    const startThread = useCallback(async () => {
        const res = await chat.createThread();
        const created = res?.data?.thread;
        if (!created) return null;
        setThread(created);
        return created;
    }, []);

    /**
     * Send one message and read the answer as it is written.
     *
     * The person's words appear immediately rather than after the round trip: the node has already
     * written them down by the time the first event arrives, and waiting to show them would make a
     * slow turn look like a lost one.
     */
    const send = useCallback(async (retryText, starterId) => {
        const text = (retryText ?? draft).trim();
        if (!text || busy) return;
        // The session cap holds at the send door too, so a stale render cannot slip one more
        // turn onto the node's tab. The composer above is already showing the managed landing.
        if (status?.pays === 'node' && sessionTokensOf(thread?.turns) >= sessionTokenCap()) return;
        // Inside the tap, because that is the only moment iOS will accept it. Without this, reading
        // an answer aloud later is a silent no-op with nothing in the console to find.
        primeSpeech();

        let target = thread;
        if (!target) {
            target = await startThread();
            if (!target) return;
        }
        // The conversation this turn belongs to. Every write below is gated on it still being the
        // one on screen, so switching conversation mid-stream leaves the answer where it was asked.
        const turnSeq = openSeqRef.current;
        const stillOpen = () => openSeqRef.current === turnSeq;

        lastAskRef.current = text;
        setDraft('');
        setFailure('');
        setBusy(true);
        setLive({ text: '', thought: '', progress: '', tools: [], cards: [] });
        setThread((prev) => (prev ? {
            ...prev,
            turns: [...(prev.turns ?? []), { role: 'user', text, at: new Date().toISOString() }],
        } : prev));
        // Cleared once they are on their way: they belong to the message that was just sent.
        setAttachments((prev) => { prev.forEach((a) => a.preview && URL.revokeObjectURL(a.preview)); return []; });

        // Only the ones that actually landed. An upload still running or failed is not silently
        // dropped from the person's view — it stays in the row, and they can send again with it.
        const attachmentKeys = attachments.filter((a) => a.state === 'ready' && a.key).map((a) => a.key);

        const controller = new AbortController();
        abortRef.current = controller;
        turnThreadRef.current = target.id;

        let answer = '';
        const tools = new Map();
        const cards = new Map();
        try {
            for await (const update of chat.streamTurn(target.id, text, controller.signal, attachmentKeys, starterId)) {
                if (!stillOpen()) continue;   // the person moved on; keep reading so the turn finishes
                if (update.kind === 'text') {
                    answer += update.text;
                    setLive((l) => ({ ...l, text: withoutToolMarkers(answer) }));
                } else if (update.kind === 'thought') {
                    setLive((l) => ({ ...l, thought: update.text }));
                } else if (update.kind === 'progress') {
                    // The node's own line about what the agent is doing, in the page's language.
                    setLive((l) => ({ ...l, progress: update.text }));
                } else if (update.kind === 'tool_call') {
                    // By id, not title: a call arrives once as it starts and once as it finishes,
                    // and only the first carries a title.
                    const key = update.id || update.title;
                    const seen = tools.get(key);
                    if (seen) {
                        seen.status = update.status;
                        if (update.title) seen.title = update.title;
                    } else {
                        tools.set(key, { title: update.title, status: update.status });
                    }
                    setLive((l) => ({ ...l, tools: [...tools.values()] }));
                    // Keyed by what it points at: the same thing produced twice is one card.
                    if (update.card) {
                        cards.set(update.card.url || update.card.ref || update.card.title, update.card);
                        setLive((l) => ({ ...l, cards: [...cards.values()] }));
                    }
                } else if (update.kind === 'error') {
                    // The chat agent did not start or stopped mid-turn: the status says the chat is out
                    // of use, and the message box gives way to the explanation (ChatAi.js).
                    if (update.code === 'CHAT_AGENT_DOWN') reloadStatus();
                    const message = update.message || tr('chat.turnFailed', 'The answer was not completed.');
                    // A refused message was not saved anywhere: it goes back to the box with its files, to
                    // be changed or sent again from there, so there is no separate retry.
                    if (update.notSent) {
                        lastAskRef.current = '';
                        setDraft((d) => (d.trim() ? d : text));
                        setAttachments((prev) => [...attachments.map((a) => ({ ...a, preview: null })), ...prev]);
                    }
                    setFailure(update.settingsUrl || update.choices
                        ? { message, href: update.settingsUrl || '', choices: update.choices || null } : message);
                }
            }
        } catch (err) {
            // An abort is the person's own decision, and half an answer is still an answer.
            if (err.name !== 'AbortError') {
                setFailure(err.message || tr('chat.turnFailed', 'The answer was not completed.'));
            }
        } finally {
            abortRef.current = null;
            setBusy(false);
            if (stillOpen()) setLive({ text: '', thought: '', progress: '', tools: [], cards: [] });
            // Read the conversation back from the node: it is the record, and what it holds is what
            // was actually saved rather than what this page happened to see.
            try {
                const fresh = await chat.getThread(target.id);
                // Only onto the conversation it belongs to. This used to replace whatever was open.
                if (fresh?.data?.thread && stillOpen()) setThread(fresh.data.thread);
                await loadThreads();
            } catch (err) {
                // The turn ran; a failed re-read leaves the optimistic copy on screen, which is the
                // same text, and the next open corrects it.
                console.warn('[chat] the conversation could not be re-read:', err.message);
                if (answer && stillOpen()) {
                    setThread((prev) => (prev ? {
                        ...prev,
                        turns: [...(prev.turns ?? []), { role: 'agent', text: answer, at: new Date().toISOString(), tools: [...tools.values()], cards: [...cards.values()] }],
                    } : prev));
                }
            }
        }
    }, [draft, busy, thread, startThread, loadThreads, attachments, status, reloadStatus]);

    // The free model is the person's own choice once the AI allowance is spent (A1, 2026-10-29): it
    // is turned on in their routing rules, the same rule the AI models page sets, and the question is sent again.
    const switchToFreeModel = useCallback(async (text) => {
        try {
            await apiPut('/v1/ai/routing', { routing: { rules: { freeModelLastResort: true } } });
        } catch (err) {
            setFailure(err.message || tr('chat.balanceFreeFailed', 'The free model could not be turned on.'));
            return;
        }
        send(text);
    }, [send]);

    // Stop tells the node to end the turn (POST …/stop), then lets go of the stream. Leaving the page
    // does not end a turn: the node finishes and saves it, and the page reads it back.
    const stop = useCallback(() => {
        const id = turnThreadRef.current;
        if (id) chat.stopTurn(id).catch((err) => swallowed('chat: stop', err));
        abortRef.current?.abort();
    }, []);

    /** This device, not this browser's name: is it the one you carry? */
    const onDesktop = typeof window !== 'undefined'
        && window.matchMedia?.('(pointer: fine)').matches
        && (navigator.maxTouchPoints ?? 0) === 0;
    // Not in the person's first conversation (Jouni, 2026-10-30): the phone and the install
    // suggestion wait for a second
    // conversation, and in it for the AI's answer. A refused turn is not an answer (measured on
    // crew26, where the nudge showed above a refused first turn).
    const hasTalked = threads.length > 1 && (thread?.turns ?? []).some((turn) => turn.role === 'agent' && turn.text);
    const showMobileNudge = hasTalked && !nudgeDismissed && onDesktop && status && status.push_devices === 0;

    const dismissNudge = useCallback(() => {
        setNudgeDismissed(true);
        // Stored with the PERSON: a second desktop is not a second chance to ask.
        chat.dismissNudge('mobile').catch((err) => console.warn('[chat] the dismissal was not saved:', err.message));
    }, []);

    /**
     * Attach pictures: upload each on its own, in the background, while the person keeps typing.
     *
     * Uploading on ATTACH rather than on send is what keeps the send instant — by the time they have
     * finished the sentence the bytes are already in their storage, and a failure has been reported
     * next to the thumbnail rather than swallowing the message.
     */
    const attach = useCallback((files) => {
        for (const file of files.slice(0, 4)) {
            const id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
            // A thumbnail for a picture; a name and a type for everything else, because a preview
            // of a CSV is a grey rectangle that says nothing.
            const preview = file.type?.startsWith('image/') ? URL.createObjectURL(file) : null;
            setAttachments((prev) => [...prev, { id, name: file.name || 'image', preview, state: 'uploading' }]);
            chat.uploadAttachment(file)
                .then((key) => setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, key, state: 'ready' } : a))))
                .catch((err) => setAttachments((prev) => prev.map((a) => (a.id === id ? { ...a, state: 'error', error: err.message } : a))));
        }
    }, []);

    // Drain the intake queue: what arrived through the OS share sheet, and the notes left on the
    // offline page, become composer content here — text joins the draft, pictures ride the same
    // attach path a hand-picked file does. The person reads it and presses send themselves;
    // nothing from the queue is submitted on its own. Runs on mount and again when the
    // connection returns, because that is the moment an offline note has been waiting for.
    useEffect(() => {
        if (!hasSession()) return undefined;
        let gone = false;
        const drain = () => (async () => {
            const who = getGhii();
            const items = await readIntake(who);
            if (gone || items.length === 0 || getGhii() !== who) return;
            const texts = items.map(intakeText).filter(Boolean);
            if (texts.length) setDraft((d) => [d.trim(), ...texts].filter(Boolean).join('\n\n'));
            const files = items.flatMap((it) => (it.files ?? [])
                .filter((f) => f && f.blob)
                .map((f) => new File([f.blob], f.name || 'shared', { type: f.type || 'application/octet-stream' })));
            if (files.length) attach(files);
            await clearIntake(items);
        })().catch((err) => console.warn('[chat] the intake queue could not be drained:', err.message));
        drain();
        window.addEventListener('online', drain);
        return () => { gone = true; window.removeEventListener('online', drain); };
    }, [attach]);

    // The wish from the front door (or the wiifm page's GO box) becomes composer content under
    // the same contract as the intake queue above: the person reads it and presses send
    // themselves. Drained once, on mount — a wish is one sentence, not a subscription.
    useEffect(() => {
        let wish = '';
        try {
            wish = sessionStorage.getItem('aimeat.wish') || '';
            if (wish) {
                setDraft((d) => [d.trim(), wish].filter(Boolean).join('\n\n'));
                sessionStorage.removeItem('aimeat.wish');
            }
        } catch (err) { console.warn('[chat] the wish could not be read:', err.message); }
        if (!wish) return undefined;
        // The person arrived by pressing GO on the front page, so the box already holds their
        // sentence: the cursor goes there too, at its end, so the next keystroke continues it. The
        // composer mounts a moment after this effect and stays disabled until the chat is ready
        // (a disabled box cannot take focus), hence the retry for a few seconds rather than one look.
        let tries = 0;
        let timer = 0;
        const focusComposer = () => {
            const box = /** @type {HTMLTextAreaElement|null} */ (document.querySelector('.poster-composer-input'));
            if (box && box.value && !box.disabled) {
                if (writesElsewhere(box)) return;
                box.focus();
                const end = box.value.length;
                try { box.setSelectionRange(end, end); } catch (err) { swallowed('chat: caret to end', err); }
                if (document.activeElement === box) return;
            }
            if (tries++ < 50) timer = window.setTimeout(focusComposer, 100);
        };
        timer = window.setTimeout(focusComposer, 50);
        return () => window.clearTimeout(timer);
    }, []);

    const dropAttachment = useCallback((id) => {
        setAttachments((prev) => {
            const gone = prev.find((a) => a.id === id);
            if (gone?.preview) URL.revokeObjectURL(gone.preview);
            return prev.filter((a) => a.id !== id);
        });
    }, []);

    /**
     * A recording becomes text in the box, not a sent message.
     *
     * Speech recognition is wrong often enough that sending what it heard would make the person
     * argue with a machine about what they said. They read it first, and edit it if it is wrong.
     */
    const speakToText = useCallback(async (file) => {
        setListening(true);
        setFailure('');
        try {
            const heard = await chat.speakToText(file);
            if (heard) setDraft((d) => (d ? `${d} ${heard}` : heard));
            else setFailure(tr('chat.heardNothing', 'Nothing was heard in that recording.'));
        } catch (err) {
            setFailure(err.message || tr('chat.transcribeFailed', 'That recording could not be turned into text.'));
        } finally {
            setListening(false);
        }
    }, []);

    const removeThread = useCallback(async (id) => {
        const gone = await chat.deleteThread(id);
        // The chat tool keeps its own copy of a conversation it has seen until its process ends, so
        // the person is told (secaudit2026oct26 round 8c).
        setDeleteNote(gone?.data?.chat_tool_copy === 'kept'
            ? tr('chat.deletedCopyKept', 'The conversation is deleted here. The chat tool that answered in it keeps its own copy of the text on this server while it runs. AIMEAT deletes that copy when the chat tool stops.')
            : '');
        if (thread?.id === id) setThread(null);
        await loadThreads();
    }, [thread, loadThreads]);

    const resetSession = useCallback(async () => {
        if (!thread) return;
        const reset = () => chat.resetThread(thread.id).catch((e) => swallowed('chat: reset', e));
        // A buyer is told what goes and what stays before it happens (v31 K32).
        if (customerNode()) {
            confirmReset(tr('chat.resetConfirm', 'This conversation is cleared. Your notes and apps stay.'), reset,
                { title: tr('chat.resetBuyer', 'Start the conversation over'), confirmLabel: tr('chat.resetBuyer', 'Start the conversation over') });
            return;
        }
        await chat.resetThread(thread.id);
    }, [thread, confirmReset]);

    if (!hasSession()) {
        return html`
            <${ConversationFrame} signin=${true}>
                <h1>${tr('chat.title', 'Chat')}</h1>
                <p>${t('chat.signIn')}</p>
            <//>`;
    }

    if (loading) return html`<${ConversationFrame}><${Spinner} /><//>`;

    const turns = thread?.turns ?? [];
    // Capped only when the NODE pays: a person on their own key spends their own money, and this
    // ceiling is about the shared tab, never about them.
    const capped = status?.pays === 'node' && turns.length > 0 && sessionTokensOf(turns) >= sessionTokenCap();
    // Offered by the LAST agent turn only, and only while nothing is running: a fork the agent
    // named three answers ago has been overtaken by everything said since.
    const lastAgentTurn = [...turns].reverse().find((t) => t.role !== 'user');
    const openChoices = busy || runningElsewhere ? [] : choicesIn(lastAgentTurn?.text);
    // The chat answers only in state `ready`; a server from before `state` answers `enabled` alone.
    const disabled = status ? (status.state ? status.state !== 'ready' : !status.enabled) : false;
    // Off, or with no AI to answer: nothing here talks to a person, so the notice about talking to an
    // AI and the model credit wait until it can, and the reason it cannot (ChatUnavailable) stands alone.
    const chatOff = disabled && !!status?.state;

    return html`
        <${ConversationFrame} list=${listOpen}>
            <${ThreadList}
                threads=${threads}
                activeId=${thread?.id}
                onOpen=${openThread}
                onNew=${disabled ? null : newConversation}
                onDelete=${removeThread}
                onClose=${() => setListOpen(false)}>
                <${Alert} type="info" message=${deleteNote} onDismiss=${() => setDeleteNote('')} />
                ${/* Everything about THIS conversation that is not the conversation: its name, who
                      answers and on whose money, and the two actions. In the rail on a desktop, in
                      the drawer on a phone, so the column keeps its height for the words. */''}
                <${ConversationAbout} label=${tr('chat.thisConversation', 'This conversation')}
                    name=${thread ? threadTitle(thread) : tr('chat.title', 'Chat')}>
                    <${StatusBar} status=${status} onReset=${thread && turns.length > 0 ? resetSession : null} />
                    <${ChatAiSettings} status=${status} onChanged=${reloadStatus} />
                    <${ResetConfirm} />
                    ${turns.length > 0 && html`<${ConversationCopy}
                        text=${conversationAsText(thread ? threadTitle(thread) : '', turns)}
                        label=${tr('chat.copyAll', 'Copy conversation')}
                        copiedLabel=${'✓ ' + t('common.copied')}
                        title=${tr('chat.copyAllTitle', 'Copy the whole conversation as text')}
                        ariaLabel=${tr('chat.copyAll', 'Copy conversation')} />`}
                <//>
                <${ConversationFoot}>
                    ${/* A buyer gets one press, "Mikä tekoäly tässä vastaa?", for the notice and the
                          model behind it, in place of three (v31 K32). */''}
                    ${chatOff ? '' : customerNode()
                        ? html`<${AiNotice} compact=${true} line=${tr('chat.buyerAiLine', 'You are talking with your own AI.')} moreLabel=${tr('chat.whatAnswers', 'What AI answers here?')}
                            extra=${html`<${GooseCredit} model=${status?.model} open=${true} />`} />`
                        : html`<${AiNotice} compact=${true} /><${GooseCredit} model=${status?.model} />`}
                <//>
            <//>

            <${ConversationMain}>
                <${ConversationHead} backHref=${exitHref} backLabel=${tr('chat.back', 'Back')}
                    title=${thread ? threadTitle(thread) : tr('chat.title', 'Chat')}>
                    <!-- The whole conversation as plain text: what you paste into a document, an
                         issue or another AI. Both sides, in order, with the work log left out —
                         it is a record of the conversation, not of the machinery. -->
                    ${turns.length > 0 && html`<${ConversationCopy} head
                        text=${conversationAsText(thread ? threadTitle(thread) : '', turns)}
                        label="⧉"
                        copiedLabel="✓"
                        title=${tr('chat.copyAllTitle', 'Copy the whole conversation as text')}
                        ariaLabel=${tr('chat.copyAll', 'Copy conversation')} />`}
                    <${ConversationIcon}
                        label=${listOpen ? tr('chat.closeList', 'Close') : tr('chat.openList', 'Conversations')}
                        onClick=${() => setListOpen((o) => !o)}>${listOpen ? '✕' : '≡'}<//>
                <//>

                ${/* The phone keeps the notice where the person is looking: full on the first
                      conversation, one line from the first answer onwards. The desktop reads it in
                      the rail, so this copy is phone-only via CSS. */''}
                ${!chatOff && html`<${AiNotice} main compact=${turns.length > 0 || threads.length > 1} />`}
                ${showMobileNudge && html`<${MobileNudge} onDismiss=${dismissNudge} />`}
                ${hasTalked && !showMobileNudge && html`<${InstallCta} compact=${true} />`}

                <${ConversationScroll} onScroll=${onScrollArea}>
                    ${turns.length === 0 && !busy && !(disabled && status?.state) ? html`
                        <${ConversationWelcome}
                            title=${customerNode() ? tr('chat.buyerTitle', 'Say what you want, and your AI does it.') : t('chat.welcomeTitle')}
                            body=${customerNode() ? tr('chat.buyerBody', 'You see every step on the screen, and everything stays in your own account.') : `${t('chat.welcomeBody')} ${tr('chat.welcomeAtelier', '')}`.trim()}
                            trust=${customerNode() ? tr('chat.welcomeAtelier', '') : tr('chat.welcomeTrust', 'Everything you make here is saved in your own account, and nothing becomes public until you publish it yourself.')}>
                            <!-- One concrete thing to ask for, not a menu. An empty box asks a person
                                 to invent a task for a system they have not used; a first request
                                 that ends in a real address they can open answers "what is this for"
                                 better than any paragraph on this screen could. The starters wait for
                                 the person's path, so the first one does not change under the cursor. -->
                            ${journeyReady && html`<${Suggestions}>
                                ${(customerNode() ? BUYER_STARTERS : startersFor(journey)).map((st) => html`
                                    <${Suggestion} key=${st.key}
                                        disabled=${disabled}
                                        onClick=${() => (st.fill ? setDraft(tr(st.key, st.fallback)) : send(tr(st.key, st.fallback), st.id))}>
                                        ${tr(st.label, st.labelFallback)}
                                    <//>`)}
                            <//>`}
                        <//>` : ''}

                    ${turns.map((turn, i) => html`<${Turn} key=${i} id=${`${thread?.id}-${i}`} turn=${turn} />`)}
                    <${LiveTurn} text=${live.text} thought=${live.thought} progress=${live.progress} tools=${live.tools} cards=${live.cards} busy=${busy || runningElsewhere} />
                    ${!busy && !runningElsewhere && html`<${Choices} options=${openChoices} disabled=${disabled}
                        onPick=${(opt) => send(opt)} />`}
                    <${TurnError} message=${failure} fixHref=${fixHref} choices=${fixChoices}
                        onFreeModel=${lastAskRef.current && !busy ? () => switchToFreeModel(lastAskRef.current) : null}
                        onRetry=${lastAskRef.current && !busy ? () => send(lastAskRef.current) : null} />
                    <div ref=${bottomRef}></div>
                <//>

                ${!pinned && html`
                    <${ConversationJump}
                        onClick=${() => { releaseRef.current = 0; setPinned(true); bottomRef.current?.scrollIntoView({ block: 'end', behavior: 'smooth' }); }}>
                        ${tr('chat.jumpLatest', 'Jump to the latest')}
                    <//>`}

                ${disabled && status?.state ? html`<${ChatUnavailable} status=${status} />` : capped ? html`
                    <${ConversationCap}
                        title=${tr('chat.capTitle', 'This conversation has used up its free share.')}
                        body=${tr('chat.capBody', "Chat here runs on this server's own AI budget, and this session has reached its share (about 50,000 tokens). The conversation stays right here — nothing is lost. Two ways to keep going:")}
                        ways=${[
                            { loud: true, href: '/v1/profile?tab=ai', label: tr('chat.capOwnKey', 'Use your own key →') },
                            // The store is the one price door; a node without one offers only the key.
                            // While the store does not take orders the way is named, and leads nowhere.
                            storeHref() ? (storeOpensSoon()
                                ? { soon: true, label: tr('chat.capOwnPlaceSoon', 'Your own AIMEAT: available soon') }
                                : { href: storeHref(), newTab: true, label: tr('chat.capOwnPlace', 'Get your own AIMEAT →') }) : null,
                        ]} />` : html`
                <${Composer}
                    value=${draft}
                    onInput=${setDraft}
                    onSend=${() => send()}
                    onStop=${stop}
                    onSpeak=${speakToText}
                    onAttach=${attach}
                    attachments=${attachments}
                    onDropAttachment=${dropAttachment}
                    listening=${listening}
                    busy=${busy}
                    disabled=${disabled}
                    note=${disabled && !status?.state ? (status?.note ?? '') : ''} />`}
            <//>
        <//>
    `;
}
