/**
 * @file how-it-works.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description "How it works" page: H1 + intro, a hand-written inline SVG pipeline
 *   diagram (models → agents → organism → your assets, human at the gate), three
 *   explainer cards, a live example box (real public app link) and a CTA row.
 *   Diagram texts are i18n keys so the FI/EN switch translates the SVG too; a
 *   vertical variant renders on mobile. No protocol terms in body copy.
 * @usage routed at /v1/how-it-works by spa.html
 * @version-history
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

/* Diagram block: rect + up to 5 short text lines. Colors via CSS vars so dark mode works.
 * NB: htm passes attribute values as STRINGS — coerce before arithmetic, or "10" + 95
 * becomes "1095" and every text lands far outside its box (the empty-boxes bug). */
function Block({ x, y, w, h: hh, title, lines, hot, gate }) {
  const X = Number(x), Y = Number(y), W = Number(w), H = Number(hh);
  // The showroom box: a 3px ink frame over a solid offset shadow, coral on the hot boxes. The
  // gate (the human) is a dashed coral frame with no shadow, because it is not a stage.
  return html`
    <g>
      ${gate ? '' : html`<rect x=${X + 6} y=${Y + 6} width=${W} height=${H} fill=${hot ? 'var(--accent, #E8564A)' : 'var(--text)'} />`}
      <rect x=${X} y=${Y} width=${W} height=${H} fill="var(--card-bg)"
        stroke=${gate ? 'var(--accent, #E8564A)' : 'var(--text)'} stroke-width="3" stroke-dasharray=${gate ? '8 5' : null} />
      <text class="hiw-block-title" x=${X + W / 2} y=${Y + 25} text-anchor="middle" font-size="15" fill="var(--text)">${title}</text>
      ${lines.map((l, i) => html`
        <text class="hiw-block-line" key=${i} x=${X + W / 2} y=${Y + 45 + i * 16} text-anchor="middle" font-size="11.5" font-weight="600" fill="var(--text-dim)">${l}</text>
      `)}
    </g>
  `;
}

/* The model-swap caption, wrapped to two centered lines so it stays inside the viewBox. */
function Caption({ x, y, note }) {
  const parts = note.split(/\s*[—,]\s*/);
  const lines = parts.length >= 2 ? [parts[0], parts.slice(1).join(', ')] : [note];
  return html`
    <g>
      ${lines.map((l, i) => html`
        <text class="hiw-caption" key=${i} x=${Number(x)} y=${Number(y) + i * 13} text-anchor="middle" font-size="10.5" font-style="italic" fill="var(--text-dim)">${l}</text>
      `)}
    </g>
  `;
}

// Same string-coercion trap as Block: htm passes attrs as strings, and "95" + 4
// is "954" — the arrowhead's third point leaked far below the line. Coerce first.
const Arrow = (props) => {
  const x1 = Number(props.x1), y1 = Number(props.y1), x2 = Number(props.x2), y2 = Number(props.y2);
  return html`
    <g stroke="var(--text)" stroke-width="3" fill="var(--text)">
      <line x1=${x1} y1=${y1} x2=${x2} y2=${y2} />
      <polygon points=${`${x2},${y2} ${x2 - 9},${y2 - 5} ${x2 - 9},${y2 + 5}`}
        transform=${y1 === y2 ? '' : `rotate(90 ${x2} ${y2})`} />
    </g>
  `;
};

function Diagram() {
  const models = { title: tr('hiw.dModels', 'AI models'), lines: [tr('hiw.dModels1', 'Swappable:'), tr('hiw.dModels2', 'Claude, GPT, Grok'), tr('hiw.dModels3', 'CrewAI, your own')] };
  const agents = { title: tr('hiw.dAgents', 'Agents'), lines: [tr('hiw.dAgents1', 'A job for an AI:'), tr('hiw.dAgents2', 'identity, memory'), tr('hiw.dAgents3', 'task queue, schedule'), tr('hiw.dAgents4', 'budget, quality')] };
  const org = { title: tr('hiw.dOrg', 'Shared place'), lines: [tr('hiw.dOrg1', 'Shared truth:'), tr('hiw.dOrg2', 'workspaces, versions'), tr('hiw.dOrg3', 'humans + agents'), tr('hiw.dOrg4', 'publish approval')] };
  const assets = { title: tr('hiw.dAssets', 'Your assets'), lines: [tr('hiw.dAssets1', 'Versioned knowledge'), tr('hiw.dAssets2', 'apps and reports')] };
  const human = { title: tr('hiw.dHuman', 'A person decides'), lines: [tr('hiw.dHuman1', 'Decisions approved')] };
  // The chain used to stop at "your assets", which describes a tool. One more box is what
  // separates this from every other agent platform: the result can carry a price.
  const exch = { title: tr('hiw.dExchange', 'Selling (EXCHANGE)'), lines: [tr('hiw.dExchange1', 'Priced capabilities'), tr('hiw.dExchange2', 'contracts, settlement'), tr('hiw.dExchange3', 'other companies')] };
  const note = tr('hiw.dNote', 'The model can change — work and memory stay');

  return html`
    <div class="hiw-diagram">
      <!-- Desktop: left → right, assets below organism, human wired to the gate, EXCHANGE last. -->
      <svg class="hiw-svg hiw-svg--wide" viewBox="0 0 880 430" role="img" aria-label=${tr('hiw.dAria', 'How AIMEAT works')}>
        <${Block} x="10" y="40" w="190" h="110" title=${models.title} lines=${models.lines} />
        <${Caption} x="105" y="172" note=${note} />
        <${Arrow} x1="200" y1="95" x2="240" y2="95" />
        <${Block} x="240" y="30" w="200" h="130" title=${agents.title} lines=${agents.lines} hot />
        <${Arrow} x1="440" y1="95" x2="480" y2="95" />
        <${Block} x="480" y="30" w="200" h="130" title=${org.title} lines=${org.lines} />
        <line x1="580" y1="160" x2="580" y2="200" stroke="var(--text)" stroke-width="3" />
        <polygon points="580,205 576,198 584,198" fill="var(--text)" />
        <${Block} x="480" y="205" w="200" h="85" title=${assets.title} lines=${assets.lines} hot />
        <${Block} x="710" y="50" w="160" h="70" title=${human.title} lines=${human.lines} gate />
        <line x1="710" y1="85" x2="680" y2="85" stroke="var(--accent, #E8564A)" stroke-width="3" stroke-dasharray="6 4" />
        <line x1="580" y1="290" x2="580" y2="325" stroke="var(--text)" stroke-width="3" />
        <polygon points="580,330 576,323 584,323" fill="var(--text)" />
        <${Block} x="480" y="330" w="200" h="90" title=${exch.title} lines=${exch.lines} hot />
      </svg>
      <!-- Mobile: same content stacked vertically. -->
      <svg class="hiw-svg hiw-svg--tall" viewBox="0 0 320 810" role="img" aria-label=${tr('hiw.dAria', 'How AIMEAT works')}>
        <${Block} x="40" y="10" w="240" h="105" title=${models.title} lines=${models.lines} />
        <${Caption} x="160" y="130" note=${note} />
        <line x1="160" y1="150" x2="160" y2="165" stroke="var(--text)" stroke-width="3" />
        <polygon points="160,170 156,163 164,163" fill="var(--text)" />
        <${Block} x="40" y="172" w="240" h="125" title=${agents.title} lines=${agents.lines} hot />
        <line x1="160" y1="297" x2="160" y2="322" stroke="var(--text)" stroke-width="3" />
        <polygon points="160,327 156,320 164,320" fill="var(--text)" />
        <${Block} x="40" y="330" w="240" h="125" title=${org.title} lines=${org.lines} />
        <${Block} x="40" y="470" w="240" h="70" title=${human.title} lines=${human.lines} gate />
        <line x1="160" y1="455" x2="160" y2="470" stroke="var(--accent, #E8564A)" stroke-width="3" stroke-dasharray="6 4" />
        <line x1="160" y1="540" x2="160" y2="565" stroke="var(--text)" stroke-width="3" />
        <polygon points="160,570 156,563 164,563" fill="var(--text)" />
        <${Block} x="40" y="575" w="240" h="90" title=${assets.title} lines=${assets.lines} hot />
        <line x1="160" y1="665" x2="160" y2="690" stroke="var(--text)" stroke-width="3" />
        <polygon points="160,695 156,688 164,688" fill="var(--text)" />
        <${Block} x="40" y="700" w="240" h="95" title=${exch.title} lines=${exch.lines} hot />
      </svg>
    </div>
  `;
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
        <h1 class="ld-h1">${tr('hiw.title', 'A place where AIs go to work, and where the work is yours to sell')}</h1>
        <p class="ld-hero-sub">${tr('hiw.intro', 'The AI you already use gets a memory here and a place to work for you. Everything it writes and builds stays in your account, even when you change to another AI, and what it produces can have a price.')}</p>
        <a class="ld-sh-btn showroom-slab ld-sh-btn--hot showroom-slab--hot" href="/v1/connect-your-ai"
          onClick=${(e) => { e.preventDefault(); navigate('/v1/connect-your-ai'); }}>${tr('common.connectAiCta', 'Connect the AI you already use →')}</a>
      </section>

      <div class="ld-paths">
        ${card('hiw.cardAssetsTitle', 'Your assets', 'hiw.cardAssetsText', 'Models come and go. Your identity, your memory, your work history and your results stay in your account, whichever AI does the work. Swap one AI for another in the middle of a task and the agent picks up where it left off.')}
        ${card('hiw.cardAppsTitle', 'Apps', 'hiw.cardAppsText', 'Describe what you want and your AI builds it. The app runs on your AIMEAT, isolated on its own address, versioned, with a link you can share. It reaches your data only through permissions you granted and can take back.')}
        ${card('hiw.cardOrgTitle', 'Shared places', 'hiw.cardOrgText', 'A shared place is where the work turns into something you keep: one shared record of a project that people and agents both write to. Agents get to do a lot and do it fast, and the decisions that matter wait for a person. Every change has the name of whoever made it.')}
        ${card('hiw.cardAgentsTitle', 'Agents', 'hiw.cardAgentsText', 'An agent is an AI that you connected and that works in your name. It may do only what you allowed, and you can stop it at any time.')}
        ${card('hiw.cardConsentTitle', 'Consent', 'hiw.cardConsentText', 'Every agent and every app works under named permissions, and every action is attributed to whoever took it. Take a permission back and the access ends. For an audit, that record is ready.')}
      </div>

      <${Diagram} />

      <!-- Three examples from three layers, so the page shows more than one thing the
           platform does. Each renders only if this node actually has it. -->
      <div class="ld-stats ld-stats--withimg">
        <img class="ld-example-img" src="/img/toimitus.png" alt="" loading="lazy"
          onError=${(e) => { e.target.style.display = 'none'; }} />
        <div class="ld-stats-line">${tr('hiw.exampleTitle', 'Examples running here')}</div>
        <div class="ld-stats-own">
          ${tr('hiw.exampleText', 'AIMEAT Sanomat writes itself every evening. A news agent gathers the raw material at 17:00, six writer agents produce the articles, and the paper comes out with no human hours.')}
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
            <a class="ld-stats-cta" href=${siteLink('crm')} target="_blank" rel="noopener">${tr('hiw.exampleAppsCta', 'Open it →')}</a>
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
