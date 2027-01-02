/**
 * @file landing-doors.js
 * @description The landing page's ways in, and the ownership question they lead to: the wish box
 *   ("say what you need and press GO"), the connect-your-own-AI invitation, and the owner-or-tenant
 *   hero.
 *
 *   Extracted from landing.js unchanged when that file reached 789 of its 800 allowed lines.
 *
 *   THE WISH RAIL. What the visitor types travels as sessionStorage 'aimeat.wish' and the chat
 *   composer drains it into the draft — never auto-sent, the person reads it and presses send.
 *   sessionStorage for the same reason the builder draft uses it: an unfinished thought belongs to
 *   this tab, not to the machine. Signed in it lands in the composer; signed out it survives
 *   registration and lands in the same place. On a node whose chat cannot answer it lands on the
 *   home instead, as the person's first task (wishPath, js/wish-rail.js, views/home/wish-task.js).
 *
 *   CONNECT IS THE SECOND DOOR, and in the chat-first model the bigger one. It was invisible on
 *   this page until 2026-08-07 — "MCP" appeared three times, never in a heading or a button, and
 *   the guided path lived behind the profile menu (UX-remake v3, P1, measured). It is named in
 *   plain language on purpose: "Hello MCP" is jargon to the person this door is for.
 * @structure storeWish · hasStoredWish · wishPath · hasJwt · sendWish · WishBox · ConnectInvite · BuildHero
 * @usage import { WishBox, ConnectInvite, BuildHero, storeWish, hasStoredWish, wishPath, sendWish } from './landing-doors.js';
 * @version-history
 *   2027-01-02 — The line on which AIs connect: Grok does on every plan, and Cursor is named Grok Build (Cursor), its name since 2026-11-30.
 *   v1.2.0 — 2026-12-26 — sendWish(): what WishBox does with the wish, exported for the new front page
 *     (landing-focus.js). WishBox behaves as before.
 *   2026-12-23 — The connect action is named "Connect your AI", the name it has on every other page.
 *   v1.1.1 — 2026-11-28 — The connect block's note is common.aiWorksWith, the one statement of which
 *     AIs connect; landing.connectWorks is gone.
 *   v1.1.0 — 2026-11-28 — wishPath(): a signed-in person with a waiting wish goes to the chat while it
 *     answers and to the home while it does not, where the wish is the first task (js/wish-rail.js).
 *   v1.0.2 — 2026-10-06 — The hero's "Pricing" link is a StoreDoor: "Opens soon" while the store does
 *     not take orders (site.store_status "soon").
 *   v1.0.1 — 2026-08-29 — The connect block's button leads to the connect story (/v1/connect-your-ai).
 *   v1.0.0 — 2026-08-26 — Pure extraction from landing.js v5.3.0. No behaviour change.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { siteLink, hasSite } from '/js/site.js';
import { StoreDoor } from '/components/StoreDoor.js';
import { showLoginModal } from '/js/services/auth.js';
import { Collapsible } from '/components/Collapsible.js';
import { swallowed } from '/js/swallowed.js';
import { desktopDownloadUrl } from '/js/desktop-download.js';
import { apiGet } from '/js/api.js';
import { wishLanding } from '/js/wish-rail.js';

// t() echoes the key when a translation is missing — fall back to readable English.
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/* The wish rail: what the visitor typed travels as sessionStorage 'aimeat.wish' and the chat
   composer drains it into the draft — never auto-sent, the person reads it and presses send. */
const WISH_KEY = 'aimeat.wish';

export function storeWish(text) {
  try { sessionStorage.setItem(WISH_KEY, text); } catch (err) { swallowed('landing: store wish', err); }
}

export function hasStoredWish() {
  try { return !!sessionStorage.getItem(WISH_KEY); } catch (err) { swallowed('landing: read wish', err); return false; }
}

/** Where a signed-in person with a waiting wish goes: the chat while it answers, else the home (js/wish-rail.js). */
export function wishPath() {
  return wishLanding(() => apiGet('/v1/chat/status').then((r) => r?.data ?? null));
}

function hasJwt() {
  try { const raw = localStorage.getItem('aimeat_session'); return !!(raw && JSON.parse(raw)?.jwt); }
  catch (err) { swallowed('landing: read session', err); return false; }
}

/**
 * Keep the wish in this tab and take the person on with it: with a session to where the wish lands,
 * without one to making an account. Nothing happens for an empty wish.
 */
export function sendWish(wish, navigate) {
  const text = String(wish ?? '').trim();
  if (!text) return;
  storeWish(text);
  if (hasJwt()) { wishPath().then((path) => navigate(path)); return; }
  // The auth modal is the real thing; Landing's auth-change listener routes to the chat
  // when a wish is waiting. If the auth library has not loaded, the wish keeps sitting in
  // the box — a dead click, but never a lost sentence.
  showLoginModal({ tab: 'register', onLogin: () => window.dispatchEvent(new Event('aimeat-auth-change')) });
}

/* One field, one button. The answer to "what is this place" is the visitor's own need coming
   back as a thing, and this is the door that promise walks through: signed in you land in the
   chat with your words already in the composer, new here you register on the way and land in
   the same place. */
export function WishBox({ navigate }) {
  // Prefilled from ?wish= so the wiifm page's GO box and this one are the same box.
  const [wish, setWish] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('wish')?.trim() || ''; }
    catch (err) { swallowed('landing: url wish', err); return ''; }
  });

  const go = (e) => {
    e.preventDefault();
    sendWish(wish, navigate);
  };

  return html`
    <form class="ld-wish" onSubmit=${go}>
      <input class="ld-wish-input" type="text" maxlength="500" value=${wish}
        onInput=${(e) => setWish(e.target.value)}
        placeholder=${tr('landing.wishPh', 'What do you need?')}
        aria-label=${tr('landing.wishPh', 'What do you need?')} />
      <button class="btn-primary ld-wish-go" type="submit">${tr('landing.wishGo', 'GO')}</button>
    </form>
  `;
}

/**
 * The SECOND door: connect the AI you already use to this node, and the whole system runs from
 * that chat.
 */
export function ConnectInvite({ onNavigate }) {
  const [open, setOpen] = useState(false);
  return html`
    <section class="ld-invite">
      <${Collapsible}
        title=${html`
          <span class="ld-invite-title">${tr('landing.connectTitle', 'Connect your AI')}</span>
          <span class="ld-invite-sub">${tr('landing.connectSub', 'Five minutes. After it, you run all of this from your own chat: notes, documents, team knowledge, agents.')}</span>
        `}
        open=${open} onToggle=${() => setOpen(o => !o)}>
        <div class="ld-loop">
          <span class="ld-loop-step">① ${tr('landing.connectLoop1', 'Add this server as a connector in your AI tool')}</span>
          <span class="ld-loop-arrow">→</span>
          <span class="ld-loop-step">② ${tr('landing.connectLoop2', 'Run one prompt that proves the connection works')}</span>
          <span class="ld-loop-arrow">→</span>
          <span class="ld-loop-step">③ ${tr('landing.connectLoop3', 'Your chat can now read and write your own space here')}</span>
        </div>
        <p class="ld-connect-note">${tr('common.aiWorksWith', 'Connect over MCP: Claude on Pro or a higher plan, ChatGPT on a paid plan, Grok, Claude Code, Grok Build (Cursor), VS Code and Codex CLI. Only with a copied prompt: Gemini, Microsoft 365 Copilot and other AI chats without MCP. You paste the prompt into the chat and bring the answer back here.')} ${tr('connectStory.guidedChecks', 'The guided path checks your setup at every step.')}</p>
        <div class="ld-connect-cta">
          <a class="btn-primary" href="/v1/connect-your-ai"
            onClick=${(e) => { e.preventDefault(); onNavigate('/v1/connect-your-ai'); }}>
            ${tr('landing.connectCta', 'Open the guided path →')}
          </a>
          <span class="ld-connect-hint">${tr('landing.connectAccount', 'Requires an account: the connection is made to your own AIMEAT.')}</span>
        </div>
      <//>
    </section>
  `;
}

export function BuildHero({ onNavigate }) {
  // ONE primary action. This section used to carry four buttons of equal weight, which asks the
  // visitor to choose before they know enough to choose. It also sits BELOW the generator now, so
  // its old "Build something, free" button duplicated the copy button directly above it — the
  // remaining paths are the ones a person reaches for AFTER the ownership question lands.
  return html`
    <section class="ld-hero2">
      <p class="ld-hero2-kicker">${tr('landing.heroKicker', 'Two roles in the agent economy.')}</p>
      <h1 class="ld-hero2-title">${tr('landing.heroTitle', 'Owner, or tenant. Which one do you want to be?')}</h1>
      <p class="ld-hero2-sub">${tr('landing.heroSub', 'Your memory, your agents, your balance sheet. On a rented platform you build a tool and pay for it. Here the tool can bill someone else, and it is yours.')}</p>
      <div class="ld-hero2-cta">
        <a class="btn-primary" href="/v1/business" onClick=${(e) => { e.preventDefault(); onNavigate('/v1/business'); }}>${tr('landing.heroCtaBusiness', 'AIMEAT for business →')}</a>
      </div>
      <div class="ld-hero2-more">
        <a href="https://github.com/miikkij/aimeat-protocol/releases/latest" target="_blank" rel="noopener">${tr('landing.heroGetOwn', 'Run on your own server →')}</a>
        <!-- The desktop app, for the visitor's own platform (Windows, Apple-silicon Mac or Linux),
             at an address that never carries a version; the release page when no build fits.
             /js/desktop-download.js decides. -->
        <a href=${desktopDownloadUrl()}>${tr('landing.heroGetApp', 'Install on your computer →')}</a>
        ${hasSite('learn') ? html`<a href=${siteLink('learn')} target="_blank" rel="noopener">${tr('landing.ecLinkShort', 'Learn it hands-on, free →')}</a>` : ''}
        <${StoreDoor} label=${tr('landing.heroPricing', 'Pricing →')} />
      </div>
    </section>
  `;
}
