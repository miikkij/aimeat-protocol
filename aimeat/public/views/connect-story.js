/**
 * @file connect-story.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Connect the AI you already use, as a page (/v1/connect-your-ai): four beats in the
 *   order the guided path (profile → Connections, the Hello MCP panel) makes them happen, told
 *   before the account exists. It exists because the front page's "Connect the AI you already
 *   use" door led a signed-out visitor to an empty profile that said "sign in to see your
 *   agents", which is the road ending in a wall. The page tells the road, then opens the door:
 *   create the account or sign in, and land on the guided path itself.
 *
 *   THE COPY IS THE FRONT PAGE'S. The statement of which AIs connect is the one every public page
 *   reads (common.aiWorksWith), and the five-minute promise is the front page's connect block's
 *   (landing.connectSub), so the pages cannot say different things.
 * @structure BEATS · BeatRail · default export ConnectStory({ navigate })
 * @usage routed at /v1/connect-your-ai by spa.html; listed in routes/portal.ts spaRoutes
 * @version-history
 *   2027-01-02 — The line on which AIs connect: Grok does on every plan, and Cursor is named Grok Build (Cursor), its name since 2026-11-30.
 *   v1.4.0 -- 2026-12-26 -- An account on the new view without a connected AI goes to the starting
 *     card on the home, where the steps are; the others go to the guide in the settings as before.
 *   v1.3.0 -- 2026-11-28 -- "Works with" is common.aiWorksWith, the one statement of which AIs
 *     connect over MCP and which only with a copied prompt; the row of pictures shows only AI chats
 *     that connect (Claude, ChatGPT, Grok), where Copilot, Gemini, DeepSeek and LM Studio stood over
 *     a line that left them out. The kicker no longer speaks of paying.
 *   v1.2.0 -- 2026-11-28 -- The second step shows this AIMEAT's own MCP address (location.origin + /v1/mcp,
 *     as /v1/start's playbook builds it) with a copy button, so "one address, one minute" has the
 *     address on the page. The three lines under it lose their numbers (they repeated the step
 *     numbers), and the AI names read as a plain row of names, not as buttons.
 *   v1.1.1 -- 2026-11-15 -- The fallbacks say steps, a connection and "Your account", as en.json does,
 *     in place of a road and a door.
 *   v1.1.0 -- 2026-09-13 -- Compose the existing ink top rule from poster.css.
 *   2026-09-13 -- V2: compose showroom actions and asides from shared shape classes.
 *   v1.0.0 — 2026-08-29 — Initial, on the build-story page's shapes (build-story.css, bs- prefix).
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { showLoginModal, getSession } from '/js/services/auth.js';
import { apiGet } from '/js/api.js';
import { swallowed } from '/js/swallowed.js';
import { CopyButton } from '/components/CopyButton.js';

// t() echoes the key when a translation is missing — fall back to readable English.
const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

const BEATS = [
  { id: 'pick', label: () => tr('connectStory.beat1', 'Pick the AI you already use') },
  { id: 'plug', label: () => tr('connectStory.beat2', 'Connect the AI') },
  { id: 'prove', label: () => tr('connectStory.beat3', 'Check with one prompt') },
  { id: 'run', label: () => tr('connectStory.beat4', 'Run everything from your chat') },
];

// Only the AI chats the statement below says connect over MCP (common.aiWorksWith): a picture of
// Copilot or Gemini over a line that says they work only with a copied prompt read as a promise.
const PLATFORMS = [
  { id: 'claude', name: 'Claude' },
  { id: 'chatgpt', name: 'ChatGPT' },
  { id: 'grok', name: 'Grok' },
];

const GUIDED_PATH = '/v1/profile?tab=mcp';

/** The four beats, stuck to the side; the one on screen is lit. */
function BeatRail({ current }) {
  const go = (id) => (e) => { e.preventDefault(); document.getElementById('beat-' + id)?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  return html`
    <nav class="bs-rail" aria-label=${tr('connectStory.railLabel', 'The four steps')}>
      <span class="bs-rail-label">${tr('connectStory.railLabel', 'The four steps')}</span>
      ${BEATS.map((b, i) => html`
        <a key=${b.id} class=${`bs-rail-item ${current === b.id ? 'is-on' : ''}`} href=${'#beat-' + b.id} onClick=${go(b.id)}>
          <span class="bs-rail-num">${i + 1}</span>${b.label()}
        </a>`)}
    </nav>`;
}

export default function ConnectStory({ navigate }) {
  // The address an AI tool's connector takes: this AIMEAT's MCP endpoint, built the way the
  // /v1/start playbook builds it (views/start.js).
  const mcpUrl = `${location.origin}/v1/mcp`;
  const [current, setCurrent] = useState('pick');
  const [signedIn, setSignedIn] = useState(false);

  // A signed-in reader gets the real path in the door at the end, not another account form.
  useEffect(() => {
    try { setSignedIn(!!getSession()); } catch (err) { swallowed('connect-story: session', err); }
  }, []);

  // Light the beat on screen. The sections are observed rather than the scroll position read,
  // because the page scrolls inside .page-content and window.scrollY says nothing here.
  useEffect(() => {
    const sections = BEATS.map(b => document.getElementById('beat-' + b.id)).filter(Boolean);
    if (!sections.length || typeof IntersectionObserver === 'undefined') return undefined;
    const io = new IntersectionObserver((entries) => {
      const hit = entries.filter(e => e.isIntersecting).sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
      if (hit) setCurrent(hit.target.id.replace('beat-', ''));
    }, { threshold: [0.25, 0.5] });
    sections.forEach(s => io.observe(s));
    return () => io.disconnect();
  }, []);

  const toDoor = (e) => { e.preventDefault(); document.getElementById('cs-door')?.scrollIntoView({ block: 'start', behavior: 'smooth' }); };
  // In the new view the connecting steps are on the home until an AI is connected, so the path ends
  // there. Everyone else goes to the guide in the settings, as before.
  const goToSteps = () => apiGet('/v1/home/state')
    .then((r) => navigate(r?.data?.view?.active === 'focus' && !r.data.connected ? '/v1/home' : GUIDED_PATH))
    .catch((err) => { swallowed('connect-story: home state', err); navigate(GUIDED_PATH); });
  const toGuidedPath = () => { window.dispatchEvent(new Event('aimeat-auth-change')); void goToSteps(); };
  // The auth lib loads beside the page; a click that lands before it is ready is retried for a
  // couple of seconds before the full-page sign-in route takes over, so the door never goes dead.
  const tryOpen = (tab, tries) => {
    if (showLoginModal({ tab, onLogin: toGuidedPath })) return;
    if (tries > 0) setTimeout(() => tryOpen(tab, tries - 1), 250);
    else navigate('/v1/portal');
  };
  const open = (tab) => (e) => {
    e.preventDefault();
    if (signedIn) { void goToSteps(); return; }
    tryOpen(tab, 8);
  };

  return html`
    <div class="ld bs cs">
      <section class="bs-head">
        <div class="bs-head-copy">
          <span class="ld-sh-kicker">${tr('connectStory.kicker', 'Five minutes, with the AI you already use.')}</span>
          <h1 class="bs-title">
            <span>${tr('connectStory.title1', 'Connect the AI')}</span>
            <span>${tr('connectStory.title2', 'you already use')}</span>
          </h1>
          <p class="ld-sh-position">${tr('connectStory.position', 'After this, you use AIMEAT from your own chat.')}</p>
          <p class="bs-lead">${tr('connectStory.lead', 'These are all the steps, shown once, before you make an account. Read them through, or skip to the end.')}</p>
          <a class="ld-sh-door showroom-door" href="#cs-door" onClick=${toDoor}>${tr('connectStory.skip', 'Skip to making an account ↓')}</a>
        </div>
        <${BeatRail} current=${current} />
      </section>

      <section class="bs-beat poster-row--thing" id="beat-pick">
        <div class="bs-beat-copy">
          <span class="bs-num">1</span>
          <h2 class="ld-sh-h2"><span>${tr('connectStory.b1Title1', 'Pick the AI')}</span><span class="ld-sh-accent">${tr('connectStory.b1Title2', 'you already use')}</span></h2>
          <p class="ld-sh-text">${tr('connectStory.b1Text', 'No new subscription and no new app to learn. The chat you already have gets a connection to AIMEAT; you keep talking to it the way you always do.')}</p>
          <div class="cs-platforms" role="list" aria-label=${tr('connectStory.b1WorksLabel', 'Works with:')}>
            ${PLATFORMS.map(p => html`
              <span key=${p.id} class="cs-platform" role="listitem">
                <img class="cs-platform-icon" src=${'/img/platforms/' + p.id + '.png'} width="28" height="28" alt="" loading="lazy" />
                <span>${p.name}</span>
              </span>`)}
          </div>
          <div class="ld-sh-box poster-aside"><span class="ld-sh-box-label">${tr('connectStory.b1WorksLabel', 'Works with:')}</span> ${tr('common.aiWorksWith', 'Connect over MCP: Claude on Pro or a higher plan, ChatGPT on a paid plan, Grok, Claude Code, Grok Build (Cursor), VS Code and Codex CLI. Only with a copied prompt: Gemini, Microsoft 365 Copilot and other AI chats without MCP. You paste the prompt into the chat and bring the answer back here.')} ${tr('connectStory.guidedChecks', 'The guided path checks your setup at every step.')}</div>
        </div>
        <img class="bs-picture bs-picture--sun" src="/img/connect-story/beat1-pick.jpg" width="1200" height="900" loading="lazy"
          alt=${tr('connectStory.b1Alt', 'A person at a bright showroom counter choosing between four friendly retro robots, each holding up a small name sign')} />
      </section>

      <section class="bs-beat bs-beat--flip poster-row--thing" id="beat-plug">
        <img class="bs-picture bs-picture--coral" src="/img/connect-story/beat2-plug.jpg" width="1200" height="900" loading="lazy"
          alt=${tr('connectStory.b2Alt', 'A friendly retro robot plugs a glowing coral cable into a wall socket shaped like a small house while a delighted person watches')} />
        <div class="bs-beat-copy">
          <span class="bs-num">2</span>
          <h2 class="ld-sh-h2"><span>${tr('connectStory.b2Title1', 'Connect the AI:')}</span><span class="ld-sh-accent">${tr('connectStory.b2Title2', 'one address, one minute')}</span></h2>
          <p class="ld-sh-text">${tr('connectStory.b2Text', 'Every AI tool has a place for connectors. Copy the address below into it, then approve the connection once with your own account. The guided path shows the exact clicks for your tool, and checks each one as you go.')}</p>
          <div class="cs-address poster-frame">
            <span class="cs-address-label">${tr('connectStory.addressLabel', 'Connection address')}</span>
            <code class="cs-address-url">${mcpUrl}</code>
            <${CopyButton} text=${mcpUrl} className="ld-sh-btn showroom-slab ld-sh-btn--ink showroom-slab--ink cs-address-copy"
              label=${tr('connectStory.copyAddress', 'Copy the address')} copiedLabel=${tr('common.copied', 'Copied')} />
          </div>
          <ul class="cs-steps">
            <li class="cs-step">${tr('landing.connectLoop1', 'Add your AIMEAT as a connector in your AI tool')}</li>
            <li class="cs-step">${tr('connectStory.b2Approve', 'Approve the connection once with your own account')}</li>
            <li class="cs-step">${tr('connectStory.b2Done', 'Done. Nothing to install, nothing to keep running')}</li>
          </ul>
        </div>
      </section>

      <section class="bs-beat poster-row--thing" id="beat-prove">
        <div class="bs-beat-copy">
          <span class="bs-num">3</span>
          <h2 class="ld-sh-h2"><span>${tr('connectStory.b3Title1', 'Check the connection')}</span><span class="ld-sh-accent">${tr('connectStory.b3Title2', 'with one prompt')}</span></h2>
          <p class="ld-sh-text">${tr('connectStory.b3Text', 'A connection can look fine when it is not there: the AI keeps answering and shows no error. So the guided path gives you one prompt, you paste it into your chat, and one button here shows the answer. When the answer arrives, your AI is connected.')}</p>
          <div class="ld-sh-box poster-aside"><span class="ld-sh-box-label">${tr('connectStory.b3WhyLabel', 'Why this step exists:')}</span> ${tr('connectStory.b3Why', 'Without the check you would build on a connection that is not there and not notice it. The check takes two minutes.')}</div>
        </div>
        <img class="bs-picture bs-picture--ink" src="/img/connect-story/beat3-prove.jpg" width="1200" height="900" loading="lazy"
          alt=${tr('connectStory.b3Alt', 'A person types one line into a huge speech bubble while a retro robot holds up a big green check-mark sign')} />
      </section>

      <section class="bs-beat bs-beat--flip poster-row--thing" id="beat-run">
        <img class="bs-picture bs-picture--sun" src="/img/connect-story/beat4-run.jpg" width="1200" height="900" loading="lazy"
          alt=${tr('connectStory.b4Alt', 'A relaxed person chatting on a phone in a garden chair while a small crew of retro robots carries notes, documents and framed web pages into a bright little house')} />
        <div class="bs-beat-copy">
          <span class="bs-num">4</span>
          <h2 class="ld-sh-h2"><span>${tr('connectStory.b4Title1', 'Then everything')}</span><span class="ld-sh-accent">${tr('connectStory.b4Title2', 'runs from your chat')}</span></h2>
          <p class="ld-sh-text">${tr('connectStory.b4Text', 'Your notes, your documents, what your team knows, the apps you build and the agents you adopt: your AI reads and writes them here, in your own space, under permissions you gave and can take back. You never have to open these pages again to get work done. They stay here for when you want to look.')}</p>
          <div class="ld-sh-box poster-aside"><span class="ld-sh-box-label">${tr('landing.connectSub', 'Five minutes. After it, you run all of this from your own chat: notes, documents, team knowledge, agents.')}</span></div>
        </div>
      </section>

      <section class="bs-builder cs-door" id="cs-door">
        <h2 class="ld-sh-h2">${tr('connectStory.doorTitle', 'Your account')}</h2>
        <p class="ld-sh-text bs-builder-lead">${signedIn
          ? tr('connectStory.doorSignedIn', 'You are signed in, so the guided path is one click away.')
          : tr('connectStory.doorLead', 'The connection is made to your own space, so you need an account. Creating one takes a minute, and the guided path opens right after.')}</p>
        <div class="cs-door-actions">
          ${signedIn
            ? html`<a class="ld-sh-btn showroom-slab ld-sh-btn--hot showroom-slab--hot" href=${GUIDED_PATH} onClick=${open('signin')}>${tr('landing.connectCta', 'Open the guided path →')}</a>`
            : html`
              <a class="ld-sh-btn showroom-slab ld-sh-btn--hot showroom-slab--hot" href="/v1/portal" onClick=${open('register')}>${tr('connectStory.doorCreate', 'Create your account →')}</a>
              <a class="ld-sh-door showroom-door" href="/v1/portal" onClick=${open('signin')}>${tr('connectStory.doorSignIn', 'Sign in with an existing account →')}</a>`}
        </div>
      </section>
    </div>`;
}
