/**
 * @file landing-v2.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The front page as the message frame says it (2026-09-14, TARGET-075): say what you
 *   want, then make sure it happens, and AIMEAT is where it happens. The page keeps the showroom's
 *   face (ink, sun, coral, capital headlines, hard shadows, the 80s pictures) and changes the order
 *   and the words. Every sentence names an outcome, never a capability.
 *
 *   THIS FILE HOLDS SECTIONS, NOT A PAGE. The front page is a layout of blocks the operator can
 *   arrange (views/surface/renderer.js), and views/surface/blocks-portal.js adapts these sections
 *   into it; views/landing.js keeps the same order as its fallback for the day the layout cannot be
 *   read. The showroom's own blocks (the counters, the store, the safety list) are reused where the
 *   frame keeps them.
 *
 *   The default order (operators can save another): the hero (the claim, the three steps, the wish box, the two doors, the picture) · the
 *   counters · ten seconds under the hood (six outcomes, then the question, then the answer that is
 *   the hinge of the whole page) · the slide projector (landing-v2-projector.js) · prompts and what
 *   they produced (landing-v2-cards.js) · the wall, the community first (same file) · the store ·
 *   ownership and AI processing limits · the safety list · the last word.
 * @structure Hero2 · Steps2 · WishBox2 · TenSeconds · LinuxLine · Close2
 * @usage import { Hero2, TenSeconds, LinuxLine, Close2 } from '/views/landing-v2.js';
 * @version-history
 *   2027-01-02 — The line on which AIs connect: Grok does on every plan, and Cursor is named Grok Build (Cursor), its name since 2026-11-30.
 *   2026-12-26 — Steps2 is exported: the page /v1/all (landing-all.js) shows the steps too.
 *   2026-12-23 — The connect action is named "Connect your AI", the name it has on every other page.
 *   v1.7.0 - 2026-12-13 - The hero shows the product film (landing-film.js) in place of the
 *     ribbon-cutting picture; `picture` still turns it off.
 *   v1.6.0 - 2026-11-28 - The connect action has one name on every public page (common.connectAiCta,
 *     "Connect the AI you already use"), and the note under the steps is the one statement of which
 *     AIs connect over MCP and which work only with a copied prompt (common.aiWorksWith), which the
 *     connect page, the use-with-AI page and the goal page read too. Step 1 no longer names a paid
 *     plan, and step 2 says connect.
 *   v1.5.1 - 2026-11-28 - GO with a session goes where the wish lands (landing-doors.js wishPath): the
 *     chat while it answers, the home while it does not.
 *   v1.5.0 - 2026-11-28 - One next step on the front page: "Plug in the AI you already use" stands
 *     under the headline as the page's one loud action, and the wish box below it is quiet. The last
 *     word ends on the same step, with the store as a quiet link. The link to the whole feature list
 *     left the hero's first line; the footer carries it. The "Founder #NN/50" line is gone: its
 *     number was never filled in.
 *   v1.4.0 - 2026-10-06 - "Get your own AIMEAT" and "Into the store" are StoreDoors: "Opens soon"
 *     while the store does not take orders (site.store_status "soon").
 *   v1.3.0 - 2026-09-19 - TARGET-080: three steps and what opens after them stand between the
 *     headline and the wish box, because an empty box asked a visitor for an idea before the page
 *     had said what is possible. The long paragraph left the hero; the steps say the same.
 *   v1.2.0 - 2026-09-17 - TARGET-078: ownership, AI processing limits and continuity in one block.
 *   v1.1.0 — 2026-09-15 — Built here, with itself: the kicker says it, and the ten seconds end on a
 *     frame of this very page. Jouni, as the proof of the hero's claim.
 *   v1.0.0 — 2026-09-14 — The front page. The sections are exported for the block registry and the
 *     page composition moved to the layout; /v1/portal-v2 is gone because /v1/portal is this now.
 *   v0.1.0 — 2026-09-14 — Design round, built to "Viestikehys normipopulaatiolle" (Marketing,
 *     doc-mu0fimbx8fkn) and TARGET-075.
 */
import { h } from 'preact';
import { useState, useEffect, useRef } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { StoreDoor } from '/components/StoreDoor.js';
import { showLoginModal } from '/js/services/auth.js';
import { storeWish, wishPath } from './landing-doors.js';
import { swallowed } from '/js/swallowed.js';
import { desktopDownloadUrl } from '/js/desktop-download.js';
import { HeroFilm } from '/views/landing-film.js';

// t() echoes the key when a translation is missing — fall back to readable English.
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };
// The one name of the action that connects the visitor's AI, and the one statement of which AIs
// connect: the same keys every public page reads (common.connectAiCta, common.aiWorksWith).
const CONNECT_AI = 'Connect your AI →';
const AI_WORKS_WITH = 'Connect over MCP: Claude on Pro or a higher plan, ChatGPT on a paid plan, Grok, Claude Code, Grok Build (Cursor), VS Code and Codex CLI. Only with a copied prompt: Gemini, Microsoft 365 Copilot and other AI chats without MCP. You paste the prompt into the chat and bring the answer back here.';

const hasJwt = () => {
  try { const raw = localStorage.getItem('aimeat_session'); return !!(raw && JSON.parse(raw)?.jwt); }
  catch (err) { swallowed('landing-v2: session read', err); return false; }
};

/**
 * The wish box with the frame's question. The showroom's box asks what to build; this one asks
 * what to get done, because the person is the operator and the building is the AI's part. The
 * rail underneath is the same: the wish is stored, a signed-in person lands in the chat with it,
 * a new person makes an account on the way and loses nothing (landing.js's auth listener moves
 * them on once the account exists).
 */
function WishBox2({ navigate }) {
  const [wish, setWish] = useState(() => {
    try { return new URLSearchParams(window.location.search).get('wish')?.trim() || ''; }
    catch (err) { swallowed('landing-v2: url wish', err); return ''; }
  });
  const go = (e) => {
    e.preventDefault();
    const text = wish.trim();
    if (!text) return;
    storeWish(text);
    // The chat while it answers, the home while it does not (landing-doors.js wishPath).
    if (hasJwt()) { wishPath().then((path) => navigate(path)); return; }
    showLoginModal({ tab: 'register', onLogin: () => window.dispatchEvent(new Event('aimeat-auth-change')) });
  };
  return html`
    <form class="ld-wish ld-wish--quiet" onSubmit=${go}>
      <input class="ld-wish-input" type="text" maxlength="500" value=${wish}
        onInput=${(e) => setWish(e.target.value)}
        placeholder=${tr('landing2.wishPh', 'What do you want done?')}
        aria-label=${tr('landing2.wishPh', 'What do you want done?')} />
      <button class="ld-wish-go" type="submit">${tr('landing.wishGo', 'GO')}</button>
    </form>`;
}

/** What it takes, in the order a person does it: a title and one line each. */
const STEPS = [
  ['landing2.step1Title', 'Bring the AI you already use',
    'landing2.step1Body', 'You keep the AI chat you already have. The line under these steps says which ones connect.'],
  ['landing2.step2Title', 'Connect it to AIMEAT',
    'landing2.step2Body', 'One connection, made once. Your AI gets tools, a memory and your own AIMEAT to work in. It is yours, and nothing happens there without your permission.'],
  ['landing2.step3Title', 'Then ask for what you need',
    'landing2.step3Body', 'You work in the chat you already use. There is no new interface to learn.'],
];
/** What a person can ask for once the three steps are done. */
const OPENS = [
  ['landing2.opens1', 'Apps, built in an hour.'],
  ['landing2.opens2', 'What you know, kept in your own AIMEAT and ready to reuse.'],
  ['landing2.opens3', 'Other people in the same work, each with their own AI.'],
  ['landing2.opens4', 'Your own products, and a shop to sell them in.'],
  ['landing2.opens5', 'Agents that do the work on their own, for you and for others who pay you.'],
];

/**
 * The three steps and what opens after them. They stand before the wish box on purpose (Jouni,
 * 2026-09-19, TARGET-080): a visitor who has not yet heard what is possible cannot fill an empty
 * box, and one who has read this can.
 */
export function Steps2() {
  return html`
    <div class="ld-v2-steps">
      <h2 class="ld-v2-steps-title">${tr('landing2.stepsTitle', 'Three steps, and your AI gets to work.')}</h2>
      <ol class="ld-v2-steps-list">
        ${STEPS.map(([titleKey, title, bodyKey, body], i) => html`
          <li class="ld-v2-step poster-row--thing" key=${titleKey}>
            <span class="poster-stat-number poster-stat-number--step">${i + 1}</span>
            <div class="ld-v2-step-text">
              <h3 class="ld-v2-step-title">${tr(titleKey, title)}</h3>
              <p class="ld-v2-step-body">${tr(bodyKey, body)}</p>
            </div>
          </li>`)}
      </ol>
      <p class="ld-v2-steps-note">${tr('common.aiWorksWith', AI_WORKS_WITH)}</p>
      <div class="ld-v2-opens">
        <h3 class="ld-v2-opens-label">${tr('landing2.opensLabel', 'After that, you can ask for:')}</h3>
        <ul class="ld-v2-opens-list">
          ${OPENS.map(([key, text]) => html`<li class="ld-v2-opens-item poster-panel" key=${key}>${tr(key, text)}</li>`)}
        </ul>
      </div>
    </div>`;
}

/**
 * The hero: the frame's claim in two lines, the one sentence under it, the three steps and what
 * opens after them, then the wish box, and the two doors with "plug in the AI you already use"
 * first, because that is the step the whole page turns on. The picture and the sticker are the
 * showroom's; `picture` is the block's one setting.
 */
export function Hero2({ navigate, picture = true }) {
  const go = (path) => (e) => { e.preventDefault(); navigate(path); };
  return html`
    <section class="ld-sh-hero">
      <div class="ld-v2-kickerrow">
        <span class="ld-sh-kicker">${tr('landing.showKicker', 'This is the demo. It runs for real, every day.')} ${tr('landing2.kickerBuilt', 'Built here, with itself.')}</span>
      </div>
      <h1 class="ld-sh-title ld-v2-title">
        <span>${tr('landing2.title1', 'Say what you want.')}</span>
        <span>${tr('landing2.title2', 'Then make sure it happens.')}</span>
      </h1>
      <p class="ld-sh-position">${tr('landing2.position', 'That is the whole job now. AIMEAT is where it happens.')}</p>
      <div class="ld-v2-doors">
        <a class="ld-sh-btn showroom-slab ld-sh-btn--hot showroom-slab--hot" href="/v1/connect-your-ai" onClick=${go('/v1/connect-your-ai')}>
          ${tr('common.connectAiCta', CONNECT_AI)}
        </a>
      </div>
      <${Steps2} />
      <div class="ld-sh-action ld-v2-action">
        <${WishBox2} navigate=${navigate} />
        <p class="ld-sh-lead">${tr('landing2.wishLead', 'Or type what you want and press GO. New here? You create an account in the same step, and nothing you typed is lost.')}</p>
        <div class="ld-v2-doors">
          <${StoreDoor} class="ld-sh-door showroom-door" label=${tr('landing2.getOwn', 'Get your own AIMEAT →')} />
        </div>
      </div>
      ${picture ? html`<${HeroFilm} />` : ''}
    </section>`;
}

/** The six outcomes, in the frame's order, then the question, then the answer. */
const FRAMES = [
  ['landing2.ten1', 'A website went up.'],
  ['landing2.ten2', 'A shop opened.'],
  ['landing2.ten3', 'An auction closed.'],
  ['landing2.ten4', 'The report went out.'],
  ['landing2.ten5', 'A 3D world got built.'],
  ['landing2.ten6', 'An agent started at seven, on schedule, and did it again.'],
];
const MORE = ['landing2.tenMore', 'And more. But why should you care?'];
const ANSWER = ['landing2.tenAnswer', 'Because your AI gets these capabilities, and you get them through it.'];
/** The last frame: this very page, as the proof of the claim. The picture is scripts/projector-shots.ts --only front. */
const SELF = ['landing2.tenSelf', 'Including this page. Built here, with itself.'];
// The `v` is the day the picture was taken: the server lets a browser keep it for a week.
const SELF_SHOT = '/img/frontdemo/front-page.png?v=2026-12-13';
const TEN_STEP_MS = 1400;

/**
 * Ten seconds under the hood: one outcome at a time, quickly, then a black frame with the
 * question, then the answer, then this page itself as the last proof. The run starts when the
 * section scrolls into view and stops at the last frame; a click on the stage steps it by hand,
 * and "play again" runs it once more. With reduced motion every frame is on screen at once,
 * because a sequence that cannot be paused is not one everybody can read.
 */
export function TenSeconds({ navigate }) {
  const total = FRAMES.length + 3;
  const [shotMissing, setShotMissing] = useState(false);
  const [idx, setIdx] = useState(0);
  const [running, setRunning] = useState(false);
  const [started, setStarted] = useState(false);
  const ref = useRef(null);
  const reduced = (() => {
    try { return window.matchMedia('(prefers-reduced-motion: reduce)').matches; }
    catch (err) { swallowed('landing-v2: reduced motion', err); return false; }
  })();

  // Start once, when the section is in view; a page that plays its film off-screen plays to nobody.
  useEffect(() => {
    if (reduced || started || !ref.current || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      if (entries.some(en => en.isIntersecting)) { setStarted(true); setRunning(true); io.disconnect(); }
    }, { threshold: 0.5 });
    io.observe(ref.current);
    return () => io.disconnect();
  }, [reduced, started]);

  useEffect(() => {
    if (!running) return undefined;
    const iv = setInterval(() => {
      setIdx((i) => {
        if (i + 1 >= total - 1) { setRunning(false); return total - 1; }
        return i + 1;
      });
    }, TEN_STEP_MS);
    return () => clearInterval(iv);
  }, [running, total]);

  const replay = () => { setIdx(0); setRunning(true); };
  const step = () => { setRunning(false); setIdx((i) => (i + 1) % total); };
  const phase = idx < FRAMES.length ? 'frame'
    : idx === FRAMES.length ? 'more'
    : idx === FRAMES.length + 1 ? 'answer'
    : 'self';
  const text = idx < FRAMES.length ? tr(...FRAMES[idx])
    : idx === FRAMES.length ? tr(...MORE)
    : idx === FRAMES.length + 1 ? tr(...ANSWER)
    : tr(...SELF);
  // The last frame carries the page's own picture behind its sentence; a missing file leaves a
  // named placeholder rather than a broken image.
  const selfPicture = shotMissing
    ? html`<span class="ld-v2-self-ph">${tr('landing2.tenSelfPh', 'aimeat.io front page')}</span>`
    : html`<img class="ld-v2-self-img" src=${SELF_SHOT} alt=${tr('landing2.tenSelfPh', 'aimeat.io front page')} onError=${() => setShotMissing(true)} />`;

  return html`
    <section class="ld-v2-ten" ref=${ref}>
      <h2 class="ld-sh-h2 ld-v2-h2-row">
        <span>${tr('landing2.tenTitle1', 'Ten seconds')}</span>
        <span class="ld-sh-accent">${tr('landing2.tenTitle2', 'under the hood')}</span>
      </h2>
      ${reduced ? html`
        <div class="ld-v2-ten-all">
          ${FRAMES.map(([k, f], i) => html`<div class=${`ld-v2-frame poster-frame ld-v2-frame--${i % 3} ${i % 3 === 0 ? 'showroom-slab--sun' : ''}`} key=${k}>${tr(k, f)}</div>`)}
          <div class="ld-v2-frame poster-frame ld-v2-frame--more">${tr(...MORE)}</div>
          <div class="ld-v2-frame poster-frame ld-v2-frame--answer showroom-slab--sun">${tr(...ANSWER)}</div>
          <div class="ld-v2-frame poster-frame ld-v2-frame--self">${selfPicture}<span class="ld-v2-self-text">${tr(...SELF)}</span></div>
        </div>` : html`
        <div class=${`ld-v2-stage ld-v2-stage--${phase} ld-v2-frame--${idx % 3} ${(phase === 'frame' && idx % 3 === 0) || phase === 'answer' ? 'showroom-slab--sun' : ''}`} role="button" tabindex="0"
          aria-live="polite" onClick=${step}
          onKeyDown=${(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); step(); } }}>
          ${phase === 'self' ? html`<div class="ld-v2-self" key="self">${selfPicture}<span class="ld-v2-self-text">${text}</span></div>`
            : html`<span class="ld-v2-stage-text" key=${idx}>${text}</span>`}
        </div>
        <div class="ld-v2-ten-bar">
          <div class="ld-v2-dots" aria-hidden="true">
            ${Array.from({ length: total }, (_, i) => html`<span class=${`ld-v2-dot ${i === idx ? 'is-on' : ''} ${i >= FRAMES.length ? 'ld-v2-dot--end' : ''}`} key=${i}></span>`)}
          </div>
          <button type="button" class="btn-outline ld-v2-replay" onClick=${replay}>${tr('landing2.tenReplay', 'Play again')}</button>
        </div>`}
      <p class="ld-v2-ten-after">
        ${tr('landing2.tenAfter', 'Nothing new to learn. You keep talking to the AI you already use, and it gets these capabilities here.')}
        ${' '}
        <a href="/v1/connect-your-ai" onClick=${(e) => { e.preventDefault(); navigate('/v1/connect-your-ai'); }}>${tr('common.connectAiCta', CONNECT_AI)}</a>
      </p>
    </section>`;
}

/**
 * Ownership with its hosting, AI processing and licence limits. The stable block id lets
 * operators move it without losing their saved layout.
 */
export function LinuxLine() {
  const continuity = tr('landing2.linuxContinuity', 'The protocol and server software are open source under the MIT license. What you build remains yours. If we are sold or stop operating, you can continue running that software yourself with your data.');
  const [beforeMit, afterMit] = continuity.split('MIT');
  return html`
    <section class="ld-sh-box poster-aside ld-v2-linux">
      <h2 class="ld-sh-box-label">${tr('landing2.linuxLabel', 'You own your data and your AI memory.')}</h2>
      <p>${tr('landing2.linuxText', 'Run your own AIMEAT on a server in the EU or on your own computer. Your data and saved AI memory are stored there. You decide who can access them.')}</p>
      <p>${tr('landing2.linuxAi', 'Cloud AI processes the information you send to it, even when you use your own API key. A local model lets you keep AI processing on your own computer.')}</p>
      <p>${afterMit === undefined ? continuity : html`${beforeMit}<a href="https://github.com/miikkij/aimeat-protocol/blob/main/LICENSE" target="_blank" rel="noopener">MIT</a>${afterMit}`}</p>
      <a class="showroom-door" href="/v1/business">${tr('landing2.linuxBusiness', 'AIMEAT for your business →')}</a>
      <!-- "or on your own machine" above had no way to act on it until 2026-09-18: the desktop
           app was built but nothing on this site linked to it. The link is for the visitor's own
           platform and carries no version; /js/desktop-download.js decides, and sends a phone or
           an unknown platform to the release page, where every file is listed. -->
      <a class="showroom-door" href=${desktopDownloadUrl()}>${tr('landing.heroGetApp', 'Install on your computer →')}</a>
    </section>`;
}

/**
 * The last word: the name's reading guide as one line, the page's one next step (connect the AI
 * the visitor already uses), and the store and the whole feature list as quiet links.
 */
export function Close2({ navigate }) {
  const toConnect = (e) => {
    e.preventDefault();
    if (typeof navigate === 'function') navigate('/v1/connect-your-ai');
    else window.location.assign('/v1/connect-your-ai');
  };
  return html`
    <section class="ld-sh-close">
      <p class="ld-v2-close-line">
        <span>${tr('landing2.closeWork', 'AI & me at work.')}</span>
        <span>${tr('landing2.closeShop', 'AI & me at the shop.')}</span>
        <span>${tr('landing2.closeSeven', 'AI & me at 7 am.')}</span>
      </p>
      <div class="ld-sh-close-actions">
        <a class="ld-sh-btn showroom-slab ld-sh-btn--hot showroom-slab--hot" href="/v1/connect-your-ai" onClick=${toConnect}>${tr('common.connectAiCta', CONNECT_AI)}</a>
        <${StoreDoor} class="ld-sh-door showroom-door" label=${tr('landing.closeStore', 'Into the store')} />
      </div>
    </section>`;
}
