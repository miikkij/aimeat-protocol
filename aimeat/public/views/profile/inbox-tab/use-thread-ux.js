/**
 * @file public/views/profile/inbox-tab/use-thread-ux.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Thread-pane UX hooks for the profile Inbox tab: useThreadAutoScroll (jump to the
 *   latest message on open / near-bottom follow / a single one-time jump when a NEW message arrives —
 *   never a sticky pin), useMobileComposerKeyboard (≤760px: publishes the on-screen keyboard's
 *   height as --inbox-kb from visualViewport and scrolls the composer into view on focus) and
 *   useAttachmentUrlRefresh (re-mints expiring presigned attachment URLs while a thread is open).
 *   Extracted from inbox-tab.js to satisfy max-file-lines.
 * @usage import { useThreadAutoScroll, useMobileComposerKeyboard } from './inbox-tab/use-thread-ux.js';
 * @version-history
 *   v1.12.1 — 2026-12-26 — Comment: what a log out leaves of the sent broadcasts (Jouni, 2026-12-26).
 *   v1.12.0 — 2026-12-25 — The sent broadcasts are kept per person (security review portion 55).
 *   v1.11.0 — 2026-10-19 — The open phone pane is pinned to the visible area (js/visual-viewport.js,
 *     --vv-top / --vv-height) instead of top 0 plus a measured --conversation-avail, which iOS left
 *     behind the keyboard: a reply from a notification could not see its own input. The measurement
 *     also runs when a field loses focus.
 *   v1.10.0 — 2026-09-26 — The panes are the ConversationPane component: the measurement reads
 *     .conversation-panes (open: --open) and publishes --conversation-desk-avail / --conversation-avail.
 *   v1.9.0 — 2026-09-26 — The composer is the Composer component (.poster-composer) and the thread the Thread
 *     component (.message-thread); the two selectors follow them.
 *   v1.8.0 — 2026-09-25 — The Settings & Controls frame and its side menu are library components (SettingsFrame, SideMenu; settings-frame.css, side-menu.css); the old .pf-shell, .pf-side- and .pf-content names are gone (UI consolidation phase 5, a move).
 *   v1.7.0 — 2026-08-29 — --inbox-desk-avail is published on every width, so the phone's list view is
 *     measured too instead of assuming a header height.
 *   v1.6.1 — 2026-08-29 — The desktop pane is measured against .page-content's bottom edge minus the
 *     shell's padding, not the window: the window measure overshot by the padding and the page scrolled.
 *   v1.6.0 — 2026-08-18 — useMobileComposerKeyboard also measures the DESKTOP pane: --inbox-desk-avail
 *     is the real distance from the messenger top edge to the bottom of the window, so the pane stops
 *     guessing how much shell sits above it.
 *   v1.5.0 — 2026-08-04 — Add useAttachmentUrlRefresh: while a thread is open, a 15 min tick re-mints
 *     presigned attachment URLs approaching their 1 h token expiry — a download click in a long-open
 *     tab hit a dead token (410 → the browser's bare "Couldn't download"). useRecentBroadcasts moved
 *     here from inbox-tab.js (max-file-lines).
 *   v1.4.0 — 2026-07-21 — useThreadAutoScroll: on OPEN, keep re-pinning to the bottom for ~2.5s while late
 *     content (images, link previews, long histories) grows the thread, instead of a single jump that left
 *     a big thread stuck partway up. Re-pins only on real height growth; aborts the moment the reader
 *     scrolls up.
 *   v1.3.0 — 2026-07-21 — Add useLinkPreviewToggle: persisted global on/off for the message link-preview
 *     cards (default ON); the ThreadPanel head button flips it.
 *   v1.2.0 — 2026-07-19 — useThreadAutoScroll now suppresses the one-time new-message jump while the
 *     composer is focused (near-bottom follow still applies). This lets the inbox reload the open thread
 *     on EVERY 'messages' live-update — so incoming messages render immediately even while you're typing
 *     a reply — without yanking the scroll/caret (the old fix instead skipped the whole reload).
 *   v1.0.0 — 2026-07-17 — Extracted from inbox-tab.js (max-file-lines) alongside the new mobile
 *     keyboard handling + one-time new-message auto-scroll.
 *   v1.1.0 — 2026-07-18 — Rework useMobileComposerKeyboard(mode): MEASURE available height (body top →
 *     visualViewport bottom) as `--inbox-avail` instead of the `dvh − keyboard` double-count that collapsed
 *     the messenger on Android Chrome; drop the composer scrollIntoView(center) that left a dead gap.
 */
import { useEffect, useRef, useState } from 'preact/hooks';
import { resolveThreadAttachmentUrls } from './helpers.js';
import { attachmentUrl } from '/js/services/messages.js';
import { trackVisualViewport } from '/js/visual-viewport.js';
import { readOwn, writeOwn } from '/js/person-copies.js';

const LINK_PREVIEWS_KEY = 'aimeat.inbox.linkPreviews';
const BC_STORE = 'aimeat.inbox.broadcasts';

/** Recent broadcasts/polls the user sent — tracked in localStorage so results stay re-accessible, per
 *  person (js/person-copies.js). A log out takes the title out of each entry and leaves the way to the
 *  results: this list is the only one (js/leave-browser.js).
 *  Moved here from inbox-tab.js (max-file-lines). */
export function useRecentBroadcasts() {
  const [recentBroadcasts, setRecentBroadcasts] = useState([]);
  useEffect(() => { try { setRecentBroadcasts(JSON.parse(readOwn(BC_STORE) || '[]')); } catch { /* none */ } }, []);   // eslint-disable-line aimeat/no-silent-catch -- none
  const trackBroadcast = (entry) => setRecentBroadcasts(prev => {
    const next = [entry, ...prev.filter(b => b.id !== entry.id)].slice(0, 30);
    writeOwn(BC_STORE, JSON.stringify(next));
    return next;
  });
  return { recentBroadcasts, trackBroadcast };
}

/** Presigned attachment URLs carry a 1 h token. While a thread stays open (no reload, no SSE
 *  traffic), the links in the DOM would outlive their tokens and every download click would fail.
 *  A 15 min tick re-runs the resolver: entries younger than the reuse window (helpers.
 *  ATTACHMENT_URL_REUSE_MS) come back from cache (no network), entries approaching expiry get a
 *  fresh token before it dies. */
export function useAttachmentUrlRefresh(activeConv, activeConvRef, threadRef, urlCacheRef, setUrlMap) {
  useEffect(() => {
    if (!activeConv) return undefined;
    const iv = setInterval(async () => {
      const conv = activeConvRef.current;
      if (!conv) return;
      const prevMap = urlCacheRef.current.map || {};
      const cache = await resolveThreadAttachmentUrls(threadRef.current, conv.conversationId, urlCacheRef.current, attachmentUrl);
      if (activeConvRef.current?.conversationId !== conv.conversationId) return;   // user switched threads mid-fetch
      urlCacheRef.current = cache;
      // Only re-render when a URL actually changed — an all-fresh tick must not touch <img>/<audio> src.
      const keys = Object.keys(cache.map);
      if (keys.length !== Object.keys(prevMap).length || keys.some(k => cache.map[k] !== prevMap[k])) setUrlMap(cache.map);
    }, 15 * 60 * 1000);
    return () => clearInterval(iv);
    // The refs are stable — the open conversation is the real trigger.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeConv]);
}

/** Persisted global toggle for the link-preview cards (default ON). Returns the flag + a toggler that
 *  writes the choice to localStorage. Per-card dismissal is owned separately by /components/LinkPreview.js. */
export function useLinkPreviewToggle() {
  const [showLinkPreviews, setShow] = useState(() => {
    try { return localStorage.getItem(LINK_PREVIEWS_KEY) !== 'off'; } catch { return true; }
  });
  const toggleLinkPreviews = () => setShow((v) => {
    try { localStorage.setItem(LINK_PREVIEWS_KEY, v ? 'off' : 'on'); } catch { /* quota */ }   // eslint-disable-line aimeat/no-silent-catch -- quota
    return !v;
  });
  return { showLinkPreviews, toggleLinkPreviews };
}

/** Auto-scroll policy for the open thread: jump to the latest message when a thread is OPENED, follow
 *  when the reader is already near the bottom, and when a genuinely NEW message arrives (last message
 *  id changed) jump down ONCE — a single jump, not a sticky pin, so scrolling back up afterwards is
 *  never fought. Content-only refreshes (same last message — receipts, url re-resolves) never move the
 *  scroll. lastScrolledConvRef distinguishes a fresh open from an in-place update, and we wait for
 *  content (thread.length) so an async load still lands at the bottom on open. */
export function useThreadAutoScroll(msgsRef, mode, thread, activeConv) {
  const lastScrolledConvRef = useRef(null);
  const lastMsgIdRef = useRef(null);
  useEffect(() => {
    const el = msgsRef.current;
    if (mode !== 'thread' || !el || thread.length === 0) return undefined;
    const convKey = activeConv?.peerGhii ?? activeConv?.id ?? null;
    const lastId = thread[thread.length - 1]?.id ?? null;
    const isNewOpen = lastScrolledConvRef.current !== convKey;
    const hasNewMsg = !isNewOpen && lastMsgIdRef.current !== null && lastId !== lastMsgIdRef.current;
    const nearBottom = el.scrollHeight - el.scrollTop - el.clientHeight < 160;
    // While you're typing a reply, a live-updated new message must still RENDER but must not yank the
    // scroll out from under the caret — so suppress the one-time new-message jump when the composer is
    // focused (near-bottom follow still applies: if you were already at the bottom you keep following).
    const ae = typeof document !== 'undefined' ? document.activeElement : null;
    const composing = ae instanceof HTMLElement && !!ae.closest('.poster-composer');
    lastScrolledConvRef.current = convKey;
    lastMsgIdRef.current = lastId;

    if (isNewOpen) {
      // Opening a thread: jump to the newest message, then KEEP re-pinning to the bottom for a short
      // window. The final bottom isn't known yet at this point — late content grows the thread (images,
      // link-preview cards, markdown) AND the pane's own height changes as the composer/keyboard settle,
      // either of which opens a gap the single jump can't catch (and the effect won't re-fire — urlMap
      // isn't a dep). So each frame: if a gap has opened, re-pin. `expected` tracks our own set so a real
      // user scroll (which moves away from it) aborts the loop instead of being fought.
      el.scrollTop = el.scrollHeight;
      let raf = 0, expected = el.scrollTop, aborted = false;
      const deadline = performance.now() + 2500;
      const onScroll = () => { if (Math.abs(el.scrollTop - expected) > 40) aborted = true; };
      el.addEventListener('scroll', onScroll, { passive: true });
      const stop = () => { cancelAnimationFrame(raf); el.removeEventListener('scroll', onScroll); };
      const step = (now) => {
        if (aborted) { stop(); return; }
        if (el.scrollHeight - el.scrollTop - el.clientHeight > 4) { el.scrollTop = el.scrollHeight; expected = el.scrollTop; }
        if (now < deadline) raf = requestAnimationFrame(step); else stop();
      };
      raf = requestAnimationFrame(step);
      return stop;   // cancel the pin loop if the thread changes / unmounts
    }
    if (nearBottom || (hasNewMsg && !composing)) el.scrollTop = el.scrollHeight;
    return undefined;
    // msgsRef is a stable ref object — the content deps below are the real triggers.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [thread, mode, activeConv]);
}

/** Mobile keyboard ergonomics. The open pane on a phone is pinned to the visual viewport, the area a
 *  person can actually see with the keyboard up (js/visual-viewport.js publishes its top and height, and
 *  conversation-pane.css reads them), so the composer sits right on the keyboard on iOS as well as on
 *  Android, with the thread filling the rest. We deliberately do NOT scrollIntoView the composer (that
 *  centered it and created a gap); instead we keep the message list pinned to the bottom. This hook also
 *  measures the closed and desktop panes (--conversation-desk-avail). */
export function useMobileComposerKeyboard(mode) {
  const syncRef = useRef(() => {});
  useEffect(() => {
    const vv = window.visualViewport;
    const root = document.documentElement;
    const isNarrow = () => window.matchMedia('(max-width: 760px)').matches;
    const viewport = trackVisualViewport();
    const sync = () => {
      const body = document.querySelector('.conversation-panes');
      if (!body) { root.style.removeProperty('--conversation-desk-avail'); return; }

      // DESKTOP: the messenger used to be `100vh - 300px`, a guess at how much shell sits above it.
      // Measured on a 1280x900 window it left 94px of dead space below the pane AND still scrolled the
      // page, while the conversation itself got 229px. The distance to the top edge is a thing the
      // browser knows, so ask it instead of guessing: everything below the pane is the pane's.
      // The pane ends where its SCROLL REGION ends, not where the window does: .page-content is the
      // only thing that scrolls and the profile shell pads its bottom, so a pane measured against
      // the window overshot by that padding and the page scrolled by exactly that much (33px on a
      // 1440x900 window, the messenger sliding under the crumb). Ask the region and its padding.
      // The same number serves the phone's list view, where a fixed "100dvh - 168px" assumed a
      // header the poster mast no longer matches.
      const top = body.getBoundingClientRect().top;
      const region = body.closest('.page-content');
      const shell = body.closest('.settings-frame-content') || body.closest('.pf');
      const bottom = region ? region.getBoundingClientRect().bottom : window.innerHeight;
      const pad = shell ? (parseFloat(getComputedStyle(shell).paddingBottom) || 0) : 20;
      const deskAvail = Math.max(isNarrow() ? 240 : 320, Math.round(bottom - top - pad - 8));
      root.style.setProperty('--conversation-desk-avail', `${deskAvail}px`);
      // The OPEN pane on a phone is pinned to the visible area itself (--vv-top / --vv-height from
      // js/visual-viewport.js, read by conversation-pane.css), which holds on iOS as well as on
      // Android; it used to be top 0 plus a height measured here, which only Android kept above the
      // keyboard (a reply from a notification, 2026-10-19).
      viewport.sync();
    };
    syncRef.current = sync;
    const onFocusIn = (e) => {
      if (!isNarrow()) return;
      const el = e.target;
      if (!(el instanceof HTMLElement) || !el.closest('.poster-composer')) return;
      // The keyboard animates in — re-measure as the viewport settles, then keep the latest messages in view.
      setTimeout(sync, 120); setTimeout(sync, 360);
      setTimeout(() => { const m = document.querySelector('.message-thread'); if (m) m.scrollTop = m.scrollHeight; }, 380);
    };
    // When the keyboard goes away, the visible area grows back; read it once it has settled.
    const onFocusOut = () => { if (isNarrow()) setTimeout(sync, 360); };
    if (vv) { vv.addEventListener('resize', sync); vv.addEventListener('scroll', sync); }
    window.addEventListener('resize', sync);
    window.addEventListener('focusin', onFocusIn);
    window.addEventListener('focusout', onFocusOut);
    sync();
    return () => {
      if (vv) { vv.removeEventListener('resize', sync); vv.removeEventListener('scroll', sync); }
      window.removeEventListener('resize', sync);
      window.removeEventListener('focusin', onFocusIn);
      window.removeEventListener('focusout', onFocusOut);
      viewport.stop();
    };
  }, []);
  // Re-measure when the panel opens/closes (mode change) — no viewport event fires on a pure route switch.
  useEffect(() => {
    const raf = requestAnimationFrame(() => syncRef.current());
    const t = setTimeout(() => syncRef.current(), 220);
    return () => { cancelAnimationFrame(raf); clearTimeout(t); };
  }, [mode]);
}
