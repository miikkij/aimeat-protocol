/**
 * @file PresenceDot.js
 * @author Jouni Miikki
 * SPDX-License-Identifier: MIT
 * @description Canonical presence/availability indicator — a small colored dot
 *   (optionally with a text label) showing whether a person is reachable. Drop it
 *   next to any avatar/name across views (inbox, organism members, directory).
 *   Pass `ghii` and it self-fetches via the shared /js/presence-store.js (batched
 *   + live-refreshing), so a list of dots makes ONE request. Pass `status`
 *   directly for a controlled dot (e.g. the owner's own status in the Koti
 *   control). Colors come from theme tokens (`.presence-dot--*` in theme.css) so
 *   the dot flips correctly in dark mode.
 * @structure PresenceDot({ ghii?, status?, size?='sm', label?=false, title? })
 *   - statuses: available (success) | busy (danger) | away (warn) |
 *     offline (muted) | unknown (faded; hidden in compact mode)
 * @usage
 *   import { PresenceDot } from '/components/PresenceDot.js';
 *   html`<${PresenceDot} ghii=${peerGhii} />`            // list dot (self-fetch)
 *   html`<${PresenceDot} status="available" label />`    // controlled + label
 * @version-history
 *   v1.1.3 — 2026-12-20 — The dot alone is role="img" with its name; beside its word it is hidden
 *     from screen readers. A plain span may not carry aria-label (axe aria-prohibited-attr).
 *   v1.1.2 — 2026-11-27 — PresenceButton's caret (it says the press opens the presence settings, a
 *     choice, not a fold) is the small down Chevron instead of the ⌄ letter.
 *   v1.1.1 — 2026-09-27 — The button draws its own class names: .pf-presence-pill-btn →
 *     .presence-button, .pf-presence-pill-caret → .presence-button-caret (a move, same look).
 *   v1.1.0 — 2026-09-26 — PresenceButton: the owner's own presence as a door with its caret (the
 *     Settings overview's pill; its rules moved from profile.css to presence-dot.css; additive,
 *     page group G8).
 *   v1.0.0 — 2026-06-19 — Initial presence indicator (shared store, label option).
 */
import { h } from 'preact';
import htm from 'htm';
const html = htm.bind(h);
import { t } from '/js/i18n.js';
import { usePresence } from '/js/presence-store.js';
import { Chevron } from '/components/Action.js';

const LABEL_KEYS = {
  available: 'presence.status.available',
  busy: 'presence.status.busy',
  away: 'presence.status.away',
  offline: 'presence.status.offline',
  unknown: 'presence.status.unknown',
};

export function PresenceDot({ ghii, status, size = 'sm', label = false, title }) {
  // Controlled mode (explicit status) skips the store entirely.
  const fetched = usePresence(status ? null : ghii);
  const st = status || fetched?.status || 'unknown';

  // In compact (dot-only) mode, an unknown/hidden status renders nothing — no
  // gray smudge next to every name. With a label we still show "unknown".
  if (st === 'unknown' && !label) return null;

  const labelText = t(LABEL_KEYS[st] || LABEL_KEYS.unknown);
  const ttl = title || labelText;

  return html`
    <span class="presence presence--${size}" title=${ttl}>
      ${/* A span has no role that may carry a name, so the dot is an image (WCAG 4.1.2). With the
            visible word beside it the dot is decoration, and the word is said once. */''}
      <span class="presence-dot presence-dot--${st}" role=${label ? undefined : 'img'} aria-label=${label ? undefined : ttl} aria-hidden=${label ? 'true' : undefined}></span>
      ${label ? html`<span class="presence-label">${labelText}</span>` : null}
    </span>
  `;
}

/**
 * The owner's own presence as a door (added by page group G8: the Settings overview's head): the
 * dot with its word and a caret, a press opens the settings. Its look is presence-dot.css
 * (.presence-button and its caret).
 */
export function PresenceButton({ status, title, onClick }) {
  return html`<button type="button" class="presence-button" onClick=${onClick} title=${title}>
    <${PresenceDot} status=${status} size="sm" label=${true} />
    <span class="presence-button-caret" aria-hidden="true"><${Chevron} small down /></span>
  </button>`;
}
