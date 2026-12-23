/**
 * @file public/components/PromptCard.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description The prompt block: a label, a one-click copy, and — where it makes sense — a corner
 *   menu with the two things a person actually wants next.
 *
 *   It was the same shape written four times in views/home (step-mat, step-agent, step-branch-b,
 *   welcome-door). This is that shape, extracted verbatim: the markup and the classes are
 *   unchanged, so the four places look exactly as they did.
 *
 *   The primary button stays ONE CLICK with no menu in front of it. That is the whole rule for this
 *   component: copying is the thing people came to do, and putting a chooser in its way to make
 *   room for two rarer options would be a worse product sold as a better one. Everything else lives
 *   behind the chevron, and the chevron only appears when there is something behind it.
 *
 *   "Give it to an agent" appears only when an agent that actually drains a queue exists
 *   (services/open-items.js reachableAgents). Offering a name that will sit there forever is a
 *   graveyard, not a feature.
 * @structure PromptCard({ label, prompt, className, loud, quiet, copyLabel, copiedLabel, onCopied,
 *   saveIntent, agents, onGiveToAgent, showPrompt })
 * @usage
 *   html`<${PromptCard} label=${t('...')} prompt=${text} />`   (the copy reads common.copyForAi)
 *   html`<${PromptCard} loud=${!copied} quiet=${copied} label=… prompt=… copyLabel=… />`
 * @version-history
 *   2026-12-23: The prompt's box takes the keyboard focus, to scroll it.
 *   2026-11-28: The copy's words default to common.copyForAi ("Copy the prompt for your AI"), the one
 *     name of every prompt copy on the Settings pages and the home; a caller passes copyLabel only
 *     when its copy is not that.
 *   2026-11-27: The More menu button draws the down Chevron instead of the ▾ letter.
 *   2026-09-27: `loud` and `quiet` name the copy's weight (the loud action or the action link), so a
 *     page passes a meaning instead of a class; `className` stays for the callers that pass one
 *     (additive, page group G9).
 *   2026-09-24: The menu's rows are the shared menu row, .poster-menu-row, with their look unchanged
 *     (Jouni's decision "Menu row").
 *   2026-09-24: More (⌄) is the small icon button (Jouni's decision "Icon button").
 *   2026-09-23: The label is the shared row label, .poster-label (Jouni's decision "Row label").
 *   2026-09-23: Composed from the shared parts in css/parts.css and css/parts-steps.css (class names by role, values moved from views/home.css unchanged; UI consolidation slice 1).
 *   v1.0.0 — 2026-08-09 — Extracted from four call sites in views/home (intent pool, phase 2).
 */
import { h } from 'preact';
import { useState } from 'preact/hooks';
import htm from 'htm';
import { t } from '/js/i18n.js';
import { CopyButton } from '/components/CopyButton.js';
import { Chevron } from '/components/Action.js';

const html = htm.bind(h);

const tr = (key, fallback) => { const v = t(key); return v && v !== key ? v : fallback; };

export function PromptCard({
  label,
  prompt,
  className = 'btn-primary',
  copyLabel,
  copiedLabel,
  onCopied,
  loadingLabel,
  /** () => Promise — called when the person picks "save for later". Omit to hide the row. */
  saveIntent = null,
  /** Agents that take queued work. Empty or absent hides "give it to an agent". */
  agents = [],
  /** (agentEntry) => Promise */
  onGiveToAgent = null,
  /**
   * Extra menu rows, appended after the built-in ones: [{ label, run, disabled }].
   *
   * The pool's rows need "Done" and "Remove" in the same place a prompt surface offers "leave it
   * waiting" — one chevron per row, not a chevron next to two loose buttons. Kept as data rather
   * than baked in, because this component must not learn what an intent is.
   */
  extraActions = [],
  /** Start with the prompt body visible. The four original call sites all did. */
  showPrompt = true,
  /**
   * The copy's weight, as a meaning rather than a class (added by page group G9): `loud` when the
   * copy is the one thing this place is for (the loud action, .poster-slab), `quiet` when it is one
   * way on among others or its turn has passed (the action link, .poster-action). Without either
   * the copy keeps `className` (its old default, .btn-primary).
   */
  loud = false,
  quiet = false,
}) {
  const copyClass = loud ? 'poster-slab' : quiet ? 'poster-action' : className;
  const [open, setOpen] = useState(false);
  const [bodyShown, setBodyShown] = useState(showPrompt);
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);

  const canGive = !!onGiveToAgent && agents.length > 0;
  const hasMenu = !!saveIntent || canGive || !showPrompt || extraActions.length > 0;

  // The card can sit inside a room card, which is an <a> under the SPA's delegated link handler.
  // Without this, copying also navigates away and marks the room entered — already learned once in
  // views/home/feed.js, and not worth learning twice.
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };

  async function run(fn, after) {
    if (busy) return;
    setBusy(true);
    try { await fn(); after?.(); } finally { setBusy(false); setOpen(false); }
  }

  return html`
    <div class="poster-box poster-box--copy poster-prompt" onClick=${hasMenu ? stop : undefined}>
      <div class="poster-prompt-head">
        <span class="poster-label">${label}</span>
        <div class="poster-prompt-actions">
          <${CopyButton}
            text=${prompt}
            className=${copyClass}
            label=${copyLabel || t('common.copyForAi')}
            copiedLabel=${copiedLabel}
            onCopied=${onCopied} />
          ${hasMenu && html`
            <button type="button" class="poster-icon poster-icon--small poster-prompt-more"
              aria-expanded=${open}
              aria-label=${tr('prompt.more', 'More')}
              onClick=${(e) => { stop(e); setOpen(v => !v); }}><${Chevron} down /></button>`}
        </div>
      </div>

      ${open && html`
        <div class="poster-prompt-menu">
          <button type="button" class="poster-menu-row"
            onClick=${(e) => { stop(e); setBodyShown(v => !v); setOpen(false); }}>
            ${bodyShown ? tr('prompt.hideText', 'Hide the prompt') : tr('prompt.showText', 'Show the prompt')}
          </button>
          ${saveIntent && html`
            <button type="button" class="poster-menu-row" disabled=${busy || saved}
              onClick=${(e) => { stop(e); run(saveIntent, () => setSaved(true)); }}>
              ${saved ? tr('prompt.saved', 'Saved to your list') : tr('prompt.save', 'Save to your list')}
            </button>`}
          ${canGive && agents.map(a => html`
            <button type="button" key=${a.gaii || a.name} class="poster-menu-row"
              disabled=${busy}
              onClick=${(e) => { stop(e); run(() => onGiveToAgent(a)); }}>
              ${tr('prompt.giveTo', 'Give to')} ${a.display_name || a.name}
            </button>`)}
          ${extraActions.map((a, idx) => html`
            <button type="button" key=${'x' + idx} class="poster-menu-row"
              disabled=${busy || a.disabled}
              onClick=${(e) => { stop(e); run(a.run); }}>
              ${a.label}
            </button>`)}
        </div>`}

      ${bodyShown && html`
        <pre class="poster-prompt-body" tabindex="0">${prompt || loadingLabel || tr('home.mat.loading', 'Loading…')}</pre>`}
    </div>`;
}

export default PromptCard;
