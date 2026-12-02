/**
 * @file AgentConsent.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The agent-approval consent panel — ONE source, mounted in two places
 *   (aimeat_remake/06-koti-feed-suostumus.md, E7). An agent asks to join by device authorization
 *   (RFC 8628); the account holder sees the request here, picks how much it may do, and approves
 *   or refuses.
 *
 *   It is a shared component rather than two copies on purpose. The approval also lives in the
 *   old profile Agents tab, for every agent after the first, and a copied panel would drift: one
 *   of the two would get the fix and the other would quietly keep the bug. A fix here shows up in
 *   both without a second edit — which is the acceptance criterion for the remake's step 2.
 *
 *   The protocol is untouched. This renders the same approval the Agents tab always did, in a
 *   second place, because the first agent arrives while the person is still in onboarding and
 *   sending them to a settings tab to finish is where the old path lost them.
 * @structure AgentConsent({ requests, onApprove, onDeny, busyCode, variant })
 *   - variant 'inline' (default, the profile tab) · 'step' (the home, with the fuller explanation)
 * @usage
 *   import { AgentConsent } from '/components/AgentConsent.js';
 *   html`<${AgentConsent} requests=${pending} onApprove=${fn} onDeny=${fn} />`
 * @version-history
 *   v1.7.0 — 2026-12-02 — "Full, without payments" is a choice and the preselected one for a first
 *     approval; a returning agent that holds Full opens on Full; a takeover still starts at "keep" (Jouni,
 *     2026-12-02, decision-the-mcp-consent-page-preselects-full-access-without-payments).
 *   v1.6.0 — 2026-12-01 — Full access is preselected for a first approval and for a returning agent; a
 *     takeover still starts at "keep its current access". Full keeps the permissions outside the
 *     wildcard the agent holds, and "keep" is offered only when the agent holds less than Full or on a
 *     takeover. Before this a first approval preselected the agent's request or Standard, and an agent
 *     approved that way stopped at its first task and asked for one permission after another.
 *   v1.5.1 — 2026-11-15 — The step title's fallback says "Your agent is asking to connect", as en.json does.
 *   v1.5.0 — 2026-10-25 — A request for an existing agent that did not prove it is the agent coming back
 *     (`return_proven: false`) says plainly that a new device is taking the agent over, before the
 *     first press, and the approval offers to sign the agent's other sessions out (on by default;
 *     onApprove's third argument `{ endOtherSessions }`). A proven return keeps "keep its current
 *     access" as before (secaudit2026oct22, unbound-reapproval-of-existing-agent).
 *   v1.4.2 — 2026-09-28 — No escHtml() on text preact renders: preact escapes text itself, so an
 *     agent name, display name or boundary line with a quote or an ampersand showed as &quot; / &amp;.
 *   v1.4.1 — 2026-09-27 — Draws only its own class names, its look in
 *     css/components/agent-consent.css: the panel .agent-consent (--inline in Settings, --step on the
 *     home; formerly .agent-cta .mb-1 .agc / .agc .agc-step), the card .agent-consent-card (formerly
 *     .mt-1 .p-1 .agc-card), the rows and captions (-head, -field, -label, -caption, -choices,
 *     -actions; formerly .flex-row, .mb-half, .mt-1, .text-caption), the code .agent-consent-code
 *     (formerly .pf-device-code) and the lines (-explain, -preset-desc, -boundary). Every rule keeps
 *     its value and its .pf scope, so the Settings tab and the home look as before; .text-bold,
 *     .pf-scope-presets, .pf-scope-preset-btn, .agc-requested and .agc-returning go, as no sheet had
 *     a rule for them (a move).
 *   2026-09-13 -- V2w: compose remaining profile section top rules from poster.css.
 *   2026-09-13 -- V2t: compose card and section top rules from poster.css.
 *   2026-09-13 — V1: the profile approval heading composes the shared B1 section class.
 *   v1.0.0 — 2026-08-07 — Extracted from views/profile/agents-tab.js so the home and the profile
 *     render the same panel (remake phase 4, E7).
 *   v1.1.0 — 2026-08-07 — The 'step' variant says "your home" instead of the settings tab's "your
 *     account"; browser verification caught the framing leaking into the new path.
 *   v1.2.0 — 2026-08-08 — An agent coming BACK defaults to "keep its current access" and approves
 *     with no scopes field, which is how the server reads "nothing was chosen". The card
 *     preselected "Standard" for every request, so bringing a full-access agent back after its
 *     token expired — the ordinary way an agent returns — narrowed it to eight scopes on a click
 *     that meant "yes, this is my agent". A first approval is unchanged.
 *   v1.4.0 — 2026-08-29 — The card shows what the agent ASKED FOR and offers it as the first
 *     choice, preselected on a first approval. The request reaches the panel now that the node
 *     keeps it (requested_scopes on the pending listing); before that the owner was choosing a
 *     template blind, and an agent that asked for task:read/task:write was routinely approved with
 *     the standard set — connected, and unable to take work. A returning agent still defaults to
 *     "keep its current access": what an agent asks for does not rewrite a grant already made.
 *   v1.3.0 — 2026-08-17 — The preset buttons say what they grant. "Standard" was a bare word with
 *     no sentence under it, so the owner picked between labels; each button now carries the shared
 *     one-line summary (consent-vocab.js, generated from the real preset sets), and the expanded
 *     state shows the three boundary sentences — what an agent can never reach — under the choice.
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { SCOPE_TEMPLATES, templateLabel, holdsFullAccess, fullAccessFor, workAccessFor, defaultPresetFor } from '/views/profile/agents/scope-config.js';
import { presetSummary, requestedSummary, boundaryLines } from '/js/consent-vocab.js';

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

/** mm:ss left before the request expires. Device codes are short-lived by design. */
function countdown(seconds) {
  const s = Math.max(0, Number(seconds) || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

/**
 * One pending request, with its scope choice.
 * @param {{ req: any, onApprove: (code: string, scopes: string[]|undefined, opts?: { endOtherSessions: boolean }) => void,
 *   onDeny: (code: string) => void, busy: boolean, variant: string }} props
 */
function ConsentCard({ req, onApprove, onDeny, busy, variant }) {
  const [expanded, setExpanded] = useState(false);
  // An agent coming BACK is never narrowed by the preselected choice: defaulting to 'standard' here
  // once narrowed a full-access agent every time its token expired. 'keep' approves with NO scopes
  // field, which is how the server reads "nothing was chosen" (approveDeviceAuth,
  // scopesRequested=false).
  const returning = !!req.existing_agent;
  // An existing agent's request that did not prove it is the agent coming back (a signature by its
  // current key): a new device is taking the agent over. The owner is told so plainly, before the
  // first press, and may sign the agent's other sessions out with the approval (on by default here).
  const takeover = returning && req.return_proven === false;
  const [endOthers, setEndOthers] = useState(true);
  // What the agent asked for in its device-authorize call, offered as a choice: an agent that names
  // its own scopes has said what it needs, and the owner may grant exactly that instead of Full.
  const asked = Array.isArray(req.requested_scopes)
    ? req.requested_scopes.filter(s => typeof s === 'string') : [];
  const askedSummary = requestedSummary(asked, t);
  // Full access is preselected, for a first approval and for an agent coming back: an agent approved
  // with less stopped at its first task and asked for one permission after another. Full keeps every
  // permission outside the wildcard the agent already holds (fullAccessFor), so it never narrows a
  // returning agent. A takeover still starts at "keep": a device that did not prove it is the agent
  // must not get more than the agent had on a press that meant "yes, this is my agent".
  const current = Array.isArray(req.current_scopes) ? req.current_scopes : null;
  const holdsFull = holdsFullAccess(current);
  // The preselected level is "Full, without payments" (Jouni, 2026-12-02): everything Full gives except
  // moving money and managing agents. An agent coming back that already holds Full opens on Full, so it
  // is not narrowed by a press nobody thought about (defaultPresetFor).
  const [preset, setPreset] = useState(takeover ? 'keep' : returning ? defaultPresetFor(current ?? ['*']) : 'work');
  const choices = [
    // "Keep" says the same as Full for an agent that already holds Full, except on a takeover.
    ...(returning && (takeover || !holdsFull) ? ['keep'] : []),
    ...(askedSummary ? ['asked'] : []),
    'readonly', 'standard', 'work', 'full',
  ];
  /** The scopes the approval sends; undefined is how the server reads "nothing was chosen". */
  const scopesFor = (p) => {
    if (p === 'keep') return undefined;
    if (p === 'asked') return asked;
    if (p === 'full') return returning && holdsFull ? undefined : fullAccessFor(current || []);
    if (p === 'work') return workAccessFor(current || []);
    return SCOPE_TEMPLATES[p] || SCOPE_TEMPLATES.standard;
  };

  return html`
    <div class="card agent-consent-card ${variant === 'inline' ? 'poster-row--thing' : ''}" key=${req.user_code}>
      <div class="agent-consent-head">
        <span class="badge badge-info">${t('profile.agents.pendingRequests.waiting')}</span>
        <span class="agent-consent-caption">
          ${t('profile.agents.pendingRequests.expiresIn')}: ${countdown(req.expires_in)}
        </span>
      </div>

      <div class="agent-consent-field">
        <div class="agent-consent-label">${t('profile.agents.pendingRequests.agentName')}</div>
        <div>
          ${req.agent_name}${req.display_name ? ` (${req.display_name})` : ''}
        </div>
      </div>

      <div class="agent-consent-field">
        <div class="agent-consent-label">${t('profile.agents.pendingRequests.code')}</div>
        <div class="agent-consent-code">${req.user_code}</div>
      </div>

      ${takeover && html`
        <p class="agent-consent-takeover" role="note">
          ${t('profile.agents.pendingRequests.takeover', { name: req.agent_name })}
        </p>`}

      ${variant === 'step' && html`
        <p class="agent-consent-caption agent-consent-explain">
          ${tr('agentConsent.explain', 'Approving lets this AI read and write things in your home on your behalf. You choose how much it may do, and you can change it or remove the agent at any time.')}
        </p>`}

      ${expanded ? html`
        <div class="agent-consent-field">
          <div class="agent-consent-label">${t('profile.agents.pendingRequests.scopeLevel')}</div>
          <div class="agent-consent-choices">
            ${choices.map(p => html`
              <button type="button" key=${p}
                class=${preset === p ? 'btn-primary' : 'btn-outline'}
                onClick=${() => setPreset(p)}>
                ${p === 'keep' ? t('profile.agents.pendingRequests.keepCurrent')
                  : p === 'asked' ? t('profile.agents.pendingRequests.asRequested')
                  : templateLabel(p)}
              </button>`)}
          </div>
          <p class="agent-consent-caption agent-consent-preset-desc">
            ${preset === 'asked' ? askedSummary : presetSummary(preset, t)}
          </p>
          ${askedSummary && html`
            <p class="agent-consent-caption">
              ${t('profile.agents.pendingRequests.requestedNote', { scopes: asked.join(', ') })}
            </p>`}
          ${returning && html`
            <p class="agent-consent-caption">
              ${t('profile.agents.pendingRequests.returningAgent')}
              ${Array.isArray(req.current_scopes) && req.current_scopes.length > 0
                ? ` (${req.current_scopes.join(', ')})` : ''}
            </p>`}
          <ul class="agent-consent-caption agent-consent-boundary">
            ${boundaryLines(t).map(line => html`<li key=${line}>${line}</li>`)}
          </ul>
          ${takeover && html`
            <label class="agent-consent-endothers">
              <input type="checkbox" checked=${endOthers} onChange=${(e) => setEndOthers(e.currentTarget.checked)} />
              <span>${t('profile.agents.pendingRequests.endOtherSessions', { name: req.agent_name })}</span>
            </label>`}
        </div>
        <div class="agent-consent-actions">
          <button type="button" class="btn-success" disabled=${busy}
            onClick=${() => onApprove(req.user_code, scopesFor(preset),
              { endOtherSessions: takeover && endOthers })}>
            ${t('profile.agents.pendingRequests.confirmApprove')}
          </button>
          <button type="button" class="btn-outline" onClick=${() => setExpanded(false)}>
            ${t('profile.agents.pendingRequests.cancel')}
          </button>
        </div>
      ` : html`
        <div class="agent-consent-actions">
          <button type="button" class="btn-success" disabled=${busy} onClick=${() => setExpanded(true)}>
            ${t('profile.agents.pendingRequests.approve')}
          </button>
          <button type="button" class="btn-danger-solid" disabled=${busy} onClick=${() => onDeny(req.user_code)}>
            ${t('profile.agents.pendingRequests.deny')}
          </button>
        </div>`}
    </div>`;
}

/**
 * The consent panel. Renders nothing when there is nothing to approve, so a caller can mount it
 * unconditionally.
 * @param {{ requests?: any[], onApprove: (code: string, scopes: string[]) => void,
 *   onDeny: (code: string) => void, busyCode?: string|null, variant?: 'inline'|'step' }} props
 */
export function AgentConsent({ requests, onApprove, onDeny, busyCode = null, variant = 'inline' }) {
  const list = Array.isArray(requests) ? requests : [];
  if (!list.length) return null;
  // The profile tab is a settings surface and says "your account"; the home says "your home" the
  // whole way down. Same panel, same behaviour — only the two lines of framing differ, so the old
  // path keeps its wording untouched.
  const step = variant === 'step';
  return html`
    <div class=${step ? 'agent-consent agent-consent--step' : 'agent-consent agent-consent--inline poster-row--thing'}>
      <div class=${step ? 'section-title' : 'poster-section-title'}>
        ${step ? tr('agentConsent.stepTitle', 'Your agent is asking to connect')
               : t('profile.agents.pendingRequests.title')}
      </div>
      <p>
        ${step ? tr('agentConsent.stepDesc', 'It is asking for access. Check that the code below is the one your AI showed you, then approve it.')
               : t('profile.agents.pendingRequests.desc')}
      </p>
      ${list.map(req => html`
        <${ConsentCard} key=${req.user_code} req=${req} variant=${variant}
          busy=${busyCode === req.user_code}
          onApprove=${onApprove} onDeny=${onDeny} />`)}
    </div>`;
}
