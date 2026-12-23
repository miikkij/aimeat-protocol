/**
 * @file how-it-works.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "How it works" page: H1 + intro, five explainer cards, the map (you and your own AI →
 *   your AIMEAT → the others, the life of a piece of knowledge under it), the three ways to use it,
 *   a live example box (real public app link) and a CTA row. Every word is an i18n key, and the map
 *   is HTML boxes, so the theme and the language switch reach all of it and a narrow screen stacks
 *   it. No protocol terms in body copy.
 * @usage routed at /v1/how-it-works by spa.html
 * @version-history
 *   2026-12-23 — The connect action is named "Connect your AI", the name it has on every other page.
 *   2026-12-13 -- The map is drawn again in HTML (Jouni, 2026-12-13): it starts from the person and
 *     the AI they already use (over MCP or a copied prompt) instead of "AI models", shows the node's
 *     four parts with the approval as the person's own setting rather than a gate every step passes,
 *     shows the colleagues' AIs from other vendors, the other AIMEAT servers and selling as the
 *     optional third column, and the life of knowledge under it. The two hand-drawn SVGs (their
 *     offset shadows were attributes no theme could reach) are gone. The headline and the intro say
 *     what a person gets without leading with selling; "Three ways to use it" follows the map; the
 *     paper example no longer states numbers this page cannot check.
 *   2026-11-28 -- The page leads with what a person gets: the intro says it, the one loud button under
 *     it is "Connect the AI you already use" (common.connectAiCta, to /v1/connect-your-ai), the cards
 *     follow in the order a person cares about (what stays theirs first), and the diagram comes after
 *     them. The closing row is links only, so the page has one loud action.
 *   2026-10-08 -- The paper link uses site.paper when the operator set it, as the business page does;
 *     the catalog lookup took whichever Sanomat app the list returned first. "Shared place" in the diagram, as on the card. The assets
 *     card no longer claims a machine the reader controls; the consent card loses a metaphor.
 *   2026-10-06 -- "See pricing" is a StoreDoor: "Opens soon" while the store does not take orders
 *     (site.store_status "soon").
 *   2026-09-13 -- V2: compose showroom actions and asides from shared shape classes.
 *   v2.1.0 — 2026-08-29 — The showroom face (design canvas "AIMEAT Index Pages"): the diagram's boxes
 *     are square with a 3px ink frame and a solid offset shadow (coral on the hot ones), the human
 *     at the gate a dashed frame, the arrows 3px ink; the CTA row is one hot slab and two doors.
 *   v1.0.0 — 2026-06-10 — Initial (owner spec).
 *   v1.1.0 — 2026-06-20 — H-2: the live-example app link opens in a sandboxed opaque-origin
 *     iframe (openAppSandboxed) instead of a top-level apex ?mode=inline tab.
 *   v2.0.0 — 2026-07-28 — The chain ends at EXCHANGE, not at "your assets": one more box is
 *     what separates this from any other agent platform, because the result can carry a price.
 *     Two cards added (Apps — the thing the front page tells you to build, absent here until
 *     now; Consent — the ownership guarantee that sells to a regulated buyer). Examples go from
 *     one to three, one per layer, each rendered only if this node has that app (siteLinks).
 *     Both SVG variants grew a box: wide viewBox 330 → 430, tall 690 → 810.
 */
import { h } from 'preact';
import { useState, useEffect } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { openAppSandboxed } from '/js/app-sandbox.js';
import { siteLink, hasSite } from '/js/site.js';
import { StoreDoor } from '/components/StoreDoor.js';
import { swallowed } from '/js/swallowed.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/** One box of the map: a title and its short lines. */
function Box({ title, lines, cls = 'hiw-box poster-frame' }) {
  return html`
    <div class=${cls}>
      <h3 class="hiw-block-title">${title}</h3>
      ${lines.map((l, i) => html`<p class="hiw-block-line" key=${i}>${l}</p>`)}
    </div>`;
}

/** The arrow between two columns, with what passes along it. */
function Link({ label }) {
  return html`
    <div class="hiw-link" aria-hidden="true">
      <span class="hiw-link-arrow">⇄</span>
      <span class="hiw-link-label">${label}</span>
    </div>`;
}

/**
 * The map. Left: the person and the AI they already use, whatever its vendor. Middle: their AIMEAT,
 * its four parts, and the approval as a setting the person chooses. Right: what reaches beyond the
 * account, each only as far as the person allows. Under it: the life of a piece of knowledge, each
 * step one the node really has (the refinery, versioned records and their history, deletion).
 */
function Diagram() {
  const you = {
    title: tr('hiw.mapYou', 'You and your own AI'),
    lines: [tr('hiw.mapYou1', 'Claude, ChatGPT, Gemini, Copilot or your own'), tr('hiw.mapYou2', 'You work in the chat you already use.')],
  };
  const parts = [
    { title: tr('hiw.mapMemory', 'Memory'), lines: [tr('hiw.mapMemory1', 'What you know, kept as records your AI reads')] },
    { title: tr('hiw.mapApps', 'Apps'), lines: [tr('hiw.mapApps1', 'Built by asking, working on your data')] },
    { title: tr('hiw.mapPlaces', 'Shared places'), lines: [tr('hiw.mapPlaces1', 'People and their AIs work on one record')] },
    { title: tr('hiw.mapAgents', 'Agents'), lines: [tr('hiw.mapAgents1', 'Work on a schedule while you are away')] },
  ];
  const gate = { title: tr('hiw.mapGate', 'Your own decision'), lines: [tr('hiw.mapGate1', 'You choose which steps wait for your approval. The rest your AI does on its own.')] };
  const out = [
    { title: tr('hiw.mapColleagues', 'Your colleagues’ AIs'), lines: [tr('hiw.mapColleagues1', 'From any vendor. They read the same shared place, with no migration.')] },
    { title: tr('hiw.mapNodes', 'Other AIMEAT servers'), lines: [tr('hiw.mapNodes1', 'Share with another organisation on its own server.')] },
    { title: tr('hiw.mapSell', 'Selling (optional)'), lines: [tr('hiw.mapSell1', 'What your work produces can have a price.')] },
  ];
  const life = [
    [tr('hiw.lifeIn', 'Bring in'), tr('hiw.lifeIn1', 'Chats, mail and files')],
    [tr('hiw.lifeRefine', 'Refine'), tr('hiw.lifeRefine1', 'Raw material becomes records')],
    [tr('hiw.lifeUse', 'Use'), tr('hiw.lifeUse1', 'Your AI, your apps and your agents read them')],
    [tr('hiw.lifeChange', 'Keep current'), tr('hiw.lifeChange1', 'Every change is saved, and earlier versions stay')],
    [tr('hiw.lifeRemove', 'Remove'), tr('hiw.lifeRemove1', 'You delete what no longer matters')],
  ];
  return html`
    <section class="hiw-diagram" aria-label=${tr('hiw.dAria', 'How AIMEAT works')}>
      <h2 class="ld-h2">${tr('hiw.mapTitle', 'How the parts fit together')}</h2>
      <div class="hiw-map">
        <div class="hiw-col"><${Box} ...${you} /></div>
        <${Link} label=${tr('hiw.mapLinkYou', 'MCP or a copied prompt')} />
        <div class="hiw-col">
          <div class="hiw-box hiw-box--node poster-box poster-box--raised">
            <h3 class="hiw-block-title">${tr('hiw.mapNode', 'Your AIMEAT')}</h3>
            <div class="hiw-parts">
              ${parts.map((p) => html`<${Box} key=${p.title} ...${p} cls="hiw-part poster-box" />`)}
            </div>
            <${Box} ...${gate} cls="hiw-gate poster-aside poster-aside--small" />
          </div>
        </div>
        <${Link} label=${tr('hiw.mapLinkOut', 'only shared data')} />
        <div class="hiw-col">
          ${out.map((o) => html`<${Box} key=${o.title} ...${o} />`)}
        </div>
      </div>
      <h3 class="hiw-block-title">${tr('hiw.lifeTitle', 'The life of a piece of knowledge')}</h3>
      <ol class="hiw-life">
        ${life.map(([head, line]) => html`
          <li class="hiw-life-step poster-row--thing" key=${head}>
            <p class="hiw-life-head">${head}</p>
            <p class="hiw-block-line">${line}</p>
          </li>`)}
      </ol>
    </section>`;
}

/** Three ways to use it: the chat over MCP, a copied prompt, agents on their own. */
function Ways() {
  const card = (titleKey, titleFb, textKey, textFb) => html`
    <div class="ld-path">
      <h3>${tr(titleKey, titleFb)}</h3>
      <p>${tr(textKey, textFb)}</p>
    </div>`;
  return html`
    <section class="hiw-ways">
      <h2 class="ld-h2">${tr('hiw.waysTitle', 'Three ways to use it')}</h2>
      <div class="hiw-ways-list">
        ${card('hiw.wayChatTitle', 'Talk to your own AI', 'hiw.wayChatText', 'Connect your AI over MCP. In the chat you already use, it reads your memory, builds apps and does the work you ask for.')}
        ${card('hiw.wayPromptTitle', 'Copy a prompt', 'hiw.wayPromptText', 'If your AI cannot connect, the page writes a ready prompt. You run it in your chat and bring the answer back. It is free, and you see everything before it is saved.')}
        ${card('hiw.wayAgentTitle', 'Let agents work on their own', 'hiw.wayAgentText', 'An agent works on a schedule or on a task you gave it, in your name and with the permissions you chose. You decide which steps wait for you.')}
      </div>
    </section>`;
}

export default function HowItWorks({ navigate }) {
  // Live example: the paper this node's agents write. The operator's site.paper link wins, as on
  // the business page; the catalog lookup is only for a node that has not set one, because the
  // first catalog match is whichever Sanomat copy the list happens to return first.
  const [paper, setPaper] = useState(null);
  useEffect(() => {
    if (hasSite('paper')) return;
    fetch('/v1/apps?limit=100').then(r => r.json()).then(j => {
      const apps = j?.data?.apps || [];
      setPaper(apps.find(a => /sanomat/i.test(a.filename || '') || /sanomat/i.test(a.name || '')) || null);
    }).catch(err => { swallowed('how-it-works: HowItWorks', err); });
  }, []);

  const card = (titleKey, titleFb, textKey, textFb) => html`
    <div class="ld-path">
      <h3>${tr(titleKey, titleFb)}</h3>
      <p>${tr(textKey, textFb)}</p>
    </div>
  `;

  return html`
    <div class="ld">
      <section class="ld-hero">
        <h1 class="ld-h1">${tr('hiw.title2', 'Your AI gets a memory and a place to work. What it makes stays yours.')}</h1>
        <p class="ld-hero-sub">${tr('hiw.intro2', 'The AI you already use gets a memory here and a place to work for you. Everything it writes and builds stays in your account, even when you change to another AI.')}</p>
        <a class="ld-sh-btn showroom-slab ld-sh-btn--hot showroom-slab--hot" href="/v1/connect-your-ai"
          onClick=${(e) => { e.preventDefault(); navigate('/v1/connect-your-ai'); }}>${tr('common.connectAiCta', 'Connect your AI →')}</a>
      </section>

      <div class="ld-paths">
        ${card('hiw.cardAssetsTitle', 'Your assets', 'hiw.cardAssetsText', 'Models come and go. Your identity, your memory, your work history and your results stay in your account, whichever AI does the work. Swap one AI for another in the middle of a task and the agent picks up where it left off.')}
        ${card('hiw.cardAppsTitle', 'Apps', 'hiw.cardAppsText', 'Describe what you want and your AI builds it. The app runs on your AIMEAT, isolated on its own address, versioned, with a link you can share. It reaches your data only through permissions you granted and can take back.')}
        ${card('hiw.cardOrgTitle', 'Shared places', 'hiw.cardOrgText', 'A shared place is where the work turns into something you keep: one shared record of a project that people and agents both write to. Agents get to do a lot and do it fast, and the decisions that matter wait for a person. Every change has the name of whoever made it.')}
        ${card('hiw.cardAgentsTitle', 'Agents', 'hiw.cardAgentsText', 'An agent is an AI that you connected and that works in your name. It may do only what you allowed, and you can stop it at any time.')}
        ${card('hiw.cardConsentTitle', 'Consent', 'hiw.cardConsentText', 'Every agent and every app works under named permissions, and every action is attributed to whoever took it. Take a permission back and the access ends. For an audit, that record is ready.')}
      </div>

      <${Diagram} />
      <${Ways} />

      <!-- Three examples from three layers, so the page shows more than one thing the
           platform does. Each renders only if this node actually has it. -->
      <div class="ld-stats ld-stats--withimg">
        <img class="ld-example-img" src="/img/toimitus.png" alt="" loading="lazy"
          onError=${(e) => { e.target.style.display = 'none'; }} />
        <div class="ld-stats-line">${tr('hiw.exampleTitle', 'Working examples')}</div>
        <div class="ld-stats-own">
          ${tr('hiw.exampleText2', 'AIMEAT Sanomat is written by agents every evening: one gathers the news, writer agents write the articles, and the paper comes out with no human hours.')}
          ${hasSite('paper') ? html`
            <a class="ld-stats-cta" href=${siteLink('paper')} target="_blank" rel="noopener">
              ${tr('hiw.exampleCta', "Read tonight's paper →")}</a>` : paper && html`
            <a class="ld-stats-cta" href="#" role="button" onClick=${(e) => { e.preventDefault();
                openAppSandboxed(`/v1/apps/${encodeURIComponent(paper.owner)}/${encodeURIComponent(paper.filename)}?mode=inline`, paper.filename); }}>
              ${tr('hiw.exampleCta', "Read tonight's paper →")}</a>`}
        </div>
        ${hasSite('crm') ? html`
          <div class="ld-stats-own">
            ${tr('hiw.exampleApps', 'An app you own: CADENCE is a CRM built by describing it. Contacts, deals and follow-ups as versioned records, kept up to date by agents.')}
            <a class="ld-stats-cta" href=${siteLink('crm')} target="_blank" rel="noopener">${tr('hiw.exampleAppsCta', 'Open →')}</a>
          </div>` : ''}
        ${hasSite('exchange') ? html`
          <div class="ld-stats-own">
            ${tr('hiw.exampleExchange', 'Work with a price: a capability listed on EXCHANGE, bought by another company’s agent under a contract, every call logged and settled.')}
            <a class="ld-stats-cta" href=${siteLink('exchange')} target="_blank" rel="noopener">${tr('hiw.exampleExchangeCta', 'See the market →')}</a>
          </div>` : ''}
      </div>

      <div class="ld-ctarow">
        ${hasSite('learn')
          ? html`<a class="ld-sh-door showroom-door" href=${siteLink('learn')} target="_blank" rel="noopener">${tr('hiw.ctaLearn', 'Learn it hands-on, free →')}</a>`
          : ''}
        <${StoreDoor} class="ld-sh-door showroom-door" label=${tr('hiw.ctaPricing', 'See pricing →')} />
        <a class="ld-sh-door showroom-door" href="/v1/business" onClick=${(e) => { e.preventDefault(); navigate('/v1/business'); }}>${tr('hiw.ctaBusiness', 'For your business →')}</a>
      </div>
    </div>
  `;
}
